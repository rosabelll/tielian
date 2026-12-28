'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { describeSystem } = require('../src/system-info');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('启动日志写明系统版本、内核构建号与 Electron 版本', () => {
  const main = read('src/main.js');
  assert.match(main, /const os = require\('node:os'\)/);
  assert.match(main, /system=\$\{describeSystem\(\{ release: os\.release\(\), electron: process\.versions\.electron \}\)\}/);

  const win10 = describeSystem({ platform: 'win32', release: '10.0.19045', arch: 'x64', electron: '45.8.2' });
  assert.match(win10, /win32 kernel=10\.0\.19045 Windows 10 arch=x64 electron=45\.8\.2/);
  const win11 = describeSystem({ platform: 'win32', release: '10.0.22631', arch: 'x64', electron: '45.8.2' });
  assert.match(win11, /kernel=10\.0\.22631 Windows 11/);
  const win11New = describeSystem({ platform: 'win32', release: '10.0.26100', arch: 'x64', electron: '45.8.2' });
  assert.match(win11New, /Windows 11/);
  const other = describeSystem({ platform: 'linux', release: '6.8.0', arch: 'x64', electron: '45.8.2' });
  assert.ok(!other.includes('Windows'), '非 Windows 平台不应标注 Windows 版本');
});

test('系统弹层检测兜底：Win11 新壳层进程与 XAML 类名都按弹层处理', () => {
  const src = read('build_tools/sysprobe/main.go');
  assert.match(src, /pQueryFullProcessImageNameW/, '应通过进程映像名识别前台窗口所属程序');
  for (const name of ['startmenuexperiencehost.exe', 'searchhost.exe', 'searchapp.exe', 'shellexperiencehost.exe']) {
    assert.ok(src.includes(`"${name}"`), `弹层进程表应包含 ${name}`);
  }
  assert.match(src, /strings\.HasPrefix\(cls, "Xaml"\) \|\| strings\.HasPrefix\(cls, "Windows\.UI\."\)/, '类名以 Xaml / Windows.UI. 开头也视作系统弹层');
  assert.match(src, /if popupProcessNames\[proc\] \{\s*return true/, '壳层进程应判定为弹层');
  assert.match(src, /if proc == "explorer\.exe" \{\s*return true/, 'explorer 承载的托盘展开/任务栏菜单应判定为弹层');
  assert.match(src, /normalExplorerClasses = map\[string\]bool\{[\s\S]*?"CabinetWClass"[\s\S]*?"Shell_TrayWnd"/, '普通资源管理器窗口与任务栏本身不能被误判为弹层');
});

test('全屏检测：保留标题样式但覆盖整个显示器的窗口（如剪映全屏预览）也按全屏处理', () => {
  const src = read('build_tools/sysprobe/main.go');
  assert.match(src, /if taskbarAutohide\(\) \{\s*return shellStateIsFullscreen\(shellFullscreenState\(\)\)/);
  assert.match(src, /\(l <= ml\+1 && t <= mt\+1 && rr >= mr-1 && b >= mb-1\)/);
  assert.match(src, /func otherProcessWindowFullscreen/);
});

test('随程序分发的 sysprobe 可执行程序支持壳层弹层检测字段', () => {
  const exe = path.join(root, 'bin', 'sysprobe', 'sysprobe.exe');
  assert.ok(fs.existsSync(exe), '缺少 bin/sysprobe/sysprobe.exe');
  if (process.platform !== 'win32') return;
  const result = spawnSync(exe, ['--once'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(result.status, 0, `sysprobe --once 退出码 ${result.status}: ${result.stderr}`);
  const payload = JSON.parse(result.stdout.trim().split(/\r?\n/)[0]);
  assert.ok(Array.isArray(payload.taskbars), '输出应包含 taskbars');
  assert.equal(typeof payload.shellPopup, 'boolean', '输出应包含 shellPopup 字段');
  assert.equal(typeof payload.fgFull, 'boolean', '输出应包含 fgFull 字段');
  assert.ok(payload.taskbars.length > 0, '应至少有一条任务栏');
  assert.ok(payload.taskbars.every((bar) => typeof bar.fullscreen === 'boolean'), '每条任务栏应包含 fullscreen 字段');
});
