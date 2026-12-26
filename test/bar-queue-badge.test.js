'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const html = read('src/bar.html');
const css = read('src/bar.css');
const js = read('src/bar-renderer.js');
const status = read('src/bar-status.js');
const view = read('src/bar-view.js');

test('输入条包含独立排队徽标，由队列数量控制显隐', () => {
  assert.match(html, /id="queueBadge"/);
  assert.match(html, /id="queueCount"/);
  assert.match(html, /class="queue-badge"/);
  assert.match(js, /writeHidden\(queueBadge, !view\.queue\.show\)/);
  assert.match(view, /queueCount > 0/);
  assert.match(view, /actualKind === 'downloading' \|\| actualKind === 'pausing'/);
  assert.match(status, /queueCount: queued\.length/);
});

test('排队徽标不再把排队数量重复拼进状态标签', () => {
  assert.ok(!js.includes('label += status.queueSuffix'), '排队数量应由徽标单独展示');
  assert.ok(!js.includes('subShown = [detail, queueSuffix]'), 'Fluent 副标题不应再拼排队后缀');
});

test('点击排队徽标打开主面板，且不触发单击下载或长按拖动', () => {
  assert.match(js, /queueBadge\.addEventListener\('pointerdown', \(event\) => \{\s*event\.stopPropagation\(\);/);
  assert.match(js, /queueBadge\.addEventListener\('click', \(event\) => \{[\s\S]*?event\.stopPropagation\(\);[\s\S]*?api\.barOpenPanel\(\)/);
  assert.match(js, /bar\.addEventListener\('click', \(event\) => \{\s*onBarClick\(event\);/);
});

test('Fluent 原生样式与窄宽度适配存在', () => {
  assert.match(css, /\.bar\[data-skin="fluent"\]\s*\{[\s\S]*?--fl-accent: #60cdff/);
  assert.match(css, /body\.theme-light \.bar\[data-skin="fluent"\]\s*\{[\s\S]*?--fl-accent: #005fb8/);
  assert.match(css, /\.bar\[data-skin="fluent"\] \.status-chip\.is-pct/);
  assert.match(css, /\.bar\[data-skin="fluent"\] \.status-chip\.kbd/);
  assert.match(css, /@container \(max-width: 340px\)/);
  assert.match(css, /@keyframes fl-badge-pulse/);
  assert.match(css, /\.queue-badge\s*\{/);
});
