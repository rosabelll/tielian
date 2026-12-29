'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const binDir = path.join(root, 'bin');

// 0.5.3 精简版 ffmpeg 是 MinGW 动态链接构建，依赖 libwinpthread-1.dll。
// 必须随包放在 bin/ 里：开发机因 Git Bash 的 PATH 能找到该 DLL 而看不出问题，
// 但用户电脑上没有 MinGW 时会启动失败（exit 127），yt-dlp 无法合并音视频，
// 结果就是下载目录里留下分离的视频轨与音频轨（例如 .mp4 + .m4a）。
test('打包配置包含 ffmpeg 运行所需的 libwinpthread-1.dll', () => {
  const dll = path.join(binDir, 'libwinpthread-1.dll');
  assert.equal(fs.existsSync(dll), true, 'bin/libwinpthread-1.dll 缺失，ffmpeg 在未装 MinGW 的电脑上无法启动');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const filter = pkg.build.extraResources[0].filter;
  assert.ok(filter.includes('libwinpthread-1.dll'), 'extraResources.filter 必须包含 libwinpthread-1.dll');
  assert.ok(filter.includes('ffmpeg.exe'));
  assert.ok(filter.includes('ffprobe.exe'));
});

test('构建脚本静态链接 winpthreads，避免再次产生 DLL 依赖', () => {
  const script = fs.readFileSync(path.join(root, 'build_tools', 'build-ffmpeg.sh'), 'utf8');
  assert.match(script, /--extra-ldflags="[^"]*-static\b/);
});

test('干净 PATH（不含 MinGW）下 ffmpeg / ffprobe 仍能启动', { skip: process.platform !== 'win32' }, () => {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const cleanPath = [path.join(systemRoot, 'System32'), systemRoot].join(path.delimiter);
  const env = {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: cleanPath,
    TEMP: os.tmpdir(),
    TMP: os.tmpdir(),
  };
  for (const [exe, marker] of [['ffmpeg.exe', /ffmpeg version/i], ['ffprobe.exe', /ffprobe version/i]]) {
    const result = spawnSync(path.join(binDir, exe), ['-version'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, `${exe} 在干净 PATH 下启动失败：${result.stderr || result.error || ''}`);
    assert.match(`${result.stdout}\n${result.stderr}`, marker);
  }
});
