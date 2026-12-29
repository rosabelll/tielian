'use strict';

(() => {
  const api = window.tielian;
  const $ = (id) => document.getElementById(id);
  const SHARED = window.TIELIAN_SHARED || {};
  const TUTORIAL = window.TIELIAN_TUTORIAL || { TUTORIAL_SCENES: [] };
  // 与主进程共享同一份近期下载窗口（shared-constants.js），避免两处常量漂移。
  const RECENT_DOWNLOAD_MS = SHARED.RECENT_DOWNLOAD_WINDOW_MS;

  const els = {
    app: $('app'),
    urlInput: $('urlInput'),
    searchBox: $('searchBox'),
    clearBtn: $('clearBtn'),
    pasteBtn: $('pasteBtn'),
    searchHint: $('searchHint'),
    searchHintText: $('searchHintText'),
    hintClipboardBtn: $('hintClipboardBtn'),
    preview: $('preview'),
    qualitySelect: $('qualitySelect'),
    addBtn: $('addBtn'),
    addBtnText: $('addBtnText'),
    pathLabel: $('pathLabel'),
    openDirBtn: $('openDirBtn'),
    tabActive: $('tabActive'),
    tabDone: $('tabDone'),
    activeCount: $('activeCount'),
    doneCount: $('doneCount'),
    taskList: $('taskList'),
    versionLabel: $('versionLabel'),
    pinBtn: $('pinBtn'),
    settingsBtn: $('settingsBtn'),
    closeBtn: $('closeBtn'),
    settingsOverlay: $('settingsOverlay'),
    settingsBackBtn: $('settingsBackBtn'),
    settingsCloseBtn: $('settingsCloseBtn'),
    settingsDoneBtn: $('settingsDoneBtn'),
    settingsDirLabel: $('settingsDirLabel'),
    chooseDirBtn: $('chooseDirBtn'),
    settingsQuality: $('settingsQuality'),
    settingsInterval: $('settingsInterval'),
    riskCooldownToggle: $('riskCooldownToggle'),
    queueBanner: $('queueBanner'),
    queueBannerText: $('queueBannerText'),
    autoDownloadToggle: $('autoDownloadToggle'),
    settingsCookies: $('settingsCookies'),
    cookieFileRow: $('cookieFileRow'),
    cookieFileLabel: $('cookieFileLabel'),
    chooseCookieBtn: $('chooseCookieBtn'),
    autoStartToggle: $('autoStartToggle'),
    autoStartSwitch: $('autoStartSwitch'),
    autoStartHelp: $('autoStartHelp'),
    settingsDisplay: $('settingsDisplay'),
    settingsBarDisplay: $('settingsBarDisplay'),
    barClickToggle: $('barClickToggle'),
    barSoundToggle: $('barSoundToggle'),
    barSkinGrid: $('barSkinGrid'),
    updateBanner: $('updateBanner'),
    updateBannerTitle: $('updateBannerTitle'),
    updateBannerNotes: $('updateBannerNotes'),
    updateActionBtn: $('updateActionBtn'),
    updateDismissBtn: $('updateDismissBtn'),
    updateBannerProgress: $('updateBannerProgress'),
    updateBannerProgressBar: $('updateBannerProgressBar'),
    settingsVersionLabel: $('settingsVersionLabel'),
    updateStatusText: $('updateStatusText'),
    settingsUpdateRepoLabel: $('settingsUpdateRepoLabel'),
    autoUpdateToggle: $('autoUpdateToggle'),
    checkUpdateBtn: $('checkUpdateBtn'),
    settingsBarWidth: $('settingsBarWidth'),
    settingsBarWidthValue: $('settingsBarWidthValue'),
    pinOnTopToggle: $('pinOnTopToggle'),
    hotkeyDisplay: $('hotkeyDisplay'),
    hotkeyEditBtn: $('hotkeyEditBtn'),
    hotkeyHelp: $('hotkeyHelp'),
    accountList: $('accountList'),
    loginOverlay: $('loginOverlay'),
    loginLogo: $('loginLogo'),
    loginTitle: $('loginTitle'),
    loginSub: $('loginSub'),
    loginCloseBtn: $('loginCloseBtn'),
    loginStage: $('loginStage'),
    loginQr: $('loginQr'),
    loginSpinner: $('loginSpinner'),
    loginMask: $('loginMask'),
    loginMaskText: $('loginMaskText'),
    loginRefreshBtn: $('loginRefreshBtn'),
    loginStatus: $('loginStatus'),
    loginStatusText: $('loginStatusText'),
    loginTip: $('loginTip'),
    changelogOverlay: $('changelogOverlay'),
    changelogTitle: $('changelogTitle'),
    changelogVersion: $('changelogVersion'),
    changelogList: $('changelogList'),
    changelogOkBtn: $('changelogOkBtn'),
    tutorialOverlay: $('tutorialOverlay'),
    tutorialTabs: $('tutorialTabs'),
    tutorialImage: $('tutorialImage'),
    tutorialReplayBtn: $('tutorialReplayBtn'),
    tutorialStepTitle: $('tutorialStepTitle'),
    tutorialStepDesc: $('tutorialStepDesc'),
    tutorialPrevBtn: $('tutorialPrevBtn'),
    tutorialNextBtn: $('tutorialNextBtn'),
    tutorialCounter: $('tutorialCounter'),
    tutorialCloseBtn: $('tutorialCloseBtn'),
    openTutorialBtn: $('openTutorialBtn'),
    toast: $('toast'),
  };

  const state = {
    tasks: [],
    settings: {
      downloadDir: '',
      quality: '1080p',
      cookiesMode: 'account',
      cookieFile: '',
      autoStart: false,
      autoDownloadOnPaste: true,
      taskIntervalSec: 3,
      riskCooldown: true,
      pinOnTop: true,
      displayTarget: 'auto',
      hotkey: '',
      hotkeyActive: true,
      barClickDownload: true,
      barSound: true,
      barWidth: 410,
      barSkin: 'liquid',
      barDisplayId: '',
      updateRepo: '',
      autoCheckUpdate: true,
      lastSeenVersion: '',
      tutorialPending: false,
      packaged: false,
      channel: '',
    },
    accounts: { bilibili: null, douyin: null, xiaohongshu: null, netease: null },
    channel: '',
    login: { open: false, platform: '', sessionId: '', phase: 'idle', seq: 0 },
    changelog: null,
    changelogOpen: false,
    tutorialOpen: false,
    tutorialIndex: 0,
    displays: [],
    capturingHotkey: false,
    activeTab: 'active',
    link: null,
    meta: null,
    phase: 'empty',
    inspectError: '',
    inspectPromise: null,
    resolveSeq: 0,
    addBusy: false,
    settingsOpen: false,
    taskSignature: '',
    cards: new Map(),
    debounceTimer: null,
    toastTimer: null,
    lastAutoClipboard: '',
    lastClipboardRaw: null,
    clipboardLink: null,
    queue: null,
    queueAt: 0,
    version: '',
    update: null,
    dismissedUpdateVersion: '',
  };

  const ICONS = {
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7v10M15 7v10"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 6.3v11.4l9.2-5.7-9.2-5.7Z" fill="currentColor" stroke="none"/></svg>',
    retry: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 8.5V12h-3.5"/><path d="M18.2 12a6.4 6.4 0 1 0 .2 7.2"/></svg>',
    remove: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7.5 7.5 9 9M16.5 7.5l-9 9"/></svg>',
    folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.8 7.6a2.4 2.4 0 0 1 2.4-2.4h3l1.8 2h6.8a2.4 2.4 0 0 1 2.4 2.4v7.2a2.4 2.4 0 0 1-2.4 2.4H6.2a2.4 2.4 0 0 1-2.4-2.4V7.6Z"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 6.3v11.4l9.2-5.7-9.2-5.7Z" fill="currentColor" stroke="none"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6.5 12.5 3.8 3.8 7.2-8.2"/></svg>',
  };

  const QUALITY_LABELS = SHARED.VIDEO_QUALITY_LABELS || {};

  // 清晰度选项映射到网易云音乐音质：最高=无损优先，1080P=320K，720P=192K，480P=128K。
  const MUSIC_QUALITY_LABELS = SHARED.MUSIC_QUALITY_LABELS || {};

  function qualityToastLabel(quality) {
    const label = QUALITY_LABELS[quality] || quality;
    const music = MUSIC_QUALITY_LABELS[quality];
    return music ? `${label}（音乐 ${music}）` : label;
  }

  const PLATFORMS = SHARED.PLATFORMS || [];
  const PLATFORM_LABELS = { bilibili: 'B站', douyin: '抖音', xiaohongshu: '小红书', netease: '网易云音乐' };
  const PLATFORM_SHORT = { bilibili: 'B', douyin: '抖', xiaohongshu: '红', netease: '云' };
  const PLATFORM_APPS = { bilibili: '哔哩哔哩', douyin: '抖音', xiaohongshu: '小红书', netease: '网易云音乐' };
  const SUPPORTED_HOST_VALID_RE = new RegExp(SHARED.LOOKS_LIKE_URL_SOURCE || 'https?://', 'i');

  function isMusicPlatform(platform) {
    return platform === 'netease';
  }

  function isBatchMeta(meta) {
    return Boolean(meta && (meta.kind === 'playlist' || meta.kind === 'album') && Number(meta.count) > 1);
  }

  function batchNote(meta) {
    const kindLabel = meta.kind === 'album' ? '专辑' : '歌单';
    const count = Number(meta.count) || 1;
    const total = Number(meta.total) || count;
    if (meta.limited || total > count) {
      return `${kindLabel}共 ${total} 首，将加入前 ${count} 首`;
    }
    return `${kindLabel} · 共 ${count} 首，保存后依次加入队列`;
  }

  function platformLabelOf(platform, fallback = '') {
    return fallback || PLATFORM_LABELS[platform] || '视频';
  }

  function platformShort(platform) {
    return PLATFORM_SHORT[platform] || '视';
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function showToast(message, duration = 2300) {
    if (!message) return;
    clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.classList.add('show');
    state.toastTimer = setTimeout(() => els.toast.classList.remove('show'), duration);
  }

  function formatDuration(totalSeconds) {
    const seconds = Math.max(0, Math.round(Number(totalSeconds) || 0));
    if (!seconds) return '';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const mm = Math.floor(seconds / 60);
    return `${mm}:${String(s).padStart(2, '0')}`;
  }

  function normalizeSpeed(speed) {
    if (!speed) return '';
    const text = String(speed).trim();
    if (!text || /^unknown|^na$/i.test(text)) return '';
    return text
      .replace(/MiB\/s/g, 'MB/s')
      .replace(/KiB\/s/g, 'KB/s')
      .replace(/GiB\/s/g, 'GB/s');
  }

  function baseName(filePath) {
    const parts = String(filePath || '').split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || '';
  }

  function parentName(filePath) {
    const parts = String(filePath || '').split(/[\\/]/).filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : (parts[0] || '本地');
  }

  function thumbnailUrl(task) {
    return typeof task.thumbnail === 'string' && /^https?:\/\//i.test(task.thumbnail) ? task.thumbnail : '';
  }

  /* ---------- Task list rendering ---------- */

  function orderedTasks(tab) {
    const list = state.tasks.filter((task) => (tab === 'done' ? task.status === 'done' : task.status !== 'done'));
    if (tab === 'done') {
      return list.sort((a, b) => (b.finishedAt || b.createdAt) - (a.finishedAt || a.createdAt));
    }
    const priority = { downloading: 0, pausing: 0, processing: 0, paused: 1, queued: 2, error: 3 };
    return list.sort((a, b) => {
      const diff = (priority[a.status] ?? 9) - (priority[b.status] ?? 9);
      return diff !== 0 ? diff : b.createdAt - a.createdAt;
    });
  }

  function actionButtons(task) { const status = task && task.status;
    const remove = `<button class="task-btn danger" type="button" data-action="remove" title="移除任务${status === 'downloading' || status === 'queued' || status === 'pausing' ? '并停止下载' : ''}" aria-label="移除任务">${ICONS.remove}</button>`;
    if (status === 'downloading' || status === 'queued') {
      return `<button class="task-btn" type="button" data-action="pause" title="暂停下载" aria-label="暂停下载">${ICONS.pause}</button>${remove}`;
    }
    if (status === 'paused') {
      return `<button class="task-btn" type="button" data-action="resume" title="继续下载" aria-label="继续下载">${ICONS.play}</button>${remove}`;
    }
    if (status === 'error') {
      return `<button class="task-btn retry" type="button" data-action="retry" title="重试下载" aria-label="重试下载">${ICONS.retry}<span>重试</span></button>${remove}`;
    }
    if (status === 'done') {
      const openTip = task && task.kind === 'images' ? '打开文件夹' : '打开视频文件';
      return `<button class="task-btn open" type="button" data-action="open" title="${openTip}" aria-label="${openTip}">${ICONS.open}</button><button class="task-btn folder" type="button" data-action="folder" title="在文件夹中显示" aria-label="在文件夹中显示">${ICONS.folder}</button><button class="task-btn again" type="button" data-action="redownload" title="再次下载" aria-label="再次下载">${ICONS.retry}</button>${remove}`;
    }
    return remove;
  }

  function describeTask(task) {
    const percent = Math.max(0, Math.min(100, Math.round(Number(task.progress) || 0)));
    switch (task.status) {
      case 'queued':
        return '排队中，马上开始';
      case 'downloading': {
        if (task.kind === 'images') {
          if (task.stage === 'resolving') return '正在解析图文信息…';
          const imageInfo = task.imageProgress || {};
          const imageTotal = Number(imageInfo.total) || 0;
          const imageDone = Math.min(Number(imageInfo.done) || 0, imageTotal);
          const imagePhase = imageInfo.phase === 'music'
            ? '正在保存音乐'
            : (imageInfo.phase === 'live'
              ? '正在保存实况图'
              : (imageTotal ? `正在保存图片 ${Math.min(imageDone + 1, imageTotal)}/${imageTotal}` : '正在保存图文'));
          return [imagePhase, percent > 0 ? `${percent}%` : '', normalizeSpeed(task.speedText)].filter(Boolean).join(' · ');
        }
        const music = isMusicPlatform(task.platform);
        if (task.stage === 'resolving') return music ? '正在解析歌曲信息…' : '正在解析视频信息…';
        if (task.stage === 'merging') return music ? '正在整理音频…' : '正在合并音视频…';
        if (task.stage === 'processing') return '正在整理文件…';
        const speed = normalizeSpeed(task.speedText);
        const eta = task.etaText && !/^na$/i.test(task.etaText) ? task.etaText : '';
        if (percent <= 0 && !speed) return '正在连接下载源…';
        const phase = percent > 0
          ? `${music ? '下载音乐' : (task.segment > 0 ? '下载音轨' : '下载视频')} ${percent}%`
          : '正在连接下载源…';
        return [phase, speed, eta && percent < 100 ? `剩余 ${eta}` : ''].filter(Boolean).join(' · ');
      }
      case 'pausing':
        return `正在暂停… ${percent}%`;
      case 'paused':
        return percent > 0 ? `已暂停 · ${percent}%` : '已暂停';
      case 'processing':
        return '正在整理文件…';
      case 'error':
        return task.error || '下载失败，请重试';
      case 'done': {
        const folder = parentName(task.filePath || task.downloadDir);
        const savedText = folder ? `已保存到「${folder}」` : '已保存到本地';
        return task.note ? `${savedText} · ${task.note}` : savedText;
      }
      default:
        return '';
    }
  }

  function taskMetaTitle(task) {
    if (task.status === 'error') return task.errorDetail || task.error || '';
    if (task.status === 'done') return task.filePath || '';
    return '';
  }

  function createEmptyState(tab) {
    const wrap = el('div', 'task-list-empty');
    const art = el('div', 'empty-art');
    if (tab === 'done') {
      art.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="15"/><path d="m17.5 24.5 4.5 4.5 9-10"/><path d="M10 10.5 8.3 8.8M38 10.5l1.7-1.7M24 5v2.4"/></svg>';
      wrap.append(art, el('strong', '', '还没有已完成的任务'), el('span', '', '下载完成后，文件会出现在这里，方便随时打开所在文件夹。'));
    } else {
      art.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 9v21m0 0-7.5-7.5M24 30l7.5-7.5"/><path d="M10 31.5v3.2A4.3 4.3 0 0 0 14.3 39h19.4a4.3 4.3 0 0 0 4.3-4.3v-3.2"/><path d="M11 12.5 9.2 10.7M37 12.5l1.8-1.8"/></svg>';
      wrap.append(art, el('strong', '', '下载队列是空的'), el('span', '', '复制视频、图文或网易云音乐分享链接，粘贴到上面的输入框即可开始。'));
    }
    return wrap;
  }

  function createThumb(task) {
    const thumb = el('div', 'task-thumb');
    const fallback = el('div', 'fallback', platformShort(task.platform));
    const url = thumbnailUrl(task);
    if (url) {
      fallback.hidden = true;
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      img.referrerPolicy = 'no-referrer';
      img.src = url;
      img.addEventListener('error', () => {
        img.remove();
        fallback.hidden = false;
      });
      thumb.append(img, fallback);
    } else {
      thumb.append(fallback);
    }
    const badge = el('span', `platform-badge ${task.platform}`, platformLabelOf(task.platform, task.platformLabel));
    thumb.append(badge);
    return thumb;
  }

  function createTaskCard(task) {
    const card = el('article', `task-card status-${task.status}`);
    card.dataset.id = task.id;
    card.dataset.status = task.status;
    card.dataset.stage = task.stage || '';

    const body = el('div', 'task-body');
    const head = el('div', 'task-head');
    const title = el('h3', 'task-title');
    const buttons = el('div', 'task-buttons');
    buttons.innerHTML = actionButtons(task);
    head.append(title, buttons);

    const statusRow = el('div', 'task-status-row');
    const statusText = el('span', 'task-status-text');
    statusRow.append(statusText);

    const progress = el('div', 'task-progress');
    const fill = el('div', 'task-progress-fill');
    progress.append(fill);
    body.append(head, statusRow, progress);

    card.append(createThumb(task), body);
    card._ui = { title, statusText, fill };
    return card;
  }

  function updateTaskCard(card, task) {
    const ui = card._ui;
    if (!ui) return;
    ui.title.textContent = task.title || '待解析视频';
    ui.title.title = task.title || '';
    ui.statusText.textContent = describeTask(task);
    const metaTitle = taskMetaTitle(task);
    if (metaTitle) ui.statusText.title = metaTitle;
    else ui.statusText.removeAttribute('title');
    const percent = task.status === 'done' ? 100 : Math.max(0, Math.min(100, Number(task.progress) || 0));
    ui.fill.style.width = `${percent}%`;
    card.dataset.stage = task.stage || '';
  }

  function renderTabs() {
    const done = state.tasks.filter((task) => task.status === 'done').length;
    const active = state.tasks.length - done;
    els.activeCount.textContent = String(active);
    els.doneCount.textContent = String(done);
    const isActive = state.activeTab === 'active';
    els.tabActive.classList.toggle('active', isActive);
    els.tabDone.classList.toggle('active', !isActive);
    els.tabActive.setAttribute('aria-selected', String(isActive));
    els.tabDone.setAttribute('aria-selected', String(!isActive));
  }

  function renderQueueBanner() {
    const q = state.queue || {};
    const serverNow = Number.isFinite(q.now) ? q.now : 0;
    const now = serverNow ? serverNow + Math.max(0, Date.now() - state.queueAt) : Date.now();
    const hasQueued = state.tasks.some((task) => task.status === 'queued');
    const cooldownLeft = Math.max(0, (Number(q.cooldownUntil) || 0) - now);
    const waitLeft = Math.max(0, (Number(q.waitUntil) || 0) - now);
    let text = '';
    let warn = false;
    if (cooldownLeft > 0) {
      const sec = Math.ceil(cooldownLeft / 1000);
      const reason = q.cooldownReason ? `（${q.cooldownReason}）` : '';
      text = hasQueued
        ? `已触发平台风控${reason}，队列自动冷却中，${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} 后继续`
        : `平台风控冷却中${reason}，${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} 后可再次下载`;
      warn = true;
    } else if (waitLeft > 0 && hasQueued) {
      text = `防风控间隔：${Math.ceil(waitLeft / 1000)} 秒后开始下一个任务`;
    }
    els.queueBanner.hidden = !text;
    els.queueBanner.classList.toggle('warn', warn);
    if (text) els.queueBannerText.textContent = text;
  }

  function renderTasks(force = false) {
    renderTabs();
    renderQueueBanner();
    const items = orderedTasks(state.activeTab);
    const signature = `${state.activeTab}|${items.map((task) => `${task.id}:${task.status}`).join(',')}`;
    if (force || signature !== state.taskSignature) {
      const oldScrollTop = els.taskList.scrollTop;
      state.taskSignature = signature;
      state.cards.clear();
      els.taskList.replaceChildren();
      if (items.length === 0) {
        els.taskList.append(createEmptyState(state.activeTab));
      } else {
        const fragment = document.createDocumentFragment();
        for (const task of items) {
          const card = createTaskCard(task);
          state.cards.set(task.id, card);
          updateTaskCard(card, task);
          fragment.append(card);
        }
        els.taskList.append(fragment);
      }
      els.taskList.scrollTop = oldScrollTop;
    } else {
      for (const task of items) {
        const card = state.cards.get(task.id);
        if (card) updateTaskCard(card, task);
      }
    }
  }

  async function handleTaskAction(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('.task-card');
    if (!card) return;
    const id = card.dataset.id;
    const action = button.dataset.action;
    button.disabled = true;
    try {
      let result = { ok: false };
      if (action === 'pause') result = await api.pauseTask(id);
      else if (action === 'resume') result = await api.resumeTask(id);
      else if (action === 'retry') result = await api.retryTask(id);
      else if (action === 'redownload') {
        result = await api.redownloadTask(id);
        if (result && result.ok) {
          showToast(result.duplicate ? '这个视频已经在下载队列里了' : '已重新加入下载队列');
          state.activeTab = 'active';
          state.taskSignature = '';
          renderTasks(true);
          return;
        }
      } else if (action === 'remove') result = await api.removeTask(id);
      else if (action === 'folder') result = await api.openTaskFolder(id);
      else if (action === 'open') result = await api.openTaskFile(id);
      if (result && result.ok === false && result.error) showToast(result.error);
      if (!result || !result.ok || action === 'folder' || action === 'open') button.disabled = false;
    } catch (error) {
      button.disabled = false;
      showToast('操作失败，请稍后重试。');
    }
  }

  /* ---------- Preview & search state ---------- */

  function makeBadge(platform, label, floating = false) {
    return el('span', `platform-badge ${platform}${floating ? ' floating' : ''}`, label);
  }

  function renderPreview() {
    const container = els.preview;
    container.replaceChildren();

    if (state.phase === 'empty') {
      const card = el('div', 'preview-card empty');
      card.innerHTML = '<div class="preview-empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 13.5a4 4 0 0 0 5.65 0l2.6-2.6a4 4 0 0 0-5.65-5.65l-1.3 1.3"/><path d="M13.5 10.5a4 4 0 0 0-5.65 0l-2.6 2.6a4 4 0 0 0 5.65 5.65l1.3-1.3"/></svg></div><div class="preview-empty-copy"><strong>粘贴链接，自动识别</strong><span>支持 B站、抖音、小红书（含图文）与网易云音乐，识别后选择清晰度即可保存</span></div>';
      container.append(card);
      return;
    }

    if (state.phase === 'invalid') {
      const card = el('div', 'preview-card error');
      const body = el('div', 'preview-error-body');
      const icon = el('div', 'preview-error-icon');
      icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3.2v.1"/><circle cx="12" cy="12" r="8.4"/></svg>';
      const copy = el('div', 'preview-error-copy');
      copy.append(
        el('strong', '', state.invalidReason === 'none' ? '这段文字里没有链接' : '这个链接暂不支持'),
        el('span', '', state.invalidReason === 'none' ? '请粘贴视频或音乐分享链接，或直接复制浏览器地址栏里的播放页地址。' : '目前支持 B站（bilibili.com / b23.tv）、抖音（douyin.com / v.douyin.com）、小红书（xiaohongshu.com / xhslink.com）和网易云音乐（music.163.com / 163cn.tv）的链接。'),
      );
      body.append(icon, copy);
      card.append(body);
      container.append(card);
      return;
    }

    if (state.phase === 'loading' || state.phase === 'resolving') {
      const card = el('div', 'preview-card loading');
      const thumb = el('div', 'preview-thumb');
      const body = el('div', 'preview-body');
      body.append(el('div', 'sk-line short'), el('div', 'sk-line long'), el('div', 'sk-line mid'));
      card.append(thumb, body);
      container.append(card);
      return;
    }

    if (state.phase === 'error') {
      const card = el('div', 'preview-card error');
      const body = el('div', 'preview-error-body');
      const icon = el('div', 'preview-error-icon');
      icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5m0 3.2v.1"/><circle cx="12" cy="12" r="8.4"/></svg>';
      const copy = el('div', 'preview-error-copy');
      const music = state.link && isMusicPlatform(state.link.platform);
      const message = state.inspectError || (music ? '暂时没有取到歌曲信息，可以点击「保存到本地」再试一次。' : '暂时没有取到视频标题，仍可点击「保存到本地」尝试下载。');
      copy.append(el('strong', '', music ? '歌曲信息暂时没取到' : '视频信息暂时没取到'), el('span', '', message));
      body.append(icon, copy);
      card.append(body);
      container.append(card);
      return;
    }

    const meta = state.meta || {};
    const link = state.link;
    const music = isMusicPlatform(link.platform);
    const batch = isBatchMeta(meta);
    const card = el('div', 'preview-card');
    const thumb = el('div', 'preview-thumb');
    const fallback = el('div', 'preview-thumb-fallback', platformLabelOf(link.platform));
    if (meta.thumbnail) {
      fallback.hidden = true;
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      img.referrerPolicy = 'no-referrer';
      img.src = meta.thumbnail;
      img.addEventListener('error', () => {
        img.remove();
        fallback.hidden = false;
      });
      thumb.append(img, fallback);
    } else {
      thumb.append(fallback);
    }
    thumb.append(makeBadge(link.platform, link.platformLabel, true));
    const duration = batch ? '' : formatDuration(meta.duration);
    if (duration) thumb.append(el('span', 'duration-badge', duration));

    const body = el('div', 'preview-body');
    const metaRow = el('div', 'preview-meta-row');
    metaRow.append(makeBadge(link.platform, link.platformLabel));
    if (meta.uploader) metaRow.append(el('span', 'preview-uploader', meta.uploader));
    const title = el('div', 'preview-title', meta.title || (music ? '歌曲已识别' : '视频已识别'));
    title.title = meta.title || '';
    const note = el('div', 'preview-ready-note');
    note.innerHTML = ICONS.check;
    let noteText = music ? '已识别，可以保存到本地' : '已识别，可以保存';
    if (meta.kind === 'playlist' || meta.kind === 'album') noteText = batchNote(meta);
    const noteSpan = el('span', '', noteText);
    note.append(noteSpan);
    body.append(metaRow, title, note);
    card.append(thumb, body);
    container.append(card);
  }

  function renderSearchHint() {
    els.searchBox.classList.toggle('has-link', Boolean(state.link));
    const textEl = els.searchHintText || els.searchHint;
    let text = '';
    let cls = 'search-hint';
    let showClipAction = false;
    if (state.link && (state.phase === 'loading' || state.phase === 'resolving')) {
      text = '正在识别内容信息，马上就好…';
    } else if (state.link && state.phase === 'ready') {
      const meta = state.meta || {};
      if (meta.kind === 'playlist' || meta.kind === 'album') {
        const kindLabel = meta.kind === 'album' ? '专辑' : '歌单';
        const count = Number(meta.count) || 0;
        const total = Number(meta.total) || count;
        text = meta.limited || total > count
          ? `已识别${kindLabel} · 共 ${total} 首，将加入前 ${count} 首`
          : `已识别${kindLabel} · 共 ${count} 首，确认后批量加入队列`;
      } else {
        const what = isMusicPlatform(state.link.platform) ? '歌曲' : '视频';
        text = `已识别 ${state.link.platformLabel} ${what}链接，确认后点击「保存到本地」`;
      }
      cls = 'search-hint ok';
    } else if (state.link && state.phase === 'error') {
      text = '已识别链接，但暂时没取到内容信息';
      cls = 'search-hint warn';
    } else if (state.phase === 'invalid') {
      text = state.invalidReason === 'none' ? '没有识别到链接，请粘贴完整的分享链接' : '目前只支持 B站、抖音、小红书和网易云音乐的链接';
      cls = 'search-hint warn';
    } else if (
      !els.urlInput.value.trim()
      && state.clipboardLink
      && state.tasks.some((task) => task.url === state.clipboardLink.url && task.status !== 'done' && task.status !== 'error')
    ) {
      text = '剪贴板里这条内容已在下载队列中';
      cls = 'search-hint';
    } else if (
      !els.urlInput.value.trim()
      && state.clipboardLink
      && state.tasks.some((task) => task.url === state.clipboardLink.url
        && task.status === 'done'
        && Date.now() - Number(task.finishedAt || 0) <= RECENT_DOWNLOAD_MS)
    ) {
      text = isMusicPlatform(state.clipboardLink.platform) ? '剪贴板里的歌曲刚刚已经下载过了' : '剪贴板里的视频刚刚已经下载过了';
      cls = 'search-hint ok';
    } else if (!els.urlInput.value.trim() && state.clipboardLink) {
      text = `剪贴板检测到 ${state.clipboardLink.platformLabel} 链接`;
      cls = 'search-hint clip';
      showClipAction = true;
    } else {
      text = '复制分享链接后，直接按 Ctrl+V 粘贴';
    }
    textEl.textContent = text;
    els.searchHint.className = cls;
    if (els.hintClipboardBtn) {
      els.hintClipboardBtn.hidden = !showClipAction;
      els.hintClipboardBtn.textContent = '一键保存';
      els.hintClipboardBtn.title = showClipAction ? '把剪贴板里的视频链接填入并开始保存' : '';
    }
    els.clearBtn.hidden = els.urlInput.value.length === 0;
  }

  async function refreshClipboardHint() {
    let text = '';
    try {
      text = String((await api.readClipboard()) || '');
    } catch {
      text = '';
    }
    // 剪贴板内容没变时直接复用上次的解析结果，避免每 1.2 秒做两次无意义的 IPC + 正则解析。
    if (state.lastClipboardRaw === text) return;
    state.lastClipboardRaw = text;
    let link = null;
    if (text.trim()) {
      try { link = await api.parseLink(text); } catch { link = null; }
    }
    const next = link ? { url: link.url, platformLabel: link.platformLabel } : null;
    const prev = state.clipboardLink;
    const changed = (!next && prev) || (next && (!prev || prev.url !== next.url || prev.platformLabel !== next.platformLabel));
    state.clipboardLink = next;
    if (changed) renderSearchHint();
  }

  function renderActionState() {
    if (els.qualitySelect.value !== state.settings.quality) els.qualitySelect.value = state.settings.quality;
    els.addBtn.disabled = !state.link || state.addBusy;
    els.addBtn.classList.toggle('busy', state.addBusy);
    const batch = isBatchMeta(state.meta);
    if (state.addBusy) els.addBtnText.textContent = '正在添加…';
    else if (batch) els.addBtnText.textContent = `加入队列（${Number(state.meta.count)} 首）`;
    else els.addBtnText.textContent = '保存到本地';
  }

  function renderAllInputState() {
    renderPreview();
    renderSearchHint();
    renderActionState();
  }

  function resetPreviewState() {
    state.link = null;
    state.meta = null;
    state.phase = 'empty';
    state.inspectError = '';
    state.inspectPromise = null;
  }

  async function resolveInput(text, { allowAuto = true } = {}) {
    const seq = ++state.resolveSeq;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
    const raw = String(text || '').trim();
    resetPreviewState();
    if (!raw) {
      renderAllInputState();
      return;
    }
    state.phase = 'loading';
    renderAllInputState();

    let link = null;
    try {
      link = await api.parseLink(raw);
    } catch {
      link = null;
    }
    if (seq !== state.resolveSeq) return;
    if (!link) {
      state.phase = 'invalid';
      state.invalidReason = SUPPORTED_HOST_VALID_RE.test(raw) ? 'unsupported' : 'none';
      renderAllInputState();
      return;
    }

    state.link = link;
    if (allowAuto && state.settings.autoDownloadOnPaste) {
      // The paste gesture is the confirmation: queue immediately. yt-dlp will
      // report the real title on stdout as soon as extraction finishes.
      state.phase = 'ready';
      state.meta = null;
      state.inspectError = '';
      renderAllInputState();
      await handleAdd();
      return;
    }
    state.phase = 'resolving';
    renderAllInputState();

    const request = (async () => {
      try {
        const result = await api.inspect(link.url);
        if (seq !== state.resolveSeq) return;
        if (result && result.ok) {
          state.meta = result.info || null;
          state.phase = 'ready';
        } else {
          state.phase = 'error';
          state.inspectError = (result && result.error) || '暂时无法读取视频信息，可以直接尝试保存。';
        }
      } catch {
        if (seq !== state.resolveSeq) return;
        state.phase = 'error';
        state.inspectError = '读取视频信息时出错了，可以直接尝试保存。';
      }
      renderAllInputState();
    })();
    state.inspectPromise = request;
    await request;
  }

  function handleInputChanged({ immediate = false, fill, allowAuto = true } = {}) {
    clearTimeout(state.debounceTimer);
    ++state.resolveSeq;
    const value = els.urlInput.value;
    els.clearBtn.hidden = value.length === 0;
    resetPreviewState();
    if (fill) {
      state.phase = 'loading';
    }
    renderAllInputState();
    if (!value.trim()) return;
    if (immediate) {
      resolveInput(value, { allowAuto });
    } else {
      state.debounceTimer = setTimeout(() => resolveInput(value, { allowAuto }), 280);
    }
  }

  function resetInput() {
    clearTimeout(state.debounceTimer);
    ++state.resolveSeq;
    els.urlInput.value = '';
    resetPreviewState();
    renderAllInputState();
  }

  async function handleAdd() {
    if (state.addBusy || !state.link) return;
    const link = state.link;
    const seq = state.resolveSeq;
    state.addBusy = true;
    renderActionState();
    try {
      if (state.phase === 'resolving' && state.inspectPromise) {
        await state.inspectPromise;
      }
      if (state.resolveSeq !== seq || !state.link || state.link.url !== link.url) return;
      const meta = state.meta || {};
      const result = await api.addLink({
        url: link.url,
        title: meta.title || '待解析视频',
        uploader: meta.uploader || '',
        thumbnail: meta.thumbnail || '',
        duration: meta.duration || 0,
        quality: els.qualitySelect.value,
      });
      if (!result || !result.ok) {
        showToast((result && result.error) || '添加任务失败，请稍后重试。');
        return;
      }
      const added = Number(result.added) || 0;
      const duplicates = Number(result.duplicate) || 0;
      const skipped = Number(result.skippedRecent) || 0;
      const recentNote = result.kind === 'song' ? '这些歌曲刚刚已经下载过了，无需重复下载' : '这些内容刚刚已经下载过了，无需重复下载';
      if (added === 0 && (duplicates > 0 || skipped > 0)) {
        if (duplicates > 0) showToast(result.kind === 'song' ? '这个内容已经在下载队列里了' : '这些内容已经在下载队列里了');
        else showToast(recentNote, 2400);
        resetInput();
        return;
      }
      if (added === 0) {
        // 主进程解析后没有拿到任何可入队的曲目（例如曲目链接全部无效）时，不能提示“已加入下载队列”。
        showToast('没有可加入队列的内容，请检查链接后重试。');
        return;
      }
      if (added > 1) {
        let message = `已加入 ${added} 首歌曲到下载队列`;
        if (result.limited) message = `已加入 ${added} 首（共 ${result.playlistTotal || result.total} 首，单次最多 ${added} 首）`;
        else if (duplicates + skipped > 0) message += `，跳过 ${duplicates + skipped} 首重复`;
        showToast(message, result.limited ? 3400 : 2600);
      } else {
        showToast('已加入下载队列');
      }
      resetInput();
      if (state.activeTab !== 'active') {
        state.activeTab = 'active';
        state.taskSignature = '';
      }
      renderTasks(true);
      els.taskList.scrollTop = 0;
      els.urlInput.focus();
    } catch {
      showToast('添加任务失败，请稍后重试。');
    } finally {
      state.addBusy = false;
      renderActionState();
    }
  }

  async function fillFromClipboard({ force = false, suppliedText = null, allowAuto = false } = {}) {
    let raw = typeof suppliedText === 'string' ? suppliedText : '';
    if (!raw) {
      try { raw = await api.readClipboard(); } catch { raw = ''; }
    }
    const text = String(raw || '');
    if (!force && text === state.lastAutoClipboard) return false;
    state.lastAutoClipboard = text;
    let link = null;
    try { link = await api.parseLink(text); } catch { link = null; }
    if (!link) {
      if (force) showToast('剪贴板里没有识别到 B站、抖音、小红书或网易云音乐的链接');
      return false;
    }
    if (!force && els.urlInput.value.trim()) return false;
    els.urlInput.value = link.url;
    els.urlInput.focus({ preventScroll: true });
    els.urlInput.select();
    handleInputChanged({ immediate: true, fill: true, allowAuto });
    return true;
  }

  function focusLauncher() {
    setTimeout(() => {
      if (state.settingsOpen) return;
      els.urlInput.focus({ preventScroll: true });
      els.urlInput.select();
    }, 35);
  }

  /* ---------- Settings ---------- */

  const HOTKEY_KEY_MAP = {
    Space: 'Space',
    Tab: 'Tab',
    Enter: 'Enter',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
  };

  function keyFromCode(code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    return HOTKEY_KEY_MAP[code] || '';
  }

  function formatAccelerator(accelerator) {
    if (!accelerator) return '未设置';
    return String(accelerator)
      .split('+')
      .map((part) => (part === 'CommandOrControl' ? 'Ctrl' : part))
      .join(' + ');
  }

  function renderDisplayOptions() {
    const select = els.settingsDisplay;
    const current = state.settings.displayTarget || 'auto';
    const options = [
      { value: 'auto', label: '跟随鼠标所在的显示器' },
      { value: 'primary', label: '主显示器' },
      ...state.displays.map((display) => ({ value: String(display.id), label: display.label })),
    ];
    const known = options.some((option) => option.value === current);
    select.replaceChildren(...options.map((option) => {
      const node = document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      return node;
    }));
    select.value = known ? current : 'auto';

    const barSelect = els.settingsBarDisplay;
    if (barSelect) {
      const barCurrent = state.settings.barDisplayId ? String(state.settings.barDisplayId) : '';
      const barOptions = [
        { value: '', label: '自动（主屏任务栏右侧）' },
        ...state.displays.map((display) => ({ value: String(display.id), label: display.label })),
      ];
      const barKnown = barOptions.some((option) => option.value === barCurrent);
      barSelect.replaceChildren(...barOptions.map((option) => {
        const node = document.createElement('option');
        node.value = option.value;
        node.textContent = option.label;
        return node;
      }));
      barSelect.value = barKnown ? barCurrent : '';
    }
  }

  async function refreshDisplays() {
    try {
      const list = await api.getDisplays();
      state.displays = Array.isArray(list) ? list : [];
    } catch {
      /* keep the previous list */
    }
    renderDisplayOptions();
  }

  function syncPinnedUi() {
    const pinned = state.settings.pinOnTop !== false;
    els.pinBtn.classList.toggle('active', pinned);
    els.pinBtn.setAttribute('aria-pressed', String(pinned));
    els.pinBtn.title = pinned ? '窗口置顶：已固定（点击取消）' : '窗口置顶：未固定（点击固定）';
    els.pinOnTopToggle.checked = pinned;
  }

  async function setPinned(desired) {
    const ok = await applySettingsPatch(
      { pinOnTop: Boolean(desired) },
      { toast: desired ? '窗口已固定置顶' : '已取消置顶' },
    );
    if (!ok) syncPinnedUi();
  }

  function stopHotkeyCapture({ restoreUi = true } = {}) {
    if (!state.capturingHotkey) return;
    state.capturingHotkey = false;
    window.removeEventListener('keydown', onHotkeyCaptureKey, true);
    els.hotkeyEditBtn.textContent = '修改';
    if (restoreUi) syncSettingsUi();
  }

  async function onHotkeyCaptureKey(event) {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (event.code === 'Escape') {
      stopHotkeyCapture();
      return;
    }
    const isClearKey = event.code === 'Backspace' || event.code === 'Delete';
    if (isClearKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      stopHotkeyCapture({ restoreUi: false });
      await applySettingsPatch({ hotkey: '' }, { toast: '已清除快捷键' });
      return;
    }
    const key = keyFromCode(event.code);
    if (!key) {
      els.hotkeyHelp.textContent = '这个按键不受支持，请使用字母、数字、方向键或 F1–F24。';
      els.hotkeyHelp.classList.add('warn');
      return;
    }
    const hasMainModifier = event.ctrlKey || event.altKey || event.metaKey;
    const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
    if (!hasMainModifier && !isFunctionKey) {
      els.hotkeyHelp.textContent = '请至少加上 Ctrl 或 Alt 键（也可以单独使用 F1–F24）。';
      els.hotkeyHelp.classList.add('warn');
      return;
    }
    const modifiers = [];
    if (event.ctrlKey) modifiers.push('CommandOrControl');
    if (event.altKey) modifiers.push('Alt');
    if (event.shiftKey) modifiers.push('Shift');
    if (event.metaKey) modifiers.push('Super');
    const accelerator = [...modifiers, key].join('+');
    stopHotkeyCapture({ restoreUi: false });
    await applySettingsPatch(
      { hotkey: accelerator },
      { toast: `快捷键已设为 ${formatAccelerator(accelerator)}` },
    );
  }

  function startHotkeyCapture() {
    if (state.capturingHotkey) {
      stopHotkeyCapture();
      return;
    }
    state.capturingHotkey = true;
    els.hotkeyDisplay.textContent = '请按下组合键…';
    els.hotkeyDisplay.classList.add('capturing');
    els.hotkeyEditBtn.textContent = '取消';
    els.hotkeyHelp.textContent = '按下包含 Ctrl / Alt 的组合键；Backspace 清除，Esc 取消。';
    els.hotkeyHelp.classList.remove('warn');
    window.addEventListener('keydown', onHotkeyCaptureKey, true);
  }

  function syncSettingsUi() {
    const settings = state.settings;
    els.settingsDirLabel.textContent = settings.downloadDir || '未设置';
    els.settingsDirLabel.title = settings.downloadDir || '';
    els.settingsQuality.value = QUALITY_LABELS[settings.quality] ? settings.quality : '1080p';
    const intervalValue = Number(settings.taskIntervalSec);
    els.settingsInterval.value = [0, 2, 3, 5, 10, 30].includes(intervalValue) ? String(intervalValue) : '3';
    els.riskCooldownToggle.checked = settings.riskCooldown !== false;
    const knownCookieModes = ['account', 'none', 'edge', 'chrome', 'firefox', 'file'];
    els.settingsCookies.value = knownCookieModes.includes(settings.cookiesMode) ? settings.cookiesMode : 'account';
    els.qualitySelect.value = QUALITY_LABELS[settings.quality] ? settings.quality : '1080p';
    renderAccountsUi();
    els.pathLabel.textContent = settings.downloadDir || '未设置';
    els.pathLabel.title = settings.downloadDir || '';
    const usingFile = settings.cookiesMode === 'file';
    els.cookieFileRow.hidden = !usingFile;
    els.cookieFileLabel.textContent = settings.cookieFile ? baseName(settings.cookieFile) : '尚未选择 cookies.txt';
    els.cookieFileLabel.title = settings.cookieFile || '';
    els.autoDownloadToggle.checked = state.settings.autoDownloadOnPaste !== false;
    if (els.barClickToggle) els.barClickToggle.checked = settings.barClickDownload !== false;
    if (els.barSoundToggle) els.barSoundToggle.checked = settings.barSound !== false;
    if (els.barSkinGrid) {
      // 以设置页实际渲染的皮肤按钮为准，避免与 bar.css / 主进程白名单重复维护列表。
      const buttons = Array.from(els.barSkinGrid.querySelectorAll('.skin-opt'));
      const known = buttons.map((btn) => btn.dataset.skin);
      const skin = known.includes(settings.barSkin) ? settings.barSkin : 'liquid';
      buttons.forEach((btn) => {
        const on = btn.dataset.skin === skin;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    if (els.settingsBarWidth) {
      const width = Math.max(180, Math.min(640, Math.round(Number(settings.barWidth) || 410)));
      els.settingsBarWidth.value = String(width);
      if (els.settingsBarWidthValue) els.settingsBarWidthValue.textContent = `${width} px`;
    }
    els.autoStartToggle.checked = Boolean(settings.autoStart);
    const packaged = Boolean(settings.packaged);
    els.autoStartToggle.disabled = !packaged;
    els.autoStartSwitch.classList.toggle('disabled', !packaged);
    els.autoStartHelp.textContent = packaged
      ? '开启后，登录 Windows 会自动启动贴链一下并常驻托盘。'
      : '当前是开发模式；打包为可执行程序后即可开启开机自启。';
    const devChannel = state.channel === 'dev' || settings.channel === 'dev';
    if (els.settingsUpdateRepoLabel) {
      els.settingsUpdateRepoLabel.textContent = devChannel ? '开发版 · 不检查更新' : (settings.updateRepo || '未内置');
    }
    if (els.autoUpdateToggle) {
      els.autoUpdateToggle.checked = settings.autoCheckUpdate !== false;
      els.autoUpdateToggle.disabled = devChannel;
    }
    renderUpdateUi();
    syncPinnedUi();
    renderDisplayOptions();
    if (!state.capturingHotkey) {
      els.hotkeyDisplay.textContent = formatAccelerator(settings.hotkey);
      els.hotkeyDisplay.classList.remove('capturing');
      els.hotkeyEditBtn.textContent = '修改';
      const inactive = Boolean(settings.hotkey) && settings.hotkeyActive === false;
      els.hotkeyHelp.textContent = inactive
        ? '这个快捷键当前没有生效，可能已被其他程序占用，请换一个组合键。'
        : '在任意窗口按下快捷键即可唤起面板。点击「修改」后按下新组合键；Backspace 清除，Esc 取消。';
      els.hotkeyHelp.classList.toggle('warn', inactive);
    }
  }

  function formatUpdateBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${Math.max(0, Math.round(n))} B`;
  }

  function updateBannerVisible(st) {
    if (!st || !st.latestVersion) return false;
    if (state.dismissedUpdateVersion && state.dismissedUpdateVersion === st.latestVersion) return false;
    if (['available', 'downloading', 'ready', 'installing'].includes(st.status)) return true;
    return st.status === 'error' && Boolean(st.mode);
  }

  function renderUpdateUi() {
    const st = state.update || null;
    const status = st ? st.status : 'idle';
    const version = (st && st.currentVersion) || state.version || '';
    const isDev = state.channel === 'dev' || (state.settings && state.settings.channel === 'dev');
    if (els.settingsVersionLabel) els.settingsVersionLabel.textContent = version ? `v${version}${isDev ? ' 开发版' : ''}` : '—';
    const hasSource = Boolean((st && st.source) || state.settings.updateRepo);

    let statusText = '尚未检查';
    let statusClass = '';
    let btnText = '检查更新';
    let btnMode = 'check';
    let btnDisabled = false;
    if (isDev) {
      statusText = '开发版 · 不检查更新';
      btnText = '开发版';
      btnDisabled = true;
      btnMode = 'dev';
    } else if (!st) {
      statusText = '更新服务未就绪';
      btnDisabled = true;
    } else if (status === 'checking') {
      statusText = '正在检查更新…';
      btnText = '检查中…';
      btnDisabled = true;
    } else if (status === 'latest') {
      statusText = `已是最新版本 v${version}`;
      statusClass = 'ok';
      btnText = '重新检查';
    } else if (status === 'available') {
      statusText = `发现新版本 v${st.latestVersion}`;
      statusClass = 'ok';
      btnText = '下载更新';
      btnMode = 'download';
    } else if (status === 'downloading') {
      const pct = Math.round(st.progress || 0);
      statusText = `正在下载更新 v${st.latestVersion}（${pct}%）`;
      btnText = `${pct}%`;
      btnDisabled = true;
    } else if (status === 'ready') {
      statusText = `更新 v${st.latestVersion} 已就绪`;
      statusClass = 'ok';
      btnText = '重启并更新';
      btnMode = 'apply';
    } else if (status === 'installing') {
      statusText = '正在安装更新…';
      btnText = '安装中…';
      btnDisabled = true;
    } else if (status === 'error') {
      statusText = hasSource ? (st.error || '检查更新失败') : '填写更新仓库后可检查更新';
      statusClass = hasSource ? 'warn' : '';
      if (st.latestVersion && st.mode) {
        btnText = '重试下载';
        btnMode = 'download';
      } else {
        btnText = hasSource ? '重试检查' : '检查更新';
      }
    } else {
      statusText = hasSource ? '尚未检查' : '填写更新仓库后可检查更新';
    }
    if (els.updateStatusText) {
      els.updateStatusText.textContent = statusText;
      els.updateStatusText.className = `update-state-text${statusClass ? ` ${statusClass}` : ''}`;
      els.updateStatusText.title = statusText;
    }
    if (els.checkUpdateBtn) {
      els.checkUpdateBtn.textContent = btnText;
      els.checkUpdateBtn.disabled = btnDisabled;
      els.checkUpdateBtn.dataset.mode = btnMode;
    }

    const showBanner = !isDev && updateBannerVisible(st);
    if (els.updateBanner) {
      els.updateBanner.hidden = !showBanner;
      if (showBanner) {
        els.updateBanner.classList.toggle('ready', status === 'ready' || status === 'installing');
        els.updateBanner.classList.toggle('error', status === 'error');
        const pct = status === 'downloading'
          ? Math.max(0, Math.min(100, st.progress || 0))
          : (status === 'ready' || status === 'installing' ? 100 : 0);
        if (els.updateBannerProgress) els.updateBannerProgress.hidden = status !== 'downloading';
        if (els.updateBannerProgressBar) els.updateBannerProgressBar.style.width = `${pct}%`;
        let title = '';
        let notes = '';
        let action = '';
        let disabled = false;
        if (status === 'available') {
          title = `发现新版本 v${st.latestVersion}`;
          notes = st.notes || '点击更新下载新版本，完成后重启生效。';
          action = '立即更新';
        } else if (status === 'downloading') {
          const rounded = Math.round(st.progress || 0);
          title = `正在下载更新 v${st.latestVersion}`;
          const total = st.totalBytes > 0 ? ` / ${formatUpdateBytes(st.totalBytes)}` : '';
          notes = `${rounded}% · ${formatUpdateBytes(st.receivedBytes)}${total}`;
          action = `${rounded}%`;
          disabled = true;
        } else if (status === 'ready') {
          title = `更新 v${st.latestVersion} 已就绪`;
          notes = st.mode === 'patch'
            ? '小体积增量包已下载，重启后自动替换程序文件，保留设置和任务。'
            : '重启后自动替换程序文件，保留设置、登录态和任务。';
          action = '重启并更新';
        } else if (status === 'installing') {
          title = `正在安装更新 v${st.latestVersion}`;
          notes = '程序即将自动重启，请稍候…';
          action = '安装中…';
          disabled = true;
        } else if (status === 'error') {
          title = `更新 v${st.latestVersion} 未完成`;
          notes = st.error || '下载失败，请重试。';
          action = '重试';
        }
        if (els.updateBannerTitle) els.updateBannerTitle.textContent = title;
        if (els.updateBannerNotes) {
          els.updateBannerNotes.textContent = notes;
          els.updateBannerNotes.title = st.notes || notes;
        }
        if (els.updateActionBtn) {
          els.updateActionBtn.textContent = action;
          els.updateActionBtn.disabled = disabled;
        }
      }
    }
  }

  async function refreshUpdateState() {
    try {
      const latest = await api.getUpdateState();
      if (latest && typeof latest === 'object') {
        state.update = latest;
        renderUpdateUi();
      }
    } catch { /* keep current UI */ }
  }

  async function handleCheckUpdate() {
    if (state.channel === 'dev') {
      showToast('开发版不检查更新，测试满意后请发布正式版', 2600);
      return;
    }
    const st = state.update;
    if (st && ['checking', 'downloading', 'installing'].includes(st.status)) return;
    if (!(state.settings.updateRepo || (st && st.source))) {
      showToast('当前版本未内置更新仓库，无法检查更新', 2800);
      return;
    }
    try {
      const result = await api.checkUpdate();
      if (!result || !result.ok) {
        showToast((result && result.error) || '检查更新失败', 2800);
      } else if (result.available) {
        showToast(`发现新版本 v${result.version}`, 2200);
      } else {
        const current = (state.update && state.update.currentVersion) || state.version || '';
        showToast(current ? `已是最新版本 v${current}` : '已是最新版本', 2200);
      }
    } catch {
      showToast('检查更新失败，请稍后重试。', 2400);
    }
    await refreshUpdateState();
  }

  async function handleUpdateAction() {
    const st = state.update;
    const status = st && st.status;
    if (status === 'available' || (status === 'error' && st && st.mode)) {
      try {
        const res = await api.downloadUpdate();
        if (res && res.ok === false) showToast(res.error || '下载更新失败', 2600);
      } catch {
        showToast('下载更新失败，请重试。', 2400);
      }
      await refreshUpdateState();
      return;
    }
    if (status === 'ready') {
      try {
        const res = await api.applyUpdate();
        if (res && res.ok === false && !res.canceled) showToast(res.error || '无法安装更新', 2800);
      } catch {
        showToast('无法安装更新，请重试。', 2400);
      }
      return;
    }
    if (status === 'checking' || status === 'downloading' || status === 'installing') return;
    await handleCheckUpdate();
  }

  async function applySettingsPatch(patch, { toast = '设置已保存' } = {}) {
    try {
      const result = await api.saveSettings(patch);
      if (!result || !result.ok) {
        syncSettingsUi();
        showToast((result && result.error) || '保存设置失败');
        return false;
      }
      state.settings = result.settings;
      syncSettingsUi();
      renderActionState();
      if (toast) showToast(toast, 1600);
      return true;
    } catch {
      syncSettingsUi();
      showToast('保存设置失败，请稍后重试。');
      return false;
    }
  }

  function openSettings() {
    state.settingsOpen = true;
    syncSettingsUi();
    refreshDisplays();
    els.settingsOverlay.classList.add('open');
    els.settingsOverlay.setAttribute('aria-hidden', 'false');
    setTimeout(() => {
      if (state.settingsOpen && !state.capturingHotkey) els.settingsBackBtn.focus({ preventScroll: true });
    }, 60);
  }

  function closeSettings({ focus = true } = {}) {
    if (!state.settingsOpen) return;
    if (state.capturingHotkey) stopHotkeyCapture({ restoreUi: false });
    state.settingsOpen = false;
    els.settingsOverlay.classList.remove('open');
    els.settingsOverlay.setAttribute('aria-hidden', 'true');
    if (focus) setTimeout(() => els.urlInput.focus({ preventScroll: true }), 40);
  }

  /* ---------- Accounts & QR login ---------- */

  const ACCOUNT_LABELS = { bilibili: 'B站', douyin: '抖音', xiaohongshu: '小红书', netease: '网易云音乐' };
  const ACCOUNT_DESC = {
    bilibili: '扫码登录后下载更高画质',
    douyin: '扫码登录后下载更高画质',
    xiaohongshu: '扫码登录后下载更高画质',
    netease: '扫码登录后可下载会员歌曲与无损音质',
  };
  const LOGIN_COPY = {
    bilibili: {
      title: 'B站 扫码登录',
      logo: 'B',
      loading: '正在获取 B站 登录二维码…',
      tip: '打开「哔哩哔哩」App → 右上角「扫一扫」',
    },
    douyin: {
      title: '抖音 扫码登录',
      logo: '抖',
      loading: '正在加载抖音登录页…',
      tip: '打开「抖音」App → 右上角「扫一扫」',
    },
    xiaohongshu: {
      title: '小红书 扫码登录',
      logo: '红',
      loading: '正在加载小红书登录页…',
      tip: '打开「小红书」App → 左上角「扫一扫」',
    },
    netease: {
      title: '网易云音乐 登录',
      logo: '云',
      loading: '正在打开网易云音乐登录窗口…',
      tip: '在弹出的登录窗口里使用 App 扫码，或选择手机号 / 密码登录；登录成功后会自动完成。',
    },
  };

  function formatSavedAt(timestamp) {
    const value = Number(timestamp);
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}年`;
    return `${year}${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function applyAccounts(accounts) {
    const next = {};
    for (const platform of PLATFORMS) next[platform] = (accounts && accounts[platform]) || null;
    state.accounts = next;
    renderAccountsUi();
  }

  function renderAccountsUi() {
    if (!els.accountList) return;
    for (const platform of PLATFORMS) {
      const row = els.accountList.querySelector(`.account-row[data-platform="${platform}"]`);
      if (!row) continue;
      const nameEl = row.querySelector('.account-name');
      const descEl = row.querySelector('.account-desc');
      const btn = row.querySelector('.account-btn');
      if (!nameEl || !descEl || !btn) continue;
      const label = ACCOUNT_LABELS[platform];
      const account = state.accounts[platform];
      if (account && account.loggedIn) {
        nameEl.textContent = account.name || `${label}账号`;
        nameEl.title = account.name || '';
        const saved = formatSavedAt(account.savedAt);
        descEl.textContent = `${label}已登录${saved ? ` · ${saved}` : ''} · 下载自动使用`;
        descEl.title = descEl.textContent;
        btn.textContent = '退出';
        btn.classList.add('logout');
        btn.dataset.action = 'logout';
        row.classList.add('logged-in');
      } else {
        nameEl.textContent = `${label} · 未登录`;
        nameEl.removeAttribute('title');
        descEl.textContent = ACCOUNT_DESC[platform] || '扫码登录后下载更高画质';
        descEl.removeAttribute('title');
        btn.textContent = '扫码登录';
        btn.classList.remove('logout');
        btn.dataset.action = 'login';
        row.classList.remove('logged-in');
      }
    }
  }

  async function handleAccountAction(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const row = button.closest('.account-row');
    if (!row) return;
    const platform = row.dataset.platform;
    if (button.dataset.action === 'login') {
      openLogin(platform);
      return;
    }
    if (button.dataset.action !== 'logout') return;
    button.disabled = true;
    try {
      const result = await api.logoutAccount(platform);
      if (result && result.ok) {
        applyAccounts(result.accounts);
        showToast(`已退出${ACCOUNT_LABELS[platform]}账号`);
      } else {
        showToast((result && result.error) || '退出失败，请稍后重试');
      }
    } catch {
      showToast('退出失败，请稍后重试');
    } finally {
      button.disabled = false;
    }
  }

  function setLoginUi({ phase, qr, message }) {
    if (!state.login.open) return;
    state.login.phase = phase;
    els.loginOverlay.dataset.phase = phase;
    if (typeof qr === 'string' && qr) {
      els.loginQr.src = qr;
      els.loginQr.hidden = false;
    }
    if (phase === 'loading') els.loginQr.hidden = true;
    if (phase === 'error' && !els.loginQr.getAttribute('src')) els.loginQr.hidden = true;
    const showMask = phase === 'expired' || phase === 'error';
    els.loginMask.hidden = !showMask;
    if (showMask) {
      els.loginMaskText.textContent = message || (phase === 'expired' ? '二维码已过期，请刷新后重新扫码。' : '获取二维码失败，请重试。');
      els.loginRefreshBtn.textContent = phase === 'expired' ? '刷新二维码' : '重试';
    }
    let statusText = message || '';
    if (!statusText) {
      const copy = LOGIN_COPY[state.login.platform] || {};
      if (phase === 'loading') statusText = copy.loading || '正在获取二维码…';
      else if (phase === 'waiting') statusText = '请使用手机 App 扫码登录';
      else if (phase === 'scanned') statusText = '已扫码，请在手机上确认登录';
      else if (phase === 'success') statusText = '登录成功，正在保存账号信息…';
    }
    els.loginStatusText.textContent = statusText;
  }

  async function requestLoginQr(platform) {
    const login = state.login;
    if (!login.open || login.platform !== platform) return;
    const seq = (login.seq || 0) + 1;
    login.seq = seq;
    const copy = LOGIN_COPY[platform] || {};
    els.loginQr.hidden = true;
    els.loginQr.removeAttribute('src');
    els.loginMask.hidden = true;
    setLoginUi({ phase: 'loading', message: copy.loading || '正在获取二维码…' });
    let result = null;
    try {
      if (platform === 'bilibili') result = await api.startBilibiliLogin();
      else if (platform === 'xiaohongshu') result = await api.startXiaohongshuLogin();
      else if (platform === 'netease') result = await api.startNeteaseLogin();
      else result = await api.startDouyinLogin();
    } catch {
      result = { ok: false, error: '获取二维码失败，请检查网络后重试。' };
    }
    if (!state.login.open || state.login.platform !== platform || state.login.seq !== seq) {
      if (result && result.ok && result.sessionId) api.cancelLogin(platform, result.sessionId).catch(() => {});
      return;
    }
    if (!result || !result.ok) {
      setLoginUi({ phase: 'error', message: (result && result.error) || '获取二维码失败，请重试。' });
      return;
    }
    state.login.sessionId = result.sessionId || '';
    if (platform === 'netease' && result.browser) {
      setLoginUi({ phase: 'loading', message: '已打开网易云音乐登录窗口，请在窗口中扫码或登录。' });
      return;
    }
    if ((platform === 'bilibili' || platform === 'netease') && result.qr) {
      const appName = PLATFORM_APPS[platform] || '手机';
      setLoginUi({ phase: 'waiting', qr: result.qr, message: `请使用「${appName}」App 扫码登录` });
    }
    // 抖音 / 小红书：二维码由主进程从登录页取出后通过 login 事件发送。
  }

  function openLogin(platform) {
    if (!LOGIN_COPY[platform]) return;
    if (state.login.open) closeLogin({ cancel: true });
    const copy = LOGIN_COPY[platform];
    state.login = { open: true, platform, sessionId: '', phase: 'loading', seq: (state.login.seq || 0) + 1 };
    els.loginTitle.textContent = copy.title;
    els.loginLogo.textContent = copy.logo;
    els.loginLogo.className = `account-logo ${platform}`;
    els.loginTip.textContent = copy.tip;
    els.loginQr.hidden = true;
    els.loginQr.removeAttribute('src');
    els.loginMask.hidden = true;
    els.loginOverlay.dataset.phase = 'loading';
    els.loginStatusText.textContent = copy.loading;
    els.loginOverlay.classList.add('open');
    els.loginOverlay.setAttribute('aria-hidden', 'false');
    setTimeout(() => {
      if (state.login.open) els.loginCloseBtn.focus({ preventScroll: true });
    }, 50);
    requestLoginQr(platform);
  }

  function closeLogin({ cancel = true } = {}) {
    if (!state.login.open) return;
    const { platform, sessionId } = state.login;
    if (cancel && platform) api.cancelLogin(platform, sessionId || undefined).catch(() => {});
    state.login = { open: false, platform: '', sessionId: '', phase: 'idle', seq: (state.login.seq || 0) + 1 };
    els.loginOverlay.classList.remove('open');
    els.loginOverlay.setAttribute('aria-hidden', 'true');
    els.loginMask.hidden = true;
    els.loginQr.hidden = true;
    els.loginQr.removeAttribute('src');
  }

  /* ---------- What's new dialog (shown once per version) ---------- */

  function showChangelog(notes) {
    if (!notes || !Array.isArray(notes.items) || !notes.items.length) return;
    state.changelog = notes;
    state.changelogOpen = true;
    if (els.changelogTitle) els.changelogTitle.textContent = notes.title || '本次更新内容';
    if (els.changelogVersion) els.changelogVersion.textContent = notes.version ? `v${notes.version}` : '';
    if (els.changelogList) {
      els.changelogList.textContent = '';
      for (const item of notes.items) {
        const li = document.createElement('li');
        li.textContent = item;
        els.changelogList.appendChild(li);
      }
    }
    els.changelogOverlay.classList.add('open');
    els.changelogOverlay.setAttribute('aria-hidden', 'false');
    setTimeout(() => {
      if (state.changelogOpen && els.changelogOkBtn) els.changelogOkBtn.focus({ preventScroll: true });
    }, 60);
  }

  async function ackChangelog() {
    if (!state.changelogOpen) return;
    state.changelogOpen = false;
    els.changelogOverlay.classList.remove('open');
    els.changelogOverlay.setAttribute('aria-hidden', 'true');
    const version = (state.changelog && state.changelog.version) || state.version || '';
    state.settings = { ...state.settings, lastSeenVersion: version };
    try {
      const result = await api.ackChangelog();
      if (result && result.ok === false) showToast(result.error || '保存更新提示状态失败', 2200);
    } catch {
      showToast('保存更新提示状态失败', 2200);
    }
  }

  /* ---------- Tutorial (settings entry + first-run auto open) ---------- */

  function tutorialScenes() {
    return Array.isArray(TUTORIAL.TUTORIAL_SCENES) ? TUTORIAL.TUTORIAL_SCENES : [];
  }

  function ensureTutorialTabs() {
    if (!els.tutorialTabs || els.tutorialTabs.childElementCount) return;
    tutorialScenes().forEach((scene, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tutorial-tab';
      btn.setAttribute('role', 'tab');
      btn.dataset.index = String(index);
      btn.textContent = scene.tab || '';
      els.tutorialTabs.appendChild(btn);
    });
  }

  function renderTutorial() {
    const list = tutorialScenes();
    if (!list.length) return;
    state.tutorialIndex = Math.max(0, Math.min(state.tutorialIndex, list.length - 1));
    const scene = list[state.tutorialIndex];
    ensureTutorialTabs();
    if (els.tutorialImage) {
      if (els.tutorialImage.getAttribute('src') !== scene.gif) els.tutorialImage.src = scene.gif;
      els.tutorialImage.alt = scene.title || '';
    }
    if (els.tutorialStepTitle) els.tutorialStepTitle.textContent = scene.title || '';
    if (els.tutorialStepDesc) els.tutorialStepDesc.textContent = scene.description || '';
    if (els.tutorialCounter) els.tutorialCounter.textContent = `${state.tutorialIndex + 1} / ${list.length}`;
    if (els.tutorialPrevBtn) els.tutorialPrevBtn.disabled = state.tutorialIndex === 0;
    if (els.tutorialNextBtn) els.tutorialNextBtn.textContent = state.tutorialIndex === list.length - 1 ? '完成' : '下一步';
    if (els.tutorialTabs) {
      Array.from(els.tutorialTabs.children).forEach((tab, index) => {
        const active = index === state.tutorialIndex;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }
  }

  function showTutorial() {
    if (!tutorialScenes().length) return;
    if (!state.tutorialOpen) state.tutorialIndex = 0;
    state.tutorialOpen = true;
    renderTutorial();
    els.tutorialOverlay.classList.add('open');
    els.tutorialOverlay.setAttribute('aria-hidden', 'false');
    setTimeout(() => {
      if (state.tutorialOpen && els.tutorialNextBtn) els.tutorialNextBtn.focus({ preventScroll: true });
    }, 60);
  }

  async function ackTutorial() {
    state.settings = { ...state.settings, tutorialPending: false, lastSeenVersion: state.version || state.settings.lastSeenVersion };
    try {
      const result = await api.ackTutorial();
      if (result && result.ok === false) showToast(result.error || '保存教程状态失败', 2200);
    } catch {
      showToast('保存教程状态失败', 2200);
    }
  }

  function closeTutorial({ focus = true } = {}) {
    if (!state.tutorialOpen) return;
    state.tutorialOpen = false;
    els.tutorialOverlay.classList.remove('open');
    els.tutorialOverlay.setAttribute('aria-hidden', 'true');
    if (state.settings.tutorialPending) ackTutorial();
    if (!focus) return;
    if (state.settingsOpen && els.settingsBackBtn) {
      els.settingsBackBtn.focus({ preventScroll: true });
    } else if (els.urlInput) {
      els.urlInput.focus({ preventScroll: true });
    }
  }

  function stepTutorial(delta) {
    if (!state.tutorialOpen) return;
    const list = tutorialScenes();
    const next = state.tutorialIndex + delta;
    if (next < 0) return;
    if (next >= list.length) {
      closeTutorial();
      return;
    }
    state.tutorialIndex = next;
    renderTutorial();
  }

  function replayTutorial() {
    const list = tutorialScenes();
    const scene = list[state.tutorialIndex];
    if (!scene || !els.tutorialImage) return;
    els.tutorialImage.src = `${scene.gif}?t=${Date.now()}`;
  }

  function handleLoginEvent(event) {
    if (!event || !state.login.open || state.login.platform !== event.platform) return;
    if (state.login.sessionId && event.sessionId && event.sessionId !== state.login.sessionId) return;
    if (event.status === 'loading') {
      setLoginUi({ phase: 'loading', message: event.message || (LOGIN_COPY[event.platform] || {}).loading });
      return;
    }
    if (event.status === 'waiting' || event.status === 'ready') {
      const appName = PLATFORM_APPS[event.platform] || '手机';
      setLoginUi({ phase: 'waiting', qr: event.qr, message: event.message || `请使用「${appName}」App 扫码登录` });
      return;
    }
    if (event.status === 'scanned') {
      setLoginUi({ phase: 'scanned', message: event.message || '已扫码，请在手机上确认登录' });
      return;
    }
    if (event.status === 'expired') {
      setLoginUi({ phase: 'expired', message: event.message || '二维码已过期，请刷新后重新扫码。' });
      return;
    }
    if (event.status === 'error') {
      setLoginUi({ phase: 'error', message: event.message || '登录失败，请重试。' });
      return;
    }
    if (event.status === 'success') {
      const label = ACCOUNT_LABELS[event.platform] || '';
      setLoginUi({ phase: 'success', message: `${label} 登录成功` });
      if (event.account) {
        state.accounts = { ...state.accounts, [event.platform]: event.account };
        renderAccountsUi();
      }
      const name = (event.account && event.account.name) || `${label}账号`;
      showToast(`${label} 登录成功：${name}`, 2400);
      setTimeout(() => {
        if (state.login.open && state.login.platform === event.platform) closeLogin({ cancel: false });
      }, 900);
    }
  }

  /* ---------- Events ---------- */

  // Window dragging is handled here instead of CSS `-webkit-app-region: drag`.
  // Native drag regions on this transparent frameless window marked part of the
  // titlebar buttons as HTCAPTION, which swallowed clicks near their edges.
  function bindWindowDrag() {
    if (!api || typeof api.windowDragStart !== 'function') return;
    const interactiveSelector = 'button, a, input, select, textarea, label, [data-no-drag]';
    const zones = document.querySelectorAll('.topbar, .settings-head');
    let activePointer = null;

    const stopDrag = () => {
      if (activePointer === null) return;
      activePointer = null;
      Promise.resolve(api.windowDragEnd()).catch(() => {});
    };

    for (const zone of zones) {
      zone.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || !event.isPrimary || activePointer !== null) return;
        const target = event.target;
        if (target instanceof Element && target.closest(interactiveSelector)) return;
        activePointer = event.pointerId;
        try {
          zone.setPointerCapture(event.pointerId);
        } catch { /* ignore */ }
        event.preventDefault();
        Promise.resolve(api.windowDragStart()).catch(stopDrag);
      });
      zone.addEventListener('pointerup', stopDrag);
      zone.addEventListener('pointercancel', stopDrag);
      zone.addEventListener('lostpointercapture', stopDrag);
    }
    window.addEventListener('blur', stopDrag);
  }

  function bindEvents() {
    els.urlInput.addEventListener('input', () => handleInputChanged());
    els.urlInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        if (!state.link && els.urlInput.value.trim()) {
          resolveInput(els.urlInput.value.trim());
          return;
        }
        setTimeout(() => { if (state.link) handleAdd(); }, 0);
      }
    });
    els.clearBtn.addEventListener('click', () => {
      resetInput();
      els.urlInput.focus();
    });
    els.pasteBtn.addEventListener('click', async () => {
      const ok = await fillFromClipboard({ force: true, allowAuto: true });
      if (ok && !state.addBusy) els.urlInput.focus();
    });
    els.addBtn.addEventListener('click', handleAdd);

    els.qualitySelect.addEventListener('change', async () => {
      const quality = els.qualitySelect.value;
      const ok = await applySettingsPatch({ quality }, { toast: `默认清晰度：${qualityToastLabel(quality)}` });
      if (!ok) els.qualitySelect.value = state.settings.quality;
    });

    els.tabActive.addEventListener('click', () => {
      if (state.activeTab === 'active') return;
      state.activeTab = 'active';
      state.taskSignature = '';
      renderTasks(true);
    });
    els.tabDone.addEventListener('click', () => {
      if (state.activeTab === 'done') return;
      state.activeTab = 'done';
      state.taskSignature = '';
      renderTasks(true);
    });
    els.taskList.addEventListener('click', handleTaskAction);

    const openDirectory = async () => {
      const result = await api.openDownloads();
      if (result && result.ok === false) showToast(result.error || '无法打开下载文件夹');
    };
    els.openDirBtn.addEventListener('click', openDirectory);
    if (els.hintClipboardBtn) {
      els.hintClipboardBtn.addEventListener('click', async () => {
        const ok = await fillFromClipboard({ force: true, allowAuto: true });
        if (ok) refreshClipboardHint();
      });
    }

    els.settingsBtn.addEventListener('click', openSettings);
    // 右上角 × 与主面板含义一致：隐藏窗口到托盘；回到主面板用左上角的返回按钮（或「完成」/ Esc）
    els.settingsCloseBtn.addEventListener('click', () => api.hideWindow());
    els.settingsBackBtn.addEventListener('click', () => closeSettings());
    els.settingsDoneBtn.addEventListener('click', () => closeSettings());
    els.settingsOverlay.addEventListener('click', (event) => {
      if (event.target === els.settingsOverlay) closeSettings();
    });
    els.closeBtn.addEventListener('click', () => api.hideWindow());

    els.chooseDirBtn.addEventListener('click', async () => {
      const picked = await api.chooseDirectory(state.settings.downloadDir);
      if (picked && !picked.canceled && picked.path) {
        await applySettingsPatch({ downloadDir: picked.path }, { toast: '保存位置已更新' });
      }
    });

    els.settingsQuality.addEventListener('change', async () => {
      const quality = els.settingsQuality.value;
      await applySettingsPatch({ quality }, { toast: `默认清晰度已更新：${qualityToastLabel(quality)}` });
    });

    els.settingsInterval.addEventListener('change', async () => {
      const seconds = Number(els.settingsInterval.value) || 0;
      const ok = await applySettingsPatch(
        { taskIntervalSec: seconds },
        { toast: seconds > 0 ? `任务间隔：${seconds} 秒` : '已关闭任务间隔' },
      );
      if (!ok) syncSettingsUi();
    });

    els.riskCooldownToggle.addEventListener('change', async () => {
      const desired = els.riskCooldownToggle.checked;
      const ok = await applySettingsPatch(
        { riskCooldown: desired },
        { toast: desired ? '已开启触发风控自动冷却' : '已关闭触发风控自动冷却' },
      );
      if (!ok) syncSettingsUi();
    });

    els.settingsCookies.addEventListener('change', async () => {
      const mode = els.settingsCookies.value;
      if (mode === 'account') {
        const hasAny = PLATFORMS.some((platform) => Boolean(state.accounts[platform]));
        const toastText = hasAny ? '已使用扫码登录的账号下载' : '已选择账号登录态，请先在上方扫码登录';
        await applySettingsPatch({ cookiesMode: 'account' }, { toast: toastText });
        return;
      }
      if (mode === 'file' && !state.settings.cookieFile) {
        const picked = await api.chooseCookieFile();
        if (!picked || picked.canceled || !picked.path) {
          syncSettingsUi();
          return;
        }
        await applySettingsPatch({ cookieFile: picked.path, cookiesMode: 'file' }, { toast: '已使用 cookies.txt' });
        return;
      }
      await applySettingsPatch({ cookiesMode: mode }, { toast: '登录状态设置已更新' });
    });

    els.accountList.addEventListener('click', handleAccountAction);
    els.loginCloseBtn.addEventListener('click', () => closeLogin());
    els.loginRefreshBtn.addEventListener('click', () => requestLoginQr(state.login.platform));
    els.loginOverlay.addEventListener('click', (event) => {
      if (event.target === els.loginOverlay) closeLogin();
    });
    if (els.changelogOkBtn) els.changelogOkBtn.addEventListener('click', () => ackChangelog());

    if (els.openTutorialBtn) els.openTutorialBtn.addEventListener('click', () => showTutorial());
    if (els.tutorialCloseBtn) els.tutorialCloseBtn.addEventListener('click', () => closeTutorial());
    if (els.tutorialPrevBtn) els.tutorialPrevBtn.addEventListener('click', () => stepTutorial(-1));
    if (els.tutorialNextBtn) els.tutorialNextBtn.addEventListener('click', () => stepTutorial(1));
    if (els.tutorialReplayBtn) els.tutorialReplayBtn.addEventListener('click', replayTutorial);
    if (els.tutorialTabs) {
      els.tutorialTabs.addEventListener('click', (event) => {
        const tab = event.target.closest('.tutorial-tab');
        if (!tab) return;
        const index = Number(tab.dataset.index);
        if (!Number.isInteger(index)) return;
        state.tutorialIndex = index;
        renderTutorial();
      });
    }

    els.chooseCookieBtn.addEventListener('click', async () => {
      const picked = await api.chooseCookieFile();
      if (!picked || picked.canceled || !picked.path) return;
      await applySettingsPatch({ cookieFile: picked.path, cookiesMode: 'file' }, { toast: '已更新 cookies.txt' });
    });

    els.autoDownloadToggle.addEventListener('change', async () => {
      const desired = els.autoDownloadToggle.checked;
      const ok = await applySettingsPatch(
        { autoDownloadOnPaste: desired },
        { toast: desired ? '已开启：粘贴后自动下载' : '已关闭：粘贴后先预览确认' },
      );
      if (!ok) syncSettingsUi();
    });

    els.autoStartToggle.addEventListener('change', async () => {
      const desired = els.autoStartToggle.checked;
      const ok = await applySettingsPatch({ autoStart: desired }, { toast: desired ? '已开启开机自启' : '已关闭开机自启' });
      if (!ok) syncSettingsUi();
    });

    els.pinBtn.addEventListener('click', () => setPinned(state.settings.pinOnTop === false));
    els.pinOnTopToggle.addEventListener('change', async () => {
      await setPinned(els.pinOnTopToggle.checked);
    });
    els.settingsDisplay.addEventListener('change', async () => {
      const target = els.settingsDisplay.value;
      await applySettingsPatch({ displayTarget: target }, { toast: '弹出显示器已更新' });
    });
    if (els.settingsBarDisplay) {
      els.settingsBarDisplay.addEventListener('change', async () => {
        await applySettingsPatch({ barDisplayId: els.settingsBarDisplay.value }, { toast: '输入条显示器已更新' });
      });
    }
    if (els.barClickToggle) {
      els.barClickToggle.addEventListener('change', async () => {
        const desired = els.barClickToggle.checked;
        const ok = await applySettingsPatch(
          { barClickDownload: desired },
          { toast: desired ? '已开启：单击输入条自动下载' : '已关闭：单击输入条只聚焦输入框' },
        );
        if (!ok) syncSettingsUi();
      });
    }
    if (els.barSoundToggle) {
      els.barSoundToggle.addEventListener('change', async () => {
        const desired = els.barSoundToggle.checked;
        const ok = await applySettingsPatch(
          { barSound: desired },
          { toast: desired ? '已开启下载完成提示音' : '已关闭下载完成提示音' },
        );
        if (!ok) syncSettingsUi();
      });
    }
    if (els.barSkinGrid) {
      els.barSkinGrid.addEventListener('click', async (event) => {
        const btn = event.target.closest('.skin-opt');
        if (!btn) return;
        const skin = btn.dataset.skin;
        if (!skin || skin === state.settings.barSkin) return;
        const labels = {
          liquid: '液态胶囊',
          fluent: 'Fluent 云母',
          minimal: '极简线条',
          vivid: '灵动双色',
          gauge: '仪表环',
        };
        const ok = await applySettingsPatch({ barSkin: skin }, { toast: `输入条外观：${labels[skin] || skin}` });
        if (!ok) syncSettingsUi();
      });
    }
    if (els.settingsBarWidth) {
      // 拖动滑块时按 40ms 节流发预览，让任务栏输入条实时跟着变宽变窄；
      // 松手（change）才正式保存。同一宽度不重复发。
      let previewTimer = null;
      let previewPending = null;
      let previewLast = null;
      const flushPreview = () => {
        previewTimer = null;
        const next = previewPending;
        previewPending = null;
        if (next === null || next === previewLast) return;
        previewLast = next;
        api.previewBarWidth(next);
      };
      const sendPreview = (value) => {
        const width = Number(value);
        if (!Number.isFinite(width)) return;
        previewPending = width;
        if (previewTimer) return;
        previewTimer = setTimeout(flushPreview, 40);
      };
      const cancelPreview = () => {
        if (previewTimer) clearTimeout(previewTimer);
        previewTimer = null;
        previewPending = null;
      };
      els.settingsBarWidth.addEventListener('input', () => {
        if (els.settingsBarWidthValue) els.settingsBarWidthValue.textContent = `${els.settingsBarWidth.value} px`;
        sendPreview(els.settingsBarWidth.value);
      });
      els.settingsBarWidth.addEventListener('change', async () => {
        const width = Number(els.settingsBarWidth.value);
        cancelPreview();
        previewLast = null;
        const ok = await applySettingsPatch({ barWidth: width }, { toast: `输入条宽度：${width} px` });
        // 保存失败时把预览恢复到已保存的宽度，避免输入条停在未保存的尺寸。
        if (!ok) api.previewBarWidth(Number(state.settings.barWidth) || 410);
      });
    }
    if (els.autoUpdateToggle) {
      els.autoUpdateToggle.addEventListener('change', async () => {
        const desired = els.autoUpdateToggle.checked;
        const ok = await applySettingsPatch(
          { autoCheckUpdate: desired },
          { toast: desired ? '已开启自动检查更新' : '已关闭自动检查更新' },
        );
        if (!ok) syncSettingsUi();
      });
    }
    if (els.checkUpdateBtn) {
      els.checkUpdateBtn.addEventListener('click', () => {
        const mode = els.checkUpdateBtn.dataset.mode;
        if (mode === 'download' || mode === 'apply') handleUpdateAction();
        else handleCheckUpdate();
      });
    }
    if (els.updateActionBtn) els.updateActionBtn.addEventListener('click', handleUpdateAction);
    if (els.updateDismissBtn) {
      els.updateDismissBtn.addEventListener('click', () => {
        const st = state.update;
        if (st && st.latestVersion) state.dismissedUpdateVersion = st.latestVersion;
        renderUpdateUi();
      });
    }
    els.hotkeyEditBtn.addEventListener('click', startHotkeyCapture);

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (state.tutorialOpen) closeTutorial();
        else if (state.changelogOpen) ackChangelog();
        else if (state.login.open) closeLogin();
        else if (state.settingsOpen) closeSettings();
        else api.hideWindow();
        return;
      }
      if (state.tutorialOpen && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        event.preventDefault();
        stepTutorial(event.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      if ((state.login.open || state.settingsOpen || state.changelogOpen || state.tutorialOpen) && event.key === 'Tab') {
        const root = state.tutorialOpen
          ? els.tutorialOverlay
          : (state.changelogOpen ? els.changelogOverlay : (state.login.open ? els.loginOverlay : els.settingsOverlay));
        const focusable = Array.from(root.querySelectorAll('button:not([disabled]), select:not([disabled]), input:not([disabled])'));
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    });

    api.onTasksUpdate((tasks) => {
      state.tasks = Array.isArray(tasks) ? tasks : [];
      renderTasks();
      renderSearchHint();
    });
    api.onQueueUpdate((info) => {
      state.queue = info && typeof info === 'object' ? info : null;
      state.queueAt = Date.now();
      renderQueueBanner();
    });
    api.onTaskCompleted((task) => {
      if (!task) return;
      const shortTitle = String(task.title || '视频').slice(0, 22);
      showToast(`已保存：${shortTitle}`, 2600);
    });
    api.onWindowShown((payload) => {
      const trigger = payload && payload.trigger;
      // Clicking the taskbar bar opens the panel in the background so the bar
      // input keeps keyboard focus.
      if (trigger === 'bar-open') return;
      if (state.login.open) closeLogin();
      if (state.settingsOpen) closeSettings({ focus: false });
      if (state.tutorialOpen && els.tutorialNextBtn) els.tutorialNextBtn.focus({ preventScroll: true });
      else if (state.changelogOpen && els.changelogOkBtn) els.changelogOkBtn.focus({ preventScroll: true });
      else focusLauncher();
      if (!els.urlInput.value.trim()) fillFromClipboard({ force: false });
      refreshClipboardHint();
    });
    window.addEventListener('focus', () => { refreshClipboardHint(); });
    setInterval(() => {
      if (document.hasFocus()) refreshClipboardHint();
    }, 1200);
    api.onOpenSettings(() => {
      // 打开设置时真正取消后台登录会话（包括网易云独立登录窗口），避免主进程继续轮询。
      if (state.login.open) closeLogin();
      openSettings();
    });
    api.onClipboardFill((payload) => {
      const supplied = payload && typeof payload.text === 'string' ? payload.text : null;
      fillFromClipboard({ force: true, suppliedText: supplied });
    });
    api.onDisplaysChanged((list) => {
      state.displays = Array.isArray(list) ? list : [];
      renderDisplayOptions();
    });
    api.onAccountsChanged((accounts) => {
      applyAccounts(accounts);
    });
    api.onLoginEvent((event) => {
      handleLoginEvent(event);
    });
    api.onSettingsChanged((settings) => {
      if (!settings) return;
      state.settings = { ...state.settings, ...settings };
      syncSettingsUi();
      renderActionState();
    });
    api.onUpdateState((update) => {
      if (!update || typeof update !== 'object') return;
      const prev = state.update;
      state.update = update;
      if (update.status === 'ready' && (!prev || prev.status !== 'ready')) {
        showToast(`更新 v${update.latestVersion} 已下载，重启即可生效`, 2600);
      }
      renderUpdateUi();
    });
  }

  async function init() {
    bindEvents();
    bindWindowDrag();
    try {
      const data = await api.bootstrap();
      state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
      state.settings = { ...state.settings, ...(data.settings || {}) };
      state.channel = data.channel || state.settings.channel || 'stable';
      state.queue = data.queue && typeof data.queue === 'object' ? data.queue : null;
      state.queueAt = Date.now();
      applyAccounts(data.accounts);
      if (data.version) {
        state.version = data.version;
        els.versionLabel.textContent = `v${data.version}${state.channel === 'dev' ? ' 开发版' : ''}`;
      }
      state.update = data.update && typeof data.update === 'object' ? data.update : null;
      await refreshDisplays();
      syncSettingsUi();
      renderTasks(true);
      renderAllInputState();
      refreshClipboardHint();
      // 全新安装首次启动优先展示使用教程（只弹一次）；从旧版本升级上来的用户只弹更新公告。
      const notes = data.changelog;
      const seenVersion = String(state.settings.lastSeenVersion || '');
      const tutorialPending = data.tutorialPending === true || state.settings.tutorialPending === true;
      state.settings.tutorialPending = tutorialPending;
      if (tutorialPending) {
        setTimeout(() => showTutorial(), 200);
      } else if (notes && Array.isArray(notes.items) && notes.items.length && state.version && seenVersion !== String(state.version)) {
        setTimeout(() => showChangelog(notes), 200);
      }
      // The panel now starts hidden behind the taskbar bar; focus and
      // clipboard detection happen when the panel is actually shown.
    } catch (error) {
      showToast('应用初始化失败，请重新启动。', 4000);
    }
  }

  init();
})();
