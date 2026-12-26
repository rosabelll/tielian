'use strict';

/**
 * 生成 GitHub Release 更新文件（latest.json + 增量 asar + 可选全量 zip）。
 *
 * 用法：
 *   node scripts/make-update.js --repo owner/repo --notes "更新说明"
 *   node scripts/make-update.js --repo owner/repo --notes-file docs/notes.md --full
 *
 * 首次发布（或 Electron / ffmpeg / yt-dlp / sysprobe 等运行环境有变化）时加 --full，
 * 并把 package.json 的 updateBase 改成当前版本。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { normalizeRepo, compareVersions } = require('../src/updater');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { full: false, repo: '', notes: '', notesFile: '', releaseDir: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--full') args.full = true;
    else if (item === '--repo') args.repo = argv[++i] || '';
    else if (item === '--notes') args.notes = argv[++i] || '';
    else if (item === '--notes-file') args.notesFile = argv[++i] || '';
    else if (item === '--release-dir') args.releaseDir = argv[++i] || '';
    else if (item === '--help' || item === '-h') {
      console.log('用法: node scripts/make-update.js --repo owner/repo --notes "更新说明" [--full] [--notes-file path] [--release-dir path]');
      process.exit(0);
    }
  }
  return args;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    while (true) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function findTar() {
  const candidates = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'tar';
}

function createFullZip(winUnpackedDir, zipPath) {
  const tar = findTar();
  const result = spawnSync(tar, [
    '-a', '-c', '-f', zipPath,
    '--exclude', 'data',
    '--exclude', 'downloads',
    '--exclude', '*.log',
    '.',
  ], {
    cwd: winUnpackedDir,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 1024 * 1024 * 32,
  });
  if (result.status !== 0) {
    throw new Error(`压缩全量包失败（${tar} 退出码 ${result.status}）：${result.stderr || result.stdout || ''}`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  if (!version) throw new Error('package.json 缺少 version');
  const updateBase = String(pkg.updateBase || '').trim();
  if (!updateBase) throw new Error('package.json 缺少 updateBase（填写补丁可用的最低基线版本，例如 0.3.8）');

  const repo = normalizeRepo(args.repo || pkg.updateRepo || '');
  if (!repo) throw new Error('请通过 --repo 指定 GitHub 仓库（或在 package.json 的 updateRepo 填写），例如 --repo yourname/tielian');

  let notes = String(args.notes || '').trim();
  if (!notes && args.notesFile) {
    const file = path.resolve(ROOT, args.notesFile);
    if (!fs.existsSync(file)) throw new Error(`找不到更新说明文件：${file}`);
    notes = fs.readFileSync(file, 'utf8').trim();
  }
  if (!notes) notes = '功能更新与问题修复';

  const winUnpacked = path.resolve(ROOT, args.releaseDir || path.join(`release-${version}`, 'win-unpacked'));
  const exePath = path.join(winUnpacked, '贴链一下.exe');
  const asarPath = path.join(winUnpacked, 'resources', 'app.asar');
  if (!fs.existsSync(exePath) || !fs.existsSync(asarPath)) {
    throw new Error(`未找到打包目录或 app.asar：${winUnpacked}\n请先执行 electron-builder 打包。`);
  }

  const outRoot = path.join(ROOT, 'dist-update');
  const outDir = path.join(outRoot, `v${version}`);
  fs.mkdirSync(outDir, { recursive: true });

  const releaseBase = `https://github.com/${repo}/releases/download/v${version}`;

  // 1) 补丁包：完整的 app.asar，仅适用于 >= updateBase 的版本
  let patch = null;
  const asarName = `app-${version}.asar`;
  const asarOut = path.join(outDir, asarName);
  fs.copyFileSync(asarPath, asarOut);
  if (compareVersions(version, updateBase) > 0) {
    const sha256 = sha256File(asarOut);
    const size = fs.statSync(asarOut).size;
    patch = { url: `${releaseBase}/${asarName}`, size, sha256 };
    console.log(`补丁包: ${path.relative(ROOT, asarOut)} (${(size / 1024).toFixed(0)} KB, sha256 ${sha256.slice(0, 12)}…)`);
  } else {
    console.log('当前版本等于 updateBase（运行环境基线），不生成补丁包');
  }

  // 2) 全量包：仅在 --full 时重新生成，否则沿用上一次的
  const previousManifestPath = path.join(outRoot, 'latest.json');
  let full = null;
  if (args.full) {
    const zipName = `tielian-${version}-full.zip`;
    const zipOut = path.join(outDir, zipName);
    console.log('正在生成全量包（体积较大，可能需要几十秒）…');
    createFullZip(winUnpacked, zipOut);
    const sha256 = sha256File(zipOut);
    const size = fs.statSync(zipOut).size;
    full = { url: `${releaseBase}/${zipName}`, size, sha256 };
    console.log(`全量包: ${path.relative(ROOT, zipOut)} (${(size / 1024 / 1024).toFixed(1)} MB, sha256 ${sha256.slice(0, 12)}…)`);
  } else if (fs.existsSync(previousManifestPath)) {
    const previous = JSON.parse(fs.readFileSync(previousManifestPath, 'utf8'));
    if (previous && previous.full && previous.full.url) {
      full = previous.full;
      console.log(`沿用全量包: ${full.url}`);
    }
  }
  if (!full && !patch) throw new Error('没有可用的更新包：首次发布请加 --full');
  if (!full) console.warn('警告：没有全量包信息，低于 updateBase 的旧版本将无法自动更新。');

  const manifest = {
    version,
    notes,
    publishedAt: new Date().toISOString(),
    minPatchVersion: updateBase,
    patch,
    full,
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestOut = path.join(outDir, 'latest.json');
  fs.writeFileSync(manifestOut, manifestText, 'utf8');
  fs.writeFileSync(previousManifestPath, manifestText, 'utf8');

  const uploads = ['latest.json'];
  if (patch) uploads.push(asarName);
  if (args.full) uploads.push(`tielian-${version}-full.zip`);
  const uploadPaths = uploads.map((name) => path.relative(ROOT, path.join(outDir, name)).replace(/\\/g, '/'));
  console.log('\n=== 生成完成 ===');
  console.log(`输出目录: ${outDir}`);
  console.log(`仓库: ${repo}  版本: v${version}  updateBase: ${updateBase}`);
  console.log('\n下一步：把下面文件上传到 GitHub Release（标签 v' + version + '）：');
  for (const name of uploads) console.log(`  - ${path.join(outDir, name)}`);
  console.log('\n可以用 gh 命令一次完成发布（把备注换成你的更新说明）：');
  const notesArg = JSON.stringify(notes);
  console.log(`  gh release create v${version} --repo ${repo} --title "v${version}" --notes ${notesArg} ${uploadPaths.join(' ')}`);
  console.log('\n注意：latest.json 必须作为 Release 的附件上传（应用会从 releases/latest/download/latest.json 读取）。');
}

try {
  main();
} catch (error) {
  console.error(`生成失败：${error.message}`);
  process.exit(1);
}
