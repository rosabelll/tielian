'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BAR_WIDTH_MIN,
  BAR_WIDTH_MAX,
  clampBarWidth,
  matchTaskbarsToDisplays,
  taskbarToDip,
  resolveTaskbars,
  chooseTaskbar,
  stabilizeTaskbars,
  computeBarPosition,
  xRelativeToDisplay,
  defaultPanelPosition,
  clampPanelToWorkArea,
  resolvePanelWorkArea,
  fallbackTaskbars,
} = require('../src/bar-layout');

function displays() {
  return [
    {
      id: 3026771972,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1,
    },
    {
      id: 3241262226,
      bounds: { x: -1080, y: -455, width: 1080, height: 1920 },
      workArea: { x: -1080, y: -455, width: 1080, height: 1880 },
      scaleFactor: 1,
    },
  ];
}

function probeState() {
  return {
    taskbars: [
      {
        primary: false,
        x: -1080,
        y: 1425,
        w: 1080,
        h: 40,
        horizontal: true,
        visible: true,
        tray: -113,
        start: -1032,
        mon: { l: -1080, t: -455, r: 0, b: 1465 },
      },
      {
        primary: true,
        x: 0,
        y: 1040,
        w: 1920,
        h: 40,
        horizontal: true,
        visible: true,
        tray: 1068,
        start: 48,
        mon: { l: 0, t: 0, r: 1920, b: 1080 },
      },
    ],
    fgFull: false,
    lbutton: false,
    theme: 'dark',
  };
}

test('任务栏物理矩形映射到对应的显示器 DIP 坐标', () => {
  const bars = resolveTaskbars(probeState(), displays());
  assert.equal(bars.length, 2);
  const primary = bars.find((bar) => bar.displayId === '3026771972');
  const secondary = bars.find((bar) => bar.displayId === '3241262226');
  assert.ok(primary && secondary);
  assert.deepEqual({ x: primary.x, y: primary.y, width: primary.width, height: primary.height }, { x: 0, y: 1040, width: 1920, height: 40 });
  assert.equal(primary.rightLimit, 1064);
  assert.equal(primary.leftLimit, 52);
  assert.deepEqual({ x: secondary.x, y: secondary.y, width: secondary.width, height: secondary.height }, { x: -1080, y: 1425, width: 1080, height: 40 });
  assert.equal(secondary.rightLimit, -117);
  assert.equal(secondary.leftLimit, -1028);
});

test('高 DPI 显示器的任务栏坐标按缩放折算', () => {
  const scaled = [{
    id: 1,
    bounds: { x: 0, y: 0, width: 1536, height: 864 },
    workArea: { x: 0, y: 0, width: 1536, height: 832 },
    scaleFactor: 1.25,
  }];
  const bar = {
    primary: true,
    x: 0,
    y: 1040,
    w: 1920,
    h: 40,
    tray: 1335,
    start: 60,
    visible: true,
    mon: { l: 0, t: 0, r: 1920, b: 1080 },
  };
  const dip = taskbarToDip(bar, scaled[0]);
  assert.deepEqual({ x: dip.x, y: dip.y, width: dip.width, height: dip.height }, { x: 0, y: 832, width: 1536, height: 32 });
  assert.equal(dip.leftLimit, 52);
  assert.equal(dip.rightLimit, 1064);
});

test('Win11 居中任务栏：开始按钮在中间时不充当左边界，输入条可拖到任务栏左侧', () => {
  // Win11 默认 TaskbarAl=1：开始按钮在任务栏中间（start 为其右缘），
  // 左半条任务栏不应因为开始按钮而被判成不可用区域。
  const state = {
    taskbars: [{
      primary: true,
      x: 0,
      y: 1032,
      w: 1920,
      h: 48,
      horizontal: true,
      visible: true,
      tray: 1384,
      start: 872,
      mon: { l: 0, t: 0, r: 1920, b: 1080 },
    }],
  };
  const bars = resolveTaskbars(state, displays());
  assert.equal(bars.length, 1);
  const primary = bars[0];
  assert.equal(primary.leftLimit, 4);
  assert.equal(primary.rightLimit, 1380);
  // 拖到最左（以及越过左边界）都会被夹到任务栏左缘而不是居中开始按钮右侧
  assert.equal(computeBarPosition({ taskbar: primary, width: 410, height: 48, xAbs: 0 }).x, 4);
  assert.equal(computeBarPosition({ taskbar: primary, width: 410, height: 48, xAbs: 600 }).x, 600);
  // 默认仍贴在托盘左侧
  assert.equal(computeBarPosition({ taskbar: primary, width: 410, height: 48 }).x, 970);
});

test('开始按钮仍贴在任务栏左端时（Win10 / Win11 左对齐）继续避开它', () => {
  const state = {
    taskbars: [{
      primary: true,
      x: 0,
      y: 1032,
      w: 1920,
      h: 48,
      horizontal: true,
      visible: true,
      tray: 1384,
      start: 48,
      mon: { l: 0, t: 0, r: 1920, b: 1080 },
    }],
  };
  const primary = resolveTaskbars(state, displays())[0];
  assert.equal(primary.leftLimit, 52);
  assert.equal(computeBarPosition({ taskbar: primary, width: 410, height: 48, xAbs: 0 }).x, 52);
});

test('chooseTaskbar 优先匹配指定显示器，否则回落主屏', () => {
  const bars = resolveTaskbars(probeState(), displays());
  assert.equal(chooseTaskbar(bars, '3241262226').displayId, '3241262226');
  assert.equal(chooseTaskbar(bars, '999').displayId, '3026771972');
  assert.equal(chooseTaskbar(bars, '').displayId, '3026771972');
});

test('输入条默认贴右边界并避开托盘/右侧小组件', () => {
  const bars = resolveTaskbars(probeState(), displays());
  const primary = bars.find((bar) => bar.primary);
  const rect = computeBarPosition({ taskbar: primary, width: 330, height: 34 });
  assert.deepEqual(rect, { x: 734, y: 1043, width: 330, height: 34 });
  // 不能压到开始按钮，也不能压到右侧托盘/CPU 监控小组件
  assert.ok(rect.x >= primary.leftLimit);
  assert.ok(rect.x + rect.width <= primary.rightLimit);
});

test('输入条位置越界时被夹在可用区域内', () => {
  const bars = resolveTaskbars(probeState(), displays());
  const primary = bars.find((bar) => bar.primary);
  assert.equal(computeBarPosition({ taskbar: primary, width: 330, height: 34, xAbs: 5000 }).x, 734);
  assert.equal(computeBarPosition({ taskbar: primary, width: 330, height: 34, xAbs: -800 }).x, 52);
});

test('拖到副屏后按副屏任务栏重新计算', () => {
  const bars = resolveTaskbars(probeState(), displays());
  const secondary = bars.find((bar) => !bar.primary);
  const rect = computeBarPosition({ taskbar: secondary, width: 330, height: 34 });
  assert.deepEqual(rect, { x: -447, y: 1428, width: 330, height: 34 });
  const rel = xRelativeToDisplay(rect.x, secondary.displayBounds);
  assert.equal(rel, 633);
  // 恢复时显示器原点在 -1080，应回到同一绝对位置
  assert.equal(secondary.displayBounds.x + rel, rect.x);
});

test('面板默认落在所选显示器右下角，矮屏也不越出工作区', () => {
  const pos = defaultPanelPosition({
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    panelWidth: 464,
    panelHeight: 712,
  });
  assert.deepEqual(pos, { x: 1442, y: 318, width: 464, height: 712 });
  // 副屏原点为负且较矮：右下角按副屏自己的工作区计算
  const secondary = defaultPanelPosition({
    workArea: { x: -1080, y: -455, width: 1080, height: 1880 },
    panelWidth: 464,
    panelHeight: 712,
  });
  assert.deepEqual(secondary, { x: -478, y: 703, width: 464, height: 712 });
  assert.ok(secondary.x >= -1080 && secondary.x + 464 <= 0);
});

test('记忆的面板位置按屏幕夹回工作区，完全离屏时回退右下角', () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const secondary = { x: -1080, y: -455, width: 1080, height: 1880 };
  // 拖动位置在屏内：原样保留
  assert.deepEqual(clampPanelToWorkArea({
    x: 300, y: 200, panelWidth: 464, panelHeight: 712, workArea: primary,
  }), { x: 300, y: 200, width: 464, height: 712 });
  // 分辨率变小后越界：夹回工作区内（保留 8px 边距）
  const clamped = clampPanelToWorkArea({
    x: 1800, y: 900, panelWidth: 464, panelHeight: 712, workArea: { x: 0, y: 0, width: 1366, height: 728 },
  });
  assert.equal(clamped.x, 1366 - 464 - 8);
  assert.equal(clamped.y, 728 - 712 - 8);
  // 位置仍在某块屏幕内（含负坐标副屏）
  const areas = [primary, secondary];
  assert.deepEqual(resolvePanelWorkArea({ workAreas: areas, x: -400, y: 100, width: 464, height: 712 }), secondary);
  assert.deepEqual(resolvePanelWorkArea({ workAreas: areas, x: 500, y: 100, width: 464, height: 712 }), primary);
  // 显示器被拔掉、位置完全落在屏幕外：视为无效，回退右下角
  assert.equal(resolvePanelWorkArea({ workAreas: [primary], x: -400, y: 100, width: 464, height: 712 }), null);
  // 只露出一小条（可见部分不足 80×48）：同样视为无效
  assert.equal(resolvePanelWorkArea({ workAreas: [primary], x: 1900, y: 100, width: 464, height: 712 }), null);
});

test('探测不可用时退回到 Electron workArea 估算任务栏', () => {
  const bars = fallbackTaskbars(displays());
  assert.equal(bars.length, 2);
  const primary = bars.find((bar) => bar.displayId === '3026771972');
  assert.ok(primary);
  assert.equal(primary.y, 1040);
  assert.equal(primary.height, 40);
  assert.equal(primary.visible, true);
  const secondary = bars.find((bar) => bar.displayId === '3241262226');
  assert.equal(secondary.y, 1425);
  assert.equal(secondary.height, 40);
});

test('matchTaskbarsToDisplays 对同分辨率显示器仍能一一配对', () => {
  const fakeDisplays = [
    { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
    { id: 1, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
  ];
  const bars = [
    { primary: true, x: 0, y: 1040, w: 1920, h: 40, tray: 1700, start: 48, visible: true, mon: { l: 0, t: 0, r: 1920, b: 1080 } },
    { primary: false, x: 1920, y: 1040, w: 1920, h: 40, tray: 3620, start: 1968, visible: true, mon: { l: 1920, t: 0, r: 3840, b: 1080 } },
  ];
  const pairs = matchTaskbarsToDisplays(bars, fakeDisplays);
  assert.equal(pairs.length, 2);
  assert.equal(pairs.find((pair) => pair.taskbar.primary).display.id, 2);
  assert.equal(pairs.find((pair) => !pair.taskbar.primary).display.id, 1);
});

test('任务栏句柄随几何一起传递，供识别 Explorer 重启', () => {
  const state = probeState();
  state.taskbars[0].hwnd = 111;
  state.taskbars[1].hwnd = 222;
  const bars = resolveTaskbars(state, displays());
  assert.equal(bars.find((bar) => bar.primary).handle, 222);
  assert.equal(bars.find((bar) => !bar.primary).handle, 111);
});

test('竖向任务栏不承载输入条：会被跳过而不是横着压上去', () => {
  const vertical = {
    displayId: '1',
    primary: true,
    visible: true,
    horizontal: false,
    handle: 5,
    x: 0,
    y: 0,
    width: 48,
    height: 1080,
    leftLimit: 4,
    rightLimit: 1080,
  };
  const horizontal = {
    displayId: '2',
    primary: false,
    visible: true,
    horizontal: true,
    handle: 6,
    x: 48,
    y: 1040,
    width: 1872,
    height: 40,
    leftLimit: 52,
    rightLimit: 1700,
  };
  // 指定了竖向屏也拿不到它，只能回落到可用的横向任务栏
  assert.equal(chooseTaskbar([vertical, horizontal], '1').displayId, '2');
  assert.equal(chooseTaskbar([vertical], '1'), null);
});

test('右边界迟滞：缩小立即生效，缓慢变大被钉住，突增/句柄变化/超时后重新取值', () => {
  const cache = new Map();
  const make = (rightLimit, handle = 10) => ([{
    displayId: '1', primary: true, visible: true, horizontal: true, handle, rightLimit,
  }]);
  const t0 = 1000000;
  stabilizeTaskbars(make(1064), cache, t0);
  assert.equal(cache.get('1').limit, 1064);
  // 托盘图标多了一个，右边界慢慢往右长 20px：保持不动
  assert.equal(stabilizeTaskbars(make(1084), cache, t0 + 1000)[0].rightLimit, 1064);
  // 托盘变宽，可用区变小：立刻跟随
  assert.equal(stabilizeTaskbars(make(1000), cache, t0 + 2000)[0].rightLimit, 1000);
  // 一次跳变超过 64px：接受新值
  assert.equal(stabilizeTaskbars(make(1120), cache, t0 + 3000)[0].rightLimit, 1120);
  // Explorer 重启后句柄变了：旧迟滞作废，即使只是小幅变化也接受
  assert.equal(stabilizeTaskbars(make(1140, 11), cache, t0 + 4000)[0].rightLimit, 1140);
  assert.equal(cache.get('1').handle, 11);
  // 一分钟没有变化：过期重取
  stabilizeTaskbars(make(1140, 11), cache, t0 + 5000);
  assert.equal(stabilizeTaskbars(make(1160, 11), cache, t0 + 5000 + 61000)[0].rightLimit, 1160);
  // 显示器被拔掉：对应缓存清理
  stabilizeTaskbars([], cache, t0 + 70000);
  assert.equal(cache.size, 0);
});

test('探针托盘边界回退时的突增不会把输入条甩到右侧', () => {
  const cache = new Map();
  const make = (rightLimit, trayFallback) => ([{
    displayId: '1', primary: true, visible: true, horizontal: true, handle: 7, rightLimit, trayFallback,
  }]);
  const t0 = 2000000;
  stabilizeTaskbars(make(1064, false), cache, t0);
  // 打开开始菜单/聚焦任务栏时 TrayNotifyWnd 暂时消失，探针退回粗略边界
  const fallback = stabilizeTaskbars(make(1736, true), cache, t0 + 500)[0];
  assert.equal(fallback.rightLimit, 1064);
  assert.equal(cache.get('1').limit, 1064);
  // 正常探针上报的大边界（例如第三方任务栏小工具被移除）仍可接受
  assert.equal(stabilizeTaskbars(make(1736, false), cache, t0 + 1500)[0].rightLimit, 1736);
});

test('同型号显示器错位摆放时按位置优先配对任务栏', () => {
  const fakeDisplays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
    { id: 2, bounds: { x: 1920, y: -200, width: 1920, height: 1080 }, workArea: { x: 1920, y: -200, width: 1920, height: 1040 }, scaleFactor: 1 },
  ];
  const bars = [
    { primary: true, x: 0, y: 1040, w: 1920, h: 40, tray: 1700, start: 48, visible: true, hwnd: 1, mon: { l: 0, t: 0, r: 1920, b: 1080 } },
    { primary: false, x: 1920, y: 840, w: 1920, h: 40, tray: 3620, start: 1968, visible: true, hwnd: 2, mon: { l: 1920, t: -200, r: 3840, b: 880 } },
  ];
  const pairs = matchTaskbarsToDisplays(bars, fakeDisplays);
  assert.equal(pairs.find((pair) => pair.taskbar.hwnd === 1).display.id, 1);
  assert.equal(pairs.find((pair) => pair.taskbar.hwnd === 2).display.id, 2);
});

test('输入条宽度限制在允许区间内', () => {
  assert.equal(BAR_WIDTH_MIN, 180);
  assert.equal(BAR_WIDTH_MAX, 640);
  assert.equal(clampBarWidth(410), 410);
  assert.equal(clampBarWidth(120), 180);
  assert.equal(clampBarWidth(999), 640);
  assert.equal(clampBarWidth('520'), 520);
  assert.equal(clampBarWidth('abc'), 410);
  assert.equal(clampBarWidth(undefined), 410);
});

test('输入条所在显示器被全屏窗口盖住时，任务栏几何保留 fullscreen 标记', () => {
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
  };
  const bar = {
    primary: true, x: 0, y: 1040, w: 1920, h: 40, tray: 1700, start: 48,
    visible: true, hwnd: 1, fullscreen: true, mon: { l: 0, t: 0, r: 1920, b: 1080 },
  };
  assert.equal(taskbarToDip(bar, display).fullscreen, true);
  assert.equal(taskbarToDip({ ...bar, fullscreen: false }, display).fullscreen, false);
  assert.equal(taskbarToDip({ ...bar, fullscreen: undefined }, display).fullscreen, false);
  assert.equal(fallbackTaskbars([display])[0].fullscreen, false);
});
