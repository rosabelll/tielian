'use strict';

const fs = require('node:fs');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';
const VIEW_API = 'https://api.bilibili.com/x/web-interface/view';
const PLAY_API = 'https://api.bilibili.com/x/player/playurl';

const QUALITY_QN = {
  best: 127,
  '1080p': 80,
  '720p': 64,
  '480p': 32,
};

const QUALITY_MAX_HEIGHT = {
  best: 4320,
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
};

const QUALITY_HEIGHT = {
  best: 1080,
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
};

function isBilibiliHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'bilibili.com' || h.endsWith('.bilibili.com') || h === 'b23.tv' || h.endsWith('.b23.tv');
}

function bilibiliTargetFromUrl(urlText) {
  const text = String(urlText || '').trim();
  const match = text.match(/https?:\/\/[^\s，。！？、"'<>]+/i);
  const raw = match ? match[0] : text;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (!isBilibiliHost(parsed.hostname)) return null;
  let bvid = '';
  const bvMatch = parsed.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
  if (bvMatch) bvid = bvMatch[1];
  let aid = '';
  const avMatch = parsed.pathname.match(/\/video\/av(\d+)/i);
  if (avMatch) aid = avMatch[1];
  const pageRaw = parseInt(parsed.searchParams.get('p') || '1', 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  return { bvid, aid, page };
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
    if (domain !== 'bilibili.com' && !domain.endsWith('.bilibili.com')) continue;
    const name = cols[5];
    const value = cols[6];
    if (!name) continue;
    parts.push(`${name}=${value}`);
  }
  return parts.join('; ');
}

function streamUrls(stream) {
  if (!stream) return [];
  const urls = [];
  for (const key of ['baseUrl', 'base_url', 'url']) {
    if (typeof stream[key] === 'string' && stream[key]) urls.push(stream[key]);
  }
  for (const key of ['backupUrl', 'backup_url']) {
    if (Array.isArray(stream[key])) urls.push(...stream[key].filter((u) => typeof u === 'string' && u));
  }
  return [...new Set(urls.filter((u) => /^https?:\/\//i.test(u)))];
}

function parseFps(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.includes('/')) {
    const [a, b] = text.split('/').map(Number);
    return Number.isFinite(a) && Number.isFinite(b) && b ? Number((a / b).toFixed(3)) : null;
  }
  const n = Number(text);
  if (!Number.isFinite(n)) return null;
  // Some responses expose fixed-point fps scaled by 1000 (e.g. "30000").
  if (n > 1000) return Number((n / 1000).toFixed(3));
  return n;
}

function chooseVideoStream(videos, quality) {
  const list = Array.isArray(videos) ? videos.filter((v) => v && (v.baseUrl || v.base_url || v.url)) : [];
  if (!list.length) return null;
  const maxHeight = QUALITY_MAX_HEIGHT[quality] || QUALITY_MAX_HEIGHT['1080p'];
  const inRange = list.filter((v) => {
    const h = Number(v.height) || 0;
    return h > 0 && h <= maxHeight;
  });
  const pool = inRange.length ? inRange : list.slice();
  const codecRank = (codecs) => {
    const c = String(codecs || '').toLowerCase();
    if (c.startsWith('avc1')) return 0;
    if (c.startsWith('hev1') || c.startsWith('hvc1')) return 1;
    if (c.startsWith('av01')) return 2;
    return 3;
  };
  pool.sort((a, b) => {
    const hd = (Number(b.height) || 0) - (Number(a.height) || 0);
    if (hd) return hd;
    const wd = (Number(b.width) || 0) - (Number(a.width) || 0);
    if (wd) return wd;
    const cd = codecRank(a.codecs) - codecRank(b.codecs);
    if (cd) return cd;
    return (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0);
  });
  return pool[0];
}

function chooseAudioStream(audios) {
  const list = Array.isArray(audios) ? audios.filter((a) => a && (a.baseUrl || a.base_url || a.url)) : [];
  if (!list.length) return null;
  const pool = list.slice();
  // Prefer mp4a (m4a) audio; fall back to anything available.
  const m4a = pool.filter((a) => String(a.codecs || a.mimeType || a.mime_type || '').toLowerCase().includes('mp4a'));
  const source = m4a.length ? m4a : pool;
  source.sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0));
  return source[0];
}

async function probeUrl(url, options = {}) {
  const { headers, timeoutMs = 3500, rangeBytes = 131072, fetchImpl, minBytes = 16384 } = options;
  const doFetch = fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(url, {
      headers: { ...headers, Range: `bytes=0-${rangeBytes - 1}` },
      signal: controller.signal,
    });
    if (!res.ok && res.status !== 206) return { ok: false, status: res.status };
    let bytes = 0;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      while (bytes < minBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value ? value.byteLength : 0;
      }
      try { await reader.cancel(); } catch { /* ignore */ }
    } else {
      const buf = await res.arrayBuffer();
      bytes = buf.byteLength || 0;
    }
    return { ok: bytes > 0 || res.status === 206, bytes };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
    try { controller.abort(); } catch { /* ignore */ }
  }
}

/**
 * Probe all candidate URLs concurrently and return the first one that
 * starts returning bytes. Falls back to the first candidate if all fail
 * (yt-dlp will then retry on its own).
 */
async function pickFastestUrl(urls, options = {}) {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : [];
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  const probes = list.map((url) =>
    probeUrl(url, options).then((result) => {
      if (!result.ok) throw new Error('probe failed');
      return url;
    })
  );
  try {
    return await Promise.any(probes);
  } catch {
    return list[0];
  }
}

function pageTitle(data, pages, page) {
  const base = String(data.title || '').trim();
  if (!pages || pages.length <= 1) return base || '未命名视频';
  const current = pages[Math.min(page, pages.length) - 1] || pages[0];
  const part = String(current && current.part ? current.part : '').trim();
  const suffix = ` P${current && current.page ? current.page : page}${part ? ` ${part}` : ''}`;
  return `${base}${suffix}`.trim().slice(0, 240);
}

function buildBilibiliInfo({ data, pageInfo, videoStream, videoUrl, audioStream, audioUrl, quality = '1080p' }) {
  const bvid = String((data && data.bvid) || '').trim();
  const aid = String((data && data.aid) || '').trim();
  if (!bvid && !aid) return null;
  if (!videoStream || !videoUrl) return null;
  const pages = Array.isArray(data.pages) && data.pages.length ? data.pages : null;
  const page = Number(pageInfo && pageInfo.page) || 1;
  const multi = !!(pages && pages.length > 1);
  const title = pageTitle(data, pages, page);
  const owner = (data && data.owner) || {};
  const duration = Number(pageInfo && pageInfo.duration) || Number(data && data.duration) || 0;
  const thumbnail = String((data && data.pic) || '').trim();
  const httpHeaders = { 'User-Agent': UA, Referer: REFERER };
  const webpageUrl = `https://www.bilibili.com/video/${bvid || `av${aid}`}${multi ? `?p=${page}` : ''}`;
  const id = multi ? `${bvid || `av${aid}`}_p${page}` : (bvid || `av${aid}`);

  const formats = [];
  const vHeight = Number(videoStream.height) || QUALITY_HEIGHT[quality] || 1080;
  const vWidth = Number(videoStream.width) || Math.round((vHeight * 16) / 9);
  formats.push({
    format_id: `bili-${videoStream.id || vHeight}-${vHeight}`,
    url: videoUrl,
    ext: 'mp4',
    width: vWidth,
    height: vHeight,
    fps: parseFps(videoStream.frameRate) || undefined,
    vcodec: String(videoStream.codecs || 'avc1'),
    acodec: audioStream ? 'none' : 'mp4a',
    tbr: Number(videoStream.bandwidth) ? Number(videoStream.bandwidth) / 1000 : undefined,
    filesize: Number(videoStream.size) || undefined,
    http_headers: httpHeaders,
  });

  if (audioStream && audioUrl) {
    formats.push({
      format_id: `bili-${audioStream.id || 'audio'}`,
      url: audioUrl,
      ext: 'm4a',
      vcodec: 'none',
      acodec: String(audioStream.codecs || 'mp4a.40.2'),
      tbr: Number(audioStream.bandwidth) ? Number(audioStream.bandwidth) / 1000 : undefined,
      filesize: Number(audioStream.size) || undefined,
      http_headers: httpHeaders,
    });
  }

  const info = {
    _type: 'video',
    id,
    title,
    description: String((data && data.desc) || '').trim(),
    uploader: String(owner.name || '').trim().slice(0, 80),
    uploader_id: String(owner.mid || ''),
    duration,
    thumbnail,
    webpage_url: webpageUrl,
    extractor: 'BiliBili',
    extractor_key: 'BiliBili',
    http_headers: httpHeaders,
    formats,
  };
  return { info, id, title, uploader: info.uploader, thumbnail, duration };
}

async function resolveTarget(url, fetchImpl) {
  const direct = bilibiliTargetFromUrl(url);
  if (direct && (direct.bvid || direct.aid)) return direct;
  const doFetch = fetchImpl || fetch;
  let current = String(url || '').trim();
  for (let hop = 0; hop < 4; hop += 1) {
    let res;
    try {
      res = await doFetch(current, {
        redirect: 'manual',
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      return direct;
    }
    const loc = res.headers.get('location');
    if (!loc) break;
    try {
      current = new URL(loc, current).toString();
    } catch {
      break;
    }
    const next = bilibiliTargetFromUrl(current);
    if (next && (next.bvid || next.aid)) return next;
  }
  return direct;
}

async function fetchJson(url, headers, doFetch, timeoutMs = 20000) {
  const res = await doFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function resolveBilibiliVideo(url, options = {}) {
  const {
    quality = '1080p',
    cookieFile = '',
    fetchImpl,
    probeTimeoutMs = 3500,
    skipProbe = false,
  } = options;
  const doFetch = fetchImpl || fetch;
  const target = await resolveTarget(url, doFetch);
  if (!target || (!target.bvid && !target.aid)) {
    return { ok: false, error: '没有识别到 B站 视频 ID，请确认复制的是完整的视频链接。' };
  }
  const headers = { 'User-Agent': UA, Referer: REFERER, Accept: 'application/json, text/plain, */*' };
  const cookieHeader = cookieHeaderFromFile(cookieFile);
  if (cookieHeader) headers.Cookie = cookieHeader;

  let view;
  try {
    const query = target.bvid ? `bvid=${encodeURIComponent(target.bvid)}` : `aid=${encodeURIComponent(target.aid)}`;
    view = await fetchJson(`${VIEW_API}?${query}`, headers, doFetch);
  } catch (error) {
    if (/HTTP (412|429)/.test(String(error && error.message))) {
      return { ok: false, error: 'B站提示请求过于频繁，请稍后再试。', risk: true };
    }
    return { ok: false, error: '读取 B站 视频信息失败，请检查网络后重试。' };
  }
  if (!view || view.code !== 0 || !view.data) {
    const code = Number(view && view.code);
    if (code === -404 || code === 62002 || code === 62004) {
      return { ok: false, error: '视频不可用、已失效或已被作者删除。' };
    }
    if (code === -403 || code === 62006) {
      return { ok: false, error: '当前账号无权访问该视频。' };
    }
    if (code === -412 || code === -799 || code === -352 || code === -509) {
      const label = code === -412 ? '请求被拦截' : (code === -352 ? '风控校验失败' : '请求过于频繁');
      return { ok: false, error: `B站提示${label}（${code}），请稍后再试。`, risk: true };
    }
    return { ok: false, error: String((view && view.message) || '读取 B站 视频信息失败，请稍后重试。') };
  }
  const data = view.data;
  const pages = Array.isArray(data.pages) && data.pages.length
    ? data.pages
    : [{ cid: data.cid, page: 1, part: data.title, duration: data.duration }];
  const pageIndex = Math.min(Math.max(1, target.page), pages.length) - 1;
  const pageInfo = pages[pageIndex] || pages[0];
  const cid = pageInfo && pageInfo.cid;
  if (!cid) return { ok: false, error: '没有获取到视频分P信息，请稍后重试。' };

  const qn = QUALITY_QN[quality] || QUALITY_QN['1080p'];
  const bvidParam = target.bvid || data.bvid || '';
  const aidParam = target.aid || data.aid || '';
  const playQuery = `${bvidParam ? `bvid=${encodeURIComponent(bvidParam)}` : `aid=${encodeURIComponent(aidParam)}`}` +
    `&cid=${encodeURIComponent(cid)}&qn=${qn}&fnval=4048&fnver=0&fourk=1`;
  let play;
  try {
    play = await fetchJson(`${PLAY_API}?${playQuery}`, headers, doFetch);
  } catch (error) {
    if (/HTTP (412|429)/.test(String(error && error.message))) {
      return { ok: false, error: 'B站提示请求过于频繁，请稍后再试。', risk: true };
    }
    return { ok: false, error: '获取 B站 播放地址失败，请检查网络后重试。' };
  }
  if (!play || play.code !== 0 || !play.data) {
    const playCode = Number(play && play.code);
    if (playCode === -412 || playCode === -799 || playCode === -352 || playCode === -509) {
      const label = playCode === -412 ? '请求被拦截' : (playCode === -352 ? '风控校验失败' : '请求过于频繁');
      return { ok: false, error: `B站提示${label}（${playCode}），请稍后再试。`, risk: true };
    }
    return { ok: false, error: String((play && play.message) || '获取 B站 播放地址失败，请稍后重试。') };
  }
  const playData = play.data;
  const dash = playData.dash;

  // Progressive fallback (old videos or restricted clients): durl is a single mp4 with audio.
  if (!dash || (!Array.isArray(dash.video) || !dash.video.length)) {
    const durl = Array.isArray(playData.durl) ? playData.durl : [];
    const first = durl[0];
    if (first && first.url) {
      const httpHeaders = { 'User-Agent': UA, Referer: REFERER };
      const candidates = streamUrls(first);
      const picked = skipProbe ? candidates[0] : await pickFastestUrl(candidates, { headers: httpHeaders, timeoutMs: probeTimeoutMs, fetchImpl: doFetch });
      const heightMap = { 127: 4320, 126: 1080, 125: 1080, 120: 2160, 116: 1080, 112: 1080, 80: 1080, 64: 720, 32: 480, 16: 360 };
      const height = heightMap[Number(playData.quality)] || QUALITY_HEIGHT[quality] || 1080;
      const title = pageTitle(data, pages, pageIndex + 1);
      const multi = pages.length > 1;
      const id = multi ? `${bvidParam || `av${aidParam}`}_p${pageIndex + 1}` : (bvidParam || `av${aidParam}`);
      const info = {
        _type: 'video',
        id,
        title,
        description: String(data.desc || '').trim(),
        uploader: String((data.owner && data.owner.name) || '').trim().slice(0, 80),
        uploader_id: String((data.owner && data.owner.mid) || ''),
        duration: Number(pageInfo.duration) || Number(data.duration) || 0,
        thumbnail: String(data.pic || '').trim(),
        webpage_url: `https://www.bilibili.com/video/${bvidParam || `av${aidParam}`}${multi ? `?p=${pageIndex + 1}` : ''}`,
        extractor: 'BiliBili',
        extractor_key: 'BiliBili',
        http_headers: httpHeaders,
        formats: [{
          format_id: `bili-${playData.quality || height}`,
          url: picked,
          ext: 'mp4',
          width: height > 720 ? 1920 : Math.round((height * 16) / 9),
          height,
          vcodec: 'avc1',
          acodec: 'mp4a',
          http_headers: httpHeaders,
        }],
      };
      return { ok: true, info, id, title, uploader: info.uploader, thumbnail: info.thumbnail, duration: info.duration };
    }
    return { ok: false, error: '没有拿到可用的 B站 播放地址，请稍后重试或重新登录。' };
  }

  const videos = Array.isArray(dash.video) ? dash.video : [];
  const audios = Array.isArray(dash.audio) ? dash.audio : [];
  const videoStream = chooseVideoStream(videos, quality);
  const audioStream = chooseAudioStream(audios);
  if (!videoStream) return { ok: false, error: '没有拿到可用的 B站 视频流，请稍后重试或重新登录。' };

  const httpHeaders = { 'User-Agent': UA, Referer: REFERER };
  const [videoUrl, audioUrl] = await Promise.all([
    skipProbe
      ? Promise.resolve(streamUrls(videoStream)[0] || '')
      : pickFastestUrl(streamUrls(videoStream), { headers: httpHeaders, timeoutMs: probeTimeoutMs, fetchImpl: doFetch }),
    audioStream
      ? (skipProbe
        ? Promise.resolve(streamUrls(audioStream)[0] || '')
        : pickFastestUrl(streamUrls(audioStream), { headers: httpHeaders, timeoutMs: probeTimeoutMs, fetchImpl: doFetch }))
      : Promise.resolve(''),
  ]);
  if (!videoUrl) return { ok: false, error: '没有拿到可用的 B站 视频地址，请稍后重试或重新登录。' };

  const built = buildBilibiliInfo({
    data: { ...data, bvid: bvidParam, aid: aidParam },
    pageInfo: { ...pageInfo, page: pageIndex + 1 },
    videoStream,
    videoUrl,
    audioStream,
    audioUrl,
    quality,
  });
  if (!built) return { ok: false, error: '没有拿到可用的 B站 播放地址，请稍后重试。' };
  return { ok: true, ...built };
}

module.exports = {
  UA,
  bilibiliTargetFromUrl,
  cookieHeaderFromFile,
  streamUrls,
  chooseVideoStream,
  chooseAudioStream,
  probeUrl,
  pickFastestUrl,
  buildBilibiliInfo,
  resolveBilibiliVideo,
};
