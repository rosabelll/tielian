'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const view = require('../src/bar-view.js');

const BASE_SETTINGS = { barClickDownload: true, barSkin: 'liquid' };

function status(patch) {
  return {
    kind: 'idle', label: '', percent: 0, title: '', detail: '', platform: 'bilibili', ...patch,
  };
}

test('computeBarView：空闲态按皮肤决定右侧 chip，且不触发轻弹', () => {
  const liquid = view.computeBarView({ status: status(), settings: BASE_SETTINGS, skin: 'liquid', previousState: 'idle' });
  assert.equal(liquid.state, 'idle');
  assert.equal(liquid.progress, 0);
  assert.equal(liquid.sub, view.IDLE_SUB);
  assert.equal(liquid.meta, '');
  assert.equal(liquid.chip.show, true);
  assert.equal(liquid.chip.text, 'Ctrl+V');
  assert.equal(liquid.chip.isKbd, true);
  assert.equal(liquid.kick, false);
  assert.equal(liquid.queue.show, false);

  const gauge = view.computeBarView({ status: status(), settings: BASE_SETTINGS, skin: 'gauge' });
  assert.equal(gauge.chip.show, false);
  assert.equal(gauge.ring.glyphKind, 'idle');
  assert.equal(gauge.ring.glyphShown, true);

  const minimal = view.computeBarView({ status: status(), settings: BASE_SETTINGS, skin: 'minimal' });
  assert.equal(minimal.chip.show, false);
});

test('computeBarView：下载中给出进度、双行文案、百分比 chip 与环形盘', () => {
  const v = view.computeBarView({
    status: status({ kind: 'downloading', label: '37%', percent: 37, title: '测试视频', detail: '1080P · 2.1 MB/s · 剩余 00:42' }),
    settings: BASE_SETTINGS,
    skin: 'liquid',
    previousState: 'idle',
  });
  assert.equal(v.state, 'downloading');
  assert.equal(v.progress, 37);
  assert.equal(v.kick, true);
  assert.equal(v.chip.show, true);
  assert.equal(v.chip.text, '37%');
  assert.equal(v.chip.isPct, true);
  assert.equal(v.sub, '1080P · 2.1 MB/s · 剩余 00:42');
  assert.equal(v.meta, '37% · 1080P · 2.1 MB/s · 剩余 00:42');
  assert.equal(v.ring.value, '37');
  assert.equal(v.ring.valueShown, true);
  assert.equal(v.input.mode, 'title');
  assert.equal(v.input.value, '测试视频');
  assert.equal(v.input.titleAttr, '测试视频 · 1080P · 2.1 MB/s · 剩余 00:42');
  assert.match(v.leadIcon, /<svg class="ic"/);
});

test('computeBarView：暂停态、完成态、失败态与冷却态', () => {
  const paused = view.computeBarView({
    status: status({ kind: 'downloading', paused: true, label: '45%', percent: 45, detail: '' }),
    settings: BASE_SETTINGS, skin: 'liquid',
  });
  assert.equal(paused.state, 'pausing');
  assert.equal(paused.sub, '已暂停');
  assert.equal(paused.meta, '已暂停 · 45%');
  assert.equal(paused.ring.value, '45');
  assert.equal(paused.glyphKind, 'downloading');

  const done = view.computeBarView({
    status: status({ kind: 'done', label: '已完成', percent: 100, detail: '' }),
    settings: BASE_SETTINGS, skin: 'liquid', previousState: 'downloading',
  });
  assert.equal(done.state, 'done');
  assert.equal(done.progress, 100);
  assert.equal(done.kick, true);
  assert.equal(done.sub, '已保存到本地');
  assert.equal(done.meta, '已完成 · 100%');

  const error = view.computeBarView({
    status: status({ kind: 'error', label: '失败', detail: '网络连接中断' }),
    settings: BASE_SETTINGS, skin: 'liquid', previousState: 'downloading',
  });
  assert.equal(error.state, 'error');
  assert.equal(error.sub, '网络连接中断');
  assert.equal(error.meta, '失败 · 网络连接中断');
  assert.equal(error.kick, true);

  const cooling = view.computeBarView({
    status: status({ kind: 'cooling', label: '03:20', platform: 'douyin' }),
    settings: BASE_SETTINGS, skin: 'gauge',
  });
  assert.equal(cooling.state, 'cooling');
  assert.equal(cooling.platform, 'douyin');
  assert.equal(cooling.ring.value, '03:20');
  assert.equal(cooling.ring.valueShown, true);
  assert.equal(cooling.ring.glyphShown, false);
});

test('computeBarView：排队徽标只在下载中且数量大于 0 时出现，数量变化触发回弹', () => {
  const base = status({ kind: 'downloading', label: '62%', percent: 62, title: 't', detail: '', queueCount: 3 });
  const v = view.computeBarView({ status: base, settings: BASE_SETTINGS, skin: 'minimal', previousQueueCount: 2 });
  assert.equal(v.queue.show, true);
  assert.equal(v.queue.count, 3);
  assert.equal(v.queue.countText, '3');
  assert.equal(v.queue.tip, '队列中还有 3 个任务，点击打开面板查看');
  assert.equal(v.queue.bump, true);
  // minimal：有排队徽标时让位给百分比 chip
  assert.equal(v.chip.show, true);
  assert.equal(v.chip.isPct, true);

  const first = view.computeBarView({ status: base, settings: BASE_SETTINGS, skin: 'minimal', previousQueueCount: 0 });
  assert.equal(first.queue.bump, false);

  const big = view.computeBarView({ status: status({ kind: 'downloading', percent: 5, queueCount: 120 }), settings: BASE_SETTINGS, skin: 'liquid' });
  assert.equal(big.queue.countText, '99+');

  const idle = view.computeBarView({ status: status({ queueCount: 2 }), settings: BASE_SETTINGS, skin: 'liquid' });
  assert.equal(idle.queue.show, false);
  assert.equal(idle.queue.countText, '');
});

test('computeBarView：拖动时压成下载态并隐藏 meta 与排队徽标，且不触发轻弹', () => {
  const v = view.computeBarView({
    status: status({ kind: 'downloading', label: '50%', percent: 50, detail: '详情', queueCount: 2 }),
    settings: BASE_SETTINGS,
    skin: 'liquid',
    dragging: true,
    previousState: 'idle',
  });
  assert.equal(v.state, 'downloading');
  assert.equal(v.label, '拖动中');
  assert.equal(v.meta, '');
  assert.equal(v.queue.show, false);
  assert.equal(v.kick, false);
});

test('computeBarView：本地临时提示替换 chip 文案但不改变真实任务状态与双行文案', () => {
  const v = view.computeBarView({
    status: status({ kind: 'idle' }),
    settings: BASE_SETTINGS,
    skin: 'liquid',
    localFlash: { label: '已加入队列', kind: 'done' },
  });
  assert.equal(v.state, 'idle');
  assert.equal(v.flash, 'done');
  assert.equal(v.flashKind, 'done');
  assert.equal(v.chip.text, '已加入队列');
  assert.equal(v.sub, view.IDLE_SUB);
});

test('computeBarView：平台缺省回退 bilibili，输入框脏状态与占位文案随设置变化', () => {
  const unknown = view.computeBarView({ status: status({ platform: 'unknown' }), settings: BASE_SETTINGS, skin: 'liquid' });
  assert.equal(unknown.platform, 'bilibili');
  const xhs = view.computeBarView({ status: status({ platform: 'xiaohongshu' }), settings: BASE_SETTINGS, skin: 'liquid' });
  assert.equal(xhs.platform, 'xiaohongshu');

  const dirty = view.computeBarView({
    status: status({ title: '标题', detail: '细节' }),
    settings: { barClickDownload: false },
    skin: 'liquid',
    inputDirty: true,
  });
  assert.equal(dirty.input.value, '');
  assert.equal(dirty.input.mode, 'edit');
  assert.equal(dirty.input.titleAttr, '');
  assert.equal(dirty.input.placeholder, '按 Ctrl+V 粘贴 B站 / 抖音 / 小红书 / 网易云链接…');
  // 右侧 chip 在空闲时固定显示 Ctrl+V 键帽，与单击下载开关无关
  assert.equal(dirty.chip.text, 'Ctrl+V');
  assert.equal(dirty.chip.show, true);
});

test('computeBarView：正常状态切换只在进入 downloading / done / error 时可轻弹', () => {
  const fromIdleToQueued = view.computeBarView({ status: status({ kind: 'queued', label: '排队 1' }), settings: BASE_SETTINGS, skin: 'liquid', previousState: 'idle' });
  assert.equal(fromIdleToQueued.kick, false);
  const fromIdleToDone = view.computeBarView({ status: status({ kind: 'done' }), settings: BASE_SETTINGS, skin: 'liquid', previousState: 'idle' });
  assert.equal(fromIdleToDone.kick, true);
  const same = view.computeBarView({ status: status({ kind: 'downloading' }), settings: BASE_SETTINGS, skin: 'liquid', previousState: 'downloading' });
  assert.equal(same.kick, false);
});

test('主进程推送输入条状态前做脏检查，避免相同快照反复跨进程发送', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(main, /const key = JSON\.stringify\(snapshot\);\s*if \(key === lastBarStatusKey\) return;/);
  assert.match(main, /lastBarStatusKey = '';\s*barWindow\.loadFile\(path\.join\(__dirname, 'bar\.html'\)\)/);
});
