'use strict';

// 每个版本的更新说明：每次发布新版本时在 RELEASE_NOTES 里追加一条（key 与 package.json 的 version 一致）。
// 应用启动后若发现 settings.lastSeenVersion 与当前版本不同，会在主界面弹出一次「本次更新内容」，
// 用户点击「我知道了」后把当前版本记入 lastSeenVersion，之后不再重复弹出。
const RELEASE_NOTES = {
  '0.5.3': {
    title: '本次更新内容',
    items: [
      '新增「长按拖动输入条」教程动画：演示长按约 1 秒进入可拖动状态、沿任务栏移动、松手记住位置（使用教程现为 5 个动画）。',
      '输入条最小宽度从 300 px 降到 180 px，更省任务栏空间；在设置里拖动宽度滑块时，任务栏输入条会实时变宽变窄，松手才保存。',
      '输入条动效与毛玻璃升级：统一动效时长与缓动，进度条和蓄力线改用更省性能的方式绘制，下载、暂停、拖动时自动降低毛玻璃开销，更顺滑。',
      '安装包与占用大幅精简：系统探针改为 Go 单文件、ffmpeg/ffprobe 换成精简版，安装包约 197 MB → 137 MB，解压后约 609 MB → 386 MB（需全量更新生效）。',
      '启动与常驻优化：启动时不再同步校验或删除更新包；主面板改为按需创建、隐藏 5 分钟后自动回收（有任务时延后）；减少无效界面刷新。',
      '修复个别抖音视频下载失败（提示「平台拒绝了请求」/ HTTP 403）：媒体下载请求不再携带多余的 Referer。',
      '修复多处输入条与全屏问题：180 px 窄宽度时省略号不显示或误进入编辑、主面板偶发白边、剪映等全屏预览时输入条不隐藏、全屏游戏切副屏/失焦时输入条冒出、Win11 居中任务栏下拖不到左半边；fluent / gauge 皮肤输入条改为单行显示。',
    ],
  },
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
