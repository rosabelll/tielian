'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TUTORIAL_SCENES } = require('../src/tutorials');

const root = path.join(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
const preloadSource = fs.readFileSync(path.join(root, 'src', 'preload.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(root, 'src', 'renderer.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'src', 'index.html'), 'utf8');
const stylesSource = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8');

function gifInfo(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.toString('ascii', 0, 6), 'GIF89a');
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), size: buf.length };
}

test('教程场景：5 个场景覆盖核心操作，GIF 资源存在且尺寸体积合理', () => {
  assert.deepEqual(TUTORIAL_SCENES.map((s) => s.id), ['save-link', 'move-bar', 'panel-quality', 'login-account', 'tasks-folder']);
  for (const scene of TUTORIAL_SCENES) {
    assert.ok(scene.tab && scene.title && scene.description);
    assert.match(scene.gif, /^\.\.\/assets\/tutorial\/[a-z-]+\.gif$/);
    const file = path.join(root, 'src', scene.gif);
    assert.ok(fs.existsSync(file), `缺少教程动图：${scene.gif}`);
    const info = gifInfo(file);
    assert.equal(info.width, 560);
    assert.equal(info.height, 320);
    assert.ok(info.size > 20 * 1024 && info.size < 300 * 1024, `${scene.gif} 体积异常：${info.size}`);
  }
  // 音乐不是主打功能，教程不包含歌单/专辑批量下载场景
  assert.ok(!TUTORIAL_SCENES.some((s) => /歌单|专辑|批量/.test(s.title + s.description)));
  // 新增的移动教程说明长按后拖动并记住位置
  const moveScene = TUTORIAL_SCENES.find((s) => s.id === 'move-bar');
  assert.match(moveScene.title + moveScene.description, /长按/);
  assert.match(moveScene.description, /拖动/);
});

test('教程取样：一键保存示例使用指定视频链接，且不展示视频标题', () => {
  const sceneSource = fs.readFileSync(path.join(root, 'build', 'tutorial-gifs', 'scene.html'), 'utf8');
  assert.match(sceneSource, /bilibili\.com\/video\/BV14y4y1M7cC/);
  assert.ok(!sceneSource.includes('勇敢牛牛'));
  assert.match(sceneSource, /'move-bar': sceneMove/);
});

test('页面：设置里有教程入口，教程弹层结构完整并加载场景数据脚本', () => {
  assert.match(indexHtml, /id="openTutorialBtn"[^>]*>查看教程<\/button>/);
  assert.match(indexHtml, /class="field-box tutorial-box"/);
  assert.match(indexHtml, /id="tutorialOverlay"/);
  assert.match(indexHtml, /id="tutorialTabs"/);
  assert.match(indexHtml, /id="tutorialImage"/);
  assert.match(indexHtml, /id="tutorialStepTitle"/);
  assert.match(indexHtml, /id="tutorialStepDesc"/);
  assert.match(indexHtml, /id="tutorialPrevBtn"/);
  assert.match(indexHtml, /id="tutorialNextBtn"/);
  assert.match(indexHtml, /id="tutorialReplayBtn"/);
  assert.match(indexHtml, /<script src="tutorials\.js"><\/script>\s*<script src="renderer\.js"><\/script>/);

  // 样式：弹层层级在设置与更新公告之上，动图按比例显示
  assert.match(stylesSource, /\.tutorial-overlay\s*\{[\s\S]*?z-index:\s*46;/);
  assert.match(stylesSource, /\.tutorial-overlay\.open\s*\{/);
  assert.match(stylesSource, /\.tutorial-gif\s*\{[\s\S]*?aspect-ratio:\s*560 \/ 320;/);
});

test('主进程：仅全新安装（此前没有 settings.json）首次启动弹教程，旧版本升级不弹', () => {
  assert.match(mainSource, /tutorialPending:\s*false,/);
  // loadSettings 在读取前判断文件是否存在，缺失时才写入 tutorialPending
  assert.match(mainSource, /function loadSettings\(\)\s*\{\s*const existed = fs\.existsSync\(SETTINGS_FILE\);/);
  assert.match(mainSource, /if \(!existed\)\s*\{[\s\S]*?settings\.tutorialPending = true;[\s\S]*?persistSettings\(\);[\s\S]*?\}/);
  assert.match(mainSource, /if \(typeof raw\.tutorialPending === 'boolean'\) merged\.tutorialPending = raw\.tutorialPending;/);

  // 启动时自动打开主面板展示教程；全新安装时不叠弹更新公告
  assert.match(mainSource, /function showPendingTutorial\(\)\s*\{[\s\S]*?if \(!settings\.tutorialPending\) return false;[\s\S]*?showWindow\('tutorial'\)/);
  assert.match(mainSource, /setTimeout\(showPendingTutorial, 350\)/);
  assert.match(mainSource, /setTimeout\(showPendingTutorial, 1200\)/);
  assert.match(mainSource, /function showPendingChangelog\(\)\s*\{[\s\S]*?if \(settings\.tutorialPending\) return false;/);

  // bootstrap 下发状态；确认后清除标记并把当前版本记为已读（不再补弹更新公告）
  assert.match(mainSource, /tutorialPending:\s*Boolean\(settings\.tutorialPending\)/);
  assert.match(mainSource, /ipcMain\.handle\('app:ack-tutorial',\s*\(\)\s*=>\s*\{[\s\S]*?tutorialPending:\s*false[\s\S]*?persistSettings\(\)/);
  assert.match(preloadSource, /ackTutorial:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('app:ack-tutorial'\)/);
});

test('渲染器：教程可从设置打开，首次安装自动弹出，关闭后记录已看', () => {
  assert.match(rendererSource, /const TUTORIAL = window\.TIELIAN_TUTORIAL \|\| \{ TUTORIAL_SCENES: \[\] \};/);
  assert.match(rendererSource, /els\.openTutorialBtn\.addEventListener\('click', \(\) => showTutorial\(\)\)/);
  assert.match(rendererSource, /function showTutorial\(\)/);
  assert.match(rendererSource, /function renderTutorial\(\)/);
  assert.match(rendererSource, /function closeTutorial\(/);
  assert.match(rendererSource, /function stepTutorial\(delta\)/);
  assert.match(rendererSource, /async function ackTutorial\(\)/);
  assert.match(rendererSource, /const result = await api\.ackTutorial\(\);/);
  assert.match(rendererSource, /state\.settings = \{ \.\.\.state\.settings, tutorialPending: false, lastSeenVersion:/);

  // 首次启动：有 tutorialPending 时只开教程，否则走原来的更新公告逻辑
  assert.match(rendererSource, /const tutorialPending = data\.tutorialPending === true \|\| state\.settings\.tutorialPending === true;/);
  assert.match(rendererSource, /if \(tutorialPending\)\s*\{\s*setTimeout\(\(\) => showTutorial\(\), 200\);\s*\} else if \(notes/);

  // 关闭教程：Esc 优先关闭，键盘左右切换
  assert.match(rendererSource, /if \(state\.tutorialOpen\) closeTutorial\(\);/);
  assert.match(rendererSource, /state\.tutorialOpen && \(event\.key === 'ArrowRight' \|\| event\.key === 'ArrowLeft'\)/);

  // 文字说明放在图外，场景目录与图片均通过 textContent / src 设置
  assert.match(rendererSource, /els\.tutorialStepTitle\.textContent = scene\.title \|\| '';/);
  assert.match(rendererSource, /els\.tutorialStepDesc\.textContent = scene\.description \|\| '';/);
  assert.match(rendererSource, /els\.tutorialImage\.src = scene\.gif;/);
  assert.match(rendererSource, /els\.tutorialNextBtn\.textContent = state\.tutorialIndex === list\.length - 1 \? '完成' : '下一步';/);
});
