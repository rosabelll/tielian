'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  neteaseTargetFromUrl,
  isNeteaseHost,
  isShortNeteaseHost,
  canonicalSongUrl,
  musicQualityLabel,
  levelLabel,
  normalizeSong,
  neteaseCookieHeader,
  inspectNetease,
  resolveNeteaseSong,
  QUALITY_LEVELS,
  QUALITY_LABELS,
  MEMBER_ERROR,
  UNSUPPORTED_ERROR,
  NETWORK_ERROR,
} = require('../src/netease');
const { parseLink, parseAllLinks, platformForHost } = require('../src/link-parser');
const { DownloadManager, friendlyError } = require('../src/downloader');
const { platformForUrl } = require('../src/cookie-store');
const { AccountsManager, neteaseLoginCookies, isNeteaseLoginHost } = require('../src/accounts');
const accountsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'accounts.js'), 'utf8');
const rendererSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer.js'), 'utf8');
const { computeBarStatus } = require('../src/bar-status');

function makeRes({ status = 200, json, text, headers = {}, setCookie = [] } = {}) {
  const bodyText = text !== undefined ? text : JSON.stringify(json);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => {
        const key = String(name || '').toLowerCase();
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() === key) return v;
        }
        return null;
      },
      getSetCookie: () => setCookie,
    },
    text: async () => bodyText,
    json: async () => (json !== undefined ? json : JSON.parse(bodyText)),
  };
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return makeRes(await handler(String(url), options, calls.length));
  };
  fn.calls = calls;
  return fn;
}

const SONG = {
  id: 100,
  name: '晴天',
  ar: [{ name: '周杰伦' }],
  al: { name: '叶惠美', picUrl: 'http://p1.music.126.net/cover.jpg' },
  dt: 269000,
};

test('网易云链接识别：单曲、歌单、专辑、短链与 hash 路由', () => {
  assert.equal(isNeteaseHost('music.163.com'), true);
  assert.equal(isNeteaseHost('y.music.163.com'), true);
  assert.equal(isNeteaseHost('music.163.com.evil.com'), false);
  assert.equal(isShortNeteaseHost('163cn.tv'), true);
  assert.equal(isShortNeteaseHost('music.163.com'), false);

  assert.deepEqual(neteaseTargetFromUrl('https://music.163.com/song?id=5257138'), { kind: 'song', id: '5257138' });
  assert.deepEqual(neteaseTargetFromUrl('https://music.163.com/#/song?id=5257138'), { kind: 'song', id: '5257138' });
  assert.deepEqual(neteaseTargetFromUrl('https://y.music.163.com/m/playlist?id=123'), { kind: 'playlist', id: '123' });
  assert.deepEqual(neteaseTargetFromUrl('https://music.163.com/playlist?id=17461074468'), { kind: 'playlist', id: '17461074468' });
  assert.deepEqual(neteaseTargetFromUrl('https://music.163.com/album?id=512175'), { kind: 'album', id: '512175' });
  assert.deepEqual(neteaseTargetFromUrl('https://music.163.com/#/album?id=512175'), { kind: 'album', id: '512175' });
  assert.deepEqual(neteaseTargetFromUrl('https://163cn.tv/abc123'), { kind: 'short', id: 'abc123' });
  assert.equal(neteaseTargetFromUrl('https://music.163.com/user?id=1').kind, 'unsupported');
  assert.equal(neteaseTargetFromUrl('https://example.com/song?id=1'), null);
  assert.equal(neteaseTargetFromUrl(''), null);

  assert.equal(canonicalSongUrl('100'), 'https://music.163.com/song?id=100');
  assert.equal(neteaseTargetFromUrl(' x https://music.163.com/user?id=1 ').kind, 'unsupported');
});

test('link-parser 与 cookie-store 接入网易云平台', () => {
  const song = parseLink('https://music.163.com/song?id=5257138');
  assert.equal(song.platform, 'netease');
  assert.equal(song.platformLabel, '网易云音乐');
  assert.equal(song.id, '5257138');
  assert.equal(song.mediaType, 'song');

  const hash = parseLink('https://music.163.com/#/song?id=5257138');
  assert.equal(hash.platform, 'netease');
  assert.equal(hash.id, '5257138');

  const playlist = parseLink('https://music.163.com/playlist?id=17461074468');
  assert.equal(playlist.mediaType, 'playlist');

  const album = parseLink('https://music.163.com/#/album?id=512175');
  assert.equal(album.mediaType, 'album');

  const short = parseLink('https://163cn.tv/abc123');
  assert.equal(short.platform, 'netease');
  assert.equal(short.isShortLink, true);

  assert.equal(platformForHost('music.163.com').id, 'netease');
  assert.equal(platformForHost('163cn.tv').id, 'netease');
  assert.equal(parseLink('https://notmusic.163.com.evil.com/song?id=1'), null);

  const all = parseAllLinks('听歌 https://music.163.com/song?id=1 和 https://www.bilibili.com/video/BV1xx29Z7E3f');
  assert.deepEqual(all.map((item) => item.platform), ['netease', 'bilibili']);

  assert.equal(platformForUrl('https://music.163.com/song?id=1'), 'netease');
  assert.equal(platformForUrl('https://163cn.tv/abc'), 'netease');
  assert.equal(platformForUrl('https://example.com/'), '');
});

test('音乐映射与标签：四档清晰度映射到网易云音质并逐级回退', () => {
  assert.deepEqual(QUALITY_LEVELS.best, ['lossless', 'exhigh', 'higher', 'standard']);
  assert.deepEqual(QUALITY_LEVELS['1080p'], ['exhigh', 'higher', 'standard']);
  assert.deepEqual(QUALITY_LEVELS['720p'], ['higher', 'standard']);
  assert.deepEqual(QUALITY_LEVELS['480p'], ['standard']);
  assert.deepEqual(QUALITY_LABELS, { best: '无损优先', '1080p': '320K', '720p': '192K', '480p': '128K' });
  assert.equal(musicQualityLabel('best'), '无损优先');
  assert.equal(musicQualityLabel('1080p'), '320K');
  assert.equal(musicQualityLabel('720p'), '192K');
  assert.equal(musicQualityLabel('480p'), '128K');
  assert.equal(musicQualityLabel('unknown'), '320K');
  assert.equal(levelLabel('exhigh'), '320K');
  assert.equal(levelLabel('lossless'), '无损');
  assert.equal(levelLabel('hires'), 'Hi-Res');
});

test('normalizeSong 兼容详情与歌单字段，封面统一 https', () => {
  const fromDetail = normalizeSong({
    id: 1,
    name: 'A &amp; B',
    artists: [{ name: '歌手甲' }, { name: '' }, { name: '歌手乙' }],
    album: { picUrl: 'http://p1.music.126.net/x.jpg' },
    duration: 185200,
  });
  assert.equal(fromDetail.id, '1');
  assert.equal(fromDetail.title, 'A & B');
  assert.equal(fromDetail.uploader, '歌手甲 / 歌手乙');
  assert.equal(fromDetail.thumbnail, 'https://p1.music.126.net/x.jpg?param=320y320');
  assert.equal(fromDetail.duration, 185);

  const fromTrack = normalizeSong(SONG);
  assert.equal(fromTrack.uploader, '周杰伦');
  assert.equal(fromTrack.duration, 269);
  assert.equal(fromTrack.thumbnail, 'https://p1.music.126.net/cover.jpg?param=320y320');

  assert.equal(normalizeSong(null), null);
  const fallback = normalizeSong({ id: 2 });
  assert.equal(fallback.title, '网易云音乐 2');
  assert.equal(fallback.uploader, '网易云音乐');
  assert.equal(fallback.duration, 0);
});

test('neteaseCookieHeader 只提取 163.com 域的 Cookie', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-nes-cookie-'));
  try {
    const file = path.join(tmp, 'netease.txt');
    fs.writeFileSync(file, [
      '# Netscape HTTP Cookie File',
      '.music.163.com\tTRUE\t/\tTRUE\t0\tMUSIC_U\tabc123',
      '#HttpOnly_.163.com\tTRUE\t/\tFALSE\t0\t__csrf\tcsrf456',
      '.example.com\tTRUE\t/\tFALSE\t0\tOTHER\t1',
      '',
    ].join('\n'), 'utf8');
    const header = neteaseCookieHeader(file);
    assert.match(header, /MUSIC_U=abc123/);
    assert.match(header, /__csrf=csrf456/);
    assert.ok(!header.includes('OTHER='));
    assert.equal(neteaseCookieHeader(path.join(tmp, 'missing.txt')), '');
    assert.equal(neteaseCookieHeader(''), '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('neteaseLoginCookies 只认 163.com 域且必须有 MUSIC_U', () => {
  const cookie = (name, value = 'v', domain = '.music.163.com') => ({ name, value, domain });
  const ok = neteaseLoginCookies([cookie('MUSIC_U', 'token'), cookie('__csrf', 'c')]);
  assert.equal(ok.loggedIn, true);
  assert.deepEqual(ok.matched, ['MUSIC_U', '__csrf']);
  assert.equal(neteaseLoginCookies([cookie('__csrf', 'c')]).loggedIn, false);
  assert.equal(neteaseLoginCookies([cookie('MUSIC_U', '')]).loggedIn, false);
  assert.equal(neteaseLoginCookies([cookie('MUSIC_U', 't', '.example.com')]).loggedIn, false);
  assert.equal(neteaseLoginCookies([cookie('MUSIC_U', 't', '.163.com')]).loggedIn, true);
  assert.equal(neteaseLoginCookies(null).loggedIn, false);
});

test('inspectNetease 解析单曲', async () => {
  const fetchImpl = fakeFetch(() => ({ json: { code: 200, songs: [SONG] } }));
  const result = await inspectNetease('https://music.163.com/song?id=100', { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'song');
  assert.equal(result.id, '100');
  assert.equal(result.title, '晴天');
  assert.equal(result.uploader, '周杰伦');
  assert.equal(result.duration, 269);
  assert.equal(result.thumbnail, 'https://p1.music.126.net/cover.jpg?param=320y320');
  assert.equal(result.extractor, 'NeteaseMusic');
  assert.equal(result.count, 1);
  assert.equal(result.total, 1);
  assert.equal(result.limited, false);
  assert.equal(result.tracks[0].url, 'https://music.163.com/song?id=100');
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].url, /\/api\/song\/detail\?ids=\[100\]/);
  assert.equal(fetchImpl.calls[0].options.headers.Referer, 'https://music.163.com/');
});

test('inspectNetease 解析歌单：用 trackIds 补齐缺失详情', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('/v6/playlist/detail')) {
      return {
        json: {
          code: 200,
          playlist: {
            id: 900,
            name: '通勤歌单',
            coverImgUrl: 'http://p1.music.126.net/pl.jpg',
            creator: { nickname: '小明' },
            trackCount: 3,
            trackIds: [{ id: 1 }, { id: 2 }, { id: 3 }],
            tracks: [{ id: 1, name: '歌一', ar: [{ name: 'A' }], al: { picUrl: '' }, dt: 1000 }],
          },
        },
      };
    }
    if (url.includes('/song/detail')) {
      assert.match(url, /ids=\[2,3\]/);
      return {
        json: {
          code: 200,
          songs: [
            { id: 2, name: '歌二', artists: [{ name: 'B' }], album: { picUrl: 'http://p1.music.126.net/2.jpg' }, duration: 2000 },
            { id: 3, name: '歌三', ar: [{ name: 'C' }], al: { picUrl: '' }, dt: 3000 },
          ],
        },
      };
    }
    throw new Error(`unexpected url ${url}`);
  });
  const result = await inspectNetease('https://music.163.com/playlist?id=900', { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'playlist');
  assert.equal(result.title, '通勤歌单');
  assert.equal(result.uploader, '小明');
  assert.equal(result.thumbnail, 'https://p1.music.126.net/pl.jpg?param=320y320');
  assert.equal(result.count, 3);
  assert.equal(result.total, 3);
  assert.equal(result.limited, false);
  assert.deepEqual(result.tracks.map((t) => t.title), ['歌一', '歌二', '歌三']);
  assert.deepEqual(result.tracks.map((t) => t.url), [
    'https://music.163.com/song?id=1',
    'https://music.163.com/song?id=2',
    'https://music.163.com/song?id=3',
  ]);
  assert.equal(fetchImpl.calls.length, 2);
});

test('inspectNetease 解析专辑与错误分支（私密歌单、下架单曲、不支持链接、短链）', async () => {
  const albumFetch = fakeFetch(() => ({
    json: {
      code: 200,
      album: { id: 77, name: '范特西', picUrl: 'http://p1.music.126.net/al.jpg', artists: [{ name: '周杰伦' }], size: 2 },
      songs: [
        { id: 11, name: '爱在西元前', artists: [{ name: '周杰伦' }], album: { picUrl: '' }, duration: 223000 },
        { id: 12, name: '简单爱', artists: [{ name: '周杰伦' }], album: { picUrl: '' }, duration: 270000 },
      ],
    },
  }));
  const album = await inspectNetease('https://music.163.com/album?id=77', { fetchImpl: albumFetch });
  assert.equal(album.ok, true);
  assert.equal(album.kind, 'album');
  assert.equal(album.title, '范特西');
  assert.equal(album.uploader, '周杰伦');
  assert.equal(album.count, 2);
  assert.equal(album.total, 2);
  assert.match(albumFetch.calls[0].url, /\/api\/v1\/album\/77\?/);

  const privateFetch = fakeFetch(() => ({ json: { code: 401 } }));
  const priv = await inspectNetease('https://music.163.com/playlist?id=1', { fetchImpl: privateFetch });
  assert.equal(priv.ok, false);
  assert.match(priv.error, /私密的/);

  const emptyFetch = fakeFetch(() => ({ json: { code: 200, songs: [] } }));
  const gone = await inspectNetease('https://music.163.com/song?id=404', { fetchImpl: emptyFetch });
  assert.equal(gone.ok, false);
  assert.match(gone.error, /不存在或已下架/);

  const unsupportedFetch = fakeFetch(() => { throw new Error('should not fetch'); });
  const unsupported = await inspectNetease('https://music.163.com/user?id=1', { fetchImpl: unsupportedFetch });
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error, UNSUPPORTED_ERROR);
  assert.equal(unsupportedFetch.calls.length, 0);

  const shortFetch = fakeFetch((url) => {
    if (url.startsWith('https://163cn.tv/abc')) {
      return { status: 302, headers: { location: 'https://music.163.com/song?id=100' } };
    }
    return { json: { code: 200, songs: [SONG] } };
  });
  const short = await inspectNetease('https://163cn.tv/abc', { fetchImpl: shortFetch });
  assert.equal(short.ok, true);
  assert.equal(short.kind, 'song');
  assert.equal(short.id, '100');
  assert.equal(shortFetch.calls[0].options.redirect, 'manual');

  const networkFetch = async () => { throw new Error('offline'); };
  const offline = await inspectNetease('https://music.163.com/song?id=100', { fetchImpl: networkFetch });
  assert.equal(offline.ok, false);
  assert.equal(offline.error, NETWORK_ERROR);
});

test('resolveNeteaseSong：按清晰度逐级回退并生成 yt-dlp 音频信息', async () => {
  const levelsAsked = [];
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('/song/detail')) return { json: { code: 200, songs: [SONG] } };
    const level = /level=([a-z]+)/.exec(url)[1];
    levelsAsked.push({ level, url });
    if (level === 'lossless') {
      return { json: { code: 200, data: [{ url: null, code: -110, fee: 1, level: 'lossless' }] } };
    }
    return {
      json: {
        code: 200,
        data: [{ url: 'https://m7.music.126.net/exhigh.mp3', br: 320000, size: 1024, type: 'mp3', level: 'exhigh', code: 200 }],
      },
    };
  });
  const result = await resolveNeteaseSong('https://music.163.com/song?id=100', { quality: 'best', fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.quality, 'exhigh');
  assert.equal(result.qualityLabel, '320K');
  assert.equal(result.title, '晴天');
  assert.equal(result.info._type, 'video');
  assert.equal(result.info.id, '100');
  assert.equal(result.info.extractor, 'NeteaseMusic');
  assert.equal(result.info.webpage_url, 'https://music.163.com/song?id=100');
  const format = result.info.formats[0];
  assert.equal(format.url, 'https://m7.music.126.net/exhigh.mp3');
  assert.equal(format.ext, 'mp3');
  assert.equal(format.vcodec, 'none');
  assert.equal(format.acodec, 'mp3');
  assert.equal(format.abr, 320);
  assert.equal(format.filesize, 1024);
  assert.equal(format.http_headers.Referer, 'https://music.163.com/');
  assert.deepEqual(levelsAsked.map((x) => x.level), ['lossless', 'exhigh']);
  assert.match(levelsAsked[0].url, /level=lossless&encodeType=flac/);
  assert.match(levelsAsked[1].url, /level=exhigh&encodeType=mp3/);
});

test('resolveNeteaseSong：会员歌曲拒绝、480p 只请求 128K、歌单链接不能当单曲', async () => {
  const vipFetch = fakeFetch((url) => {
    if (url.includes('/song/detail')) return { json: { code: 200, songs: [SONG] } };
    return { json: { code: 200, data: [{ url: null, code: -110, fee: 1 }] } };
  });
  const vip = await resolveNeteaseSong('https://music.163.com/song?id=100', { quality: 'best', fetchImpl: vipFetch });
  assert.equal(vip.ok, false);
  assert.equal(vip.error, MEMBER_ERROR);

  const trialFetch = fakeFetch((url) => {
    if (url.includes('/song/detail')) return { json: { code: 200, songs: [SONG] } };
    return { json: { code: 200, data: [{ url: 'https://m7.music.126.net/trial.mp3', freeTrialInfo: { start: 0, end: 30 }, level: 'standard' }] } };
  });
  const trial = await resolveNeteaseSong('https://music.163.com/song?id=100', { quality: '480p', fetchImpl: trialFetch });
  assert.equal(trial.ok, false);
  assert.equal(trial.error, MEMBER_ERROR);

  const asked = [];
  const lowFetch = fakeFetch((url) => {
    if (url.includes('/song/detail')) return { json: { code: 200, songs: [SONG] } };
    asked.push(url);
    return { json: { code: 200, data: [{ url: 'https://m7.music.126.net/std.mp3', br: 128000, size: 100, type: 'mp3', level: 'standard', code: 200 }] } };
  });
  const low = await resolveNeteaseSong('https://music.163.com/song?id=100', { quality: '480p', fetchImpl: lowFetch });
  assert.equal(low.ok, true);
  assert.equal(low.quality, 'standard');
  assert.equal(low.qualityLabel, '128K');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /level=standard&encodeType=mp3/);

  const playlist = await resolveNeteaseSong('https://music.163.com/playlist?id=900', { quality: 'best', fetchImpl: lowFetch });
  assert.equal(playlist.ok, false);
  assert.match(playlist.error, /歌单或专辑链接不能直接作为单曲下载/);
});

test('friendlyError 透传网易云中文业务错误', () => {
  assert.equal(friendlyError(MEMBER_ERROR), MEMBER_ERROR);
  assert.match(friendlyError('ERROR: 歌单或专辑链接不能直接作为单曲下载。'), /歌单或专辑链接不能直接作为单曲下载/);
  assert.match(friendlyError(UNSUPPORTED_ERROR), /暂不支持这种网易云音乐链接/);
});

test('DownloadManager.addFromLink：歌单批量入队、去重、限量与音乐下载参数', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-nes-dl-'));
  try {
    const downloads = path.join(tmp, 'downloads');
    const settings = {
      downloadDir: downloads,
      quality: 'best',
      cookiesMode: 'none',
      taskIntervalSec: 3,
    };
    const tracks = [
      { id: '1', url: 'https://music.163.com/song?id=1', title: '歌一', uploader: 'A', thumbnail: '', duration: 100 },
      { id: '2', url: 'https://music.163.com/song?id=2', title: '歌二', uploader: 'B', thumbnail: '', duration: 100 },
      { id: '3', url: 'https://music.163.com/song?id=3', title: '歌三', uploader: 'C', thumbnail: '', duration: 100 },
    ];
    const manager = new DownloadManager({
      binDir: tmp,
      downloaderPath: process.execPath,
      stateFile: path.join(tmp, 'state.json'),
      getSettings: () => settings,
      neteaseInspect: async (url) => {
        if (url.includes('playlist')) {
          return { ok: true, kind: 'playlist', id: '900', title: '测试歌单', total: 3, limited: false, tracks, count: 3 };
        }
        if (url.includes('album')) {
          const albumTracks = [
            { id: '4', url: 'https://music.163.com/song?id=4', title: '专辑曲一', uploader: 'D', thumbnail: '', duration: 100 },
            { id: '6', url: 'https://music.163.com/song?id=6', title: '专辑曲二', uploader: 'E', thumbnail: '', duration: 100 },
          ];
          return { ok: true, kind: 'album', id: '901', title: '测试专辑', total: 3, limited: true, tracks: albumTracks, count: 2 };
        }
        if (url.includes('id=5')) return { ok: false, error: MEMBER_ERROR };
        return {
          ok: true,
          kind: 'song',
          id: '1',
          url: tracks[0].url,
          title: tracks[0].title,
          uploader: tracks[0].uploader,
          thumbnail: '',
          duration: 100,
          tracks: [tracks[0]],
          count: 1,
          total: 1,
        };
      },
    });
    manager._schedule = () => {};
    manager._changed = () => {};

    const batch = await manager.addFromLink({ url: 'https://music.163.com/playlist?id=900', quality: '720p' });
    assert.equal(batch.ok, true);
    assert.equal(batch.added, 3);
    assert.equal(batch.total, 3);
    assert.equal(batch.kind, 'playlist');
    assert.equal(batch.limited, false);
    assert.equal(manager.tasks.length, 3);
    assert.deepEqual(manager.tasks.map((task) => task.title), ['歌一', '歌二', '歌三']);
    assert.ok(manager.tasks.every((task) => task.platform === 'netease' && task.platformLabel === '网易云音乐'));
    assert.ok(manager.tasks.every((task) => task.status === 'queued' && task.quality === '720p'));
    assert.equal(new Set(manager.tasks.map((task) => task.createdAt)).size, 1);

    const again = await manager.addFromLink({ url: 'https://music.163.com/playlist?id=900' });
    assert.equal(again.ok, true);
    assert.equal(again.added, 0);
    assert.equal(again.duplicate, 3);
    assert.equal(manager.tasks.length, 3);

    const limited = await manager.addFromLink({ url: 'https://music.163.com/album?id=901' });
    assert.equal(limited.ok, true);
    assert.equal(limited.added, 2);
    assert.equal(limited.limited, true);
    assert.equal(limited.playlistTotal, 3);

    const vip = await manager.addFromLink({ url: 'https://music.163.com/song?id=5' });
    assert.equal(vip.ok, false);
    assert.equal(vip.error, MEMBER_ERROR);

    const video = await manager.addFromLink({ url: 'https://www.bilibili.com/video/BV1test', title: '测试视频', quality: '1080p' });
    assert.equal(video.ok, true);
    assert.equal(video.added, 1);
    assert.equal(video.total, 1);
    const videoAgain = await manager.addFromLink({ url: 'https://www.bilibili.com/video/BV1test', title: '测试视频' });
    assert.equal(videoAgain.added, 0);
    assert.equal(videoAgain.duplicate, 1);

    const musicTask = manager.tasks.find((task) => task.platform === 'netease');
    const args = manager._buildArgs(musicTask, path.join(tmp, 'info.json'));
    assert.equal(args[args.indexOf('-f') + 1], 'bestaudio/best');
    assert.ok(!args.includes('--merge-output-format'));
    assert.ok(!args.includes('--cookies-from-browser'));
    assert.equal(args[args.indexOf('-o') + 1], '%(title).80s [%(id)s].%(ext)s');
    assert.equal(args[args.indexOf('--load-info-json') + 1], path.join(tmp, 'info.json'));
    const videoTask = manager.tasks.find((task) => task.platform === 'bilibili');
    const videoArgs = manager._buildArgs(videoTask, path.join(tmp, 'v.json'));
    assert.ok(videoArgs.includes('--merge-output-format'));
    assert.match(videoArgs[videoArgs.indexOf('-f') + 1], /bestvideo/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('网易云登录走官方网页登录窗口（规避 8821 风控），不再调用程序化二维码接口', () => {
  assert.ok(accountsSource.includes("const NETEASE_LOGIN_URL = 'https://music.163.com/';"));
  assert.match(accountsSource, /const NETEASE_PARTITION = 'netease-login'/);
  assert.match(accountsSource, /async startNeteaseLogin\(\)/);
  assert.match(accountsSource, /partition: NETEASE_PARTITION/);
  assert.match(accountsSource, /did-finish-load/);
  assert.match(accountsSource, /_clickNeteaseLogin\(win, session\)/);
  assert.match(accountsSource, /_runNeteaseLogin\(session\)/);
  assert.match(accountsSource, /_finishNeteaseLogin\(session, loginState, 'browser'\)/);
  assert.match(accountsSource, /_destroyNeteaseWindow\(session\)/);
  assert.match(accountsSource, /if \(platform === 'netease'\) this\._destroyNeteaseWindow\(session\)/);
  assert.match(accountsSource, /setWindowOpenHandler/);
  assert.ok(!accountsSource.includes('/api/login/qrcode/unikey'), '不应再调用会被风控拦截的 unikey 接口');
  assert.ok(!accountsSource.includes('/api/login/qrcode/client/login'), '不应再轮询会被风控拦截的扫码接口');
  assert.ok(!accountsSource.includes('NETEASE_QR_CONTENT'), '不应再用本地生成网易云二维码');

  assert.equal(isNeteaseLoginHost('music.163.com'), true);
  assert.equal(isNeteaseLoginHost('163.com'), true);
  assert.equal(isNeteaseLoginHost('reg.163.com'), true);
  assert.equal(isNeteaseLoginHost('evil163.com'), false);
  assert.equal(isNeteaseLoginHost('163.com.evil.com'), false);
  assert.equal(isNeteaseLoginHost(''), false);

  assert.match(rendererSource, /title: '网易云音乐 登录'/);
  assert.match(rendererSource, /正在打开网易云音乐登录窗口/);
  assert.match(rendererSource, /if \(platform === 'netease' && result\.browser\)/);
  assert.match(rendererSource, /已打开网易云音乐登录窗口，请在窗口中扫码或登录/);
});

test('网易云登录：非 Electron 环境返回明确错误；拿到 MUSIC_U 后保存账号并通知界面', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-nes-login-'));
  try {
    const notElectron = new AccountsManager({ dataDir: tmp });
    const unavailable = await notElectron.startNeteaseLogin();
    assert.equal(unavailable.ok, false);
    assert.match(unavailable.error, /无法打开网易云音乐登录窗口/);

    const fetchImpl = fakeFetch((url) => {
      assert.match(url, /\/api\/nuser\/account\/get/);
      return { json: { profile: { nickname: '测试用户', userId: 42, avatarUrl: 'https://p1.music.126.net/av.jpg' } } };
    });
    const manager = new AccountsManager({ dataDir: tmp, fetchImpl, neteasePollMs: 5 });
    assert.deepEqual(manager.status(), { bilibili: null, douyin: null, xiaohongshu: null, netease: null });

    const events = [];
    const success = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('login flow timeout')), 5000);
      manager.on('login-event', (event) => {
        events.push(event);
        if (event.status === 'success') {
          clearTimeout(timer);
          resolve(event);
        }
      });
    });
    let changedStatus = null;
    manager.on('changed', (status) => { changedStatus = status; });

    const baseCookies = [
      { name: '__csrf', value: 'csrfval', domain: '.music.163.com', path: '/', secure: true, httpOnly: false, expirationDate: 0 },
    ];
    const loggedCookies = [
      ...baseCookies,
      { name: 'MUSIC_U', value: 'validtoken', domain: '.music.163.com', path: '/', secure: true, httpOnly: true, expirationDate: 0 },
    ];
    let reads = 0;
    let destroyed = false;
    const fakeWin = {
      isDestroyed: () => destroyed,
      destroy: () => { destroyed = true; },
      webContents: {
        session: {
          cookies: {
            get: async () => {
              reads += 1;
              return reads >= 2 ? loggedCookies : baseCookies;
            },
          },
        },
      },
    };
    const session = { id: 'nes-session-1', platform: 'netease', cancelled: false, win: fakeWin };
    manager.sessions.set('netease', session);
    let capturedCookieHeader = '';
    manager.fetchImpl = fakeFetch((url, options) => {
      capturedCookieHeader = String((options.headers && options.headers.Cookie) || '');
      return { json: { profile: { nickname: '测试用户', userId: 42, avatarUrl: 'https://p1.music.126.net/av.jpg' } } };
    });

    await manager._runNeteaseLogin(session);
    const done = await success;
    assert.equal(done.platform, 'netease');
    assert.equal(done.sessionId, 'nes-session-1');
    assert.equal(done.account.name, '测试用户');
    assert.equal(done.account.uid, '42');
    assert.equal(destroyed, true);
    assert.match(capturedCookieHeader, /MUSIC_U=validtoken/);

    const status = manager.status();
    assert.equal(status.netease.loggedIn, true);
    assert.equal(status.netease.name, '测试用户');
    assert.equal(status.netease.uid, '42');
    assert.ok(changedStatus && changedStatus.netease.loggedIn);
    assert.equal(manager.cookieFileFor('netease'), path.join(tmp, 'cookies', 'netease.txt'));
    assert.equal(manager.cookieFileForUrl('https://music.163.com/song?id=1'), path.join(tmp, 'cookies', 'netease.txt'));
    const header = neteaseCookieHeader(path.join(tmp, 'cookies', 'netease.txt'));
    assert.match(header, /MUSIC_U=validtoken/);
    assert.match(header, /__csrf=csrfval/);

    const out = manager.logout('netease');
    assert.equal(out.ok, true);
    assert.equal(manager.status().netease, null);

    // 关闭登录窗口会结束登录流程并提示重新点击
    const cancelledManager = new AccountsManager({ dataDir: path.join(tmp, 'cancel'), neteasePollMs: 5 });
    const closedEvents = [];
    cancelledManager.on('login-event', (event) => closedEvents.push(event.status));
    const goneWin = { isDestroyed: () => true };
    const cancelSession = { id: 'nes-session-2', platform: 'netease', cancelled: false, win: goneWin };
    cancelledManager.sessions.set('netease', cancelSession);
    await cancelledManager._runNeteaseLogin(cancelSession);
    assert.ok(!closedEvents.includes('success'));

    // 超时分支：始终没有 MUSIC_U
    const timeoutManager = new AccountsManager({ dataDir: path.join(tmp, 'timeout'), neteasePollMs: 50 });
    const timeoutEvents = [];
    timeoutManager.on('login-event', (event) => timeoutEvents.push(event));
    const noCookieWin = {
      isDestroyed: () => false,
      destroy: () => {},
      webContents: { session: { cookies: { get: async () => baseCookies } } },
    };
    const timeoutSession = { id: 'nes-session-3', platform: 'netease', cancelled: false, win: noCookieWin };
    timeoutManager.sessions.set('netease', timeoutSession);
    // 直接调用内部收尾逻辑模拟超时：避免测试等待 180 秒。
    timeoutManager._emitLogin(timeoutSession, { status: 'error', message: '网易云音乐登录超时，请重新点击「扫码登录」。' });
    timeoutManager._clearSession('netease', timeoutSession);
    timeoutManager._destroyNeteaseWindow(timeoutSession);
    assert.equal(timeoutSession.cancelled, true);
    assert.ok(timeoutEvents.some((event) => event.status === 'error' && /超时/.test(event.message)));
    assert.ok(accountsSource.includes("网易云音乐登录超时，请重新点击「扫码登录」。"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('输入条状态：网易云任务使用音乐音质标签并透出平台', () => {
  const status = computeBarStatus({
    tasks: [{ status: 'downloading', progress: 66, title: '晴天', quality: 'best', platform: 'netease', speedText: '1.2MiB/s' }],
    queue: {},
    now: 1000,
  });
  assert.equal(status.kind, 'downloading');
  assert.equal(status.platform, 'netease');
  assert.match(status.detail, /无损优先/);

  const flash = computeBarStatus({
    tasks: [],
    now: 1000,
    flash: { kind: 'done', label: '已完成', percent: 100, title: '晴天', platform: 'netease', until: 3000 },
  });
  assert.equal(flash.platform, 'netease');

  const queued = computeBarStatus({
    tasks: [{ status: 'queued', title: '歌单任务', quality: '720p', platform: 'netease' }],
    queue: {},
    now: 1000,
  });
  assert.equal(queued.kind, 'queued');
  assert.equal(queued.platform, 'netease');
});
