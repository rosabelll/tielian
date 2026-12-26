'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { RELEASE_NOTES, releaseNotesFor } = require('../src/changelog');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const mainSource = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
const preloadSource = fs.readFileSync(path.join(root, 'src', 'preload.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(root, 'src', 'renderer.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'src', 'index.html'), 'utf8');
const stylesSource = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8');

test('更新说明数据：当前版本有内容，支持带 v 前缀查询，未知版本返回 null', () => {
  const notes = releaseNotesFor(pkg.version);
  assert.ok(notes, `package.json 当前版本 ${pkg.version} 缺少更新说明`);
  assert.equal(notes.version, pkg.version);
  assert.ok(notes.title.length > 0);
  assert.ok(Array.isArray(notes.items) && notes.items.length >= 3);
  for (const item of notes.items) {
    assert.equal(typeof item, 'string');
    assert.ok(item.trim().length > 0);
  }

  assert.deepEqual(releaseNotesFor(`v${pkg.version}`), notes);
  assert.equal(releaseNotesFor('9.9.9'), null);
  assert.equal(releaseNotesFor(''), null);
  assert.equal(releaseNotesFor(null), null);
  assert.ok(Object.prototype.hasOwnProperty.call(RELEASE_NOTES, pkg.version));
});

test('主进程：按版本记录已读状态，启动时自动打开主面板并返回更新说明', () => {
  // 设置项默认值与读取
  assert.match(mainSource, /lastSeenVersion:\s*''/);
  assert.match(mainSource, /if \(typeof raw\.lastSeenVersion === 'string'\) merged\.lastSeenVersion = raw\.lastSeenVersion\.trim\(\)\.slice\(0, 40\)/);

  // bootstrap 下发更新说明
  assert.match(mainSource, /changelog:\s*releaseNotesFor\(app\.getVersion\(\)\)/);

  // 「我知道了」写入当前版本号并持久化
  assert.match(mainSource, /ipcMain\.handle\('app:ack-changelog',\s*\(\)\s*=>\s*\{[\s\S]*?lastSeenVersion:\s*app\.getVersion\(\)[\s\S]*?persistSettings\(\)/);

  // 版本变化后首次启动：若未看过则自动显示主面板（只弹一次）
  assert.match(mainSource, /function showPendingChangelog\(\)\s*\{[\s\S]*?if \(!notes \|\| settings\.lastSeenVersion === version\) return false;[\s\S]*?showWindow\('changelog'\)/);
  assert.match(mainSource, /setTimeout\(showPendingChangelog, 350\)/);
  assert.match(mainSource, /setTimeout\(showPendingChangelog, 1200\)/);
  assert.match(mainSource, /changelogPromptShown = true;/);

  // preload 暴露确认接口
  assert.match(preloadSource, /ackChangelog:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('app:ack-changelog'\)/);
});

test('主界面：更新内容弹窗含「我知道了」按钮，只有当前版本未确认时展示', () => {
  // 弹窗结构
  assert.match(indexHtml, /id="changelogOverlay"/);
  assert.match(indexHtml, /id="changelogTitle"/);
  assert.match(indexHtml, /id="changelogList"/);
  assert.match(indexHtml, /id="changelogOkBtn"[^>]*>我知道了<\/button>/);
  // 样式
  assert.match(stylesSource, /\.changelog-overlay\s*\{/);
  assert.match(stylesSource, /\.changelog-overlay\.open\s*\{/);

  // 渲染器：仅在版本与已读版本不同时弹出
  assert.match(rendererSource, /const notes = data\.changelog;/);
  assert.match(rendererSource, /const seenVersion = String\(state\.settings\.lastSeenVersion \|\| ''\);/);
  assert.match(rendererSource, /seenVersion !== String\(state\.version\)/);
  assert.match(rendererSource, /setTimeout\(\(\) => showChangelog\(notes\), 200\)/);

  // 渲染列表使用 textContent，避免把说明文本当 HTML 执行
  assert.match(rendererSource, /li\.textContent = item;/);
  assert.match(rendererSource, /els\.changelogList\.appendChild\(li\)/);

  // 确认：关闭弹窗、记住当前版本、写回主进程
  assert.match(rendererSource, /async function ackChangelog\(\)/);
  assert.match(rendererSource, /state\.settings = \{ \.\.\.state\.settings, lastSeenVersion: version \};/);
  assert.match(rendererSource, /const result = await api\.ackChangelog\(\);/);
  assert.match(rendererSource, /els\.changelogOkBtn\.addEventListener\('click', \(\) => ackChangelog\(\)\)/);
  // Esc 视为「我知道了」，避免弹窗常驻
  assert.match(rendererSource, /if \(state\.changelogOpen\) ackChangelog\(\);/);
});
