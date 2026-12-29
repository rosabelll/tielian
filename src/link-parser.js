'use strict';

const { neteaseTargetFromUrl } = require('./netease');
const { URL_PATTERN_SOURCE, LOOKS_LIKE_URL_SOURCE } = require('./shared-constants');

const URL_PATTERN = new RegExp(URL_PATTERN_SOURCE, 'gi');
const LOOKS_LIKE_URL = new RegExp(LOOKS_LIKE_URL_SOURCE, 'i');
const URL_TRAILING = /[),.;!?，。；！？、：）】」』》]+$/;

const PLATFORMS = {
  bilibili: {
    id: 'bilibili',
    label: 'B站',
    accent: '#fb7299',
    hosts: ['bilibili.com', 'b23.tv', 'bilibili.tv'],
  },
  douyin: {
    id: 'douyin',
    label: '抖音',
    accent: '#161823',
    hosts: ['douyin.com', 'iesdouyin.com'],
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    label: '小红书',
    accent: '#ff2442',
    hosts: ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn', 'rednote.com'],
  },
  netease: {
    id: 'netease',
    label: '网易云音乐',
    accent: '#e60026',
    hosts: ['music.163.com', '163cn.tv'],
  },
};

function isHostOrSubdomain(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function normalizeCandidate(raw) {
  let candidate = String(raw || '').trim();
  candidate = candidate.replace(URL_TRAILING, '');
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function platformForHost(hostname) {
  const host = hostname.toLowerCase();
  for (const platform of Object.values(PLATFORMS)) {
    if (platform.hosts.some((domain) => isHostOrSubdomain(host, domain))) return platform;
  }
  return null;
}

function extractId(platform, url) {
  if (platform.id === 'bilibili') {
    const bv = url.pathname.match(/\/video\/(BV[a-zA-Z0-9]+)/i);
    if (bv) return bv[1];
    const av = url.pathname.match(/\/video\/av(\d+)/i);
    if (av) return `av${av[1]}`;
    const ep = url.pathname.match(/\/bangumi\/play\/((?:ep|ss)\d+)/i);
    if (ep) return ep[1];
    return '';
  }
  if (platform.id === 'douyin') {
    const video = url.pathname.match(/\/video\/(\d+)/);
    if (video) return video[1];
    const modal = url.searchParams.get('modal_id');
    if (modal && /^\d+$/.test(modal)) return modal;
    const note = url.pathname.match(/\/(?:note|slides)\/(\d+)/);
    if (note) return note[1];
    return '';
  }
  if (platform.id === 'xiaohongshu') {
    const note = url.pathname.match(/\/(?:explore|discovery\/item|item|notes?)\/([0-9a-f]{24})(?:[/?#]|$)/i);
    if (note) return note[1];
    return '';
  }
  if (platform.id === 'netease') {
    const target = neteaseTargetFromUrl(url.toString());
    return target && target.kind !== 'unsupported' ? target.id : '';
  }
  return '';
}

function neteaseMediaTypeOf(url) {
  const target = neteaseTargetFromUrl(url.toString());
  return target ? target.kind : '';
}

/**
 * Extract all supported Bilibili / Douyin / Xiaohongshu links from arbitrary text.
 */
function parseAllLinks(text) {
  const source = String(text || '');
  const matches = source.match(URL_PATTERN);
  if (!matches) return [];
  const seen = new Set();
  const links = [];
  for (const match of matches) {
    const url = normalizeCandidate(match);
    if (!url) continue;
    const platform = platformForHost(url.hostname);
    if (!platform) continue;
    const href = url.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    const isShortLink = (platform.id === 'bilibili' && url.hostname.toLowerCase() === 'b23.tv')
      || (platform.id === 'xiaohongshu' && (url.hostname.toLowerCase() === 'xhslink.com' || url.hostname.toLowerCase() === 'xhslink.cn'))
      || (platform.id === 'netease' && url.hostname.toLowerCase() === '163cn.tv');
    const link = {
      valid: true,
      url: href,
      platform: platform.id,
      platformLabel: platform.label,
      accent: platform.accent,
      id: extractId(platform, url),
      isShortLink,
    };
    if (platform.id === 'netease') link.mediaType = neteaseMediaTypeOf(url);
    links.push(link);
  }
  return links;
}

/**
 * Extract the first supported Bilibili / Douyin / Xiaohongshu link from arbitrary text.
 * Returns null when there is no recognized link.
 */
function parseLink(text) {
  const links = parseAllLinks(text);
  return links.length > 0 ? links[0] : null;
}

function looksLikeUrl(text) {
  return LOOKS_LIKE_URL.test(String(text || ''));
}

module.exports = {
  PLATFORMS,
  parseLink,
  parseAllLinks,
  looksLikeUrl,
  platformForHost,
};
