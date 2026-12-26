'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  AccountsManager,
  DOUYIN_LOGIN_URL,
  isDouyinLoginHost,
  douyinLoginCookies,
  isSafeFrameUrl,
  guardLoginFrameProtocols,
  withTimeout,
} = require('../src/accounts');

const accountsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'accounts.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

test('抖音登录域名白名单只允许抖音相关域名', () => {
  assert.equal(isDouyinLoginHost('www.douyin.com'), true);
  assert.equal(isDouyinLoginHost('douyin.com'), true);
  assert.equal(isDouyinLoginHost('passport.iesdouyin.com'), true);
  assert.equal(isDouyinLoginHost('aweme.snssdk.com'), true);
  assert.equal(isDouyinLoginHost('evil-douyin.com'), false);
  assert.equal(isDouyinLoginHost('douyin.com.evil.com'), false);
  assert.equal(isDouyinLoginHost(''), false);
});

test('抖音登录成功判定：sessionid / sessionid_ss / sid_tt+uid_tt，且只认 douyin.com 域', () => {
  const cookie = (name, value = 'v', domain = '.douyin.com') => ({ name, value, domain });

  const none = douyinLoginCookies([cookie('ttwid'), cookie('passport_csrf_token'), { name: '', value: 'x', domain: '.douyin.com' }]);
  assert.equal(none.loggedIn, false);
  assert.equal(none.cookies.length, 2);

  const sid = douyinLoginCookies([cookie('ttwid'), cookie('sessionid', 'abc', '.douyin.com')]);
  assert.equal(sid.loggedIn, true);
  assert.deepEqual(sid.matched, ['sessionid']);
  assert.equal(sid.cookies.length, 2);

  const sidSs = douyinLoginCookies([cookie('sessionid_ss', 'abc', 'www.douyin.com')]);
  assert.equal(sidSs.loggedIn, true);
  assert.deepEqual(sidSs.matched, ['sessionid_ss']);

  const tt = douyinLoginCookies([cookie('sid_tt'), cookie('uid_tt')]);
  assert.equal(tt.loggedIn, true);
  assert.deepEqual(tt.matched, ['sid_tt+uid_tt']);

  // 只有其中一个不算登录
  assert.equal(douyinLoginCookies([cookie('sid_tt')]).loggedIn, false);

  // 空值不算登录；其它域名里的同名 Cookie 不算
  assert.equal(douyinLoginCookies([cookie('sessionid', '')]).loggedIn, false);
  assert.equal(douyinLoginCookies([cookie('sessionid', 'x', '.example.com')]).loggedIn, false);

  assert.equal(douyinLoginCookies(null).loggedIn, false);
});

test('withTimeout 正常返回、超时与异常都落到兜底值', async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 50, 0), 7);
  assert.equal(await withTimeout(new Promise(() => {}), 20, 'timeout'), 'timeout');
  assert.equal(await withTimeout(Promise.reject(new Error('boom')), 50, 'fallback'), 'fallback');
});

test('抖音扫码登录针对隐藏窗口节流与慢加载做了兜底', () => {
  // 「我的」页面直接弹出扫码登录框，出码速度约为主站首页的两倍，且 Cookie 同属 www.douyin.com
  assert.equal(DOUYIN_LOGIN_URL, 'https://www.douyin.com/user/self');
  // 隐藏窗口不节流定时器、不因被遮挡而降频
  assert.match(accountsSource, /backgroundThrottling:\s*false/);
  // 主进程不再全局关闭后台节流/遮挡检测，改为只在需要的窗口上单独关闭
  assert.match(mainSource, /barWindow[\s\S]*?backgroundThrottling:\s*false/);
  assert.doesNotMatch(mainSource, /appendSwitch\('disable-renderer-backgrounding'\)/);
  assert.doesNotMatch(mainSource, /appendSwitch\('disable-background-timer-throttling'\)/);
  assert.doesNotMatch(mainSource, /CalculateNativeWinOcclusion/);
  // 加载阶段快速轮询、较长的超时、必要时显示登录窗口并支持点击页面「登录」按钮
  assert.match(accountsSource, /DY_QR_POLL_INTERVAL\s*=\s*250/);
  assert.match(accountsSource, /DY_QR_TIMEOUT\s*=\s*90000/);
  assert.match(accountsSource, /DY_POLL_INTERVAL\s*=\s*1000/);
  assert.match(accountsSource, /_extractDouyinQr\(session\.win,\s*wantText\)/);
  assert.match(accountsSource, /_showDouyinWindow\(session\)/);
  assert.match(accountsSource, /DOUYIN_CLICK_LOGIN_SCRIPT/);
  // 分区里已有登录 Cookie 时直接完成登录并保存
  assert.match(accountsSource, /_finishDouyinLogin\(session,\s*loginState,\s*'existing'\)/);
  assert.match(accountsSource, /_finishDouyinLogin\(session,\s*loginState,\s*'qr'\)/);
  // 内部销毁窗口不应再被当成「用户关闭窗口」报错
  assert.match(accountsSource, /if \(session\.win !== win\) return;/);
  assert.match(accountsSource, /if \(session\.cancelled\) return;/);
  // 保存成功后清空登录分区 Cookie，避免下次误用旧 Cookie
  assert.match(accountsSource, /_clearDouyinPartition()/);
  // 流程日志写入 app.log 方便排查
  assert.match(accountsSource, /this\.log\(`\[accounts\] \$\{message\}`\)/);
});

test('抖音二维码提取在等待阶段不读取整页文本', async () => {
  let captured = '';
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      executeJavaScript: async (script) => {
        captured = script;
        return { qr: '', href: 'https://www.douyin.com/user/self', text: '' };
      },
    },
  };
  const manager = new AccountsManager({ dataDir: path.join(os.tmpdir(), 'tielian-dy-qr-test') });
  const quiet = await manager._extractDouyinQr(fakeWin, false);
  assert.equal(quiet.qr, '');
  assert.equal(captured.includes('innerText'), false);
  await manager._extractDouyinQr(fakeWin, true);
  assert.equal(captured.includes('innerText'), true);
});

test('抖音登录流程会同步把 Cookie 模式切到账号模式并转发登录事件', () => {
  assert.match(mainSource, /accounts\.on\('login-event'/);
  assert.match(mainSource, /event\.status === 'success' && settings\.cookiesMode !== 'account'/);
  assert.match(mainSource, /accounts = new AccountsManager\(\{ dataDir: DATA_DIR, log: \(message\) => logLine\(message\) \}\)/);
});

test('登录窗口会拦截 bitbrowser:// 等自定义协议，避免系统弹出「需要使用新应用以打开」', () => {
  // 普通网页协议与内部页面允许
  assert.equal(isSafeFrameUrl('https://www.douyin.com/jingxuan'), true);
  assert.equal(isSafeFrameUrl('http://lf-zt.douyin.com/frame.html'), true);
  assert.equal(isSafeFrameUrl('about:blank'), true);
  assert.equal(isSafeFrameUrl('about:srcdoc'), true);
  assert.equal(isSafeFrameUrl('data:text/html,ok'), true);
  assert.equal(isSafeFrameUrl('blob:https://www.douyin.com/abc'), true);
  // 抖音页面里出现的自定义协议全部拦截
  assert.equal(isSafeFrameUrl('bitbrowser://cc/'), false);
  assert.equal(isSafeFrameUrl('snssdk1128://aweme/detail/1'), false);
  assert.equal(isSafeFrameUrl('bytedance://open'), false);
  assert.equal(isSafeFrameUrl('file:///C:/Windows/System32/calc.exe'), false);
  assert.equal(isSafeFrameUrl('javascript:alert(1)'), false);
  assert.equal(isSafeFrameUrl(''), false);
  assert.equal(isSafeFrameUrl(null), false);

  // guardLoginFrameProtocols 通过 will-frame-navigate 拦截
  const handlers = {};
  const fakeContents = {
    on(event, handler) { handlers[event] = handler; },
  };
  const logs = [];
  guardLoginFrameProtocols(fakeContents, (message) => logs.push(message));
  assert.equal(typeof handlers['will-frame-navigate'], 'function');

  let prevented = 0;
  let blocked = false;
  handlers['will-frame-navigate']({
    url: 'bitbrowser://cc/',
    isMainFrame: false,
    preventDefault() { prevented += 1; blocked = true; },
  });
  assert.equal(prevented, 1);
  assert.equal(blocked, true);
  assert.match(logs.join('\n'), /bitbrowser:\/\/cc\//);

  let allowedPrevented = 0;
  handlers['will-frame-navigate']({
    url: 'https://lf-rc1.yhgfb-cn-static.com/obj/verify/index.html',
    isMainFrame: false,
    preventDefault() { allowedPrevented += 1; },
  });
  assert.equal(allowedPrevented, 0);

  // 三个平台的登录窗口都装上这道防护：抖音/小红书共用隐藏窗口工厂，网易云是独立可见窗口。
  const guardCalls = accountsSource.match(/guardLoginFrameProtocols\(win\.webContents/g) || [];
  assert.equal(guardCalls.length, 2);
  assert.match(accountsSource, /_createHiddenLoginWindow\(session, \{\s*partition: DOUYIN_PARTITION/);
  assert.match(accountsSource, /_createHiddenLoginWindow\(session, \{\s*partition: XHS_PARTITION/);
  assert.match(accountsSource, /on\('will-frame-navigate'/);
});
