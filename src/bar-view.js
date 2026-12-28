'use strict';

// 输入条视图的单一计算入口：把「主进程推来的 status + 本地状态」换算成一帧要显示的
// 全部内容（状态、文案、图标、进度、队列徽标、环形表盘、输入框与提示）。
// 本文件是纯函数、不碰 DOM，浏览器里挂在 window.TIELIAN_BAR_VIEW 上，
// node:test 里可直接 require 做单元测试；bar-renderer.js 只负责把结果写进 DOM。
(function initBarView(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  } else {
    root.TIELIAN_BAR_VIEW = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildBarView() {
  const SKINS = ['liquid', 'fluent', 'minimal', 'vivid', 'gauge'];
  const PLATFORMS = ['bilibili', 'douyin', 'xiaohongshu', 'netease'];
  const IDLE_SUB = '支持 B站 / 抖音 / 小红书 / 网易云';

  const ICON_PATHS = {
    idle: '<path d="M10.5 13.5a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M13.5 10.5a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
    downloading: '<path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19.5h14"/>',
    pausing: '<path d="M9 5.5v13M15 5.5v13"/>',
    queued: '<path d="M6.5 4.5h11M6.5 19.5h11M8 4.5c0 4.6 8 4.6 8 7.5s-8 2.9-8 7.5M16 4.5c0 4.6-8 4.6-8 7.5s8 2.9 8 7.5"/>',
    cooling: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.6V12l3 2"/>',
    error: '<path d="M12 4.6l8.4 15H3.6L12 4.6z"/><path d="M12 10v3.6"/><circle cx="12" cy="16.6" r=".7" fill="currentColor" stroke="none"/>',
    done: '<path d="M5 12.6l4.4 4.4L19 7.4"/>',
  };

  function glyphMarkup(kind) {
    const inner = ICON_PATHS[kind] || ICON_PATHS.idle;
    return '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  }

  function resolveKind(status) {
    const kind = status && status.kind ? status.kind : 'idle';
    if (kind === 'downloading' && status && status.paused) return 'pausing';
    return kind;
  }

  function subTextFor(kind, detail) {
    if (kind === 'idle') return IDLE_SUB;
    if (kind === 'downloading') return detail || '';
    if (kind === 'pausing') return detail || '已暂停';
    if (kind === 'queued') return detail || '等待开始下载';
    if (kind === 'cooling') return detail || '队列自动暂停';
    if (kind === 'error') return detail || '点击打开面板查看';
    if (kind === 'done') return detail || '已保存到本地';
    return '';
  }

  function metaTextFor(kind, label, detail, percent) {
    if (kind === 'downloading') return [label, detail].filter(Boolean).join(' · ');
    if (kind === 'pausing') return '已暂停 · ' + percent + '%';
    if (kind === 'queued') return [label, detail].filter(Boolean).join(' · ');
    if (kind === 'cooling') return [label, detail].filter(Boolean).join(' · ');
    if (kind === 'error') return ['失败', detail].filter(Boolean).join(' · ');
    if (kind === 'done') return '已完成 · 100%';
    return '';
  }

  function placeholderTextFor(settings) {
    const clickDownload = !settings || settings.barClickDownload !== false;
    return clickDownload ? '复制链接，单击这里下载' : '按 Ctrl+V 粘贴 B站 / 抖音 / 小红书 / 网易云链接…';
  }

  /**
   * @param {object} input
   * @param {object} input.status        主进程 bar-status 快照
   * @param {object} input.settings      当前设置（barClickDownload / barSkin）
   * @param {string} input.skin          当前皮肤（默认取 settings.barSkin）
   * @param {object|null} input.localFlash 未过期的本地提示 { label, kind, detail }
   * @param {boolean} input.dragging     是否正在长按拖动
   * @param {boolean} input.inputDirty   输入框是否被用户编辑过
   * @param {boolean} input.editing       是否已被显式切到编辑态（聚焦输入框）
   * @param {string} input.previousState 上一帧 data-state（用于触发整条轻弹）
   * @param {number} input.previousQueueCount 上一帧显示的排队数量（用于徽标回弹）
   */
  function computeBarView(input) {
    const opts = input || {};
    const status = opts.status || { kind: 'idle', label: '', percent: 0, title: '', detail: '' };
    const settings = opts.settings || {};
    const skin = SKINS.includes(opts.skin) ? opts.skin : (SKINS.includes(settings.barSkin) ? settings.barSkin : 'liquid');
    const local = opts.localFlash || null;
    const dragging = Boolean(opts.dragging);
    const inputDirty = Boolean(opts.inputDirty);
    const editing = Boolean(opts.editing);
    const previousState = opts.previousState || '';
    const previousQueueCount = Math.max(0, Number(opts.previousQueueCount) || 0);

    const actualKind = resolveKind(status);
    const skinKind = dragging ? 'downloading' : actualKind;
    let label = status && status.label ? String(status.label) : '';
    const title = typeof status.title === 'string' ? status.title : '';
    const detail = typeof status.detail === 'string' ? status.detail : '';
    const percent = Math.max(0, Math.min(100, Math.round(Number(status.percent) || 0)));
    const platform = PLATFORMS.includes(status.platform) ? status.platform : 'bilibili';
    const queueCount = Math.max(0, Number(status.queueCount) || 0);

    if (dragging) {
      label = '拖动中';
    } else if (local) {
      label = local.label || '';
    }

    const progress = skinKind === 'done' ? 100 : (skinKind === 'downloading' || skinKind === 'pausing' ? percent : 0);

    // 状态切换时的整条轻弹只在进入 downloading / done / error 且非拖动时触发。
    const kick = !dragging && Boolean(previousState) && previousState !== skinKind
      && ['downloading', 'done', 'error'].includes(skinKind);

    // 文案（sub / meta）始终描述真实任务状态，临时提示只替换右侧 chip 的文案。
    const sub = subTextFor(actualKind, detail);
    let meta = metaTextFor(actualKind, status && status.label ? String(status.label) : '', detail, percent);
    if (dragging) meta = '';

    const downloading = actualKind === 'downloading' || actualKind === 'pausing';
    const queueActive = downloading && queueCount > 0 && !dragging;
    const glyphKind = downloading ? 'downloading' : actualKind;

    // 右侧 chip 内容随皮肤不同：liquid / fluent 下载中显示纯净百分比、空闲显示 Ctrl+V 键帽；
    // minimal 只在出现排队徽标时让位给百分比；其余皮肤显示 bar-status 的 label，gauge 则不显示 chip。
    let chipText = label;
    let chipStyle = '';
    if (skin === 'fluent' || skin === 'liquid') {
      if (actualKind === 'downloading' && !local) {
        chipText = percent + '%';
        chipStyle = 'pct';
      } else if (actualKind === 'idle' && !local && !dragging) {
        chipText = 'Ctrl+V';
        chipStyle = 'kbd';
      }
    } else if (skin === 'minimal' && queueActive && !local) {
      chipText = percent + '%';
      chipStyle = 'pct';
    }
    const showChip = Boolean(chipText) && (skin === 'minimal'
      ? queueActive && !local
      : skin !== 'gauge');

    // 排队徽标：下载中且还有任务排队时常显，点击打开主面板。
    const queueBump = queueActive && previousQueueCount > 0 && queueCount !== previousQueueCount;
    const queueCountText = queueActive ? (queueCount > 99 ? '99+' : String(queueCount)) : '';
    const queueTip = queueActive ? `队列中还有 ${queueCount} 个任务，点击打开面板查看` : '';

    // 环形表盘：下载/暂停显示百分比，冷却显示倒计时，其余显示状态图形。
    let ringValue = '';
    let ringGlyphKind = '';
    if (actualKind === 'downloading' || actualKind === 'pausing') {
      ringValue = String(percent);
    } else if (actualKind === 'cooling') {
      ringValue = status.label ? String(status.label) : '';
      if (!ringValue) ringGlyphKind = 'cooling';
    } else {
      ringGlyphKind = actualKind;
    }

    const titleText = inputDirty ? '' : title;
    // 展示态只读（只显示标题或占位提示），只有用户显式聚焦编辑或输入过内容才进入 edit。
    const mode = (inputDirty || editing) ? 'edit' : (titleText ? 'title' : 'idle');
    const titleAttr = inputDirty ? '' : [title, detail].filter(Boolean).join(' · ');

    return {
      state: skinKind,
      actualKind,
      flash: local && local.kind ? String(local.kind) : '',
      flashKind: local && local.kind ? String(local.kind) : skinKind,
      platform,
      label,
      percent,
      progress,
      kick,
      sub,
      subShown: Boolean(sub),
      meta,
      metaShown: Boolean(meta),
      glyphKind,
      leadIcon: glyphMarkup(glyphKind),
      chip: {
        show: showChip,
        text: showChip ? chipText : '',
        isPct: showChip && chipStyle === 'pct',
        isKbd: showChip && chipStyle === 'kbd',
      },
      queue: {
        show: queueActive,
        count: queueActive ? queueCount : 0,
        countText: queueCountText,
        tip: queueTip,
        bump: queueBump,
      },
      ring: {
        value: ringValue,
        valueShown: Boolean(ringValue),
        glyphKind: ringGlyphKind,
        glyphShown: Boolean(ringGlyphKind),
        glyphIcon: ringGlyphKind ? glyphMarkup(ringGlyphKind) : '',
      },
      input: {
        value: titleText,
        placeholder: placeholderTextFor(settings),
        mode,
        titleAttr,
      },
      dragging,
      skin,
    };
  }

  return {
    SKINS,
    PLATFORMS,
    IDLE_SUB,
    ICON_PATHS,
    glyphMarkup,
    resolveKind,
    subTextFor,
    metaTextFor,
    placeholderTextFor,
    computeBarView,
  };
});
