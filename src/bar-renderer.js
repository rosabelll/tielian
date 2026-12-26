'use strict';

(() => {
  const api = window.tielian;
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

  const SKINS = ['liquid', 'fluent', 'minimal', 'vivid', 'gauge'];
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
    lastClickAt: 0,
    lastHandledClipboard: { text: '', at: 0 },
    pulseTimer: null,
    kickTimer: null,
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
    return clickDownloadEnabled() ? '复制链接，单击这里下载' : '按 Ctrl+V 粘贴 B站 / 抖音 / 小红书 / 网易云链接…';
  }

  function setTheme(theme) {
    const light = theme === 'light';
    document.body.classList.toggle('theme-light', light);
    document.body.classList.toggle('theme-dark', !light);
  }

  function statusLabel(status) {
    return status && status.label ? String(status.label) : '';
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

  function renderStatus() {
    const status = state.status || { kind: 'idle', label: '' };
    const local = state.dragging ? null : (state.localFlash && state.localFlash.until > Date.now() ? state.localFlash : null);
    const actualKind = resolveKind(status);
    const skinKind = state.dragging ? 'downloading' : actualKind;
    let label = statusLabel(status);
    const title = typeof status.title === 'string' ? status.title : '';
    const detail = typeof status.detail === 'string' ? status.detail : '';
    const percent = Math.max(0, Math.min(100, Math.round(Number(status.percent) || 0)));
    const platform = status.platform === 'douyin' || status.platform === 'xiaohongshu' || status.platform === 'netease' ? status.platform : 'bilibili';
    const queueCount = Math.max(0, Number(status.queueCount) || 0);

    if (state.dragging) {
      label = '拖动中';
    } else if (local) {
      label = local.label || '';
    }

    const progress = skinKind === 'done' ? 100 : (skinKind === 'downloading' || skinKind === 'pausing' ? percent : 0);

    const previousKind = bar.dataset.kind || '';
    const previousQueueCount = state.shownQueueCount || 0;
    bar.dataset.kind = skinKind;
    if (!state.dragging && previousKind && previousKind !== skinKind) {
      springKickBar(skinKind);
    }
    bar.dataset.flash = local && local.kind ? String(local.kind) : '';
    bar.dataset.chipKind = local && local.kind ? String(local.kind) : skinKind;
    bar.dataset.platform = platform;
    bar.style.setProperty('--p', String(progress));

    // Text pair (sub / meta) always describes the real task state; a transient
    // local flash only replaces the label shown in the right-hand chip.
    const sub = subTextFor(actualKind, detail);
    barSub.textContent = sub;
    barSub.hidden = !sub;

    let meta = metaTextFor(actualKind, statusLabel(status), detail, percent);
    if (state.dragging) meta = '';
    barMeta.textContent = meta;
    barMeta.hidden = !meta;

    const downloading = actualKind === 'downloading' || actualKind === 'pausing';
    const queueActive = downloading && queueCount > 0 && !state.dragging;
    const glyphKind = downloading ? 'downloading' : actualKind;
    setMarkup(leadIco, '__m', glyphMarkup(glyphKind));

    // Right chip content depends on skin: Fluent and Liquid show a clean
    // percentage while downloading and a Ctrl+V keycap while idle; Minimal
    // swaps its meta readout for a bare percentage while a queue badge is
    // shown; the others show the label from bar-status.
    let chipText = label;
    let chipStyle = '';
    if (state.skin === 'fluent' || state.skin === 'liquid') {
      if (actualKind === 'downloading' && !local) {
        chipText = percent + '%';
        chipStyle = 'pct';
      } else if (actualKind === 'idle' && !local && !state.dragging) {
        chipText = 'Ctrl+V';
        chipStyle = 'kbd';
      }
    } else if (state.skin === 'minimal' && queueActive && !local) {
      chipText = percent + '%';
      chipStyle = 'pct';
    }
    const showChip = Boolean(chipText) && (state.skin === 'minimal'
      ? queueActive && !local
      : state.skin !== 'gauge');
    chip.hidden = !showChip;
    chip.textContent = showChip ? chipText : '';
    chip.classList.toggle('is-pct', showChip && chipStyle === 'pct');
    chip.classList.toggle('kbd', showChip && chipStyle === 'kbd');

    // Queue badge: a fixed, always-visible hint whenever the current download
    // has more tasks waiting behind it. Clicking it opens the main panel.
    const showQueue = queueActive;
    queueBadge.hidden = !showQueue;
    if (showQueue) {
      queueCountEl.textContent = queueCount > 99 ? '99+' : String(queueCount);
      const queueTip = `队列中还有 ${queueCount} 个任务，点击打开面板查看`;
      queueBadge.title = queueTip;
      queueBadge.setAttribute('aria-label', queueTip);
      if (previousQueueCount > 0 && queueCount !== previousQueueCount) {
        springBump(queueBadge);
      }
      state.shownQueueCount = queueCount;
    } else {
      queueCountEl.textContent = '';
      state.shownQueueCount = 0;
    }

    // Gauge ring: percent while downloading/pausing, countdown while cooling,
    // otherwise the state glyph.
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
    ringVal.textContent = ringValue;
    ringVal.hidden = !ringValue;
    setMarkup(ringIco, '__m', ringGlyphKind ? glyphMarkup(ringGlyphKind) : '');
    ringIco.hidden = !ringGlyphKind;

    // Show the video title in the bar while a task is being resolved or while
    // the completion flash is visible; otherwise fall back to the editable
    // input so links can still be pasted with Ctrl+V.
    const taskTitle = title || '';
    const titleText = state.inputDirty ? '' : taskTitle;
    if (!state.inputDirty) {
      if (input.value !== titleText) input.value = titleText;
    }
    bar.dataset.mode = titleText ? 'title' : (state.inputDirty ? 'edit' : 'idle');
    input.placeholder = placeholderText();
    bar.title = state.inputDirty
      ? ''
      : [title, detail].filter(Boolean).join(' · ');
  }

  function springKickBar(kind) {
    if (!['downloading', 'done', 'error'].includes(kind)) return;
    bar.classList.remove('spring-kick');
    // force reflow so the spring animation replays on rapid state changes
    void bar.offsetWidth;
    bar.classList.add('spring-kick');
    if (state.kickTimer) clearTimeout(state.kickTimer);
    state.kickTimer = setTimeout(() => {
      state.kickTimer = null;
      bar.classList.remove('spring-kick');
    }, 500);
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
    bar.classList.remove('shake');
    // force reflow so the animation can replay
    void bar.offsetWidth;
    bar.classList.add('shake');
    setTimeout(() => bar.classList.remove('shake'), 340);
  }

  function clearInput() {
    input.value = '';
    state.inputDirty = false;
    clearLocalFlash();
  }

  function focusInput({ select = false } = {}) {
    try {
      input.focus({ preventScroll: true });
    } catch {
      try { input.focus(); } catch { /* ignore */ }
    }
    if (select) {
      try { input.select(); } catch { /* ignore */ }
    }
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

    let text = '';
    try {
      text = await api.readClipboard();
    } catch {
      text = '';
    }
    const raw = String(text || '').trim();
    if (!raw) {
      focusInput({ select: true });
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
      focusInput({ select: true });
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
      renderStatus();
    });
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
