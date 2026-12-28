'use strict';

const fs = require('node:fs');

const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const REFERER = 'https://www.douyin.com/';
const SHARE_URL = 'https://www.iesdouyin.com/share/video/';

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
  const pathMatch = parsed.pathname.match(/\/(?:video|note|share\/video|share\/note)\/(\d{10,})/);
  return pathMatch ? pathMatch[1] : '';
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

function buildDouyinInfo(item, quality = '1080p') {
  const id = String(item && item.aweme_id ? item.aweme_id : '').trim();
  if (!id) return null;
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
  return { info, id, title, uploader, thumbnail, duration, ratio };
}

async function resolveDouyinId(url, fetchImpl) {
  const direct = douyinIdFromUrl(url);
  if (direct) return direct;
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
      return '';
    }
    const loc = res.headers.get('location');
    if (!loc) break;
    try {
      current = new URL(loc, current).toString();
    } catch {
      break;
    }
    const id = douyinIdFromUrl(current);
    if (id) return id;
  }
  return douyinIdFromUrl(current);
}

async function resolveDouyinVideo(url, options = {}) {
  const { quality = '1080p', cookieFile = '', fetchImpl } = options;
  const doFetch = fetchImpl || fetch;
  const id = await resolveDouyinId(url, doFetch);
  if (!id) {
    return { ok: false, error: '没有识别到抖音视频 ID，请确认复制的是完整的抖音视频链接。' };
  }
  const headers = { 'User-Agent': UA_MOBILE, Referer: REFERER };
  const cookieHeader = cookieHeaderFromFile(cookieFile);
  if (cookieHeader) headers.Cookie = cookieHeader;
  let res;
  try {
    res = await doFetch(`${SHARE_URL}${id}/`, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    return { ok: false, error: `读取抖音视频信息失败，请检查网络后重试。` };
  }
  if (!res.ok) {
    if (res.status === 412 || res.status === 429) {
      return { ok: false, error: `抖音提示操作过于频繁（HTTP ${res.status}），请稍后再试。`, risk: true };
    }
    return { ok: false, error: res.status === 404 ? '视频不可用、已失效或已被作者删除。' : `抖音视频页返回 ${res.status}，请稍后重试。` };
  }
  let html = '';
  try {
    html = await res.text();
  } catch {
    return { ok: false, error: '读取抖音视频信息失败，请重试。' };
  }
  const router = extractRouterData(html);
  const item = pickItemFromRouter(router);
  if (!item) {
    if (/captcha|verify|slider|baxia|waf|验证码|安全验证/i.test(html)) {
      return { ok: false, error: '抖音要求完成安全验证，请稍后再试。', risk: true };
    }
    return { ok: false, error: '视频不可用、已失效或需要验证后再试。' };
  }
  const built = buildDouyinInfo(item, quality);
  if (!built) {
    return { ok: false, error: '没有拿到可用的抖音视频播放地址，请稍后重试。' };
  }
  return { ok: true, ...built };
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
