'use strict';

// 每个版本的更新说明：每次发布新版本时在 RELEASE_NOTES 里追加一条（key 与 package.json 的 version 一致）。
// 应用启动后若发现 settings.lastSeenVersion 与当前版本不同，会在主界面弹出一次「本次更新内容」，
// 用户点击「我知道了」后把当前版本记入 lastSeenVersion，之后不再重复弹出。
const RELEASE_NOTES = {
  '0.5.2': {
    title: '本次更新内容',
    items: [
      '新增「使用教程」：在 设置 → 使用教程 中提供 4 个极简动画演示，涵盖一键保存、粘贴与清晰度、扫码登录、任务与文件。',
      '全新安装 0.5.2 的用户首次打开软件会自动展示使用教程；从低版本升级的用户不弹出，之后可随时在 设置 → 使用教程 中查看。',
      '设置页右上角的关闭按钮改为隐藏到托盘（与主界面一致），左上角新增返回按钮回到主界面。',
    ],
  },
  '0.5.1': {
    title: '本次更新内容',
    items: [
      '新增网易云音乐下载：支持单曲、歌单、专辑批量入队，清晰度映射为 无损优先 / 320K / 192K / 128K。',
      '新增网易云音乐登录：在官方网页登录窗口扫码登录后，可下载自己账号权限内的会员歌曲。',
      '修复抖音扫码登录时弹出「需要使用新应用以打开此 bitbrowser 链接」的问题。',
      '优化抖音扫码登录：二维码出现时间从约 11 秒缩短到约 5 秒，扫码后确认登录也更快。',
      '任务栏输入条加入弹性动画，并修复打开开始菜单时输入条位置跳动的问题。',
    ],
  },
};

function releaseNotesFor(version) {
  const key = String(version || '').trim().replace(/^v/i, '');
  const entry = RELEASE_NOTES[key];
  if (!entry) return null;
  const items = Array.isArray(entry.items)
    ? entry.items.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  if (!items.length) return null;
  return {
    version: key,
    title: String(entry.title || '本次更新内容'),
    items,
  };
}

module.exports = { RELEASE_NOTES, releaseNotesFor };
