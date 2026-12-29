'use strict';

const fs = require('node:fs');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REFERER = 'https://www.xiaohongshu.com/';
const LOGIN_URL = 'https://www.xiaohongshu.com/login';
const XHS_DOMAINS = ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com'];
const SHORT_DOMAINS = ['xhslink.com', 'xhslink.cn'];
const CDN_VIDEO_BASE = 'https://sns-video-bd.xhscdn.com/';
const NOTE_ID_RE = /^[0-9a-f]{24}$/i;

function isHostOrSubdomain(hostname, domain) {
  const h = String(hostname || '').toLowerCase();
  return h === domain || h.endsWith(`.${domain}`);
}

function isXhsHost(hostname) {
  return XHS_DOMAINS.some((domain) => isHostOrSubdomain(hostname, domain));
}

function isShortXhsHost(hostname) {
  return SHORT_DOMAINS.some((domain) => isHostOrSubdomain(hostname, domain));
}

function xiaohongshuIdFromUrl(urlText) {
  const text = String(urlText || '').trim();
  const match = text.match(/https?:\/\/[^\s，。！？、"'<>]+/i);
  const raw = match ? match[0] : text;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }
  if (!isXhsHost(parsed.hostname)) return '';
  const pathMatch = parsed.pathname.match(/\/(?:explore|discovery\/item|item|notes?)\/([0-9a-f]{24})(?:[/?#]|$)/i);
  if (pathMatch) return pathMatch[1];
  const queryId = parsed.searchParams.get('noteId') || parsed.searchParams.get('note_id') || parsed.searchParams.get('id');
  if (queryId && NOTE_ID_RE.test(queryId)) return queryId;
  return '';
}

function cookieHeaderFromFile(cookieFile) {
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
    const domain = String(cols[0] || '').toLowerCase().replace(/^\./, '');
    if (!isXhsHost(domain)) continue;
    const name = cols[5];
    const value = cols[6];
    if (!name) continue;
    parts.push(`${name}=${value}`);
  }
  return parts.join('; ');
}

/**
 * Turn the JS object literal inside `window.__INITIAL_STATE__` into strict
 * JSON: the SSR page now also contains `new Map([...])` / `new Set([...])`
 * and bare `undefined` / `NaN` values. Strings are copied verbatim so any
 * `undefined` or `new Map` text inside them stays untouched.
 */
function sanitizeStateLiteral(raw) {
  const text = String(raw || '');
  const len = text.length;
  const isWordChar = (ch) => !!ch && /[\w$]/.test(ch);
  // Recursively parse the argument list of `new Map(...)` / `new Set(...)`.
  const parseArgs = (innerText) => {
    const args = sanitizeStateLiteral(innerText).trim();
    if (!args) return null;
    try {
      return JSON.parse(args);
    } catch {
      return null;
    }
  };
  let out = '';
  let i = 0;
  while (i < len) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < len) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') { j += 1; break; }
        else j += 1;
      }
      out += text.slice(i, j);
      i = j;
      continue;
    }
    if (text.startsWith('new', i) && !isWordChar(text[i - 1])) {
      const m = text.slice(i).match(/^new\s+(Map|Set|WeakMap|WeakSet|Date)\s*\(/);
      if (m) {
        // Find the matching close paren, skipping strings and nested parens.
        let j = i + m[0].length;
        let depth = 1;
        let inString = false;
        let escaped = false;
        while (j < len && depth > 0) {
          const c = text[j];
          if (inString) {
            if (escaped) escaped = false;
            else if (c === '\\') escaped = true;
            else if (c === '"') inString = false;
          } else if (c === '"') {
            inString = true;
          } else if (c === '(') {
            depth += 1;
          } else if (c === ')') {
            depth -= 1;
          }
          j += 1;
        }
        const inner = depth === 0 ? text.slice(i + m[0].length, j - 1) : '';
        const kind = m[1];
        let replacement = 'null';
        if (kind === 'Map' || kind === 'WeakMap') {
          const parsed = parseArgs(inner);
          replacement = parsed && Array.isArray(parsed)
            ? JSON.stringify(Object.fromEntries(parsed.filter((pair) => Array.isArray(pair) && pair.length >= 2)))
            : (parsed && typeof parsed === 'object' ? JSON.stringify(parsed) : '{}');
        } else if (kind === 'Set' || kind === 'WeakSet') {
          const parsed = parseArgs(inner);
          replacement = parsed && Array.isArray(parsed) ? JSON.stringify(parsed) : '[]';
        }
        out += replacement;
        i = j;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch) && !isWordChar(text[i - 1])) {
      const m = text.slice(i).match(/^[A-Za-z_$][\w$]*/);
      const word = m[0];
      if (!isWordChar(text[i + word.length])
        && (word === 'undefined' || word === 'NaN' || word === 'Infinity')) {
        out += 'null';
        i += word.length;
        continue;
      }
      out += word;
      i += word.length;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Extract `window.__INITIAL_STATE__` from the Xiaohongshu SSR HTML.
 * The payload is JavaScript (not strict JSON) and often contains bare
 * `undefined` / `NaN` / `new Map()` values, so fall back to cleaning those up.
 */
function extractInitialState(html) {
  const text = String(html || '');
  const marker = 'window.__INITIAL_STATE__';
  const at = text.indexOf(marker);
  if (at < 0) return null;
  const eq = text.indexOf('=', at + marker.length);
  if (eq < 0) return null;
  let i = eq + 1;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (text[i] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let j = i; j < text.length; j += 1) {
    const ch = text[j];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = j;
        break;
      }
    }
  }
  if (end < 0) return null;
  const raw = text.slice(i, end + 1);
  try {
    return JSON.parse(raw);
  } catch { /* clean JS-only literals below */ }
  try {
    return JSON.parse(sanitizeStateLiteral(raw));
  } catch {
    return null;
  }
}

function pickNoteFromState(state, id = '') {
  if (!state || typeof state !== 'object') return null;
  // PC web: state.note.noteDetailMap[noteId].note
  const map = state.note && state.note.noteDetailMap;
  if (map && typeof map === 'object') {
    const direct = id && map[id];
    if (direct && direct.note && typeof direct.note === 'object') return direct.note;
    for (const entry of Object.values(map)) {
      if (entry && entry.note && typeof entry.note === 'object') return entry.note;
    }
  }
  if (state.note && state.note.noteDetail && state.note.noteDetail.note) {
    return state.note.noteDetail.note;
  }
  // Mobile H5 share page: state.noteData.data.noteData
  const mobile = state.noteData && state.noteData.data && state.noteData.data.noteData;
  if (mobile && typeof mobile === 'object') return mobile;
  if (state.noteData && state.noteData.noteData && typeof state.noteData.noteData === 'object') {
    return state.noteData.noteData;
  }
  return null;
}

function pickImageUrl(holder) {
  if (!holder) return '';
  if (typeof holder === 'string') return /^https?:\/\//i.test(holder) ? holder : '';
  if (Array.isArray(holder)) {
    for (const item of holder) {
      const url = pickImageUrl(item);
      if (url) return url;
    }
    return '';
  }
  if (typeof holder !== 'object') return '';
  for (const key of ['urlDefault', 'urlPre', 'url', 'urlList', 'infoList', 'cover']) {
    const value = holder[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        const url = pickImageUrl(item);
        if (url) return url;
      }
    } else if (typeof value === 'string' && /^https?:\/\//i.test(value)) {
      return value;
    }
  }
  return '';
}

/**
 * Collect playable video URLs from a Xiaohongshu note, preferring the
 * documented stream entries (`video.media.stream.*`), then direct fields and
 * finally the raw `originVideoKey` CDN path.
 */
function collectVideoFormats(note) {
  const video = (note && note.video) || {};
  const formats = [];
  const seen = new Set();

  const add = (url, meta = {}) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    const format = { format_id: `xhs-${formats.length + 1}`, url, ext: 'mp4' };
    const width = Number(meta.width) || 0;
    const height = Number(meta.height) || 0;
    const bitrate = Number(meta.tbr) || 0;
    if (width > 0) format.width = width;
    if (height > 0) format.height = height;
    if (bitrate > 0) format.tbr = bitrate;
    format.vcodec = 'avc1';
    format.acodec = 'mp4a';
    formats.push(format);
  };

  const stream = video.media && video.media.stream;
  if (stream && typeof stream === 'object') {
    for (const list of Object.values(stream)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const meta = {
          width: item.width,
          height: item.height,
          tbr: Number(item.videoBitrate) ? Math.round(Number(item.videoBitrate) / 1000) : 0,
        };
        add(item.masterUrl, meta);
        if (Array.isArray(item.backupUrls)) {
          for (const url of item.backupUrls) add(url, meta);
        }
        add(item.url, meta);
      }
    }
  }
  add(video.masterUrl);
  add(video.playUrl);
  add(video.url);
  if (Array.isArray(video.backupUrls)) {
    for (const url of video.backupUrls) add(url);
  }
  const originKey = video.originVideoKey || (video.consumer && video.consumer.originVideoKey);
  if (typeof originKey === 'string' && /^[\w./-]+$/.test(originKey)) {
    add(`${CDN_VIDEO_BASE}${originKey.replace(/^\/+/, '')}`);
  }
  if (formats.length > 1) {
    formats.sort((a, b) => ((b.height || 0) - (a.height || 0)) || ((b.tbr || 0) - (a.tbr || 0)));
    formats.forEach((format, index) => { format.format_id = `xhs-${index + 1}`; });
  }
  return formats;
}

function cleanTitleLine(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^#\S+/g, '').trim())
    .find(Boolean) || '';
}

// 状态里的 URL 偶尔带字面量 \u002F 转义或 HTML 实体，统一还原。
function normalizeStateUrl(value) {
  return String(value || '')
    .replace(/\\u002[fF]/g, '/')
    .replace(/&amp;/g, '&')
    .trim();
}

// 图文笔记每条 imageList 的图片地址：原图字段 → 默认图 → infoList 场景图 → 预览图 → fileId 原图通道（兜底）。
function collectImageUrls(image) {
  const urls = [];
  const add = (value) => {
    const text = normalizeStateUrl(value);
    if (/^https?:\/\//i.test(text) && !urls.includes(text)) urls.push(text);
  };
  if (!image) return urls;
  if (typeof image === 'string') {
    add(image);
    return urls;
  }
  if (typeof image !== 'object') return urls;
  const infoList = Array.isArray(image.infoList) ? image.infoList : [];
  const infoUrlFor = (scene) => {
    const hit = infoList.find((item) => item && String(item.imageScene || '').toUpperCase() === scene);
    return hit ? hit.url : '';
  };
  // 网页端签名图只有 1080–1439 宽（SNS 压缩图）；ci.xiaohongshu.com 按 fileId 取未压缩原图，
  // 优先使用，失败时下载器会按顺序回退到压缩图候选。
  const fileId = String(image.fileId || image.file_id || '').trim();
  if (fileId && /^[\w.-]+$/.test(fileId)) {
    add(`https://ci.xiaohongshu.com/${fileId}?imageView2/2/w/0/format/png`);
  }
  add(image.url);
  add(image.urlDefault);
  add(infoUrlFor('WB_DFT'));
  for (const item of infoList) {
    if (item && typeof item === 'object') add(item.url);
  }
  add(image.urlPre);
  if (Array.isArray(image.urlList)) image.urlList.forEach(add);
  return urls;
}

// 从 stream/media/masterUrl 等结构里收集视频流地址（图文实况与背景音乐共用）。
function collectStreamUrls(holder, { allowPlainUrl = false } = {}) {
  const urls = [];
  const add = (value) => {
    const text = normalizeStateUrl(value);
    if (/^https?:\/\//i.test(text) && !urls.includes(text)) urls.push(text);
  };
  if (!holder) return urls;
  if (typeof holder === 'string') {
    add(holder);
    return urls;
  }
  if (typeof holder !== 'object') return urls;
  const streams = [];
  if (holder.media && holder.media.stream) streams.push(holder.media.stream);
  if (holder.stream) streams.push(holder.stream);
  for (const stream of streams) {
    if (!stream || typeof stream !== 'object') continue;
    for (const list of Object.values(stream)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        add(item.masterUrl || item.master_url || item.url);
        const backups = item.backupUrls || item.backup_urls || item.backupUrl;
        if (Array.isArray(backups)) backups.forEach(add);
        else if (backups) add(backups);
      }
    }
  }
  add(holder.masterUrl || holder.master_url || holder.playUrl || holder.play_url);
  if (allowPlainUrl) add(holder.url);
  const backups = holder.backupUrls || holder.backup_urls || holder.urls;
  if (Array.isArray(backups)) backups.forEach(add);
  else if (typeof backups === 'string') add(backups);
  return urls;
}

// 实况图（live photo）：image.livePhoto 为真且 image.stream.h264 里有动态视频流；失败不影响静帧保存。
function collectLiveUrls(image) {
  if (!image || typeof image !== 'object') return [];
  const flag = image.livePhoto !== undefined ? image.livePhoto : image.live_photo;
  if (flag === false) return [];
  const holders = [image];
  if (image.video && typeof image.video === 'object') holders.push(image.video);
  for (const key of ['livePhoto', 'live_photo']) {
    if (image[key] && typeof image[key] === 'object') holders.push(image[key]);
  }
  const urls = [];
  for (const holder of holders) {
    for (const url of collectStreamUrls(holder)) {
      if (!urls.includes(url)) urls.push(url);
    }
  }
  return urls;
}

// 图文笔记背景音乐（部分笔记带配乐/音频）：兼容 music/audio 对象与 url/urlList/playUrl 等字段。
function buildXiaohongshuMusic(note) {
  if (!note || typeof note !== 'object') return null;
  const holders = [
    note.music,
    note.audio,
    note.musicInfo,
    note.video && note.video.media && note.video.media.audio,
    note.video && note.video.audio,
  ];
  const urls = [];
  for (const holder of holders) {
    for (const url of collectStreamUrls(holder, { allowPlainUrl: true })) {
      if (!urls.includes(url)) urls.push(url);
    }
  }
  if (!urls.length) return null;
  const music = (note.music && typeof note.music === 'object' ? note.music : {}) || {};
  const title = String(music.title || music.name || '').trim().slice(0, 80);
  const authorHolder = music.author || music.artist || '';
  const author = typeof authorHolder === 'string'
    ? authorHolder.trim().slice(0, 80)
    : String((authorHolder && authorHolder.name) || '').trim().slice(0, 80);
  return { urls, title, author };
}

function buildXiaohongshuImageInfo(note, id) {
  const rawImages = Array.isArray(note && note.imageList) ? note.imageList : [];
  const images = [];
  for (const raw of rawImages) {
    const urls = collectImageUrls(raw);
    if (!urls.length) continue;
    const image = {
      urls,
      width: Number(raw && raw.width) || 0,
      height: Number(raw && raw.height) || 0,
    };
    const liveUrls = collectLiveUrls(raw);
    if (liveUrls.length) image.liveUrls = liveUrls;
    images.push(image);
  }
  if (!images.length) return null;
  const desc = String(note.desc || '').trim();
  const title = (String(note.title || '').trim() || cleanTitleLine(desc) || `小红书图文 ${id}`).slice(0, 200);
  const user = note.user || {};
  const uploader = String(user.nickname || user.nickName || user.name || '').trim().slice(0, 80);
  const uid = String(user.userId || user.user_id || user.id || '').trim();
  const thumbnail = pickImageUrl(note.cover) || pickImageUrl(note.imageList);
  const music = buildXiaohongshuMusic(note);
  // 图片 / 实况 / 音乐都走 xhscdn，与浏览器访问一致带 Referer。
  const httpHeaders = { 'User-Agent': UA, Referer: REFERER };
  const info = {
    _type: 'images',
    id,
    title,
    description: desc,
    uploader,
    uploader_id: uid,
    duration: 0,
    thumbnail,
    webpage_url: `https://www.xiaohongshu.com/explore/${id}`,
    extractor: 'Xiaohongshu',
    extractor_key: 'Xiaohongshu',
    http_headers: httpHeaders,
    images: images.map((image) => image.urls),
    music: music ? music.urls : [],
  };
  return {
    kind: 'images',
    info,
    id,
    title,
    uploader,
    thumbnail,
    duration: 0,
    httpHeaders,
    images,
    music,
    folderLabel: '小红书图文',
  };
}

function buildXiaohongshuInfo(note, fallbackId = '') {
  if (!note || typeof note !== 'object') {
    return { ok: false, error: '没有找到这条小红书笔记，可能已失效或被删除。' };
  }
  const id = String(note.noteId || note.id || fallbackId || '').trim();
  if (!id) {
    return { ok: false, error: '没有识别到小红书笔记 ID，请确认复制的是完整的分享链接。' };
  }
  const video = note.video || {};
  const formats = collectVideoFormats(note);
  if (formats.length === 0) {
    const looksLikeVideo = note.type === 'video' || video.masterUrl || video.url || video.media;
    if (!looksLikeVideo) {
      const imageInfo = buildXiaohongshuImageInfo(note, id);
      if (imageInfo) return { ok: true, ...imageInfo };
      return { ok: false, error: '这条小红书笔记里没有找到可保存的图片或视频。' };
    }
    return { ok: false, error: '没有拿到可用的小红书视频播放地址，请稍后重试。' };
  }
  const desc = String(note.desc || '').trim();
  const title = String(note.title || '').trim() || cleanTitleLine(desc) || `小红书视频 ${id}`;
  const user = note.user || {};
  const uploader = String(user.nickname || user.nickName || user.name || '').trim().slice(0, 80);
  const uid = String(user.userId || user.user_id || user.id || '').trim();
  const thumbnail = pickImageUrl(video.cover) || pickImageUrl(video.image) || pickImageUrl(note.imageList);
  const rawDuration = Number(video.duration) || Number(note.duration) || 0;
  const duration = rawDuration > 3600 ? Math.round(rawDuration / 1000) : Math.round(rawDuration);
  const httpHeaders = { 'User-Agent': UA, Referer: REFERER };
  for (const format of formats) format.http_headers = httpHeaders;

  const info = {
    _type: 'video',
    id,
    title: title.slice(0, 200),
    description: desc,
    uploader,
    uploader_id: uid,
    duration,
    thumbnail,
    webpage_url: `https://www.xiaohongshu.com/explore/${id}`,
    extractor: 'Xiaohongshu',
    extractor_key: 'Xiaohongshu',
    http_headers: httpHeaders,
    formats,
  };
  return {
    ok: true,
    info,
    id,
    title: info.title,
    uploader,
    thumbnail,
    duration,
  };
}

/**
 * Resolve xhslink.com (302) and xhslink.cn (200 + <a href>) short links to the
 * final note URL, keeping `xsec_token` / `xsec_source` query parameters intact.
 */
async function resolveXhsShortLink(url, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  let current = String(url || '').trim();
  for (let hop = 0; hop < 5; hop += 1) {
    let hostname = '';
    try {
      hostname = new URL(current).hostname;
    } catch {
      return current;
    }
    if (!isShortXhsHost(hostname)) return current;
    let res;
    try {
      res = await doFetch(current, {
        redirect: 'manual',
        headers: { 'User-Agent': UA, Referer: REFERER },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      return current;
    }
    const location = res && res.headers ? res.headers.get('location') : '';
    if (location) {
      try {
        current = new URL(location, current).toString();
      } catch {
        return current;
      }
      continue;
    }
    // xhslink.cn replies 200 with a tiny HTML page: <a href="...">Found</a>.
    let body = '';
    try {
      body = typeof res.text === 'function' ? await res.text() : '';
    } catch {
      body = '';
    }
    const anchor = body.match(/href=["']([^"']+)["']/i);
    const direct = body.match(/https?:\/\/[^\s"'<>]*(?:xiaohongshu\.com|rednote\.com)[^\s"'<>]*/i);
    const target = anchor ? anchor[1].replace(/&amp;/g, '&') : (direct ? direct[0] : '');
    if (target) {
      try {
        const next = new URL(target, current).toString();
        if (next !== current) {
          current = next;
          continue;
        }
      } catch { /* ignore */ }
    }
    return current;
  }
  return current;
}

function loginRequiredError() {
  return { ok: false, error: '需要登录后才能查看这条小红书笔记，请到「设置 → 账号登录」扫码登录小红书后重试。' };
}

async function resolveXiaohongshuVideo(url, options = {}) {
  const { cookieFile = '', fetchImpl } = options;
  const doFetch = fetchImpl || fetch;
  const original = String(url || '').trim();
  if (!original) return { ok: false, error: '没有识别到小红书笔记链接。' };

  let current = original;
  let resolvedShort = false;
  try {
    const parsed = new URL(original);
    if (isShortXhsHost(parsed.hostname)) {
      current = await resolveXhsShortLink(original, doFetch);
      resolvedShort = Boolean(current && current !== original);
    }
  } catch {
    return { ok: false, error: '没有识别到有效的小红书链接。' };
  }
  let finalHost = '';
  try {
    finalHost = new URL(current).hostname;
  } catch {
    return { ok: false, error: '没有识别到有效的小红书链接。' };
  }
  if (!isXhsHost(finalHost)) {
    return {
      ok: false,
      error: resolvedShort
        ? '小红书短链解析失败，请重新复制分享链接后再试。'
        : '没有识别到有效的小红书笔记链接，请确认复制的是完整的分享链接。',
    };
  }
  if (isShortXhsHost(finalHost)) {
    return { ok: false, error: '小红书短链解析失败，请重新复制分享链接后再试。' };
  }

  const headers = {
    'User-Agent': UA,
    Referer: REFERER,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
  };
  const cookieHeader = cookieHeaderFromFile(cookieFile);
  if (cookieHeader) headers.Cookie = cookieHeader;

  let res;
  try {
    res = await doFetch(current, { headers, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  } catch {
    return { ok: false, error: '读取小红书笔记失败，请检查网络后重试。' };
  }
  const status = Number(res && res.status) || 0;
  if (status === 461 || status === 471 || status === 429) {
    return {
      ok: false,
      risk: true,
      error: `小红书要求完成安全验证（HTTP ${status}），请稍后再试，或到「设置 → 账号登录」重新扫码登录。`,
    };
  }
  if (status === 401 || status === 403 || status === 406) {
    return loginRequiredError();
  }
  if (!res.ok) {
    if (status === 404 || status === 410) return { ok: false, error: '笔记不可用、已失效或已被作者删除。' };
    return { ok: false, error: `小红书返回错误（HTTP ${status}），请稍后重试。` };
  }

  let html = '';
  try {
    html = await res.text();
  } catch {
    return { ok: false, error: '读取小红书笔记失败，请重试。' };
  }
  const finalUrl = typeof res.url === 'string' && res.url ? res.url : current;
  if (/website-login|\/login(?:[/?#]|$)/i.test(finalUrl)) return loginRequiredError();

  let id = '';
  try {
    id = xiaohongshuIdFromUrl(finalUrl);
  } catch { id = ''; }
  if (!id) id = xiaohongshuIdFromUrl(original) || xiaohongshuIdFromUrl(current) || '';

  const state = extractInitialState(html);
  if (!state) {
    if (/captcha|安全验证|滑块|验证码|verify you are human|risk control/i.test(html)) {
      return { ok: false, risk: true, error: '小红书要求完成安全验证，请稍后再试。' };
    }
    if (/\/404\/sec_/i.test(finalUrl)) return loginRequiredError();
    return { ok: false, error: '解析小红书页面失败，可能需要登录或链接已失效。' };
  }
  const note = pickNoteFromState(state, id);
  if (!note) {
    if (/登录|扫码登录|website-login/i.test(html)) return loginRequiredError();
    return { ok: false, error: '没有找到这条小红书笔记，可能已失效或被删除。' };
  }
  const built = buildXiaohongshuInfo(note, id);
  if (!built.ok) return built;
  return { ok: true, ...built };
}

module.exports = {
  UA,
  LOGIN_URL,
  REFERER,
  XHS_DOMAINS,
  isXhsHost,
  isShortXhsHost,
  xiaohongshuIdFromUrl,
  cookieHeaderFromFile,
  extractInitialState,
  sanitizeStateLiteral,
  pickNoteFromState,
  collectVideoFormats,
  collectImageUrls,
  collectLiveUrls,
  buildXiaohongshuMusic,
  buildXiaohongshuImageInfo,
  buildXiaohongshuInfo,
  resolveXhsShortLink,
  resolveXiaohongshuVideo,
};
