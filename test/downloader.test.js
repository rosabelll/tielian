'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DownloadManager, formatSelector, friendlyError, parseProgressLine, parseCookieArgs, detectRiskControl, RISK_COOLDOWN_MS } = require('../src/downloader');
const { parseLink } = require('../src/link-parser');

function waitFor(manager, predicate, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const check = (tasks) => {
      if (predicate(tasks)) {
        cleanup();
        resolve(tasks);
      }
    };
    const onUpdate = (tasks) => check(tasks);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('waitFor timeout; tasks=' + JSON.stringify(manager.snapshot().map((t) => ({ status: t.status, progress: t.progress, error: t.error })))));
    }, timeout);
    const cleanup = () => {
      clearTimeout(timer);
      manager.off('update', onUpdate);
    };
    manager.on('update', onUpdate);
    check(manager.snapshot());
  });
}

test('格式选择器与 Cookie 参数', () => {
  assert.equal(formatSelector('1080p'), 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best');
  assert.equal(formatSelector('720p'), 'bestvideo[height<=720]+bestaudio/best[height<=720]/best');
  assert.equal(formatSelector('480p'), 'bestvideo[height<=480]+bestaudio/best[height<=480]/best');
  assert.equal(formatSelector('best'), 'bestvideo+bestaudio/best');
  assert.deepEqual(parseCookieArgs({ cookiesMode: 'none' }), []);
  assert.deepEqual(parseCookieArgs({ cookiesMode: 'edge' }), ['--cookies-from-browser', 'edge']);
  assert.deepEqual(parseCookieArgs({ cookiesMode: 'file', cookieFile: 'C:\\nonexistent\\cookies.txt' }), []);
});

test('解析下载进度模板并转换成友好错误', () => {
  const parsed = parseProgressLine('WB_PROGRESS| 42.5%| 2.30MiB/s|00:15|12345|67890');
  assert.equal(parsed.percent, 42.5);
  assert.equal(parsed.speedText, '2.30MiB/s');
  assert.equal(parsed.etaText, '00:15');
  assert.equal(parsed.downloadedBytes, 12345);
  assert.equal(parsed.totalBytes, 67890);
  assert.equal(parseProgressLine('random line'), null);
  assert.match(friendlyError('ERROR: Requested format is not available'), /清晰度不可用/);
  assert.match(friendlyError('ERROR: Sign in to confirm you are not a bot'), /登录/);
  assert.match(friendlyError('ERROR: Unsupported URL'), /暂不支持/);
  assert.match(friendlyError('ERROR: Video unavailable'), /不可用/);
  assert.match(friendlyError('ERROR: Unable to connect to proxy'), /网络连接失败/);
  assert.match(friendlyError('ERROR: HTTP Error 403: Forbidden'), /拒绝了请求/);

  const copyError = 'ERROR: Could not copy Chrome cookie database. See  https://github.com/yt-dlp/yt-dlp/issues/7271  for more info';
  assert.match(friendlyError(copyError, { cookiesMode: 'chrome' }), /读取 Chrome 登录态失败.*完全退出 Chrome/);
  assert.match(friendlyError(copyError, { cookiesMode: 'edge' }), /读取 Edge 登录态失败/);
  assert.match(friendlyError('ERROR: Failed to decrypt with DPAPI', { cookiesMode: 'chrome' }), /无法解密 Chrome 的 Cookie/);
  assert.match(friendlyError('ERROR: could not find chrome cookies database in "C:\\x"', { cookiesMode: 'chrome' }), /找不到 Chrome 的 Cookie 数据库/);
});

test('链接识别后再交给下载内核', async () => {
  const parsed = parseLink('https://www.bilibili.com/video/BV1EsUozAE2E');
  assert.equal(parsed.id, 'BV1EsUozAE2E');
});

test('下载管理：解析、队列、暂停继续、错误重试信息与状态持久化', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-test-'));
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const logFile = path.join(tmp, 'fake.log');
  const stateDir = path.join(tmp, 'fake-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const stateFile = path.join(tmp, 'tasks.json');

  const prevLog = process.env.FAKE_YTDLP_LOG;
  const prevState = process.env.FAKE_STATE_DIR;
  process.env.FAKE_YTDLP_LOG = logFile;
  process.env.FAKE_STATE_DIR = stateDir;
  t.after(async () => {
    if (prevLog === undefined) delete process.env.FAKE_YTDLP_LOG; else process.env.FAKE_YTDLP_LOG = prevLog;
    if (prevState === undefined) delete process.env.FAKE_STATE_DIR; else process.env.FAKE_STATE_DIR = prevState;
    // 子进程刚退出时偶尔仍占用目录：重试几次再放弃，避免在系统临时目录留下空目录。
    for (let i = 0; i < 4; i += 1) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    }
  });

  let settings = {
    downloadDir: downloads,
    quality: '1080p',
    cookiesMode: 'edge',
    cookieFile: '',
  };
  const fakeBilibiliResolve = async (url) => {
    if (url.includes('BVfail')) return { ok: false, error: 'Video unavailable' };
    const id = url.includes('BVpause') ? 'BVpause' : 'BV1test';
    return {
      ok: true,
      title: '测试视频：公开内容',
      uploader: '测试UP主',
      duration: 86.285,
      thumbnail: 'https://example.com/thumb.jpg',
      id,
      info: {
        _type: 'video',
        id,
        title: '测试视频：公开内容',
        formats: [{ format_id: 'v', url: 'https://example.com/v.mp4', ext: 'mp4' }],
      },
    };
  };
  const manager = new DownloadManager({
    binDir: tmp,
    downloaderPath: process.execPath,
    prefixArgs: [path.join(__dirname, 'fixtures', 'fake-yt-dlp.js')],
    stateFile,
    getSettings: () => settings,
    resolvers: { bilibili: fakeBilibiliResolve },
  });

  // 1. 解析预览
  const info = await manager.inspect('【分享】 https://www.bilibili.com/video/BV1test');
  assert.equal(info.ok, true);
  assert.equal(info.info.title, '测试视频：公开内容');
  assert.equal(info.info.uploader, '测试UP主');
  assert.equal(info.info.duration, 86.285);

  // 2. 添加并完成
  const completed = new Promise((resolve) => manager.once('completed', resolve));
  const added = manager.addTask({
    url: 'https://www.bilibili.com/video/BV1test',
    title: info.info.title,
    uploader: info.info.uploader,
    duration: info.info.duration,
    thumbnail: info.info.thumbnail,
  });
  assert.equal(added.ok, true);
  assert.equal(added.task.status, 'downloading');
  const doneTask = await completed;
  assert.equal(doneTask.status, 'done');
  assert.equal(doneTask.progress, 100);
  assert.match(doneTask.filePath, /测试视频/);
  assert.equal(fs.existsSync(doneTask.filePath), true);

  // 检查真实下发给内核的参数
  const invocations = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const downloadCall = invocations.find((args) => !args.includes('--dump-single-json'));
  assert.ok(downloadCall);
  assert.ok(downloadCall.includes('--progress-template'));
  assert.ok(downloadCall.includes('--ffmpeg-location'));
  assert.ok(downloadCall.includes('--cookies-from-browser'));
  assert.equal(downloadCall[downloadCall.indexOf('-f') + 1], 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best');
  assert.equal(downloadCall[downloadCall.indexOf('-P') + 1], downloads);
  assert.ok(downloadCall.includes('--merge-output-format'));
  assert.ok(downloadCall.includes('--load-info-json'));
  assert.ok(downloadCall[downloadCall.indexOf('--load-info-json') + 1].includes('bilibili-'));

  // 3. 暂停与继续
  const pauseAdd = manager.addTask({ url: 'https://www.bilibili.com/video/BVpause', title: '暂停测试' });
  assert.equal(pauseAdd.ok, true);
  const duplicate = manager.addTask({ url: 'https://www.bilibili.com/video/BVpause', title: '暂停测试' });
  assert.equal(duplicate.duplicate, true);
  assert.equal(manager.pauseTask(pauseAdd.task.id).ok, true);
  await waitFor(manager, (tasks) => tasks.find((task) => task.id === pauseAdd.task.id)?.status === 'paused');
  assert.equal(manager.resumeTask(pauseAdd.task.id).ok, true);
  await waitFor(manager, (tasks) => tasks.find((task) => task.id === pauseAdd.task.id)?.status === 'done');
  assert.equal(manager.pauseTask(pauseAdd.task.id).ok, false);

  // 4. 错误任务
  const failAdd = manager.addTask({ url: 'https://www.bilibili.com/video/BVfail', title: '失败测试' });
  assert.equal(failAdd.ok, true);
  await waitFor(manager, (tasks) => tasks.find((task) => task.id === failAdd.task.id)?.status === 'error');
  const failed = manager.snapshot().find((task) => task.id === failAdd.task.id);
  assert.match(failed.error, /视频不可用/);
  assert.match(failed.errorDetail, /Video unavailable/);
  assert.equal(manager.retryTask(failAdd.task.id).ok, true);
  await waitFor(manager, (tasks) => tasks.find((task) => task.id === failAdd.task.id)?.status === 'error');

  // 5. 移除任务
  assert.equal(manager.removeTask(failAdd.task.id).ok, true);
  assert.equal(manager.snapshot().some((task) => task.id === failAdd.task.id), false);
  assert.equal(manager.removeTask('missing-id').ok, false);

  // 6. 设置变更在下一次任务生效
  settings = { ...settings, quality: '720p', cookiesMode: 'none' };
  const nextComplete = new Promise((resolve) => manager.once('completed', resolve));
  const nextAdd = manager.addTask({ url: 'https://www.bilibili.com/video/BV1test', title: '二次下载', allowRecent: true });
  assert.equal(nextAdd.ok, true);
  await nextComplete;
  const calls2 = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line));
  const lastCall = calls2[calls2.length - 1];
  assert.equal(lastCall[lastCall.indexOf('-f') + 1], 'bestvideo[height<=720]+bestaudio/best[height<=720]/best');
  assert.ok(!lastCall.includes('--cookies-from-browser'));
  await new Promise((resolve) => setTimeout(resolve, 420));

  // 7. 重启后从磁盘恢复记录（正在下载的任务会被标记为中断错误）
  manager.shutdown();
  const persisted = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.ok(persisted.tasks.length >= 2);
  const manager2 = new DownloadManager({
    binDir: tmp,
    downloaderPath: process.execPath,
    prefixArgs: [path.join(__dirname, 'fixtures', 'fake-yt-dlp.js')],
    stateFile,
    getSettings: () => settings,
    resolvers: { bilibili: fakeBilibiliResolve },
  });
  const doneRecords = manager2.snapshot().filter((task) => task.status === 'done');
  assert.ok(doneRecords.length >= 2);
});

test('防风控：风控文案识别与队列冷却提示', () => {
  assert.equal(detectRiskControl('{"code":-799,"message":"请求过于频繁，请稍后再试"}'), '请求过于频繁');
  assert.equal(detectRiskControl('{"code":-412,"message":"请求被拦截"}'), '请求被拦截');
  assert.equal(detectRiskControl('{"code":-352,"message":"风控校验失败"}'), '风控校验');
  assert.equal(detectRiskControl('ERROR: HTTP Error 429: Too Many Requests'), '请求过于频繁');
  assert.equal(detectRiskControl('ERROR: HTTP Error 412: Precondition Failed'), '请求被拦截');
  assert.equal(detectRiskControl('抖音要求完成安全验证，请稍后再试。'), '安全验证');
  assert.equal(detectRiskControl('ERROR: Video unavailable'), '');
  assert.match(friendlyError('ERROR: HTTP Error 429: Too Many Requests'), /请求过于频繁/);
  assert.match(friendlyError('ERROR: HTTP Error 412: Precondition Failed'), /拦截/);
  assert.ok(RISK_COOLDOWN_MS >= 60 * 1000);
});

test('防风控：任务间隔等待与命中风控后自动冷却', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-test-pace-'));
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const stateDir = path.join(tmp, 'fake-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const logFile = path.join(tmp, 'fake.log');
  const stateFile = path.join(tmp, 'tasks.json');
  const prevLog = process.env.FAKE_YTDLP_LOG;
  const prevState = process.env.FAKE_STATE_DIR;
  process.env.FAKE_YTDLP_LOG = logFile;
  process.env.FAKE_STATE_DIR = stateDir;
  t.after(async () => {
    if (prevLog === undefined) delete process.env.FAKE_YTDLP_LOG; else process.env.FAKE_YTDLP_LOG = prevLog;
    if (prevState === undefined) delete process.env.FAKE_STATE_DIR; else process.env.FAKE_STATE_DIR = prevState;
    // 子进程刚退出时偶尔仍占用目录：重试几次再放弃，避免在系统临时目录留下空目录。
    for (let i = 0; i < 4; i += 1) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    }
  });

  let settings = {
    downloadDir: downloads,
    quality: '1080p',
    cookiesMode: 'none',
    taskIntervalSec: 0.25,
    riskCooldown: true,
  };
  const resolver = async (url) => {
    if (url.includes('BVrisk')) {
      return { ok: false, error: 'B站提示请求过于频繁（-799），请稍后再试。', risk: true };
    }
    const id = (url.match(/BV[a-zA-Z0-9]+/) || ['BVok'])[0];
    return {
      ok: true,
      title: `节奏测试 ${id}`,
      uploader: '测试UP主',
      duration: 12,
      thumbnail: '',
      id,
      info: { _type: 'video', id, title: `节奏测试 ${id}`, formats: [] },
    };
  };
  const manager = new DownloadManager({
    binDir: tmp,
    downloaderPath: process.execPath,
    prefixArgs: [path.join(__dirname, 'fixtures', 'fake-yt-dlp.js')],
    stateFile,
    getSettings: () => settings,
    resolvers: { bilibili: resolver },
  });
  t.after(() => manager.shutdown());

  const first = manager.addTask({ url: 'https://www.bilibili.com/video/BVokA', title: '甲' });
  const second = manager.addTask({ url: 'https://www.bilibili.com/video/BVokB', title: '乙' });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.task.status, 'queued');
  const afterFirst = await waitFor(manager, (tasks) => tasks.find((task) => task.id === first.task.id)?.status === 'done');
  const firstDoneAt = afterFirst.find((task) => task.id === first.task.id).finishedAt;
  await waitFor(manager, (tasks) => ['downloading', 'done', 'merging'].includes(tasks.find((task) => task.id === second.task.id)?.status));
  const gap = Date.now() - firstDoneAt;
  assert.ok(gap >= 180, `任务间隔没有生效：${gap}ms`);
  await waitFor(manager, (tasks) => tasks.find((task) => task.id === second.task.id)?.status === 'done');

  const riskTask = manager.addTask({ url: 'https://www.bilibili.com/video/BVrisk', title: '风控测试' });
  const queuedTask = manager.addTask({ url: 'https://www.bilibili.com/video/BVokC', title: '风控后的任务' });
  assert.equal(riskTask.ok, true);
  assert.equal(queuedTask.ok, true);
  const failedList = await waitFor(manager, (tasks) => tasks.find((task) => task.id === riskTask.task.id)?.status === 'error');
  const riskFailed = failedList.find((task) => task.id === riskTask.task.id);
  assert.match(riskFailed.error, /风控/);
  assert.match(riskFailed.error, /5 分钟/);
  const queue = manager.queueState();
  assert.ok(queue.cooldownUntil > Date.now(), '应进入冷却状态');
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(manager.snapshot().find((task) => task.id === queuedTask.task.id).status, 'queued');

  assert.equal(manager.clearCooldown().ok, true);
  await waitFor(manager, (tasks) => tasks.find((task) => task.id === queuedTask.task.id)?.status === 'done', 8000);
  assert.equal(manager.queueState().cooldownUntil, 0);

  // 关闭冷却选项后仅提示错误，不暂停队列
  settings = { ...settings, riskCooldown: false, taskIntervalSec: 0 };
  const offRisk = manager.addTask({ url: 'https://www.bilibili.com/video/BVriskOff', title: '关闭冷却' });
  await waitFor(manager, (tasks) => tasks.find((task) => task.id === offRisk.task.id)?.status === 'error');
  assert.equal(manager.queueState().cooldownUntil, 0);
  assert.match(manager.snapshot().find((task) => task.id === offRisk.task.id).error, /频繁/);
});

test('无效链接不进入队列', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-test-invalid-'));
  try {
    const manager = new DownloadManager({
      binDir: tmp,
      downloaderPath: process.execPath,
      prefixArgs: [path.join(__dirname, 'fixtures', 'fake-yt-dlp.js')],
      stateFile: path.join(tmp, 'tasks.json'),
      getSettings: () => ({ downloadDir: path.join(tmp, 'downloads'), quality: '1080p', cookiesMode: 'none' }),
    });
    const result = manager.addTask({ url: 'https://www.youtube.com/watch?v=abc' });
    assert.equal(result.ok, false);
    assert.equal(manager.snapshot().length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
