'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DownloadManager, imageFolderBase, taskWebUrl, mediaExtFor } = require('../src/downloader');

const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const WEBP_BYTES = Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 \x06\x00\x00\x00\x01\x02\x03\x04\x05\x06');
const MP4_BYTES = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
const M4A_BYTES = Buffer.from('00000018667479704d344120000000004d34412069736f6d', 'hex');

const NOTE_ID = '66f0a1b2c3d4e5f6a7b8c9d0';
const NOTE_URL = `https://www.xiaohongshu.com/explore/${NOTE_ID}?xsec_token=TOKEN&xsec_source=pc_share`;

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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-xhs-images-'));
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const stateFile = path.join(tmp, 'tasks.json');
  const settings = { downloadDir: downloads, quality: '1080p', cookiesMode: 'none', cookieFile: '' };
  const manager = new DownloadManager({
    binDir: tmp,
    stateFile,
    getSettings: () => settings,
    resolvers: { xiaohongshu: resolver },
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
  return { manager, downloads };
}

function imageResult(base, overrides = {}) {
  return {
    ok: true,
    kind: 'images',
    id: NOTE_ID,
    title: '秋日 Citywalk：路线/推荐',
    uploader: '小鹿',
    thumbnail: '',
    duration: 0,
    folderLabel: '小红书图文',
    httpHeaders: { 'User-Agent': 'xhs-ua', Referer: 'https://www.xiaohongshu.com/' },
    images: [
      { urls: [`${base}/img1.jpg`] },
      { urls: [`${base}/img2.webp`], liveUrls: [`${base}/live2.mp4`] },
    ],
    music: { urls: [`${base}/bgm.m4a`], title: '配乐', author: '歌手' },
    info: {
      _type: 'images',
      http_headers: { 'User-Agent': 'xhs-ua', Referer: 'https://www.xiaohongshu.com/' },
      description: '周末去处\n#citywalk',
      webpage_url: `https://www.xiaohongshu.com/explore/${NOTE_ID}`,
    },
    ...overrides,
  };
}

test('小红书图文命名与扩展名判定：文件夹兜底名、文案链接与实况视频扩展名', () => {
  assert.equal(imageFolderBase('', NOTE_ID, '小红书图文'), `小红书图文 [${NOTE_ID}]`);
  assert.equal(imageFolderBase('  ', NOTE_ID, '小红书图文'), `小红书图文 [${NOTE_ID}]`);
  assert.equal(imageFolderBase('秋日 Citywalk', NOTE_ID, '小红书图文'), `秋日 Citywalk [${NOTE_ID}]`);
  assert.equal(imageFolderBase('', NOTE_ID), `抖音图文 [${NOTE_ID}]`);
  assert.equal(taskWebUrl('xiaohongshu', NOTE_ID), `https://www.xiaohongshu.com/explore/${NOTE_ID}`);
  assert.equal(taskWebUrl('douyin', '7431266008815910153'), 'https://www.douyin.com/note/7431266008815910153');
  assert.equal(taskWebUrl('bilibili', 'BV1xx'), '');
  assert.equal(taskWebUrl('xiaohongshu', ''), '');
  assert.equal(mediaExtFor('video', 'video/mp4', 'https://x/y'), 'mp4');
  assert.equal(mediaExtFor('video', 'video/quicktime', 'https://x/y'), 'mov');
  assert.equal(mediaExtFor('video', '', 'https://x/y.mov?sign=1'), 'mov');
  assert.equal(mediaExtFor('video', '', 'https://x/y'), 'mp4');
});

test('小红书图文任务：保存图片、实况动图、音乐与文案到文件夹', async (t) => {
  const { server, base, requests } = await startMediaServer({
    '/img1.jpg': { type: 'image/jpeg', body: JPG_BYTES },
    '/img2.webp': { type: 'image/webp', body: WEBP_BYTES },
    '/live2.mp4': { type: 'video/mp4', body: MP4_BYTES },
    '/bgm.m4a': { type: 'audio/mp4', body: M4A_BYTES },
  });
  t.after(() => server.close());

  const { manager, downloads } = makeManager(t, async () => imageResult(base));

  const added = await manager.addFromLink({ url: NOTE_URL, title: '待解析图文' });
  assert.equal(added.ok, true);
  assert.equal(added.added, 1);

  const doneTasks = await waitFor(manager, (tasks) => tasks.find((task) => task.id === added.task.id)?.status === 'done');
  const task = doneTasks.find((item) => item.id === added.task.id);
  assert.equal(task.kind, 'images');
  assert.equal(task.platform, 'xiaohongshu');
  assert.equal(task.progress, 100);
  assert.equal(task.error, '');
  assert.equal(task.note, '');
  assert.equal(task.filePath, path.join(downloads, `秋日 Citywalk：路线 推荐 [${NOTE_ID}]`));
  assert.ok(fs.existsSync(task.filePath) && fs.statSync(task.filePath).isDirectory());

  const files = fs.readdirSync(task.filePath).sort();
  assert.deepEqual(files, ['01.jpg', '02.webp', '02_live.mp4', '文案.txt', '音乐.m4a'].sort());
  assert.deepEqual(fs.readFileSync(path.join(task.filePath, '01.jpg')), JPG_BYTES);
  assert.deepEqual(fs.readFileSync(path.join(task.filePath, '02.webp')), WEBP_BYTES);
  assert.deepEqual(fs.readFileSync(path.join(task.filePath, '02_live.mp4')), MP4_BYTES);
  assert.deepEqual(fs.readFileSync(path.join(task.filePath, '音乐.m4a')), M4A_BYTES);

  const copy = fs.readFileSync(path.join(task.filePath, '文案.txt'), 'utf8');
  assert.match(copy, /标题：秋日 Citywalk：路线\/推荐/);
  assert.match(copy, /作者：小鹿/);
  assert.match(copy, new RegExp(`链接：https://www\\.xiaohongshu\\.com/explore/${NOTE_ID}`));
  assert.match(copy, /周末去处/);
  assert.doesNotMatch(copy, /未能保存/);

  // 图片 / 实况 / 音乐都按解析结果的请求头（UA + 小红书 Referer）请求
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map((item) => item.url).sort(), ['/bgm.m4a', '/img1.jpg', '/img2.webp', '/live2.mp4']);
  for (const request of requests) {
    assert.equal(request.headers['user-agent'], 'xhs-ua');
    assert.equal(request.headers.referer, 'https://www.xiaohongshu.com/');
  }
  // 没有留下 .part 临时目录
  assert.equal(fs.readdirSync(downloads).filter((name) => name.endsWith('.part')).length, 0);
});

test('小红书图文任务：实况动图与音乐失败不丢图片，完成状态标注提示', async (t) => {
  const { server, base } = await startMediaServer({
    '/img1.jpg': { type: 'image/jpeg', body: JPG_BYTES },
  });
  t.after(() => server.close());

  const { manager, downloads } = makeManager(t, async () => imageResult(base, {
    title: '',
    images: [{ urls: [`${base}/img1.jpg`], liveUrls: [`${base}/live-missing.mp4`] }],
    music: { urls: [`${base}/bgm-missing.m4a`] },
  }));

  const added = await manager.addFromLink({ url: NOTE_URL, title: '只有静帧的图文' });
  const doneTasks = await waitFor(manager, (tasks) => tasks.find((task) => task.id === added.task.id)?.status === 'done');
  const task = doneTasks.find((item) => item.id === added.task.id);

  assert.equal(task.note, '1 段实况动图未能保存，音乐未能保存');
  assert.match(task.errorDetail, /音乐未能保存/);
  assert.equal(task.filePath, path.join(downloads, `只有静帧的图文 [${NOTE_ID}]`));
  const files = fs.readdirSync(task.filePath).sort();
  assert.deepEqual(files, ['01.jpg', '文案.txt']);
  const copy = fs.readFileSync(path.join(task.filePath, '文案.txt'), 'utf8');
  assert.match(copy, /有 1 段实况动图未能保存，已保留静帧图片/);
  assert.match(copy, /背景音乐未能保存/);
  assert.equal(fs.readdirSync(downloads).filter((name) => name.endsWith('.part')).length, 0);
});
