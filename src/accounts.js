'use strict';

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const QRCode = require('qrcode');
const {
  platformForUrl,
  writeNetscapeFile,
  parseSetCookie,
  cookieHeaderFromList,
} = require('./cookie-store');
const { PLATFORMS } = require('./shared-constants');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BILI_GENERATE = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate';
const BILI_POLL = 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll';
const BILI_NAV = 'https://api.bilibili.com/x/web-interface/nav';
// 抖音主站首页要等视频流和推荐接口加载完才会弹出登录框，出码约需 11~13 秒；
// 「我的」页面在未登录时会直接弹出同一个扫码登录框，出码约 5 秒，且仍属于 www.douyin.com 主域，
// Cookie 与下载时使用的主站 Cookie 完全一致。
const DOUYIN_LOGIN_URL = 'https://www.douyin.com/user/self';
const DOUYIN_PARTITION = 'douyin-login';
const XHS_LOGIN_URL = 'https://www.xiaohongshu.com/login';
const XHS_PARTITION = 'xiaohongshu-login';
const NETEASE_LOGIN_URL = 'https://music.163.com/';
const NETEASE_PARTITION = 'netease-login';
const NETEASE_ACCOUNT_API = 'https://music.163.com/api/nuser/account/get';
const ACCOUNT_DEFAULT_NAMES = { bilibili: 'B站账号', douyin: '抖音账号', xiaohongshu: '小红书账号', netease: '网易云音乐账号' };
const BILI_POLL_INTERVAL = 1600;
const BILI_QR_TTL = 175000;
const NETEASE_LOGIN_POLL_INTERVAL = 600;
const NETEASE_LOGIN_TTL = 180000;
const DY_POLL_INTERVAL = 1000;
const DY_QR_POLL_INTERVAL = 250;
const DY_HIDDEN_WINDOW_MS = 15000;
const DY_QR_TIMEOUT = 90000;
const DY_QR_TTL = 175000;
const DOUYIN_LOGIN_HOSTS = ['douyin.com', 'iesdouyin.com', 'snssdk.com', 'bytedance.com'];
const XHS_QR_POLL_INTERVAL = 300;
const XHS_POLL_INTERVAL = 500;
const XHS_HIDDEN_WINDOW_MS = 15000;
const XHS_QR_TIMEOUT = 90000;
const XHS_QR_TTL = 175000;
const XHS_LOGIN_HOSTS = ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com'];

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isDouyinLoginHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return DOUYIN_LOGIN_HOSTS.some((host) => h === host || h.endsWith(`.${host}`));
}

function isXiaohongshuLoginHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return XHS_LOGIN_HOSTS.some((host) => h === host || h.endsWith(`.${host}`));
}

function isNeteaseLoginHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '163.com' || h.endsWith('.163.com');
}

// 抖音登录页里的脚本会尝试跳转 bitbrowser://、snssdk://、bytedance:// 等自定义协议
// （通常发生在隐藏 iframe 里），Electron 会把这些请求交给系统，Windows 随即弹出
// 「需要使用新应用以打开此 bitbrowser 链接」。这里只允许普通网页协议，其余全部拦截。
const SAFE_FRAME_PROTOCOLS = new Set(['http:', 'https:', 'about:', 'data:', 'blob:']);

function isSafeFrameUrl(url) {
  try {
    return SAFE_FRAME_PROTOCOLS.has(new URL(String(url || '')).protocol.toLowerCase());
  } catch {
    return false;
  }
}

function guardLoginFrameProtocols(webContents, log) {
  if (!webContents || typeof webContents.on !== 'function') return;
  webContents.on('will-frame-navigate', (details) => {
    const url = String((details && details.url) || '');
    if (isSafeFrameUrl(url)) return;
    try { details.preventDefault(); } catch { /* ignore */ }
    if (typeof log === 'function') log(`blocked custom protocol navigation: ${url.slice(0, 80)}`);
  });
}

function douyinLoginCookies(cookies) {
  const list = (Array.isArray(cookies) ? cookies : []).filter((cookie) => {
    if (!cookie || !cookie.name) return false;
    const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
    return domain === 'douyin.com' || domain.endsWith('.douyin.com');
  });
  const has = (name) => list.some((cookie) => cookie.name === name && cookie.value);
  const matched = [];
  if (has('sessionid')) matched.push('sessionid');
  if (has('sessionid_ss')) matched.push('sessionid_ss');
  if (has('sid_tt') && has('uid_tt')) matched.push('sid_tt+uid_tt');
  return { loggedIn: matched.length > 0, matched, cookies: list };
}

// 小红书登录态靠 HttpOnly 的 web_session Cookie；未登录的游客会话以 030037 开头，
// 登录后变成 040069 开头，所以游客值不能当作已登录。
function xiaohongshuLoginCookies(cookies) {
  const list = (Array.isArray(cookies) ? cookies : []).filter((cookie) => {
    if (!cookie || !cookie.name) return false;
    const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
    return domain === 'xiaohongshu.com' || domain.endsWith('.xiaohongshu.com');
  });
  const session = list.find((cookie) => cookie.name === 'web_session' && cookie.value);
  const matched = [];
  if (session) matched.push('web_session');
  if (list.some((cookie) => cookie.name === 'a1' && cookie.value)) matched.push('a1');
  const guest = Boolean(session && String(session.value).startsWith('030037'));
  return { loggedIn: Boolean(session && !guest), matched, cookies: list, guest };
}

// 网易云音乐登录态靠 HttpOnly 的 MUSIC_U Cookie；某些账号接口返回 163.com 域 Cookie。
function neteaseLoginCookies(cookies) {
  const list = (Array.isArray(cookies) ? cookies : []).filter((cookie) => {
    if (!cookie || !cookie.name) return false;
    const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
    return domain === '163.com' || domain.endsWith('.163.com');
  });
  const session = list.find((cookie) => cookie.name === 'MUSIC_U' && cookie.value);
  const matched = [];
  if (session) matched.push('MUSIC_U');
  if (list.some((cookie) => cookie.name === '__csrf' && cookie.value)) matched.push('__csrf');
  return { loggedIn: Boolean(session), matched, cookies: list };
}

function withTimeout(promise, ms, fallback = null) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    Promise.resolve(promise).then((value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(fallback);
    });
  });
}

// 「我的」页面在未登录时通常会自动弹出登录框；个别情况下（例如分区里留有旧 Cookie 状态）
// 没有自动弹出，此时点一下页面右上角的「登录」按钮把登录弹窗打开。
const DOUYIN_CLICK_LOGIN_SCRIPT = `(() => {
  if (document.getElementById('douyin_login_comp_scan_code_qrcode')) return false;
  const nodes = [...document.querySelectorAll('button, a, p, span, div')].filter((el) => {
    if (el.children.length !== 0 || !/^登录$/.test(String(el.textContent || '').trim())) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.top < 140;
  });
  const target = nodes.find((el) => typeof el.click === 'function');
  if (!target) return false;
  target.click();
  return true;
})()`;

class AccountsManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.dataDir = options.dataDir;
    this.cookiesDir = path.join(this.dataDir, 'cookies');
    this.metaFile = path.join(this.dataDir, 'accounts.json');
    this.meta = {};
    this.sessions = new Map();
    this.loginAttempts = new Map();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
    this.neteasePollMs = Number(options.neteasePollMs) > 0 ? Number(options.neteasePollMs) : NETEASE_LOGIN_POLL_INTERVAL;
    this._loadMeta();
  }

  _log(message) {
    try { this.log(`[accounts] ${message}`); } catch { /* ignore */ }
  }

  // 每次发起登录都占一个递增的 attempt 标记；异步操作（获取二维码、清理分区）返回后
  // 只有仍是最新一次尝试才允许继续建窗口，避免连点「刷新/重试」留下无人管理的旧会话。
  _beginLoginAttempt(platform) {
    this.cancelLogin(platform);
    const token = crypto.randomUUID();
    this.loginAttempts.set(platform, token);
    return token;
  }

  _isCurrentAttempt(platform, token) {
    return this.loginAttempts.get(platform) === token;
  }

  _cookiePath(platform) {
    return path.join(this.cookiesDir, `${platform}.txt`);
  }

  _loadMeta() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.metaFile, 'utf8'));
      this.meta = raw && typeof raw === 'object' ? raw : {};
    } catch {
      this.meta = {};
    }
  }

  _saveMeta() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.metaFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.meta, null, 2), 'utf8');
      fs.renameSync(tmp, this.metaFile);
    } catch (error) {
      if (this.listenerCount('error') > 0) this.emit('error', error);
      throw error;
    }
  }

  _public(platform) {
    const entry = this.meta[platform];
    if (!entry || !entry.loggedIn) return null;
    const file = this._cookiePath(platform);
    if (!fs.existsSync(file)) return null;
    return {
      platform,
      loggedIn: true,
      name: entry.name || ACCOUNT_DEFAULT_NAMES[platform] || '平台账号',
      uid: entry.uid || '',
      avatar: typeof entry.avatar === 'string' ? entry.avatar : '',
      savedAt: Number(entry.savedAt) || 0,
    };
  }

  status() {
    const result = { bilibili: null, douyin: null, xiaohongshu: null, netease: null };
    for (const platform of PLATFORMS) result[platform] = this._public(platform);
    return result;
  }

  cookieFileFor(platform) {
    if (!PLATFORMS.includes(platform)) return '';
    if (!this._public(platform)) return '';
    return this._cookiePath(platform);
  }

  cookieFileForUrl(url) {
    const platform = platformForUrl(url);
    return platform ? this.cookieFileFor(platform) : '';
  }

  _storeAccount(platform, info, cookies) {
    if (!Array.isArray(cookies) || cookies.length === 0) throw new Error('没有拿到账号 Cookie');
    writeNetscapeFile(this._cookiePath(platform), cookies);
    const previousMeta = this.meta;
    const previous = previousMeta[platform] || {};
    this.meta = {
      ...previousMeta,
      [platform]: {
        loggedIn: true,
        name: String(info.name || previous.name || ACCOUNT_DEFAULT_NAMES[platform] || '平台账号').slice(0, 40),
        uid: String(info.uid || previous.uid || ''),
        avatar: typeof info.avatar === 'string' ? info.avatar : '',
        savedAt: Date.now(),
        cookieCount: cookies.length,
      },
    };
    try {
      this._saveMeta();
    } catch (error) {
      // 账号信息没写进 accounts.json 就按登录失败处理，避免出现“界面显示成功、重启后账号消失”。
      this.meta = previousMeta;
      throw error;
    }
    return this._public(platform);
  }

  logout(platform) {
    if (!PLATFORMS.includes(platform)) return { ok: false, error: '未知的平台账号。' };
    this.cancelLogin(platform);
    const previousMeta = this.meta;
    const nextMeta = { ...previousMeta };
    delete nextMeta[platform];
    this.meta = nextMeta;
    try {
      this._saveMeta();
    } catch (error) {
      this.meta = previousMeta;
      return { ok: false, error: `保存账号信息失败：${error.message}` };
    }
    try { fs.rmSync(this._cookiePath(platform), { force: true }); } catch { /* ignore */ }
    if (platform === 'douyin') this._clearDouyinPartition();
    if (platform === 'xiaohongshu') this._clearXiaohongshuPartition();
    if (platform === 'netease') this._clearNeteasePartition();
    this.emit('changed', this.status());
    return { ok: true, accounts: this.status() };
  }

  /* ---------- Bilibili QR login ---------- */

  async _fetchBiliQr() {
    try {
      const res = await this.fetchImpl(BILI_GENERATE, {
        headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
        signal: AbortSignal.timeout(15000),
      });
      const json = await res.json();
      const data = json && json.data ? json.data : {};
      if (json.code !== 0 || !data.qrcode_key || !data.url) {
        return { ok: false, error: `获取 B站 登录二维码失败：${json.message || '接口返回异常'}` };
      }
      return { ok: true, key: String(data.qrcode_key), url: String(data.url) };
    } catch (error) {
      return { ok: false, error: `获取 B站 登录二维码失败：${error.message || '网络错误'}` };
    }
  }

  async startBilibiliLogin() {
    const attempt = this._beginLoginAttempt('bilibili');
    const generated = await this._fetchBiliQr();
    if (!this._isCurrentAttempt('bilibili', attempt)) return { ok: false, error: '登录已取消，请重试。' };
    if (!generated.ok) {
      this.loginAttempts.delete('bilibili');
      return generated;
    }
    let qr = '';
    try {
      qr = await QRCode.toDataURL(generated.url, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 220,
        color: { dark: '#181310', light: '#ffffff' },
      });
    } catch (error) {
      this.loginAttempts.delete('bilibili');
      return { ok: false, error: `生成登录二维码失败：${error.message}` };
    }
    if (!this._isCurrentAttempt('bilibili', attempt)) return { ok: false, error: '登录已取消，请重试。' };
    const session = {
      id: crypto.randomUUID(),
      platform: 'bilibili',
      key: generated.key,
      cancelled: false,
      timer: null,
      scannedNotified: false,
      failures: 0,
      expiresAt: Date.now() + BILI_QR_TTL,
    };
    this.sessions.set('bilibili', session);
    this.loginAttempts.delete('bilibili');
    const sessionId = session.id;
    this.emit('login-event', { platform: 'bilibili', sessionId, status: 'waiting', qr });
    this._scheduleBiliPoll(session);
    return { ok: true, sessionId, qr };
  }

  _emitLogin(session, payload) {
    if (!session || session.cancelled) return;
    this.emit('login-event', { platform: session.platform, sessionId: session.id, ...payload });
  }

  _clearSession(platform, session) {
    if (session) {
      session.cancelled = true;
      if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
      }
    }
    const current = this.sessions.get(platform);
    if (current && (!session || current.id === session.id)) this.sessions.delete(platform);
  }

  _scheduleBiliPoll(session) {
    if (session.cancelled) return;
    session.timer = setTimeout(() => this._pollBiliSession(session), BILI_POLL_INTERVAL);
  }

  async _pollBiliSession(session) {
    session.timer = null;
    if (session.cancelled) return;
    if (Date.now() > session.expiresAt) {
      this._emitLogin(session, { status: 'expired', message: '二维码已过期，请刷新后重新扫码。' });
      this._clearSession('bilibili', session);
      return;
    }
    try {
      const res = await this.fetchImpl(`${BILI_POLL}?qrcode_key=${encodeURIComponent(session.key)}&source=web`, {
        headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
        signal: AbortSignal.timeout(12000),
      });
      const json = await res.json();
      if (session.cancelled) return;
      const data = json && json.data ? json.data : {};
      const stateCode = Number(data.code);
      session.failures = 0;
      if (stateCode === 86101) {
        this._scheduleBiliPoll(session);
        return;
      }
      if (stateCode === 86090) {
        if (!session.scannedNotified) {
          session.scannedNotified = true;
          this._emitLogin(session, { status: 'scanned', message: '已扫码，请在手机上确认登录。' });
        }
        this._scheduleBiliPoll(session);
        return;
      }
      if (stateCode === 86038) {
        this._emitLogin(session, { status: 'expired', message: '二维码已过期，请刷新后重新扫码。' });
        this._clearSession('bilibili', session);
        return;
      }
      if (stateCode === 0) {
        const rawSetCookies = typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : [res.headers.get('set-cookie')].filter(Boolean);
        const cookies = rawSetCookies
          .map((header) => parseSetCookie(header, '.bilibili.com'))
          .filter((cookie) => cookie && cookie.name);
        if (!cookies.some((cookie) => cookie.name === 'SESSDATA')) {
          this._emitLogin(session, { status: 'error', message: '登录成功但未拿到会话凭证，请刷新二维码重试。' });
          this._clearSession('bilibili', session);
          return;
        }
        let info = { name: 'B站账号', uid: '', avatar: '' };
        try {
          const navRes = await this.fetchImpl(BILI_NAV, {
            headers: {
              'User-Agent': UA,
              Referer: 'https://www.bilibili.com/',
              Cookie: cookieHeaderFromList(cookies),
            },
            signal: AbortSignal.timeout(10000),
          });
          const nav = await navRes.json();
          if (nav && nav.code === 0 && nav.data && nav.data.isLogin) {
            info = {
              name: nav.data.uname || 'B站账号',
              uid: String(nav.data.mid || ''),
              avatar: typeof nav.data.face === 'string' ? nav.data.face : '',
            };
          }
        } catch { /* profile lookup is optional */ }
        this._completeLogin('bilibili', session, info, cookies, { source: 'qr' });
        return;
      }
      this._emitLogin(session, { status: 'error', message: data.message || json.message || 'B站 返回了未知状态，请刷新二维码重试。' });
      this._clearSession('bilibili', session);
    } catch (error) {
      if (session.cancelled) return;
      session.failures += 1;
      if (session.failures >= 4) {
        this._emitLogin(session, { status: 'error', message: '网络连接失败，请检查网络后刷新二维码重试。' });
        this._clearSession('bilibili', session);
        return;
      }
      this._scheduleBiliPoll(session);
    }
  }

  /* ---------- Douyin / Xiaohongshu QR login (official login page in a hidden window) ---------- */

  // 抖音与小红书的扫码登录都是「离屏隐藏窗口加载官方登录页 → 轮询 Cookie 与页面二维码」：
  // 这里统一创建隐藏窗口并装上域名白名单、自定义协议拦截与关闭事件处理。
  _createHiddenLoginWindow(session, { partition, loginUrl, isAllowedHost, label }) {
    let BrowserWindow;
    let electronSession;
    try {
      ({ BrowserWindow, session: electronSession } = require('electron'));
    } catch {
      return { ok: false, error: `当前环境无法打开${label}登录页。` };
    }
    if (typeof BrowserWindow !== 'function' || !electronSession) {
      return { ok: false, error: `当前环境无法打开${label}登录页。` };
    }
    try {
      const ses = electronSession.fromPartition(partition);
      ses.setUserAgent(UA);
      const win = new BrowserWindow({
        width: 1000,
        height: 700,
        show: true,
        x: -3000,
        y: -3000,
        opacity: 0,
        skipTaskbar: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        focusable: false,
        webPreferences: {
          partition,
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      win.setMenu(null);
      win.setIgnoreMouseEvents(true);
      session.win = win;
      this._log(`${session.platform} login: hidden window created`);
      guardLoginFrameProtocols(win.webContents, (message) => this._log(`${session.platform} login: ${message}`));
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event, url) => {
        try {
          if (!isAllowedHost(new URL(url).hostname)) event.preventDefault();
        } catch {
          event.preventDefault();
        }
      });
      win.webContents.on('did-fail-load', (_event, code, desc, _url, isMainFrame) => {
        if (isMainFrame) this._log(`${session.platform} login: page load failed (${code} ${desc})`);
      });
      win.on('closed', () => {
        if (session.win !== win) return;
        session.win = null;
        if (session.cancelled) return;
        this._log(`${session.platform} login: window closed before login finished`);
        this._emitLogin(session, { status: 'error', message: '登录窗口已关闭，请重新点击「扫码登录」。' });
        this._clearSession(session.platform, session);
      });
      win.loadURL(loginUrl).catch((error) => {
        this._log(`${session.platform} login: loadURL error ${error.message}`);
      });
      return { ok: true, win };
    } catch (error) {
      return { ok: false, error: `打开${label}登录页失败：${error.message}` };
    }
  }

  // 各平台登录收尾（保存账号 → 清理会话/窗口/分区 → 广播成功事件）共用一套流程。
  _completeLogin(platform, session, info, cookies, { source, destroyWindow, clearPartition }) {
    try {
      const account = this._storeAccount(platform, info, cookies);
      this._log(`${platform} login: account saved (source=${source}, cookies=${cookies.length})`);
      this._clearSession(platform, session);
      if (typeof destroyWindow === 'function') destroyWindow.call(this, session);
      if (typeof clearPartition === 'function') clearPartition.call(this);
      this.emit('login-event', { platform, sessionId: session.id, status: 'success', account });
      this.emit('changed', this.status());
      return account;
    } catch (error) {
      this._emitLogin(session, { status: 'error', message: `保存登录信息失败：${error.message}` });
      this._clearSession(platform, session);
      if (typeof destroyWindow === 'function') destroyWindow.call(this, session);
      return null;
    }
  }

  async startDouyinLogin() {
    this.cancelLogin('douyin');
    const session = {
      id: crypto.randomUUID(),
      platform: 'douyin',
      cancelled: false,
      win: null,
      timer: null,
      lastQr: '',
      readyAt: 0,
      noQrCount: 0,
      visible: false,
    };
    this.sessions.set('douyin', session);
    const created = this._createHiddenLoginWindow(session, {
      partition: DOUYIN_PARTITION,
      loginUrl: DOUYIN_LOGIN_URL,
      isAllowedHost: isDouyinLoginHost,
      label: '抖音',
    });
    if (!created.ok) {
      this.sessions.delete('douyin');
      return created;
    }
    const sessionId = session.id;
    setTimeout(() => this._emitLogin(session, { status: 'loading' }), 0);
    this._runDouyinLogin(session).catch((error) => {
      this._emitLogin(session, { status: 'error', message: `抖音登录流程出错：${error.message || '未知错误'}` });
      this._clearSession('douyin', session);
    });
    return { ok: true, sessionId };
  }

  _clearDouyinPartition() {
    try {
      const { session } = require('electron');
      session.fromPartition(DOUYIN_PARTITION).clearStorageData({ storages: ['cookies'] }).catch(() => {});
    } catch { /* ignore */ }
  }

  _destroyDouyinWindow(session) {
    const win = session && session.win;
    session.win = null;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { /* ignore */ }
    }
  }

  async _extractDouyinQr(win, withText = true) {
    if (!win || win.isDestroyed()) return null;
    // 未出码时读取整页 innerText 会触发大页面重排，加载阶段不必每 250ms 都读；
    // 只有需要判断「页面是否空白 / 失效提示」时才按较低频率取文本。
    const emptyText = withText
      ? `document.body ? String(document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 600) : ''`
      : `''`;
    const hostText = withText ? `String(host.innerText || el.innerText || '').slice(0, 300)` : `''`;
    const script = `(() => {
      const el = document.getElementById('douyin_login_comp_scan_code_qrcode');
      const href = String(location.href || '').slice(0, 200);
      if (!el) {
        return { qr: '', href, text: ${emptyText} };
      }
      const img = el.querySelector('img');
      const src = img && typeof img.src === 'string' && img.src.startsWith('data:image/') && img.src.length > 800 ? img.src : '';
      const host = el.parentElement || el;
      return { qr: src, href, text: ${hostText} };
    })()`;
    try {
      const result = await withTimeout(win.webContents.executeJavaScript(script, true), 3000, null);
      return result && typeof result === 'object' ? result : null;
    } catch {
      return null;
    }
  }

  async _readDouyinProfile(win) {
    if (!win || win.isDestroyed()) return {};
    const script = `(() => {
      const pick = (selectors) => {
        const blocked = /^(登录|注册|首页|推荐|关注|朋友|我的|搜索|更多|消息|投稿|筛选|展开|收起)$/;
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el && el.textContent) {
            const text = el.textContent.trim();
            if (text && text.length <= 30 && !blocked.test(text)) return text;
          }
        }
        return '';
      };
      const name = pick([
        '[class*="userName"]', '[class*="user-name"]', '[class*="username"]',
        '[class*="nickname"]', '[class*="nickName"]', '[class*="nick-name"]'
      ]);
      const avatarEl = document.querySelector('img[class*="avatar"], [class*="avatar"] img');
      const avatar = avatarEl && typeof avatarEl.src === 'string' && /^https?:/i.test(avatarEl.src) ? avatarEl.src : '';
      return { name, avatar };
    })()`;
    try {
      const result = await win.webContents.executeJavaScript(script, true);
      return result && typeof result === 'object' ? result : {};
    } catch {
      return {};
    }
  }

  _showDouyinWindow(session) {
    const win = session.win;
    if (!win || win.isDestroyed() || session.visible) return;
    session.visible = true;
    let x = 120;
    let y = 80;
    try {
      const { screen } = require('electron');
      const area = screen.getPrimaryDisplay().workArea;
      x = Math.round(area.x + Math.max(16, (area.width - 480) / 2));
      y = Math.round(area.y + Math.max(16, (area.height - 680) / 2));
    } catch { /* ignore */ }
    try {
      win.setOpacity(1);
      win.setFocusable(true);
      win.setSkipTaskbar(false);
      win.setIgnoreMouseEvents(false);
      win.setResizable(true);
      win.setSize(480, 680, true);
      win.setPosition(x, y);
      win.show();
      win.focus();
    } catch (error) {
      this._log(`douyin login: showing login window failed: ${error.message}`);
    }
  }

  async _finishDouyinLogin(session, initialState, source) {
    // 轮询已经确认拿到登录 Cookie，这里只留很短的时间让 Cookie 落盘，不再多等 1 秒多。
    await delay(400);
    if (session.cancelled) return;
    let loginState = initialState;
    let cookies = loginState.cookies;
    const win = session.win;
    try {
      if (win && !win.isDestroyed()) {
        const latest = await win.webContents.session.cookies.get({});
        const state = douyinLoginCookies(latest);
        if (state.loggedIn && state.cookies.length >= cookies.length) {
          loginState = state;
          cookies = state.cookies;
        }
      }
    } catch { /* use previous list */ }
    if (session.cancelled) return;
    let profile = {};
    try {
      if (win && !win.isDestroyed()) profile = await withTimeout(this._readDouyinProfile(win), 2500, {});
    } catch { profile = {}; }
    if (session.cancelled) return;
    this._completeLogin('douyin', session, {
      name: (profile && profile.name) || '抖音账号',
      uid: '',
      avatar: (profile && profile.avatar) || '',
    }, cookies, {
      source,
      destroyWindow: this._destroyDouyinWindow,
      // 登录凭证已经写入账号文件，清掉登录分区里的 Cookie，
      // 避免下次点「扫码登录」时误用这里残留的旧 Cookie 直接判定成功。
      clearPartition: this._clearDouyinPartition,
    });
  }

  async _runDouyinLogin(session) {
    if (!session.win) return;
    const startedAt = Date.now();
    let qr = '';
    let qrFoundAt = 0;
    let slowNoticed = false;
    let lastClickAt = 0;
    let lastTextAt = 0;
    let reloaded = false;
    let lastState = null;

    const readLoginState = async () => {
      const win = session.win;
      if (!win || win.isDestroyed()) return null;
      let cookies = [];
      try { cookies = await win.webContents.session.cookies.get({}); } catch { cookies = []; }
      return douyinLoginCookies(cookies);
    };

    while (!session.cancelled && Date.now() - startedAt < DY_QR_TIMEOUT) {
      await delay(DY_QR_POLL_INTERVAL);
      if (session.cancelled || !session.win || session.win.isDestroyed()) return;
      const elapsed = Date.now() - startedAt;

      // 1) 分区里已经有登录 Cookie（例如上一次其实已扫码成功，只是账号信息没保存）：直接完成。
      const loginState = await readLoginState();
      if (loginState && loginState.loggedIn) {
        this._log(`douyin login: existing session cookies found (${loginState.matched.join(',')}) at ${(elapsed / 1000).toFixed(1)}s`);
        await this._finishDouyinLogin(session, loginState, 'existing');
        return;
      }

      // 2) 读取页面里的登录二维码（等待阶段降低整页文本读取频率，避免拖慢页面渲染）
      const wantText = elapsed > 2500 && Date.now() - lastTextAt > 1500;
      const state = await this._extractDouyinQr(session.win, wantText);
      if (wantText) lastTextAt = Date.now();
      if (state && (wantText || state.qr || !lastState)) lastState = state;
      if (state && state.qr) {
        qr = state.qr;
        qrFoundAt = Date.now();
        break;
      }

      // 3) 等待二维码期间的兜底处理
      if (elapsed > 3000 && !slowNoticed) {
        slowNoticed = true;
        this._emitLogin(session, { status: 'loading', message: '抖音登录页加载中，正在显示登录二维码…' });
      }
      if (elapsed > 4000 && Date.now() - lastClickAt > 2500) {
        lastClickAt = Date.now();
        try {
          const clicked = await withTimeout(session.win.webContents.executeJavaScript(DOUYIN_CLICK_LOGIN_SCRIPT, true), 2000, false);
          if (clicked) this._log(`douyin login: clicked page login button at ${(elapsed / 1000).toFixed(1)}s`);
        } catch { /* ignore */ }
      }
      if (elapsed > 12000 && !reloaded && lastState && !String(lastState.text || '').trim()) {
        reloaded = true;
        this._log('douyin login: page looks blank, reloading once');
        try { session.win.webContents.reload(); } catch { /* ignore */ }
      }
      if (elapsed >= DY_HIDDEN_WINDOW_MS && !session.visible) {
        this._log(`douyin login: no QR after ${Math.round(elapsed / 1000)}s, switching to visible login window`);
        this._showDouyinWindow(session);
        this._emitLogin(session, { status: 'loading', message: '抖音登录页加载较慢，已打开登录窗口，请在窗口中扫码或完成验证。' });
      }
    }
    if (session.cancelled) return;
    if (!qr) {
      const href = (lastState && lastState.href) || '';
      const text = String((lastState && lastState.text) || '').slice(0, 120);
      this._log(`douyin login: QR timeout after ${Math.round((Date.now() - startedAt) / 1000)}s href=${href} text=${text}`);
      this._emitLogin(session, { status: 'error', message: '抖音二维码加载超时，请检查网络或关闭代理/安全软件后重试。' });
      this._clearSession('douyin', session);
      this._destroyDouyinWindow(session);
      return;
    }
    this._log(`douyin login: QR ready in ${((qrFoundAt - startedAt) / 1000).toFixed(1)}s (len ${qr.length}, visible=${Boolean(session.visible)})`);
    session.lastQr = qr;
    session.readyAt = Date.now();
    this._emitLogin(session, { status: 'ready', qr });

    while (!session.cancelled) {
      await delay(DY_POLL_INTERVAL);
      if (session.cancelled || !session.win || session.win.isDestroyed()) return;
      const loginState = await readLoginState();
      if (loginState && loginState.loggedIn) {
        this._log(`douyin login: logged-in cookies detected (${loginState.matched.join(',')})`);
        await this._finishDouyinLogin(session, loginState, 'qr');
        return;
      }
      // 检测二维码刷新或过期（登录页会把图片换成刷新提示）。
      const state = await this._extractDouyinQr(session.win);
      if (state && state.qr) {
        session.noQrCount = 0;
        if (state.qr !== session.lastQr) {
          session.lastQr = state.qr;
          session.readyAt = Date.now();
          this._log('douyin login: QR refreshed');
          this._emitLogin(session, { status: 'ready', qr: state.qr });
        }
      } else {
        session.noQrCount += 1;
        const elapsed = Date.now() - session.readyAt;
        const expiredByText = session.noQrCount >= 4 && /失效|过期|刷新/.test((state && state.text) || '');
        if (expiredByText || elapsed > DY_QR_TTL) {
          this._emitLogin(session, { status: 'expired', message: '二维码已过期，请刷新后重新扫码。' });
          this._clearSession('douyin', session);
          this._destroyDouyinWindow(session);
          return;
        }
      }
    }
  }

  /* ---------- Xiaohongshu QR login (official login page in a hidden window) ---------- */

  async startXiaohongshuLogin() {
    this.cancelLogin('xiaohongshu');
    const session = {
      id: crypto.randomUUID(),
      platform: 'xiaohongshu',
      cancelled: false,
      win: null,
      timer: null,
      lastQr: '',
      readyAt: 0,
      noQrCount: 0,
      visible: false,
    };
    this.sessions.set('xiaohongshu', session);
    const created = this._createHiddenLoginWindow(session, {
      partition: XHS_PARTITION,
      loginUrl: XHS_LOGIN_URL,
      isAllowedHost: isXiaohongshuLoginHost,
      label: '小红书',
    });
    if (!created.ok) {
      this.sessions.delete('xiaohongshu');
      return created;
    }
    const sessionId = session.id;
    setTimeout(() => this._emitLogin(session, { status: 'loading' }), 0);
    this._runXiaohongshuLogin(session).catch((error) => {
      this._emitLogin(session, { status: 'error', message: `小红书登录流程出错：${error.message || '未知错误'}` });
      this._clearSession('xiaohongshu', session);
    });
    return { ok: true, sessionId };
  }

  _clearXiaohongshuPartition() {
    try {
      const { session } = require('electron');
      session.fromPartition(XHS_PARTITION).clearStorageData({ storages: ['cookies'] }).catch(() => {});
    } catch { /* ignore */ }
  }

  _destroyXiaohongshuWindow(session) {
    const win = session && session.win;
    if (session) session.win = null;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { /* ignore */ }
    }
  }

  async _extractXiaohongshuState(win) {
    if (!win || win.isDestroyed()) return null;
    const script = `(() => {
      const state = window.__INITIAL_STATE__ || {};
      const user = state.user || state.userInfo || {};
      const info = user.userInfo || user.info || {};
      const loggedIn = Boolean(user.loggedIn === true || info.userId || info.user_id || info.nickname || info.nickName);
      const avatarRaw = info.avatar || info.image || info.images || '';
      const avatar = typeof avatarRaw === 'string' && /^https?:/i.test(avatarRaw) ? avatarRaw : '';
      const selectors = ['img.qrcode-img', '.qrcode img', '.login-qrcode img', '[class*="qrcode"] img', 'img[src^="data:image"]'];
      let qr = '';
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        const src = el && typeof el.src === 'string' ? el.src : '';
        if (src.startsWith('data:image/') && src.length > 800) { qr = src; break; }
      }
      const text = document.body ? String(document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 300) : '';
      return {
        qr,
        href: String(location.href || '').slice(0, 220),
        loggedIn,
        name: String(info.nickname || info.nickName || info.name || '').trim().slice(0, 40),
        uid: String(info.userId || info.user_id || '').trim(),
        avatar,
        text,
      };
    })()`;
    try {
      const result = await withTimeout(win.webContents.executeJavaScript(script, true), 3000, null);
      return result && typeof result === 'object' ? result : null;
    } catch {
      return null;
    }
  }

  _showXiaohongshuWindow(session) {
    const win = session.win;
    if (!win || win.isDestroyed() || session.visible) return;
    session.visible = true;
    let x = 120;
    let y = 80;
    try {
      const { screen } = require('electron');
      const area = screen.getPrimaryDisplay().workArea;
      x = Math.round(area.x + Math.max(16, (area.width - 420) / 2));
      y = Math.round(area.y + Math.max(16, (area.height - 640) / 2));
    } catch { /* ignore */ }
    try {
      win.setOpacity(1);
      win.setFocusable(true);
      win.setSkipTaskbar(false);
      win.setIgnoreMouseEvents(false);
      win.setResizable(true);
      win.setSize(420, 640, true);
      win.setPosition(x, y);
      win.show();
      win.focus();
    } catch (error) {
      this._log(`xiaohongshu login: showing login window failed: ${error.message}`);
    }
  }

  async _finishXiaohongshuLogin(session, loginState, source) {
    await delay(800);
    if (session.cancelled) return;
    let cookies = loginState.cookies;
    const win = session.win;
    try {
      if (win && !win.isDestroyed()) {
        const latest = await win.webContents.session.cookies.get({});
        const fresh = xiaohongshuLoginCookies(latest);
        if (fresh.cookies.some((cookie) => cookie.name === 'web_session' && cookie.value)) cookies = fresh.cookies;
      }
    } catch { /* use previous list */ }
    if (session.cancelled) return;
    let profile = {};
    try {
      if (win && !win.isDestroyed()) profile = (await withTimeout(this._extractXiaohongshuState(win), 2000, null)) || {};
    } catch { profile = {}; }
    if (session.cancelled) return;
    this._completeLogin('xiaohongshu', session, {
      name: (profile && profile.name) || '小红书账号',
      uid: (profile && profile.uid) || '',
      avatar: (profile && profile.avatar) || '',
    }, cookies, {
      source,
      destroyWindow: this._destroyXiaohongshuWindow,
      // 清掉登录分区残留 Cookie，避免下次点「扫码登录」时误用旧会话直接判定成功。
      clearPartition: this._clearXiaohongshuPartition,
    });
  }

  async _runXiaohongshuLogin(session) {
    if (!session.win) return;
    const startedAt = Date.now();
    let qr = '';
    let qrFoundAt = 0;
    let slowNoticed = false;
    let lastState = null;

    const readLoginState = async () => {
      const win = session.win;
      if (!win || win.isDestroyed()) return null;
      let cookies = [];
      try { cookies = await win.webContents.session.cookies.get({}); } catch { cookies = []; }
      return xiaohongshuLoginCookies(cookies);
    };
    const pageSaysLoggedIn = (state, loginState) => Boolean(
      state && state.loggedIn
      && loginState && loginState.cookies.some((cookie) => cookie.name === 'web_session' && cookie.value),
    );

    while (!session.cancelled && Date.now() - startedAt < XHS_QR_TIMEOUT) {
      await delay(XHS_QR_POLL_INTERVAL);
      if (session.cancelled || !session.win || session.win.isDestroyed()) return;
      const elapsed = Date.now() - startedAt;

      const loginState = await readLoginState();
      const pageState = await this._extractXiaohongshuState(session.win);
      if (pageState) lastState = pageState;
      if (loginState && (loginState.loggedIn || pageSaysLoggedIn(pageState, loginState))) {
        this._log(`xiaohongshu login: existing session cookies found at ${(elapsed / 1000).toFixed(1)}s`);
        await this._finishXiaohongshuLogin(session, loginState, 'existing');
        return;
      }
      if (pageState && pageState.qr) {
        qr = pageState.qr;
        qrFoundAt = Date.now();
        break;
      }
      if (elapsed > 5000 && !slowNoticed) {
        slowNoticed = true;
        this._emitLogin(session, { status: 'loading', message: '小红书登录页加载中…' });
      }
      if (elapsed >= XHS_HIDDEN_WINDOW_MS && !session.visible) {
        this._log(`xiaohongshu login: no QR after ${Math.round(elapsed / 1000)}s, switching to visible login window`);
        this._showXiaohongshuWindow(session);
        this._emitLogin(session, { status: 'loading', message: '小红书登录页加载较慢，已打开登录窗口，请在窗口中扫码或完成验证。' });
      }
    }
    if (session.cancelled) return;
    if (!qr) {
      const href = (lastState && lastState.href) || '';
      const text = String((lastState && lastState.text) || '').slice(0, 120);
      this._log(`xiaohongshu login: QR timeout after ${Math.round((Date.now() - startedAt) / 1000)}s href=${href} text=${text}`);
      this._emitLogin(session, { status: 'error', message: '小红书二维码加载超时，请检查网络或关闭代理/安全软件后重试。' });
      this._clearSession('xiaohongshu', session);
      this._destroyXiaohongshuWindow(session);
      return;
    }
    this._log(`xiaohongshu login: QR ready in ${((qrFoundAt - startedAt) / 1000).toFixed(1)}s (len ${qr.length}, visible=${Boolean(session.visible)})`);
    session.lastQr = qr;
    session.readyAt = Date.now();
    this._emitLogin(session, { status: 'ready', qr });

    while (!session.cancelled) {
      await delay(XHS_POLL_INTERVAL);
      if (session.cancelled || !session.win || session.win.isDestroyed()) return;
      const loginState = await readLoginState();
      const pageState = await this._extractXiaohongshuState(session.win);
      if (pageState) lastState = pageState;
      if (loginState && (loginState.loggedIn || pageSaysLoggedIn(pageState, loginState))) {
        this._log(`xiaohongshu login: logged-in session detected (${loginState.matched.join(',') || 'page'})`);
        await this._finishXiaohongshuLogin(session, loginState, 'qr');
        return;
      }
      const qrValue = pageState && pageState.qr ? pageState.qr : '';
      if (qrValue) {
        session.noQrCount = 0;
        if (qrValue !== session.lastQr) {
          session.lastQr = qrValue;
          session.readyAt = Date.now();
          this._log('xiaohongshu login: QR refreshed');
          this._emitLogin(session, { status: 'ready', qr: qrValue });
        }
      } else {
        session.noQrCount += 1;
        const elapsed = Date.now() - session.readyAt;
        const text = (pageState && pageState.text) || (lastState && lastState.text) || '';
        const expiredByText = session.noQrCount >= 4 && /失效|过期|刷新/.test(text);
        if (expiredByText || elapsed > XHS_QR_TTL) {
          this._emitLogin(session, { status: 'expired', message: '二维码已过期，请刷新后重新扫码。' });
          this._clearSession('xiaohongshu', session);
          this._destroyXiaohongshuWindow(session);
          return;
        }
      }
    }
  }

  /* ---------- NetEase Cloud Music login (official web login window) ---------- */

  // 网易云会对程序化二维码接口（unikey / client/login）返回 8821「请切换其他登录方式或升级新版本再试」，
  // 因此改为打开官方网页登录窗口：由用户在页面里正常登录（扫码 / 手机号 / 密码），
  // 登录成功后从该窗口的会话 Cookie 里读取 MUSIC_U 并保存。
  async startNeteaseLogin() {
    const attempt = this._beginLoginAttempt('netease');
    let BrowserWindow;
    let electronSession;
    try {
      ({ BrowserWindow, session: electronSession } = require('electron'));
    } catch {
      return { ok: false, error: '当前环境无法打开网易云音乐登录窗口。' };
    }
    if (typeof BrowserWindow !== 'function' || !electronSession) {
      return { ok: false, error: '当前环境无法打开网易云音乐登录窗口。' };
    }
    const session = {
      id: crypto.randomUUID(),
      platform: 'netease',
      cancelled: false,
      win: null,
      clickedLogin: false,
      expiresAt: Date.now() + NETEASE_LOGIN_TTL,
    };
    this.sessions.set('netease', session);
    try {
      const ses = electronSession.fromPartition(NETEASE_PARTITION);
      try { ses.setUserAgent(UA); } catch { /* ignore */ }
      try { await ses.clearStorageData({ storages: ['cookies'] }); } catch { /* ignore */ }
      if (!this._isCurrentAttempt('netease', attempt)) {
        if (this.sessions.get('netease') === session) this._clearSession('netease', session);
        return { ok: false, error: '登录已取消，请重试。' };
      }
      const win = new BrowserWindow({
        width: 480,
        height: 720,
        center: true,
        show: true,
        title: '贴链一下 · 网易云音乐登录',
        autoHideMenuBar: true,
        backgroundColor: '#ffffff',
        resizable: true,
        minimizable: true,
        maximizable: false,
        fullscreenable: false,
        webPreferences: {
          partition: NETEASE_PARTITION,
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      win.setMenu(null);
      session.win = win;
      this._log('netease login: official login window created');
      guardLoginFrameProtocols(win.webContents, (message) => this._log(`netease login: ${message}`));
      win.webContents.setWindowOpenHandler(({ url }) => {
        try {
          const parsed = new URL(url);
          if (isNeteaseLoginHost(parsed.hostname)) win.loadURL(parsed.toString()).catch(() => {});
        } catch { /* ignore */ }
        return { action: 'deny' };
      });
      win.webContents.on('will-navigate', (event, url) => {
        try {
          if (isNeteaseLoginHost(new URL(url).hostname)) return;
        } catch { /* fall through */ }
        event.preventDefault();
        this._log(`netease login: blocked navigation to ${String(url).slice(0, 80)}`);
      });
      win.webContents.on('did-fail-load', (_event, code, desc, _url, isMainFrame) => {
        if (isMainFrame) this._log(`netease login: page load failed (${code} ${desc})`);
      });
      win.webContents.on('did-finish-load', () => {
        if (session.cancelled || session.clickedLogin) return;
        this._clickNeteaseLogin(win, session);
      });
      win.on('closed', () => {
        if (session.win !== win) return;
        session.win = null;
        if (session.cancelled) return;
        this._log('netease login: window closed before login finished');
        this._emitLogin(session, { status: 'error', message: '登录窗口已关闭，请重新点击「扫码登录」。' });
        this._clearSession('netease', session);
      });
      win.loadURL(NETEASE_LOGIN_URL).catch((error) => {
        this._log(`netease login: loadURL error ${error.message}`);
      });
    } catch (error) {
      if (this.sessions.get('netease') === session) this.sessions.delete('netease');
      if (this._isCurrentAttempt('netease', attempt)) this.loginAttempts.delete('netease');
      return { ok: false, error: `打开网易云音乐登录窗口失败：${error.message}` };
    }
    this.loginAttempts.delete('netease');
    const sessionId = session.id;
    setTimeout(() => this._emitLogin(session, {
      status: 'loading',
      message: '已打开网易云音乐登录窗口，请在窗口中扫码登录。',
    }), 0);
    this._runNeteaseLogin(session).catch((error) => {
      this._emitLogin(session, { status: 'error', message: `网易云音乐登录流程出错：${error.message || '未知错误'}` });
      this._clearSession('netease', session);
      this._destroyNeteaseWindow(session);
    });
    return { ok: true, sessionId, browser: true };
  }

  _clickNeteaseLogin(win, session) {
    if (!win || win.isDestroyed()) return;
    session.clickedLogin = true;
    const script = `(() => {
      const target = document.querySelector('a[data-action="login"]') || [...document.querySelectorAll('a, button, span, div')].find((el) => {
        if (el.children.length !== 0) return false;
        if (!/^登录$/.test(String(el.textContent || '').trim())) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.top < 220;
      });
      if (!target) return false;
      target.click();
      return true;
    })()`;
    withTimeout(win.webContents.executeJavaScript(script, true), 2000, false).then((clicked) => {
      if (clicked) this._log('netease login: clicked official login button');
    }).catch(() => {});
  }

  async _runNeteaseLogin(session) {
    if (!session || session.cancelled) return;
    const startedAt = Date.now();
    while (!session.cancelled && Date.now() - startedAt < NETEASE_LOGIN_TTL) {
      await delay(Math.max(50, this.neteasePollMs));
      if (session.cancelled) return;
      const win = session.win;
      if (!win || win.isDestroyed()) return;
      let cookies = [];
      try { cookies = await win.webContents.session.cookies.get({}); } catch { cookies = []; }
      if (session.cancelled) return;
      const loginState = neteaseLoginCookies(cookies);
      if (loginState.loggedIn) {
        this._log(`netease login: MUSIC_U detected (${loginState.matched.join(',')})`);
        await this._finishNeteaseLogin(session, loginState, 'browser');
        return;
      }
    }
    if (session.cancelled) return;
    this._emitLogin(session, { status: 'error', message: '网易云音乐登录超时，请重新点击「扫码登录」。' });
    this._clearSession('netease', session);
    this._destroyNeteaseWindow(session);
  }

  async _finishNeteaseLogin(session, loginState, source) {
    let cookies = (loginState && loginState.cookies) || [];
    const win = session && session.win;
    try {
      if (win && !win.isDestroyed()) {
        const latest = await win.webContents.session.cookies.get({});
        const fresh = neteaseLoginCookies(latest);
        if (fresh.loggedIn && fresh.cookies.length) cookies = fresh.cookies;
      }
    } catch { /* use previous list */ }
    if (session && session.cancelled) return;
    const domainCookies = cookies.filter((cookie) => {
      const domain = String((cookie && cookie.domain) || '').replace(/^\./, '').toLowerCase();
      return domain === '163.com' || domain.endsWith('.163.com');
    });
    let info = { name: '网易云音乐账号', uid: '', avatar: '' };
    try {
      const res = await this.fetchImpl(`${NETEASE_ACCOUNT_API}?timestamp=${Date.now()}`, {
        headers: {
          'User-Agent': UA,
          Referer: 'https://music.163.com/',
          Cookie: cookieHeaderFromList(domainCookies.length ? domainCookies : cookies),
        },
        signal: AbortSignal.timeout(10000),
      });
      const json = await res.json();
      const profile = (json && json.profile) || {};
      const account = (json && json.account) || {};
      info = {
        name: String(profile.nickname || account.userName || '网易云音乐账号').slice(0, 40),
        uid: String(profile.userId || account.id || ''),
        avatar: typeof profile.avatarUrl === 'string' ? profile.avatarUrl : '',
      };
    } catch { /* profile lookup is optional */ }
    // 拉取账号资料的 10 秒里用户可能已经关闭登录窗口或重新发起登录：此时不能再保存并报成功。
    if (!session || session.cancelled || this.sessions.get('netease') !== session) return;
    this._completeLogin('netease', session, info, domainCookies.length ? domainCookies : cookies, {
      source,
      destroyWindow: this._destroyNeteaseWindow,
      clearPartition: this._clearNeteasePartition,
    });
  }

  _clearNeteasePartition() {
    try {
      const { session } = require('electron');
      session.fromPartition(NETEASE_PARTITION).clearStorageData({ storages: ['cookies'] }).catch(() => {});
    } catch { /* ignore */ }
  }

  _destroyNeteaseWindow(session) {
    const win = session && session.win;
    if (session) session.win = null;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { /* ignore */ }
    }
  }

  /* ---------- shared ---------- */

  cancelLogin(platform, sessionId) {
    const session = this.sessions.get(platform);
    if (!session) {
      // 还没有已建立的会话时也要能取消正在异步启动的登录（B站取码 / 网易云清理分区）。
      this.loginAttempts.delete(platform);
      return { ok: true };
    }
    if (sessionId && session.id !== sessionId) return { ok: true };
    this.loginAttempts.delete(platform);
    this._clearSession(platform, session);
    if (platform === 'douyin') this._destroyDouyinWindow(session);
    if (platform === 'xiaohongshu') this._destroyXiaohongshuWindow(session);
    if (platform === 'netease') this._destroyNeteaseWindow(session);
    return { ok: true };
  }

  shutdown() {
    for (const platform of [...this.sessions.keys()]) this.cancelLogin(platform);
  }
}

module.exports = {
  AccountsManager,
  DOUYIN_LOGIN_URL,
  isDouyinLoginHost,
  douyinLoginCookies,
  XHS_LOGIN_URL,
  isXiaohongshuLoginHost,
  xiaohongshuLoginCookies,
  isNeteaseLoginHost,
  neteaseLoginCookies,
  isSafeFrameUrl,
  guardLoginFrameProtocols,
  withTimeout,
};
