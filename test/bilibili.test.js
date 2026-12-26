'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  bilibiliTargetFromUrl,
  cookieHeaderFromFile,
  streamUrls,
  chooseVideoStream,
  chooseAudioStream,
  pickFastestUrl,
  buildBilibiliInfo,
  resolveBilibiliVideo,
} = require('../src/bilibili');
const { DownloadManager } = require('../src/downloader');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async json() { return body; },
    async text() { return JSON.stringify(body); },
  };
}

function streamResponse(status = 206) {
  let sent = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader() {
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: new Uint8Array(32768) };
          },
          async cancel() {},
        };
      },
    },
    async arrayBuffer() { return new Uint8Array(32768).buffer; },
  };
}

test('识别 B站 链接中的 BV/av 号与分P', () => {
  assert.deepEqual(
    bilibiliTargetFromUrl('https://www.bilibili.com/video/BV1cPCizbEAR/?share_source=copy_web'),
    { bvid: 'BV1cPCizbEAR', aid: '', page: 1 }
  );
  const p3 = bilibiliTargetFromUrl('看看这个 https://www.bilibili.com/video/BV1cPCizbEAR?p=3&t=12');
  assert.equal(p3.bvid, 'BV1cPCizbEAR');
  assert.equal(p3.page, 3);
  const av = bilibiliTargetFromUrl('https://www.bilibili.com/video/av170001');
  assert.equal(av.aid, '170001');
  assert.equal(bilibiliTargetFromUrl('https://example.com/video/BV1xx'), null);
});

test('从 cookies 文件只提取 B站 域名的 Cookie', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-bili-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const file = path.join(dir, 'bilibili.txt');
  fs.writeFileSync(file, [
    '# Netscape HTTP Cookie File',
    '#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t1800000000\tSESSDATA\tabc%2C1',
    '.bilibili.com\tTRUE\t/\tFALSE\t0\tbili_jct\ttoken',
    '.douyin.com\tTRUE\t/\tTRUE\t1800000000\tsessionid\tzzz',
    '',
  ].join('\n'));
  const header = cookieHeaderFromFile(file);
  assert.equal(header, 'SESSDATA=abc%2C1; bili_jct=token');
  assert.equal(cookieHeaderFromFile(''), '');
  assert.equal(cookieHeaderFromFile(path.join(dir, 'missing.txt')), '');
});

test('流地址收集包含主地址与全部备用 CDN', () => {
  const urls = streamUrls({
    baseUrl: 'https://pcdn.example:4483/a.m4s',
    backup_url: ['https://upos-a.bilivideo.com/a.m4s', 'https://upos-b.bilivideo.com/a.m4s', 'https://pcdn.example:4483/a.m4s'],
  });
  assert.deepEqual(urls, [
    'https://pcdn.example:4483/a.m4s',
    'https://upos-a.bilivideo.com/a.m4s',
    'https://upos-b.bilivideo.com/a.m4s',
  ]);
});

test('视频流选择：按清晰度上限并优先 avc1', () => {
  const videos = [
    { id: 120, width: 3840, height: 2160, codecs: 'avc1.640033', bandwidth: 9000, baseUrl: 'https://a/4k' },
    { id: 80, width: 1920, height: 1080, codecs: 'av01.0.08M.08', bandwidth: 3000, baseUrl: 'https://a/1080-av1' },
    { id: 80, width: 1920, height: 1080, codecs: 'avc1.640033', bandwidth: 2500, baseUrl: 'https://a/1080-avc' },
    { id: 64, width: 1280, height: 720, codecs: 'avc1.640033', bandwidth: 1200, baseUrl: 'https://a/720' },
    { id: 32, width: 640, height: 480, codecs: 'avc1.640033', bandwidth: 600, baseUrl: 'https://a/480' },
  ];
  assert.equal(chooseVideoStream(videos, '1080p').baseUrl, 'https://a/1080-avc');
  assert.equal(chooseVideoStream(videos, '720p').baseUrl, 'https://a/720');
  assert.equal(chooseVideoStream(videos, '480p').baseUrl, 'https://a/480');
  assert.equal(chooseVideoStream(videos, 'best').baseUrl, 'https://a/4k');
  // 全部超出上限时回退到列表里最高可用，而不是返回 empty
  assert.equal(chooseVideoStream(videos.slice(0, 1), '480p').baseUrl, 'https://a/4k');
  assert.equal(chooseVideoStream([], '1080p'), null);
});

test('音频流选择：优先 mp4a 且带宽最高', () => {
  const audios = [
    { id: 30216, bandwidth: 65000, codecs: 'mp4a.40.5', baseUrl: 'https://a/low' },
    { id: 30280, bandwidth: 190000, codecs: 'mp4a.40.2', baseUrl: 'https://a/high' },
    { id: 30232, bandwidth: 120000, codecs: 'mp4a.40.2', baseUrl: 'https://a/mid' },
  ];
  assert.equal(chooseAudioStream(audios).baseUrl, 'https://a/high');
  assert.equal(chooseAudioStream([]), null);
});

test('多 CDN 测速选择最先响应的地址，全部失败回退首个候选', async () => {
  const attempts = [];
  const fetchImpl = (url) => {
    attempts.push(url);
    if (url.includes('pcdn')) return new Promise(() => {}); // 一直挂起，直到超时
    if (url.includes('backup-b')) return Promise.resolve(streamResponse(206));
    return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 20));
  };
  const picked = await pickFastestUrl(
    ['https://pcdn.example/a', 'https://backup-a.example/a', 'https://backup-b.example/a'],
    { headers: { Referer: 'https://www.bilibili.com/' }, timeoutMs: 80, fetchImpl }
  );
  assert.equal(picked, 'https://backup-b.example/a');
  assert.equal(attempts.length, 3, '所有候选应并发探测');

  const fallback = await pickFastestUrl(
    ['https://first.example/a', 'https://second.example/a'],
    { timeoutMs: 30, fetchImpl: () => Promise.reject(new Error('down')) }
  );
  assert.equal(fallback, 'https://first.example/a');
  assert.equal(await pickFastestUrl([], { fetchImpl }), '');
});

test('构建 B站 下载信息：视频/音频双流与请求头', () => {
  const data = {
    bvid: 'BV1cPCizbEAR',
    aid: 117755705628636,
    title: '咬人猫跳舞',
    desc: '简介',
    pic: 'https://i0.hdslb.com/cover.jpg',
    duration: 238,
    owner: { mid: 123, name: '大曼波_-' },
    pages: [{ cid: 1, page: 1, part: '正片', duration: 238 }],
  };
  const built = buildBilibiliInfo({
    data,
    pageInfo: data.pages[0],
    videoStream: { id: 80, width: 1440, height: 1080, codecs: 'avc1.640033', bandwidth: 99878, frameRate: '30', baseUrl: 'https://v' },
    videoUrl: 'https://upos.bilivideo.com/v.m4s',
    audioStream: { id: 30280, codecs: 'mp4a.40.2', bandwidth: 124147, baseUrl: 'https://a' },
    audioUrl: 'https://upos.bilivideo.com/a.m4s',
    quality: '1080p',
  });
  assert.equal(built.title, '咬人猫跳舞');
  assert.equal(built.uploader, '大曼波_-');
  assert.equal(built.duration, 238);
  const { info } = built;
  assert.equal(info.formats.length, 2);
  const [video, audio] = info.formats;
  assert.equal(video.height, 1080);
  assert.equal(video.vcodec, 'avc1.640033');
  assert.equal(video.acodec, 'none');
  assert.equal(audio.vcodec, 'none');
  assert.equal(audio.acodec, 'mp4a.40.2');
  assert.equal(audio.ext, 'm4a');
  assert.equal(video.http_headers.Referer, 'https://www.bilibili.com/');
  assert.match(video.http_headers['User-Agent'], /Chrome/);

  // 多分P标题带 P 序号与分P名
  const multi = buildBilibiliInfo({
    data: { ...data, pages: [{ cid: 1, page: 1, part: '上', duration: 100 }, { cid: 2, page: 2, part: '下', duration: 110 }] },
    pageInfo: { cid: 2, page: 2, part: '下', duration: 110 },
    videoStream: { id: 64, width: 1280, height: 720, codecs: 'avc1.640033', bandwidth: 80000, baseUrl: 'https://v' },
    videoUrl: 'https://upos/v.m4s',
    audioStream: { id: 30232, codecs: 'mp4a.40.2', bandwidth: 80000, baseUrl: 'https://a' },
    audioUrl: 'https://upos/a.m4s',
    quality: '720p',
  });
  assert.equal(multi.title, '咬人猫跳舞 P2 下');
  assert.equal(multi.id, 'BV1cPCizbEAR_p2');
  assert.ok(multi.info.webpage_url.endsWith('?p=2'));
  assert.equal(buildBilibiliInfo({ data, pageInfo: data.pages[0], videoStream: null, videoUrl: '', quality: '1080p' }), null);
});

test('B站解析全流程：跳过挂起的 PCDN 节点，选用官方备用 CDN', async () => {
  const viewBody = {
    code: 0,
    data: {
      bvid: 'BV1cPCizbEAR',
      aid: 117755705628636,
      title: '测试视频',
      desc: '',
      pic: 'https://i0.hdslb.com/cover.jpg',
      duration: 100,
      owner: { mid: 1, name: 'UP主' },
      pages: [{ cid: 44306925722, page: 1, part: '正片', duration: 100 }],
    },
  };
  const playBody = {
    code: 0,
    data: {
      quality: 80,
      dash: {
        video: [
          {
            id: 80, width: 1920, height: 1080, codecs: 'avc1.640033', bandwidth: 2000000, frameRate: '30',
            baseUrl: 'https://pcdn.mountaintoys.example:4483/v.m4s',
            backupUrl: ['https://upos-sz-mirrorcos.bilivideo.com/v.m4s', 'https://upos-sz-mirrorali.bilivideo.com/v.m4s'],
          },
        ],
        audio: [
          {
            id: 30280, codecs: 'mp4a.40.2', bandwidth: 124147,
            baseUrl: 'https://pcdn.mountaintoys.example:4483/a.m4s',
            backupUrl: ['https://upos-sz-mirrorcos.bilivideo.com/a.m4s'],
          },
        ],
      },
    },
  };
  const fetched = [];
  const fetchImpl = (url, opts = {}) => {
    fetched.push(url);
    if (url.includes('/x/web-interface/view')) return Promise.resolve(jsonResponse(viewBody));
    if (url.includes('/x/player/playurl')) return Promise.resolve(jsonResponse(playBody));
    if (url.includes('pcdn')) return new Promise(() => {}); // PCDN 节点无响应
    if (opts && opts.headers && opts.headers.Range) return Promise.resolve(streamResponse(206));
    return Promise.reject(new Error('unexpected ' + url));
  };
  const t0 = Date.now();
  const resolved = await resolveBilibiliVideo('https://www.bilibili.com/video/BV1cPCizbEAR/', {
    quality: '1080p', cookieFile: '', fetchImpl, probeTimeoutMs: 60,
  });
  assert.equal(resolved.ok, true);
  assert.ok(Date.now() - t0 < 2000, '不应等待挂起的 PCDN 节点超时');
  const [video, audio] = resolved.info.formats;
  assert.equal(new URL(video.url).host, 'upos-sz-mirrorcos.bilivideo.com');
  assert.equal(new URL(audio.url).host, 'upos-sz-mirrorcos.bilivideo.com');
  assert.ok(fetched.some((u) => u.includes('/x/player/playurl') && u.includes('fnval=4048') && u.includes('qn=80')));
});

test('B站解析错误与渐进式 mp4 回退', async () => {
  const notFound = await resolveBilibiliVideo('https://www.bilibili.com/video/BV1bad', {
    fetchImpl: () => Promise.resolve(jsonResponse({ code: -404, message: '啥都木有' })),
  });
  assert.equal(notFound.ok, false);
  assert.match(notFound.error, /不可用|失效|删除/);

  const limited = await resolveBilibiliVideo('https://www.bilibili.com/video/BV1limit', {
    fetchImpl: () => Promise.resolve(jsonResponse({ code: -799, message: '请求过于频繁，请稍后再试' })),
  });
  assert.equal(limited.ok, false);
  assert.equal(limited.risk, true);
  assert.match(limited.error, /请求过于频繁/);

  const badUrl = await resolveBilibiliVideo('https://example.com/whatever', {
    fetchImpl: () => Promise.resolve(jsonResponse({})),
  });
  assert.equal(badUrl.ok, false);

  // durl 回退（没有 dash 的老视频）
  const fetchImpl = (url) => {
    if (url.includes('/x/web-interface/view')) {
      return Promise.resolve(jsonResponse({
        code: 0,
        data: { bvid: 'BV1old', aid: 1, title: '老视频', duration: 60, owner: { mid: 5, name: '老UP' }, pages: [{ cid: 9, page: 1, duration: 60 }] },
      }));
    }
    if (url.includes('/x/player/playurl')) {
      return Promise.resolve(jsonResponse({
        code: 0,
        data: { quality: 32, durl: [{ url: 'https://upos.bilivideo.com/prog.mp4', size: 1234 }] },
      }));
    }
    return Promise.resolve(streamResponse(206));
  };
  const prog = await resolveBilibiliVideo('https://www.bilibili.com/video/BV1old', { quality: '480p', fetchImpl, probeTimeoutMs: 60 });
  assert.equal(prog.ok, true);
  assert.equal(prog.info.formats.length, 1);
  assert.equal(prog.info.formats[0].acodec, 'mp4a');
  assert.equal(prog.info.formats[0].url, 'https://upos.bilivideo.com/prog.mp4');
});

test('B站下载走 --load-info-json 且强制直连（不继承代理）', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-bili-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const manager = new DownloadManager({
    binDir: dir,
    stateFile: path.join(dir, 'tasks.json'),
    getSettings: () => ({ quality: '1080p', cookiesMode: 'account', downloadDir: dir }),
    cookieFileForUrl: () => '',
  });
  const args = manager._buildArgs({ url: 'https://www.bilibili.com/video/BV1xx', quality: '1080p', downloadDir: dir }, path.join(dir, 'bili.json'));
  assert.ok(args.includes('--load-info-json'));
  assert.equal(args[args.indexOf('--load-info-json') + 1], path.join(dir, 'bili.json'));
  assert.ok(args.includes('--proxy'));
  assert.equal(args[args.indexOf('--proxy') + 1], '');
  assert.ok(!args.includes('--'));
});
