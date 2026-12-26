'use strict';

const { musicQualityLabel } = require('./netease');
const { PLATFORMS: PLATFORM_LIST } = require('./shared-constants');

const ACTIVE_STATUSES = new Set(['downloading', 'processing', 'pausing']);
const PLATFORMS = new Set(PLATFORM_LIST);

function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function platformOf(task) {
  return task && PLATFORMS.has(task.platform) ? task.platform : 'bilibili';
}

function newestTask(tasks) {
  let newest = null;
  for (const task of tasks) {
    if (!task) continue;
    if (!newest || (Number(task.createdAt) || 0) > (Number(newest.createdAt) || 0)) newest = task;
  }
  return newest;
}

/**
 * Compact status shown on the taskbar bar.
 * Returns { kind, label, percent, title, detail }.
 * kind: idle | downloading | queued | cooling | error | done
 */
function computeBarStatus({ tasks = [], queue = {}, now = Date.now(), flash = null } = {}) {
  const list = Array.isArray(tasks) ? tasks : [];
  const active = list.find((task) => ACTIVE_STATUSES.has(task.status));
  const pausedTask = newestTask(list.filter((task) => task && task.status === 'paused'));
  const queued = list.filter((task) => task.status === 'queued');
  const cooling = queue && Number(queue.cooldownUntil) > now;

  // Completion flash only when nothing else is pending; a fresh paste should
  // immediately show the new queue state instead of the previous "done".
  if (flash && Number(flash.until) > now && flash.kind && !active && !pausedTask && queued.length === 0) {
    return {
      kind: flash.kind,
      label: String(flash.label || ''),
      percent: Number(flash.percent) || 0,
      title: String(flash.title || ''),
      detail: String(flash.detail || ''),
      platform: platformOf({ platform: flash.platform }),
    };
  }

  if (active) {
    const percent = Math.max(0, Math.min(100, Math.round(Number(active.progress) || 0)));
    const queueSuffix = queued.length > 0 ? ` · 排队 ${queued.length}` : '';
    const detailParts = [];
    if (active.quality) detailParts.push(platformOf(active) === 'netease' ? musicQualityLabel(active.quality) : active.quality);
    if (active.speedText) detailParts.push(active.speedText);
    if (active.etaText) detailParts.push(`剩余 ${active.etaText}`);
    return {
      kind: 'downloading',
      label: active.status === 'pausing' ? '暂停中' : `${percent}%`,
      percent,
      title: String(active.title || ''),
      detail: detailParts.join(' · '),
      queueCount: queued.length,
      queueSuffix,
      paused: active.status === 'pausing',
      platform: platformOf(active),
    };
  }

  // 任务真正暂停（status=paused，下载进程已结束）后也要留在「已暂停」状态，
  // 而不是落回 idle 让用户以为任务已经不存在。
  if (pausedTask) {
    const percent = Math.max(0, Math.min(100, Math.round(Number(pausedTask.progress) || 0)));
    const queueSuffix = queued.length > 0 ? ` · 排队 ${queued.length}` : '';
    return {
      kind: 'downloading',
      label: '已暂停',
      percent,
      title: String(pausedTask.title || ''),
      detail: '已暂停',
      queueCount: queued.length,
      queueSuffix,
      paused: true,
      platform: platformOf(pausedTask),
    };
  }

  if (cooling) {
    const reason = String(queue.cooldownReason || '平台风控');
    return {
      kind: 'cooling',
      label: formatCountdown(Number(queue.cooldownUntil) - now),
      percent: 0,
      title: '平台风控冷却中',
      detail: `${reason} · 队列自动暂停`,
      platform: platformOf(queued[0] || newestTask(list)),
    };
  }

  if (queued.length > 0) {
    return {
      kind: 'queued',
      label: `排队 ${queued.length}`,
      percent: 0,
      title: String(queued[0].title || '等待下载'),
      detail: '等待开始下载',
      platform: platformOf(queued[0]),
    };
  }

  const newest = newestTask(list);
  if (newest && newest.status === 'error') {
    return {
      kind: 'error',
      label: '失败',
      percent: 0,
      title: String(newest.title || '下载失败'),
      detail: String(newest.error || '点击打开面板查看'),
      platform: platformOf(newest),
    };
  }

  return {
    kind: 'idle',
    label: '',
    percent: 0,
    title: '',
    detail: '',
    platform: 'bilibili',
  };
}

module.exports = {
  computeBarStatus,
  formatCountdown,
};
