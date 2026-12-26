'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'bar.css'), 'utf8');

function transitionDecls() {
  const out = [];
  for (const line of css.split('\n')) {
    const m = line.match(/transition:\s*([^;]+);/);
    if (m) out.push({ line: line.trim(), value: m[1] });
  }
  return out;
}

test('动效时长与缓动统一为 token，过渡声明里不再出现裸数字时长', () => {
  assert.match(css, /--dur-fast:\s*120ms;/);
  assert.match(css, /--dur-base:\s*200ms;/);
  assert.match(css, /--dur-slow:\s*320ms;/);
  assert.match(css, /--dur-progress:\s*480ms;/);
  assert.match(css, /--dur-charge:\s*700ms;/);
  assert.match(css, /--ease-standard:\s*cubic-bezier\(/);
  const decls = transitionDecls();
  assert.ok(decls.length >= 20, '应收集到全部过渡声明');
  for (const { line, value } of decls) {
    assert.ok(!/\b\d+(?:\.\d+)?m?s\b/.test(value), `过渡里不应再写裸时长：${line}`);
    assert.ok(!/\bease\b(?!-)/.test(value), `过渡里不应再写裸 ease：${line}`);
  }
});

test('过渡不再驱动布局属性，进度填充改用 transform / clip-path', () => {
  for (const { line, value } of transitionDecls()) {
    assert.ok(!/\b(?:width|height|top|left|right|bottom|margin|padding)\b/.test(value), `禁止对布局属性做过渡：${line}`);
  }
  assert.ok(!/width:\s*calc\(var\(--p\)/.test(css), '不应再靠 width 百分比表现进度');
  assert.ok(!/transition:\s*width/.test(css), '不应保留 width 过渡');
  assert.match(css, /transform:\s*scaleX\(calc\(var\(--p\) \/ 100\)\)/);
  assert.match(css, /clip-path:\s*inset\(0 calc\(\(100 - var\(--p\)\) \* 1%\) 0 0\)/);
  assert.match(css, /\.bar\.charging \.charge-line \{[\s\S]*?transform:\s*scaleX\(1\);[\s\S]*?transition: transform var\(--dur-charge\) linear/);
});

test('每个 @keyframes 都有动画引用，且 17 个关键帧全部在用', () => {
  const names = [...css.matchAll(/@keyframes\s+([a-z0-9-]+)/g)].map((m) => m[1]);
  assert.equal(names.length, 17);
  assert.equal(new Set(names).size, 17, '关键帧名称不应重复');
  const animationLines = css.split('\n').filter((line) => /animation:\s/.test(line)).join('\n');
  for (const name of names) {
    const re = new RegExp(`(^|[\\s,])${name}(\\s|$|,)`, 'm');
    assert.ok(re.test(animationLines), `@keyframes ${name} 没有任何动画引用`);
  }
});

test('毛玻璃收敛为一条共享规则，活跃阶段降档，减弱动态效果仍生效', () => {
  const backdropLines = css.split('\n').filter((line) => /^\s*-?webkit-backdrop-filter:/.test(line) || /^\s*backdrop-filter:/.test(line));
  assert.equal(backdropLines.length, 2, '只应保留共享规则里的标准与 -webkit 两行');
  assert.match(css, /backdrop-filter:\s*blur\(var\(--bar-blur-now\)\) saturate\(var\(--bar-sat-now\)\)/);
  assert.match(css, /\.bar\[data-skin="fluent"\] \{[\s\S]*?--bar-sat:\s*1\.7;/);
  assert.match(css, /\.bar\[data-skin="vivid"\] \{[\s\S]*?--bar-blur:\s*28px;[\s\S]*?--bar-sat:\s*1\.55;/);
  assert.match(css, /--bar-blur-now:\s*18px;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});
