'use strict';

// 使用教程场景数据：主进程（require 供测试读取）与渲染页面（<script> 挂到 window.TIELIAN_TUTORIAL）共用。
// 每个场景对应 assets/tutorial/ 下的一段极简线稿循环 GIF，文字说明放在图片外。
(function initTutorials(root, factory) {
  const data = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = data;
  } else {
    root.TIELIAN_TUTORIAL = data;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildTutorials() {
  const TUTORIAL_SCENES = [
    {
      id: 'save-link',
      tab: '一键保存',
      title: '复制链接，单击输入条保存',
      description: '复制视频分享链接后，单击任务栏上的输入条，就会自动保存到本地，不用打开面板。',
      gif: '../assets/tutorial/save-link.gif',
    },
    {
      id: 'move-bar',
      tab: '移动输入条',
      title: '长按输入条，可以拖动位置',
      description: '在任务栏的输入条上按住左键约 1 秒，等它亮起后就能左右拖动，也可以拖到另一块屏幕；松手后位置会被记住。',
      gif: '../assets/tutorial/move-bar.gif',
    },
    {
      id: 'panel-quality',
      tab: '粘贴与清晰度',
      title: '粘贴链接，选好清晰度再保存',
      description: '打开面板，按 Ctrl+V 粘贴链接，预览后选择清晰度，再点「保存到本地」。',
      gif: '../assets/tutorial/panel-quality.gif',
    },
    {
      id: 'login-account',
      tab: '扫码登录',
      title: '扫码登录账号，解锁更高画质',
      description: '在 设置 → 账号登录 里扫码（主流视频与音乐平台都支持），登录后下载会自动带上账号权限。',
      gif: '../assets/tutorial/login-account.gif',
    },
    {
      id: 'tasks-folder',
      tab: '任务与文件',
      title: '查看下载进度，打开保存位置',
      description: '面板的任务列表会实时显示下载进度；下载完成后，点底部的保存路径就能打开下载文件夹。',
      gif: '../assets/tutorial/tasks-folder.gif',
    },
  ];
  return { TUTORIAL_SCENES };
});
