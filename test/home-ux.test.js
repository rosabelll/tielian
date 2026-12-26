const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('顶栏不再重复放置隐藏按钮，只保留右上角关闭按钮', () => {
  const index = read('src/index.html');
  const renderer = read('src/renderer.js');
  assert.ok(!index.includes('id="minBtn"'), '顶栏不应再保留与关闭重复的隐藏按钮');
  assert.ok(!renderer.includes('minBtn'), '渲染脚本不应再引用已移除的最小化按钮');
  assert.match(index, /id="closeBtn"[^>]*title="隐藏到托盘（Esc）"/);
  assert.ok(index.includes('id="closeBtn"'));
});

test('保存路径入口去重：仅保留保存路径行，任务标签栏不再放文件夹按钮', () => {
  const index = read('src/index.html');
  const renderer = read('src/renderer.js');
  const css = read('src/styles.css');
  assert.ok(index.includes('id="openDirBtn"'), '应保留保存路径入口');
  assert.ok(!index.includes('id="openDirBtn2"'), '标签栏的重复文件夹入口应移除');
  assert.ok(!renderer.includes('openDirBtn2'), '渲染脚本不应再绑定重复入口');
  assert.ok(!css.includes('.folder-btn'), '重复入口的样式应清理');
});

test('空状态提示区域紧凑自适应，贴链接输入框更大', () => {
  const css = read('src/styles.css');
  const preview = css.slice(css.indexOf('.preview {'), css.indexOf('.preview-card {'));
  assert.match(preview, /flex: 0 0 auto/, '预览区不应再固定 108px 高度');
  assert.ok(!/height:\s*108px/.test(preview), '预览区外层不应固定高度');
  const empty = css.slice(css.indexOf('.preview-card.empty {'), css.indexOf('.preview-empty-icon {'));
  assert.match(empty, /height:\s*auto/, '空状态卡片应随内容自适应高度');
  const box = css.slice(css.indexOf('.search-box {'), css.indexOf('.search-box:focus-within'));
  const height = Number((box.match(/height:\s*(\d+)px/) || [])[1]);
  assert.ok(height >= 58, `贴链接输入框应更高（当前 ${height}px）`);
  const input = css.slice(css.indexOf('#urlInput {'), css.indexOf('#urlInput::placeholder'));
  assert.ok(Number((input.match(/font-size:\s*([\d.]+)px/) || [])[1]) >= 14.5, '输入文字应更大');
});

test('剪贴板检测到链接时在输入框下方提示一键保存', () => {
  const index = read('src/index.html');
  const renderer = read('src/renderer.js');
  assert.match(index, /id="searchHint"[\s\S]*?id="searchHintText"[\s\S]*?id="hintClipboardBtn"[^>]*>一键保存<\/button>/, '输入框下方应有一键保存按钮');
  assert.match(renderer, /function refreshClipboardHint\(\)/);
  assert.match(renderer, /剪贴板检测到 \$\{state\.clipboardLink\.platformLabel\} 链接/);
  assert.match(renderer, /hintClipboardBtn[\s\S]{0,220}fillFromClipboard\(\{ force: true, allowAuto: true \}\)/);
  assert.match(renderer, /clipboardLink:\s*null/);
});

test('已完成任务卡提供打开文件、所在文件夹与再次下载快捷操作', () => {
  const renderer = read('src/renderer.js');
  const preload = read('src/preload.js');
  const main = read('src/main.js');
  const doneBlock = renderer.slice(renderer.indexOf("if (status === 'done') {"), renderer.indexOf("return remove;", renderer.indexOf("if (status === 'done') {")));
  for (const action of ['open', 'folder', 'redownload']) {
    assert.ok(doneBlock.includes(`data-action="${action}"`), `已完成任务卡缺少动作 ${action}`);
  }
  assert.match(renderer, /action === 'open'[\s\S]{0,80}openTaskFile/);
  assert.match(renderer, /action === 'redownload'[\s\S]{0,120}redownloadTask/);
  assert.match(preload, /openTaskFile:\s*\(id\) => ipcRenderer\.invoke\('task:open-file', id\)/);
  assert.match(preload, /redownloadTask:\s*\(id\) => ipcRenderer\.invoke\('task:redownload', id\)/);
  assert.match(main, /ipcMain\.handle\('task:open-file'[\s\S]{0,520}shell\.openPath\(task\.filePath\)/);
  assert.match(main, /ipcMain\.handle\('task:redownload'[\s\S]{0,520}manager\.addTask\(/);
});

test('设置页：右上角关闭按钮隐藏窗口，返回主面板由左侧返回按钮承担', () => {
  const index = read('src/index.html');
  const renderer = read('src/renderer.js');
  assert.match(index, /id="settingsBackBtn"[^>]*title="返回主页面（Esc）"[^>]*aria-label="返回主页面"/, '设置页应有独立的返回按钮');
  assert.match(index, /id="settingsBackBtn"[\s\S]{0,160}M14\.5 6 8\.5 12l6 6/, '返回按钮应使用左箭头图标而不是叉');
  assert.match(index, /id="settingsCloseBtn"[^>]*title="隐藏到托盘"[^>]*aria-label="隐藏到托盘"/, '设置页右上角叉应与主面板一致表示隐藏窗口');
  assert.match(renderer, /els\.settingsCloseBtn\.addEventListener\('click', \(\) => api\.hideWindow\(\)\)/, '点击设置页叉应隐藏窗口而不是回到主页面');
  assert.match(renderer, /els\.settingsBackBtn\.addEventListener\('click', \(\) => closeSettings\(\)\)/, '返回按钮负责回到主页面');
  assert.match(renderer, /els\.settingsDoneBtn\.addEventListener\('click', \(\) => closeSettings\(\)\)/, '完成按钮仍回到主页面');
  assert.match(renderer, /if \(state\.settingsOpen && !state\.capturingHotkey\) els\.settingsBackBtn\.focus/, '打开设置时焦点应落在返回按钮，避免回车误触隐藏窗口');
});
