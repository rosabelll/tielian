'use strict';

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { StringDecoder } = require('node:string_decoder');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseLink } = require('./link-parser');
const { resolveDouyinVideo } = require('./douyin');
const { resolveBilibiliVideo } = require('./bilibili');
const { resolveXiaohongshuVideo } = require('./xiaohongshu');
const { inspectNetease, resolveNeteaseSong, NETWORK_ERROR: NETEASE_NETWORK_ERROR } = require('./netease');
const { RECENT_DOWNLOAD_WINDOW_MS, VIDEO_QUALITY_OPTIONS } = require('./shared-constants');

const PLATFORM_META = {
  bilibili: { label: 'B站', extractor: 'BiliBili', prefix: 'bilibili', errorPrefix: '读取 B站 视频信息失败，请检查网络后重试。' },
  douyin: { label: '抖音', extractor: 'DouyinShare', prefix: 'douyin', errorPrefix: '读取抖音视频信息失败，请检查网络后重试。' },
  xiaohongshu: { label: '小红书', extractor: 'Xiaohongshu', prefix: 'xiaohongshu', errorPrefix: '读取小红书笔记信息失败，请检查网络后重试。' },
  netease: { label: '网易云音乐', extractor: 'NeteaseMusic', prefix: 'netease', errorPrefix: '读取网易云音乐信息失败，请检查网络后重试。' },
};

const ACTIVE_STATUSES = new Set(['queued', 'downloading', 'pausing', 'processing', 'cancelling']);
// 判重时把已暂停的任务也算进去：暂停的任务重新粘贴同一链接不应再建一条重复任务。
const DUPLICATE_STATUSES = new Set([...ACTIVE_STATUSES, 'paused']);
const RISK_COOLDOWN_MS = 5 * 60 * 1000;
const RISK_PATTERNS = [
  { test: /(^|[^\d])-412([^\d]|$)|请求被拦截|request was banned|http error 412|status code 412|返回 412/i, label: '请求被拦截' },
  { test: /(^|[^\d])-799([^\d]|$)|(^|[^\d])-509([^\d]|$)|请求过于频繁|too many requests|http error 429|status code 429|返回 429|operation too frequent/i, label: '请求过于频繁' },
  { test: /(^|[^\d])-352([^\d]|$)|风控校验失败|risk control/i, label: '风控校验' },
  { test: /captcha|verify you are human|人机验证|安全验证|滑块验证|操作频繁|访问过于频繁/i, label: '安全验证' },
];

function detectRiskControl(raw) {
  const text = String(raw || '');
  if (!text) return '';
  for (const rule of RISK_PATTERNS) {
    if (rule.test.test(text)) return rule.label;
  }
  return '';
}

function removeFileQuietly(file) {
  if (!file) return;
  try { fs.unlinkSync(file); } catch { /* ignore */ }
}

const IMAGE_RETRY_DELAY_MS = 500;
const MEDIA_FETCH_TIMEOUT_MS = 60000;

// Windows 文件夹/文件名清洗：替换非法字符、压缩空白、去掉结尾的点与空格，并按需截断。
function sanitizeFileStem(value, maxLen = 50) {
  let text = String(value || '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(/[. ]+$/g, '');
  if (maxLen > 0 && text.length > maxLen) text = text.slice(0, maxLen).replace(/[. ]+$/g, '');
  return text.trim();
}

// 与视频文件命名保持一致：「标题 [作品ID]」，只是图文保存为同名文件夹。
function imageFolderBase(title, id, fallbackLabel = '抖音图文') {
  const clean = sanitizeFileStem(title, 50);
  const fallback = String(fallbackLabel || '抖音图文').trim() || '抖音图文';
  return clean ? `${clean} [${id}]` : `${fallback} [${id}]`;
}

// 图文任务文案.txt 里的作品链接（解析结果没带 webpage_url 时按平台拼）。
function taskWebUrl(platform, id) {
  if (!id) return '';
  if (platform === 'xiaohongshu') return `https://www.xiaohongshu.com/explore/${id}`;
  if (platform === 'douyin') return `https://www.douyin.com/note/${id}`;
  return '';
}

function uniquePath(dir, base, exists = fs.existsSync) {
  const first = path.join(dir, base);
  if (!exists(first)) return first;
  for (let i = 2; i < 1000; i += 1) {
    const next = path.join(dir, `${base} (${i})`);
    if (!exists(next)) return next;
  }
  return path.join(dir, `${base} (${Date.now()})`);
}

function extFromContentType(type) {
  const t = String(type || '').toLowerCase();
  if (t.includes('image/jpeg') || t.includes('image/jpg')) return 'jpg';
  if (t.includes('image/png')) return 'png';
  if (t.includes('image/webp')) return 'webp';
  if (t.includes('image/gif')) return 'gif';
  if (t.includes('image/heic')) return 'heic';
  if (t.includes('image/avif')) return 'avif';
  if (t.includes('audio/mpeg') || t.includes('audio/mp3')) return 'mp3';
  if (t.includes('audio/mp4') || t.includes('audio/x-m4a') || t.includes('audio/m4a')) return 'm4a';
  if (t.includes('audio/aac')) return 'aac';
  if (t.includes('audio/ogg')) return 'ogg';
  if (t.includes('audio/wav') || t.includes('audio/x-wav')) return 'wav';
  if (t.includes('audio/flac')) return 'flac';
  if (t.includes('video/mp4')) return 'mp4';
  if (t.includes('video/quicktime')) return 'mov';
  if (t.includes('video/webm')) return 'webm';
  return '';
}

function extFromUrlPath(url) {
  try {
    const pathname = new URL(String(url)).pathname.toLowerCase();
    const m = pathname.match(/\.(jpe?g|png|webp|gif|heic|avif|mp3|m4a|aac|ogg|wav|flac|mp4|mov|webm|m4v)$/);
    if (m) return m[1] === 'jpeg' ? 'jpg' : m[1];
  } catch { /* ignore */ }
  return '';
}

function mediaExtFor(kind, contentType, url) {
  const fromType = extFromContentType(contentType);
  if (fromType) return fromType;
  const fromUrl = extFromUrlPath(url);
  if (kind === 'image' && /^(jpg|png|webp|gif|heic|avif)$/.test(fromUrl)) return fromUrl;
  if (kind === 'audio' && /^(mp3|m4a|aac|ogg|wav|flac)$/.test(fromUrl)) return fromUrl;
  if (kind === 'video' && /^(mp4|mov|webm|m4v)$/.test(fromUrl)) return fromUrl === 'm4v' ? 'mp4' : fromUrl;
  return kind === 'audio' ? 'mp3' : (kind === 'video' ? 'mp4' : 'jpg');
}

function formatSpeedText(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / 1048576).toFixed(2)} MB/s`;
  if (bytesPerSecond >= 1024) return `${Math.round(bytesPerSecond / 1024)} KB/s`;
  return `${Math.round(bytesPerSecond)} B/s`;
}

// 末尾统一加 /best 兜底：小红书等平台返回的是高分辨率合流格式（竖屏 1080P 的 height 是 1920），
// 只按 height<=1080 过滤会没有任何匹配项而报 Requested format is not available。
function formatSelector(quality) {
  switch (quality) {
    case 'best':
      return 'bestvideo+bestaudio/best';
    case '720p':
      return 'bestvideo[height<=720]+bestaudio/best[height<=720]/best';
    case '480p':
      return 'bestvideo[height<=480]+bestaudio/best[height<=480]/best';
    case '1080p':
    default:
      return 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best';
  }
}

function browserNameFor(settings) {
  const mode = settings?.cookiesMode;
  if (mode === 'chrome') return 'Chrome';
  if (mode === 'edge') return 'Edge';
  if (mode === 'firefox') return 'Firefox';
  return '浏览器';
}

function friendlyError(raw, settings) {
  const text = String(raw || '');
  const lower = text.toLowerCase();
  const browserName = browserNameFor(settings);
  // 解析阶段已经给出明确中文指引（会员权限、歌单/专辑无法直接下载等）时原样展示。
  if (/这首歌需要网易云|这首歌暂无版权|网易云短链解析失败|暂不支持这种网易云|歌单或专辑链接不能/.test(text) && !/ERROR:|yt-dlp/i.test(text)) {
    return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean).slice(0, 220);
  }
  if (/could not copy .*cookie database/.test(lower)) {
    return `读取 ${browserName} 登录态失败：请先完全退出 ${browserName} 后点「重试」，或改用 cookies.txt 文件。`;
  }
  if (/failed to decrypt with dpapi|app-bound encryption|cookie version 2[04]/.test(lower)) {
    return `无法解密 ${browserName} 的 Cookie（浏览器启用了更严格的加密）：请改用 cookies.txt 文件，或使用 Firefox 登录态。`;
  }
  if (/could not find .*cookies database|could not find .*cookie database/.test(lower)) {
    return `找不到 ${browserName} 的 Cookie 数据库：请确认已安装并登录过该浏览器，或改用 cookies.txt 文件。`;
  }
  if (/drm protected|drm protection/.test(lower)) return '该视频带有 DRM 保护，无法下载。';
  if (/requested format is not available/.test(lower)) return '所选清晰度不可用，试试「最佳画质」或开启浏览器登录态。';
  if (/sign in to confirm|login required|please log in|cookies.*(required|needed)| premium member|大会员/.test(lower)) {
    if (settings?.cookiesMode === 'account') {
      return '登录状态可能已过期，或当前账号权限不足：请到「设置 → 账号登录」重新扫码后重试。';
    }
    return '平台要求登录或更高权限：请到「设置 → 账号登录」扫码登录，或导入 cookies.txt 后重试。';
  }
  if (/unsupported url/.test(lower)) return '这个链接暂不支持，请确认复制的是视频播放页链接。';
  if (/video unavailable|not available|稿件不可见|视频已失效|内容不存在|404/.test(lower)) {
    return '视频不可用、已失效或已被作者删除。';
  }
  if (/http error 403|forbidden/.test(lower)) return '平台拒绝了请求，请稍后重试，或在设置中更新登录态。';
  if (/http error 412|请求被拦截|request was banned/.test(lower)) return '请求被平台拦截（可能触发了风控），请稍后再试。';
  if (/http error 429|too many requests|请求过于频繁|operation too frequent|风控校验失败/.test(lower)) return '请求过于频繁，请稍后再试。';
  if (/captcha|verify you are human|人机验证|安全验证|滑块验证/.test(lower)) return '平台要求完成验证或触发了风控，请稍后再试。';
  if (/unable to connect|timed out|timeout|getaddrinfo|connection (refused|reset)|network is unreachable/.test(lower)) {
    return '网络连接失败，请检查网络或代理后重试。';
  }
  if (/no space left|disk full/.test(lower)) return '磁盘空间不足，请清理空间或更换保存位置。';
  if (/permission denied|access is denied|eacces|eperm/.test(lower)) return '没有写入权限，请在设置中更换保存位置。';
  if (/ffmpeg.*not found|ffprobe.*not found|ffmpeg is not installed/.test(lower)) {
    return '音视频合并组件不可用，请重新安装程序。';
  }
  const lastLine = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop() || '';
  return lastLine ? `下载失败：${lastLine.replace(/^ERROR:\s*/i, '').slice(0, 180)}` : '下载失败，请稍后重试。';
}

function parseProgressLine(line) {
  const marker = 'WB_PROGRESS|';
  const at = line.indexOf(marker);
  if (at < 0) return null;
  const parts = line.slice(at + marker.length).split('|');
  if (parts.length < 5) return null;
  const percent = Number.parseFloat(String(parts[0]).replace('%', '').trim());
  return {
    percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null,
    speedText: String(parts[1] || '').trim(),
    etaText: String(parts[2] || '').trim(),
    downloadedBytes: Number(parts[3]) || null,
    totalBytes: Number(parts[4]) || null,
  };
}

function parseCookieArgs(settings, url = '', cookieFileForUrl = null) {
  const mode = settings?.cookiesMode || 'account';
  if (mode === 'account') {
    const file = url && typeof cookieFileForUrl === 'function' ? cookieFileForUrl(url) : '';
    return file && fs.existsSync(file) ? ['--cookies', file] : [];
  }
  if (mode === 'edge') return ['--cookies-from-browser', 'edge'];
  if (mode === 'chrome') return ['--cookies-from-browser', 'chrome'];
  if (mode === 'firefox') return ['--cookies-from-browser', 'firefox'];
  if (mode === 'file' && settings?.cookieFile && fs.existsSync(settings.cookieFile)) {
    return ['--cookies', settings.cookieFile];
  }
  return [];
}

function terminateTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try { child.kill(); } catch { /* ignore */ }
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try { child.kill(); } catch { /* ignore */ }
  }
}

class DownloadManager extends EventEmitter {
  constructor(options) {
    super();
    this.binDir = options.binDir;
    this.downloaderPath = options.downloaderPath || path.join(options.binDir, 'yt-dlp.exe');
    this.prefixArgs = options.prefixArgs || [];
    this.stateFile = options.stateFile;
    this.getSettings = options.getSettings;
    this.cookieFileForUrl = typeof options.cookieFileForUrl === 'function' ? options.cookieFileForUrl : null;
    this.neteaseInspect = typeof options.neteaseInspect === 'function' ? options.neteaseInspect : inspectNetease;
    this.resolvers = {
      bilibili: (options.resolvers && options.resolvers.bilibili) || resolveBilibiliVideo,
      douyin: (options.resolvers && options.resolvers.douyin) || resolveDouyinVideo,
      xiaohongshu: (options.resolvers && options.resolvers.xiaohongshu) || resolveXiaohongshuVideo,
      netease: (options.resolvers && options.resolvers.netease) || resolveNeteaseSong,
    };
    this.tasks = [];
    this.children = new Map();
    this.pending = new Map();
    // 图文/图集任务不走 yt-dlp，直接在 Node 内下载图片与音乐。
    this.imageRuns = new Map();
    this.imageRetryDelayMs = Number.isFinite(Number(options.imageRetryDelayMs))
      ? Math.max(0, Number(options.imageRetryDelayMs))
      : IMAGE_RETRY_DELAY_MS;
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : null;
    this.saveTimer = null;
    this._nextStartAt = 0;
    this._cooldownUntil = 0;
    this._cooldownReason = '';
    this._queueTimer = null;
    this._queueTicker = null;
    this._shutdown = false;
    this._load();
  }

  intervalMs() {
    const raw = Number(this.getSettings && this.getSettings()?.taskIntervalSec);
    const sec = Number.isFinite(raw) ? Math.max(0, Math.min(120, raw)) : 3;
    return Math.round(sec * 1000);
  }

  queueState() {
    const now = Date.now();
    const cooldownActive = this._cooldownUntil > now;
    const waiting = !cooldownActive && this._nextStartAt > now;
    return {
      now,
      cooldownUntil: cooldownActive ? this._cooldownUntil : 0,
      cooldownReason: cooldownActive ? this._cooldownReason : '',
      waitUntil: waiting ? this._nextStartAt : 0,
      intervalSec: this.intervalMs() / 1000,
    };
  }

  _emitQueue() {
    this.emit('queue', this.queueState());
  }

  _clearQueueTimers() {
    if (this._queueTimer) {
      clearTimeout(this._queueTimer);
      this._queueTimer = null;
    }
    if (this._queueTicker) {
      clearInterval(this._queueTicker);
      this._queueTicker = null;
    }
  }

  _armQueueTimer(delay) {
    if (this._queueTimer) clearTimeout(this._queueTimer);
    this._queueTimer = setTimeout(() => {
      this._queueTimer = null;
      this._schedule();
    }, Math.max(15, delay + 20));
    if (!this._queueTicker) {
      this._queueTicker = setInterval(() => this._emitQueue(), 1000);
    }
    this._emitQueue();
  }

  _startCooldown(reason, taskId = '') {
    const now = Date.now();
    this._cooldownUntil = Math.max(this._cooldownUntil, now + RISK_COOLDOWN_MS);
    this._cooldownReason = reason || '平台风控';
    this._emitQueue();
    this.emit('cooldown', {
      until: this._cooldownUntil,
      durationMs: RISK_COOLDOWN_MS,
      reason: this._cooldownReason,
      taskId,
    });
  }

  clearCooldown() {
    if (this._cooldownUntil) {
      this._cooldownUntil = 0;
      this._cooldownReason = '';
      this._schedule();
    }
    return { ok: true };
  }

  reschedule() {
    this._schedule();
  }

  snapshot() {
    return this.tasks.map((task) => ({ ...task }));
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : parsed.tasks;
      if (Array.isArray(list)) {
        this.tasks = list
          .filter((task) => task && typeof task.id === 'string' && typeof task.url === 'string')
          .map((task) => {
            const platform = Object.prototype.hasOwnProperty.call(PLATFORM_META, task.platform) ? task.platform : 'bilibili';
            const restored = {
              id: task.id,
              url: task.url,
              platform,
              platformLabel: PLATFORM_META[platform].label,
              title: typeof task.title === 'string' ? task.title : '待解析视频',
              uploader: typeof task.uploader === 'string' ? task.uploader : '',
              thumbnail: typeof task.thumbnail === 'string' ? task.thumbnail : '',
              duration: Number(task.duration) || 0,
              quality: typeof task.quality === 'string' ? task.quality : '1080p',
              status: typeof task.status === 'string' ? task.status : 'error',
              progress: Number(task.progress) || 0,
              speedText: '',
              etaText: '',
              downloadedBytes: 0,
              totalBytes: 0,
              stage: '',
              segment: 0,
              error: typeof task.error === 'string' ? task.error : '',
              errorDetail: typeof task.errorDetail === 'string' ? task.errorDetail : '',
              kind: task.kind === 'images' ? 'images' : 'video',
              note: typeof task.note === 'string' ? task.note : '',
              filePath: typeof task.filePath === 'string' ? task.filePath : '',
              downloadDir: typeof task.downloadDir === 'string' ? task.downloadDir : '',
              createdAt: Number(task.createdAt) || Date.now(),
              finishedAt: Number(task.finishedAt) || 0,
            };
            if (restored.status === 'downloading' || restored.status === 'queued' || restored.status === 'pausing' || restored.status === 'processing') {
              restored.status = 'error';
              restored.error = '上次退出时下载被中断，点击重试可以继续。';
              restored.progress = 0;
              restored.speedText = '';
              restored.etaText = '';
              restored.stage = '';
            }
            if (restored.status === 'cancelling') restored.status = 'error';
            return restored;
          });
      }
    } catch {
      this.tasks = [];
    }
  }

  _saveNow() {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, tasks: this.tasks }, null, 2), 'utf8');
      fs.renameSync(tmp, this.stateFile);
    } catch (error) {
      this.emit('store-error', error);
    }
  }

  _saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this._saveNow();
    }, 350);
  }

  _changed() {
    this._saveSoon();
    this.emit('update', this.snapshot());
  }

  _find(id) {
    return this.tasks.find((task) => task.id === id);
  }

  async inspect(rawText) {
    const link = parseLink(rawText);
    if (!link) {
      return { ok: false, error: '没有识别到 B站、抖音、小红书和网易云音乐的链接。' };
    }
    const settings = this.getSettings();
    if (link.platform === 'netease') {
      try {
        const cookieFile = settings.cookiesMode === 'account'
          ? (this.cookieFileForUrl ? this.cookieFileForUrl(link.url) : '')
          : (settings.cookiesMode === 'file' ? settings.cookieFile : '');
        const result = await this.neteaseInspect(link.url, { cookieFile });
        if (!result || !result.ok) {
          return { ok: false, link, error: (result && result.error) || '读取网易云音乐信息失败，请检查网络后重试。' };
        }
        return {
          ok: true,
          link,
          info: {
            kind: result.kind,
            title: result.title,
            uploader: result.uploader,
            duration: result.duration || 0,
            thumbnail: result.thumbnail,
            id: result.id,
            count: result.count || 1,
            total: result.total || result.count || 1,
            limited: Boolean(result.limited),
            extractor: 'NeteaseMusic',
          },
        };
      } catch (error) {
        return { ok: false, link, error: '读取网易云音乐信息失败，请检查网络后重试。', detail: String(error) };
      }
    }
    if (PLATFORM_META[link.platform]) {
      const meta = PLATFORM_META[link.platform];
      try {
        const cookieFile = settings.cookiesMode === 'account'
          ? (this.cookieFileForUrl ? this.cookieFileForUrl(link.url) : '')
          : (settings.cookiesMode === 'file' ? settings.cookieFile : '');
        const resolved = await this.resolvers[link.platform](link.url, { quality: settings.quality, cookieFile });
        if (!resolved.ok) return { ok: false, link, error: resolved.error || '暂时无法读取视频信息，可以直接尝试保存。' };
        return {
          ok: true,
          link,
          info: {
            title: resolved.title,
            uploader: resolved.uploader,
            duration: resolved.duration,
            thumbnail: resolved.thumbnail,
            id: resolved.id,
            extractor: meta.extractor,
          },
        };
      } catch (error) {
        return { ok: false, link, error: meta.errorPrefix, detail: String(error) };
      }
    }
    return { ok: false, link, error: '这个链接暂不支持。' };
  }

  findRecentDownload(url, now = Date.now()) {
    const target = String(url || '');
    if (!target) return null;
    for (const task of this.tasks) {
      if (!task || task.url !== target || task.status !== 'done') continue;
      const finishedAt = Number(task.finishedAt) || 0;
      if (!finishedAt || now - finishedAt > RECENT_DOWNLOAD_WINDOW_MS) continue;
      // 文件已经被移动/删除时允许重新下载。
      if (task.filePath && !fs.existsSync(task.filePath)) continue;
      return task;
    }
    return null;
  }

  _prepareDownloadDir() {
    const settings = this.getSettings();
    const downloadDir = String(settings.downloadDir || '').trim();
    if (!downloadDir) return { ok: false, error: '尚未设置保存位置。' };
    try {
      fs.mkdirSync(downloadDir, { recursive: true });
    } catch (error) {
      return { ok: false, error: '保存位置不可用，请在设置中更换文件夹。', detail: String(error) };
    }
    return { ok: true, downloadDir, settings };
  }

  _resolveQuality(payloadQuality, settingsQuality) {
    if (VIDEO_QUALITY_OPTIONS.includes(payloadQuality)) return payloadQuality;
    return VIDEO_QUALITY_OPTIONS.includes(settingsQuality) ? settingsQuality : '1080p';
  }

  _createTask(link, payload, quality, downloadDir, createdAt) {
    return {
      id: crypto.randomUUID(),
      url: link.url,
      platform: link.platform,
      platformLabel: link.platformLabel,
      title: String(payload.title || '待解析视频').trim().slice(0, 240) || '待解析视频',
      uploader: String(payload.uploader || '').trim().slice(0, 80),
      thumbnail: typeof payload.thumbnail === 'string' && /^https?:\/\//i.test(payload.thumbnail) ? payload.thumbnail : '',
      duration: Number(payload.duration) || 0,
      quality,
      status: 'queued',
      progress: 0,
      speedText: '',
      etaText: '',
      downloadedBytes: 0,
      totalBytes: 0,
      stage: '',
      segment: 0,
      error: '',
      errorDetail: '',
      kind: 'video',
      note: '',
      imageProgress: null,
      filePath: '',
      downloadDir,
      createdAt: createdAt || Date.now(),
      finishedAt: 0,
    };
  }

  _trimTasks() {
    if (this.tasks.length <= 150) return;
    // Keep active/paused tasks, trim the oldest completed records only.
    let overflow = this.tasks.length - 150;
    for (let i = this.tasks.length - 1; i >= 0 && overflow > 0; i -= 1) {
      const status = this.tasks[i].status;
      if (!ACTIVE_STATUSES.has(status) && status !== 'paused') {
        this.tasks.splice(i, 1);
        overflow -= 1;
      }
    }
  }

  addTask(payload = {}) {
    const link = parseLink(payload.url || payload.text || '');
    if (!link) return { ok: false, error: '没有识别到可下载的链接。' };
    const duplicate = this.tasks.find((task) => task.url === link.url && DUPLICATE_STATUSES.has(task.status));
    if (duplicate) return { ok: true, duplicate: true, task: { ...duplicate } };
    if (payload.allowRecent !== true) {
      const recent = this.findRecentDownload(link.url);
      if (recent) return { ok: true, duplicate: false, skippedRecent: true, task: { ...recent } };
    }

    const prep = this._prepareDownloadDir();
    if (!prep.ok) return prep;
    const quality = this._resolveQuality(payload.quality, prep.settings.quality);
    const task = this._createTask(link, payload, quality, prep.downloadDir, Date.now());
    this.tasks.unshift(task);
    this._trimTasks();
    this._saveNow();
    this._changed();
    this._schedule();
    return { ok: true, duplicate: false, task: { ...task } };
  }

  /**
   * 统一入队入口：视频平台等同于 addTask；网易云音乐链接先解析，
   * 歌单 / 专辑会展开成多首歌曲并一次性批量入队。
   */
  async addFromLink(payload = {}) {
    const link = parseLink(payload.url || payload.text || '');
    if (!link) return { ok: false, error: '没有识别到可下载的链接。' };
    if (link.platform !== 'netease') {
      const result = this.addTask(payload);
      if (!result.ok) return result;
      const duplicate = result.duplicate ? 1 : 0;
      const skippedRecent = result.skippedRecent ? 1 : 0;
      return { ...result, added: duplicate || skippedRecent ? 0 : 1, duplicate, skippedRecent, total: 1 };
    }

    const settings = this.getSettings();
    const cookieFile = settings.cookiesMode === 'account'
      ? (this.cookieFileForUrl ? this.cookieFileForUrl(link.url) : '')
      : (settings.cookiesMode === 'file' ? settings.cookieFile : '');
    let resolved;
    try {
      resolved = await this.neteaseInspect(link.url, { cookieFile });
    } catch (error) {
      return { ok: false, error: NETEASE_NETWORK_ERROR, detail: String(error) };
    }
    if (!resolved || !resolved.ok) {
      return { ok: false, error: (resolved && resolved.error) || NETEASE_NETWORK_ERROR };
    }
    const tracks = Array.isArray(resolved.tracks) && resolved.tracks.length
      ? resolved.tracks
      : [{
        id: resolved.id,
        url: resolved.url,
        title: resolved.title,
        uploader: resolved.uploader,
        thumbnail: resolved.thumbnail,
        duration: resolved.duration,
      }];
    const prep = this._prepareDownloadDir();
    if (!prep.ok) return prep;
    const quality = this._resolveQuality(payload.quality, prep.settings.quality);
    const allowRecent = payload.allowRecent === true;
    const now = Date.now();
    const newTasks = [];
    const seen = new Set();
    let duplicate = 0;
    let skippedRecent = 0;
    for (const track of tracks) {
      const url = String((track && track.url) || '').trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const active = this.tasks.find((task) => task.url === url && DUPLICATE_STATUSES.has(task.status));
      if (active) {
        duplicate += 1;
        continue;
      }
      if (!allowRecent) {
        const recent = this.findRecentDownload(url);
        if (recent) {
          skippedRecent += 1;
          continue;
        }
      }
      newTasks.push(this._createTask(
        { url, platform: 'netease', platformLabel: '网易云音乐' },
        {
          title: track.title,
          uploader: track.uploader,
          thumbnail: track.thumbnail,
          duration: track.duration,
        },
        quality,
        prep.downloadDir,
        now,
      ));
    }
    if (newTasks.length > 0) {
      this.tasks.unshift(...newTasks);
      this._trimTasks();
      this._saveNow();
      this._changed();
      this._schedule();
    }
    return {
      ok: true,
      added: newTasks.length,
      duplicate,
      skippedRecent,
      total: tracks.length,
      playlistTotal: Number(resolved.total) || tracks.length,
      limited: Boolean(resolved.limited),
      kind: resolved.kind || 'song',
      title: resolved.title || '',
      tasks: newTasks.map((task) => ({ ...task })),
    };
  }

  _buildArgs(task, infoFile = '') {
    const settings = this.getSettings();
    const binDir = this.binDir;
    const music = task.platform === 'netease';
    const progressTemplate = [
      'download:WB_PROGRESS',
      '%(progress._percent_str)s',
      '%(progress._speed_str)s',
      '%(progress._eta_str)s',
      '%(progress.downloaded_bytes)s',
      '%(progress.total_bytes)s',
    ].join('|');
    return [
      '--no-warnings',
      '--no-playlist',
      '--newline',
      '--proxy', '',
      '--progress',
      '--progress-delta', '0.2',
      '--no-simulate',
      '--windows-filenames',
      '--ffmpeg-location', binDir,
      '--retries', '5',
      '--fragment-retries', '5',
      '--socket-timeout', '25',
      '--progress-template', progressTemplate,
      '--print', 'before_dl:WB_START|%(title)s',
      '--print', 'after_move:WB_FILE|%(filepath)s',
      '-f', music ? 'bestaudio/best' : formatSelector(task.quality),
      ...(music ? [] : ['--merge-output-format', 'mp4']),
      '-P', task.downloadDir,
      '-o', music ? '%(title).80s [%(id)s].%(ext)s' : '%(title).50s [%(id)s].%(ext)s',
      ...(music ? [] : parseCookieArgs(settings, task.url, this.cookieFileForUrl)),
      ...(infoFile ? ['--load-info-json', infoFile] : ['--', task.url]),
    ];
  }

  _failTask(task, rawMessage, detail = '', forceRisk = false) {
    const settings = this.getSettings() || {};
    const message = String(rawMessage || '下载失败');
    const risk = detectRiskControl(`${message}\n${detail || ''}`) || (forceRisk ? '平台风控' : '');
    task.status = 'error';
    task.speedText = '';
    task.etaText = '';
    task.stage = '';
    task.errorDetail = String(detail || rawMessage || '').slice(-1500);
    if (risk && settings.riskCooldown !== false) {
      this._startCooldown(risk, task.id);
      const minutes = Math.max(1, Math.round(RISK_COOLDOWN_MS / 60000));
      task.error = `检测到平台限流/风控（${risk}），已自动暂停队列冷却 ${minutes} 分钟；冷却结束后点「重试」继续。`;
    } else {
      task.error = friendlyError(message, settings);
    }
    this._changed();
    this._saveNow();
  }

  _afterTaskSettled() {
    const interval = this.intervalMs();
    this._nextStartAt = interval > 0 ? Date.now() + interval : 0;
    this._schedule();
  }

  _schedule() {
    if (this._shutdown) return;
    if (this.children.size >= 1 || this.pending.size >= 1 || this.imageRuns.size >= 1) return;
    const next = this.tasks
      .filter((task) => task.status === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!next) {
      this._clearQueueTimers();
      this._nextStartAt = 0;
      this._emitQueue();
      return;
    }
    const now = Date.now();
    const delay = Math.max(
      this._cooldownUntil > now ? this._cooldownUntil - now : 0,
      this._nextStartAt > now ? this._nextStartAt - now : 0,
    );
    if (delay > 0) {
      this._armQueueTimer(delay);
      return;
    }
    this._clearQueueTimers();
    this._emitQueue();
    this._run(next);
  }

  _run(task) {
    task.status = 'downloading';
    task.progress = 0;
    task.speedText = '';
    task.etaText = '';
    task.downloadedBytes = 0;
    task.totalBytes = 0;
    task.stage = 'downloading';
    task.segment = 0;
    task.error = '';
    task.errorDetail = '';
    task.note = '';
    task.imageProgress = null;
    task.finishedAt = 0;
    this._changed();

    if (PLATFORM_META[task.platform]) {
      const meta = PLATFORM_META[task.platform];
      this._runResolved(task, {
        resolve: this.resolvers[task.platform],
        prefix: meta.prefix,
        label: meta.label,
      });
      return;
    }
    this._spawnChild(task, '');
  }

  async _runResolved(task, { resolve, prefix, label }) {
    const token = { paused: false };
    this.pending.set(task.id, token);
    const settings = this.getSettings();
    try {
      task.stage = 'resolving';
      this._changed();
      const cookieFile = settings.cookiesMode === 'account'
        ? (this.cookieFileForUrl ? this.cookieFileForUrl(task.url) : '')
        : (settings.cookiesMode === 'file' ? settings.cookieFile : '');
      const resolved = await resolve(task.url, { quality: task.quality, cookieFile });
      if (this.pending.get(task.id) === token) this.pending.delete(task.id);
      if (token.paused) { this._schedule(); return; }
      const current = this._find(task.id);
      if (!current || current.status !== 'downloading') { this._schedule(); return; }
      if (!resolved.ok) {
        const error = new Error(resolved.error || `解析${label}视频失败`);
        error.risk = Boolean(resolved.risk);
        throw error;
      }
      current.title = resolved.title || current.title;
      current.uploader = resolved.uploader || current.uploader;
      current.thumbnail = resolved.thumbnail || current.thumbnail;
      current.duration = resolved.duration || current.duration;
      if (resolved.kind === 'images') {
        current.kind = 'images';
        current.stage = '';
        current.progress = 0;
        current.error = '';
        current.errorDetail = '';
        current.note = '';
        this._changed();
        await this._runImages(current, resolved, token);
        return;
      }
      const tmpDir = path.join(path.dirname(this.stateFile), 'tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const infoFile = path.join(tmpDir, `${prefix}-${task.id}.json`);
      fs.writeFileSync(infoFile, JSON.stringify(resolved.info), 'utf8');
      current.stage = 'downloading';
      this._changed();
      this._spawnChild(current, infoFile);
    } catch (error) {
      if (this.pending.get(task.id) === token) this.pending.delete(task.id);
      if (token.paused) { this._schedule(); return; }
      const current = this._find(task.id);
      if (!current || current.status !== 'downloading') { this._schedule(); return; }
      const raw = String((error && error.message) || error || '下载失败');
      const detail = String((error && error.stack) || raw);
      this._failTask(current, raw, detail, Boolean(error && error.risk));
      this._afterTaskSettled();
    }
  }

  // 下载单个媒体文件（一张图片 / 一段背景音乐）到 targetBase.<ext>；候选 URL 依次尝试，失败整轮重试 1 次。
  async _fetchToFile(urls, targetBase, headers, run, kind, onProgress) {
    const doFetch = this.fetchImpl || ((url, init) => fetch(url, init));
    let lastError = null;
    const abortedError = () => {
      const aborted = new Error('已停止');
      aborted.aborted = true;
      return aborted;
    };
    for (let round = 0; round < 2; round += 1) {
      for (const url of urls) {
        if (run.cancelRequested || run.pauseRequested) throw abortedError();
        let filePath = '';
        const controller = new AbortController();
        run.abort = controller;
        const timeout = setTimeout(() => {
          try { controller.abort(new Error('timeout')); } catch { /* ignore */ }
        }, MEDIA_FETCH_TIMEOUT_MS);
        try {
          const res = await doFetch(url, { headers, redirect: 'follow', signal: controller.signal });
          if (!res.ok) {
            const error = new Error(`HTTP ${res.status}`);
            error.status = res.status;
            throw error;
          }
          const contentType = String(res.headers.get('content-type') || '');
          if (/text\/html|application\/json/i.test(contentType)) {
            const error = new Error('返回了非媒体内容');
            error.status = res.status;
            throw error;
          }
          if (!res.body) throw new Error('响应没有内容');
          const ext = mediaExtFor(kind, contentType, url);
          filePath = `${targetBase}.${ext}`;
          const total = Number(res.headers.get('content-length')) || 0;
          let bytes = 0;
          const counter = new Transform({
            transform(chunk, _encoding, callback) {
              if (run.cancelRequested || run.pauseRequested) {
                callback(abortedError());
                return;
              }
              bytes += chunk.length;
              if (onProgress) onProgress(bytes, total);
              callback(null, chunk);
            },
          });
          await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(filePath), { signal: controller.signal });
          if (!bytes) throw new Error('文件内容为空');
          return { filePath, ext, bytes };
        } catch (error) {
          if (filePath) removeFileQuietly(filePath);
          if (run.cancelRequested || run.pauseRequested) throw abortedError();
          if (error && error.aborted) throw error;
          lastError = error && error.name === 'AbortError' ? new Error('下载超时') : error;
        } finally {
          clearTimeout(timeout);
          if (run.abort === controller) run.abort = null;
        }
      }
      if (round === 0 && this.imageRetryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.imageRetryDelayMs));
        if (run.cancelRequested || run.pauseRequested) throw abortedError();
      }
    }
    const detail = lastError && lastError.status
      ? `HTTP ${lastError.status}`
      : String((lastError && lastError.message) || '网络错误').replace(/^fetch failed$/i, '网络连接失败');
    const error = new Error(detail);
    error.detail = detail;
    error.status = lastError && lastError.status;
    throw error;
  }

  // 图文（抖音 / 小红书）：保存为「标题 [作品ID]」文件夹，内含 01.jpg…、（实况图 01_live.mp4）、音乐.mp3、文案.txt；
  // 先写进 .part 临时目录，全部成功后再改名，失败/暂停/移除不会留下半成品。
  async _runImages(task, resolved, token) {
    const run = { abort: null, pauseRequested: false, cancelRequested: false };
    this.imageRuns.set(task.id, run);
    const settings = this.getSettings() || {};
    const rawImages = Array.isArray(resolved.images)
      ? resolved.images.filter((image) => image && Array.isArray(image.urls) && image.urls.length > 0)
      : [];
    const images = rawImages.map((image) => ({
      urls: image.urls,
      liveUrls: Array.isArray(image.liveUrls)
        ? image.liveUrls.filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url))
        : [],
    }));
    const music = resolved.music && Array.isArray(resolved.music.urls) && resolved.music.urls.length > 0 ? resolved.music : null;
    const headers = resolved.httpHeaders
      || (resolved.info && resolved.info.http_headers)
      || { 'User-Agent': 'Mozilla/5.0' };
    const downloadDir = String(task.downloadDir || settings.downloadDir || '').trim();
    const folderLabel = resolved.folderLabel || `${task.platformLabel || '抖音'}图文`;
    const baseName = imageFolderBase(resolved.title || task.title, resolved.id || task.id, folderLabel);
    const liveCount = images.filter((image) => image.liveUrls.length > 0).length;
    const totalFiles = images.length + liveCount + (music ? 1 : 0);
    const currentTask = () => this._find(task.id);
    let tmpDir = '';
    let outcome = 'error';
    let unitsDone = 0;
    let musicFailed = false;
    let musicError = '';
    let liveFailedCount = 0;
    try {
      if (!images.length) throw new Error('没有可保存的图文图片');
      if (!downloadDir) throw new Error('尚未设置保存位置。');
      fs.mkdirSync(downloadDir, { recursive: true });
      const plannedDir = uniquePath(downloadDir, baseName);
      tmpDir = `${plannedDir}.part`;
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 });
      fs.mkdirSync(tmpDir, { recursive: true });
      const padWidth = Math.max(2, String(images.length).length);
      const emitProgress = (current, force = false) => {
        const now = Date.now();
        if (!force && now - (run.lastEmitAt || 0) < 180) return;
        run.lastEmitAt = now;
        this.emit('progress', { ...current });
        this.emit('update', this.snapshot());
      };

      for (let index = 0; index < images.length; index += 1) {
        if (run.cancelRequested || run.pauseRequested) {
          outcome = run.cancelRequested ? 'cancelled' : 'paused';
          return;
        }
        const current = currentTask();
        if (!current) {
          outcome = 'cancelled';
          return;
        }
        current.kind = 'images';
        current.imageProgress = { phase: 'images', done: index, total: images.length, files: totalFiles };
        current.stage = '';
        current.speedText = '';
        current.error = '';
        current.errorDetail = '';
        current.note = '';
        this._changed();
        const seq = String(index + 1).padStart(padWidth, '0');
        const startedAt = Date.now();
        try {
          const saved = await this._fetchToFile(images[index].urls, path.join(tmpDir, seq), headers, run, 'image', (bytes, total) => {
            const fraction = total > 0 ? Math.min(1, bytes / Math.max(total, 1)) : 0.5;
            current.progress = Math.min(99, Math.round(((unitsDone + fraction) / totalFiles) * 100));
            current.speedText = formatSpeedText(bytes / Math.max(0.05, (Date.now() - startedAt) / 1000));
            current.downloadedBytes = bytes;
            current.totalBytes = total;
            emitProgress(current);
          });
          current.downloadedBytes = saved.bytes;
        } catch (error) {
          if (error && error.aborted) {
            outcome = run.cancelRequested ? 'cancelled' : 'paused';
            return;
          }
          const detail = error && error.detail ? error.detail : String((error && error.message) || '网络错误');
          const wrapped = new Error(`第 ${index + 1}/${images.length} 张图片下载失败（${detail}）`);
          wrapped.detail = detail;
          wrapped.status = error && error.status;
          throw wrapped;
        }
        unitsDone += 1;
        current.progress = Math.min(99, Math.round((unitsDone / totalFiles) * 100));
        current.speedText = '';
        this._changed();

        // 实况图动态片段（小红书 Live Photo）属于附加内容：下载失败保留静帧，最后在完成状态里提示。
        if (images[index].liveUrls.length > 0) {
          current.imageProgress = { phase: 'live', done: index, total: images.length, files: totalFiles };
          current.speedText = '';
          this._changed();
          const liveStartedAt = Date.now();
          try {
            const savedLive = await this._fetchToFile(images[index].liveUrls, path.join(tmpDir, `${seq}_live`), headers, run, 'video', (bytes, total) => {
              const fraction = total > 0 ? Math.min(1, bytes / Math.max(total, 1)) : 0.5;
              current.progress = Math.min(99, Math.round(((unitsDone + fraction) / totalFiles) * 100));
              current.speedText = formatSpeedText(bytes / Math.max(0.05, (Date.now() - liveStartedAt) / 1000));
              current.downloadedBytes = bytes;
              current.totalBytes = total;
              emitProgress(current);
            });
            current.downloadedBytes = savedLive.bytes;
          } catch (error) {
            if (error && error.aborted) {
              outcome = run.cancelRequested ? 'cancelled' : 'paused';
              return;
            }
            liveFailedCount += 1;
          }
          unitsDone += 1;
          current.progress = Math.min(99, Math.round((unitsDone / totalFiles) * 100));
          current.speedText = '';
          this._changed();
        }
      }

      if (music) {
        if (run.cancelRequested || run.pauseRequested) {
          outcome = run.cancelRequested ? 'cancelled' : 'paused';
          return;
        }
        const current = currentTask();
        if (!current) {
          outcome = 'cancelled';
          return;
        }
        current.imageProgress = { phase: 'music', done: images.length, total: images.length, files: totalFiles };
        current.speedText = '';
        this._changed();
        const startedAt = Date.now();
        try {
          const saved = await this._fetchToFile(music.urls, path.join(tmpDir, '音乐'), headers, run, 'audio', (bytes, total) => {
            const fraction = total > 0 ? Math.min(1, bytes / Math.max(total, 1)) : 0.5;
            current.progress = Math.min(99, Math.round(((unitsDone + fraction) / totalFiles) * 100));
            current.speedText = formatSpeedText(bytes / Math.max(0.05, (Date.now() - startedAt) / 1000));
            current.downloadedBytes = bytes;
            current.totalBytes = total;
            emitProgress(current);
          });
          current.downloadedBytes = saved.bytes;
        } catch (error) {
          if (error && error.aborted) {
            outcome = run.cancelRequested ? 'cancelled' : 'paused';
            return;
          }
          // 背景音乐属于附加内容：下载失败不丢图片，任务仍算成功，在完成状态里提示。
          musicFailed = true;
          musicError = error && error.detail ? error.detail : String((error && error.message) || '网络错误');
        }
      }

      if (run.cancelRequested || run.pauseRequested) {
        outcome = run.cancelRequested ? 'cancelled' : 'paused';
        return;
      }
      const current = currentTask();
      if (!current) {
        outcome = 'cancelled';
        return;
      }

      // 文案.txt：标题、作者、链接与完整文案，方便以后回看。
      try {
        const lines = [];
        if (resolved.title) lines.push(`标题：${resolved.title}`);
        if (resolved.uploader) lines.push(`作者：${resolved.uploader}`);
        const link = resolved.webpageUrl || (resolved.info && resolved.info.webpage_url) || taskWebUrl(task.platform, resolved.id);
        if (link) lines.push(`链接：${link}`);
        const description = String((resolved.info && resolved.info.description) || '').trim();
        if (description) lines.push('', description);
        if (liveFailedCount > 0) lines.push('', `（有 ${liveFailedCount} 段实况动图未能保存，已保留静帧图片。）`);
        if (musicFailed) lines.push('', `（背景音乐未能保存：${musicError}）`);
        fs.writeFileSync(path.join(tmpDir, '文案.txt'), `${lines.join('\r\n')}\r\n`, 'utf8');
      } catch (error) {
        const wrapped = new Error(`写入文案失败（${error.code || error.message || '磁盘错误'}）`);
        wrapped.detail = String((error && error.message) || error);
        throw wrapped;
      }

      // 全部成功后再改名为正式文件夹。
      const finalDir = uniquePath(downloadDir, baseName);
      try {
        fs.renameSync(tmpDir, finalDir);
      } catch (error) {
        const wrapped = new Error(`保存文件夹失败（${error.code || error.message || '磁盘错误'}）`);
        wrapped.detail = String((error && error.message) || error);
        throw wrapped;
      }
      tmpDir = '';
      current.filePath = finalDir;
      current.kind = 'images';
      current.status = 'done';
      current.progress = 100;
      current.speedText = '';
      current.etaText = '';
      current.stage = '';
      current.imageProgress = null;
      current.error = '';
      const notes = [];
      if (liveFailedCount > 0) notes.push(`${liveFailedCount} 段实况动图未能保存`);
      if (musicFailed) notes.push('音乐未能保存');
      current.errorDetail = musicFailed ? `音乐未能保存：${musicError}` : (liveFailedCount > 0 ? `实况动图未能保存 ${liveFailedCount} 段` : '');
      current.note = notes.join('，');
      current.finishedAt = Date.now();
      outcome = 'done';
      this._changed();
      this._saveNow();
      this.emit('completed', { ...current });
    } catch (error) {
      if (run.cancelRequested || run.pauseRequested) {
        outcome = run.cancelRequested ? 'cancelled' : 'paused';
      } else {
        outcome = 'error';
        const current = currentTask();
        if (current) {
          const raw = String((error && error.message) || '图文下载失败');
          const detail = String((error && error.detail) || raw);
          if (detectRiskControl(`${raw}\n${detail}`) && settings.riskCooldown !== false) {
            this._failTask(current, raw, detail, true);
          } else {
            current.status = 'error';
            current.speedText = '';
            current.etaText = '';
            current.stage = '';
            current.imageProgress = null;
            current.error = raw;
            current.errorDetail = detail.slice(-1500);
            this._changed();
            this._saveNow();
          }
        }
      }
    } finally {
      if (tmpDir) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); } catch { /* ignore */ }
      }
      this.imageRuns.delete(task.id);
      if (outcome === 'paused' || outcome === 'cancelled') this._schedule();
      else this._afterTaskSettled();
    }
  }

  _spawnChild(task, infoFile = '') {
    let child;
    try {
      child = spawn(this.downloaderPath, [...this.prefixArgs, ...this._buildArgs(task, infoFile)], {
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      });
    } catch (error) {
      removeFileQuietly(infoFile);
      task.status = 'error';
      task.error = '下载内核启动失败，请重新安装程序。';
      task.errorDetail = String(error);
      this._changed();
      this._afterTaskSettled();
      return;
    }

    const controller = {
      child,
      infoFile,
      pauseRequested: false,
      cancelRequested: false,
      stderr: '',
      tail: [],
      stdoutBuffer: '',
      stderrBuffer: '',
      stdoutDecoder: new StringDecoder('utf8'),
      stderrDecoder: new StringDecoder('utf8'),
    };
    this.children.set(task.id, controller);

    const processLine = (rawLine) => {
      const line = rawLine.replace(/\r$/, '');
      if (!line) return;
      if (!line.startsWith('WB_PROGRESS|')) {
        controller.tail.push(line);
        if (controller.tail.length > 15) controller.tail.shift();
      }
      if (line.startsWith('WB_START|')) {
        const title = line.slice('WB_START|'.length).trim();
        if (title && (task.title === '待解析视频' || !task.title)) task.title = title.slice(0, 240);
        this._changed();
        return;
      }
      if (line.startsWith('WB_FILE|')) {
        const filePath = line.slice('WB_FILE|'.length).trim();
        if (filePath) task.filePath = filePath;
        return;
      }
      if (line.includes('WB_PROGRESS|')) {
        if (task.stage === 'merging') return;
        const progress = parseProgressLine(line);
        if (!progress) return;
        if (progress.percent !== null) {
          if (progress.percent > task.progress + 2) {
            // A new media stream may begin after the first one reached 100%.
            if (task.progress >= 99 && progress.percent < 50) task.segment += 1;
          }
          task.progress = progress.percent;
        }
        task.speedText = progress.speedText && !/unknown|^na$/i.test(progress.speedText) ? progress.speedText : '';
        task.etaText = progress.etaText && !/^na$/i.test(progress.etaText) ? progress.etaText : '';
        task.downloadedBytes = progress.downloadedBytes || 0;
        task.totalBytes = progress.totalBytes || 0;
        this.emit('progress', { ...task });
        // 进度只是界面展示：不从进度回调里反复重写 tasks.json（状态变化时仍会立即保存）。
        this.emit('update', this.snapshot());
        return;
      }
      if (/\[Merger\]|Merging formats|\[VideoRemuxer\]|\[FixupM3u8\]|\[VideoConvertor\]/.test(line)) {
        if (task.status === 'downloading') {
          task.stage = 'merging';
          task.progress = 100;
          task.speedText = '';
          task.etaText = '';
          this._changed();
        }
      }
    };

    child.stdout.on('data', (chunk) => {
      controller.stdoutBuffer += controller.stdoutDecoder.write(chunk);
      const lines = controller.stdoutBuffer.split('\n');
      controller.stdoutBuffer = lines.pop() || '';
      lines.forEach(processLine);
    });
    child.stderr.on('data', (chunk) => {
      const decoded = controller.stderrDecoder.write(chunk);
      controller.stderr += decoded;
      controller.stderrBuffer += decoded;
      const lines = controller.stderrBuffer.split('\n');
      controller.stderrBuffer = lines.pop() || '';
      lines.forEach((line) => {
        const text = line.trim();
        if (text) {
          controller.tail.push(text);
          if (controller.tail.length > 15) controller.tail.shift();
        }
      });
    });
    child.on('error', (error) => {
      controller.stderr += `\n${String(error)}`;
    });
    child.on('close', (code) => {
      // Flush decoders and a final line that did not end with a newline.
      const outTail = controller.stdoutDecoder.end();
      if (outTail) controller.stdoutBuffer += outTail;
      if (controller.stdoutBuffer.trim()) processLine(controller.stdoutBuffer);
      const errTail = controller.stderrDecoder.end();
      if (errTail) {
        controller.stderr += errTail;
        controller.stderrBuffer += errTail;
      }
      if (controller.stderrBuffer.trim()) controller.stderr += `\n${controller.stderrBuffer.trim()}`;
      this.children.delete(task.id);
      removeFileQuietly(controller.infoFile);
      const current = this._find(task.id);
      if (!current) {
        this._schedule();
        return;
      }
      if (controller.cancelRequested) {
        this._schedule();
        return;
      }
      if (controller.pauseRequested) {
        current.status = 'paused';
        current.speedText = '';
        current.etaText = '';
        current.stage = '';
        current.error = '';
        this._changed();
        this._schedule();
        return;
      }
      if (code === 0) {
        current.status = 'done';
        current.progress = 100;
        current.speedText = '';
        current.etaText = '';
        current.stage = '';
        current.error = '';
        current.errorDetail = '';
        current.finishedAt = Date.now();
        this._changed();
        this._saveNow();
        this.emit('completed', { ...current });
      } else {
        const detail = `${controller.stderr}\n${controller.tail.join('\n')}`.trim();
        this._failTask(current, detail || `exit code ${code}`, detail || `exit code ${code}`);
      }
      this._afterTaskSettled();
    });
  }

  pauseTask(id) {
    const task = this._find(id);
    if (!task) return { ok: false };
    if (task.status === 'queued') {
      task.status = 'paused';
      this._changed();
      return { ok: true };
    }
    const pending = this.pending.get(id);
    if (task.status === 'downloading' && pending) {
      pending.paused = true;
      this.pending.delete(id);
      task.status = 'paused';
      task.progress = 0;
      task.speedText = '';
      task.etaText = '';
      task.stage = '';
      this._changed();
      return { ok: true };
    }
    const imageRun = this.imageRuns.get(id);
    if (task.status === 'downloading' && imageRun) {
      imageRun.pauseRequested = true;
      if (imageRun.abort) {
        try { imageRun.abort.abort(); } catch { /* ignore */ }
      }
      task.status = 'paused';
      task.progress = 0;
      task.speedText = '';
      task.etaText = '';
      task.stage = '';
      task.imageProgress = null;
      this._changed();
      return { ok: true };
    }
    const controller = this.children.get(id);
    if (task.status === 'downloading' && controller) {
      controller.pauseRequested = true;
      task.status = 'pausing';
      this._changed();
      terminateTree(controller.child);
      return { ok: true };
    }
    return { ok: false };
  }

  resumeTask(id) {
    const task = this._find(id);
    if (!task) return { ok: false };
    if (task.status === 'paused' || task.status === 'error') {
      task.status = 'queued';
      task.error = '';
      task.errorDetail = '';
      task.progress = 0;
      this._changed();
      this._schedule();
      return { ok: true };
    }
    return { ok: false };
  }

  retryTask(id) {
    return this.resumeTask(id);
  }

  removeTask(id) {
    const index = this.tasks.findIndex((task) => task.id === id);
    if (index < 0) return { ok: false };
    const task = this.tasks[index];
    const pending = this.pending.get(id);
    if (pending) {
      pending.paused = true;
      this.pending.delete(id);
    }
    const controller = this.children.get(id);
    if (controller) {
      controller.cancelRequested = true;
      terminateTree(controller.child);
    }
    const imageRun = this.imageRuns.get(id);
    if (imageRun) {
      imageRun.cancelRequested = true;
      if (imageRun.abort) {
        try { imageRun.abort.abort(); } catch { /* ignore */ }
      }
    }
    this.tasks.splice(index, 1);
    this._changed();
    this._saveNow();
    if (!controller && !imageRun) this._schedule();
    return { ok: true };
  }

  shutdown() {
    this._shutdown = true;
    this._clearQueueTimers();
    for (const pending of this.pending.values()) pending.paused = true;
    this.pending.clear();
    for (const controller of this.children.values()) {
      controller.cancelRequested = true;
      terminateTree(controller.child);
    }
    for (const run of this.imageRuns.values()) {
      run.cancelRequested = true;
      if (run.abort) {
        try { run.abort.abort(); } catch { /* ignore */ }
      }
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this._saveNow();
  }
}

module.exports = {
  DownloadManager,
  ACTIVE_STATUSES,
  formatSelector,
  friendlyError,
  detectRiskControl,
  RISK_COOLDOWN_MS,
  RECENT_DOWNLOAD_WINDOW_MS,
  browserNameFor,
  parseProgressLine,
  parseCookieArgs,
  sanitizeFileStem,
  imageFolderBase,
  taskWebUrl,
  uniquePath,
  mediaExtFor,
  PLATFORM_META,
};
