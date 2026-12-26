'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('sysprobe 内置 z 序守卫线程，按 --bar-hwnd / --bar-title 启用', () => {
  const src = read('build_tools/sysprobe/main.go');
  assert.match(src, /func barGuardLoop\(/, '应有守卫循环');
  assert.match(src, /--bar-hwnd=/, '应解析 --bar-hwnd 参数');
  assert.match(src, /--bar-title=/, '应解析 --bar-title 兜底参数');
  assert.match(src, /swpNoActivate\|swpNoOwnerZOrder/, '重新置顶时不激活窗口且不改变归属层级');
  assert.match(src, /go barGuardLoop\(guardHwnd, guardTitle\)/, '非 --once 时启动守卫协程');
  // 只在任务栏盖住输入条时抬手，浮层/开始菜单等其它置顶窗口不抢。
  assert.match(src, /taskbarClasses\[className\(root\)\]/);
});

test('探针缓存最后一次有效的托盘边界，回退时不把输入条甩到右侧', () => {
  const src = read('build_tools/sysprobe/main.go');
  assert.match(src, /trayCache\s*=\s*map\[uintptr\]int32\{\}/);
  assert.match(src, /cached, exists := trayCache\[hwnd\]/);
  assert.match(src, /TrayFallback bool\s+`json:"trayFallback"`/);
  const layout = read('src/bar-layout.js');
  assert.match(layout, /trayFallback: Boolean\(taskbar\.trayFallback\)/);
  assert.match(layout, /if \(bar\.trayFallback\) \{\s*\/\/ The probe lost the tray children/);
});

test('SysProbe 把额外参数传给 sysprobe 进程', () => {
  const src = read('src/sysprobe.js');
  assert.match(src, /this\.args = Array\.isArray\(options\.args\)/);
  assert.match(src, /spawn\(this\.probePath, this\.args,/);
});

test('main.js 先建输入条窗口再启动探针，并传句柄与标题', () => {
  const main = read('src/main.js');
  assert.match(main, /function barNativeHandle\(\)/);
  assert.match(main, /--bar-hwnd=\$\{barHwnd\}/);
  assert.match(main, /--bar-title=\$\{BAR_TITLE\}/);
  const body = main.slice(main.indexOf('app.whenReady().then('));
  const idxWindow = body.indexOf('createBarWindow();');
  const idxProbe = body.indexOf('setupProbe();');
  assert.ok(idxWindow > -1 && idxProbe > -1, '应同时调用 createBarWindow 与 setupProbe');
  assert.ok(idxWindow < idxProbe, '必须先创建输入条窗口（拿到 HWND）再启动探针');
});

test('探针更新合并防抖，避免任务栏几何抖动时输入条来回跳', () => {
  const main = read('src/main.js');
  assert.match(main, /function scheduleBarUpdate\(/);
  assert.match(main, /function flushBarUpdate\(/);
  assert.match(main, /BAR_LAYOUT_DEBOUNCE_MS = 45/);
  const handler = main.slice(main.indexOf('function handleProbeChange('), main.indexOf('function setupProbe('));
  assert.match(handler, /scheduleBarUpdate\(\)/);
  assert.match(handler, /if \(taskbarRebuilt \|\| popupClosed \|\| fullscreenExited\) \{\s*flushBarUpdate\(\);/);
  assert.match(main, /if \(barLayoutTimer\) \{ clearTimeout\(barLayoutTimer\); barLayoutTimer = null; \}/);
});

test('sysprobe 带守卫参数可正常启动并持续输出', async () => {
  const exe = path.join(root, 'bin', 'sysprobe', 'sysprobe.exe');
  assert.ok(fs.existsSync(exe), '缺少 bin/sysprobe/sysprobe.exe');
  if (process.platform !== 'win32') return;
  const once = spawnSync(exe, ['--once', '--bar-hwnd=0', '--bar-title=不存在'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(once.status, 0, `sysprobe --once 失败: ${once.stderr}`);
  const payload = JSON.parse(once.stdout.trim().split(/\r?\n/)[0]);
  assert.ok(Array.isArray(payload.taskbars));

  const child = spawn(exe, ['--bar-hwnd=0', '--bar-title=不存在'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const first = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('sysprobe 未在 6 秒内输出')), 6000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (buf.includes('\n')) {
          clearTimeout(timer);
          resolve(buf.split('\n')[0]);
        }
      });
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
    });
    assert.ok(Array.isArray(JSON.parse(first).taskbars), '持续模式应输出任务栏信息');
  } finally {
    try { child.kill(); } catch { /* ignore */ }
  }
});
