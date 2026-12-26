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
