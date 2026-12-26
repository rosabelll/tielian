'use strict';

const fs = require('node:fs');
const { MUSIC_QUALITY_LABELS } = require('./shared-constants');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REFERER = 'https://music.163.com/';
const API_BASE = 'https://music.163.com/api';
const NETEASE_HOSTS = ['music.163.com'];
const SHORT_HOSTS = ['163cn.tv'];
const NETEASE_ID_RE = /^\d{1,16}$/;
const MAX_BATCH_TRACKS = 200;
const DETAIL_CHUNK_SIZE = 100;

// 清晰度选项映射到网易云音质层级；按顺序回退，直到拿到可用直链。
const QUALITY_LEVELS = {
  best: ['lossless', 'exhigh', 'higher', 'standard'],
  '1080p': ['exhigh', 'higher', 'standard'],
  '720p': ['higher', 'standard'],
  '480p': ['standard'],
};
const QUALITY_LABELS = MUSIC_QUALITY_LABELS;
const LEVEL_LABELS = {
  standard: '128K',
  higher: '192K',
  exhigh: '320K',
  lossless: '无损',
  hires: 'Hi-Res',
  jyeffect: '音效',
  sky: '沉浸声',
  jymaster: '超清母带',
};
const LEVEL_ENCODE = { lossless: 'flac', hires: 'flac' };

const NETWORK_ERROR = '读取网易云音乐信息失败，请检查网络后重试。';
const MEMBER_ERROR = '这首歌需要网易云会员或数字专辑权限，请到「设置 → 账号登录」扫码登录有相应权限的网易云账号后重试。';
const UNSUPPORTED_ERROR = '暂不支持这种网易云音乐链接，请复制单曲、歌单或专辑的分享链接。';

function isHostOrSubdomain(hostname, domain) {
  const h = String(hostname || '').toLowerCase();
  return h === domain || h.endsWith(`.${domain}`);
}

function isNeteaseHost(hostname) {
  return NETEASE_HOSTS.some((domain) => isHostOrSubdomain(hostname, domain));
}

function isShortNeteaseHost(hostname) {
  return SHORT_HOSTS.some((domain) => isHostOrSubdomain(hostname, domain));
}

function canonicalSongUrl(id) {
  return `https://music.163.com/song?id=${encodeURIComponent(String(id || ''))}`;
}

function musicQualityLabel(quality) {
  return QUALITY_LABELS[quality] || QUALITY_LABELS['1080p'];
}

function levelLabel(level) {
  return LEVEL_LABELS[level] || '';
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function thumbPic(url) {
  const raw = String(url || '').trim().replace(/^http:\/\//i, 'https://');
  if (!/^https:\/\//i.test(raw)) return '';
  if (!raw.includes('?')) return `${raw}?param=320y320`;
  return raw;
}

/**
 * Parse a NetEase Cloud Music URL (including `#/` hash routes) into
 * { kind: 'song' | 'playlist' | 'album' | 'short' | 'unsupported', id }.
 */
function neteaseTargetFromUrl(urlText) {
  const text = String(urlText || '').trim();
  if (!text) return null;
  const raw = (text.match(/https?:\/\/[^\s"'<>]+/i) || [text])[0];
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (isShortNeteaseHost(host)) {
    const code = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
    return { kind: 'short', id: code };
  }
  if (!isNeteaseHost(host)) return null;

  const hash = parsed.hash && parsed.hash.startsWith('#') ? parsed.hash.slice(1) : '';
  let routePath = parsed.pathname || '/';
  let hashQuery = '';
  if (hash) {
    const q = hash.indexOf('?');
    const route = q >= 0 ? hash.slice(0, q) : hash;
    if (route.startsWith('/')) routePath = route;
    if (q >= 0) hashQuery = hash.slice(q + 1);
  }
  const search = new URLSearchParams(parsed.search || '');
  const hashSearch = new URLSearchParams(hashQuery);
  const param = (name) => String(search.get(name) || hashSearch.get(name) || '').trim();
  const numeric = (value) => (NETEASE_ID_RE.test(String(value || '')) ? String(value) : '');
  const route = routePath.toLowerCase();

  // Path-embedded forms: /song/123, /playlist/123, /album/123
  const embedded = route.match(/\/(song|playlist|album)\/(\d+)(?:\/|$)/);
  if (embedded) return { kind: embedded[1], id: embedded[2] };

  if (/\/song\/?$/.test(route) || /\/song\/index/.test(route)) {
    const id = numeric(param('id'));
    if (id) return { kind: 'song', id };
  }
  if (/\/(playlist|toplist)(?:\/|$)/.test(route)) {
    const id = numeric(param('id'));
    if (id) return { kind: 'playlist', id };
  }
  if (/\/album\/?$/.test(route)) {
    const id = numeric(param('id'));
    if (id) return { kind: 'album', id };
  }
  const fallbackId = numeric(param('id'));
  if (fallbackId) {
    if (route.includes('album')) return { kind: 'album', id: fallbackId };
    if (route.includes('playlist')) return { kind: 'playlist', id: fallbackId };
    if (route.includes('song')) return { kind: 'song', id: fallbackId };
  }
  return { kind: 'unsupported', id: '' };
}

function cookieDomainMatches(domain) {
  const d = String(domain || '').toLowerCase().replace(/^\./, '');
  return d === '163.com' || d.endsWith('.163.com');
}

function neteaseCookieHeader(cookieFile) {
  if (!cookieFile) return '';
  let text = '';
  try {
    text = fs.readFileSync(cookieFile, 'utf8');
  } catch {
    return '';
  }
  const parts = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^#HttpOnly_/, '');
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    if (cols.length < 7) continue;
    const domain = String(cols[0] || '').trim().toLowerCase();
    if (!cookieDomainMatches(domain)) continue;
    const name = cols[5];
    const value = cols[6];
    if (!name) continue;
    parts.push(`${name}=${value}`);
  }
  return parts.join('; ');
}

function normalizeSong(song) {
  if (!song || typeof song !== 'object' || song.id === undefined || song.id === null) return null;
  const id = String(song.id).trim();
  if (!id) return null;
  const name = decodeEntities(song.name || song.mainTitle || '').trim();
  const artists = Array.isArray(song.ar) ? song.ar : (Array.isArray(song.artists) ? song.artists : []);
  const uploader = artists.map((artist) => String((artist && artist.name) || '').trim()).filter(Boolean).join(' / ');
  const album = song.al || song.album || {};
  const thumbnail = thumbPic(album.picUrl || album.blurPicUrl || '');
  const rawDuration = Number(song.dt || song.duration) || 0;
  return {
    id,
    title: name || `网易云音乐 ${id}`,
    uploader: uploader.slice(0, 120) || '网易云音乐',
    thumbnail,
    duration: rawDuration > 0 ? Math.round(rawDuration / 1000) : 0,
  };
}

function toTrack(song) {
  return {
    id: song.id,
    url: canonicalSongUrl(song.id),
    title: song.title,
    uploader: song.uploader,
    thumbnail: song.thumbnail,
    duration: song.duration,
  };
}

function buildHeaders(cookieHeader) {
  const headers = {
    'User-Agent': UA,
    Referer: REFERER,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  if (cookieHeader) headers.Cookie = cookieHeader;
  return headers;
}

async function getJson(doFetch, url, cookieHeader) {
  let res;
  try {
    res = await doFetch(url, { headers: buildHeaders(cookieHeader), signal: AbortSignal.timeout(15000) });
  } catch {
    return { ok: false, network: true };
  }
  const status = Number(res && res.status) || 0;
  let text = '';
  try {
    text = typeof res.text === 'function' ? await res.text() : '';
  } catch {
    text = '';
  }
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res || !res.ok || !json || typeof json !== 'object') {
    return { ok: false, status, network: !status || status >= 500 };
  }
  return { ok: true, status, json };
}

async function fetchSongDetail(id, ctx = {}) {
  const doFetch = ctx.fetchImpl || fetch;
  const cookieHeader = ctx.cookieHeader || '';
  const res = await getJson(doFetch, `${API_BASE}/song/detail?ids=[${encodeURIComponent(id)}]`, cookieHeader);
  if (!res.ok) return { ok: false, error: NETWORK_ERROR };
  const json = res.json;
  const song = Array.isArray(json.songs) && json.songs[0] ? json.songs[0] : null;
  if (!song) {
    const code = Number(json.code);
    if (code === 404) return { ok: false, error: '歌曲不存在或已下架。' };
    if (code && code !== 200 && code !== -460) return { ok: false, error: '读取歌曲信息失败，请稍后重试。' };
    return { ok: false, error: '歌曲不存在或已下架。' };
  }
  if (Number(song.status) < 0 || Number(song.st) < 0) return { ok: false, error: '歌曲不存在或已下架。' };
  const normalized = normalizeSong(song);
  if (!normalized) return { ok: false, error: '歌曲不存在或已下架。' };
  return { ok: true, song: normalized };
}

async function fetchSongsByIds(ids, ctx = {}) {
  const doFetch = ctx.fetchImpl || fetch;
  const cookieHeader = ctx.cookieHeader || '';
  const map = new Map();
  for (let i = 0; i < ids.length; i += DETAIL_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + DETAIL_CHUNK_SIZE);
    const url = `${API_BASE}/song/detail?ids=[${chunk.map((id) => encodeURIComponent(id)).join(',')}]`;
    const res = await getJson(doFetch, url, cookieHeader);
    if (!res.ok) return { ok: false, error: NETWORK_ERROR };
    const songs = Array.isArray(res.json.songs) ? res.json.songs : [];
    for (const raw of songs) {
      const song = normalizeSong(raw);
      if (song) map.set(song.id, song);
    }
  }
  return { ok: true, map };
}

function buildTrackList(ids, known, total) {
  const tracks = [];
  for (const id of ids) {
    const song = known.get(id);
    if (!song) continue;
    tracks.push(toTrack(song));
    if (tracks.length >= MAX_BATCH_TRACKS) break;
  }
  return {
    tracks,
    count: tracks.length,
    total: Math.max(Number(total) || 0, ids.length, tracks.length),
    limited: ids.length > MAX_BATCH_TRACKS || (Number(total) || 0) > tracks.length,
  };
}

async function fetchPlaylistTarget(id, ctx) {
  const doFetch = ctx.fetchImpl || fetch;
  const res = await getJson(
    doFetch,
    `${API_BASE}/v6/playlist/detail?id=${encodeURIComponent(id)}&timestamp=${Date.now()}`,
    ctx.cookieHeader || '',
  );
  if (!res.ok) return { ok: false, error: NETWORK_ERROR };
  const json = res.json;
  const playlist = json.playlist;
  if (!playlist) {
    const code = Number(json.code);
    if (code === 404) return { ok: false, error: '歌单不存在或已被删除。' };
    if (code === 401 || code === 403) return { ok: false, error: '这个歌单是私密的，需要登录歌单主人账号才能读取。' };
    return { ok: false, error: '歌单不存在、已设为私密或已被删除。' };
  }

  const known = new Map();
  for (const raw of Array.isArray(playlist.tracks) ? playlist.tracks : []) {
    const song = normalizeSong(raw);
    if (song) known.set(song.id, song);
  }
  const rawTrackIds = Array.isArray(playlist.trackIds) ? playlist.trackIds : [];
  let ids = rawTrackIds
    .map((item) => String((item && item.id !== undefined ? item.id : item) || '').trim())
    .filter((value) => NETEASE_ID_RE.test(value));
  ids = [...new Set(ids)];
  if (ids.length === 0) ids = [...known.keys()];
  const total = Math.max(ids.length, Number(playlist.trackCount) || 0, known.size);
  const selected = ids.slice(0, MAX_BATCH_TRACKS);
  const missing = selected.filter((trackId) => !known.has(trackId));
  if (missing.length > 0) {
    const more = await fetchSongsByIds(missing, ctx);
    if (!more.ok) return more;
    for (const [trackId, song] of more.map) known.set(trackId, song);
  }
  const built = buildTrackList(selected, known, total);
  built.limited = built.limited || ids.length > selected.length;
  if (built.tracks.length === 0) return { ok: false, error: '这个歌单里没有可下载的歌曲。' };
  return {
    ok: true,
    kind: 'playlist',
    id: String(playlist.id || id),
    title: decodeEntities(playlist.name || '').trim() || `歌单 ${id}`,
    uploader: String((playlist.creator && playlist.creator.nickname) || '').trim().slice(0, 80),
    thumbnail: thumbPic(playlist.coverImgUrl || ''),
    duration: 0,
    ...built,
  };
}

async function fetchAlbumTarget(id, ctx) {
  const doFetch = ctx.fetchImpl || fetch;
  const res = await getJson(
    doFetch,
    `${API_BASE}/v1/album/${encodeURIComponent(id)}?timestamp=${Date.now()}`,
    ctx.cookieHeader || '',
  );
  if (!res.ok) return { ok: false, error: NETWORK_ERROR };
  const json = res.json;
  const album = json.album;
  if (!album || (json.code !== undefined && Number(json.code) !== 200)) {
    const code = Number(json.code);
    if (code === 404) return { ok: false, error: '专辑不存在或已下架。' };
    return { ok: false, error: '读取专辑信息失败，请稍后重试。' };
  }
  const known = new Map();
  const ids = [];
  for (const raw of Array.isArray(json.songs) ? json.songs : []) {
    const song = normalizeSong(raw);
    if (!song) continue;
    if (!known.has(song.id)) {
      known.set(song.id, song);
      ids.push(song.id);
    }
  }
  const total = Math.max(Number(album.size) || 0, ids.length);
  const built = buildTrackList(ids.slice(0, MAX_BATCH_TRACKS), known, total);
  if (built.tracks.length === 0) return { ok: false, error: '这张专辑里没有可下载的歌曲。' };
  const artists = Array.isArray(album.artists) && album.artists.length
    ? album.artists
    : (album.artist ? [album.artist] : []);
  const uploader = artists.map((artist) => String((artist && artist.name) || '').trim()).filter(Boolean).join(' / ');
  return {
    ok: true,
    kind: 'album',
    id: String(album.id || id),
    title: decodeEntities(album.name || '').trim() || `专辑 ${id}`,
    uploader: uploader.slice(0, 80),
    thumbnail: thumbPic(album.picUrl || album.blurPicUrl || ''),
    duration: 0,
    ...built,
  };
}

async function resolveNeteaseShortLink(url, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  let current = String(url || '').trim();
  for (let hop = 0; hop < 5; hop += 1) {
    let parsed;
    try {
      parsed = new URL(current);
    } catch {
      return current;
    }
    if (!isShortNeteaseHost(parsed.hostname)) return current;
    let res;
    try {
      res = await doFetch(current, {
        redirect: 'manual',
        headers: { 'User-Agent': UA, Referer: REFERER },
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      return current;
    }
    const location = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : '';
    if (location) {
      try {
        current = new URL(location, current).toString();
        continue;
      } catch {
        return current;
      }
    }
    let body = '';
    try {
      body = typeof res.text === 'function' ? await res.text() : '';
    } catch {
      body = '';
    }
    const meta = body.match(/http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>\s]+)/i);
    const direct = body.match(/https?:\/\/[^\s"'<>]*(?:music\.163\.com|163cn\.tv)[^\s"'<>]*/i);
    const target = meta ? meta[1].replace(/&amp;/g, '&') : (direct ? direct[0] : '');
    if (!target) return current;
    try {
      const next = new URL(target, current).toString();
      if (next === current) return current;
      current = next;
    } catch {
      return current;
    }
  }
  return current;
}

async function inspectNetease(url, options = {}) {
  const doFetch = options.fetchImpl || fetch;
  const cookieHeader = options.cookieHeader !== undefined ? options.cookieHeader : neteaseCookieHeader(options.cookieFile);
  const ctx = { fetchImpl: doFetch, cookieHeader };
  let finalUrl = String(url || '').trim();
  let target = neteaseTargetFromUrl(finalUrl);
  if (!target) return { ok: false, error: '没有识别到有效的网易云音乐链接。' };
  if (target.kind === 'short') {
    finalUrl = await resolveNeteaseShortLink(finalUrl, doFetch);
    target = neteaseTargetFromUrl(finalUrl);
    if (!target || target.kind === 'short' || target.kind === 'unsupported') {
      return { ok: false, error: '网易云短链解析失败，请重新复制分享链接后再试。' };
    }
  }
  if (target.kind === 'unsupported') return { ok: false, error: UNSUPPORTED_ERROR };

  if (target.kind === 'song') {
    const detail = await fetchSongDetail(target.id, ctx);
    if (!detail.ok) return detail;
    const song = detail.song;
    const track = toTrack(song);
    return {
      ok: true,
      kind: 'song',
      id: song.id,
      url: track.url,
      title: song.title,
      uploader: song.uploader,
      thumbnail: song.thumbnail,
      duration: song.duration,
      tracks: [track],
      count: 1,
      total: 1,
      limited: false,
      extractor: 'NeteaseMusic',
    };
  }
  if (target.kind === 'playlist') return fetchPlaylistTarget(target.id, ctx);
  return fetchAlbumTarget(target.id, ctx);
}

function buildSongInfo(song, item, fallbackId, level) {
  const ext = String(item.type || '').toLowerCase() || (level === 'lossless' || level === 'hires' ? 'flac' : 'mp3');
  const acodec = ext === 'flac' ? 'flac' : (ext === 'm4a' || ext === 'aac' ? 'mp4a' : 'mp3');
  const bitrate = Number(item.br) || 0;
  const headers = { 'User-Agent': UA, Referer: REFERER };
  const format = {
    format_id: `netease-${item.level || level || 'audio'}`,
    url: item.url,
    ext,
    vcodec: 'none',
    acodec,
    http_headers: headers,
  };
  if (bitrate > 0) {
    format.abr = Math.round(bitrate / 1000);
    format.tbr = Math.round(bitrate / 1000);
  }
  if (Number(item.size) > 0) format.filesize = Number(item.size);
  const id = song.id || String(fallbackId);
  return {
    _type: 'video',
    id,
    title: song.title,
    uploader: song.uploader,
    duration: song.duration,
    thumbnail: song.thumbnail,
    webpage_url: canonicalSongUrl(id),
    extractor: 'NeteaseMusic',
    extractor_key: 'NeteaseMusic',
    http_headers: headers,
    formats: [format],
  };
}

async function resolveNeteaseSong(url, options = {}) {
  const doFetch = options.fetchImpl || fetch;
  const cookieHeader = options.cookieHeader !== undefined ? options.cookieHeader : neteaseCookieHeader(options.cookieFile);
  let finalUrl = String(url || '').trim();
  let target = neteaseTargetFromUrl(finalUrl);
  if (!target) return { ok: false, error: '没有识别到有效的网易云音乐链接。' };
  if (target.kind === 'short') {
    finalUrl = await resolveNeteaseShortLink(finalUrl, doFetch);
    target = neteaseTargetFromUrl(finalUrl);
    if (!target || target.kind === 'short') return { ok: false, error: '网易云短链解析失败，请重新复制分享链接后再试。' };
  }
  if (target.kind === 'playlist' || target.kind === 'album') {
    return { ok: false, error: '歌单或专辑链接不能直接作为单曲下载。' };
  }
  if (target.kind !== 'song') return { ok: false, error: UNSUPPORTED_ERROR };

  const detail = await fetchSongDetail(target.id, { cookieHeader, fetchImpl: doFetch });
  if (!detail.ok) return detail;
  const song = detail.song;
  const quality = Object.prototype.hasOwnProperty.call(QUALITY_LEVELS, options.quality) ? options.quality : '1080p';
  let memberOnly = false;
  let lastError = NETWORK_ERROR;

  for (const level of QUALITY_LEVELS[quality]) {
    const encodeType = LEVEL_ENCODE[level] || 'mp3';
    const requestUrl = `${API_BASE}/song/enhance/player/url/v1?ids=[${encodeURIComponent(target.id)}]&level=${level}&encodeType=${encodeType}`;
    const res = await getJson(doFetch, requestUrl, cookieHeader);
    if (!res.ok) {
      lastError = NETWORK_ERROR;
      continue;
    }
    const json = res.json;
    if (json.code !== undefined && Number(json.code) !== 200) {
      lastError = '读取网易云播放地址失败，请稍后重试。';
      continue;
    }
    const item = Array.isArray(json.data) && json.data[0] ? json.data[0] : null;
    if (!item) {
      lastError = '歌曲不存在或已下架。';
      continue;
    }
    if (item.freeTrialInfo) {
      memberOnly = true;
      continue;
    }
    if (item.url) {
      const actualLevel = item.level || level;
      const info = buildSongInfo(song, item, target.id, actualLevel);
      return {
        ok: true,
        id: song.id,
        title: song.title,
        uploader: song.uploader,
        thumbnail: song.thumbnail,
        duration: song.duration,
        quality: actualLevel,
        qualityLabel: levelLabel(actualLevel) || musicQualityLabel(quality),
        info,
      };
    }
    const code = Number(item.code);
    if (code === -110) memberOnly = true;
    else if (code < 0) lastError = '这首歌暂无版权或已下架，无法下载。';
    else lastError = '这首歌暂时没有可用的音频地址，请稍后重试。';
  }

  if (memberOnly) return { ok: false, error: MEMBER_ERROR };
  return { ok: false, error: lastError };
}

module.exports = {
  UA,
  REFERER,
  API_BASE,
  MAX_BATCH_TRACKS,
  QUALITY_LEVELS,
  QUALITY_LABELS,
  LEVEL_LABELS,
  NETWORK_ERROR,
  MEMBER_ERROR,
  UNSUPPORTED_ERROR,
  isNeteaseHost,
  isShortNeteaseHost,
  canonicalSongUrl,
  musicQualityLabel,
  levelLabel,
  neteaseTargetFromUrl,
  neteaseCookieHeader,
  normalizeSong,
  resolveNeteaseShortLink,
  inspectNetease,
  resolveNeteaseSong,
};
