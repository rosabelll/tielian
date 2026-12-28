'use strict';

const BAR_WIDTH_MIN = 180;
const BAR_WIDTH_MAX = 640;
const BAR_WIDTH_DEFAULT = 410;

function clampBarWidth(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return BAR_WIDTH_DEFAULT;
  return Math.round(Math.min(BAR_WIDTH_MAX, Math.max(BAR_WIDTH_MIN, n)));
}

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function sortedDisplays(displays) {
  return [...(Array.isArray(displays) ? displays : [])].sort((a, b) => {
    const ax = a && a.bounds ? a.bounds.x : 0;
    const bx = b && b.bounds ? b.bounds.x : 0;
    if (ax !== bx) return ax - bx;
    const ay = a && a.bounds ? a.bounds.y : 0;
    const by = b && b.bounds ? b.bounds.y : 0;
    return ay - by;
  });
}

function displayPhysicalSize(display) {
  const scale = Number(display && display.scaleFactor) || 1;
  const bounds = display && display.bounds ? display.bounds : { width: 0, height: 0 };
  return { width: bounds.width * scale, height: bounds.height * scale, scale };
}

/**
 * Pair probe taskbars (physical px) with Electron displays (DIP) one-to-one.
 * Works for uniform scaling and picks the best matching display per monitor
 * when DPI scales differ.
 */
function matchTaskbarsToDisplays(taskbars, displays) {
  const bars = Array.isArray(taskbars) ? taskbars : [];
  const list = sortedDisplays(displays);
  const used = new Set();
  const pairs = [];
  for (const taskbar of bars) {
    const mon = (taskbar && taskbar.mon) || {};
    const monW = Number(mon.r) - Number(mon.l);
    const monH = Number(mon.b) - Number(mon.t);
    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      if (used.has(i)) continue;
      const display = list[i];
      const physical = displayPhysicalSize(display);
      const bounds = display.bounds || { x: 0, y: 0, width: 0, height: 0 };
      // Size and position both matter: identical monitors are common, and
      // when the desktop is rearranged the taskbar's rect is what moved.
      const sizeDiff = Math.abs(physical.width - monW) + Math.abs(physical.height - monH);
      const posDiff = Math.abs(Number(bounds.x || 0) * physical.scale - Number(mon.l))
        + Math.abs(Number(bounds.y || 0) * physical.scale - Number(mon.t));
      let score = sizeDiff + posDiff * 0.5;
      // Tie-breaker for identical monitors: prefer matching position order.
      const rankDiff = Math.abs(i - bars.indexOf(taskbar));
      score += rankDiff * 0.01;
      if (score < bestScore) {
        bestScore = score;
        best = { display, index: i };
      }
    }
    if (best) {
      used.add(best.index);
      pairs.push({ taskbar, display: best.display });
    }
  }
  return pairs;
}

/**
 * Convert one physical-pixel taskbar into DIP geometry matching Electron's
 * coordinate space for the paired display.
 */
function taskbarToDip(taskbar, display) {
  const scale = Number(display && display.scaleFactor) || 1;
  const bounds = (display && display.bounds) || { x: 0, y: 0, width: 0, height: 0 };
  const mon = taskbar.mon || {};
  const local = (value, origin) => (Number(value) - Number(origin)) / scale;
  const x = bounds.x + local(taskbar.x, mon.l);
  const y = bounds.y + local(taskbar.y, mon.t);
  const width = Number(taskbar.w) / scale;
  const height = Number(taskbar.h) / scale;
  // Probe 的 start 是开始按钮右缘。Windows 11 默认把任务栏图标居中，
  // 开始按钮会落在任务栏中间；若仍拿它当左边界，输入条就被困在居中图标
  // 右侧，永远拖不到任务栏左半边。只有开始按钮确实贴在任务栏左端
  // （Win10 / Win11 左对齐）时才把它当左边界，否则可用区从任务栏左缘开始。
  const startOffset = Number(taskbar.start) - Number(taskbar.x);
  const startAnchoredLeft = Number.isFinite(startOffset)
    && startOffset >= 0
    && startOffset <= Number(taskbar.w) * 0.25;
  const leftEdge = startAnchoredLeft
    ? bounds.x + local(taskbar.start, mon.l)
    : x;
  const leftLimit = leftEdge + 4;
  const rightLimit = bounds.x + local(taskbar.tray, mon.l) - 4;
  return {
    displayId: String(display.id),
    displayBounds: bounds,
    workArea: display.workArea || bounds,
    primary: Boolean(taskbar.primary),
    visible: Boolean(taskbar.visible),
    horizontal: taskbar.horizontal !== false,
    handle: taskbar.hwnd !== undefined ? taskbar.hwnd : (taskbar.handle !== undefined ? taskbar.handle : null),
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    leftLimit: Math.round(leftLimit),
    rightLimit: Math.round(rightLimit),
    trayFallback: Boolean(taskbar.trayFallback),
    // 该任务栏所在显示器当前是否被全屏窗口盖住（探针按显示器判定，与焦点无关）。
    fullscreen: Boolean(taskbar.fullscreen),
  };
}

/** Fallback geometry derived from Electron screen workArea when the probe is unavailable. */
function fallbackTaskbars(displays, primaryId = null) {
  const list = sortedDisplays(displays);
  const wantedId = primaryId === null || primaryId === undefined ? '' : String(primaryId);
  const primaryDisplay = (wantedId && list.find((d) => String(d.id) === wantedId))
    || list.find((d) => d.bounds && d.bounds.x === 0 && d.bounds.y === 0)
    || list[0]
    || null;
  return list.map((display) => {
    const bounds = display.bounds || { x: 0, y: 0, width: 0, height: 0 };
    const work = display.workArea || bounds;
    const bottomInset = bounds.y + bounds.height - (work.y + work.height);
    const topInset = work.y - bounds.y;
    const scale = Number(display.scaleFactor) || 1;
    let x = bounds.x;
    let y = bounds.y + bounds.height - 40;
    let width = bounds.width;
    let height = 40;
    if (bottomInset >= 24) {
      height = bottomInset;
      y = bounds.y + bounds.height - bottomInset;
    } else if (topInset >= 24) {
      height = topInset;
      y = bounds.y;
    }
    const startInset = Math.round(48 * scale);
    const trayInset = Math.round(Math.min(220, Math.max(130, width * 0.2)) * 1);
    return {
      displayId: String(display.id),
      displayBounds: bounds,
      workArea: work,
      primary: Boolean(primaryDisplay && display.id === primaryDisplay.id),
      visible: true,
      horizontal: true,
      handle: null,
      x,
      y,
      width,
      height,
      leftLimit: bounds.x + startInset + 4,
      rightLimit: bounds.x + width - trayInset - 4,
      fullscreen: false,
    };
  });
}

/** Build DIP taskbar list from probe state, falling back to workArea geometry. */
function resolveTaskbars(probeState, displays, primaryId = null) {
  const list = Array.isArray(displays) ? displays : [];
  const bars = probeState && Array.isArray(probeState.taskbars) ? probeState.taskbars : [];
  if (bars.length > 0) {
    const pairs = matchTaskbarsToDisplays(bars, list);
    if (pairs.length > 0) {
      return pairs.map(({ taskbar, display }) => taskbarToDip(taskbar, display));
    }
  }
  return fallbackTaskbars(list, primaryId);
}

function chooseTaskbar(taskbars, displayId) {
  // The bar is a horizontal strip laid along a taskbar's long axis; a
  // vertical taskbar (left/right edge) cannot host it, so hide instead of
  // placing a 300px+ strip across it.
  const list = (Array.isArray(taskbars) ? taskbars : []).filter((bar) => bar && bar.horizontal !== false);
  if (list.length === 0) return null;
  const wanted = String(displayId || '');
  if (wanted) {
    const found = list.find((bar) => bar.displayId === wanted);
    if (found) return found;
  }
  const primary = list.find((bar) => bar.primary && bar.visible !== false);
  if (primary) return primary;
  const anyPrimary = list.find((bar) => bar.primary);
  if (anyPrimary) return anyPrimary;
  return list.find((bar) => bar.visible !== false) || list[0];
}

const STABLE_LIMIT_TTL_MS = 60 * 1000;
const STABLE_LIMIT_GROW_STEP = 64;

/**
 * Keeps the usable right boundary of each taskbar from jittering with the
 * tray and third-party taskbar widgets: shrinking applies at once, growth
 * only when it jumps by more than 64px. The pin is re-taken when the
 * taskbar window changes (Explorer restarted) or after a minute, and
 * entries for displays that are gone are dropped, so a rebuilt taskbar
 * never inherits a stale boundary.
 */
function stabilizeTaskbars(taskbars, cache, now = Date.now()) {
  const list = Array.isArray(taskbars) ? taskbars : [];
  const store = cache instanceof Map ? cache : new Map();
  const present = new Set();
  for (const bar of list) {
    if (!bar) continue;
    const key = bar.displayId;
    present.add(key);
    if (bar.visible === false) continue;
    const prev = store.get(key);
    const handle = bar.handle !== undefined ? bar.handle : null;
    const expired = !prev
      || now - prev.at > STABLE_LIMIT_TTL_MS
      || (prev.handle !== null && handle !== null && prev.handle !== handle);
    if (expired) {
      store.set(key, { limit: bar.rightLimit, handle, at: now });
    } else if (bar.rightLimit < prev.limit) {
      store.set(key, { limit: bar.rightLimit, handle, at: now });
    } else if (bar.rightLimit > prev.limit + STABLE_LIMIT_GROW_STEP) {
      if (bar.trayFallback) {
        // The probe lost the tray children (shell flyout / taskbar focus) and
        // fell back to its coarse boundary; never let the bar jump with it.
        bar.rightLimit = prev.limit;
        prev.at = now;
      } else {
        store.set(key, { limit: bar.rightLimit, handle, at: now });
      }
    } else {
      bar.rightLimit = prev.limit;
      prev.at = now;
      if (prev.handle === null && handle !== null) prev.handle = handle;
    }
  }
  for (const key of [...store.keys()]) {
    if (!present.has(key)) store.delete(key);
  }
  return list;
}

function computeBarPosition({ taskbar, width, height, xAbs = null }) {
  if (!taskbar) return null;
  const barWidth = Math.max(120, Math.round(width));
  const barHeight = Math.max(24, Math.round(height));
  const minX = Math.round(taskbar.leftLimit);
  const maxX = Math.round(Math.max(minX, taskbar.rightLimit - barWidth));
  const hasPreferred = xAbs !== null && xAbs !== undefined && xAbs !== '' && Number.isFinite(Number(xAbs));
  const wanted = hasPreferred ? Number(xAbs) : maxX;
  const x = Math.round(clamp(wanted, minX, maxX));
  // 任务栏都是横向条；竖向任务栏由 chooseTaskbar 过滤掉，不再保留不可达的竖向分支。
  const y = Math.round(taskbar.y + (taskbar.height - barHeight) / 2);
  return { x, y, width: barWidth, height: barHeight };
}

function xRelativeToDisplay(xAbs, displayBounds) {
  const origin = displayBounds && Number(displayBounds.x) ? Number(displayBounds.x) : 0;
  return Math.round(Number(xAbs) - origin);
}

/**
 * 面板默认位置：所选显示器的右下角。仅在首次使用（还没有保存过拖动位置）
 * 或保存的位置已经失效（显示器被拔掉）时使用。
 */
function defaultPanelPosition({ workArea, panelWidth, panelHeight, insetRight = 14, insetBottom = 10 }) {
  const area = workArea || { x: 0, y: 0, width: 1920, height: 1080 };
  const width = Math.max(100, Math.round(panelWidth));
  const height = Math.max(100, Math.round(panelHeight));
  return {
    x: Math.max(area.x, Math.round(area.x + area.width - width - insetRight)),
    y: Math.max(area.y, Math.round(area.y + area.height - height - insetBottom)),
    width,
    height,
  };
}

/** 把记忆的面板位置夹回指定工作区，保证整块面板可见、不越过四边。 */
function clampPanelToWorkArea({ x, y, panelWidth, panelHeight, workArea, margin = 8 }) {
  const area = workArea || { x: 0, y: 0, width: 1920, height: 1080 };
  const width = Math.max(100, Math.round(panelWidth));
  const height = Math.max(100, Math.round(panelHeight));
  const minX = Math.round(area.x + margin);
  const maxX = Math.round(Math.max(minX, area.x + area.width - width - margin));
  const minY = Math.round(area.y + margin);
  const maxY = Math.round(Math.max(minY, area.y + area.height - height - margin));
  return {
    x: Math.round(clamp(Number(x), minX, maxX)),
    y: Math.round(clamp(Number(y), minY, maxY)),
    width,
    height,
  };
}

/**
 * 在多屏工作区里为记忆的位置找到重叠面积最大的那块屏；
 * 可见部分太小（屏幕布局变了、显示器被拔掉）时返回 null，让调用方回退到右下角。
 */
function resolvePanelWorkArea({ workAreas, x, y, width, height, minVisibleWidth = 80, minVisibleHeight = 48 }) {
  let best = null;
  for (const area of Array.isArray(workAreas) ? workAreas : []) {
    if (!area) continue;
    const overlapX = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
    const overlapY = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
    if (overlapX <= 0 || overlapY <= 0) continue;
    const overlapArea = overlapX * overlapY;
    if (!best || overlapArea > best.overlapArea) {
      best = { workArea: area, overlapX, overlapY, overlapArea };
    }
  }
  if (!best) return null;
  if (best.overlapX < minVisibleWidth || best.overlapY < minVisibleHeight) return null;
  return best.workArea;
}

module.exports = {
  BAR_WIDTH_MIN,
  BAR_WIDTH_MAX,
  BAR_WIDTH_DEFAULT,
  clampBarWidth,
  clamp,
  matchTaskbarsToDisplays,
  taskbarToDip,
  fallbackTaskbars,
  resolveTaskbars,
  chooseTaskbar,
  stabilizeTaskbars,
  computeBarPosition,
  xRelativeToDisplay,
  defaultPanelPosition,
  clampPanelToWorkArea,
  resolvePanelWorkArea,
};
