'use strict';

const fs = require('node:fs');

const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const REFERER = 'https://www.douyin.com/';
const SHARE_BASE = 'https://www.iesdouyin.com/share/';

const QUALITY_RATIO = {
  best: '2160p',
  '1080p': '1080p',
  '720p': '720p',
  '480p': '480p',
};

const QUALITY_HEIGHT = {
  best: 2160,
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
};

function isDouyinHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'douyin.com' || h.endsWith('.douyin.com') || h === 'iesdouyin.com' || h.endsWith('.iesdouyin.com');
}

function douyinIdFromUrl(urlText) {
  const text = String(urlText || '').trim();
  const match = text.match(/https?:\/\/[^\s，。！？、"'<>]+/i);
  const raw = match ? match[0] : text;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }
  if (!isDouyinHost(parsed.hostname)) return '';
  const queryId = parsed.searchParams.get('modal_id') || parsed.searchParams.get('aweme_id') || parsed.searchParams.get('vid');
  if (queryId && /^\d{10,}$/.test(queryId)) return queryId;
  const pathMatch = parsed.pathname.match(/\/(?:video|note|slides|share\/video|share\/note|share\/slides)\/(\d{10,})/);
  return pathMatch ? pathMatch[1] : '';
}

// 链接是图文作品（/note/、/slides/）还是普通视频，仅用于决定优先请求哪个分享页。
function douyinKindFromUrl(urlText) {
  const text = String(urlText || '').trim();
  const match = text.match(/https?:\/\/[^\s，。！？、"'<>]+/i);
  const raw = match ? match[0] : text;
  try {
    const parsed = new URL(raw);
    if (!isDouyinHost(parsed.hostname)) return 'video';
    if (/\/(?:note|slides|share\/note|share\/slides)\//i.test(parsed.pathname)) return 'note';
  } catch {
    /* ignore */
  }
  return 'video';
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
    const domain = String(cols[0] || '').toLowerCase();
    if (!isDouyinHost(domain.replace(/^\./, ''))) continue;
    const name = cols[5];
    const value = cols[6];
    if (!name) continue;
    parts.push(`${name}=${value}`);
  }
  return parts.join('; ');
}

function extractRouterData(html) {
  const text = String(html || '');
  const marker = 'window._ROUTER_DATA';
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
        try {
          return JSON.parse(text.slice(i, j + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function pickItemFromRouter(router) {
  const loader = router && router.loaderData;
  if (!loader || typeof loader !== 'object') return null;
  for (const value of Object.values(loader)) {
    const list = value && value.videoInfoRes && value.videoInfoRes.item_list;
    if (Array.isArray(list) && list.length > 0 && list[0]) return list[0];
  }
  return null;
}

function firstUrl(holder) {
  const list = holder && Array.isArray(holder.url_list) ? holder.url_list : [];
  return list.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || '';
}

function buildDouyinPlayUrl(item, quality) {
  const raw = firstUrl(item && item.video && item.video.play_addr);
  if (!raw) return '';
  const ratio = QUALITY_RATIO[quality] || QUALITY_RATIO['1080p'];
  let url = raw.replace('/playwm/', '/play/');
  if (/[?&]ratio=/.test(url)) url = url.replace(/([?&]ratio=)[^&]*/, `$1${ratio}`);
  else url += `${url.includes('?') ? '&' : '?'}ratio=${ratio}`;
  return url;
}

// 图文作品的图片地址：优先无水印模板（tplv-dy-aweme-images），带水印模板（如 tplv-dy-water-v2）只作兜底。
function imageUrlsFor(image) {
  const list = image && (Array.isArray(image.url_list) ? image.url_list : (Array.isArray(image.urlList) ? image.urlList : []));
  const urls = [];
  for (const u of list) {
    if (typeof u === 'string' && /^https?:\/\//i.test(u) && !urls.includes(u)) urls.push(u);
  }
  const clean = urls.filter((u) => !/water|watermark/i.test(u));
  const marked = urls.filter((u) => /water|watermark/i.test(u));
  return [...clean, ...marked];
}

// 图文作品背景音乐：item.music.play_url.url_list（没有音乐或版权受限时可能为空，返回 null）。
function buildDouyinMusic(item) {
  const music = item && item.music;
  if (!music) return null;
  const lists = [];
  const play = music.play_url || music.playUrl;
  if (play && Array.isArray(play.url_list)) lists.push(play.url_list);
  if (play && Array.isArray(play.urlList)) lists.push(play.urlList);
  if (Array.isArray(music.play_url_list)) lists.push(music.play_url_list);
  const urls = [];
  for (const list of lists) {
    for (const u of list) {
      if (typeof u === 'string' && /^https?:\/\//i.test(u) && !urls.includes(u)) urls.push(u);
    }
  }
  if (!urls.length) return null;
  const title = String(music.title || '').trim().slice(0, 80);
  const author = typeof music.author === 'string'
    ? music.author.trim().slice(0, 80)
    : String((music.author && music.author.name) || '').trim().slice(0, 80);
  return { urls, title, author };
}

function buildDouyinImageInfo(item, id) {
  const rawImages = Array.isArray(item && item.images) ? item.images : [];
  const images = [];
  for (const raw of rawImages) {
    const urls = imageUrlsFor(raw);
    if (!urls.length) continue;
    images.push({
      urls,
      width: Number(raw && raw.width) || 0,
      height: Number(raw && raw.height) || 0,
    });
  }
  if (!images.length) return null;
  const video = (item && item.video) || {};
  const desc = String(item.desc || '').trim();
  const firstLine = (desc.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '').trim();
  const title = (firstLine || `抖音图文 ${id}`).slice(0, 200);
  const author = item.author || {};
  const uploader = String(author.nickname || '').trim().slice(0, 80);
  const thumbnail = firstUrl(video.cover) || images[0].urls[0];
  const rawDuration = Number(video.duration) || 0;
  const duration = rawDuration > 3600 ? Math.round(rawDuration / 1000) : Math.round(rawDuration);
  const music = buildDouyinMusic(item);
  // 与视频一致：媒体请求不带 Referer，避免部分 CDN 节点返回 403。
  const httpHeaders = { 'User-Agent': UA_MOBILE };
  const info = {
    _type: 'images',
    id,
    title,
    description: desc,
    uploader,
    uploader_id: String(author.short_id || author.uid || ''),
    duration,
    thumbnail,
    webpage_url: `https://www.douyin.com/note/${id}`,
    extractor: 'DouyinShare',
    extractor_key: 'DouyinShare',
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
    duration,
    ratio: 'original',
    httpHeaders,
    images,
    music,
  };
}

function buildDouyinInfo(item, quality = '1080p') {
  const id = String(item && item.aweme_id ? item.aweme_id : '').trim();
  if (!id) return null;
  // 图文作品：优先按图片 + 背景音乐保存（即使 item.video.play_addr 有合成的轮播视频地址也不走 yt-dlp，
  // 那个地址在下载阶段常返回空数据：Did not get any data blocks）。
  if (Array.isArray(item.images) && item.images.length > 0) {
    return buildDouyinImageInfo(item, id);
  }
  const video = (item && item.video) || {};
  const playUrl = buildDouyinPlayUrl(item, quality);
  if (!playUrl) return null;
  const desc = String(item.desc || '').trim();
  const firstLine = (desc.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '').trim();
  const title = (firstLine || `抖音视频 ${id}`).slice(0, 200);
  const author = item.author || {};
  const uploader = String(author.nickname || '').trim().slice(0, 80);
  const thumbnail = firstUrl(video.cover);
  const rawDuration = Number(video.duration) || 0;
  const duration = rawDuration > 3600 ? Math.round(rawDuration / 1000) : Math.round(rawDuration);
  const height = QUALITY_HEIGHT[quality] || QUALITY_HEIGHT['1080p'];
  const width = Math.round((height * 16) / 9);
  const ratio = QUALITY_RATIO[quality] || QUALITY_RATIO['1080p'];
  // 媒体请求不要带 Referer：部分 douyinvod CDN 节点对带 douyin.com Referer 的请求直接返回 403，
  // 不带 Referer 时正常视频与这类节点都能下载（分享页解析请求仍带 Referer）。
  const httpHeaders = { 'User-Agent': UA_MOBILE };

  const info = {
    _type: 'video',
    id,
    title,
    description: desc,
    uploader,
    uploader_id: String(author.short_id || author.uid || ''),
    duration,
    thumbnail,
    webpage_url: `https://www.douyin.com/video/${id}`,
    extractor: 'DouyinShare',
    extractor_key: 'DouyinShare',
    http_headers: httpHeaders,
    formats: [
      {
        format_id: `douyin-${ratio}`,
        url: playUrl,
        ext: 'mp4',
        width,
        height,
        vcodec: 'avc1',
        acodec: 'mp4a',
        http_headers: httpHeaders,
      },
    ],
  };
  return { kind: 'video', info, id, title, uploader, thumbnail, duration, ratio };
}

async function resolveDouyinTarget(url, fetchImpl) {
  const direct = douyinIdFromUrl(url);
  if (direct) return { id: direct, kind: douyinKindFromUrl(url) };
  const doFetch = fetchImpl || fetch;
  let current = String(url || '').trim();
  for (let hop = 0; hop < 4; hop += 1) {
    let res;
    try {
      res = await doFetch(current, {
        redirect: 'manual',
        headers: { 'User-Agent': UA_MOBILE },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      return null;
    }
    const loc = res.headers.get('location');
    if (!loc) break;
    try {
      current = new URL(loc, current).toString();
    } catch {
      break;
    }
    const id = douyinIdFromUrl(current);
    if (id) return { id, kind: douyinKindFromUrl(current) };
  }
  const id = douyinIdFromUrl(current);
  return id ? { id, kind: douyinKindFromUrl(current) } : null;
}

async function resolveDouyinVideo(url, options = {}) {
  const { quality = '1080p', cookieFile = '', fetchImpl } = options;
  const doFetch = fetchImpl || fetch;
  const target = await resolveDouyinTarget(url, doFetch);
  if (!target) {
    return { ok: false, error: '没有识别到抖音视频 ID，请确认复制的是完整的抖音视频链接。' };
  }
  const { id } = target;
  const headers = { 'User-Agent': UA_MOBILE, Referer: REFERER };
  const cookieHeader = cookieHeaderFromFile(cookieFile);
  if (cookieHeader) headers.Cookie = cookieHeader;
  // 图文作品优先 /share/note/，视频优先 /share/video/；旧分享页两种 ID 都能返回数据，拿不到条目时再试另一个。
  const kinds = target.kind === 'note' ? ['note', 'video'] : ['video', 'note'];
  let failure = null;
  for (const kind of kinds) {
    let res;
    try {
      res = await doFetch(`${SHARE_BASE}${kind}/${id}/`, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      if (!failure) failure = { ok: false, error: '读取抖音视频信息失败，请检查网络后重试。' };
      continue;
    }
    if (!res.ok) {
      if (res.status === 412 || res.status === 429) {
        return { ok: false, error: `抖音提示操作过于频繁（HTTP ${res.status}），请稍后再试。`, risk: true };
      }
      if (!failure) {
        failure = { ok: false, error: res.status === 404 ? '视频不可用、已失效或已被作者删除。' : `抖音视频页返回 ${res.status}，请稍后重试。` };
      }
      continue;
    }
    let html = '';
    try {
      html = await res.text();
    } catch {
      if (!failure) failure = { ok: false, error: '读取抖音视频信息失败，请重试。' };
      continue;
    }
    const router = extractRouterData(html);
    const item = pickItemFromRouter(router);
    if (!item) {
      if (/captcha|verify|slider|baxia|waf|验证码|安全验证/i.test(html)) {
        return { ok: false, error: '抖音要求完成安全验证，请稍后再试。', risk: true };
      }
      if (!failure) failure = { ok: false, error: '视频不可用、已失效或需要验证后再试。' };
      continue;
    }
    const built = buildDouyinInfo(item, quality);
    if (!built) {
      return { ok: false, error: '没有拿到可用的抖音视频或图文地址，请稍后重试。' };
    }
    return { ok: true, ...built };
  }
  return failure || { ok: false, error: '视频不可用、已失效或需要验证后再试。' };
}

module.exports = {
  douyinIdFromUrl,
  extractRouterData,
  pickItemFromRouter,
  buildDouyinPlayUrl,
  buildDouyinInfo,
  resolveDouyinVideo,
  UA_MOBILE,
};
