'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

function fnBody(name, endMarker) {
  const start = main.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `缺少函数 ${name}`);
  const end = endMarker ? main.indexOf(endMarker, start) : -1;
  return end > start ? main.slice(start, end) : main.slice(start, start + 1600);
}

test('主面板按需创建：启动只建输入条，第一次打开/弹教程或公告时才创建', () => {
  // 启动流程里不再无条件 createWindow()
  assert.match(main, /createBarWindow\(\);\s*setupProbe\(\);/);
  assert.ok(!main.includes('createWindow();\n    createBarWindow();'), '启动时不应提前创建主面板');
  const show = fnBody('showWindow');
  assert.match(show, /ensureMainWindow\(\)/);
  const ensure = fnBody('ensureMainWindow');
  assert.match(ensure, /if \(mainWindow && !mainWindow\.isDestroyed\(\)\) return mainWindow;/);
  assert.match(ensure, /createWindow\(\);/);
  // 教程与公告不再依赖“窗口已存在”，showWindow 会在需要时创建
  const tutorial = fnBody('showPendingTutorial', 'function showPendingChangelog');
  assert.ok(!tutorial.includes('!mainWindow'), '首启教程不应再要求主窗口已存在');
  assert.match(tutorial, /showWindow\('tutorial'\)/);
  const changelog = fnBody('showPendingChangelog', 'function hideWindow');
  assert.ok(!changelog.includes('!mainWindow'), '更新公告不应再要求主窗口已存在');
  assert.match(changelog, /showWindow\('changelog'\)/);
});

test('主面板隐藏 5 分钟且无进行中任务时回收，显示时取消回收', () => {
  assert.match(main, /const MAIN_IDLE_RECYCLE_MS = 5 \* 60 \* 1000;/);
  const recycle = fnBody('scheduleMainRecycle', 'function revealMainWindow');
  assert.match(recycle, /mainWindow\.isVisible\(\) \|\| mainDrag/);
  assert.match(recycle, /some\(\(task\) => \['queued', 'downloading', 'pausing', 'processing'\]\.includes\(task\.status\)\)/);
  assert.match(recycle, /win\.destroy\(\)/);
  assert.match(recycle, /logLine\('main window recycled while hidden'\)/);
  // 隐藏时安排回收，显示/打开时取消
  assert.match(main, /mainWindow\.on\('hide', \(\) => \{[\s\S]*?scheduleMainRecycle\(\);[\s\S]*?\}\);/);
  assert.match(main, /mainWindow\.on\('show', \(\) => \{[\s\S]*?cancelMainRecycle\(\);[\s\S]*?\}\);/);
  assert.match(main, /function showWindow\(trigger = 'open'\) \{[\s\S]*?cancelMainRecycle\(\);[\s\S]*?revealMainWindow\(trigger\);/);
  // 主面板还在加载时先记住触发原因，ready-to-show 后再真正显示
  assert.match(main, /mainReady = true;\s*if \(pendingMainTrigger\) \{[\s\S]*?revealMainWindow\(trigger\);/);
  assert.match(main, /if \(!mainReady\) \{\s*pendingMainTrigger = trigger;\s*return;\s*\}/);
});

test('主面板懒创建后，发往面板的事件都会等页面加载完成再发送', () => {
  const send = fnBody('sendToMainWindow', 'function cancelMainRecycle');
  assert.match(send, /ensureMainWindow\(\)/);
  assert.match(send, /if \(win\.webContents\.isLoading\(\)\) win\.webContents\.once\('did-finish-load', send\);/);
  assert.match(main, /function openSettingsWindow\(trigger = 'settings'\) \{\s*showWindow\(trigger\);\s*sendToMainWindow\('ui:open-settings'\);/);
  assert.match(main, /function fillFromClipboard\(\) \{\s*showWindow\('clipboard'\);\s*sendToMainWindow\('clipboard:fill'\);/);
  assert.match(main, /function deliverClipboardFill\(url\) \{\s*if \(!url\) return;\s*sendToMainWindow\('clipboard:fill', \{ text: url \}\);/);
});
