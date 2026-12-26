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
  const src = read('build_tools/sysprobe.py');
  assert.match(src, /kernel32\.QueryFullProcessImageNameW/, '应通过进程映像名识别前台窗口所属程序');
  for (const name of ['startmenuexperiencehost.exe', 'searchhost.exe', 'searchapp.exe', 'shellexperiencehost.exe']) {
    assert.ok(src.includes(`"${name}"`), `弹层进程表应包含 ${name}`);
  }
  assert.match(src, /cls\.startswith\("Xaml"\) or cls\.startswith\("Windows\.UI\."\)/, '类名以 Xaml / Windows.UI. 开头也视作系统弹层');
  assert.match(src, /if proc in POPUP_PROCESS_NAMES:\s*\n\s*return True/, '壳层进程应判定为弹层');
  assert.match(src, /if proc == "explorer\.exe":\s*\n\s*return True/, 'explorer 承载的托盘展开/任务栏菜单应判定为弹层');
  assert.match(src, /NORMAL_EXPLORER_CLASSES = \{[\s\S]*?"CabinetWClass"[\s\S]*?"Shell_TrayWnd"/, '普通资源管理器窗口与任务栏本身不能被误判为弹层');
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
});
