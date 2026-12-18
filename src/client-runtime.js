window.__ModuleLoader__.load({
  id: 'dsh-longflow',
  factory: require => {
    const React = require('react');
    const h = React.createElement;
    const { useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore } = React;
    let flush = fn => fn();
    try { flush = require('react-dom').flushSync ?? flush; } catch {}
    /* RENDER_CORE */
    const BASE = '/plugins/dsh-longflow';
    const VERSION = '1.3.0';
    let enabled = true;
    let manualFold = false;
    let overscan = 900;
    let full = false;
    let revision = 0;
    let preferenceRevision = 0;
    let lifecycleRevision = 0;
    let settingsWrite = null;
    let presentationDelegated = false;
    let adapter;
    let flowAdapter;
    let adapterError = null;
    const listeners = new Set();
    const rows = new Map();
    const observers = new Set();
    const scrollRoots = new WeakMap();
    const heightCache = new Map();
    const resizeCallbacks = new Map();
    let sharedResizeObserver = null;
    const pendingWake = new Set();
    const pendingSleep = new Set();
    let workHandle = 0;
    const FRAME_WORK_MS = 6;
    const MAX_CACHED_HEIGHTS = 4096;
    const now = () => typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
    const requestFrame = fn => typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(() => fn(now()), 16);
    const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
    const notify = () => { revision++; for (const fn of listeners) fn(); };
    const applyEnabled = value => { if (enabled !== value) { enabled = value; notify(); } };
    const applyPreferences = (settings, trackRevision = true) => {
      const nextFold = settings.manualFold !== false;
      if (trackRevision && (enabled !== settings.enabled || manualFold !== nextFold
        || ([350, 900, 1600].includes(settings.overscan) && overscan !== settings.overscan))) preferenceRevision++;
      applyEnabled(settings.enabled);
      if (manualFold !== nextFold) { manualFold = nextFold; notify(); }
      if ([350, 900, 1600].includes(settings.overscan) && overscan !== settings.overscan) { overscan = settings.overscan; notify(); }
    };
    const setFull = value => { if (full !== value) { full = value; notify(); } };
    const endedFold = createEndedFoldComponents(React, { subscribe, getSnapshot: () => revision, active: () => !presentationDelegated && manualFold && !full });
    const counts = () => ({ total: rows.size, sleeping: [...rows.values()].filter(x => x.sleeping).length });
    const pretty = bytes => {
      if (!Number.isFinite(bytes)) return '—';
      if (bytes < 1024) return bytes + ' B';
      const unit = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
      return (bytes / 1024 ** unit).toFixed(unit < 2 ? 0 : 2) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit];
    };
    async function request(suffix, value, signal) {
      const controller = new AbortController();
      let rejectInterrupted;
      const interrupted = new Promise((resolve, reject) => { rejectInterrupted = reject; });
      const cancel = error => { rejectInterrupted(error); controller.abort(error); };
      const abort = () => cancel(Object.assign(new Error('请求已取消'), { name: 'AbortError' }));
      const timer = setTimeout(() => cancel(new Error('请求超时，请刷新确认实际结果后重试')), 15000);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      try {
        return await Promise.race([interrupted, (async () => {
          const response = await fetch(BASE + suffix, value === undefined ? { cache: 'no-store', signal: controller.signal } : {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-longflow': '1' }, body: JSON.stringify(value), signal: controller.signal,
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.error ?? '请求失败（' + response.status + '）');
          return data;
        })()]);
      } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    }
    async function savePreferences(value, lifecycle) {
      const previous = settingsWrite;
      let release;
      const queued = new Promise(resolve => { release = resolve; });
      settingsWrite = queued;
      try {
        if (previous) await previous;
        if (lifecycle !== lifecycleRevision) throw new Error('长流已卸载，设置请求已取消');
        return await request('/settings', value);
      } finally {
        if (settingsWrite === queued) settingsWrite = null;
        release();
      }
    }
    function scrollRoot(element) {
      const trail = [];
      let parent = element.parentElement;
      while (parent && parent !== document.body) {
        const cached = scrollRoots.get(parent);
        if (cached !== undefined) {
          for (const item of trail) scrollRoots.set(item, cached);
          return cached;
        }
        trail.push(parent);
        if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.clientHeight > 0) {
          for (const item of trail) scrollRoots.set(item, parent);
          return parent;
        }
        parent = parent.parentElement;
      }
      return null;
    }
    function nearViewport(element, root, margin) {
      if (!root) return true;
      const item = element.getBoundingClientRect();
      const viewport = root.getBoundingClientRect();
      if (!(viewport.height > 0)) return true;
      return item.bottom >= viewport.top - margin && item.top <= viewport.bottom + margin;
    }
    function estimateHeight(node) {
      let chars = 0; let lines = 0;
      const blocks = Array.isArray(node?.data?.blocks) ? node.data.blocks
        : Array.isArray(node?.data?.content) ? node.data.content : [];
      for (const block of blocks) {
        if (typeof block?.text === 'string') {
          chars += block.text.length;
          lines += block.text.split('\n').length - 1;
        }
      }
      if (node?.kind === 'assistant-step') {
        return Math.max(96, Math.min(2400, 72 + Math.ceil(chars / 52) * 20 + lines * 20));
      }
      if (node?.kind === 'user' || node?.kind === 'steering') {
        return Math.max(64, Math.min(1400, 56 + Math.ceil(chars / 46) * 20 + lines * 20));
      }
      if (node?.kind === 'turn-tail') return 48;
      if (['turn-trigger', 'context', 'system-prompt', 'model-retry', 'turn-process'].includes(node?.kind)) return 72;
      return 112;
    }
    function cachedHeightKey(node, props) {
      if (typeof node?.key !== 'string' || !node.key) return null;
      return String(props?.sessionId ?? '') + '\u0000' + node.key;
    }
    function readCachedHeight(key) {
      if (key === null || !heightCache.has(key)) return undefined;
      const value = heightCache.get(key);
      heightCache.delete(key); heightCache.set(key, value);
      return value;
    }
    function rememberHeight(key, value) {
      if (key === null || !Number.isFinite(value) || value <= 0) return;
      if (heightCache.has(key)) heightCache.delete(key);
      heightCache.set(key, value);
      if (heightCache.size > MAX_CACHED_HEIGHTS) heightCache.delete(heightCache.keys().next().value);
    }
    function watchHeight(element, callback) {
      if (typeof ResizeObserver !== 'function') return () => {};
      if (!sharedResizeObserver) {
        sharedResizeObserver = new ResizeObserver(entries => {
          for (const entry of entries ?? []) resizeCallbacks.get(entry.target)?.(entry.target);
        });
      }
      resizeCallbacks.set(element, callback); sharedResizeObserver.observe(element);
      return () => {
        if (resizeCallbacks.get(element) !== callback) return;
        resizeCallbacks.delete(element);
        sharedResizeObserver?.unobserve?.(element);
        if (!resizeCallbacks.size && sharedResizeObserver) { sharedResizeObserver.disconnect(); sharedResizeObserver = null; }
      };
    }
    function scheduleWork() {
      if (!workHandle) workHandle = requestFrame(pumpWork);
    }
    function requestAwake(record) {
      pendingSleep.delete(record);
      if (record.awake || !record.allowed) return;
      pendingWake.add(record); scheduleWork();
    }
    function requestSleep(record) {
      pendingWake.delete(record);
      if (!record.awake || !record.allowed) return;
      pendingSleep.add(record); scheduleWork();
    }
    function pumpWork() {
      workHandle = 0;
      const started = now();
      while (pendingWake.size || pendingSleep.size) {
        const waking = pendingWake.size > 0;
        const queue = waking ? pendingWake : pendingSleep;
        const record = queue.values().next().value; queue.delete(record);
        if (!record.active || record.awake === waking) continue;
        if (!waking && (!record.allowed || protectedContent(record.element))) continue;
        try { flush(() => record.setAwake(waking)); } catch {}
        if (now() - started >= FRAME_WORK_MS) break;
      }
      if (pendingWake.size || pendingSleep.size) scheduleWork();
    }
    function observe(element, callback) {
      const root = scrollRoot(element);
      let record = [...observers].find(record => record.root === root && record.margin === overscan);
      if (!record) {
        const callbacks = new Map();
        const observer = new IntersectionObserver(entries => {
          for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting);
        }, { root, rootMargin: overscan + 'px 0px' });
        record = { observer, callbacks, root, margin: overscan }; observers.add(record);
      }
      record.callbacks.set(element, callback); record.observer.observe(element);
      return () => {
        record.callbacks.delete(element); record.observer.unobserve(element);
        if (!record.callbacks.size) { record.observer.disconnect(); observers.delete(record); }
      };
    }
    function protectedContent(element) {
      if (element.contains(document.activeElement)) return true;
      const selection = window.getSelection?.();
      if (!selection || selection.isCollapsed) return false;
      try {
        if (element.contains(selection.anchorNode) || element.contains(selection.focusNode)) return true;
        if (!selection.rangeCount) return true;
        for (let index = 0; index < selection.rangeCount; index++) {
          if (selection.getRangeAt(index).intersectsNode(element)) return true;
        }
        return false;
      } catch { return true; }
    }
    function makeBoundary(Original) {
      const EndedControl = endedFold?.wrapControl(Original);
      const EndedAssistant = endedFold?.wrapAssistant(Original);
      function LongflowMessage(props) {
        useSyncExternalStore(subscribe, () => revision, () => revision);
        const ref = useRef(null);
        const node = props.node;
        const messageKey = cachedHeightKey(node, props);
        const height = useRef(0);
        if (!height.current) height.current = readCachedHeight(messageKey) ?? estimateHeight(node);
        const [awake, setAwake] = useState(false);
        const recordRef = useRef(null);
        if (!recordRef.current) recordRef.current = { active: false, element: null, awake: false, sleeping: false, allowed: false, setAwake: null };
        const record = recordRef.current;
        const live = isLiveNode(node);
        const allowed = enabled && !full && !live;
        const sleeping = allowed && !awake;
        record.awake = awake; record.sleeping = sleeping; record.allowed = allowed; record.setAwake = setAwake;
        useLayoutEffect(() => {
          const element = ref.current;
          if (!element) return;
          record.active = true; record.element = element; rows.set(element, record);
          return () => {
            record.active = false; pendingWake.delete(record); pendingSleep.delete(record);
            if (rows.get(element) === record) rows.delete(element);
          };
        }, []);
        useLayoutEffect(() => {
          const element = ref.current;
          if (!element || sleeping) return;
          const measure = () => {
            const size = element.getBoundingClientRect().height;
            if (size > 0) { height.current = size; rememberHeight(messageKey, size); }
          };
          measure();
          return watchHeight(element, measure);
        }, [sleeping, messageKey]);
        useLayoutEffect(() => {
          const element = ref.current;
          if (!element || !allowed || !sleeping) return;
          // Resolve the first paint from placeholder geometry. Only the
          // viewport neighbourhood mounts rich content on open/switch/page.
          if (nearViewport(element, scrollRoot(element), overscan)) setAwake(true);
        }, [allowed, sleeping, overscan]);
        useEffect(() => {
          const element = ref.current;
          if (!element || !allowed || typeof IntersectionObserver !== 'function') return;
          const stop = observe(element, visible => {
            const current = recordRef.current;
            if (!current.active) return;
            if (visible) requestAwake(current);
            else if (current.awake && current.allowed && !protectedContent(element) && height.current > 0) requestSleep(current);
          });
          return () => {
            stop(); pendingWake.delete(recordRef.current); pendingSleep.delete(recordRef.current);
          };
        }, [allowed, overscan]);
        return h('div', {
          ref, className: 'lf-message', 'data-lf-state': sleeping ? 'sleep' : 'awake',
          style: sleeping ? { height: Math.max(1, height.current) + 'px' } : undefined,
          tabIndex: sleeping ? 0 : -1,
          'aria-label': sleeping ? '历史内容，滚动到此处自动加载' : undefined,
          onFocus: () => { pendingSleep.delete(record); flush(() => setAwake(true)); },
        }, sleeping ? null : h(EndedControl && props.node?.kind === 'turn-process' ? EndedControl
          : EndedAssistant && props.node?.kind === 'assistant-step' ? EndedAssistant : Original, props));
      }
      LongflowMessage.displayName = 'LongflowMessage';
      return LongflowMessage;
    }
    const CSS = '__LONGFLOW_CSS__';
    function Mark() {
      return h('svg', { viewBox: '0 0 44 44', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M22 5V29L9 26L22 5Z', fill: 'currentColor', opacity: '.95' }),
        h('path', { d: 'M25 13L34 28L25 29V13Z', fill: 'currentColor', opacity: '.45' }),
        h('path', { d: 'M7 31C16 35 29 35 38 31L32 38H14L7 31Z', fill: 'currentColor' }));
    }
    function Switch({ id, checked, disabled, onChange, label }) {
      return h('button', { id, className: 'lf-switch', type: 'button', role: 'switch', 'aria-label': label,
        'aria-checked': checked, disabled, onClick: () => onChange(!checked) }, h('span'));
    }
    function Panel() {
      useSyncExternalStore(subscribe, () => revision, () => revision);
      const [data, setData] = useState(null);
      const [error, setError] = useState(null);
      const [loadError, setLoadError] = useState(null);
      const [busy, setBusy] = useState(false);
      const [directory, setDirectory] = useState(null);
      const [directoryError, setDirectoryError] = useState(null);
      const [directoryStatus, setDirectoryStatus] = useState('');
      const [tick, setTick] = useState(0);
      const [sampling, setSampling] = useState(false);
      const [sample, setSample] = useState(null);
      const [copyStatus, setCopyStatus] = useState('');
      const [reportText, setReportText] = useState('');
      const [history, setHistory] = useState(null);
      const [historyBusy, setHistoryBusy] = useState(false);
      const [historyError, setHistoryError] = useState(null);
      const [historyAge, setHistoryAge] = useState(7);
      const [selectedSnapshots, setSelectedSnapshots] = useState([]);
      const [confirmCleanup, setConfirmCleanup] = useState(false);
      const historySequence = useRef(0);
      const sampler = useRef(null);
      const mounted = useRef(true);
      const directoryDirty = useRef(false);
      const sequence = useRef(0);
      const mutating = useRef(false);
      const reading = useRef(null);
      function accept(result) {
        setData(result); applyPreferences(result.settings);
        if (!directoryDirty.current) setDirectory(result.settings.snapshotDirectory ?? '');
      }
      function cancelReading() {
        const current = reading.current; reading.current = null; current?.abort();
      }
      async function reload() {
        if (mutating.current || reading.current) return;
        const token = ++sequence.current;
        const preferences = preferenceRevision;
        const controller = new AbortController();
        reading.current = controller;
        try {
          const result = await request('/panel', undefined, controller.signal);
          if (!mounted.current || token !== sequence.current || preferences !== preferenceRevision) return;
          accept(result); setLoadError(null);
        } catch (cause) { if (mounted.current && token === sequence.current) setLoadError(String(cause.message)); }
        finally { if (reading.current === controller) reading.current = null; }
      }
      useEffect(() => {
        mounted.current = true; void reload();
        const timer = setInterval(() => { if (!document.hidden) { setTick(x => x + 1); void reload(); } }, 2500);
        return () => {
          mounted.current = false; sequence.current++; clearInterval(timer); sampler.current?.cancel();
          cancelReading();
        };
      }, []);
      async function change(value) {
        if (mutating.current) return;
        const lifecycle = lifecycleRevision;
        mutating.current = true; sequence.current++; cancelReading(); setBusy(true); setError(null);
        const isDirectory = Object.hasOwn(value, 'snapshotDirectory');
        if (isDirectory) { setDirectoryError(null); setDirectoryStatus('正在验证并保存目录…'); }
        try {
          const result = await savePreferences(value, lifecycle);
          if (lifecycle !== lifecycleRevision) return;
          preferenceRevision++;
          if (mounted.current) {
            if (isDirectory) { directoryDirty.current = false; setDirectoryStatus(value.snapshotDirectory === '' ? '已恢复默认目录' : '目录已保存，后续新快照将使用此位置');
              historySequence.current++; setHistory(null); setSelectedSnapshots([]); setConfirmCleanup(false); }
            accept(result); setLoadError(null);
          } else applyPreferences(result.settings);
        } catch (cause) {
          if (mounted.current) {
            if (isDirectory) { setDirectoryError(cause.message); setDirectoryStatus(''); }
            else setError(cause.message);
          }
        } finally { mutating.current = false; if (mounted.current) setBusy(false); }
      }
      async function scan() {
        if (mutating.current) return;
        const preferences = preferenceRevision;
        mutating.current = true; sequence.current++; cancelReading(); setBusy(true); setError(null);
        try { const result = await request('/scan', {}); if (mounted.current && preferences === preferenceRevision) { accept(result); setLoadError(null); } }
        catch (cause) { if (mounted.current) setError(cause.message); }
        finally { mutating.current = false; if (mounted.current) setBusy(false); }
      }
      function sampleNow() {
        sampler.current?.cancel(); setSampling(true); setCopyStatus('');
        sampler.current = startSample({
          now: () => performance.now(), hidden: () => document.hidden,
          PerformanceObserver: window.PerformanceObserver,
          requestFrame: fn => requestAnimationFrame(fn), cancelFrame: id => cancelAnimationFrame(id),
          setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id),
          onVisibility: fn => { document.addEventListener('visibilitychange', fn); return () => document.removeEventListener('visibilitychange', fn); },
        }, value => { if (mounted.current) { setSample(value); setSampling(false); } });
      }
      async function copyReport() {
        const text = JSON.stringify(diagnosticReport(data, counts(), sample), null, 2);
        try { await navigator.clipboard.writeText(text); if (mounted.current) { setCopyStatus('诊断已复制'); setReportText(''); } }
        catch { if (mounted.current) { setReportText(text); setCopyStatus('可在下方选择并复制诊断'); } }
      }
      async function loadSnapshotHistory() {
        if (historyBusy || data?.snapshots?.cleanup?.running) return;
        const token = ++historySequence.current;
        setHistoryBusy(true); setHistoryError(null); setConfirmCleanup(false); setSelectedSnapshots([]);
        try {
          const result = await request('/snapshots');
          if (mounted.current && token === historySequence.current) setHistory(result);
        } catch (cause) { if (mounted.current) setHistoryError(cause.message); }
        finally { if (mounted.current) setHistoryBusy(false); }
      }
      async function cleanSnapshots() {
        if (!confirmCleanup || !history?.token || !selectedSnapshots.length || historyBusy) return;
        setHistoryBusy(true); setHistoryError(null);
        try {
          const result = await request('/snapshots/cleanup', { token: history.token, ids: selectedSnapshots, confirm: true });
          if (mounted.current) { accept(result); setHistory(value => ({ ...value, token: null })); setSelectedSnapshots([]); setConfirmCleanup(false); }
        } catch (cause) { if (mounted.current) setHistoryError(cause.message); }
        finally { if (mounted.current) setHistoryBusy(false); }
      }
      const metrics = counts();
      const status = adapter?.status();
      const foldReason = manualFold && flowAdapter?.status().reason;
      const hostNative = status?.native === true;
      const optimized = !hostNative && enabled && !full && status?.compatible && status.wrapped > 0;
      const categories = data?.scan?.categories ?? [];
      const total = categories.reduce((sum, row) => sum + row.bytes, 0);
      const incomplete = categories.some(row => row.truncated || row.errors || row.skippedLinks);
      const colors = ['#74d7c0', '#75a8e7', '#b4a4e9', '#e4bc79', '#7fb69a'];
      const snapshot = data?.snapshots;
      const cleanup = snapshot?.cleanup;
      const historyRows = (history?.items ?? []).filter(row => !row.eligible || Date.now() - Math.max(row.createdAt ?? 0, row.modifiedAt ?? 0) >= historyAge * 86400000);
      const eligibleIds = historyRows.filter(row => row.eligible).slice(0, 100).map(row => row.id);
      const selectedBytes = (history?.items ?? []).filter(row => selectedSnapshots.includes(row.id)).reduce((sum, row) => sum + row.bytes, 0);
      const note = error ?? loadError ?? data?.settingsError ?? adapterError ?? status?.reason
        ?? (foldReason ? '回合折叠未就绪：' + foldReason : null);
      return h('main', { className: 'lf-panel', 'aria-busy': busy || (!data && !loadError) },
        h('header', { className: 'lf-heading' }, h('div', { className: 'lf-mark' }, h(Mark)),
          h('div', null, h('div', { className: 'lf-eyebrow' }, 'DSH · 长对话与存储'), h('h1', null, '长流'), h('p', null, '管好入口、快照与存储。')),
          h('span', { className: 'lf-version' }, 'v' + VERSION)),
        note ? h('div', { className: 'lf-alert', role: 'alert' }, note) : null,
        !data || loadError ? h('div', { className: 'lf-load-status', role: 'status' },
          !data && !loadError ? '正在读取设置…' : '读取未完成，可重新读取设置。',
          h('button', { id: 'lf-retry', className: 'lf-button', type: 'button', disabled: busy, onClick: reload }, '重新读取')) : null,
        hostNative ? h('section', { className: 'lf-hero lf-hero-native', 'aria-label': '当前运行方式' },
          h('div', { className: 'lf-hero-top' }, h('span', { className: 'lf-status' }, h('i', { 'data-active': true }), 'DSH 原生呈现已接管')),
          h('p', { className: 'lf-hero-lead' }, '消息内容、折叠与滚动交给宿主；长流专注四件仍有用的事。'),
          h('div', { className: 'lf-native-tools', 'aria-label': '长流保留的功能' },
            h('span', null, h('b', null, '首屏预算'), '少预取一些消息事件'),
            h('span', null, h('b', null, '快照目录'), '给新快照换个位置'),
            h('span', null, h('b', null, '用量扫描'), '看清空间花在哪里'),
            h('span', null, h('b', null, '按需诊断'), '卡顿时再留线索')) )
          : h('section', { className: 'lf-hero', 'aria-label': '对话呈现状态' },
            h('div', { className: 'lf-hero-top' }, h('span', { className: 'lf-status' }, h('i', { 'data-active': optimized }),
              full ? '完整呈现中' : optimized ? '轻量呈现已开启' : enabled ? '等待聊天界面' : '使用原生呈现'),
              h(Switch, { id: 'lf-render', label: '轻量呈现', checked: enabled, disabled: busy || !data, onChange: value => change({ enabled: value }) })),
            h('div', { className: 'lf-reading' }, h('strong', null, metrics.sleeping), h('span', null, '条历史内容正在休息'),
              h('small', null, '当前已挂载 ' + (metrics.total - metrics.sleeping) + ' / ' + metrics.total + ' 条消息内容')),
            h('p', null, '屏幕外的已结束消息按需加载。滚回时，内容会自动恢复。'),
            h('div', { className: 'lf-hero-actions' }, h('button', { className: 'lf-button', onClick: () => setFull(!full) }, full ? '恢复轻量呈现' : '切换完整呈现'),
              h('span', null, 'Ctrl + F 或跨屏选择会切换到完整呈现'))),
        h('section', { className: 'lf-tuning', 'aria-label': '长对话调节' },
          h('div', { className: 'lf-section-top' }, h('div', null, h('h2', null, hostNative ? '打开时，轻一点' : '更快进入，慢慢展开'),
            h('p', null, hostNative ? '只控制下次打开时预取多少条消息事件；后续翻页与折叠仍由 DSH 原生处理。' : '按阅读习惯调节，历史始终可以继续向上加载。'))),
          h('div', { className: 'lf-control-row' }, h('div', null, h('label', { htmlFor: 'lf-initial' }, '首屏消息预算'), h('p', null, '下次打开时生效；按消息事件计数，界面内容条数可能更多。')),
            h('select', { id: 'lf-initial', value: data?.settings.initialMessages ?? 24, disabled: busy || !data, onChange: event => change({ initialMessages: Number(event.target.value) }) },
              h('option', { value: 24 }, '轻盈 · 24 条'), h('option', { value: 50 }, '宽裕 · 50 条'), h('option', { value: 0 }, '沿用原生'))),
          hostNative ? null : h(React.Fragment, null,
            h('div', { className: 'lf-control-row' }, h('div', null, h('label', { htmlFor: 'lf-overscan' }, '滚动预加载'), h('p', null, '预加载越远，滚回越从容，也会多占一些内存。')),
              h('select', { id: 'lf-overscan', value: data?.settings.overscan ?? 900, disabled: busy || !data, onChange: event => change({ overscan: Number(event.target.value) }) },
                h('option', { value: 350 }, '节省内存'), h('option', { value: 900 }, '均衡'), h('option', { value: 1600 }, '滚动优先'))),
            h('div', { className: 'lf-control-row' }, h('div', null, h('label', { htmlFor: 'lf-outline' }, '历史目录加速'),
              h('p', null, data?.performance?.outline?.active ? '本次已加速 ' + ((data.performance.outline.builds ?? 0) + (data.performance.outline.restores ?? 0)) + ' 次重建 · 实时更新沿用原生' : data?.performance?.outline?.reason ?? '等待宿主接口')),
              h(Switch, { id: 'lf-outline', label: '历史目录加速', checked: Boolean(data?.settings.fastOutline), disabled: busy || !data, onChange: value => change({ fastOutline: value }) })),
            h('div', { className: 'lf-control-row' }, h('div', null, h('label', { htmlFor: 'lf-ended-fold' }, '回答结束后收起工作步骤'),
              h('p', null, '收起后仅显示最终回复，失败或含补充输入的回合也可展开。没有最终回复时保留部分答复；输入与错误提示继续显示。')),
              h(Switch, { id: 'lf-ended-fold', label: '回答结束后收起工作步骤', checked: data?.settings.manualFold !== false, disabled: busy || !data, onChange: value => change({ manualFold: value }) }))),
          h('p', { className: 'lf-muted' }, data?.performance?.opening?.active
            ? '首屏预算已生效 · 本次命中 ' + (data.performance.opening.limited ?? 0) + ' 次'
            : data?.performance?.opening?.reason ?? '等待聊天打开服务')),
        h('section', { className: 'lf-diagnostics', 'aria-label': '流畅度诊断' },
          h('div', { className: 'lf-section-top' }, h('div', null, h('h2', null, '卡顿，留个线索'), h('p', null, '手动采样当前界面 8 秒，不计算模型等待时间。')),
            h('button', { className: 'lf-button', disabled: sampling, onClick: sampleNow }, sampling ? '采样中，8 秒后完成…' : sample ? '重新采样 8 秒' : '采样 8 秒')),
          h('div', { className: 'lf-sample', role: 'status', 'aria-live': 'polite' }, sample ? [
            h('div', { key: 'tasks' }, h('strong', null, sample.longTaskSupported ? sample.longTasks : '—'), h('span', null, '长任务')),
            h('div', { key: 'blocking' }, h('strong', null, sample.longTaskSupported ? sample.blockingMs + ' ms' : '—'), h('span', null, '阻塞合计')),
            h('div', { key: 'gap' }, h('strong', null, sample.maxFrameGapMs + ' ms'), h('span', null, '最长帧间隔')),
          ] : h('p', { className: 'lf-muted' }, sampling ? '可以在当前界面滚动或操作，采样完成后会显示结果。' : '平时不采集。长任务指占用主线程超过 50 ms 的工作。')),
          h('div', { className: 'lf-hero-actions' }, h('button', { className: 'lf-button', disabled: !data, onClick: copyReport }, '复制诊断'), h('span', { role: 'status' }, copyStatus || '仅含设置与计数，不含聊天正文或账号。')),
          reportText ? h('textarea', { className: 'lf-report', readOnly: true, value: reportText, 'aria-label': '可复制的诊断内容', onFocus: event => event.target.select() }) : null),
        h('section', { className: 'lf-storage', 'aria-label': '存储用量' },
          h('div', { className: 'lf-section-top' }, h('div', null, h('h2', null, '空间，心中有数'),
            h('p', null, data?.scan ? '上次扫描 ' + new Date(data.scan.finishedAt).toLocaleTimeString('zh-CN') + (incomplete ? ' · 部分目录未完整统计' : '') : '按需扫描，平时不在后台遍历文件。')),
            h('button', { className: 'lf-button', disabled: busy || data?.scanning || !data, onClick: scan }, data?.scanning ? '扫描中…' : data?.scan ? '重新扫描' : '扫描用量')),
          h('div', { className: 'lf-total' }, pretty(data?.scan ? total : NaN), h('span', null, data?.scan ? '已统计的应用数据' : '扫描后显示应用数据用量')),
          h('div', { className: 'lf-bar', role: 'img', 'aria-label': '各类应用数据容量分布' }, categories.length ? categories.map((row, index) => h('span', { key: row.id, style: { width: (total ? row.bytes / total * 100 : 0) + '%', background: colors[index] } })) : h('span', { className: 'lf-empty-bar' })),
          h('div', { className: 'lf-categories' }, categories.length ? categories.map((row, index) => h('div', { key: row.id, className: 'lf-category' },
            h('span', { className: 'lf-dot', style: { background: colors[index] } }), h('span', null, row.label),
            h('strong', null, pretty(row.bytes) + (row.truncated ? '+' : '')), h('small', null, row.includedIn ? '已计入' + row.includedIn : row.missing ? '目录尚未创建' : [
              row.files.toLocaleString('zh-CN') + ' 个文件', row.errors ? row.errors + ' 项无法读取' : null, row.skippedLinks ? row.skippedLinks + ' 项链接已跳过' : null,
              row.excludedDirectories ? '已扣除 ' + row.excludedDirectories + ' 处重叠目录' : null,
            ].filter(Boolean).join(' · ')))) : h('p', { className: 'lf-muted' }, '会话历史、附件、插件数据与快照会分别列出。'))),
        h('section', { className: 'lf-snapshot', 'aria-label': '工作区快照位置' },
          h('div', { className: 'lf-section-top' }, h('div', null, h('h2', null, '给快照安个新家'), h('p', null, '为后续工作区快照指定目录，文件对比照常使用。')),
            h(Switch, { id: 'lf-snapshots', label: '使用指定目录保存新快照', checked: Boolean(data?.settings.snapshotEnabled), disabled: busy || !data, onChange: value => change({ snapshotEnabled: value }) })),
          h('div', { className: 'lf-destination' }, h('span', null, snapshot?.active ? '已接管新快照' : data?.settings.snapshotEnabled ? '尚未接管，请检查目录' : '已关闭目录接管'), h('code', null, snapshot?.target ?? '正在读取…')),
          h('form', { className: 'lf-directory-form', onSubmit: event => { event.preventDefault(); return change({ snapshotDirectory: directory ?? '' }); } },
            h('label', { htmlFor: 'lf-directory' }, '新快照目录'),
            h('input', { id: 'lf-directory', type: 'text', value: directory ?? '', maxLength: 1024, disabled: busy || !data,
              spellCheck: false, autoComplete: 'off', placeholder: snapshot?.defaultTarget ?? 'D:/DSH-Longflow/snapshots',
              'aria-describedby': 'lf-directory-help lf-directory-feedback', 'aria-invalid': Boolean(directoryError),
              onChange: event => { directoryDirty.current = true; setDirectory(event.target.value); setDirectoryError(null); setDirectoryStatus(''); } }),
            h('p', { id: 'lf-directory-help', className: 'lf-muted' }, '填写绝对路径，留空使用默认目录。保存时会自动创建并验证可写；已有快照保留原位。'),
            h('div', { className: 'lf-directory-actions' },
              h('button', { className: 'lf-button', type: 'submit', disabled: busy || !data || (directory ?? '') === (data?.settings.snapshotDirectory ?? '') }, busy ? '处理中…' : '保存目录'),
              h('button', { id: 'lf-directory-reset', className: 'lf-button', type: 'button', disabled: busy || !data || (!(data?.settings.snapshotDirectory) && !directory), onClick: () => change({ snapshotDirectory: '' }) }, '恢复默认')),
            h('p', { id: 'lf-directory-feedback', className: directoryError ? 'lf-directory-error' : 'lf-muted', role: directoryError ? 'alert' : 'status', 'aria-live': 'polite' },
              directoryError ?? (directoryStatus || (data ? (directory ?? '') === (data.settings.snapshotDirectory ?? '') ? '目录未修改，填写新路径后即可保存。' : '目录已修改，点击保存后生效。' : '')))),
          h('p', { className: 'lf-muted' }, snapshot?.error ?? snapshot?.lastError ?? ('本次运行已转存 ' + (snapshot?.routed ?? 0) + ' 个新目录。已有目录保留原位。'))),
        h('section', { className: 'lf-history', 'aria-label': '清理历史快照' },
          h('div', { className: 'lf-section-top' }, h('div', null, h('h2', null, '清理历史快照'),
            h('p', null, '扫描当前、默认及系统临时目录。仅清理早于所有当前宿主启动且至少24小时未变动的快照。')),
            h('button', { id: 'lf-history-load', className: 'lf-button', type: 'button', disabled: !data || historyBusy || Boolean(cleanup?.running), onClick: loadSnapshotHistory }, historyBusy ? '读取中…' : history ? '刷新列表' : '查看历史快照')),
          h('p', { className: 'lf-muted' }, '当前运行可能使用的快照、备份、只读文件和链接会保留。清理所选快照后，相应旧文件对比可能无法再查看。'),
          historyError ? h('p', { className: 'lf-directory-error', role: 'alert' }, historyError) : null,
          cleanup ? h('div', { className: 'lf-cleanup-result', role: 'status', 'aria-live': 'polite' },
            cleanup.running ? '正在清理：' + cleanup.results.length + ' / ' + cleanup.total : '清理完成：' + cleanup.results.filter(row => row.deleted).length + ' 个，释放 ' + pretty(cleanup.results.reduce((sum, row) => sum + row.bytes, 0)) + '。刷新列表可查看剩余快照。',
            cleanup.results.filter(row => row.error).map(row => h('p', { key: row.id }, row.name + '：' + row.error))) : null,
          history ? h(React.Fragment, null,
            h('div', { className: 'lf-history-actions' },
              h('label', { htmlFor: 'lf-history-age' }, '保留近期快照'),
              h('select', { id: 'lf-history-age', value: historyAge, disabled: historyBusy || Boolean(cleanup?.running), onChange: event => { setHistoryAge(Number(event.target.value)); setSelectedSnapshots([]); setConfirmCleanup(false); } },
                h('option', { value: 1 }, '1天'), h('option', { value: 7 }, '7天'), h('option', { value: 30 }, '30天')),
              h('button', { id: 'lf-history-select', className: 'lf-button', type: 'button', disabled: !history.token || !eligibleIds.length || historyBusy || Boolean(cleanup?.running),
                onClick: () => { setSelectedSnapshots(selectedSnapshots.length ? [] : eligibleIds); setConfirmCleanup(false); } }, selectedSnapshots.length ? '取消选择' : '选择可清理项（最多100个）')),
            history.truncated || history.errors?.length ? h('p', { className: 'lf-muted' }, '部分目录未完整读取，未确认的内容不会清理。',
              (history.errors ?? []).map(row => h('span', { key: row.root }, row.root + '：' + row.error + '。'))) : null,
            h('div', { className: 'lf-history-list' }, historyRows.length ? historyRows.map(row => h('label', { key: row.id, className: 'lf-history-row' },
              h('input', { type: 'checkbox', 'aria-label': '选择快照 ' + row.name, checked: selectedSnapshots.includes(row.id),
                disabled: !history.token || !row.eligible || historyBusy || Boolean(cleanup?.running) || (selectedSnapshots.length >= 100 && !selectedSnapshots.includes(row.id)),
                onChange: event => { setSelectedSnapshots(value => event.target.checked ? [...value, row.id] : value.filter(id => id !== row.id)); setConfirmCleanup(false); } }),
              h('span', null, h('code', null, row.name), h('small', null, row.root), h('small', null, row.reason ?? '可清理 · ' + new Date(row.modifiedAt).toLocaleString('zh-CN'))),
              h('strong', null, pretty(row.bytes)))) : h('p', { className: 'lf-muted' }, '没有符合保留期限的历史快照。')),
            h('div', { className: 'lf-history-actions' }, h('span', { role: 'status' }, '已选 ' + selectedSnapshots.length + ' 个 · ' + pretty(selectedBytes)),
              h('button', { id: 'lf-history-clean', className: 'lf-button', type: 'button', disabled: !history.token || !selectedSnapshots.length || historyBusy || Boolean(cleanup?.running), onClick: () => setConfirmCleanup(true) }, '清理所选')),
            confirmCleanup ? h('div', { className: 'lf-cleanup-confirm', role: 'group', 'aria-label': '确认清理所选快照' },
              h('p', null, '将删除所选 ' + selectedSnapshots.length + ' 个历史快照（' + pretty(selectedBytes) + '），此操作无法撤销。聊天记录与附件不会删除。'),
              h('div', { className: 'lf-history-actions' }, h('button', { id: 'lf-history-confirm', className: 'lf-button', type: 'button', disabled: historyBusy || Boolean(cleanup?.running), onClick: cleanSnapshots }, '确认清理'),
                h('button', { className: 'lf-button', type: 'button', disabled: historyBusy, onClick: () => setConfirmCleanup(false) }, '取消'))) : null) : null),
        h('footer', { className: 'lf-footer' }, h('span', null, hostNative ? '辅助，不接管聊天' : '历史与附件完整保留'),
          hostNative ? h('p', null, 'RC4 的消息正文、折叠与滚动均由宿主管理；首屏预算只减少打开时的消息事件数量。原始历史与附件完整保留，回复显示沿用 DSH 设置。')
            : h('p', null, '首次打开仍需读取完整日志，旧宿主上的长流按需恢复离屏内容。日志增长与实时会话事件树仍由宿主管理。')));
    }
    const apply = ctx => {
      lifecycleRevision++;
      settingsWrite = null;
      adapterError = null;
      const disposers = [];
      let active = true;
      try {
        if (typeof document !== 'undefined') {
          const style = document.createElement('style'); style.textContent = CSS; style.dataset.longflow = VERSION;
          document.head.append(style); disposers.push(() => style.remove());
          const restoreSelection = () => {
            if (full || !enabled) return;
            const selection = window.getSelection?.();
            if (!selection || selection.isCollapsed) return;
            for (const [element, row] of rows) {
              if (row.sleeping && protectedContent(element)) { flush(() => setFull(true)); break; }
            }
          };
          document.addEventListener('selectionchange', restoreSelection);
          document.addEventListener('copy', restoreSelection, true);
          disposers.push(() => {
            document.removeEventListener('selectionchange', restoreSelection);
            document.removeEventListener('copy', restoreSelection, true);
          });
          const keydown = event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') flush(() => setFull(true)); };
          document.addEventListener('keydown', keydown, true);
          disposers.push(() => document.removeEventListener('keydown', keydown, true));
        }
      } catch (error) { console.warn('长流样式或快捷键未就绪', error); }
      try {
        disposers.push(ctx.slots.inject('settings.section', () => {
          try { return ctx.slots.register({ name: 'settings.section', id: 'dsh-longflow', order: 46, label: () => '长流' }, Panel); }
          catch (error) { adapterError = '设置页注册失败：' + error.message; return () => {}; }
        }));
      } catch (error) { console.warn('长流设置页不可用', error); }
      try {
        const hostVersion = typeof window !== 'undefined' ? window.__DSH_BOOT__?.release?.version : undefined;
        // RC4 已由宿主管理隐藏、折叠、滚动锚定与逐步呈现。再包一层消息组件会
        // 让原生 hidden=until-found 的整页历史提前挂载，并覆盖用户的回复显示偏好。
        presentationDelegated = hostVersion === '0.3.0-rc.4';
        if (presentationDelegated) {
          adapter = { status: () => ({ compatible: true, wrapped: 0, native: true }), refresh() {}, dispose() {} };
        } else if (typeof ctx.slots.entries === 'function' && ['0.2.2-rc.5', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3'].includes(hostVersion)) {
          adapter = wrapEntries(ctx.slots, 'conversation.chat.node', makeBoundary);
          if (endedFold) flowAdapter = wrapEntries(ctx.slots, 'conversation.chat.flow', endedFold.wrapFlow);
          disposers.push(() => adapter?.dispose());
          disposers.push(() => flowAdapter?.dispose());
          const stop = ctx.on?.('slots/changed', key => {
            if (key === 'conversation.chat.node') adapter?.refresh();
            if (key === 'conversation.chat.flow') flowAdapter?.refresh();
          });
          if (typeof stop === 'function') disposers.push(stop);
        } else adapterError = '当前 DSH 版本尚未适配，已保留原生呈现。';
      } catch (error) { adapterError = '当前宿主接口未适配：' + error.message; }
      if (typeof fetch === 'function') {
        let active = true;
        const controller = new AbortController();
        const initialRevision = preferenceRevision;
        void request('/panel', undefined, controller.signal).then(data => { if (active && preferenceRevision === initialRevision) applyPreferences(data.settings, false); }).catch(() => {});
        disposers.push(() => { active = false; controller.abort(); });
      }
    console.info('长流 client 已激活，消息适配=' + (adapter?.status().wrapped ?? 0));
      return () => {
        if (!active) return;
        active = false;
        lifecycleRevision++;
        settingsWrite = null;
        manualFold = false; applyEnabled(false); setFull(false); notify();
        for (const dispose of disposers.reverse()) { try { dispose?.(); } catch {} }
      };
    };
    return { name: 'dsh-longflow', inject: ['slots'], apply };
  },
});
