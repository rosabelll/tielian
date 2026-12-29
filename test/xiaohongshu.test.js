'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseLink, parseAllLinks, looksLikeUrl, platformForHost } = require('../src/link-parser');
const { platformForUrl } = require('../src/cookie-store');
const {
  isXhsHost,
  isShortXhsHost,
  xiaohongshuIdFromUrl,
  cookieHeaderFromFile,
  extractInitialState,
  pickNoteFromState,
  buildXiaohongshuInfo,
  buildXiaohongshuImageInfo,
  resolveXhsShortLink,
  resolveXiaohongshuVideo,
  LOGIN_URL,
} = require('../src/xiaohongshu');
const { DownloadManager } = require('../src/downloader');
const {
  isXiaohongshuLoginHost,
  xiaohongshuLoginCookies,
  XHS_LOGIN_URL,
} = require('../src/accounts');
const { computeBarStatus } = require('../src/bar-status');

const NOTE_ID = '66f0a1b2c3d4e5f6a7b8c9d0';
const NOTE_URL = `https://www.xiaohongshu.com/explore/${NOTE_ID}?xsec_token=TOKEN123&xsec_source=pc_share`;

const srcDir = path.join(__dirname, '..', 'src');
const readSrc = (name) => fs.readFileSync(path.join(srcDir, name), 'utf8');
const accountsSource = readSrc('accounts.js');
const mainSource = readSrc('main.js');
const preloadSource = readSrc('preload.js');
const rendererSource = readSrc('renderer.js');
const indexHtml = readSrc('index.html');
const barRendererSource = readSrc('bar-renderer.js');
const barViewSource = readSrc('bar-view.js');
const barCss = readSrc('bar.css');
const stylesCss = readSrc('styles.css');

function headerBag(map = {}) {
  return {
    get(name) {
      return map[String(name || '').toLowerCase()] || null;
    },
  };
}

function htmlWithState(state) {
  return `<html><body><script>window.__INITIAL_STATE__=${JSON.stringify(state)}</script></body></html>`;
}

function pcNote() {
  return {
    noteId: NOTE_ID,
    type: 'video',
    title: '周末露营 vlog',
    desc: '第一次去露营\n#露营 #户外',
    user: { userId: 'u123', nickname: '阿野' },
    video: {
      duration: 125000,
      cover: { urlDefault: 'https://sns-img-bd.xhscdn.com/cover.jpg' },
      media: {
        stream: {
          h264: [
            { masterUrl: 'https://sns-video-bd.xhscdn.com/low.mp4', height: 720, width: 1280, videoBitrate: 800000 },
            {
              masterUrl: 'https://sns-video-bd.xhscdn.com/high.mp4',
              height: 1080,
              width: 1920,
              videoBitrate: 2500000,
              backupUrls: ['https://sns-video-bd.xhscdn.com/high-bak.mp4'],
            },
          ],
        },
      },
    },
    imageList: [{ urlDefault: 'https://sns-img-bd.xhscdn.com/img1.jpg' }],
  };
}

test('小红书链接识别：笔记页、短链与混合分享文案', () => {
  const link = parseLink(`看看这个 ${NOTE_URL} 真不错`);
  assert.equal(link.platform, 'xiaohongshu');
  assert.equal(link.platformLabel, '小红书');
  assert.equal(link.id, NOTE_ID);
  assert.equal(link.isShortLink, false);
  assert.equal(link.accent, '#ff2442');

  const discovery = parseLink(`https://www.xiaohongshu.com/discovery/item/${NOTE_ID}?xsec_token=AB`);
  assert.equal(discovery.id, NOTE_ID);

  const shortCom = parseLink('78 复制打开小红书，看看【阿野的笔记】 http://xhslink.com/a/AbCdEf，复制本条信息');
  assert.equal(shortCom.platform, 'xiaohongshu');
  assert.equal(shortCom.url, 'http://xhslink.com/a/AbCdEf');
  assert.equal(shortCom.isShortLink, true);
  assert.equal(shortCom.id, '');

  const shortCn = parseLink('https://xhslink.cn/o/xyz123');
  assert.equal(shortCn.platform, 'xiaohongshu');
  assert.equal(shortCn.isShortLink, true);

  const rednote = parseLink('https://www.rednote.com/explore/66f0a1b2c3d4e5f6a7b8c9d0');
  assert.equal(rednote.platform, 'xiaohongshu');

  assert.equal(platformForHost('www.xiaohongshu.com').id, 'xiaohongshu');
  assert.equal(platformForHost('xhslink.com').id, 'xiaohongshu');
  assert.equal(platformForHost('xiaohongshu.com.evil.example'), null);
  assert.equal(parseLink('https://notxiaohongshu.com/explore/66f0a1b2c3d4e5f6a7b8c9d0'), null);
  assert.equal(looksLikeUrl('https://xhslink.com/a/AbCd'), true);
  assert.equal(looksLikeUrl('https://www.xiaohongshu.com/explore/abc'), true);
  assert.equal(looksLikeUrl('example.com/explore/abc'), false);
  assert.equal(looksLikeUrl('小红书链接：xhslink.com/a/AbCd'), true);

  const all = parseAllLinks(`B站 https://www.bilibili.com/video/BV1EsUozAE2E/ 抖音 https://v.douyin.com/iAbCdEf/ 小红书 ${NOTE_URL}`);
  assert.deepEqual(all.map((item) => item.platform), ['bilibili', 'douyin', 'xiaohongshu']);
  assert.equal(xiaohongshuIdFromUrl(NOTE_URL), NOTE_ID);
  assert.equal(isXhsHost('www.xiaohongshu.com'), true);
  assert.equal(isXhsHost('xhslink.cn'), true);
  assert.equal(isShortXhsHost('xhslink.com'), true);
  assert.equal(isShortXhsHost('www.xiaohongshu.com'), false);
});

test('SSR __INITIAL_STATE__ 提取兼容 PC 与移动 H5 结构、裸 undefined', () => {
  const pc = { note: { noteDetailMap: { [NOTE_ID]: { note: pcNote() } } } };
  const parsed = extractInitialState(htmlWithState(pc));
  assert.ok(parsed);
  assert.equal(pickNoteFromState(parsed, NOTE_ID).title, '周末露营 vlog');
  assert.equal(pickNoteFromState(parsed, 'other').noteId, NOTE_ID);

  const mobileState = { noteData: { data: { noteData: { noteId: NOTE_ID, type: 'video', title: '移动端笔记', video: { masterUrl: 'https://sns-video-bd.xhscdn.com/m.mp4' } } } } };
  const mobileParsed = extractInitialState(htmlWithState(mobileState));
  assert.equal(pickNoteFromState(mobileParsed, NOTE_ID).title, '移动端笔记');

  const raw = '<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{}},"a":undefined,"b":{"c":undefined},"title":"裸字面量"}</script>';
  const cleaned = extractInitialState(raw);
  assert.equal(cleaned.a, null);
  assert.equal(cleaned.b.c, null);
  assert.equal(cleaned.title, '裸字面量');

  assert.equal(extractInitialState('<html>no state</html>'), null);
  assert.equal(extractInitialState('window.__INITIAL_STATE__ = {"x":1'), null);

  const page = { noteData: { data: { noteData: null } }, note: { noteDetail: { note: pcNote() } } };
  assert.equal(pickNoteFromState(page, '').title, '周末露营 vlog');
  assert.equal(pickNoteFromState(null, NOTE_ID), null);
});

test('SSR __INITIAL_STATE__ 兼容 new Map / new Set / new Date 等 JS 字面量', () => {
  const raw = '<script>window.__INITIAL_STATE__='
    + '{"AiNoteDetailStore":{"noteDetailMap":new Map([["k",{"v":1}]])},'
    + '"reason":{"pendingNoteIds":new Set(["a","b"]),"empty":new Set([])},'
    + '"flag":undefined,"text":"undefined and new Map() stay",'
    + '"created":new Date(1700000000000),"note":{"noteDetailMap":{}}}</script>';
  const parsed = extractInitialState(raw);
  assert.ok(parsed);
  assert.deepEqual(parsed.AiNoteDetailStore.noteDetailMap, { k: { v: 1 } });
  assert.deepEqual(parsed.reason.pendingNoteIds, ['a', 'b']);
  assert.deepEqual(parsed.reason.empty, []);
  assert.equal(parsed.flag, null);
  assert.equal(parsed.text, 'undefined and new Map() stay');
  assert.equal(parsed.created, null);

  // 回归：真实页面里 `"noteDetailMap":new Map([])`、`"pendingNoteIds":new Set([])` 会让 JSON.parse 失败
  const html = '<script>window.__INITIAL_STATE__={"note":{"noteDetailMap":{"' + NOTE_ID + '":'
    + '{"note":{"noteId":"' + NOTE_ID + '","type":"normal","title":"图文笔记","imageList":[{"fileId":"abc","urlDefault":"https://sns-webpic-qc.xhscdn.com/a.jpg"}]}}}},'
    + '"AiChatHandoffStore":{"noteDetailMap":new Map([])},'
    + '"chat":{"reason":{"pendingNoteIds":new Set([])}}}</script>';
  const state = extractInitialState(html);
  assert.ok(state);
  assert.equal(pickNoteFromState(state, NOTE_ID).title, '图文笔记');
});

test('小红书笔记构造视频信息：多清晰度流、originVideoKey 与图文/无地址提示', () => {
  const built = buildXiaohongshuInfo(pcNote(), NOTE_ID);
  assert.equal(built.ok, true);
  assert.equal(built.id, NOTE_ID);
  assert.equal(built.title, '周末露营 vlog');
  assert.equal(built.uploader, '阿野');
  assert.equal(built.thumbnail, 'https://sns-img-bd.xhscdn.com/cover.jpg');
  assert.equal(built.duration, 125);
  assert.equal(built.info._type, 'video');
  assert.equal(built.info.extractor, 'Xiaohongshu');
  assert.equal(built.info.extractor_key, 'Xiaohongshu');
  assert.equal(built.info.uploader_id, 'u123');
  assert.equal(built.info.webpage_url, `https://www.xiaohongshu.com/explore/${NOTE_ID}`);
  assert.equal(built.info.http_headers.Referer, 'https://www.xiaohongshu.com/');
  const formats = built.info.formats;
  assert.equal(formats.length, 3);
  assert.deepEqual(formats.map((f) => f.format_id), ['xhs-1', 'xhs-2', 'xhs-3']);
  assert.equal(formats[0].url, 'https://sns-video-bd.xhscdn.com/high.mp4');
  assert.equal(formats[0].height, 1080);
  assert.equal(formats[0].tbr, 2500);
  assert.equal(formats[0].ext, 'mp4');
  assert.equal(formats[0].http_headers.Referer, 'https://www.xiaohongshu.com/');
  assert.equal(formats[1].url, 'https://sns-video-bd.xhscdn.com/high-bak.mp4');
  assert.equal(formats[2].url, 'https://sns-video-bd.xhscdn.com/low.mp4');

  const keyOnly = buildXiaohongshuInfo({
    noteId: NOTE_ID,
    type: 'video',
    desc: '只有标题行\n#标签',
    video: { originVideoKey: 'spectrum/abc123.mp4', duration: 30000 },
  });
  assert.equal(keyOnly.ok, true);
  assert.equal(keyOnly.title, '只有标题行');
  assert.equal(keyOnly.uploader, '');
  assert.equal(keyOnly.duration, 30);
  assert.equal(keyOnly.info.formats[0].url, 'https://sns-video-bd.xhscdn.com/spectrum/abc123.mp4');

  const imageNote = buildXiaohongshuInfo({ noteId: NOTE_ID, type: 'normal', imageList: [{ urlDefault: 'https://sns-img-bd.xhscdn.com/a.jpg' }] });
  assert.equal(imageNote.ok, true);
  assert.equal(imageNote.kind, 'images');
  assert.equal(imageNote.images[0].urls[0], 'https://sns-img-bd.xhscdn.com/a.jpg');

  const emptyNote = buildXiaohongshuInfo({ noteId: NOTE_ID, type: 'normal', imageList: [] });
  assert.equal(emptyNote.ok, false);
  assert.match(emptyNote.error, /没有找到可保存/);

  const noUrl = buildXiaohongshuInfo({ noteId: NOTE_ID, type: 'video', video: {} });
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.error, /没有拿到可用/);

  const noId = buildXiaohongshuInfo({ type: 'video' });
  assert.equal(noId.ok, false);
  assert.match(noId.error, /笔记 ID/);
});

test('小红书图文笔记：图片地址优先级、实况动图、背景音乐与回退标题', () => {
  const note = {
    noteId: NOTE_ID,
    type: 'normal',
    desc: '周末去处推荐\n#周末 #citywalk',
    user: { userId: 'u9', nickname: '小鹿' },
    imageList: [
      {
        url: 'https://sns-img-qc.xhscdn.com/origin1',
        urlDefault: 'https://sns-webpic-qc.xhscdn.com/default1!nd_dft_wlteh_webp_3',
        urlPre: 'https://sns-webpic-qc.xhscdn.com/pre1!nd_prv_wlteh_webp_3',
        infoList: [
          { imageScene: 'WB_PRV', url: 'https://sns-webpic-qc.xhscdn.com/prv1' },
          { imageScene: 'WB_DFT', url: 'https://sns-webpic-qc.xhscdn.com/dft1' },
        ],
        fileId: '1040g2sg31abc',
        width: 1440,
        height: 1920,
      },
      {
        urlDefault: 'https://sns-webpic-qc.xhscdn.com/default2!nd_dft_wlteh_webp_3',
        livePhoto: true,
        stream: {
          h264: [
            { masterUrl: 'https://sns-video-bd.xhscdn.com/live2.mp4', backupUrls: ['https://sns-video-bd.xhscdn.com/live2-bak.mp4'] },
          ],
        },
      },
      { urlDefault: '\\u002F\\u002Fbad' },
    ],
    music: { title: '夏日漫步', artist: { name: '乐队A' }, playUrl: 'https://sns-video-bd.xhscdn.com/bgm.m4a' },
  };
  const imageOnly = buildXiaohongshuImageInfo(note, NOTE_ID);
  assert.ok(imageOnly);
  assert.equal(imageOnly.kind, 'images');
  assert.equal(imageOnly.folderLabel, '小红书图文');
  assert.equal(imageOnly.title, '周末去处推荐');
  assert.equal(imageOnly.uploader, '小鹿');
  assert.equal(imageOnly.thumbnail, 'https://sns-webpic-qc.xhscdn.com/default1!nd_dft_wlteh_webp_3');
  assert.equal(imageOnly.images.length, 2);
  assert.deepEqual(imageOnly.images[0].urls, [
    'https://ci.xiaohongshu.com/1040g2sg31abc?imageView2/2/w/0/format/png',
    'https://sns-img-qc.xhscdn.com/origin1',
    'https://sns-webpic-qc.xhscdn.com/default1!nd_dft_wlteh_webp_3',
    'https://sns-webpic-qc.xhscdn.com/dft1',
    'https://sns-webpic-qc.xhscdn.com/prv1',
    'https://sns-webpic-qc.xhscdn.com/pre1!nd_prv_wlteh_webp_3',
  ]);
  assert.equal(imageOnly.images[0].liveUrls, undefined);
  assert.deepEqual(imageOnly.images[1].liveUrls, [
    'https://sns-video-bd.xhscdn.com/live2.mp4',
    'https://sns-video-bd.xhscdn.com/live2-bak.mp4',
  ]);
  assert.deepEqual(imageOnly.music.urls, ['https://sns-video-bd.xhscdn.com/bgm.m4a']);
  assert.equal(imageOnly.music.title, '夏日漫步');
  assert.equal(imageOnly.music.author, '乐队A');
  assert.equal(imageOnly.httpHeaders.Referer, 'https://www.xiaohongshu.com/');
  assert.equal(imageOnly.info.webpage_url, `https://www.xiaohongshu.com/explore/${NOTE_ID}`);
  assert.equal(imageOnly.info._type, 'images');
  assert.deepEqual(imageOnly.info.images[0], imageOnly.images[0].urls);
  assert.deepEqual(imageOnly.info.music, imageOnly.music.urls);
  assert.equal(imageOnly.info.duration, 0);

  // 没有标题时取正文第一行；没有图片地址的条目跳过；无音乐时 music 为 null；livePhoto:false 不收集实况流
  const fallback = buildXiaohongshuImageInfo({
    noteId: NOTE_ID,
    type: 'normal',
    desc: '#tag\n第二行才是标题\n第三行',
    imageList: [
      { urlDefault: 'https://sns-webpic-qc.xhscdn.com/only.jpg', livePhoto: false, stream: { h264: [{ masterUrl: 'https://sns-video-bd.xhscdn.com/no.mp4' }] } },
      { urlDefault: '' },
    ],
  }, NOTE_ID);
  assert.equal(fallback.title, '第二行才是标题');
  assert.equal(fallback.images.length, 1);
  assert.equal(fallback.images[0].liveUrls, undefined);
  assert.equal(fallback.music, null);
  assert.equal(fallback.uploader, '');

  assert.equal(buildXiaohongshuImageInfo({ noteId: NOTE_ID, imageList: [] }, NOTE_ID), null);
  assert.equal(buildXiaohongshuImageInfo(null, NOTE_ID), null);
});

test('小红书短链解析：xhslink.com 302 与 xhslink.cn HTML 跳转并保留 xsec_token', async () => {
  const calls = [];
  const redirectFetch = async (url, init) => {
    calls.push(url);
    assert.equal(init.redirect, 'manual');
    return {
      status: 302,
      headers: headerBag({ location: `${NOTE_URL}` }),
      text: async () => '',
    };
  };
  const resolved = await resolveXhsShortLink('https://xhslink.com/a/AbCd', redirectFetch);
  assert.equal(resolved, NOTE_URL);
  assert.equal(calls.length, 1);

  const htmlFetch = async () => ({
    status: 200,
    headers: headerBag({}),
    text: async () => '<html><body><a href="https://www.xiaohongshu.com/discovery/item/' + NOTE_ID + '?xsec_token=TOK&amp;xsec_source=app_share">Found</a>.</body></html>',
  });
  const fromHtml = await resolveXhsShortLink('https://xhslink.cn/o/xyz', htmlFetch);
  assert.equal(fromHtml, `https://www.xiaohongshu.com/discovery/item/${NOTE_ID}?xsec_token=TOK&xsec_source=app_share`);

  const multi = async (url) => {
    if (url.includes('xhslink.com')) return { status: 302, headers: headerBag({ location: 'https://xhslink.cn/o/hop2' }), text: async () => '' };
    return { status: 200, headers: headerBag({}), text: async () => `<a href="${NOTE_URL}">Found</a>` };
  };
  assert.equal(await resolveXhsShortLink('https://xhslink.com/a/hop1', multi), NOTE_URL);

  // 已解析出笔记页后不再请求
  let called = 0;
  const already = await resolveXhsShortLink(NOTE_URL, async () => { called += 1; return null; });
  assert.equal(already, NOTE_URL);
  assert.equal(called, 0);
});

test('小红书解析视频：短链→SSR 成功、带 Cookie、登录/风控/图文错误分支', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-test-'));
  try {
    const cookieFile = path.join(tmp, 'cookies.txt');
    fs.writeFileSync(cookieFile, [
      '# Netscape HTTP Cookie File',
      `.xiaohongshu.com\tTRUE\t/\tTRUE\t0\tweb_session\t040069abc`,
      `.xiaohongshu.com\tTRUE\t/\tFALSE\t0\ta1\txyz`,
      `.example.com\tFALSE\t/\tFALSE\t0\tfoo\tbar`,
      '',
    ].join('\n'), 'utf8');
    assert.equal(cookieHeaderFromFile(cookieFile), 'web_session=040069abc; a1=xyz');
    assert.equal(cookieHeaderFromFile(''), '');
    assert.equal(platformForUrl('https://www.xiaohongshu.com/explore/x'), 'xiaohongshu');
    assert.equal(platformForUrl('https://xhslink.com/a/x'), 'xiaohongshu');
    assert.equal(platformForUrl('https://www.rednote.com/explore/x'), 'xiaohongshu');

    const state = { note: { noteDetailMap: { [NOTE_ID]: { note: pcNote() } } } };
    const html = htmlWithState(state);
    const calls = [];
    const goodFetch = async (url, init) => {
      calls.push({ url, init });
      if (url.includes('xhslink.com')) {
        return { status: 302, headers: headerBag({ location: NOTE_URL }), text: async () => '' };
      }
      return { status: 200, ok: true, url: NOTE_URL, headers: headerBag({}), text: async () => html };
    };
    const ok = await resolveXiaohongshuVideo('https://xhslink.com/a/AbCd', { cookieFile, fetchImpl: goodFetch });
    assert.equal(ok.ok, true);
    assert.equal(ok.title, '周末露营 vlog');
    assert.equal(ok.uploader, '阿野');
    assert.equal(ok.duration, 125);
    assert.equal(ok.info.formats[0].url, 'https://sns-video-bd.xhscdn.com/high.mp4');
    assert.equal(calls.length, 2);
    const pageCall = calls[1];
    assert.equal(pageCall.url, NOTE_URL);
    assert.match(pageCall.init.headers.Cookie, /web_session=040069abc/);
    assert.match(pageCall.init.headers['User-Agent'], /Chrome/);

    const loginRes = await resolveXiaohongshuVideo(NOTE_URL, {
      fetchImpl: async () => ({ status: 401, ok: false, url: LOGIN_URL, headers: headerBag({}), text: async () => '' }),
    });
    assert.equal(loginRes.ok, false);
    assert.match(loginRes.error, /需要登录/);

    const redirectedLogin = await resolveXiaohongshuVideo(NOTE_URL, {
      fetchImpl: async () => ({ status: 200, ok: true, url: LOGIN_URL, headers: headerBag({}), text: async () => '<html>登录</html>' }),
    });
    assert.equal(redirectedLogin.ok, false);
    assert.match(redirectedLogin.error, /需要登录/);

    const risk = await resolveXiaohongshuVideo(NOTE_URL, {
      fetchImpl: async () => ({ status: 461, ok: false, url: NOTE_URL, headers: headerBag({}), text: async () => '' }),
    });
    assert.equal(risk.ok, false);
    assert.equal(risk.risk, true);
    assert.match(risk.error, /安全验证/);

    const secPage = await resolveXiaohongshuVideo(NOTE_URL, {
      fetchImpl: async () => ({ status: 200, ok: true, url: 'https://www.xiaohongshu.com/404/sec_123', headers: headerBag({}), text: async () => '<html>无内容</html>' }),
    });
    assert.equal(secPage.ok, false);
    assert.match(secPage.error, /需要登录/);

    const imageRes = await resolveXiaohongshuVideo(NOTE_URL, {
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        url: NOTE_URL,
        headers: headerBag({}),
        text: async () => htmlWithState({
          note: {
            noteDetailMap: {
              [NOTE_ID]: {
                note: {
                  noteId: NOTE_ID,
                  type: 'normal',
                  title: '图文笔记',
                  imageList: [{ urlDefault: 'https://sns-webpic-qc.xhscdn.com/a.jpg' }],
                },
              },
            },
          },
        }),
      }),
    });
    assert.equal(imageRes.ok, true);
    assert.equal(imageRes.kind, 'images');
    assert.equal(imageRes.title, '图文笔记');
    assert.equal(imageRes.images.length, 1);

    const emptyRes = await resolveXiaohongshuVideo(NOTE_URL, {
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        url: NOTE_URL,
        headers: headerBag({}),
        text: async () => htmlWithState({ note: { noteDetailMap: { [NOTE_ID]: { note: { noteId: NOTE_ID, type: 'normal', title: '空图文' } } } } }),
      }),
    });
    assert.equal(emptyRes.ok, false);
    assert.match(emptyRes.error, /没有找到可保存/);

    const network = await resolveXiaohongshuVideo(NOTE_URL, {
      fetchImpl: async () => { throw new Error('boom'); },
    });
    assert.equal(network.ok, false);
    assert.match(network.error, /网络/);

    const shortFail = await resolveXiaohongshuVideo('https://xhslink.com/a/x', {
      fetchImpl: async () => ({ status: 200, headers: headerBag({}), text: async () => '<html>nothing</html>' }),
    });
    assert.equal(shortFail.ok, false);
    assert.match(shortFail.error, /短链解析失败/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('下载队列支持小红书：inspect 分支、_run 使用 xiaohongshu 前缀、任务恢复保留平台', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-dl-'));
  const stateFile = path.join(tmp, 'tasks.json');
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  try {
    fs.writeFileSync(stateFile, JSON.stringify({
      version: 1,
      tasks: [{
        id: 'saved-1',
        url: NOTE_URL,
        platform: 'xiaohongshu',
        platformLabel: '小红书',
        title: '旧的小红书任务',
        status: 'done',
        progress: 100,
      }],
    }), 'utf8');
    let inspectArgs = null;
    const fakeResolver = async (url, options) => {
      inspectArgs = { url, options };
      return {
        ok: true,
        title: '解析标题',
        uploader: '作者',
        duration: 18,
        thumbnail: 'https://sns-img-bd.xhscdn.com/t.jpg',
        id: NOTE_ID,
      };
    };
    const manager = new DownloadManager({
      binDir: tmp,
      downloaderPath: process.execPath,
      stateFile,
      getSettings: () => ({ downloadDir: downloads, quality: '1080p', cookiesMode: 'none' }),
      resolvers: { xiaohongshu: fakeResolver },
    });
    const restored = manager.snapshot()[0];
    assert.equal(restored.platform, 'xiaohongshu');
    assert.equal(restored.platformLabel, '小红书');
    assert.equal(restored.status, 'done');

    const inspected = await manager.inspect(NOTE_URL);
    assert.equal(inspected.ok, true);
    assert.equal(inspected.link.platform, 'xiaohongshu');
    assert.equal(inspected.info.extractor, 'Xiaohongshu');
    assert.equal(inspected.info.title, '解析标题');
    assert.equal(inspectArgs.url, NOTE_URL);

    const missing = await manager.inspect('这只是一段普通文字');
    assert.equal(missing.ok, false);
    assert.match(missing.error, /B站、抖音、小红书和网易云音乐/);

    let runArgs = null;
    manager._runResolved = (task, options) => { runArgs = options; };
    const task = manager.tasks[0];
    manager._run(task);
    assert.ok(runArgs);
    assert.equal(runArgs.prefix, 'xiaohongshu');
    assert.equal(runArgs.label, '小红书');
    assert.equal(runArgs.resolve, manager.resolvers.xiaohongshu);
    manager.shutdown();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('小红书扫码登录判定：游客 web_session（030037）不算登录，040069 才算', () => {
  const cookie = (name, value = 'v', domain = '.xiaohongshu.com') => ({ name, value, domain });

  assert.equal(xiaohongshuLoginCookies([cookie('a1'), cookie('web_session', '030037acguest')]).loggedIn, false);
  assert.equal(xiaohongshuLoginCookies([cookie('a1'), cookie('web_session', '030037acguest')]).guest, true);

  const passed = xiaohongshuLoginCookies([cookie('a1'), cookie('web_session', '040069b5f35b1cfef9787551bd364b86f4d839')]);
  assert.equal(passed.loggedIn, true);
  assert.equal(passed.guest, false);
  assert.deepEqual(passed.matched, ['web_session', 'a1']);
  assert.equal(passed.cookies.length, 2);

  assert.equal(xiaohongshuLoginCookies([cookie('a1')]).loggedIn, false);
  assert.equal(xiaohongshuLoginCookies([cookie('web_session', '')]).loggedIn, false);
  assert.equal(xiaohongshuLoginCookies([cookie('web_session', '040069x', '.example.com')]).loggedIn, false);
  assert.equal(xiaohongshuLoginCookies(null).loggedIn, false);

  assert.equal(isXiaohongshuLoginHost('www.xiaohongshu.com'), true);
  assert.equal(isXiaohongshuLoginHost('xhslink.com'), true);
  assert.equal(isXiaohongshuLoginHost('xiaohongshu.com.evil.com'), false);
  assert.equal(isXiaohongshuLoginHost('example.com'), false);
  assert.equal(XHS_LOGIN_URL, 'https://www.xiaohongshu.com/login');
});

test('小红书登录流程与界面接入：隐藏窗口取码、IPC、三平台账号列表与输入条配色', () => {
  // 平台列表统一由 shared-constants.js 提供，主进程账号模块与渲染脚本共用同一份。
  const sharedSource = readSrc('shared-constants.js');
  assert.match(sharedSource, /const PLATFORMS = \['bilibili', 'douyin', 'xiaohongshu', 'netease'\]/);
  assert.match(accountsSource, /const \{ PLATFORMS \} = require\('\.\/shared-constants'\)/);
  assert.match(accountsSource, /XHS_PARTITION = 'xiaohongshu-login'/);
  assert.match(accountsSource, /async startXiaohongshuLogin\(\)/);
  assert.match(accountsSource, /img\.qrcode-img/);
  assert.match(accountsSource, /window\.__INITIAL_STATE__/);
  assert.match(accountsSource, /_finishXiaohongshuLogin\(session, loginState, 'existing'\)/);
  assert.match(accountsSource, /_finishXiaohongshuLogin\(session, loginState, 'qr'\)/);
  assert.match(accountsSource, /_clearXiaohongshuPartition\(\)/);
  assert.match(accountsSource, /if \(platform === 'xiaohongshu'\) this\._destroyXiaohongshuWindow\(session\)/);
  assert.match(accountsSource, /status\(\) \{\s*const result = \{ bilibili: null, douyin: null, xiaohongshu: null, netease: null \}/);

  assert.match(mainSource, /ipcMain\.handle\('accounts:xiaohongshu-start', \(\) => accounts\.startXiaohongshuLogin\(\)\)/);
  assert.match(mainSource, /title: `\$\{APP_DISPLAY_NAME\} · B站 \/ 抖音 \/ 小红书 \/ 网易云音乐保存`/);
  assert.match(preloadSource, /startXiaohongshuLogin: \(\) => ipcRenderer\.invoke\('accounts:xiaohongshu-start'\)/);

  assert.match(indexHtml, /data-platform="xiaohongshu"/);
  assert.match(indexHtml, /id="xiaohongshuName"/);
  assert.match(indexHtml, /account-logo xiaohongshu/);
  assert.match(indexHtml, /B站 · 抖音 · 小红书 · 网易云音乐保存/);
  assert.match(rendererSource, /const PLATFORMS = SHARED\.PLATFORMS \|\| \[\]/);
  assert.match(indexHtml, /<script src="shared-constants\.js"><\/script>\s*<script src="tutorials\.js"><\/script>\s*<script src="renderer\.js"><\/script>/, '渲染页应先加载共享常量与教程数据再加载渲染脚本');
  assert.match(rendererSource, /xiaohongshu: \{\s*title: '小红书 扫码登录'/);
  assert.match(rendererSource, /else if \(platform === 'xiaohongshu'\) result = await api\.startXiaohongshuLogin\(\)/);
  assert.match(rendererSource, /for \(const platform of PLATFORMS\)/);
  assert.match(rendererSource, /const ACCOUNT_LABELS = \{ bilibili: 'B站', douyin: '抖音', xiaohongshu: '小红书', netease: '网易云音乐' \}/);
  assert.match(stylesCss, /\.platform-badge\.xiaohongshu\s*\{[^}]*#ff2442/);
  assert.match(stylesCss, /\.account-logo\.xiaohongshu\s*\{/);
  assert.match(barCss, /\.bar\[data-platform="xiaohongshu"\]\s*\{[^}]*--plat: #ff2442/);
  assert.match(barViewSource, /PLATFORMS = \['bilibili', 'douyin', 'xiaohongshu', 'netease'\]/);
  assert.match(barViewSource, /支持 B站 \/ 抖音 \/ 小红书 \/ 网易云/);

  const status = computeBarStatus({
    tasks: [{ status: 'downloading', progress: 42, title: '小红书视频', quality: '1080p', platform: 'xiaohongshu' }],
    now: 1000,
  });
  assert.equal(status.kind, 'downloading');
  assert.equal(status.platform, 'xiaohongshu');
  const flash = computeBarStatus({
    tasks: [],
    now: 1000,
    flash: { kind: 'done', label: '已完成', percent: 100, title: 'x', platform: 'xiaohongshu', until: 3000 },
  });
  assert.equal(flash.platform, 'xiaohongshu');
});
