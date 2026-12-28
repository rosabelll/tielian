'use strict';

(() => {
  const api = window.tielian;
  const viewApi = window.TIELIAN_BAR_VIEW;
  const bar = document.getElementById('bar');
  const input = document.getElementById('barInput');
  const chip = document.getElementById('statusChip');
  const queueBadge = document.getElementById('queueBadge');
  const queueCountEl = document.getElementById('queueCount');
  const statusDot = document.getElementById('statusDot');
  const leadIco = document.getElementById('leadIco');
  const barSub = document.getElementById('barSub');
  const barMeta = document.getElementById('barMeta');
  const ringIco = document.getElementById('ringIco');
  const ringVal = document.getElementById('ringVal');

  const SKINS = viewApi.SKINS;
  const glyphMarkup = viewApi.glyphMarkup;

  // Keep plain clicks completely free of charging feedback: the progress line
  // only starts after the button has been held for PRESS_DELAY_MS, and the
  // total hold (delay + charge) gives a forgiving anti-mistouch window.
  const PRESS_DELAY_MS = 250;
  const CHARGE_MS = 700;
  const MOVE_CANCEL_PX = 8;
  const CLICK_DEDUPE_MS = 5000;

  const state = {
    settings: { autoDownloadOnPaste: true, barClickDownload: true, barSound: true, barSkin: 'liquid' },
    skin: 'liquid',
    status: { kind: 'idle', label: '', percent: 0, title: '', detail: '' },
    localFlash: null,
    localFlashTimer: null,
    adding: false,
    pressed: null,
    delayTimer: null,
    pressTimer: null,
    armed: false,
    dragging: false,
    suppressClickUntil: 0,
    inputDirty: false,
    editing: false,
    lastClickAt: 0,
    lastHandledClipboard: { text: '', at: 0 },
    pulseTimer: null,
    shownQueueCount: 0,
    audioCtx: null,
    update: null,
    flashUpdateKey: '',
  };

  function flashUpdateIfNeeded(update) {
    if (!update || typeof update !== 'object') return;
    const version = update.latestVersion || '';
    if (!version) return;
    if (update.status === 'available' && state.flashUpdateKey !== `available:${version}`) {
      state.flashUpdateKey = `available:${version}`;
      setLocalFlash(`发现新版本 v${version}`, 'idle', 6000);
    } else if (update.status === 'ready' && state.flashUpdateKey !== `ready:${version}`) {
      state.flashUpdateKey = `ready:${version}`;
      setLocalFlash(`更新 v${version} 已就绪`, 'done', 6000);
    }
  }

  function clickDownloadEnabled() {
    return state.settings.barClickDownload !== false;
  }

  function placeholderText() {
    return viewApi.placeholderTextFor(state.settings);
  }

  function setTheme(theme) {
    const light = theme === 'light';
    document.body.classList.toggle('theme-light', light);
    document.body.classList.toggle('theme-dark', !light);
  }

  function setSkin(value) {
    const skin = SKINS.includes(value) ? value : 'liquid';
    state.skin = skin;
    document.body.dataset.skin = skin;
    bar.dataset.skin = skin;
  }

  function setMarkup(el, cacheKey, markup) {
    if (!el) return;
    if (el[cacheKey] === markup) return;
    el[cacheKey] = markup;
    el.innerHTML = markup;
  }

  function writeAttr(el, key, value) {
    const next = value === undefined || value === null ? '' : String(value);
    if (el.dataset[key] !== next) el.dataset[key] = next;
  }

  function writeText(el, text) {
    const next = text === undefined || text === null ? '' : String(text);
    if (el.textContent !== next) el.textContent = next;
  }

  function writeHidden(el, hidden) {
    const next = Boolean(hidden);
    if (el.hidden !== next) el.hidden = next;
  }

  // 状态切换的整条轻弹 / 错误抖动统一用 data-anim 驱动：
  // 动画本身交给 CSS 关键帧，结束时由 animationend 清掉属性，不再手写 setTimeout。
  let animFrame = 0;
  function triggerBarAnim(name) {
    if (bar.dataset.anim === name) {
      bar.dataset.anim = '';
      if (animFrame) cancelAnimationFrame(animFrame);
      animFrame = requestAnimationFrame(() => {
        animFrame = 0;
        bar.dataset.anim = name;
      });
      return;
    }
    bar.dataset.anim = name;
  }

  function clearBarAnim(event) {
    if (event && event.target !== bar) return;
    const anim = bar.dataset.anim;
    const expected = anim === 'kick' ? 'bar-spring-kick' : (anim === 'shake' ? 'bar-shake' : '');
    if (!expected || !event || event.animationName === expected) bar.dataset.anim = '';
  }

  function applyView(view) {
    const prevState = bar.dataset.state || '';
    writeAttr(bar, 'state', view.state);
    if (view.kick) springKickBar(view.state);

    writeAttr(bar, 'flash', view.flash);
    writeAttr(bar, 'platform', view.platform);
    writeAttr(bar, 'mode', view.input.mode);
    if (bar.style.getPropertyValue('--p') !== String(view.progress)) {
      bar.style.setProperty('--p', String(view.progress));
    }

    // Text pair (sub / meta) always describes the real task state; a transient
    // local flash only replaces the label shown in the right-hand chip.
    writeText(barSub, view.sub);
    writeHidden(barSub, !view.subShown);
    writeText(barMeta, view.meta);
    writeHidden(barMeta, !view.metaShown);

    setMarkup(leadIco, '__m', view.leadIcon);

    writeHidden(chip, !view.chip.show);
    writeText(chip, view.chip.text);
    const chipClasses = chip.classList;
    if (chipClasses.contains('is-pct') !== view.chip.isPct) chipClasses.toggle('is-pct', view.chip.isPct);
    if (chipClasses.contains('kbd') !== view.chip.isKbd) chipClasses.toggle('kbd', view.chip.isKbd);

    // Queue badge: a fixed, always-visible hint whenever the current download
    // has more tasks waiting behind it. Clicking it opens the main panel.
    writeHidden(queueBadge, !view.queue.show);
    writeText(queueCountEl, view.queue.countText);
    if (view.queue.show) {
      if (queueBadge.title !== view.queue.tip) queueBadge.title = view.queue.tip;
      if (queueBadge.getAttribute('aria-label') !== view.queue.tip) queueBadge.setAttribute('aria-label', view.queue.tip);
      if (view.queue.bump) springBump(queueBadge);
      state.shownQueueCount = view.queue.count;
    } else {
      state.shownQueueCount = 0;
    }

    writeText(ringVal, view.ring.value);
    writeHidden(ringVal, !view.ring.valueShown);
    setMarkup(ringIco, '__m', view.ring.glyphIcon);
    writeHidden(ringIco, !view.ring.glyphShown);

    // 展示态（标题 / 占位提示）不接收鼠标事件：单击不会把输入框切到编辑态、
    // 不会把光标移到末尾，右侧省略号稳定保留。只有显式进入编辑态（单击且剪贴板
    // 没有链接、或关闭单击下载后单击）才通过 .is-editable 放开输入。
    const editable = state.editing || state.inputDirty;
    if (input.classList.contains('is-editable') !== editable) input.classList.toggle('is-editable', editable);

    // Show the video title in the bar while a task is being resolved or while
    // the completion flash is visible; otherwise fall back to the editable
    // input so links can still be pasted with Ctrl+V.
    if (!state.inputDirty && !state.editing && input.value !== view.input.value) input.value = view.input.value;
    if (input.placeholder !== view.input.placeholder) input.placeholder = view.input.placeholder;
    if (bar.title !== view.input.titleAttr) bar.title = view.input.titleAttr;

    // 省略号：input 曾聚焦横向滚动过、或刚改窗口宽度时，会丢掉省略号/停在旧位置。
    // 只要不是「聚焦且正在编辑」，就保持从头显示，省略号稳定出现在右侧。
    const editingFocused = document.activeElement === input && view.input.mode === 'edit';
    if (!editingFocused && input.scrollLeft !== 0) {
      try { input.scrollLeft = 0; } catch { /* ignore */ }
    }
  }

  function renderStatus() {
    const status = state.status || { kind: 'idle', label: '' };
    const local = state.dragging ? null : (state.localFlash && state.localFlash.until > Date.now() ? state.localFlash : null);
    const view = viewApi.computeBarView({
      status,
      settings: state.settings,
      skin: state.skin,
      localFlash: local,
      dragging: state.dragging,
      inputDirty: state.inputDirty,
      editing: state.editing,
      previousState: bar.dataset.state || '',
      previousQueueCount: state.shownQueueCount || 0,
    });
    applyView(view);
  }

  // 下载进度时主进程会连续推多条状态：同一帧内只渲染一次。
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderStatus();
    });
  }

  function springKickBar(kind) {
    if (!['downloading', 'done', 'error'].includes(kind)) return;
    triggerBarAnim('kick');
  }

  function springBump(el) {
    if (!el || typeof el.animate !== 'function') return;
    try {
      el.animate([
        { transform: 'scale(1)' },
        { transform: 'scale(1.16)', offset: 0.4 },
        { transform: 'scale(0.96)', offset: 0.72 },
        { transform: 'scale(1)' },
      ], { duration: 420, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
    } catch { /* animation is optional */ }
  }

  function setLocalFlash(label, kind = 'done', duration = 1500, detail = '') {
    state.localFlash = {
      label: String(label || ''),
      kind: kind === 'danger' ? 'error' : kind,
      detail: String(detail || ''),
      until: Date.now() + duration,
    };
    if (state.localFlashTimer) clearTimeout(state.localFlashTimer);
    state.localFlashTimer = setTimeout(() => {
      state.localFlashTimer = null;
      state.localFlash = null;
      renderStatus();
    }, duration + 30);
    renderStatus();
  }

  function clearLocalFlash() {
    state.localFlash = null;
    if (state.localFlashTimer) {
      clearTimeout(state.localFlashTimer);
      state.localFlashTimer = null;
    }
  }

  function shake() {
    triggerBarAnim('shake');
  }

  function clearInput() {
    input.value = '';
    state.inputDirty = false;
    clearLocalFlash();
  }

  function focusInput({ select = false } = {}) {
    state.editing = true;
    renderStatus();
    try {
      input.focus({ preventScroll: true });
    } catch {
      try { input.focus(); } catch { /* ignore */ }
    }
    // 展示标题时（非用户输入）聚焦即全选：Ctrl+V 直接替换标题，文本也从头显示、保留省略号。
    const selectAll = select || (!state.inputDirty && input.value.length > 0);
    if (selectAll) {
      try { input.select(); } catch { /* ignore */ }
    } else {
      try { input.setSelectionRange(0, 0); } catch { /* ignore */ }
    }
    try { input.scrollLeft = 0; } catch { /* ignore */ }
    requestAnimationFrame(() => {
      try { input.scrollLeft = 0; } catch { /* ignore */ }
    });
  }

  function pulseDot() {
    if (!statusDot) return;
    statusDot.classList.remove('pop');
    void statusDot.offsetWidth;
    statusDot.classList.add('pop');
    if (state.pulseTimer) clearTimeout(state.pulseTimer);
    state.pulseTimer = setTimeout(() => {
      state.pulseTimer = null;
      statusDot.classList.remove('pop');
    }, 2500);
  }

  function playCompleteChime() {
    if (state.settings.barSound === false) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!state.audioCtx) state.audioCtx = new Ctx();
      const ctx = state.audioCtx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(0.09, now + 0.025);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);
      master.connect(ctx.destination);
      const notes = [
        { freq: 880, start: 0 },
        { freq: 1174.66, start: 0.11 },
      ];
      for (const note of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, now + note.start);
        gain.gain.setValueAtTime(0.0001, now + note.start);
        gain.gain.exponentialRampToValueAtTime(0.85, now + note.start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + 0.3);
        osc.connect(gain);
        gain.connect(master);
        osc.start(now + note.start);
        osc.stop(now + note.start + 0.34);
      }
    } catch { /* sound is optional */ }
  }

  async function enqueueLinks(links) {
    if (state.adding || !Array.isArray(links) || links.length === 0) {
      return { added: 0, duplicate: 0, failed: 0 };
    }
    state.adding = true;
    let added = 0;
    let duplicate = 0;
    let recent = 0;
    let failed = 0;
    try {
      for (const link of links) {
        let result = null;
        try {
          result = await api.addLink({ url: link.url, title: '待解析视频' });
        } catch {
          result = null;
        }
        if (result && result.ok) {
          const addedCount = Number.isFinite(Number(result.added)) ? Number(result.added) : 1;
          added += addedCount;
          recent += Number(result.skippedRecent) || 0;
          duplicate += Number(result.duplicate) || 0;
          if (addedCount === 0 && !(Number(result.skippedRecent) || 0) && !(Number(result.duplicate) || 0)) failed += 1;
        } else {
          failed += 1;
        }
      }
    } finally {
      state.adding = false;
    }

    if (added > 0) {
      state.inputDirty = false;
      let label = added > 1 ? `已加入 ${added} 首` : (links.length > 1 ? `已加入 ${added} 个` : '已加入队列');
      if (recent > 0) label += `（跳过 ${recent} 个刚下载的）`;
      setLocalFlash(label, 'done', 1800);
    } else if (recent > 0) {
      state.inputDirty = false;
      setLocalFlash('刚刚已下载过', 'idle', 1800);
    } else if (duplicate > 0) {
      state.inputDirty = false;
      setLocalFlash('已在队列中', 'done', 1500);
    } else if (failed > 0) {
      setLocalFlash('添加失败', 'error', 1900);
      shake();
    }
    return { added, duplicate, recent, failed };
  }

  async function handleIncoming(text, { fromPaste = false } = {}) {
    const raw = String(text || '').trim();
    if (!raw || state.adding) return;
    let links = [];
    try {
      links = await api.parseAllLinks(raw);
    } catch {
      links = [];
    }
    if (!Array.isArray(links) || links.length === 0) {
      if (fromPaste) {
        input.value = raw.slice(0, 500);
        state.inputDirty = true;
        input.select();
      }
      setLocalFlash('不是支持的链接', 'error', 1700);
      shake();
      return;
    }

    if (state.settings.autoDownloadOnPaste === false) {
      api.barOpenPanelWithText(raw);
      clearInput();
      setLocalFlash('在面板中确认', 'done', 1400);
      return;
    }

    await enqueueLinks(links);
  }

  /**
   * Click on the bar:
   * - click-download enabled: inspect the clipboard, enqueue every Bilibili /
   *   Douyin link found; if there is none, focus the input for Ctrl+V.
   * - click-download disabled: only focus the input (classic paste flow).
   */
  async function onBarClick(event) {
    if (event.button !== 0) return;
    const now = Date.now();
    if (now < state.suppressClickUntil) return;
    if (now - state.lastClickAt < 300) return;
    state.lastClickAt = now;

    if (!clickDownloadEnabled()) {
      focusInput();
      return;
    }
    if (state.adding) return;

    // 展示标题时单击不进入编辑态：只提示，标题与省略号保持原样。
    const showingTitle = Boolean(state.status && state.status.title) && !state.inputDirty;

    let text = '';
    try {
      text = await api.readClipboard();
    } catch {
      text = '';
    }
    const raw = String(text || '').trim();
    if (!raw) {
      if (!showingTitle) focusInput({ select: true });
      setLocalFlash('剪贴板为空', 'idle', 1400);
      return;
    }

    let links = [];
    try {
      links = await api.parseAllLinks(raw);
    } catch {
      links = [];
    }
    if (!Array.isArray(links) || links.length === 0) {
      if (!showingTitle) focusInput({ select: true });
      setLocalFlash('剪贴板没有支持的链接', 'idle', 1600);
      return;
    }

    const baseKind = state.status && state.status.kind;
    const busy = baseKind === 'downloading' || baseKind === 'queued' || baseKind === 'cooling';
    if (state.lastHandledClipboard.text === raw
      && (busy || now - state.lastHandledClipboard.at < CLICK_DEDUPE_MS)) {
      setLocalFlash('这条链接已处理过', 'idle', 1400);
      return;
    }
    state.lastHandledClipboard = { text: raw, at: now };
    await enqueueLinks(links);
  }

  /* ---------- Long press drag ---------- */

  function clearPress() {
    if (state.delayTimer) {
      clearTimeout(state.delayTimer);
      state.delayTimer = null;
    }
    if (state.pressTimer) {
      clearTimeout(state.pressTimer);
      state.pressTimer = null;
    }
    state.pressed = null;
    bar.classList.remove('charging');
  }

  function beginCharging() {
    state.delayTimer = null;
    if (!state.pressed || state.dragging) return;
    bar.classList.add('charging');
    state.pressTimer = setTimeout(armDrag, CHARGE_MS);
  }

  function armDrag() {
    if (!state.pressed || state.dragging) return;
    if (state.delayTimer) {
      clearTimeout(state.delayTimer);
      state.delayTimer = null;
    }
    state.pressTimer = null;
    state.armed = true;
    state.dragging = true;
    state.pressed.armed = true;
    bar.classList.remove('charging');
    bar.classList.add('armed');
    document.body.classList.add('dragging');
    try {
      window.getSelection().removeAllRanges();
    } catch { /* ignore */ }
    if (document.activeElement === input) {
      try { input.blur(); } catch { /* ignore */ }
    }
    try { input.scrollLeft = 0; } catch { /* ignore */ }
    const offsetX = Math.max(0, Math.min(Math.round(state.pressed.x), window.innerWidth));
    renderStatus();
    api.barDragStart({ offsetX });
  }

  function finishDragUi() {
    state.armed = false;
    state.dragging = false;
    state.pressed = null;
    if (state.delayTimer) {
      clearTimeout(state.delayTimer);
      state.delayTimer = null;
    }
    if (state.pressTimer) {
      clearTimeout(state.pressTimer);
      state.pressTimer = null;
    }
    bar.classList.remove('charging');
    bar.classList.remove('armed');
    document.body.classList.remove('dragging');
    state.suppressClickUntil = Math.max(state.suppressClickUntil, Date.now() + 280);
    renderStatus();
  }

  function endDragFromRenderer() {
    if (!state.armed) {
      finishDragUi();
      return;
    }
    state.suppressClickUntil = Date.now() + 400;
    api.barDragEnd();
  }

  function bindDragEvents() {
    bar.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || state.dragging) return;
      clearPress();
      state.armed = false;
      state.pressed = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        armed: false,
      };
      bar.classList.remove('armed');
      if (state.delayTimer) clearTimeout(state.delayTimer);
      state.delayTimer = setTimeout(beginCharging, PRESS_DELAY_MS);
    });

    document.addEventListener('pointermove', (event) => {
      if (!state.pressed || state.dragging) return;
      if (event.pointerId !== state.pressed.pointerId) return;
      const dx = event.clientX - state.pressed.x;
      const dy = event.clientY - state.pressed.y;
      // Moving before the threshold is a normal text selection / caret drag.
      if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) clearPress();
    });

    const onRelease = (event) => {
      if (event && event.button !== undefined && event.button !== 0) return;
      if (state.dragging) {
        endDragFromRenderer();
        return;
      }
      if (state.pressed) {
        clearPress();
      }
    };
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', () => {
      if (state.dragging) endDragFromRenderer();
      else clearPress();
    });
    bar.addEventListener('pointerleave', () => {
      if (!state.dragging && state.pressed) clearPress();
    });
    window.addEventListener('blur', () => {
      if (!state.dragging && state.pressed) clearPress();
    });
  }

  function bindEvents() {
    input.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = (event.clipboardData || window.clipboardData).getData('text');
      handleIncoming(text, { fromPaste: true });
    });

    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!state.inputDirty) return;
        const text = input.value.trim();
        if (text) handleIncoming(text, { fromPaste: false });
      } else if (event.key === 'Escape') {
        event.preventDefault();
        if (state.inputDirty) {
          clearInput();
          renderStatus();
        } else {
          input.blur();
        }
      }
    });

    input.addEventListener('input', () => {
      state.inputDirty = input.value.trim().length > 0;
      if (state.localFlash && state.localFlash.kind === 'error') {
        clearLocalFlash();
      }
      renderStatus();
    });

    // 编辑态里点击输入框只定位光标，不再冒泡成「单击下载」。
    input.addEventListener('click', (event) => {
      if (state.editing || state.inputDirty) event.stopPropagation();
    });

    // 失焦后回到展示态：输入框重新只读，从头显示，省略号回到右侧。
    input.addEventListener('blur', () => {
      state.editing = false;
      try { input.scrollLeft = 0; } catch { /* ignore */ }
      scheduleRender();
    });

    // 聚焦展示态（尚未编辑）时也从头显示：既不遮住省略号，也避免把长标题滚到末尾。
    input.addEventListener('focus', () => {
      if (state.inputDirty) return;
      try { input.scrollLeft = 0; } catch { /* ignore */ }
      requestAnimationFrame(() => {
        if (!state.inputDirty) {
          try { input.scrollLeft = 0; } catch { /* ignore */ }
        }
      });
    });

    // 输入条宽度变化（设置里的宽度滑块 / 首次缩到 180）后立刻重排一次，
    // 避免省略号要等到下一次状态更新才出现。
    window.addEventListener('resize', () => {
      if (!(document.activeElement === input && state.inputDirty)) {
        try { input.scrollLeft = 0; } catch { /* ignore */ }
      }
      scheduleRender();
    });

    bar.addEventListener('click', (event) => {
      onBarClick(event);
    });

    // The queue badge is a button inside the bar: keep its press from arming
    // the long-press drag and from triggering the bar's click-to-download.
    queueBadge.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });
    queueBadge.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      try { queueBadge.blur(); } catch { /* ignore */ }
      Promise.resolve(api.barOpenPanel()).catch(() => {});
    });

    bar.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      api.barContextMenu();
    });

    bindDragEvents();

    api.onBarStatus((status) => {
      if (!status || typeof status !== 'object') return;
      const prev = state.status || {};
      state.status = status;
      if (status.kind === 'done' && (prev.kind !== 'done' || prev.title !== status.title)) {
        playCompleteChime();
        pulseDot();
      }
      scheduleRender();
    });
    bar.addEventListener('animationend', clearBarAnim);
    api.onBarTheme((theme) => setTheme(theme));
    api.onBarDragFinished(() => finishDragUi());
    api.onUpdateState((update) => {
      if (!update || typeof update !== 'object') return;
      state.update = update;
      flashUpdateIfNeeded(update);
    });
    api.onSettingsChanged((settings) => {
      if (settings && typeof settings === 'object') {
        state.settings = { ...state.settings, ...settings };
        if (settings.barSkin) setSkin(settings.barSkin);
        document.body.classList.toggle('click-mode', clickDownloadEnabled());
        renderStatus();
      }
    });
  }

  async function init() {
    bindEvents();
    document.body.classList.toggle('click-mode', clickDownloadEnabled());
    try {
      const data = await api.barBootstrap();
      if (data) {
        if (data.settings) state.settings = { ...state.settings, ...data.settings };
        if (data.status) state.status = data.status;
        if (data.update) state.update = data.update;
        setSkin(state.settings.barSkin);
        setTheme(data.theme || 'dark');
      }
    } catch { /* keep defaults */ }
    document.body.classList.toggle('click-mode', clickDownloadEnabled());
    renderStatus();
    if (state.update) flashUpdateIfNeeded(state.update);
  }

  init();
})();
