'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  douyinIdFromUrl,
  extractRouterData,
  pickItemFromRouter,
  buildDouyinPlayUrl,
  buildDouyinInfo,
  resolveDouyinVideo,
} = require('../src/douyin');

const SAMPLE_ITEM = {
  aweme_id: '7704267386702023936',
  desc: '第一行标题\n第二行说明 #话题',
  author: { nickname: '测试作者', short_id: '123', uid: '456' },
  video: {
    duration: 283911,
    width: 3840,
    height: 2160,
    play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?line=0&ratio=720p&video_id=v0300'] },
    cover: { url_list: ['https://p3.douyinpic.com/cover.jpeg'] },
  },
};

function shareHtml(item) {
  const router = { loaderData: { 'video_(id)/page': { videoInfoRes: { item_list: [item] } } } };
  return `<!doctype html><html><script>window._ROUTER_DATA = ${JSON.stringify(router)}</script><script>window.other = 1;</script></html>`;
}

function jsonResponse(body, init = {}) {
  const headers = new Map(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: init.ok !== false,
    status: init.status || 200,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) || null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

test('从抖音各种链接中提取视频 ID', () => {
  assert.equal(douyinIdFromUrl('https://www.douyin.com/video/7704267386702023936'), '7704267386702023936');
  assert.equal(douyinIdFromUrl('https://www.iesdouyin.com/share/video/7704267386702023936/?region=CN'), '7704267386702023936');
  assert.equal(douyinIdFromUrl('https://www.douyin.com/user/abc?modal_id=7704267386702023936'), '7704267386702023936');
  assert.equal(douyinIdFromUrl('复制打开抖音 https://www.douyin.com/video/7704267386702023936 看看'), '7704267386702023936');
  assert.equal(douyinIdFromUrl('https://v.douyin.com/JrpQkB10OHc/'), '');
  assert.equal(douyinIdFromUrl('https://www.bilibili.com/video/BV1xx'), '');
});

test('解析分享页 _ROUTER_DATA 并取出视频条目', () => {
  const html = shareHtml(SAMPLE_ITEM);
  const router = extractRouterData(html);
  assert.ok(router && router.loaderData);
  const item = pickItemFromRouter(router);
  assert.equal(item.aweme_id, '7704267386702023936');
  assert.equal(extractRouterData('<html></html>'), null);
  assert.equal(pickItemFromRouter({ loaderData: {} }), null);
});

test('去水印播放地址与清晰度映射', () => {
  const url1080 = buildDouyinPlayUrl(SAMPLE_ITEM, '1080p');
  assert.match(url1080, /\/aweme\/v1\/play\//);
  assert.match(url1080, /ratio=1080p/);
  assert.ok(!url1080.includes('playwm'));
  assert.match(buildDouyinPlayUrl(SAMPLE_ITEM, '720p'), /ratio=720p/);
  assert.match(buildDouyinPlayUrl(SAMPLE_ITEM, '480p'), /ratio=480p/);
  assert.match(buildDouyinPlayUrl(SAMPLE_ITEM, 'best'), /ratio=2160p/);
  // 没有 playwm/ratio 参数的异常地址也不崩溃
  assert.equal(buildDouyinPlayUrl({ video: {} }, '1080p'), '');
});

test('构建 yt-dlp 可用的抖音 info 结构', () => {
  const built = buildDouyinInfo(SAMPLE_ITEM, '1080p');
  assert.ok(built);
  assert.equal(built.id, '7704267386702023936');
  assert.equal(built.title, '第一行标题');
  assert.equal(built.uploader, '测试作者');
  assert.equal(built.thumbnail, 'https://p3.douyinpic.com/cover.jpeg');
  assert.equal(built.duration, 284);
  assert.equal(built.info.formats.length, 1);
  assert.equal(built.info.formats[0].height, 1080);
  assert.equal(built.info.formats[0].ext, 'mp4');
  assert.equal(built.info.webpage_url, 'https://www.douyin.com/video/7704267386702023936');
  assert.match(built.info.formats[0].url, /\/play\//);
  assert.equal(buildDouyinInfo({}, '1080p'), null);
});

test('短链解析 + 分享页解析完整流程（模拟网络）', async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push(String(url));
    if (String(url).startsWith('https://v.douyin.com/')) {
      return jsonResponse('', {
        status: 302,
        headers: { Location: 'https://www.iesdouyin.com/share/video/7704267386702023936/?region=CN' },
      });
    }
    if (String(url).startsWith('https://www.iesdouyin.com/share/video/7704267386702023936/')) {
      return jsonResponse(shareHtml(SAMPLE_ITEM));
    }
    return jsonResponse('', { ok: false, status: 404 });
  };
  const resolved = await resolveDouyinVideo('https://v.douyin.com/JrpQkB10OHc/', { quality: '1080p', fetchImpl: fakeFetch });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.id, '7704267386702023936');
  assert.equal(resolved.title, '第一行标题');
  assert.equal(resolved.info.formats[0].height, 1080);
  assert.ok(calls[0].startsWith('https://v.douyin.com/'));
  assert.ok(calls[1].includes('/share/video/7704267386702023936/'));

  const missing = await resolveDouyinVideo('https://www.iesdouyin.com/share/video/7704267386702023936/', {
    fetchImpl: async () => jsonResponse('', { ok: false, status: 404 }),
  });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /不可用|失效/);
});

test('媒体请求头不带 Referer：部分 douyinvod CDN 带 douyin.com Referer 会返回 403', async () => {
  const built = buildDouyinInfo(SAMPLE_ITEM, '1080p');
  assert.equal(built.info.http_headers.Referer, undefined);
  assert.equal(built.info.formats[0].http_headers.Referer, undefined);
  assert.match(built.info.formats[0].http_headers['User-Agent'], /iPhone/);

  let shareHeaders = null;
  const resolved = await resolveDouyinVideo('https://www.iesdouyin.com/share/video/7704267386702023936/', {
    fetchImpl: async (url, options) => {
      shareHeaders = options && options.headers;
      return jsonResponse(shareHtml(SAMPLE_ITEM));
    },
  });
  assert.equal(resolved.ok, true);
  assert.equal(shareHeaders.Referer, 'https://www.douyin.com/');
});

const IMAGE_ITEM = {
  aweme_id: '7431266008815910153',
  aweme_type: 68,
  desc: '三十张摄影作品换你一个关注\n第二行说明 #摄影 #日常',
  author: { nickname: '摄影作者', short_id: '11', uid: '22' },
  images: [
    {
      width: 1440,
      height: 1920,
      url_list: [
        'https://p3.douyinpic.com/a~tplv-dy-aweme-images:q75.webp?x=1',
        'https://p3.douyinpic.com/a~tplv-dy-water-v2:q75.webp?x=1',
      ],
    },
    {
      width: 1440,
      height: 1920,
      url_list: ['https://p3.douyinpic.com/b~tplv-dy-aweme-images:q75.webp?x=2'],
    },
  ],
  music: {
    title: '原声-摄影作者',
    author: '摄影作者',
    play_url: { url_list: ['https://sf3-cdn-tos.douyin.com/aweme/v1/play/?music_id=1'] },
  },
  video: {
    duration: 15000,
    cover: { url_list: ['https://p3.douyinpic.com/cover.jpeg'] },
    play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?line=0&ratio=720p&video_id=v0300'] },
  },
};

test('抖音图文作品：识别为 images，优先无水印图片并附带背景音乐', () => {
  const built = buildDouyinInfo(IMAGE_ITEM, '1080p');
  assert.ok(built);
  assert.equal(built.kind, 'images');
  assert.equal(built.info._type, 'images');
  assert.equal(built.id, '7431266008815910153');
  assert.equal(built.title, '三十张摄影作品换你一个关注');
  assert.equal(built.uploader, '摄影作者');
  assert.equal(built.thumbnail, 'https://p3.douyinpic.com/cover.jpeg');
  assert.equal(built.images.length, 2);
  assert.match(built.images[0].urls[0], /tplv-dy-aweme-images/);
  assert.match(built.images[0].urls[1], /water/);
  assert.equal(built.images[1].urls.length, 1);
  assert.equal(built.music.urls[0], 'https://sf3-cdn-tos.douyin.com/aweme/v1/play/?music_id=1');
  assert.equal(built.music.title, '原声-摄影作者');
  assert.equal(built.info.webpage_url, 'https://www.douyin.com/note/7431266008815910153');
  // 图文媒体同样不带 Referer
  assert.equal(built.info.http_headers.Referer, undefined);
  assert.equal(built.httpHeaders.Referer, undefined);
});

test('抖音图文作品：没有音乐、图片全带水印、无图片时的分支', () => {
  const noMusic = buildDouyinInfo({ ...IMAGE_ITEM, music: null }, '1080p');
  assert.equal(noMusic.kind, 'images');
  assert.equal(noMusic.music, null);
  assert.deepEqual(noMusic.info.music, []);

  const waterOnly = buildDouyinInfo({
    ...IMAGE_ITEM,
    images: [{ url_list: ['https://p3.douyinpic.com/x~tplv-dy-water-v2.webp'] }],
    music: undefined,
  }, '1080p');
  assert.equal(waterOnly.kind, 'images');
  assert.equal(waterOnly.images[0].urls[0], 'https://p3.douyinpic.com/x~tplv-dy-water-v2.webp');

  // 没有图片的作品仍按视频处理
  assert.equal(buildDouyinInfo({ ...SAMPLE_ITEM, images: [] }, '1080p').kind, 'video');
  // 既没有图片地址也没有视频地址 → 解析失败
  assert.equal(buildDouyinInfo({ ...IMAGE_ITEM, images: [], video: {} }, '1080p'), null);
});

test('图文分享页：/note/ 链接优先请求 /share/note/ 并返回 images 结果', async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    if (String(url) === 'https://www.iesdouyin.com/share/note/7431266008815910153/') {
      return jsonResponse(shareHtml(IMAGE_ITEM));
    }
    return jsonResponse('', { ok: false, status: 404 });
  };
  const resolved = await resolveDouyinVideo('https://www.douyin.com/note/7431266008815910153', { fetchImpl: fakeFetch });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.kind, 'images');
  assert.equal(resolved.images.length, 2);
  assert.equal(resolved.music.urls.length, 1);
  assert.equal(calls[0], 'https://www.iesdouyin.com/share/note/7431266008815910153/');
  assert.equal(calls.length, 1);
});

test('图文分享页：/share/note/ 拿不到条目时回退 /share/video/，/slides/ 链接也能识别', async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    if (String(url) === 'https://www.iesdouyin.com/share/video/7431266008815910153/') {
      return jsonResponse(shareHtml(IMAGE_ITEM));
    }
    return jsonResponse('', { ok: false, status: 404 });
  };
  assert.equal(douyinIdFromUrl('https://www.douyin.com/slides/7431266008815910153'), '7431266008815910153');
  const resolved = await resolveDouyinVideo('https://www.douyin.com/slides/7431266008815910153', { fetchImpl: fakeFetch });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.kind, 'images');
  assert.ok(calls[0].includes('/share/note/7431266008815910153/'));
  assert.ok(calls[1].includes('/share/video/7431266008815910153/'));
});
