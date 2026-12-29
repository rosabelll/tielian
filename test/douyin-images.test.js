'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DownloadManager, sanitizeFileStem, imageFolderBase, uniquePath, mediaExtFor } = require('../src/downloader');

const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const WEBP_BYTES = Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 \x06\x00\x00\x00\x01\x02\x03\x04\x05\x06');
const MP3_BYTES = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', 'binary');

const NOTE_URL = 'https://www.douyin.com/note/7431266008815910153';
const NOTE_ID = '7431266008815910153';

function startMediaServer(routes) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    const route = routes[req.url];
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(route.status || 200, {
      'Content-Type': route.type || 'application/octet-stream',
      'Content-Length': route.body.length,
    });
    res.end(route.body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}`, requests });
    });
  });
}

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
      reject(new Error('waitFor timeout; tasks=' + JSON.stringify(manager.snapshot().map((t) => ({ status: t.status, progress: t.progress, error: t.error, note: t.note })))));
    }, timeout);
    const cleanup = () => {
      clearTimeout(timer);
      manager.off('update', onUpdate);
    };
    manager.on('update', onUpdate);
    check(manager.snapshot());
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeManager(t, resolver) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-images-'));
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const stateFile = path.join(tmp, 'tasks.json');
  const settings = { downloadDir: downloads, quality: '1080p', cookiesMode: 'none', cookieFile: '' };
  const manager = new DownloadManager({
    binDir: tmp,
    stateFile,
    getSettings: () => settings,
    resolvers: { douyin: resolver },
    imageRetryDelayMs: 10,
  });
  t.after(async () => {
    manager.shutdown();
    for (let i = 0; i < 6; i += 1) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
        return;
      } catch {
        await sleep(80);
      }
    }
  });
  return { manager, downloads, tmp };
}

function imageResult(base, overrides = {}) {
  return {
    ok: true,
    kind: 'images',
    id: NOTE_ID,
    title: '摄影图文：三十张作品/测试',
    uploader: '摄影作者',
    thumbnail: '',
    duration: 0,
    httpHeaders: { 'User-Agent': 'test-ua' },
    images: [
      { urls: [`${base}/img1.jpg`, 'https://cdn.example.invalid/never.jpg'] },
      { urls: [`${base}/img2.webp`] },
      { urls: [`${base}/img3.jpg`] },
    ],
    music: { urls: [`${base}/bgm.mp3`], title: '原声', author: '摄影作者' },
    info: {
      _type: 'images',
      http_headers: { 'User-Agent': 'test-ua' },
      description: '三十张摄影作品换你一个关注\n第二行 #摄影',
    },
    ...overrides,
  };
}

test('图文文件名清洗与扩展名判定', () => {
  assert.equal(sanitizeFileStem('  摄影：作品/测试*a?b"c<d>e|f  '), '摄影：作品 测试 a b c d e f');
  assert.equal(sanitizeFileStem('结尾有点...  '), '结尾有点');
  assert.equal(sanitizeFileStem('x'.repeat(80), 50).length, 50);
  const longBase = imageFolderBase('长'.repeat(80), NOTE_ID);
  assert.equal(longBase, `${'长'.repeat(50)} [${NOTE_ID}]`);
  assert.equal(imageFolderBase('', NOTE_ID), `抖音图文 [${NOTE_ID}]`);
  assert.equal(mediaExtFor('image', 'image/jpeg', 'https://x/y.webp'), 'jpg');
  assert.equal(mediaExtFor('image', 'image/webp', 'https://x/y'), 'webp');
  assert.equal(mediaExtFor('audio', 'audio/mpeg', 'https://x/y'), 'mp3');
  assert.equal(mediaExtFor('audio', '', 'https://x/y.mp3?sign=1'), 'mp3');
  assert.equal(mediaExtFor('image', '', 'https://x/y.webp?sign=1'), 'webp');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-unique-'));
  try {
    assert.equal(uniquePath(dir, '标题 [id]'), path.join(dir, '标题 [id]'));
    fs.mkdirSync(path.join(dir, '标题 [id]'));
    assert.equal(uniquePath(dir, '标题 [id]'), path.join(dir, '标题 [id] (2)'));
    fs.mkdirSync(path.join(dir, '标题 [id] (2)'));
    assert.equal(uniquePath(dir, '标题 [id]'), path.join(dir, '标题 [id] (3)'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('图文任务：保存图片、音乐与文案到文件夹，并在重名时追加序号', async (t) => {
  const { server, base, requests } = await startMediaServer({
    '/img1.jpg': { type: 'image/jpeg', body: JPG_BYTES },
    '/img2.webp': { type: 'image/webp', body: WEBP_BYTES },
    '/img3.jpg': { type: 'image/jpeg', body: JPG_BYTES },
    '/bgm.mp3': { type: 'audio/mpeg', body: MP3_BYTES },
  });
  t.after(() => server.close());

  const { manager, downloads } = makeManager(t, async () => imageResult(base));

  const added = await manager.addFromLink({ url: NOTE_URL, title: '待解析图文' });
  assert.equal(added.ok, true);
  assert.equal(added.added, 1);

  const doneTasks = await waitFor(manager, (tasks) => tasks.find((task) => task.id === added.task.id)?.status === 'done');
  const task = doneTasks.find((item) => item.id === added.task.id);
  assert.equal(task.kind, 'images');
  assert.equal(task.progress, 100);
  assert.equal(task.error, '');
  assert.equal(task.note, '');
  assert.equal(task.filePath, path.join(downloads, `摄影图文：三十张作品 测试 [${NOTE_ID}]`));
  assert.ok(fs.existsSync(task.filePath) && fs.statSync(task.filePath).isDirectory());

  const files = fs.readdirSync(task.filePath).sort();
  assert.deepEqual(files, ['01.jpg', '02.webp', '03.jpg', '文案.txt', '音乐.mp3'].sort());
  assert.deepEqual(fs.readFileSync(path.join(task.filePath, '01.jpg')), JPG_BYTES);
  assert.deepEqual(fs.readFileSync(path.join(task.filePath, '02.webp')), WEBP_BYTES);
  assert.deepEqual(fs.readFileSync(path.join(task.filePath, '音乐.mp3')), MP3_BYTES);
  assert.ok(fs.readFileSync(path.join(task.filePath, '03.jpg')).equals(JPG_BYTES));

  const copy = fs.readFileSync(path.join(task.filePath, '文案.txt'), 'utf8');
  assert.match(copy, /标题：摄影图文：三十张作品\/测试/);
  assert.match(copy, /作者：摄影作者/);
  assert.match(copy, new RegExp(`链接：https://www\\.douyin\\.com/note/${NOTE_ID}`));
  assert.match(copy, /三十张摄影作品换你一个关注/);

  // 媒体请求只带解析结果给的 UA，不带 Referer
  assert.equal(requests.length, 4);
  for (const request of requests) {
    assert.equal(request.headers['user-agent'], 'test-ua');
    assert.equal(request.headers.referer, undefined);
  }
  // 没有留下 .part 临时目录
  assert.equal(fs.readdirSync(downloads).filter((name) => name.endsWith('.part')).length, 0);

  // 再次下载同一链接（允许近期重复）→ 新建 (2) 文件夹，不覆盖原文件夹
  const again = await manager.addFromLink({ url: NOTE_URL, title: '待解析图文', allowRecent: true });
  assert.equal(again.ok, true);
  const againDone = await waitFor(manager, (tasks) => tasks.find((item) => item.id === again.task.id)?.status === 'done');
  const second = againDone.find((item) => item.id === again.task.id);
  assert.equal(second.filePath, path.join(downloads, `摄影图文：三十张作品 测试 [${NOTE_ID}] (2)`));
  assert.ok(fs.existsSync(path.join(second.filePath, '01.jpg')));
});

test('图文任务：第 2 张图片失败时任务报错且不留半成品；修正后可重试成功', async (t) => {
  const { server, base } = await startMediaServer({
    '/img1.jpg': { type: 'image/jpeg', body: JPG_BYTES },
    '/img2.webp': { type: 'image/webp', body: WEBP_BYTES },
    '/img3.jpg': { type: 'image/jpeg', body: JPG_BYTES },
    '/bgm.mp3': { type: 'audio/mpeg', body: MP3_BYTES },
  });
  t.after(() => server.close());

  let broken = true;
  const { manager, downloads } = makeManager(t, async () => {
    const result = imageResult(base);
    if (broken) result.images[1].urls = [`${base}/missing.webp`];
    return result;
  });

  const added = await manager.addFromLink({ url: NOTE_URL, title: '待解析图文' });
  const failedTasks = await waitFor(manager, (tasks) => tasks.find((task) => task.id === added.task.id)?.status === 'error');
  const failed = failedTasks.find((task) => task.id === added.task.id);
  assert.match(failed.error, /第 2\/3 张图片下载失败（HTTP 404）/);
  assert.ok(failed.progress < 100);
  assert.equal(failed.filePath, '');
  // 失败后不留下正式文件夹、.part 临时目录或任务外的残留文件
  assert.deepEqual(fs.readdirSync(downloads), []);

  broken = false;
  manager.retryTask(added.task.id);
  const retried = await waitFor(manager, (tasks) => tasks.find((task) => task.id === added.task.id)?.status === 'done');
  const task = retried.find((item) => item.id === added.task.id);
  assert.equal(task.error, '');
  assert.equal(fs.readdirSync(task.filePath).filter((name) => name === '02.webp').length, 1);
  assert.match(task.filePath, /摄影图文：三十张作品 测试 \[7431266008815910153\]$/);
});

test('图文任务：背景音乐下载失败不丢图片，完成状态标注「音乐未能保存」', async (t) => {
  const { server, base } = await startMediaServer({
    '/img1.jpg': { type: 'image/jpeg', body: JPG_BYTES },
    '/img2.webp': { type: 'image/webp', body: WEBP_BYTES },
    '/img3.jpg': { type: 'image/jpeg', body: JPG_BYTES },
  });
  t.after(() => server.close());

  const { manager, downloads } = makeManager(t, async () => imageResult(base, { title: '只有图片的图文' }));
  const added = await manager.addFromLink({ url: NOTE_URL, title: '待解析图文' });
  const doneTasks = await waitFor(manager, (tasks) => tasks.find((task) => task.id === added.task.id)?.status === 'done');
  const task = doneTasks.find((item) => item.id === added.task.id);

  assert.equal(task.note, '音乐未能保存');
  assert.match(task.errorDetail, /音乐未能保存/);
  assert.equal(task.filePath, path.join(downloads, `只有图片的图文 [${NOTE_ID}]`));
  const files = fs.readdirSync(task.filePath).sort();
  assert.deepEqual(files, ['01.jpg', '02.webp', '03.jpg', '文案.txt'].sort());
  const copy = fs.readFileSync(path.join(task.filePath, '文案.txt'), 'utf8');
  assert.match(copy, /背景音乐未能保存/);
});
