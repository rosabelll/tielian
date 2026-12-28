'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DownloadManager, formatSelector } = require('../src/downloader');
const { computeBarStatus } = require('../src/bar-status');
const { parseLink, looksLikeUrl } = require('../src/link-parser');
const { AccountsManager } = require('../src/accounts');
const { UpdateService } = require('../src/update-service');
const { fallbackTaskbars, resolveTaskbars } = require('../src/bar-layout');

test('所有清晰度选择器都带 /best 兜底，竖屏高分辨率合流视频不会无匹配', () => {
  assert.equal(formatSelector('best'), 'bestvideo+bestaudio/best');
  for (const quality of ['1080p', '720p', '480p']) {
    assert.match(formatSelector(quality), /\/best$/);
  }
});

test('暂停中的任务再次粘贴同一链接时按重复处理，不新建下载任务', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-dup-paused-'));
  const manager = new DownloadManager({
    binDir: tmp,
    stateFile: path.join(tmp, 'tasks.json'),
    getSettings: () => ({ downloadDir: path.join(tmp, 'downloads'), quality: '1080p' }),
  });
  manager._schedule = () => {};
  t.after(() => {
    try { manager.shutdown(); } catch { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const url = 'https://www.bilibili.com/video/BVpaused1';
  const first = manager.addTask({ url, title: '暂停的任务' });
  assert.equal(first.ok, true);
  manager.tasks[0].status = 'paused';
  const again = manager.addTask({ url, title: '再次粘贴' });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(manager.tasks.length, 1);
});

test('任务栏输入条对真正暂停（paused）的任务显示已暂停而不是空闲', () => {
  const status = computeBarStatus({
    tasks: [{ status: 'paused', progress: 36.4, title: '暂停的歌', quality: 'best', platform: 'netease' }],
    queue: {},
    now: 1000,
  });
  assert.equal(status.kind, 'downloading');
  assert.equal(status.paused, true);
  assert.equal(status.label, '已暂停');
  assert.equal(status.percent, 36);
  assert.equal(status.title, '暂停的歌');
  assert.equal(status.platform, 'netease');
});

test('裸域名识别增加边界，mybilibili.com 不会被误认成 B站链接', () => {
  assert.equal(parseLink('mybilibili.com/video/BV1xx'), null);
  assert.equal(parseLink('xwww.bilibili.com/video/BV1xx'), null);
  assert.equal(looksLikeUrl('mybilibili.com/video/BV1xx'), false);
  // 正常分享文本与中文紧邻的裸域名仍然识别
  const normal = parseLink('看这个 bilibili.com/video/BV1EsUozAE2E 很好');
  assert.equal(normal && normal.id, 'BV1EsUozAE2E');
  assert.equal(looksLikeUrl('bilibili.com/video/BV1EsUozAE2E'), true);
});

test('账号信息写入失败时 _storeAccount 抛错并回滚，不会假装登录成功', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-meta-fail-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // 把 accounts.json 占成目录，让 _saveMeta 的 rename 必然失败。
  fs.mkdirSync(path.join(tmp, 'accounts.json'), { recursive: true });
  const manager = new AccountsManager({ dataDir: tmp });
  assert.throws(
    () => manager._storeAccount('bilibili', { name: '测试' }, [{ name: 'SESSDATA', value: 'v', domain: '.bilibili.com' }]),
    /EISDIR|EPERM|ENOTEMPTY|EEXIST|directory|dest/i,
  );
  assert.equal(manager.status().bilibili, null);
});

test('网易云登录拉取资料期间窗口关闭/取消后不再保存账号或发成功事件', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-nes-cancel-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const session = { id: 'nes-cancel', platform: 'netease', cancelled: false, win: null };
  const manager = new AccountsManager({
    dataDir: tmp,
    fetchImpl: async () => {
      // 模拟账号资料请求返回前用户已经取消/关闭窗口
      session.cancelled = true;
      manager.sessions.delete('netease');
      return { json: async () => ({ profile: { nickname: '不该保存', userId: 9 } }) };
    },
  });
  manager.sessions.set('netease', session);
  const events = [];
  manager.on('login-event', (event) => events.push(event));
  await manager._finishNeteaseLogin(session, {
    loggedIn: true,
    matched: ['MUSIC_U'],
    cookies: [{ name: 'MUSIC_U', value: 'cookie', domain: '.music.163.com' }],
  }, 'browser');
  assert.equal(manager.status().netease, null);
  assert.ok(!events.some((event) => event.status === 'success'));
});

test('连点 B站扫码登录时，较早的一次异步取码结果不会覆盖新一次登录会话', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-bili-race-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const pending = [];
  let seq = 0;
  const manager = new AccountsManager({
    dataDir: tmp,
    fetchImpl: (url) => new Promise((resolve) => {
      seq += 1;
      const key = `key-${seq}`;
      pending.push(() => resolve({
        headers: { getSetCookie: () => [] },
        json: async () => ({ code: 0, data: { qrcode_key: key, url: `https://example.com/qr/${key}` } }),
      }));
    }),
  });
  const first = manager.startBilibiliLogin();
  const second = manager.startBilibiliLogin();
  pending.forEach((fn) => fn());
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.ok, false);
  assert.match(r1.error, /取消/);
  assert.equal(r2.ok, true);
  assert.equal(manager.sessions.get('bilibili').id, r2.sessionId);
  manager.cancelLogin('bilibili');
});

test('恢复待安装更新包前校验 sha256，文件不匹配时不标记为 ready', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-update-sha-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const makeFeed = (dir, sha) => {
    const updates = path.join(dir, 'updates');
    const fileDir = path.join(updates, 'v0.5.2');
    fs.mkdirSync(fileDir, { recursive: true });
    const file = path.join(fileDir, 'app-0.5.2.asar');
    const content = 'fake update payload';
    fs.writeFileSync(file, content);
    fs.writeFileSync(path.join(updates, 'pending.json'), JSON.stringify({
      version: '0.5.2',
      mode: 'patch',
      file,
      sha256: sha || crypto.createHash('sha256').update(content).digest('hex'),
      size: Buffer.byteLength(content),
    }));
    return { file, dir };
  };
  const goodDir = path.join(tmp, 'good');
  makeFeed(goodDir, null);
  const good = new UpdateService({ dataDir: goodDir, currentVersion: '0.5.1', net: {} });
  assert.equal(good.getState().status, 'ready');

  const badDir = path.join(tmp, 'bad');
  makeFeed(badDir, '0'.repeat(64));
  const bad = new UpdateService({ dataDir: badDir, currentVersion: '0.5.1', net: {} });
  assert.notEqual(bad.getState().status, 'ready');
});

test('大待安装更新包异步校验，不阻塞启动；旧更新包清理也推迟到启动后', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-update-async-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const updates = path.join(tmp, 'updates');
  const fileDir = path.join(updates, 'v0.5.3');
  fs.mkdirSync(fileDir, { recursive: true });
  const file = path.join(fileDir, 'app-0.5.3.asar');
  const content = Buffer.alloc(9 * 1024 * 1024, 7);
  fs.writeFileSync(file, content);
  const sha = crypto.createHash('sha256').update(content).digest('hex');
  fs.writeFileSync(path.join(updates, 'pending.json'), JSON.stringify({
    version: '0.5.3',
    mode: 'patch',
    file,
    sha256: sha,
    size: content.length,
  }));
  const staleDir = path.join(updates, 'v0.4.0');
  fs.mkdirSync(staleDir, { recursive: true });
  const staleFile = path.join(staleDir, 'old.asar');
  fs.writeFileSync(staleFile, 'stale');

  const service = new UpdateService({ dataDir: tmp, currentVersion: '0.5.2', net: {}, pendingVerifyDelayMs: 0 });
  // 构造函数返回时大文件 sha256 还没同步算完，此时输入条窗口可以照常先显示
  assert.notEqual(service.getState().status, 'ready');
  // 旧更新包不在启动路径上同步删除
  assert.equal(fs.existsSync(staleFile), true);

  await new Promise((resolve) => service.once('state', resolve));
  assert.equal(service.getState().status, 'ready');
  assert.equal(service.getState().latestVersion, '0.5.3');

  // 清理旧更新包是异步的：轮到清理时旧目录被删，当前待安装包保留
  if (service._cleanupTimer) { clearTimeout(service._cleanupTimer); service._cleanupTimer = null; }
  service._cleanupOld();
  const deadline = Date.now() + 3000;
  while (fs.existsSync(staleDir) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(fs.existsSync(staleDir), false);
  assert.equal(fs.existsSync(file), true);
});

test('探针不可用时的主屏判定优先使用 Electron 主屏 id，而不是写死原点 (0,0)', () => {
  const displays = [
    { id: 1, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, workArea: { x: -1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
    { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
  ];
  const explicit = fallbackTaskbars(displays, 1);
  assert.equal(explicit.find((bar) => bar.displayId === '1').primary, true);
  assert.equal(explicit.find((bar) => bar.displayId === '2').primary, false);
  const resolved = resolveTaskbars(null, displays, 1);
  assert.equal(resolved.find((bar) => bar.displayId === '1').primary, true);
  // 未传入时仍保持原有按原点推导的兼容行为
  const legacy = fallbackTaskbars(displays);
  assert.equal(legacy.find((bar) => bar.displayId === '2').primary, true);
});
