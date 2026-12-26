'use strict';

// 主进程（require）与渲染页面（<script> 挂到 window.TIELIAN_SHARED）共用的纯数据常量，
// 避免同一份平台列表、清晰度文案、近期下载窗口在多处各写一遍后逐渐不一致。
(function initSharedConstants(root, factory) {
  const data = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = data;
  } else {
    root.TIELIAN_SHARED = data;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildSharedConstants() {
  const RECENT_DOWNLOAD_WINDOW_MS = 10 * 60 * 1000;
  const PLATFORMS = ['bilibili', 'douyin', 'xiaohongshu', 'netease'];
  const VIDEO_QUALITY_OPTIONS = ['best', '1080p', '720p', '480p'];
  const VIDEO_QUALITY_LABELS = {
    best: '最高画质',
    '1080p': '1080P 优先',
    '720p': '720P 优先',
    '480p': '480P 省流',
  };
  // 清晰度选项映射到网易云音乐音质：最高=无损优先，1080P=320K，720P=192K，480P=128K。
  const MUSIC_QUALITY_LABELS = {
    best: '无损优先',
    '1080p': '320K',
    '720p': '192K',
    '480p': '128K',
  };
  const PLATFORM_HOSTS_SOURCE = 'bilibili\\.com|b23\\.tv|douyin\\.com|iesdouyin\\.com|xiaohongshu\\.com|xhslink\\.com|xhslink\\.cn|rednote\\.com|(?:[a-z0-9-]+\\.)?music\\.163\\.com|163cn\\.tv';
  // 裸域名前不能紧跟字母/数字/点/横线，避免把 mybilibili.com/video/... 误识别成 bilibili.com。
  const LOOKS_LIKE_URL_SOURCE = `(?:https?:\\/\\/|(?<![A-Za-z0-9.-])(?:www\\.)?(?:${PLATFORM_HOSTS_SOURCE})\\/)`;
  const URL_PATTERN_SOURCE = `${LOOKS_LIKE_URL_SOURCE}[^\\s<>"'\`\\u4e00-\\u9fff]+`;
  return {
    RECENT_DOWNLOAD_WINDOW_MS,
    PLATFORMS,
    VIDEO_QUALITY_OPTIONS,
    VIDEO_QUALITY_LABELS,
    MUSIC_QUALITY_LABELS,
    LOOKS_LIKE_URL_SOURCE,
    URL_PATTERN_SOURCE,
  };
});
