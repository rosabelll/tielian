const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const SKINS = ['liquid', 'fluent', 'minimal', 'vivid', 'gauge'];

test('任务栏输入条 5 套外观在前端资源中均有定义', () => {
  const css = read('src/bar.css');
  const html = read('src/bar.html');
  const viewJs = read('src/bar-view.js');
  assert.match(html, /data-skin="liquid"/);
  for (const skin of SKINS) {
    assert.ok(css.includes('.bar[data-skin="' + skin + '"]'), 'bar.css 缺少 ' + skin);
    assert.ok(viewJs.includes("'" + skin + "'"), 'bar-view.js 缺少 ' + skin);
  }
});

test('默认外观为液态胶囊，设置页提供 5 套可选外观', () => {
  const main = read('src/main.js');
  const renderer = read('src/renderer.js');
  const index = read('src/index.html');
  assert.match(main, /BAR_SKIN_DEFAULT = 'liquid'/);
  assert.match(main, /barSkin: BAR_SKIN_DEFAULT/);
  for (const skin of SKINS) {
    assert.ok(index.includes('data-skin="' + skin + '"'), 'index.html 缺少外观选项 ' + skin);
    assert.ok(main.includes("'" + skin + "'"), 'main.js 皮肤白名单缺少 ' + skin);
  }
  // 设置页状态同步直接读按钮的 data-skin，不再在渲染脚本里重复维护一份列表。
  assert.ok(renderer.includes('dataset.skin'), 'renderer.js 应从 DOM 读取皮肤选项');
  assert.ok(!renderer.includes("['liquid', 'fluent'"), 'renderer.js 不应硬编码皮肤列表');
});

test('其余 4 套皮肤共用 Win11 Fluent 配色、材质与窄宽度适配', () => {
  const css = read('src/bar.css');
  const viewJs = read('src/bar-view.js');
  for (const token of ['--fl-accent: #60cdff', '--fl-ok: #6ccb5f', '--fl-bad: #ff99a4', '--fl-warn: #f7b955', '--fl-ink: #f5f6f8']) {
    assert.ok(css.includes(token), `主题应包含 Fluent 变量 ${token}`);
  }
  for (const token of ['--fl-accent: #005fb8', '--fl-ok: #0f7b0f', '--fl-bad: #c42b1c', '--fl-warn: #9d5d00']) {
    assert.ok(css.includes(token), `浅色主题应包含 Fluent 变量 ${token}`);
  }
  // 液态胶囊：Fluent 云母胶囊 + 百分比/键帽 chip + 底部精确进度
  // 毛玻璃已收敛为一条共享规则，由各皮肤提供 --bar-blur / --bar-sat 变量
  assert.match(css, /\.bar\[data-skin="liquid"\],\s*\.bar\[data-skin="fluent"\],\s*\.bar\[data-skin="vivid"\],\s*\.bar\[data-skin="gauge"\] \{[\s\S]*?backdrop-filter: blur\(var\(--bar-blur-now\)\) saturate\(var\(--bar-sat-now\)\)/);
  assert.match(css, /\.bar\[data-skin="liquid"\] \.status-chip\.is-pct/);
  assert.match(css, /\.bar\[data-skin="liquid"\] \.status-chip\.kbd/);
  assert.match(viewJs, /skin === 'fluent' \|\| skin === 'liquid'/);
  // 极简线条：排队时让位给百分比 chip，隐藏 meta，窄宽度收徽标文字
  assert.match(css, /\.bar\[data-skin="minimal"\]:has\(\.queue-badge:not\(\[hidden\]\)\) \.bar-meta/);
  assert.match(css, /\.bar\[data-skin="minimal"\] \.status-chip\.is-pct/);
  // 灵动双色：平台色调表面与浅底 chip
  assert.match(css, /\.bar\[data-skin="vivid"\] \{[\s\S]*?color-mix\(in srgb, var\(--st\) 8%, var\(--fl-fill\)\)/);
  assert.match(css, /\.bar\[data-skin="vivid"\] \.status-chip \{[\s\S]*?color: var\(--chip-st\);[\s\S]*?background: color-mix\(in srgb, var\(--chip-st\) 17%, transparent\)/);
  // 仪表环：3px 圆环 + 等宽数字
  assert.match(css, /\.bar\[data-skin="gauge"\] \.bar-ring \{[\s\S]*?width: 30px;[\s\S]*?height: 30px;/);
  assert.match(css, /\.bar\[data-skin="gauge"\] \.ring-val \{[\s\S]*?font-variant-numeric: tabular-nums;/);
  // 通用窄条容器查询：所有皮肤在 ≤340px 只留排队图标与数量
  assert.match(css, /@container \(max-width: 340px\) \{\s*\.bar \.queue-badge \.q-word \{\s*display: none;/);
  assert.match(css, /\.bar \{[\s\S]*?container-type: inline-size;/);
});

test('输入条状态切换带弹簧动画，进度与徽标都使用弹簧曲线', () => {
  const css = read('src/bar.css');
  const js = read('src/bar-renderer.js');
  const viewJs = read('src/bar-view.js');
  // 进度通过注册的自定义属性做弹簧过渡，避免各皮肤子元素各自再过渡一次
  assert.match(css, /@property --p \{\s*syntax: "<number>";\s*inherits: true;\s*initial-value: 0;\s*\}/);
  assert.match(css, /transition: --p var\(--dur-progress\) var\(--spring-track\)/);
  assert.match(css, /--spring-soft: cubic-bezier/);
  assert.match(css, /--spring-bouncy: cubic-bezier/);
  assert.ok(!css.includes('transition: width 0.15s linear'), '进度条不应再对 width 单独设线性过渡');
  for (const name of ['lead-spring', 'lead-spring-done', 'dot-spring', 'chip-spring', 'chip-spring-done', 'badge-spring', 'bar-spring-kick']) {
    assert.ok(css.includes('@keyframes ' + name), '缺少关键帧 ' + name);
  }
  assert.match(css, /\.bar\[data-anim="kick"\] \{\s*animation: bar-spring-kick/);
  assert.match(css, /\.queue-badge:not\(\[hidden\]\) \{\s*animation: badge-spring/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  // 渲染脚本只在状态真正切换时触发一次整条轻弹，排队数量变化时回弹徽标
  assert.match(js, /function springKickBar\(kind\)/);
  assert.match(js, /function springBump\(el\)/);
  assert.match(viewJs, /previousState !== skinKind/);
  assert.match(viewJs, /previousQueueCount > 0 && queueCount !== previousQueueCount/);
});
