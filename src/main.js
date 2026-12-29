'use strict';

const { app, BrowserWindow, Tray, Menu, clipboard, dialog, ipcMain, shell, Notification, screen, nativeImage, globalShortcut, net, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { DownloadManager, ACTIVE_STATUSES } = require('./downloader');
const { AccountsManager } = require('./accounts');
const { parseLink, parseAllLinks, looksLikeUrl } = require('./link-parser');
const { acquireInstanceLock, closeInstanceServer } = require('./instance-lock');
const { SysProbe } = require('./sysprobe');
const { UpdateService } = require('./update-service');
const { normalizeRepo } = require('./updater');
const { describeSystem } = require('./system-info');
const { releaseNotesFor } = require('./changelog');
const PACKAGE_JSON = require('../package.json');
const BUILTIN_UPDATE_REPO = normalizeRepo(PACKAGE_JSON.updateRepo || '') || '';
const {
  BAR_WIDTH_DEFAULT,
  clampBarWidth,
  resolveTaskbars,
  chooseTaskbar,
  stabilizeTaskbars,
  computeBarPosition,
  xRelativeToDisplay,
  defaultPanelPosition,
  clampPanelToWorkArea,
  resolvePanelWorkArea,
} = require('./bar-layout');
const { computeBarStatus } = require('./bar-status');
const { VIDEO_QUALITY_OPTIONS } = require('./shared-constants');

const APP_NAME = '贴链一下';
// 开发版（开发版文件夹里的测试包）通过打包时的 channel=dev 标记识别：
// 使用独立的单实例端口、数据目录和提示文案，可与已安装的正式版同时运行。
const CHANNEL = PACKAGE_JSON.channel === 'dev' ? 'dev' : 'stable';
const DEV_CHANNEL = CHANNEL === 'dev';
const APP_DISPLAY_NAME = DEV_CHANNEL ? `${APP_NAME} 开发版` : APP_NAME;
if (DEV_CHANNEL) {
  // 与正式版隔离 Electron 的缓存 / 会话目录，避免两个版本同时运行时互相占用。
  try {
    app.setPath('userData', path.join(app.getPath('appData'), APP_DISPLAY_NAME));
  } catch { /* 保持默认路径 */ }
}
const INSTANCE_LOCK_OPTIONS = DEV_CHANNEL
  ? { mark: 'tielian-dev-instance', portBase: 30000 }
  : {};
function canWriteDataSubdir(baseDir) {
  try {
    const dir = path.join(baseDir, 'data');
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}
function resolveWorkspace() {
  if (process.env.TIELIAN_RUNTIME_HOME) return path.resolve(process.env.TIELIAN_RUNTIME_HOME);
  if (!app.isPackaged) return path.resolve(__dirname, '..');
  const base = path.dirname(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
  // 安装到 Program Files 等只读目录时，数据目录退回用户 AppData，避免设置/任务/登录态无法保存。
  if (canWriteDataSubdir(base)) return base;
  const fallback = app.getPath('userData');
  try {
    fs.mkdirSync(path.join(fallback, 'data'), { recursive: true });
  } catch { /* 交给后续逻辑兜底 */ }
  return fallback;
}

const WORKSPACE_DIR = resolveWorkspace();
const DATA_DIR = path.join(WORKSPACE_DIR, 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const STATE_FILE = path.join(WORKSPACE_DIR, 'data', 'tasks.json');
const DEFAULT_DOWNLOAD_DIR = app.isPackaged
  ? path.join(app.getPath('downloads'), '贴链一下')
  : path.join(WORKSPACE_DIR, 'downloads');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const BIN_DIR = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, '..', 'bin');
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const ICON_PATH = path.join(__dirname, '..', 'assets', 'icon.png');
const TRAY_ICON_PATH = path.join(__dirname, '..', 'assets', 'tray.ico');
const TRAY_ICON_FALLBACK = path.join(__dirname, '..', 'assets', 'tray.png');
const BAR_HEIGHT = 34;
const BAR_WINDOW_MIN_HEIGHT = 40;
const BAR_FLASH_MS = 6000;
const BAR_SKINS = ['liquid', 'fluent', 'minimal', 'vivid', 'gauge'];
const BAR_SKIN_DEFAULT = 'liquid';
const BAR_TITLE = `${APP_DISPLAY_NAME} · 任务栏输入条`;
const BAR_LAYOUT_DEBOUNCE_MS = 45;
const barStableRight = new Map();
// 主进程脚本开始执行的时刻：用于在日志里记录启动耗时（app ready / bar shown 各花了多久）。
const MAIN_LOADED_AT = Date.now();

const DEFAULT_SETTINGS = {
  downloadDir: DEFAULT_DOWNLOAD_DIR,
  quality: '1080p',
  cookiesMode: 'account',
  cookieFile: '',
  autoStart: false,
  autoDownloadOnPaste: true,
  taskIntervalSec: 3,
  riskCooldown: true,
  pinOnTop: true,
  displayTarget: 'auto',
  // 主面板拖动后的位置（跨重启记住）：null 表示从未拖动，使用所选显示器右下角。
  panelX: null,
  panelY: null,
  hotkey: 'CommandOrControl+Alt+D',
  barDisplayId: '',
  barX: null,
  barWidth: BAR_WIDTH_DEFAULT,
  barSkin: BAR_SKIN_DEFAULT,
  barClickDownload: true,
  barSound: true,
  updateRepo: BUILTIN_UPDATE_REPO,
  autoCheckUpdate: true,
  // 已看过「本次更新内容」弹窗的版本号；与当前版本不同时启动后弹出一次。
  lastSeenVersion: '',
  // 全新安装后首次启动展示一次「使用教程」；旧版本升级上来的设置里没有这个标记，不会弹出。
  tutorialPending: false,
};

let mainWindow = null;
let mainReady = false;
let pendingMainTrigger = '';
let mainRecycleTimer = null;
const MAIN_IDLE_RECYCLE_MS = 5 * 60 * 1000;
let barWindow = null;
let barReady = false;
let barShowDeadline = 0;
let barDeadlineTimer = null;
let barLastRect = null;
let barTheme = 'dark';
let probe = null;
let probeState = null;
let latestQueue = null;
let barDrag = null;
let barDragTimer = null;
let barLayoutTimer = null;
let barDragSawDown = false;
let mainDrag = null;
let mainDragTimer = null;
let barFlash = null;
let barFlashTimer = null;
let barZTimer = null;
let barTaskbarKey = '';
let barShellPopup = false;
let barFgFull = false;
// 拖动宽度滑块时的临时预览宽度：只影响窗口几何，不写入设置文件。
let barWidthPreview = null;
let barLastNote = '';
let barHiddenReason = '';
let tray = null;
let manager = null;
let accounts = null;
let updateService = null;
let updateAutoFirstTimer = null;
let updateAutoInterval = null;
const notifiedUpdates = new Set();
let settings = { ...DEFAULT_SETTINGS };
let isQuitting = false;
let changelogPromptShown = false;
let tutorialPromptShown = false;

app.setName(APP_NAME);
// 只有需要常驻刷新的窗口显式关闭后台节流（输入条、登录窗口在自己的
// BrowserWindow 上设置 backgroundThrottling: false）；主面板恢复 Chromium
// 默认节流与系统遮挡检测，隐藏/被盖住时不再绘制，内存也能被回收。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-sandbox');
app.commandLine.appendSwitch('in-process-gpu');
// Completion chime plays without a gesture once a download finishes.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.env.TIELIAN_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(process.env.TIELIAN_DEBUG_PORT));
}
try {
  fs.mkdirSync(path.join(DATA_DIR, 'profile'), { recursive: true });
  app.setPath('userData', path.join(DATA_DIR, 'profile'));
} catch { /* fall back to Electron's default userData */ }

let logRotated = false;
function logLine(message) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const file = path.join(LOG_DIR, 'app.log');
    if (!logRotated) {
      logRotated = true;
      // 长期运行时限制日志体积：超过 1 MB 时轮转一次，旧日志保留为 app.log.1。
      try {
        if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.1`);
      } catch { /* 还没有日志文件 */ }
    }
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch { /* logging must never break the app */ }
}

function loadSettings() {
  const existed = fs.existsSync(SETTINGS_FILE);
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    const merged = { ...DEFAULT_SETTINGS };
    if (typeof raw.downloadDir === 'string' && raw.downloadDir.trim()) merged.downloadDir = path.resolve(raw.downloadDir.trim());
    if (VIDEO_QUALITY_OPTIONS.includes(raw.quality)) merged.quality = raw.quality;
    if (['account', 'none', 'edge', 'chrome', 'firefox', 'file'].includes(raw.cookiesMode)) merged.cookiesMode = raw.cookiesMode;
    if (typeof raw.cookieFile === 'string') merged.cookieFile = raw.cookieFile;
    if (typeof raw.autoStart === 'boolean') merged.autoStart = raw.autoStart;
    if (typeof raw.autoDownloadOnPaste === 'boolean') merged.autoDownloadOnPaste = raw.autoDownloadOnPaste;
    if (raw.taskIntervalSec !== undefined) {
      const value = Number(raw.taskIntervalSec);
      if (Number.isFinite(value) && value >= 0 && value <= 120) merged.taskIntervalSec = Math.round(value);
    }
    if (typeof raw.riskCooldown === 'boolean') merged.riskCooldown = raw.riskCooldown;
    if (typeof raw.pinOnTop === 'boolean') merged.pinOnTop = raw.pinOnTop;
    if (typeof raw.displayTarget === 'string' && /^(auto|primary|-?\d+)$/.test(raw.displayTarget.trim())) {
      merged.displayTarget = raw.displayTarget.trim();
    }
    const panelX = raw.panelX === null || raw.panelX === undefined || raw.panelX === '' ? NaN : Number(raw.panelX);
    const panelY = raw.panelY === null || raw.panelY === undefined || raw.panelY === '' ? NaN : Number(raw.panelY);
    if (Number.isFinite(panelX) && Number.isFinite(panelY)) {
      merged.panelX = Math.round(panelX);
      merged.panelY = Math.round(panelY);
    }
    if (typeof raw.hotkey === 'string') merged.hotkey = raw.hotkey.trim();
    if (typeof raw.barDisplayId === 'string' && /^-?\d+$/.test(raw.barDisplayId.trim())) {
      merged.barDisplayId = raw.barDisplayId.trim();
    }
    if (raw.barX !== null && raw.barX !== undefined) {
      const value = Number(raw.barX);
      if (Number.isFinite(value)) merged.barX = Math.round(value);
    }
    if (raw.barWidth !== undefined) merged.barWidth = clampBarWidth(raw.barWidth);
    if (BAR_SKINS.includes(raw.barSkin)) merged.barSkin = raw.barSkin;
    if (typeof raw.barClickDownload === 'boolean') merged.barClickDownload = raw.barClickDownload;
    if (typeof raw.barSound === 'boolean') merged.barSound = raw.barSound;
    // 更新仓库来自打包内置配置，不读取 settings.json 里的旧值，避免被误改后收不到更新。
    merged.updateRepo = BUILTIN_UPDATE_REPO;
    if (typeof raw.autoCheckUpdate === 'boolean') merged.autoCheckUpdate = raw.autoCheckUpdate;
    if (typeof raw.lastSeenVersion === 'string') merged.lastSeenVersion = raw.lastSeenVersion.trim().slice(0, 40);
    if (typeof raw.tutorialPending === 'boolean') merged.tutorialPending = raw.tutorialPending;
    settings = merged;
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
  if (!existed) {
    // 之前没有 settings.json 说明是全新安装（而不是从旧版本升级）。
    // 立即写盘，保证教程确认状态和后续设置都有归属。
    settings.tutorialPending = true;
    persistSettings();
  }
  try { fs.mkdirSync(settings.downloadDir, { recursive: true }); } catch { /* reported on use */ }
}

function persistSettings() {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
    return true;
  } catch (error) {
    logLine(`persistSettings failed: ${error.message}`);
    return false;
  }
}

function publicSettings() {
  return {
    ...settings,
    channel: CHANNEL,
    packaged: app.isPackaged,
    hotkeyActive: Boolean(settings.hotkey) && globalShortcut.isRegistered(settings.hotkey),
  };
}

function setAutoStart(enabled) {
  if (!app.isPackaged) return { ok: false, error: '开发模式下不支持开机自启，打包后可用。' };
  try {
    const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: exePath, args: [] });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `设置开机自启失败：${error.message}` };
  }
}

function resolveTargetDisplay() {
  const target = settings.displayTarget || 'auto';
  if (target === 'primary') return screen.getPrimaryDisplay();
  if (target !== 'auto') {
    const found = screen.getAllDisplays().find((display) => String(display.id) === target);
    if (found) return found;
  }
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
}

/**
 * 主面板位置与任务栏输入条完全无关：
 * 1) 拖过面板后保存的位置跨重启生效，只要仍落在某块屏幕工作区内就沿用（并夹回屏幕内）；
 * 2) 首次使用或保存的位置已失效（显示器被拔掉/布局大改），落到设置选中的显示器右下角。
 */
function savedPanelPosition(width, height) {
  if (!Number.isFinite(settings.panelX) || !Number.isFinite(settings.panelY)) return null;
  const workAreas = allDisplays().map((display) => display.workArea).filter(Boolean);
  const workArea = resolvePanelWorkArea({
    workAreas,
    x: settings.panelX,
    y: settings.panelY,
    width,
    height,
  });
  if (!workArea) return null;
  return clampPanelToWorkArea({
    x: settings.panelX,
    y: settings.panelY,
    panelWidth: width,
    panelHeight: height,
    workArea,
  });
}

function fallbackPanelPosition(width, height) {
  const display = resolveTargetDisplay();
  return defaultPanelPosition({ workArea: display.workArea, panelWidth: width, panelHeight: height });
}

function positionWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [width, height] = mainWindow.getSize();
  const pos = savedPanelPosition(width, height) || fallbackPanelPosition(width, height);
  const [x, y] = mainWindow.getPosition();
  if (x !== pos.x || y !== pos.y) mainWindow.setPosition(pos.x, pos.y, false);
}

function savePanelPosition() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [x, y] = mainWindow.getPosition();
  if (settings.panelX === x && settings.panelY === y) return;
  settings = { ...settings, panelX: x, panelY: y };
  persistSettings();
}

function listDisplays() {
  const primary = screen.getPrimaryDisplay();
  return screen.getAllDisplays().map((display, index) => {
    const width = Math.round(display.size.width * display.scaleFactor);
    const height = Math.round(display.size.height * display.scaleFactor);
    const isPrimary = display.id === primary.id;
    return {
      id: String(display.id),
      primary: isPrimary,
      label: `显示器 ${index + 1}（${width}×${height}${isPrimary ? '，主屏' : ''}）`,
    };
  });
}

/* ---------- Taskbar bar window ---------- */

function allDisplays() {
  try {
    return screen.getAllDisplays();
  } catch {
    return [];
  }
}

function stableTaskbars(displays) {
  let primaryId = null;
  try {
    const primary = screen.getPrimaryDisplay();
    if (primary) primaryId = primary.id;
  } catch { /* ignore */ }
  const bars = resolveTaskbars(probeState, displays, primaryId);
  return stabilizeTaskbars(bars, barStableRight, Date.now());
}

function barWidthPx() {
  return barWidthPreview !== null ? barWidthPreview : clampBarWidth(settings.barWidth);
}

function barWindowRect(taskbar, xAbs) {
  const height = Math.max(BAR_WINDOW_MIN_HEIGHT, Math.round(taskbar.height));
  return computeBarPosition({ taskbar, width: barWidthPx(), height, xAbs });
}

function barGeometry() {
  const displays = allDisplays();
  if (displays.length === 0) return null;
  const taskbars = stableTaskbars(displays);
  const taskbar = chooseTaskbar(taskbars, settings.barDisplayId);
  if (!taskbar) return null;
  const display = displays.find((item) => String(item.id) === String(taskbar.displayId)) || screen.getPrimaryDisplay();
  let xAbs = null;
  const explicit = settings.barDisplayId && String(settings.barDisplayId) === String(taskbar.displayId);
  if (explicit && settings.barX !== null && settings.barX !== undefined) {
    xAbs = Number(display.bounds.x) + Number(settings.barX);
  }
  const rect = barWindowRect(taskbar, xAbs);
  return { displays, taskbars, taskbar, display, rect };
}

function applyBarTopmost() {
  if (!barWindow || barWindow.isDestroyed()) return;
  try {
    barWindow.setAlwaysOnTop(true, 'screen-saver');
  } catch { /* ignore */ }
}

/**
 * Re-asserts the bar's topmost band only when it is meaningful: while the
 * Start menu / quick settings / tray overflow is open the shell's flyout is
 * a topmost window of its own, and raising the bar now would cover it.
 */
function ensureBarOnTop() {
  if (!barWindow || barWindow.isDestroyed() || !barWindow.isVisible()) return;
  if (probeState && probeState.shellPopup) return;
  applyBarTopmost();
}

function applyBarRect(rect) {
  if (!barWindow || barWindow.isDestroyed() || !rect) return;
  const bounds = barWindow.getBounds();
  if (bounds.x !== rect.x || bounds.y !== rect.y || bounds.width !== rect.width || bounds.height !== rect.height) {
    barWindow.setBounds(rect, false);
  }
  barLastRect = { ...rect };
}

function hideBar() {
  if (barWindow && !barWindow.isDestroyed() && barWindow.isVisible()) {
    barWindow.hide();
  }
}

/**
 * Probe samples arrive up to 10 times a second while the taskbar geometry is
 * churning (tray popup opening, Task Manager launching, taskbar auto-hiding).
 * Coalesce those bursts so the bar is only moved/shown once the new geometry
 * holds for a frame, instead of jumping back and forth on every sample.
 */
function scheduleBarUpdate(delay = BAR_LAYOUT_DEBOUNCE_MS) {
  if (barLayoutTimer) return;
  barLayoutTimer = setTimeout(() => {
    barLayoutTimer = null;
    updateBarVisibility();
  }, delay);
}

function flushBarUpdate() {
  if (barLayoutTimer) {
    clearTimeout(barLayoutTimer);
    barLayoutTimer = null;
  }
  updateBarVisibility();
}

function barNativeHandle() {
  if (!barWindow || barWindow.isDestroyed()) return 0;
  try {
    const buf = barWindow.getNativeWindowHandle();
    if (!buf || buf.length < 4) return 0;
    const value = buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function noteBarHidden(reason) {
  if (!barReady || barHiddenReason === reason) return;
  barHiddenReason = reason;
  barLastNote = '';
  logLine(`bar hidden: ${reason}`);
}

function noteBarPlace(geo) {
  if (!geo || !geo.taskbar || !geo.rect) return;
  barHiddenReason = '';
  const text = `taskbar=${geo.taskbar.horizontal === false ? 'vertical' : 'horizontal'} `
    + `handle=${geo.taskbar.handle === null || geo.taskbar.handle === undefined ? '-' : geo.taskbar.handle} `
    + `display=${geo.taskbar.displayId} `
    + `rect=${geo.rect.x},${geo.rect.y},${geo.rect.width}x${geo.rect.height}`;
  if (text !== barLastNote) {
    barLastNote = text;
    logLine(`bar layout ${text}`);
  }
}

function updateBarVisibility() {
  if (!barWindow || barWindow.isDestroyed() || !barReady) return;
  if (barDrag) return;
  if (probeState === null && Date.now() < barShowDeadline) {
    hideBar();
    return;
  }
  const geo = barGeometry();
  if (!geo || !geo.taskbar) {
    noteBarHidden('no-taskbar');
    hideBar();
    return;
  }
  if (geo.taskbar.visible === false) {
    noteBarHidden('taskbar-auto-hidden');
    hideBar();
    return;
  }
  if (geo.taskbar.horizontal === false) {
    noteBarHidden('vertical-taskbar');
    hideBar();
    return;
  }
  if ((probeState && probeState.fgFull) || geo.taskbar.fullscreen) {
    noteBarHidden('fullscreen');
    hideBar();
    return;
  }
  applyBarRect(geo.rect);
  if (!barWindow.isVisible()) {
    barWindow.showInactive();
    barLastRect = { ...geo.rect };
    ensureBarOnTop();
    logLine(`bar shown display=${geo.taskbar.displayId} rect=${geo.rect.x},${geo.rect.y},${geo.rect.width}x${geo.rect.height} main=${Date.now() - MAIN_LOADED_AT}ms`);
  }
  noteBarPlace(geo);
}

/**
 * 设置面板拖动宽度滑块时的实时预览：按新宽度重新排一次输入条位置，
 * 只改窗口几何、不落盘、不广播设置。松开滑块后由 settings:save 正式保存。
 */
function previewBarWidth(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return;
  const width = clampBarWidth(value);
  barWidthPreview = width === clampBarWidth(settings.barWidth) ? null : width;
  if (!barWindow || barWindow.isDestroyed() || !barReady || barDrag) return;
  const geo = barGeometry();
  if (!geo || !geo.taskbar) return;
  if (geo.taskbar.visible === false || geo.taskbar.horizontal === false) return;
  if ((probeState && probeState.fgFull) || geo.taskbar.fullscreen) return;
  applyBarRect(geo.rect);
}

function resetBarWidthPreview() {
  if (barWidthPreview === null) return;
  barWidthPreview = null;
  updateBarVisibility();
}

function barStatusSnapshot() {
  const tasks = manager ? manager.snapshot() : [];
  const queue = latestQueue || (manager ? manager.queueState() : {});
  return computeBarStatus({ tasks, queue, now: Date.now(), flash: barFlash });
}

// 状态快照没变化就不跨进程发送：下载中每秒一次的 tick、托盘刷新等不再
// 反复触发渲染端重算，只有百分比/文案/排队数真正变化时才推。
let lastBarStatusKey = '';
function notifyBarStatus() {
  if (!barWindow || barWindow.isDestroyed()) return;
  const snapshot = barStatusSnapshot();
  const key = JSON.stringify(snapshot);
  if (key === lastBarStatusKey) return;
  lastBarStatusKey = key;
  barWindow.webContents.send('bar:status', snapshot);
}

function notifyBarSettings() {
  const snapshot = publicSettings();
  if (barWindow && !barWindow.isDestroyed()) {
    barWindow.webContents.send('settings:changed', snapshot);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('settings:changed', snapshot);
  }
}

function broadcastUpdateState(state) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:state', state);
  if (barWindow && !barWindow.isDestroyed()) barWindow.webContents.send('update:state', state);
}

function showMessageBox(options) {
  const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : undefined;
  return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
}

function notifyUpdate(state, reason) {
  if (!Notification.isSupported()) return;
  const key = `${reason}:${state.latestVersion}`;
  if (notifiedUpdates.has(key)) return;
  notifiedUpdates.add(key);
  try {
    const title = reason === 'ready' ? `更新 v${state.latestVersion} 已就绪` : `发现新版本 v${state.latestVersion}`;
    const firstNote = String(state.notes || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0] || '';
    const body = reason === 'ready'
      ? '点击打开面板，点「重启并更新」即可生效。'
      : (firstNote ? firstNote.slice(0, 80) : '点击打开面板查看更新内容。');
    const notification = new Notification({ title, body, icon: ICON_PATH });
    notification.on('click', () => showWindow('update-notify'));
    notification.show();
  } catch (error) {
    logLine(`update notification failed: ${error.message}`);
  }
}

function setupUpdates() {
  updateService = new UpdateService({
    net,
    currentVersion: app.getVersion(),
    dataDir: DATA_DIR,
    appDir: path.dirname(process.execPath),
    exePath: process.execPath,
    isPackaged: app.isPackaged,
    getRepo: () => BUILTIN_UPDATE_REPO,
    feedUrl: process.env.TIELIAN_UPDATE_FEED_URL || '',
    log: logLine,
  });
  updateService.on('state', (state, meta = {}) => {
    broadcastUpdateState(state);
    if (meta.reason === 'available' || meta.reason === 'ready') notifyUpdate(state, meta.reason);
    if (meta.reason !== 'progress') rebuildTrayMenu();
  });
}

function scheduleUpdateChecks() {
  if (DEV_CHANNEL) return; // 开发版不自动检查/安装更新，测试满意后随正式版发布
  const rawDelay = Number(process.env.TIELIAN_UPDATE_AUTO_DELAY_MS);
  const firstDelay = Number.isFinite(rawDelay) && rawDelay >= 0 ? rawDelay : 10000;
  const runAuto = () => {
    if (!updateService) return;
    if (settings.autoCheckUpdate === false) return;
    const st = updateService.getState();
    if (!st.source) return;
    if (['downloading', 'installing', 'ready', 'checking'].includes(st.status)) return;
    updateService.check({ manual: false });
  };
  if (updateAutoFirstTimer) clearTimeout(updateAutoFirstTimer);
  if (updateAutoInterval) clearInterval(updateAutoInterval);
  updateAutoFirstTimer = setTimeout(() => {
    updateAutoFirstTimer = null;
    runAuto();
  }, firstDelay);
  updateAutoInterval = setInterval(runAuto, 6 * 60 * 60 * 1000);
}

function updateMenuItems() {
  if (DEV_CHANNEL) return [{ label: '开发版（不检查更新）', enabled: false }];
  const st = updateService ? updateService.getState() : null;
  if (!st) return [{ label: '检查更新…', enabled: false }];
  if (st.status === 'downloading') {
    return [{ label: `正在下载更新 v${st.latestVersion} ${Math.round(st.progress || 0)}%`, enabled: false }];
  }
  if (st.status === 'installing') {
    return [{ label: '正在安装更新…', enabled: false }];
  }
  if (st.status === 'ready') {
    return [{ label: `重启并更新到 v${st.latestVersion}`, click: () => applyUpdateFromMenu() }];
  }
  if (st.status === 'available') {
    return [{ label: `下载更新 v${st.latestVersion}`, click: () => startUpdateDownloadFromMenu() }];
  }
  if (st.status === 'error' && st.latestVersion && st.mode) {
    return [{ label: `重试下载更新 v${st.latestVersion}`, click: () => startUpdateDownloadFromMenu() }];
  }
  return [{ label: '检查更新…', click: () => checkUpdateFromMenu() }];
}

async function checkUpdateFromMenu() {
  if (!updateService) return;
  if (!updateService.getState().source) {
    showWindow('update-config');
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ui:open-settings');
    await showMessageBox({
      type: 'info',
      title: '检查更新',
      message: '当前版本未内置更新仓库',
      detail: '更新源由软件内置提供，请从正式发布渠道获取安装包；如需检查更新，请联系分享者确认版本。',
    });
    return;
  }
  const result = await updateService.check({ manual: true });
  if (result.ok && result.available) {
    showWindow('update');
    return;
  }
  if (result.ok) {
    await showMessageBox({
      type: 'info',
      title: '检查更新',
      message: `已是最新版本 v${app.getVersion()}`,
      detail: '',
    });
    return;
  }
  await showMessageBox({
    type: 'warning',
    title: '检查更新',
    message: '检查更新失败',
    detail: result.error || '请稍后重试。',
  });
}

function startUpdateDownloadFromMenu() {
  showWindow('update');
  if (updateService) updateService.download();
}

async function applyUpdateFromMenu() {
  showWindow('update');
  await requestApplyUpdate();
}

async function requestApplyUpdate() {
  if (!updateService) return { ok: false, error: '更新服务不可用。' };
  if (!app.isPackaged) return { ok: false, error: '开发模式下不支持自动安装更新，请使用打包后的版本。' };
  const st = updateService.getState();
  if (st.status !== 'ready') return { ok: false, error: '更新尚未下载完成。' };
  const active = manager
    ? manager.snapshot().filter((t) => ['queued', 'downloading', 'pausing', 'processing'].includes(t.status)).length
    : 0;
  if (active > 0) {
    const result = await showMessageBox({
      type: 'warning',
      buttons: ['继续更新并重启', '取消'],
      defaultId: 1,
      cancelId: 1,
      title: '贴链一下 更新',
      message: `还有 ${active} 个任务正在进行`,
      detail: '更新需要重启程序，会中断当前下载；更新完成后可以在任务列表中点击「重试」。',
    });
    if (result.response !== 0) return { ok: false, canceled: true };
  }
  return updateService.apply({
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });
}

function deliverPanelText(text) {
  sendToMainWindow('clipboard:fill', { text: String(text || '') });
}

function openPanelWithText(text) {
  showWindow('bar-paste');
  deliverPanelText(text);
}

function setBarDisplay(displayId) {
  settings = { ...settings, barDisplayId: String(displayId || ''), barX: null };
  persistSettings();
  notifyBarSettings();
  updateBarVisibility();
}

// The panel is dragged from JS instead of CSS `-webkit-app-region: drag`.
// Chromium's native drag regions on the transparent frameless window only
// exposed part of each titlebar button as non-draggable, so clicks near the
// lower-right of the gear icon fell through to HTCAPTION and did nothing.
function startMainDrag() {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  endMainDrag();
  let cursor;
  try {
    cursor = screen.getCursorScreenPoint();
  } catch {
    return { ok: false };
  }
  const [winX, winY] = mainWindow.getPosition();
  mainDrag = {
    cursorX: cursor.x,
    cursorY: cursor.y,
    winX,
    winY,
    lastX: winX,
    lastY: winY,
    startAt: Date.now(),
  };
  mainDragTimer = setInterval(tickMainDrag, 16);
  return { ok: true };
}

function tickMainDrag() {
  if (!mainDrag) return;
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) {
    endMainDrag();
    return;
  }
  // Failsafe in case the renderer disappears mid-drag without sending the end call.
  if (Date.now() - mainDrag.startAt > 60000) {
    endMainDrag();
    return;
  }
  let cursor;
  try {
    cursor = screen.getCursorScreenPoint();
  } catch {
    return;
  }
  const nextX = mainDrag.winX + (cursor.x - mainDrag.cursorX);
  const nextY = mainDrag.winY + (cursor.y - mainDrag.cursorY);
  if (nextX !== mainDrag.lastX || nextY !== mainDrag.lastY) {
    mainDrag.lastX = nextX;
    mainDrag.lastY = nextY;
    mainWindow.setPosition(nextX, nextY, false);
  }
}

function endMainDrag() {
  const wasDragging = Boolean(mainDrag);
  if (mainDragTimer) {
    clearInterval(mainDragTimer);
    mainDragTimer = null;
  }
  mainDrag = null;
  // 松手即记住面板位置，隐藏后再打开或下次启动都保持这里。
  if (wasDragging) savePanelPosition();
}

function startBarDrag(payload) {
  if (!barWindow || barWindow.isDestroyed()) return { ok: false };
  const offset = Number(payload && payload.offsetX);
  const width = barWidthPx();
  barDrag = {
    offsetX: Number.isFinite(offset) ? Math.max(0, Math.min(width, Math.round(offset))) : Math.round(width / 2),
    startAt: Date.now(),
    displayId: '',
    x: 0,
    y: 0,
  };
  barDragSawDown = Boolean(probeState && probeState.lbutton);
  if (barDragTimer) clearInterval(barDragTimer);
  barDragTimer = setInterval(tickBarDrag, 16);
  ensureBarOnTop();
  return { ok: true };
}

function tickBarDrag() {
  if (!barDrag || !barWindow || barWindow.isDestroyed()) {
    if (barDragTimer) {
      clearInterval(barDragTimer);
      barDragTimer = null;
    }
    return;
  }
  if (probeState) {
    if (probeState.lbutton) barDragSawDown = true;
    else if (barDragSawDown && Date.now() - barDrag.startAt > 120) {
      endBarDrag();
      return;
    }
  }
  let cursor;
  try {
    cursor = screen.getCursorScreenPoint();
  } catch {
    return;
  }
  const displays = allDisplays();
  if (displays.length === 0) return;
  let display = screen.getDisplayNearestPoint(cursor);
  if (!display) display = screen.getPrimaryDisplay();
  const taskbars = stableTaskbars(displays).filter((item) => item.horizontal !== false);
  const taskbar = taskbars.find((item) => item.displayId === String(display.id))
    || taskbars.find((item) => item.primary)
    || taskbars[0];
  if (!taskbar) return;
  const rect = barWindowRect(taskbar, cursor.x - barDrag.offsetX);
  if (!rect) return;
  applyBarRect(rect);
  barDrag.displayId = taskbar.displayId;
  barDrag.x = rect.x;
  barDrag.y = rect.y;
}

function endBarDrag() {
  if (!barDrag) return;
  const drag = barDrag;
  barDrag = null;
  if (barDragTimer) {
    clearInterval(barDragTimer);
    barDragTimer = null;
  }
  const displays = allDisplays();
  let display = displays.find((item) => String(item.id) === String(drag.displayId));
  if (!display) {
    try {
      display = screen.getDisplayNearestPoint({ x: drag.x, y: drag.y });
    } catch {
      display = null;
    }
  }
  let changed = false;
  if (display && drag.displayId) {
    const relX = xRelativeToDisplay(drag.x, display.bounds);
    if (settings.barDisplayId !== String(display.id) || settings.barX !== relX) {
      settings = { ...settings, barDisplayId: String(display.id), barX: relX };
      persistSettings();
      changed = true;
    }
  }
  if (changed) notifyBarSettings();
  if (barWindow && !barWindow.isDestroyed()) {
    barWindow.webContents.send('bar:drag-finished', { displayId: drag.displayId, x: drag.x });
    notifyBarStatus();
  }
  logLine(`bar dropped display=${drag.displayId} x=${drag.x}`);
  updateBarVisibility();
}

async function pasteFromBarMenu() {
  const links = parseAllLinks(clipboard.readText() || '');
  if (links.length === 0) return;
  let added = 0;
  for (const link of links) {
    const result = await manager.addFromLink({ url: link.url, title: '待解析视频' });
    if (result && result.ok && result.added > 0) added += result.added;
  }
  if (added > 0) notifyBarStatus();
}

function showBarMenu() {
  if (!barWindow || barWindow.isDestroyed()) return;
  const displays = listDisplays();
  const geo = barGeometry();
  const currentId = geo && geo.taskbar ? String(geo.taskbar.displayId) : '';
  const clipLinks = parseAllLinks(clipboard.readText() || '');
  const template = [];
  if (clipLinks.length > 0) {
    template.push({
      label: clipLinks.length > 1 ? `粘贴并下载 ${clipLinks.length} 个链接` : `粘贴并下载（${clipLinks[0].platformLabel}）`,
      click: pasteFromBarMenu,
    });
    template.push({ type: 'separator' });
  }
  template.push({ label: '打开面板', click: () => showWindow('bar-menu') });
  if (displays.length > 1) {
    template.push({
      label: '显示在显示器',
      submenu: displays.map((item) => ({
        label: item.label,
        type: 'radio',
        checked: item.id === currentId,
        click: () => setBarDisplay(item.id),
      })),
    });
  }
  template.push({
    label: '单击输入条自动下载',
    type: 'checkbox',
    checked: settings.barClickDownload !== false,
    click: (item) => { saveSettingsPatch({ barClickDownload: Boolean(item.checked) }); },
  });
  template.push({
    label: '下载完成提示音',
    type: 'checkbox',
    checked: settings.barSound !== false,
    click: (item) => { saveSettingsPatch({ barSound: Boolean(item.checked) }); },
  });
  template.push({ type: 'separator' });
  template.push(...updateMenuItems());
  template.push({ label: '设置…', click: () => openSettingsWindow('bar-settings') });
  template.push({ label: '打开下载文件夹', click: () => shell.openPath(settings.downloadDir) });
  template.push({ type: 'separator' });
  template.push({ label: `退出${APP_DISPLAY_NAME}`, click: () => { isQuitting = true; app.quit(); } });
  Menu.buildFromTemplate(template).popup({ window: barWindow });
}

function taskbarKeyOf(state) {
  const bars = state && Array.isArray(state.taskbars) ? state.taskbars : [];
  return bars.map((bar) => {
    const handle = bar.hwnd !== undefined ? bar.hwnd : bar.handle;
    return `${bar.primary ? 'P' : 'S'}:${handle === undefined || handle === null ? '-' : handle}`;
  }).join('|');
}

function handleProbeChange(state) {
  if (!state) return;
  probeState = state;
  if (state.theme && state.theme !== barTheme) {
    barTheme = state.theme;
    if (barWindow && !barWindow.isDestroyed()) {
      barWindow.webContents.send('bar:theme', barTheme);
    }
  }
  // Explorer restarting rebuilds Shell_TrayWnd: the taskbar handle changes
  // (or the list of taskbars does). Drop pinned boundaries and put the bar
  // back on top of the new taskbar right away instead of waiting for a poll.
  const key = taskbarKeyOf(state);
  const taskbarRebuilt = Boolean(barTaskbarKey) && key !== barTaskbarKey;
  if (taskbarRebuilt) {
    barStableRight.clear();
    logLine(`taskbar changed ${barTaskbarKey} -> ${key}`);
  }
  barTaskbarKey = key;
  const popupNow = Boolean(state.shellPopup);
  const popupClosed = barShellPopup && !popupNow;
  barShellPopup = popupNow;
  // 全屏不只是「前台全屏窗口」：输入条所在显示器被任意全屏窗口盖住时
  // （例如切到副屏操作时，全屏游戏仍占着输入条所在的主屏），也要保持隐藏。
  const geoNow = barGeometry();
  const fullNow = Boolean(state.fgFull)
    || Boolean(geoNow && geoNow.taskbar && geoNow.taskbar.fullscreen);
  const fullscreenExited = barFgFull && !fullNow;
  barFgFull = fullNow;
  if (taskbarRebuilt || popupClosed || fullscreenExited) {
    flushBarUpdate();
    ensureBarOnTop();
  } else {
    scheduleBarUpdate();
  }
}

function setupProbe() {
  // Pass the bar window handle so sysprobe's guard thread can re-raise the bar
  // within a frame whenever Windows activates the taskbar above it.
  const args = [];
  const barHwnd = barNativeHandle();
  if (barHwnd) args.push(`--bar-hwnd=${barHwnd}`);
  args.push(`--bar-title=${BAR_TITLE}`);
  probe = new SysProbe({
    probePath: path.join(BIN_DIR, 'sysprobe', 'sysprobe.exe'),
    args,
    log: logLine,
  });
  probe.on('change', handleProbeChange);
  probe.on('unavailable', () => {
    if (!barReady) return;
    if (Date.now() >= barShowDeadline) updateBarVisibility();
  });
  probe.start();
}

function createBarWindow() {
  barWindow = new BrowserWindow({
    width: barWidthPx(),
    height: BAR_WINDOW_MIN_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    thickFrame: false,
    title: BAR_TITLE,
    icon: ICON_PATH,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      devTools: true,
      backgroundThrottling: false,
    },
  });
  barWindow.setMenu(null);
  applyBarTopmost();
  lastBarStatusKey = '';
  barWindow.loadFile(path.join(__dirname, 'bar.html'));

  barWindow.once('ready-to-show', () => {
    barReady = true;
    applyBarTopmost();
    updateBarVisibility();
  });
  barWindow.on('show', () => ensureBarOnTop());
  barWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      barWindow.hide();
    }
  });
  barWindow.on('closed', () => {
    barWindow = null;
    barReady = false;
  });
}

function applyPinOnTop() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const pinned = settings.pinOnTop !== false;
  mainWindow.setAlwaysOnTop(pinned, pinned ? 'floating' : 'normal');
}

function onGlobalHotkey() {
  showWindow('hotkey');
}

function tryRegisterHotkey(accelerator) {
  if (!accelerator) return { ok: true };
  try {
    const registered = globalShortcut.register(accelerator, onGlobalHotkey);
    if (!registered) return { ok: false, error: '这个快捷键已被其他程序占用，请换一个组合键。' };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `快捷键格式不受支持：${error.message}` };
  }
}

function setupHotkey() {
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  if (!settings.hotkey) return { ok: true };
  const result = tryRegisterHotkey(settings.hotkey);
  if (!result.ok) logLine(`hotkey register failed (${settings.hotkey}): ${result.error}`);
  return result;
}

// 主面板改为按需创建：启动时只创建任务栏输入条，第一次要打开面板、弹教程/公告
// 时才真正创建主面板；隐藏超过 5 分钟且没有进行中的下载时销毁它，把渲染进程和
// 内存还给系统，下次打开再由 app:bootstrap 恢复界面状态。
function ensureMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  createWindow();
  return mainWindow;
}

function sendToMainWindow(channel, payload) {
  const win = ensureMainWindow();
  if (!win) return;
  const send = () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
}

function cancelMainRecycle() {
  if (mainRecycleTimer) {
    clearTimeout(mainRecycleTimer);
    mainRecycleTimer = null;
  }
}

function scheduleMainRecycle(delay = MAIN_IDLE_RECYCLE_MS) {
  cancelMainRecycle();
  mainRecycleTimer = setTimeout(() => {
    mainRecycleTimer = null;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isVisible() || mainDrag) return;
    const busy = Boolean(manager && manager.snapshot().some((task) => ['queued', 'downloading', 'pausing', 'processing'].includes(task.status)));
    if (busy) {
      scheduleMainRecycle(60 * 1000);
      return;
    }
    const win = mainWindow;
    mainWindow = null;
    mainReady = false;
    pendingMainTrigger = '';
    endMainDrag();
    logLine('main window recycled while hidden');
    try { win.destroy(); } catch { /* already gone */ }
  }, delay);
}

function revealMainWindow(trigger) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  positionWindow();
  applyPinOnTop();
  if (!mainWindow.isVisible()) {
    // 显示前再次确认透明底色，避免偶发的一圈白色窗口边缘。
    try { mainWindow.setBackgroundColor('#00000000'); } catch { /* ignore */ }
    mainWindow.show();
  }
  mainWindow.focus();
  mainWindow.webContents.send('window:shown', { trigger });
}

function showWindow(trigger = 'open') {
  const win = ensureMainWindow();
  if (!win) return;
  cancelMainRecycle();
  if (!mainReady) {
    pendingMainTrigger = trigger;
    return;
  }
  revealMainWindow(trigger);
}

// 全新安装的首次启动展示「使用教程」；从旧版本升级上来的用户不弹（tutorialPending 为 false）。
function showPendingTutorial() {
  if (tutorialPromptShown) return false;
  if (!settings.tutorialPending) return false;
  tutorialPromptShown = true;
  logLine('tutorial: showing first-run tutorial');
  showWindow('tutorial');
  return true;
}

// 新版本首次启动时自动打开主面板展示「本次更新内容」；用户点「我知道了」后写入 lastSeenVersion。
function showPendingChangelog() {
  if (changelogPromptShown) return false;
  // 全新安装先看使用教程，不叠弹更新公告。
  if (settings.tutorialPending) return false;
  const version = app.getVersion();
  const notes = releaseNotesFor(version);
  if (!notes || settings.lastSeenVersion === version) return false;
  changelogPromptShown = true;
  logLine(`changelog: showing release notes for v${version}`);
  showWindow('changelog');
  return true;
}

function hideWindow() {
  endMainDrag();
  resetBarWidthPreview();
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) mainWindow.hide();
}

function openSettingsWindow(trigger = 'settings') {
  showWindow(trigger);
  sendToMainWindow('ui:open-settings');
}

function toggleWindow(trigger = 'toggle') {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) hideWindow();
  else showWindow(trigger);
}

// 下载进度可能每秒产生多条更新：合并推送到界面（最多约 8 次/秒），托盘菜单再降频到 1 秒。
let tasksPushTimer = null;
let tasksPushAt = 0;
let trayRebuildAt = 0;
function flushTasksPush() {
  tasksPushTimer = null;
  tasksPushAt = Date.now();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tasks:update', manager ? manager.snapshot() : []);
  }
  notifyBarStatus();
}
function sendTasks() {
  const now = Date.now();
  if (now - trayRebuildAt >= 1000) {
    trayRebuildAt = now;
    rebuildTrayMenu();
  }
  if (tasksPushTimer) return;
  const wait = Math.max(0, 120 - (now - tasksPushAt));
  tasksPushTimer = setTimeout(flushTasksPush, wait);
}

function createWindow() {
  mainReady = false;
  mainWindow = new BrowserWindow({
    width: 464,
    height: 712,
    minWidth: 464,
    maxWidth: 464,
    minHeight: 620,
    maxHeight: 760,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: settings.pinOnTop !== false,
    hasShadow: true,
    thickFrame: false,
    title: `${APP_DISPLAY_NAME} · B站 / 抖音 / 小红书 / 网易云音乐保存`,
    icon: ICON_PATH,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      devTools: true,
    },
  });

  mainWindow.setMenu(null);
  // 透明无边框窗口：显式兜底透明底色，避免个别显卡/缩放下首帧出现白底。
  try { mainWindow.setBackgroundColor('#00000000'); } catch { /* ignore */ }
  applyPinOnTop();
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainReady = true;
    if (pendingMainTrigger) {
      const trigger = pendingMainTrigger;
      pendingMainTrigger = '';
      revealMainWindow(trigger);
    }
    // 延迟检查首启教程与未读更新说明（有标记时才会真正显示并创建面板）。
    setTimeout(showPendingTutorial, 350);
    setTimeout(showPendingChangelog, 350);
  });
  mainWindow.on('show', () => {
    cancelMainRecycle();
    positionWindow();
    rebuildTrayMenu();
  });
  mainWindow.on('hide', () => {
    endMainDrag();
    rebuildTrayMenu();
    scheduleMainRecycle();
  });
  mainWindow.on('blur', endMainDrag);
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideWindow();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    mainReady = false;
  });
}

function fillFromClipboard() {
  showWindow('clipboard');
  sendToMainWindow('clipboard:fill');
}

// 下载进度期间 sendTasks() 每秒会调用一次 rebuildTrayMenu()：先比对影响菜单内容的签名，
// 只有剪贴板链接、进行中任务数或保存位置真正变化时才重建系统菜单，避免每秒无谓重建。
let trayMenuSignature = '';
function rebuildTrayMenu() {
  if (!tray) return;
  const text = clipboard.readText() || '';
  const clipLink = parseLink(text);
  const active = manager ? manager.snapshot().filter((t) => ['queued', 'downloading', 'pausing', 'processing'].includes(t.status)).length : 0;
  tray.setToolTip(active > 0 ? `${APP_DISPLAY_NAME} · ${active} 个任务进行中` : `${APP_DISPLAY_NAME} · 点击打开`);
  const signature = [
    clipLink ? clipLink.url : '',
    clipLink ? clipLink.platformLabel : '',
    active,
    settings.downloadDir,
    APP_DISPLAY_NAME,
  ].join('|');
  if (signature === trayMenuSignature) return;
  trayMenuSignature = signature;
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: clipLink ? `从剪贴板识别（${clipLink.platformLabel}）` : '从剪贴板识别',
      enabled: Boolean(clipLink),
      click: fillFromClipboard,
    },
    { type: 'separator' },
    { label: `打开${APP_DISPLAY_NAME}`, click: () => showWindow('tray') },
    { label: '打开下载文件夹', click: () => shell.openPath(settings.downloadDir) },
    { type: 'separator' },
    { label: '设置…', click: () => openSettingsWindow('tray') },
    { type: 'separator' },
    { label: `退出${APP_DISPLAY_NAME}`, click: () => { isQuitting = true; app.quit(); } },
  ]));
}

function createTray() {
  let icon = nativeImage.createFromPath(TRAY_ICON_PATH);
  if (icon.isEmpty()) icon = nativeImage.createFromPath(TRAY_ICON_FALLBACK);
  if (icon.isEmpty()) icon = nativeImage.createFromPath(ICON_PATH).resize({ width: 20, height: 20 });
  tray = new Tray(icon);
  tray.on('click', () => toggleWindow('tray'));
  tray.on('double-click', () => showWindow('tray'));
  rebuildTrayMenu();
}

function notifyCooldown(info) {
  if (!Notification.isSupported()) return;
  try {
    const minutes = Math.max(1, Math.round(Number(info && info.durationMs) / 60000) || 5);
    const notification = new Notification({
      title: '已触发平台风控，下载队列自动冷却',
      body: `检测到${(info && info.reason) || '平台限流'}，暂停 ${minutes} 分钟后可继续。`,
      icon: ICON_PATH,
      silent: false,
    });
    notification.on('click', () => showWindow('notification'));
    notification.show();
  } catch (error) {
    logLine(`cooldown notification failed: ${error.message}`);
  }
}

function notifyCompleted(task) {
  if (!Notification.isSupported()) return;
  try {
    const music = task && task.platform === 'netease';
    const images = task && task.kind === 'images';
    const notification = new Notification({
      title: music ? '音乐已保存' : (images ? '图文已保存' : '视频已保存'),
      body: task.title || (music ? '歌曲下载完成' : (images ? '图文下载完成' : '视频下载完成')),
      icon: ICON_PATH,
      silent: false,
    });
    notification.on('click', () => {
      showWindow('notification');
      if (task.filePath && fs.existsSync(task.filePath)) shell.showItemInFolder(task.filePath);
    });
    notification.show();
  } catch (error) {
    logLine(`notification failed: ${error.message}`);
  }
}

function saveSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object') return { ok: false, error: '无效的设置。' };
  const next = { ...settings };
  if (patch.downloadDir !== undefined) {
    const dir = String(patch.downloadDir || '').trim();
    if (!dir) return { ok: false, error: '保存位置不能为空。' };
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.statSync(dir).isDirectory()) return { ok: false, error: '保存位置不是文件夹。' };
      next.downloadDir = path.resolve(dir);
    } catch (error) {
      return { ok: false, error: `保存位置不可用：${error.message}` };
    }
  }
  if (patch.quality !== undefined) {
    if (!VIDEO_QUALITY_OPTIONS.includes(patch.quality)) return { ok: false, error: '无效的清晰度选项。' };
    next.quality = patch.quality;
  }
  if (patch.cookiesMode !== undefined) {
    if (!['account', 'none', 'edge', 'chrome', 'firefox', 'file'].includes(patch.cookiesMode)) return { ok: false, error: '无效的登录态选项。' };
    next.cookiesMode = patch.cookiesMode;
  }
  if (patch.cookieFile !== undefined) {
    const file = String(patch.cookieFile || '').trim();
    if (file && !fs.existsSync(file)) return { ok: false, error: '找不到所选的 Cookie 文件。' };
    next.cookieFile = file;
    if (file) next.cookiesMode = 'file';
  }
  if (patch.autoDownloadOnPaste !== undefined) {
    next.autoDownloadOnPaste = Boolean(patch.autoDownloadOnPaste);
  }
  if (patch.taskIntervalSec !== undefined) {
    const value = Number(patch.taskIntervalSec);
    if (!Number.isFinite(value) || value < 0 || value > 120) return { ok: false, error: '无效的任务间隔。' };
    next.taskIntervalSec = Math.round(value);
  }
  if (patch.riskCooldown !== undefined) {
    next.riskCooldown = Boolean(patch.riskCooldown);
  }
  if (patch.autoStart !== undefined) {
    const result = setAutoStart(Boolean(patch.autoStart));
    if (!result.ok) return result;
    next.autoStart = Boolean(patch.autoStart);
  }
  if (patch.pinOnTop !== undefined) {
    next.pinOnTop = Boolean(patch.pinOnTop);
  }
  if (patch.displayTarget !== undefined) {
    const target = String(patch.displayTarget || 'auto').trim();
    if (!/^(auto|primary|-?\d+)$/.test(target)) return { ok: false, error: '无效的显示器选项。' };
    if (target !== String(settings.displayTarget || 'auto')) {
      next.displayTarget = target;
      // 换了目标显示器：清掉记忆的拖动位置，让面板回到新屏幕的右下角。
      next.panelX = null;
      next.panelY = null;
    }
  }
  if (patch.barDisplayId !== undefined) {
    const barDisplay = String(patch.barDisplayId || '').trim();
    if (barDisplay !== '' && !/^-?\d+$/.test(barDisplay)) return { ok: false, error: '无效的输入条显示器选项。' };
    if (barDisplay !== String(settings.barDisplayId || '')) {
      next.barDisplayId = barDisplay;
      next.barX = null;
    }
  }
  if (patch.barWidth !== undefined) {
    const value = Number(patch.barWidth);
    if (!Number.isFinite(value)) return { ok: false, error: '无效的输入条宽度。' };
    next.barWidth = clampBarWidth(value);
  }
  if (patch.barSkin !== undefined) {
    if (!BAR_SKINS.includes(patch.barSkin)) return { ok: false, error: '无效的输入条外观。' };
    next.barSkin = patch.barSkin;
  }
  if (patch.barClickDownload !== undefined) {
    next.barClickDownload = Boolean(patch.barClickDownload);
  }
  if (patch.barSound !== undefined) {
    next.barSound = Boolean(patch.barSound);
  }
  if (patch.updateRepo !== undefined) {
    // 更新仓库必须与软件内置的发布仓库一致，避免用户误改成别的仓库导致收不到更新。
    return { ok: false, error: '更新仓库由软件内置，不能修改。' };
  }
  if (patch.autoCheckUpdate !== undefined) {
    next.autoCheckUpdate = Boolean(patch.autoCheckUpdate);
  }

  const previous = settings;
  let hotkeyChanged = false;
  if (patch.hotkey !== undefined) {
    const hotkey = typeof patch.hotkey === 'string' ? patch.hotkey.trim() : '';
    if (hotkey.length > 80) return { ok: false, error: '快捷键格式不受支持。' };
    if (hotkey !== previous.hotkey) {
      if (previous.hotkey) {
        try { globalShortcut.unregister(previous.hotkey); } catch { /* ignore */ }
      }
      if (hotkey) {
        const result = tryRegisterHotkey(hotkey);
        if (!result.ok) {
          if (previous.hotkey) {
            try { globalShortcut.register(previous.hotkey, onGlobalHotkey); } catch { /* ignore */ }
          }
          return result;
        }
      }
      next.hotkey = hotkey;
      hotkeyChanged = true;
    }
  }

  settings = next;
  if (!persistSettings()) {
    if (hotkeyChanged) {
      if (settings.hotkey) { try { globalShortcut.unregister(settings.hotkey); } catch { /* ignore */ } }
      settings = previous;
      if (previous.hotkey) { try { globalShortcut.register(previous.hotkey, onGlobalHotkey); } catch { /* ignore */ } }
    } else {
      settings = previous;
    }
    return { ok: false, error: '设置保存失败，请检查文件夹权限。' };
  }
  if (patch.pinOnTop !== undefined) applyPinOnTop();
  if (patch.displayTarget !== undefined && mainWindow && mainWindow.isVisible()) positionWindow();
  if (patch.barWidth !== undefined) barWidthPreview = null;
  if (patch.barDisplayId !== undefined || patch.barWidth !== undefined) {
    updateBarVisibility();
  }
  notifyBarSettings();
  if (manager) {
    if (patch.riskCooldown === false) manager.clearCooldown();
    if (patch.taskIntervalSec !== undefined) manager.reschedule();
  }
  rebuildTrayMenu();
  return { ok: true, settings: publicSettings() };
}

function registerIpc() {
  ipcMain.handle('app:bootstrap', () => ({
    tasks: manager.snapshot(),
    settings: publicSettings(),
    queue: manager.queueState(),
    accounts: accounts ? accounts.status() : null,
    workspaceDir: WORKSPACE_DIR,
    dataDir: DATA_DIR,
    version: app.getVersion(),
    channel: CHANNEL,
    changelog: releaseNotesFor(app.getVersion()),
    tutorialPending: Boolean(settings.tutorialPending),
    isPackaged: app.isPackaged,
    update: updateService ? updateService.getState() : null,
  }));

  ipcMain.handle('app:ack-changelog', () => {
    settings = { ...settings, lastSeenVersion: app.getVersion() };
    if (!persistSettings()) {
      return { ok: false, error: '保存更新提示状态失败，请检查文件夹权限。' };
    }
    logLine(`changelog: acknowledged v${app.getVersion()}`);
    return { ok: true, version: app.getVersion() };
  });

  ipcMain.handle('app:ack-tutorial', () => {
    settings = { ...settings, tutorialPending: false, lastSeenVersion: app.getVersion() };
    if (!persistSettings()) {
      return { ok: false, error: '保存教程状态失败，请检查文件夹权限。' };
    }
    logLine(`tutorial: acknowledged v${app.getVersion()}`);
    return { ok: true };
  });

  ipcMain.handle('update:state-get', () => (updateService ? updateService.getState() : null));
  ipcMain.handle('update:check', async () => {
    if (DEV_CHANNEL) return { ok: false, error: '开发版不检查更新，测试满意后请发布正式版。', code: 'dev' };
    if (!updateService) return { ok: false, error: '更新服务不可用。' };
    if (!updateService.getState().source) {
      return { ok: false, error: '当前版本未内置更新仓库，无法检查更新。', code: 'no-repo' };
    }
    return updateService.check({ manual: true });
  });
  ipcMain.handle('update:download', async () => {
    if (!updateService) return { ok: false, error: '更新服务不可用。' };
    return updateService.download();
  });
  ipcMain.handle('update:apply', async () => await requestApplyUpdate());

  ipcMain.handle('accounts:status', () => (accounts ? accounts.status() : null));
  ipcMain.handle('accounts:bilibili-start', () => accounts.startBilibiliLogin());
  ipcMain.handle('accounts:douyin-start', () => accounts.startDouyinLogin());
  ipcMain.handle('accounts:xiaohongshu-start', () => accounts.startXiaohongshuLogin());
  ipcMain.handle('accounts:netease-start', () => accounts.startNeteaseLogin());
  ipcMain.handle('accounts:cancel', (_event, payload) => {
    const platform = String((payload && payload.platform) || '');
    const sessionId = payload && payload.sessionId ? String(payload.sessionId) : undefined;
    return accounts.cancelLogin(platform, sessionId);
  });
  ipcMain.handle('accounts:logout', (_event, platform) => accounts.logout(String(platform || '')));

  ipcMain.handle('link:inspect', async (_event, text) => manager.inspect(String(text || '')));
  ipcMain.handle('link:parse', (_event, text) => parseLink(String(text || '')));
  ipcMain.handle('link:parse-all', (_event, text) => parseAllLinks(String(text || '')));

  ipcMain.handle('bar:bootstrap', () => ({
    settings: publicSettings(),
    status: barStatusSnapshot(),
    theme: barTheme,
    update: updateService ? updateService.getState() : null,
  }));
  ipcMain.handle('bar:panel-open', () => {
    showWindow('bar-open');
    return { ok: true };
  });
  ipcMain.handle('bar:panel-open-text', (_event, text) => {
    openPanelWithText(String(text || ''));
    return { ok: true };
  });
  ipcMain.handle('bar:context-menu', () => {
    showBarMenu();
    return { ok: true };
  });
  ipcMain.handle('bar:drag-start', (_event, payload) => startBarDrag(payload));
  ipcMain.handle('bar:drag-end', () => {
    endBarDrag();
    return { ok: true };
  });

  ipcMain.handle('task:add', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return { ok: false, error: '无效的任务。' };
    const task = {
      url: String(payload.url || ''),
      title: String(payload.title || '待解析视频'),
      uploader: String(payload.uploader || ''),
      thumbnail: typeof payload.thumbnail === 'string' ? payload.thumbnail : '',
      duration: Number(payload.duration) || 0,
      quality: String(payload.quality || ''),
    };
    return manager.addTask(task);
  });
  ipcMain.handle('task:pause', (_event, id) => manager.pauseTask(String(id)));
  ipcMain.handle('task:resume', (_event, id) => manager.resumeTask(String(id)));
  ipcMain.handle('task:retry', (_event, id) => manager.retryTask(String(id)));
  ipcMain.handle('task:remove', (_event, id) => manager.removeTask(String(id)));

  ipcMain.handle('task:add-link', async (_event, payload) => manager.addFromLink(payload && typeof payload === 'object' ? payload : {}));

  ipcMain.handle('task:open-folder', (_event, id) => {
    const task = manager.snapshot().find((item) => item.id === String(id));
    if (task && task.filePath && fs.existsSync(task.filePath)) {
      shell.showItemInFolder(task.filePath);
      return { ok: true };
    }
    return shell.openPath(settings.downloadDir).then((err) => (err ? { ok: false, error: err } : { ok: true }));
  });
  ipcMain.handle('task:open-file', async (_event, id) => {
    const task = manager.snapshot().find((item) => item.id === String(id));
    if (!task || !task.filePath) return { ok: false, error: '找不到已保存的文件。' };
    if (!fs.existsSync(task.filePath)) return { ok: false, error: '文件已被移动或删除。' };
    const error = await shell.openPath(task.filePath);
    return error ? { ok: false, error: '无法打开文件。' } : { ok: true };
  });
  ipcMain.handle('task:redownload', (_event, id) => {
    const task = manager.snapshot().find((item) => item.id === String(id));
    if (!task) return { ok: false, error: '任务不存在或已被移除。' };
    return manager.addTask({
      url: task.url,
      title: task.title,
      uploader: task.uploader,
      thumbnail: task.thumbnail,
      duration: task.duration,
      quality: task.quality,
      allowRecent: true,
    });
  });
  ipcMain.handle('downloads:open', async () => {
    try { fs.mkdirSync(settings.downloadDir, { recursive: true }); } catch { /* openPath reports */ }
    const error = await shell.openPath(settings.downloadDir);
    return error ? { ok: false, error } : { ok: true };
  });

  ipcMain.handle('clipboard:read', () => clipboard.readText() || '');
  ipcMain.handle('displays:list', () => listDisplays());
  ipcMain.handle('settings:get', () => publicSettings());
  ipcMain.handle('settings:save', (_event, patch) => saveSettingsPatch(patch));
  // 宽度滑块拖动中的实时预览（fire-and-forget，不等待返回）。
  ipcMain.on('bar:preview-width', (_event, width) => previewBarWidth(width));
  ipcMain.handle('settings:choose-dir', async (_event, current) => {
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择视频保存位置',
        defaultPath: typeof current === 'string' && current ? current : settings.downloadDir,
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: '保存到这里',
      });
      if (result.canceled || !result.filePaths[0]) return { canceled: true };
      return { canceled: false, path: result.filePaths[0] };
    } finally {
      if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
    }
  });
  ipcMain.handle('settings:choose-cookie', async () => {
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择 cookies.txt（Netscape 格式）',
        properties: ['openFile'],
        filters: [{ name: 'Cookie 文本文件', extensions: ['txt', 'cookies'] }, { name: '所有文件', extensions: ['*'] }],
      });
      if (result.canceled || !result.filePaths[0]) return { canceled: true };
      return { canceled: false, path: result.filePaths[0] };
    } finally {
      if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
    }
  });

  ipcMain.handle('window:hide', () => { hideWindow(); return { ok: true }; });
  ipcMain.handle('window:minimize', () => { hideWindow(); return { ok: true }; });
  ipcMain.handle('window:drag-start', () => startMainDrag());
  ipcMain.handle('window:drag-end', () => { endMainDrag(); return { ok: true }; });
  ipcMain.handle('ui:has-valid-clipboard', () => {
    const text = clipboard.readText() || '';
    return { valid: Boolean(parseLink(text)), looksLikeUrl: looksLikeUrl(text) };
  });
}

let instanceServer = null;
let pendingActivation = null;

function extractInvocationLink(argv) {
  try {
    const joined = Array.isArray(argv) ? argv.join(' ') : '';
    const link = parseLink(joined);
    return link ? link.url : '';
  } catch {
    return '';
  }
}

function deliverClipboardFill(url) {
  if (!url) return;
  sendToMainWindow('clipboard:fill', { text: url });
}

function activateFromExternal(url) {
  const target = typeof url === 'string' ? url : '';
  if (!app.isReady()) {
    pendingActivation = { url: target };
    return;
  }
  showWindow('second-instance');
  deliverClipboardFill(target);
}

function flushPendingActivation() {
  if (!pendingActivation) return;
  const { url } = pendingActivation;
  pendingActivation = null;
  showWindow('second-instance');
  deliverClipboardFill(url);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // 跨目录/跨版本的第二道锁：TIELIAN_RUNTIME_HOME 仅用于自动化测试隔离，此时不占用全局端口。
  const lockReady = process.env.TIELIAN_RUNTIME_HOME
    ? Promise.resolve({ acquired: true, server: null })
    : acquireInstanceLock({
      ...INSTANCE_LOCK_OPTIONS,
      link: extractInvocationLink(process.argv),
      onActivate: (payload) => activateFromExternal(payload && typeof payload.link === 'string' ? payload.link : ''),
    });

  Promise.resolve(lockReady).then((lock) => {
    if (!lock || !lock.acquired) {
      app.quit();
      return;
    }
    instanceServer = lock.server || null;
    startPrimary();
  }).catch(() => {
    startPrimary();
  });
}

function startPrimary() {
  app.on('second-instance', (_event, argv) => {
    activateFromExternal(extractInvocationLink(argv));
  });

  app.whenReady().then(() => {
    // 不设置 AppUserModelId：开发版（electron.exe）与安装版共用同一 AUMID 时，
    // Windows 任务栏会缓存成 Electron 默认图标，覆盖程序自带的品牌图标与窗口图标。
    // 经验证去掉后任务栏正确显示 assets/icon.ico 里的新图标。
    loadSettings();
    accounts = new AccountsManager({ dataDir: DATA_DIR, log: (message) => logLine(message) });
    accounts.on('changed', (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('accounts:changed', status);
    });
    accounts.on('login-event', (event) => {
      if (!event) return;
      if (event.status === 'success' && settings.cookiesMode !== 'account') {
        settings = { ...settings, cookiesMode: 'account' };
        persistSettings();
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('settings:changed', publicSettings());
        notifyBarSettings();
      }
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('accounts:login-event', event);
    });
    accounts.on('error', (error) => logLine(`accounts error: ${error.message}`));
    manager = new DownloadManager({
      binDir: BIN_DIR,
      stateFile: STATE_FILE,
      getSettings: () => settings,
      cookieFileForUrl: (url) => accounts.cookieFileForUrl(url),
      downloaderPath: process.env.TIELIAN_YTDLP || undefined,
    });
    latestQueue = manager.queueState();
    manager.on('update', sendTasks);
    manager.on('queue', (info) => {
      latestQueue = info;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('queue:update', info);
      notifyBarStatus();
    });
    manager.on('cooldown', notifyCooldown);
    manager.on('completed', (task) => {
      notifyCompleted(task);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('task:completed', task);
      barFlash = {
        kind: 'done',
        label: '已完成',
        percent: 100,
        title: task && task.title ? task.title : (task && task.kind === 'images' ? '图文已保存' : '视频已保存'),
        platform: task && task.platform ? task.platform : 'bilibili',
        until: Date.now() + BAR_FLASH_MS,
      };
      if (barFlashTimer) clearTimeout(barFlashTimer);
      barFlashTimer = setTimeout(() => {
        barFlashTimer = null;
        barFlash = null;
        notifyBarStatus();
      }, BAR_FLASH_MS + 100);
      notifyBarStatus();
    });
    manager.on('store-error', (error) => logLine(`store error: ${error.message}`));

    barShowDeadline = Date.now() + 1500;
    setupUpdates();
    registerIpc();
    // 输入条窗口必须先存在，探针的 z 序守卫线程才能拿到真实 HWND；
    // 主面板不在这里创建，等到第一次需要时再懒加载（见 ensureMainWindow）。
    createBarWindow();
    setupProbe();
    createTray();
    setupHotkey();
    scheduleUpdateChecks();
    if (barDeadlineTimer) clearTimeout(barDeadlineTimer);
    barDeadlineTimer = setTimeout(() => {
      barDeadlineTimer = null;
      updateBarVisibility();
    }, 1600);
    if (barZTimer) clearInterval(barZTimer);
    // Safety net only: z-order is repaired on the events that can displace
    // the bar (show, display change, Explorer restart, flyout closing,
    // fullscreen exit, unlock/resume), not by fighting every other topmost
    // window every second.
    barZTimer = setInterval(() => {
      if (barWindow && !barWindow.isDestroyed() && barWindow.isVisible() && !barDrag) {
        ensureBarOnTop();
      }
    }, 3000);

    const handleDisplayChange = () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('displays:changed', listDisplays());
      }
      barStableRight.clear();
      updateBarVisibility();
      ensureBarOnTop();
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) positionWindow();
    };
    screen.on('display-added', handleDisplayChange);
    screen.on('display-removed', handleDisplayChange);
    screen.on('display-metrics-changed', handleDisplayChange);
    const handlePowerResume = () => {
      updateBarVisibility();
      ensureBarOnTop();
    };
    try {
      powerMonitor.on('resume', handlePowerResume);
      powerMonitor.on('unlock-screen', handlePowerResume);
    } catch { /* ignore */ }

    flushPendingActivation();
    logLine(`app ready; workspace=${WORKSPACE_DIR}; channel=${CHANNEL}; packaged=${app.isPackaged}; system=${describeSystem({ release: os.release(), electron: process.versions.electron })}; main=${Date.now() - MAIN_LOADED_AT}ms`);
    // 兜底：个别环境下 ready-to-show 不触发，启动后也检查一次首次教程与未读更新说明。
    setTimeout(showPendingTutorial, 1200);
    setTimeout(showPendingChangelog, 1200);
  });

  app.on('activate', () => showWindow('activate'));
  app.on('window-all-closed', () => { /* Tray utility stays alive. */ });
  app.on('before-quit', () => {
    isQuitting = true;
    if (probe) probe.stop();
    if (barDragTimer) { clearInterval(barDragTimer); barDragTimer = null; }
    if (barLayoutTimer) { clearTimeout(barLayoutTimer); barLayoutTimer = null; }
    if (barFlashTimer) { clearTimeout(barFlashTimer); barFlashTimer = null; }
    if (barDeadlineTimer) { clearTimeout(barDeadlineTimer); barDeadlineTimer = null; }
    if (barZTimer) { clearInterval(barZTimer); barZTimer = null; }
    if (updateAutoFirstTimer) { clearTimeout(updateAutoFirstTimer); updateAutoFirstTimer = null; }
    if (updateAutoInterval) { clearInterval(updateAutoInterval); updateAutoInterval = null; }
    if (tasksPushTimer) { clearTimeout(tasksPushTimer); tasksPushTimer = null; }
    cancelMainRecycle();
    if (manager) manager.shutdown();
    if (accounts) accounts.shutdown();
    if (instanceServer) {
      const server = instanceServer;
      instanceServer = null;
      closeInstanceServer(server);
    }
  });
  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
  });
}
