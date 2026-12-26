'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computeBarStatus, formatCountdown } = require('../src/bar-status');

test('空闲时没有状态文字', () => {
  const status = computeBarStatus({ tasks: [], queue: {}, now: 1000 });
  assert.equal(status.kind, 'idle');
  assert.equal(status.label, '');
});

test('下载中显示百分比并附带排队数量', () => {
  const status = computeBarStatus({
    tasks: [
      { status: 'downloading', progress: 42.4, title: '测试视频', quality: '1080p', speedText: '2.4 MiB/s', etaText: '00:08' },
      { status: 'queued', title: '等待中的视频' },
    ],
    queue: {},
    now: 1000,
  });
  assert.equal(status.kind, 'downloading');
  assert.equal(status.label, '42%');
  assert.equal(status.queueSuffix, ' · 排队 1');
  assert.equal(status.title, '测试视频');
});

test('排队中显示排队数量', () => {
  const status = computeBarStatus({
    tasks: [{ status: 'queued', title: 'A' }, { status: 'queued', title: 'B' }],
    queue: {},
    now: 1000,
  });
  assert.equal(status.kind, 'queued');
  assert.equal(status.label, '排队 2');
});

test('风控冷却时显示倒计时', () => {
  const status = computeBarStatus({
    tasks: [{ status: 'queued', title: 'A' }],
    queue: { cooldownUntil: 1000 + 299 * 1000, cooldownReason: '请求被拦截' },
    now: 1000,
  });
  assert.equal(status.kind, 'cooling');
  assert.equal(status.label, '4:59');
  assert.equal(status.detail, '请求被拦截 · 队列自动暂停');
});

test('最新任务是失败时显示失败', () => {
  const status = computeBarStatus({
    tasks: [
      { status: 'error', title: '坏视频', error: '视频不可用', createdAt: 200 },
      { status: 'done', title: '好视频', createdAt: 100 },
    ],
    queue: {},
    now: 1000,
  });
  assert.equal(status.kind, 'error');
  assert.equal(status.label, '失败');
  assert.equal(status.title, '坏视频');
});

test('完成后短暂显示完成，但新任务入队时立即让位', () => {
  const flash = { kind: 'done', label: '完成', percent: 100, until: 3000 };
  const done = computeBarStatus({ tasks: [{ status: 'done', title: 'A' }], queue: {}, now: 2000, flash });
  assert.equal(done.kind, 'done');
  assert.equal(done.label, '完成');

  const queued = computeBarStatus({
    tasks: [
      { status: 'queued', title: 'B', createdAt: 2100 },
      { status: 'done', title: 'A', createdAt: 1000 },
    ],
    queue: {},
    now: 2200,
    flash,
  });
  assert.equal(queued.kind, 'queued');
  assert.equal(queued.label, '排队 1');

  const expired = computeBarStatus({ tasks: [{ status: 'done', title: 'A' }], queue: {}, now: 3100, flash });
  assert.equal(expired.kind, 'idle');
});

test('formatCountdown 处理进位与边界', () => {
  assert.equal(formatCountdown(299000), '4:59');
  assert.equal(formatCountdown(5900), '0:06');
  assert.equal(formatCountdown(-5), '0:00');
});

test('暂停中的任务带 paused 标记，并透传来源平台', () => {
  const status = computeBarStatus({
    tasks: [
      { status: 'pausing', progress: 51.6, title: '暂停的视频', quality: '1080p', platform: 'douyin' },
    ],
    queue: {},
    now: 1000,
  });
  assert.equal(status.kind, 'downloading');
  assert.equal(status.paused, true);
  assert.equal(status.label, '暂停中');
  assert.equal(status.platform, 'douyin');

  const normal = computeBarStatus({
    tasks: [{ status: 'downloading', progress: 10, title: 'A', platform: 'bilibili' }],
    queue: {},
    now: 1000,
  });
  assert.equal(normal.paused, false);
  assert.equal(normal.platform, 'bilibili');
});

test('完成闪屏保留任务来源平台', () => {
  const flash = { kind: 'done', label: '已完成', percent: 100, title: 'A', platform: 'douyin', until: 3000 };
  const status = computeBarStatus({ tasks: [{ status: 'done', title: 'A' }], queue: {}, now: 2000, flash });
  assert.equal(status.kind, 'done');
  assert.equal(status.platform, 'douyin');
});
