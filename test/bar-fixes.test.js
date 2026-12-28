'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'src', 'bar.css'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'src', 'bar-renderer.js'), 'utf8');
const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');

test('输入条 180 宽省略号：input 与 placeholder 都显式声明单行省略', () => {
  const inputBlock = css.match(/\.bar-input \{([\s\S]*?)\n\}/);
  assert.ok(inputBlock, '应存在 .bar-input 基础规则');
  assert.match(inputBlock[1], /white-space:\s*nowrap;/);
  assert.match(inputBlock[1], /text-overflow:\s*ellipsis;/);
  assert.match(inputBlock[1], /overflow:\s*hidden;/);

  const placeholderBlock = css.match(/\.bar-input::placeholder \{([\s\S]*?)\n\}/);
  assert.ok(placeholderBlock, '应存在 .bar-input::placeholder 基础规则');
  assert.match(placeholderBlock[1], /white-space:\s*nowrap;/);
  assert.match(placeholderBlock[1], /text-overflow:\s*ellipsis;/);
  assert.match(placeholderBlock[1], /overflow:\s*hidden;/);
});

test('输入条省略号：非编辑态重置横向滚动，失焦、缩放、开始拖动都会复位', () => {
  assert.match(renderer, /const editingFocused = document\.activeElement === input && view\.input\.mode === 'edit'/);
  assert.match(renderer, /if \(!editingFocused && input\.scrollLeft !== 0\)/);
  assert.match(renderer, /input\.addEventListener\('blur', \(\) => \{[\s\S]*?input\.scrollLeft = 0;[\s\S]*?scheduleRender\(\)/);
  assert.match(renderer, /window\.addEventListener\('resize', \(\) => \{[\s\S]*?input\.scrollLeft = 0;[\s\S]*?scheduleRender\(\)/);
  assert.match(renderer, /try \{ input\.blur\(\); \} catch \{ \/\* ignore \*\/ \}\n    }\n    try \{ input\.scrollLeft = 0; \}/);
  assert.match(renderer, /const selectAll = select \|\| \(!state\.inputDirty && input\.value\.length > 0\)/);
});

test('主面板白边：无边框透明窗口禁用 thickFrame，并在显示前兜底透明底色', () => {
  const block = main.match(/mainWindow = new BrowserWindow\(\{([\s\S]*?)\n  \}\);/);
  assert.ok(block, '应能定位 mainWindow 的 BrowserWindow 配置');
  assert.match(block[1], /transparent:\s*true/);
  assert.match(block[1], /thickFrame:\s*false/);
  assert.match(main, /mainWindow\.setMenu\(null\);\n[\s\S]{0,160}?mainWindow\.setBackgroundColor\('#00000000'\)/);
  const reveal = main.match(/function revealMainWindow\(trigger\) \{([\s\S]*?)\n\}/);
  assert.ok(reveal, '应存在 revealMainWindow');
  assert.match(reveal[1], /if \(!mainWindow\.isVisible\(\)\) \{[\s\S]*?mainWindow\.setBackgroundColor\('#00000000'\)[\s\S]*?mainWindow\.show\(\)/);
});


test('输入条展示态不进入编辑：单击标题不会聚焦输入框，省略号稳定保留', () => {
  const at = css.indexOf('.bar-input {');
  assert.ok(at >= 0, '应存在 .bar-input 基础规则');
  assert.ok(css.slice(at, at + 900).includes('pointer-events: none;'), '展示态输入框不接收指针事件');
  assert.ok(css.includes('.bar-input.is-editable {\n  pointer-events: auto;\n}'), '编辑态放开输入框指针事件');
  assert.ok(renderer.includes('const editable = state.editing || state.inputDirty;'));
  assert.ok(renderer.includes("input.classList.toggle('is-editable', editable)"));
  assert.ok(renderer.includes('const showingTitle = Boolean(state.status && state.status.title) && !state.inputDirty;'));
  assert.ok(renderer.includes("if (!showingTitle) focusInput({ select: true });\n      setLocalFlash('剪贴板为空'"));
  assert.ok(renderer.includes("if (!showingTitle) focusInput({ select: true });\n      setLocalFlash('剪贴板没有支持的链接'"));
  assert.ok(renderer.includes('function focusInput({ select = false } = {}) {\n    state.editing = true;\n    renderStatus();'));
  assert.ok(renderer.includes("input.addEventListener('blur', () => {\n      state.editing = false;"));
  assert.ok(renderer.includes('editing: state.editing,'));
  const view = fs.readFileSync(path.join(root, 'src', 'bar-view.js'), 'utf8');
  assert.ok(view.includes("const mode = (inputDirty || editing) ? 'edit' : (titleText ? 'title' : 'idle');"));
});

test('输入条各皮肤只展示一行文本：fluent / gauge 不再显示第二行', () => {
  for (const skin of ['fluent', 'gauge']) {
    assert.ok(css.includes('.bar[data-skin="' + skin + '"] .bar-sub {\n  display: none;'), skin + ' 皮肤不应显示第二行 .bar-sub');
  }
});

test('主面板外圈不再使用白色描边，阴影收敛为轻量投影', () => {
  const styles = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8');
  const at = styles.indexOf('.app {');
  assert.ok(at >= 0, '应存在 .app 规则');
  const appBlock = styles.slice(at, styles.indexOf('}', at) + 1);
  assert.ok(!appBlock.includes('rgba(255, 255, 255, 0.72)'), '外圈不应再用白色 1px 描边');
  assert.ok(appBlock.includes('border: 1px solid rgba(56, 40, 30, 0.10);'));
  assert.ok(!appBlock.includes('0 22px 54px'), '过大的外阴影应收敛');
});

test('宽度滑块拖动时实时预览：只发预览 IPC、主进程不落盘，松手才保存', () => {
  const preload = fs.readFileSync(path.join(root, 'src', 'preload.js'), 'utf8');
  assert.ok(preload.includes("previewBarWidth: (width) => { ipcRenderer.send('bar:preview-width', width); }"));
  assert.ok(main.includes('let barWidthPreview = null;'));
  assert.ok(main.includes('return barWidthPreview !== null ? barWidthPreview : clampBarWidth(settings.barWidth);'));
  assert.ok(main.includes("ipcMain.on('bar:preview-width', (_event, width) => previewBarWidth(width));"));
  const previewFn = main.slice(main.indexOf('function previewBarWidth(raw) {'), main.indexOf('function resetBarWidthPreview() {'));
  assert.ok(previewFn.length > 0, '应存在 previewBarWidth');
  assert.ok(previewFn.includes('barWidthPreview = width === clampBarWidth(settings.barWidth) ? null : width;'));
  assert.ok(previewFn.includes('applyBarRect(geo.rect);'));
  assert.ok(!previewFn.includes('persistSettings'), '预览不能写设置文件');
  assert.ok(!previewFn.includes('notifyBarSettings'), '预览不能广播设置');
  assert.ok(main.includes('if (patch.barWidth !== undefined) barWidthPreview = null;'));
  assert.ok(main.includes('  resetBarWidthPreview();\n  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) mainWindow.hide();'));
  const panelRenderer = fs.readFileSync(path.join(root, 'src', 'renderer.js'), 'utf8');
  assert.ok(panelRenderer.includes('previewTimer = setTimeout(flushPreview, 40);'));
  assert.ok(panelRenderer.includes('api.previewBarWidth(next);'));
  assert.ok(panelRenderer.includes("els.settingsBarWidth.addEventListener('input', () => {"));
  const changeHandler = panelRenderer.slice(panelRenderer.indexOf("els.settingsBarWidth.addEventListener('change', async () => {"));
  assert.ok(changeHandler.includes('cancelPreview();'));
  assert.ok(changeHandler.includes('await applySettingsPatch({ barWidth: width }'));
  assert.ok(changeHandler.includes('if (!ok) api.previewBarWidth(Number(state.settings.barWidth) || 410);'));
});

test('全屏按输入条所在显示器判定：全屏窗口失焦时也保持隐藏，透明覆盖层不算全屏', () => {
  const go = fs.readFileSync(path.join(root, 'build_tools', 'sysprobe', 'main.go'), 'utf8');
  assert.ok(go.includes('Fullscreen bool `json:"fullscreen"`'));
  assert.ok(go.includes('func monitorHasFullscreen(mon Mon) bool'));
  assert.ok(go.includes('func isBackgroundFullscreenWindow(hwnd uintptr) bool'));
  assert.match(go, /if ex&\(wsExTransparent\|wsExNoActivate\) != 0 \{\s*return false/);
  assert.ok(go.includes('bars[i].Fullscreen = monitorHasFullscreen(bars[i].Mon)'));
  assert.ok(main.includes('const geoNow = barGeometry();'));
  assert.ok(main.includes('Boolean(geoNow && geoNow.taskbar && geoNow.taskbar.fullscreen);'));
  assert.ok(main.includes('if ((probeState && probeState.fgFull) || geo.taskbar.fullscreen) {'));
  const layout = fs.readFileSync(path.join(root, 'src', 'bar-layout.js'), 'utf8');
  assert.ok(layout.includes('fullscreen: Boolean(taskbar.fullscreen),'));
});
