'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');
const AdmZip = require('adm-zip');
const { compareVersions, parseManifest, manifestUrlForRepo, normalizeRepo } = require('./updater');

const CHECK_TIMEOUT_MS = 15000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 120000;
const PROGRESS_EMIT_INTERVAL_MS = 120;

function quotePs(value) {
  return `'${String(value === undefined || value === null ? '' : value).replace(/'/g, "''")}'`;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${Math.max(0, Math.round(n))} B`;
}

// 超过这个大小的待安装更新包不在启动路径上同步校验：全量包有几百 MB，
// 同步 sha256 会卡住主进程、推迟输入条出现。改为启动后异步分块校验。
const PENDING_HASH_SYNC_LIMIT = 8 * 1024 * 1024;
// 启动路径上不立刻清理旧更新包（同步删除几百 MB 同样会卡住输入条），
// 推迟到窗口显示之后再异步删。
const CLEANUP_DELAY_MS = 2500;
// 大更新包的异步 sha256 也延后到输入条已经显示之后再做，避免和首帧渲染抢主线程。
const PENDING_VERIFY_DELAY_MS = 1200;

function sha256FileSync(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytes = 0;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytes));
    }
    return hash.digest('hex');
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function sha256FileAsync(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (error) => reject(error));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function friendlyError(error, fallback) {
  const message = String((error && error.message) || error || fallback || '未知错误');
  if (/aborted|abort|timed? ?out|timeout|ETIMEDOUT/i.test(message)) {
    return '连接 GitHub 超时，请检查网络或代理设置。';
  }
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION/i.test(message)) {
    return '无法连接 GitHub，请检查网络或代理设置。';
  }
  if (/HTTP 404/.test(message)) {
    return '更新清单不存在（仓库可能尚未发布 Release）。';
  }
  if (/HTTP 403|rate limit/i.test(message)) {
    return '访问 GitHub 被限流，请稍后再试。';
  }
  return `${fallback || '操作失败'}：${message}`;
}

class UpdateService extends EventEmitter {
  constructor(options = {}) {
    super();
    this.net = options.net;
    this.currentVersion = String(options.currentVersion || '0.0.0');
    this.dataDir = options.dataDir;
    this.appDir = options.appDir;
    this.exePath = options.exePath;
    this.isPackaged = Boolean(options.isPackaged);
    this.getRepo = typeof options.getRepo === 'function' ? options.getRepo : () => '';
    this.feedUrlOverride = String(options.feedUrl || process.env.TIELIAN_UPDATE_FEED_URL || '').trim();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.updatesRoot = path.join(this.dataDir, 'updates');
    this.pendingFile = path.join(this.updatesRoot, 'pending.json');
    this.manifest = null;
    this.readyFile = '';
    this.activeRequest = null;
    this.checkPromise = null;
    this.lastProgressEmitAt = 0;

    this.state = {
      status: 'idle',
      currentVersion: this.currentVersion,
      latestVersion: '',
      notes: '',
      mode: '',
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      error: '',
      checkedAt: 0,
      source: this._sourceLabel(),
    };

    this._pendingVerify = null;
    this._cleanupTimer = null;
    this.pendingVerifyDelayMs = Number.isFinite(Number(options.pendingVerifyDelayMs))
      ? Math.max(0, Number(options.pendingVerifyDelayMs))
      : PENDING_VERIFY_DELAY_MS;

    this._restorePending();
    if (!this._pendingVerify) this._scheduleCleanup();
  }

  // 旧更新包的清理推迟到启动后再做，且不阻塞主线程。
  _scheduleCleanup(delay = CLEANUP_DELAY_MS) {
    if (this._cleanupTimer) return;
    this._cleanupTimer = setTimeout(() => {
      this._cleanupTimer = null;
      if (this._pendingVerify) return;
      this._cleanupOld();
    }, delay);
    if (typeof this._cleanupTimer.unref === 'function') this._cleanupTimer.unref();
  }

  _sourceLabel() {
    if (this.feedUrlOverride) return this.feedUrlOverride;
    return manifestUrlForRepo(this.getRepo());
  }

  getState() {
    return {
      ...this.state,
      source: this._sourceLabel(),
      canCheck: Boolean(this._sourceLabel()),
    };
  }

  _setState(patch, reason) {
    this.state = { ...this.state, ...patch };
    const meta = { reason: reason || 'update', discrete: reason !== 'progress' };
    this.emit('state', this.getState(), meta);
  }

  _applyPending(raw, stat, file, version, expectedSha) {
    const asset = {
      url: '',
      sha256: String(raw.sha256 || ''),
      size: Number(raw.size) || stat.size,
    };
    this.manifest = {
      version,
      notes: typeof raw.notes === 'string' ? raw.notes : '',
      minPatchVersion: '',
      patch: raw.mode === 'patch' ? asset : null,
      full: raw.mode === 'full' ? asset : null,
      mode: raw.mode,
      asset,
      newer: true,
    };
    this.readyFile = file;
    this.state = {
      ...this.state,
      status: 'ready',
      latestVersion: version,
      notes: this.manifest.notes,
      mode: raw.mode,
      progress: 100,
      receivedBytes: stat.size,
      totalBytes: stat.size,
      error: '',
      checkedAt: Date.now(),
    };
  }

  _restorePending() {
    let raw;
    let file;
    let stat;
    let version;
    try {
      raw = JSON.parse(fs.readFileSync(this.pendingFile, 'utf8'));
      if (!raw || typeof raw !== 'object') return;
      version = String(raw.version || '').trim().replace(/^v/i, '');
      if (!version || compareVersions(version, this.currentVersion) <= 0) return;
      if (!['patch', 'full'].includes(raw.mode)) return;
      file = path.resolve(String(raw.file || ''));
      if (!file.startsWith(path.resolve(this.updatesRoot) + path.sep)) return;
      if (!fs.existsSync(file)) return;
      stat = fs.statSync(file);
      if (!stat.isFile() || stat.size <= 0) return;
    } catch { /* no pending update */ return; }
    // 恢复上次已下载的更新包前校验 sha256，避免使用损坏/被替换的文件直接覆盖程序。
    const expectedSha = String(raw.sha256 || '').trim().toLowerCase();
    if (expectedSha && stat.size > PENDING_HASH_SYNC_LIMIT) {
      // 大文件异步校验，不阻塞启动；校验通过后才标记 ready 并触发 state 事件。
      const start = new Promise((resolve) => setTimeout(resolve, this.pendingVerifyDelayMs));
      this._pendingVerify = start.then(() => sha256FileAsync(file)).then((digest) => {
        if (digest !== expectedSha) {
          this.log(`update pending ignored: sha256 mismatch for ${file}`);
          return;
        }
        this._applyPending(raw, stat, file, version, expectedSha);
        this._setState({}, 'restored');
      }).catch(() => {}).then(() => {
        this._pendingVerify = null;
        this._scheduleCleanup();
      });
      return;
    }
    if (expectedSha) {
      let digest = '';
      try { digest = sha256FileSync(file); } catch { return; }
      if (digest !== expectedSha) {
        this.log(`update pending ignored: sha256 mismatch for ${file}`);
        return;
      }
    }
    this._applyPending(raw, stat, file, version, expectedSha);
  }

  _cleanupOld() {
    try {
      if (!fs.existsSync(this.updatesRoot)) return;
      const keepDir = this.readyFile ? path.dirname(this.readyFile) : '';
      for (const name of fs.readdirSync(this.updatesRoot)) {
        const full = path.join(this.updatesRoot, name);
        if (name === 'pending.json') {
          if (!this.readyFile) { try { fs.rmSync(full, { force: true }); } catch { /* ignore */ } }
          continue;
        }
        if (name === 'staging') {
          fs.promises.rm(full, { recursive: true, force: true }).catch(() => {});
          continue;
        }
        if (full === keepDir) continue;
        fs.promises.rm(full, { recursive: true, force: true }).catch(() => {});
      }
    } catch { /* cleanup is best-effort */ }
  }

  _writePending() {
    try {
      fs.mkdirSync(this.updatesRoot, { recursive: true });
      const payload = {
        version: this.manifest.version,
        notes: this.manifest.notes || '',
        mode: this.manifest.mode,
        file: this.readyFile,
        sha256: this.manifest.asset.sha256,
        size: this.state.totalBytes || this.manifest.asset.size || 0,
        savedAt: new Date().toISOString(),
      };
      const tmp = `${this.pendingFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.pendingFile);
    } catch (error) {
      this.log(`update pending write failed: ${error.message}`);
    }
  }

  _manifestUrl() {
    if (this.feedUrlOverride) return this.feedUrlOverride;
    return manifestUrlForRepo(this.getRepo());
  }

  async _fetchJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    try {
      const response = await this.net.fetch(url, {
        headers: {
          'Cache-Control': 'no-cache',
          'Pragma': 'no-cache',
          'User-Agent': 'tielian-updater',
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('更新清单不是有效的 JSON');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async check({ manual = false } = {}) {
    if (this.checkPromise) return this.checkPromise;
    const busy = ['downloading', 'installing', 'ready'].includes(this.state.status);
    if (busy) {
      return {
        ok: true,
        skipped: true,
        available: false,
        ready: this.state.status === 'ready',
        version: this.state.latestVersion,
      };
    }
    const url = this._manifestUrl();
    if (!url) {
      return { ok: false, error: '当前版本未内置更新仓库，无法检查更新。', code: 'no-repo' };
    }
    this.checkPromise = (async () => {
      this._setState({ status: 'checking', error: '' }, 'checking');
      try {
        const raw = await this._fetchJson(url);
        const manifest = parseManifest(raw, this.currentVersion);
        if (!manifest) throw new Error('更新清单格式无效');
        if (compareVersions(manifest.version, this.currentVersion) <= 0) {
          this.manifest = null;
          this.readyFile = '';
          this._setState({
            status: 'latest',
            latestVersion: '',
            notes: '',
            mode: '',
            progress: 0,
            receivedBytes: 0,
            totalBytes: 0,
            error: '',
            checkedAt: Date.now(),
          }, 'latest');
          return { ok: true, available: false, version: manifest.version, currentVersion: this.currentVersion };
        }
        if (!manifest.asset) {
          throw new Error('更新清单缺少可用的更新包');
        }
        this.manifest = manifest;
        this._setState({
          status: 'available',
          latestVersion: manifest.version,
          notes: manifest.notes || '',
          mode: manifest.mode,
          progress: 0,
          receivedBytes: 0,
          totalBytes: manifest.asset.size || 0,
          error: '',
          checkedAt: Date.now(),
        }, 'available');
        this.log(`update available: v${manifest.version} (${manifest.mode})`);
        return { ok: true, available: true, version: manifest.version, mode: manifest.mode, notes: manifest.notes || '' };
      } catch (error) {
        const message = friendlyError(error, '检查更新失败');
        this._setState({ status: 'error', error: message, checkedAt: Date.now() }, 'error');
        this.log(`update check failed: ${error && error.message ? error.message : error}`);
        return { ok: false, error: message };
      } finally {
        this.checkPromise = null;
      }
    })();
    return this.checkPromise;
  }

  async download() {
    if (this.state.status === 'downloading') return { ok: false, error: '正在下载更新，请稍候。' };
    if (this.state.status === 'installing') return { ok: false, error: '正在安装更新。' };
    if (this.state.status === 'ready') return { ok: true, ready: true };
    if (!this.manifest || !this.manifest.asset) {
      return { ok: false, error: '没有可下载的更新，请先检查更新。' };
    }
    const manifest = this.manifest;
    const asset = manifest.asset;
    const safeVersion = manifest.version.replace(/[^0-9A-Za-z._-]/g, '_');
    const dir = path.join(this.updatesRoot, `v${safeVersion}`);
    const fileName = manifest.mode === 'patch' ? `app-${safeVersion}.asar` : `full-${safeVersion}.zip`;
    const target = path.join(dir, fileName);
    const part = `${target}.part`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      try { fs.rmSync(part, { force: true }); } catch { /* ignore */ }
    } catch (error) {
      return { ok: false, error: `无法创建更新目录：${error.message}` };
    }

    this.lastProgressEmitAt = 0;
    this._setState({
      status: 'downloading',
      latestVersion: manifest.version,
      notes: manifest.notes || '',
      mode: manifest.mode,
      progress: 0,
      receivedBytes: 0,
      totalBytes: asset.size || 0,
      error: '',
    }, 'downloading');

    try {
      const received = await this._downloadToFile(asset, part, (bytes, total) => {
        const percent = total > 0 ? Math.min(99.9, (bytes / total) * 100) : 0;
        const now = Date.now();
        const wholeChanged = Math.floor(percent) !== Math.floor(this.state.progress || 0);
        if (now - this.lastProgressEmitAt >= PROGRESS_EMIT_INTERVAL_MS || wholeChanged) {
          this.lastProgressEmitAt = now;
          this._setState({
            status: 'downloading',
            receivedBytes: bytes,
            totalBytes: total || this.state.totalBytes || 0,
            progress: percent,
            error: '',
          }, 'progress');
        }
      });
      try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
      fs.renameSync(part, target);
      this.readyFile = target;
      const finalSize = received || asset.size || 0;
      this._writePending();
      this._setState({
        status: 'ready',
        latestVersion: manifest.version,
        notes: manifest.notes || '',
        mode: manifest.mode,
        progress: 100,
        receivedBytes: finalSize,
        totalBytes: finalSize,
        error: '',
      }, 'ready');
      this.log(`update downloaded: v${manifest.version} (${manifest.mode}, ${formatBytes(finalSize)})`);
      return { ok: true, ready: true, version: manifest.version, mode: manifest.mode };
    } catch (error) {
      try { fs.rmSync(part, { force: true }); } catch { /* ignore */ }
      const message = friendlyError(error, '下载更新失败');
      this._setState({ status: 'error', error: message }, 'error');
      this.log(`update download failed: ${error && error.message ? error.message : error}`);
      return { ok: false, error: message };
    }
  }

  _downloadToFile(asset, destPath, onProgress) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let out = null;
      let req = null;
      let idleTimer = null;
      const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => finish(new Error('下载超时')), DOWNLOAD_IDLE_TIMEOUT_MS);
      };
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        if (this.activeRequest === req) this.activeRequest = null;
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        try { if (out && !out.destroyed) out.destroy(); } catch { /* ignore */ }
        try { if (req) req.abort(); } catch { /* ignore */ }
        if (error) reject(error);
        else resolve(value);
      };
      try {
        req = this.net.request({
          method: 'GET',
          url: asset.url,
          redirect: 'follow',
        });
      } catch (error) {
        finish(error);
        return;
      }
      this.activeRequest = req;
      req.setHeader('User-Agent', 'tielian-updater');
      req.setHeader('Cache-Control', 'no-cache');
      armIdle();

      req.on('response', (res) => {
        const status = Number(res.statusCode) || 0;
        if (status < 200 || status >= 300) {
          try { res.resume(); } catch { /* ignore */ }
          finish(new Error(`HTTP ${status}`));
          return;
        }
        const headerTotal = Number(res.headers && res.headers['content-length']) || 0;
        const total = asset.size || headerTotal || 0;
        const hash = crypto.createHash('sha256');
        let received = 0;
        try {
          out = fs.createWriteStream(destPath);
        } catch (error) {
          finish(error);
          return;
        }
        out.on('error', (error) => finish(error));
        out.on('finish', () => {
          if (settled) return;
          const digest = hash.digest('hex');
          if (asset.sha256 && digest !== asset.sha256) {
            finish(new Error('更新包校验失败（sha256 不一致）'));
            return;
          }
          finishedWith(received);
        });
        const finishedWith = (bytes) => {
          if (settled) return;
          settled = true;
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          this.activeRequest = null;
          resolve(bytes);
        };
        res.on('data', (chunk) => {
          armIdle();
          hash.update(chunk);
          received += chunk.length;
          try { onProgress(received, total); } catch { /* ignore */ }
        });
        res.on('error', (error) => finish(error));
        res.pipe(out);
      });
      req.on('error', (error) => finish(error));
      req.end();
    });
  }

  async apply({ onQuit } = {}) {
    if (this.state.status !== 'ready' || !this.manifest || !this.readyFile) {
      return { ok: false, error: '更新尚未下载完成。' };
    }
    if (!this.isPackaged) {
      return { ok: false, error: '开发模式下不支持自动安装更新，请使用打包后的版本。' };
    }
    if (!fs.existsSync(this.readyFile)) {
      return { ok: false, error: '更新包文件不存在，请重新下载。' };
    }
    const manifest = this.manifest;
    const mode = manifest.mode;
    this._setState({ status: 'installing', error: '' }, 'installing');

    // Let the renderer paint the "installing" state before any heavy work.
    await new Promise((resolve) => setTimeout(resolve, 120));

    let sourceDir = '';
    try {
      if (mode === 'full') {
        const stagingRoot = path.join(this.updatesRoot, 'staging');
        try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch { /* ignore */ }
        sourceDir = path.join(stagingRoot, `full-${manifest.version}`);
        fs.mkdirSync(sourceDir, { recursive: true });
        this._extractZip(this.readyFile, sourceDir);
      }
      const scriptPath = path.join(this.updatesRoot, 'apply-update.ps1');
      const logPath = path.join(this.dataDir, 'logs', 'update.log');
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      const script = this._buildApplyScript({
        mode,
        waitPid: process.pid,
        sourceFile: this.readyFile,
        sourceDir,
        appDir: this.appDir,
        exePath: this.exePath,
        backupFile: path.join(this.updatesRoot, `backup-app-${this.currentVersion}.asar`),
        logPath,
        pendingFile: this.pendingFile,
        version: manifest.version,
      });
      fs.writeFileSync(scriptPath, '\ufeff' + script, 'utf8');
      // On Windows a detached powershell.exe without a console can exit
      // immediately, so launch it through the cmd shell with quoted args.
      const quoteCmdArg = (value) => `"${String(value).replace(/"/g, '""')}"`;
      const psArgs = [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', scriptPath,
      ].map(quoteCmdArg).join(' ');
      const child = spawn('powershell.exe', [psArgs], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: true,
      });
      child.on('error', (error) => this.log(`update spawn error: ${error.message}`));
      child.unref();
      this.log(`update install scheduled: v${manifest.version} (${mode}) script=${scriptPath}`);
      if (typeof onQuit === 'function') {
        setTimeout(() => { try { onQuit(); } catch (error) { this.log(`onQuit failed: ${error.message}`); } }, 120);
      }
      return { ok: true };
    } catch (error) {
      const message = `准备更新失败：${error.message}`;
      this._setState({ status: 'error', error: message }, 'error');
      this.log(`update apply failed: ${error.stack || error.message}`);
      return { ok: false, error: message };
    }
  }

  _extractZip(zipPath, targetDir) {
    // Electron intercepts writes to *.asar paths in the main process, so use
    // the bundled Windows tar.exe (bsdtar) to extract the full package.
    const tar = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe');
    if (fs.existsSync(tar)) {
      const result = spawnSync(tar, ['-xf', zipPath, '-C', targetDir], { windowsHide: true, encoding: 'utf8' });
      if (result.status === 0) return;
      const detail = String(result.stderr || result.stdout || (result.error && result.error.message) || `退出码 ${result.status}`).trim().slice(0, 200);
      throw new Error(`解压更新包失败：${detail}`);
    }
    // Fallback: extract with adm-zip; .asar files get a suffix here and are
    // renamed by the update script before copying.
    const zip = new AdmZip(zipPath);
    const root = path.resolve(targetDir);
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const dest = path.resolve(root, entry.entryName);
      if (dest !== root && !dest.startsWith(root + path.sep)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const target = dest.toLowerCase().endsWith('.asar') ? `${dest}.extracted` : dest;
      fs.writeFileSync(target, entry.getData());
    }
  }

  _buildApplyScript(params) {
    const q = quotePs;
    const lines = [];
    lines.push("$ErrorActionPreference = 'Stop'");
    lines.push(`$logPath = ${q(params.logPath)}`);
    lines.push('function Write-UpdateLog([string]$message) {');
    lines.push('  try { Add-Content -LiteralPath $logPath -Value ("[" + (Get-Date -Format \'yyyy-MM-dd HH:mm:ss\') + "] " + $message) -Encoding UTF8 } catch {}');
    lines.push('}');
    lines.push(`Write-UpdateLog "开始更新到 v${params.version}（模式：${params.mode}），等待进程 ${params.waitPid} 退出"`);
    lines.push('$deadline = (Get-Date).AddSeconds(90)');
    lines.push('while ((Get-Date) -lt $deadline) {');
    lines.push(`  if (-not (Get-Process -Id ${Number(params.waitPid)} -ErrorAction SilentlyContinue)) { break }`);
    lines.push('  Start-Sleep -Milliseconds 250');
    lines.push('}');
    lines.push('Start-Sleep -Milliseconds 900');
    lines.push('try {');
    if (params.mode === 'patch') {
      lines.push(`  $src = ${q(params.sourceFile)}`);
      lines.push(`  $dst = Join-Path ${q(params.appDir)} 'resources\\app.asar'`);
      lines.push(`  $backup = ${q(params.backupFile)}`);
      lines.push('  try { if (Test-Path -LiteralPath $dst) { Copy-Item -LiteralPath $dst -Destination $backup -Force } } catch { Write-UpdateLog ("备份旧版本失败：" + $_.Exception.Message) }');
      lines.push('  $copied = $false');
      lines.push('  for ($i = 0; $i -lt 40; $i++) {');
      lines.push('    try { Copy-Item -LiteralPath $src -Destination $dst -Force; $copied = $true; break } catch { Start-Sleep -Milliseconds 300 }');
      lines.push('  }');
      lines.push("  if (-not $copied) { throw '无法替换 app.asar（文件可能仍被占用）' }");
      lines.push('  Write-UpdateLog "已替换 app.asar"');
    } else {
      lines.push(`  $src = ${q(params.sourceDir)}`);
      lines.push(`  $dst = ${q(params.appDir)}`);
      lines.push("  Get-ChildItem -LiteralPath $src -Recurse -File -Filter '*.asar.extracted' -ErrorAction SilentlyContinue | ForEach-Object { Move-Item -LiteralPath $_.FullName -Destination ($_.FullName.Substring(0, $_.FullName.Length - 10)) -Force }");
      lines.push("  $dataDir = Join-Path $dst 'data'");
      lines.push("  $downloadsDir = Join-Path $dst 'downloads'");
      lines.push("  & robocopy.exe $src $dst /E /R:20 /W:300 /NFL /NDL /NJH /NJS /NP /XD $dataDir $downloadsDir | Out-Null");
      lines.push('  if ($LASTEXITCODE -ge 8) { throw ("robocopy 失败，退出码 " + $LASTEXITCODE) }');
      lines.push('  Write-UpdateLog "已复制完整更新包"');
    }
    lines.push(`  try { if (Test-Path -LiteralPath ${q(params.pendingFile)}) { Remove-Item -LiteralPath ${q(params.pendingFile)} -Force } } catch {}`);
    lines.push(`  Start-Process -FilePath ${q(params.exePath)} -WorkingDirectory ${q(params.appDir)}`);
    lines.push('  Write-UpdateLog "已重新启动程序"');
    lines.push('} catch {');
    lines.push('  Write-UpdateLog ("更新失败：" + $_.Exception.Message)');
    lines.push(`  try { Start-Process -FilePath ${q(params.exePath)} -WorkingDirectory ${q(params.appDir)} } catch { Write-UpdateLog ("重新启动失败：" + $_.Exception.Message) }`);
    lines.push('}');
    lines.push('');
    return lines.join('\r\n');
  }
}

module.exports = { UpdateService, formatBytes, quotePs };
