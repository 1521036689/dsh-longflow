window.__ModuleLoader__.load({
  id: 'dsh-qingzhou',
  factory: require => {
    const React = require('react');
    const h = React.createElement;
    const { useState, useRef, useEffect, useLayoutEffect, useSyncExternalStore } = React;
    let flush = fn => fn();
    try { flush = require('react-dom').flushSync ?? flush; } catch {}
    /** 未识别的状态宁可保留，开放回合不能卸载。 */
function isLiveNode(node) {
  if (!node || node.kind === 'turn-process') return true;
  const location = node.location;
  return !location || !['turn', 'step'].includes(location.kind) || location.turn?.status !== 'closed';
}

/** 保留同一 entry 身份及其所有权；退出时不能覆盖后来者的改动。 */
function wrapEntries(registry, key, wrap) {
  const changes = new Map();
  let compatible = true;
  let reason = null;
  function refresh() {
    try {
      for (const entry of registry.entries(key)) {
        if (changes.has(entry)) continue;
        const original = entry.component;
        if (!original || (typeof original !== 'function' && typeof original !== 'object')) throw new Error('未识别的消息组件');
        if (Object.isFrozen(entry)) throw new Error('宿主消息插槽已冻结');
        const wrapped = wrap(original);
        entry.component = wrapped;
        if (entry.component !== wrapped) throw new Error('宿主拒绝消息适配');
        changes.set(entry, { original, wrapped });
      }
    } catch (error) {
      compatible = false; reason = String(error.message);
      for (const [entry, value] of changes) if (entry.component === value.wrapped) entry.component = value.original;
      changes.clear();
    }
  }
  refresh();
  return {
    refresh,
    status: () => ({ compatible, reason, wrapped: changes.size }),
    dispose() {
      for (const [entry, value] of changes) if (entry.component === value.wrapped) entry.component = value.original;
      changes.clear();
    },
  };
}

/** 手动的一次采样；没有全局心跳，没有消息内容采集。 */
function startSample(env, done, durationMs = 8000) {
  const started = env.now(); let stopped = false; let last = null; let frameId; let timerId; let observer;
  let frameCount = 0; let maxFrameGapMs = 0; let longTasks = 0; let blockingMs = 0; let maxTaskMs = 0; let hiddenFrames = 0;
  const collect = entries => {
    for (const entry of entries) {
      if (Number.isFinite(entry.startTime) && entry.startTime < started) continue;
      if (!Number.isFinite(entry.duration) || entry.duration < 50) continue;
      longTasks++; blockingMs += Math.max(0, entry.duration - 50); maxTaskMs = Math.max(maxTaskMs, entry.duration);
    }
  };
  let longTaskSupported = false;
  try {
    observer = new env.PerformanceObserver(list => { if (!stopped) collect(list.getEntries()); });
    observer.observe({ type: 'longtask', buffered: false }); longTaskSupported = true;
  } catch { observer?.disconnect(); observer = undefined; }
  const stopVisibility = env.onVisibility?.(() => { last = null; });
  const cleanup = () => { env.cancelFrame(frameId); env.clearTimer(timerId); observer?.disconnect(); stopVisibility?.(); };
  const frame = time => {
    if (stopped) return;
    if (env.hidden()) { last = null; hiddenFrames++; }
    else { if (last !== null) maxFrameGapMs = Math.max(maxFrameGapMs, time - last); last = time; frameCount++; }
    frameId = env.requestFrame(frame);
  };
  frameId = env.requestFrame(frame);
  timerId = env.setTimer(() => {
    if (stopped) return;
    collect(observer?.takeRecords?.() ?? []); stopped = true; cleanup();
    done({ durationMs: Math.round(env.now() - started), frameCount, maxFrameGapMs: Math.round(maxFrameGapMs),
      longTasks, blockingMs: Math.round(blockingMs), maxTaskMs: Math.round(maxTaskMs), longTaskSupported, hiddenFrames });
  }, durationMs);
  return { cancel() { if (!stopped) { stopped = true; cleanup(); } } };
}

function diagnosticReport(data, metrics, sample) {
  const pick = (value, keys) => Object.fromEntries(keys.filter(key => ['number', 'boolean'].includes(typeof value?.[key]) && (typeof value[key] !== 'number' || Number.isFinite(value[key]))).map(key => [key, value[key]]));
  return {
    plugin: 'dsh-qingzhou', version: data?.version, createdAt: new Date().toISOString(),
    settings: pick(data?.settings, ['enabled', 'snapshotEnabled', 'fastOutline', 'initialMessages', 'overscan']),
    rendering: pick(metrics, ['total', 'sleeping']),
    outline: pick(data?.performance?.outline, ['active', 'enabled', 'builds', 'restores', 'events']),
    opening: pick(data?.performance?.opening, ['active', 'openings', 'limited']),
    sample: sample ? pick(sample, ['durationMs', 'frameCount', 'maxFrameGapMs', 'longTasks', 'blockingMs', 'maxTaskMs', 'longTaskSupported', 'hiddenFrames']) : null,
  };
}

    const BASE = '/plugins/dsh-qingzhou';
    const VERSION = '1.1.1';
    let enabled = false;
    let overscan = 900;
    let full = false;
    let revision = 0;
    let adapter;
    let adapterError = null;
    const listeners = new Set();
    const rows = new Map();
    const observers = new Set();
    const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
    const notify = () => { revision++; for (const fn of listeners) fn(); };
    const applyEnabled = value => { if (enabled !== value) { enabled = value; notify(); } };
    const applyPreferences = settings => {
      applyEnabled(settings.enabled);
      if ([350, 900, 1600].includes(settings.overscan) && overscan !== settings.overscan) { overscan = settings.overscan; notify(); }
    };
    const setFull = value => { if (full !== value) { full = value; notify(); } };
    const counts = () => ({ total: rows.size, sleeping: [...rows.values()].filter(x => x.sleeping).length });
    const pretty = bytes => {
      if (!Number.isFinite(bytes)) return '—';
      if (bytes < 1024) return bytes + ' B';
      const unit = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
      return (bytes / 1024 ** unit).toFixed(unit < 2 ? 0 : 2) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][unit];
    };
    async function request(suffix, value) {
      const response = await fetch(BASE + suffix, value === undefined ? { cache: 'no-store' } : {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-qingzhou': '1' }, body: JSON.stringify(value),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? '请求失败（' + response.status + '）');
      return data;
    }
    function scrollRoot(element) {
      let parent = element.parentElement;
      while (parent && parent !== document.body) {
        if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.clientHeight > 0) return parent;
        parent = parent.parentElement;
      }
      return null;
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
      function QingzhouMessage(props) {
        useSyncExternalStore(subscribe, () => revision, () => revision);
        const ref = useRef(null);
        const height = useRef(0);
        const [awake, setAwake] = useState(true);
        const live = isLiveNode(props.node);
        const allowed = enabled && !full && !live;
        const sleeping = allowed && !awake;
        useLayoutEffect(() => {
          const element = ref.current;
          if (!element) return;
          rows.set(element, { sleeping });
          return () => rows.delete(element);
        }, [sleeping]);
        useLayoutEffect(() => {
          const element = ref.current;
          if (!element || sleeping) return;
          const measure = () => { const size = element.getBoundingClientRect().height; if (size > 0) height.current = size; };
          measure();
          const observer = new ResizeObserver(measure); observer.observe(element);
          return () => observer.disconnect();
        }, [sleeping]);
        useEffect(() => {
          const element = ref.current;
          if (!element || !allowed || typeof IntersectionObserver !== 'function') { setAwake(true); return; }
          return observe(element, visible => {
            if (visible || protectedContent(element) || height.current <= 0) setAwake(true);
            else { height.current = element.getBoundingClientRect().height || height.current; setAwake(false); }
          });
        }, [allowed, overscan]);
        return h('div', {
          ref, className: 'qz-message', 'data-qz-state': sleeping ? 'sleep' : 'awake',
          style: sleeping ? { height: height.current + 'px' } : undefined,
          tabIndex: sleeping ? 0 : undefined,
          'aria-label': sleeping ? '历史内容，滚动到此处自动加载' : undefined,
          onFocus: () => setAwake(true),
        }, sleeping ? null : h(Original, props));
      }
      QingzhouMessage.displayName = 'QingzhouMessage';
      return QingzhouMessage;
    }
    const CSS = ".qz-panel{--qz-accent:#74d7c0;--qz-text:var(--text-primary,#e7eceb);--qz-muted:var(--text-secondary,#a4b0af);--qz-line:var(--border-color,rgba(152,175,172,.2));color:var(--qz-text);font-family:inherit;box-sizing:border-box;width:100%;max-width:980px;padding:38px 40px 30px;margin:0 auto;font-size:14px;line-height:1.65}\n.qz-panel *{box-sizing:border-box}.qz-panel h1,.qz-panel h2,.qz-panel p{margin:0}.qz-panel button{font-family:inherit;cursor:pointer}.qz-panel button:disabled{cursor:wait;opacity:.5}.qz-panel button:focus-visible,.qz-message:focus-visible{outline:2px solid var(--qz-accent,#74d7c0);outline-offset:4px}\n.qz-heading{display:flex;gap:18px;align-items:center;margin-bottom:32px}.qz-mark{width:56px;height:56px;color:var(--qz-accent);flex-shrink:0}.qz-mark svg{width:100%;height:100%}.qz-eyebrow{color:var(--qz-muted);font-size:12px;letter-spacing:.12em}.qz-heading h1{font-size:32px;line-height:1.35;letter-spacing:.12em;font-weight:650}.qz-heading p{color:var(--qz-muted);margin-top:4px}.qz-version{margin-left:auto;color:var(--qz-muted);font-size:12px;font-variant-numeric:tabular-nums}\n.qz-hero{border:1px solid var(--qz-line);border-top:2px solid var(--qz-accent);border-radius:12px;background:rgba(116,215,192,.045);padding:24px 26px 22px}.qz-hero-top{display:flex;align-items:center;justify-content:space-between;gap:15px}.qz-status{display:flex;align-items:center;gap:9px;font-weight:550}.qz-status i{height:7px;width:7px;background:#8c9795;border-radius:50%}.qz-status i[data-active=true]{background:var(--qz-accent)}\n.qz-switch{width:46px;min-width:46px;height:28px;padding:3px;border:1px solid var(--qz-line);border-radius:20px;background:transparent;display:flex;align-items:center}.qz-switch>span{width:20px;height:20px;border-radius:50%;background:#a4b0af;display:block;transform:translateX(0);transition:transform .16s ease}.qz-switch[aria-checked=true]{background:var(--qz-accent);border-color:var(--qz-accent)}.qz-switch[aria-checked=true]>span{background:#123b31;transform:translateX(17px)}\n.qz-reading{margin:22px 0 16px;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}.qz-reading strong{font-size:48px;line-height:1.1;letter-spacing:-.04em;font-weight:500;font-variant-numeric:tabular-nums;color:var(--qz-accent)}.qz-reading small{margin-left:auto;font-size:12px;color:var(--qz-muted);font-variant-numeric:tabular-nums}.qz-hero p{color:var(--qz-muted)}.qz-hero-actions{display:flex;align-items:center;gap:14px;margin-top:20px;flex-wrap:wrap}.qz-hero-actions>span{font-size:12px;color:var(--qz-muted)}\n.qz-button{display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:7px 14px;white-space:nowrap;border-radius:6px;border:1px solid var(--qz-line);background:transparent;color:var(--qz-text);font-size:13px;transition:background .15s ease}.qz-button:hover:not(:disabled){background:rgba(116,215,192,.1);border-color:#609e91}\n.qz-storage{padding:32px 0 28px;border-bottom:1px solid var(--qz-line)}.qz-section-top{display:flex;align-items:center;justify-content:space-between;gap:20px}.qz-section-top h2{font-size:17px;font-weight:550;letter-spacing:.025em}.qz-section-top p{color:var(--qz-muted);font-size:12px;margin-top:4px}.qz-total{font-size:30px;font-variant-numeric:tabular-nums;letter-spacing:-.025em;margin-top:21px;line-height:1.3}.qz-total>span{font-size:12px;color:var(--qz-muted);letter-spacing:normal;margin-left:12px}.qz-bar{height:9px;display:flex;gap:3px;overflow:hidden;border-radius:5px;margin:17px 0 21px;background:rgba(136,159,154,.1)}.qz-bar>span{min-width:0;height:100%}.qz-bar .qz-empty-bar{width:30%;background:rgba(116,215,192,.16)}\n.qz-categories{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px 24px}.qz-category{display:grid;grid-template-columns:8px 1fr;align-items:center;gap:2px 7px;font-size:12px}.qz-dot{height:6px;width:6px;border-radius:2px}.qz-category strong{grid-column:2;font-weight:550;font-size:15px;font-variant-numeric:tabular-nums}.qz-category small{grid-column:2;font-size:11px;color:var(--qz-muted)}\n.qz-snapshot{padding:27px 0 24px}.qz-destination{display:flex;gap:12px;margin:18px 0 8px;align-items:center;flex-wrap:wrap}.qz-destination>span{font-size:11px;color:var(--qz-accent);padding:2px 8px;border:1px solid var(--qz-line);border-radius:4px}.qz-destination code{font-size:12px;overflow-wrap:anywhere;color:var(--qz-muted)}.qz-muted{color:var(--qz-muted);font-size:12px}.qz-footer{border-top:1px solid var(--qz-line);padding-top:20px;color:var(--qz-muted);font-size:12px}.qz-footer>span{color:var(--qz-text);font-weight:500}.qz-footer p{max-width:650px;margin-top:5px}.qz-alert{padding:12px 15px;margin-bottom:18px;border:1px solid #a98850;border-radius:6px;color:#e7c996;font-size:13px;overflow-wrap:anywhere}.qz-message{min-width:0;display:flow-root}.qz-message[data-qz-state=sleep]{overflow:hidden}\n.qz-directory-form{margin:18px 0 12px;display:grid;gap:9px;min-width:0}.qz-directory-form label{font-size:13px;font-weight:550}.qz-directory-form input{font:inherit;font-size:13px;line-height:1.5;color:var(--qz-text);background:transparent;border:1px solid var(--qz-line);border-radius:6px;min-width:0;width:100%;min-height:44px;padding:10px 12px}.qz-directory-form input:focus-visible{outline:2px solid var(--qz-accent);outline-offset:3px}.qz-directory-form input[aria-invalid=true]{border-color:#be7f69}.qz-directory-actions{display:flex;gap:10px;flex-wrap:wrap}.qz-directory-actions .qz-button{min-height:44px}.qz-directory-error{font-size:12px;color:#edb09b;overflow-wrap:anywhere}body:not([data-ds-dark-theme]) .qz-directory-error{color:#963f25}.qz-directory-form #qz-directory-feedback{min-height:20px}\n@media(max-width:640px){.qz-panel{padding:22px 20px}.qz-heading{gap:12px;margin-bottom:23px}.qz-heading h1{font-size:28px}.qz-mark{width:46px;height:46px}.qz-hero{padding:20px}.qz-reading{gap:8px}.qz-reading strong{font-size:40px}.qz-reading small{width:100%;margin:2px 0 0}.qz-categories{grid-template-columns:repeat(2,minmax(0,1fr))}.qz-total>span{display:block;margin:6px 0 0}.qz-section-top{gap:12px}.qz-section-top h2{font-size:16px}}\n@media(prefers-reduced-motion:reduce){.qz-panel *{transition:none!important}}\nbody:not([data-ds-dark-theme]) .qz-panel{--qz-text:var(--text-primary,#203831);--qz-muted:var(--text-secondary,#586b64);--qz-accent:#287b67}\nbody:not([data-ds-dark-theme]) .qz-switch[aria-checked=true]>span{background:#fff}body:not([data-ds-dark-theme]) .qz-alert{color:#785316}\n.qz-tuning,.qz-diagnostics{padding:28px 0;border-bottom:1px solid var(--qz-line)}.qz-control-row{display:flex;justify-content:space-between;align-items:center;gap:20px;margin:22px 0}.qz-control-row label{font-weight:550}.qz-control-row p{font-size:12px;color:var(--qz-muted);margin-top:3px}.qz-control-row select{font:inherit;font-size:13px;color:var(--qz-text);background:var(--background-secondary,#172b27);border:1px solid var(--qz-line);border-radius:6px;min-height:40px;min-width:138px;padding:6px 10px}.qz-control-row select:focus-visible,.qz-report:focus-visible{outline:2px solid var(--qz-accent);outline-offset:3px}.qz-sample{display:flex;gap:30px;flex-wrap:wrap;margin-top:18px;min-height:50px;align-items:center}.qz-sample strong{font-size:23px;font-weight:500;font-variant-numeric:tabular-nums}.qz-sample span{display:block;font-size:12px;color:var(--qz-muted)}.qz-report{font:12px/1.5 monospace;color:var(--qz-text);background:transparent;border:1px solid var(--qz-line);width:100%;min-height:170px;margin-top:15px;padding:10px;resize:vertical}body:not([data-ds-dark-theme]) .qz-control-row select{background:#f0f5f3}\n@media(max-width:640px){.qz-control-row{gap:12px;align-items:flex-start}.qz-control-row select{min-width:115px;max-width:46%;font-size:12px}.qz-sample{gap:16px}.qz-sample strong{font-size:21px}}\n";
    function Mark() {
      return h('svg', { viewBox: '0 0 44 44', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M22 5V29L9 26L22 5Z', fill: 'currentColor', opacity: '.95' }),
        h('path', { d: 'M25 13L34 28L25 29V13Z', fill: 'currentColor', opacity: '.45' }),
        h('path', { d: 'M7 31C16 35 29 35 38 31L32 38H14L7 31Z', fill: 'currentColor' }));
    }
    function Switch({ id, checked, disabled, onChange, label }) {
      return h('button', { id, className: 'qz-switch', type: 'button', role: 'switch', 'aria-label': label,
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
      const sampler = useRef(null);
      const mounted = useRef(true);
      const directoryDirty = useRef(false);
      const sequence = useRef(0);
      const mutating = useRef(false);
      function accept(result) {
        setData(result); applyPreferences(result.settings);
        if (!directoryDirty.current) setDirectory(result.settings.snapshotDirectory ?? '');
      }
      async function reload() {
        if (mutating.current) return;
        const token = ++sequence.current;
        try {
          const result = await request('/panel');
          if (!mounted.current || token !== sequence.current) return;
          accept(result); setLoadError(null);
        } catch (cause) { if (mounted.current && token === sequence.current) setLoadError(String(cause.message)); }
      }
      useEffect(() => {
        mounted.current = true; void reload();
        const timer = setInterval(() => { if (!document.hidden) { setTick(x => x + 1); void reload(); } }, 2500);
        return () => { mounted.current = false; sequence.current++; clearInterval(timer); sampler.current?.cancel(); };
      }, []);
      async function change(value) {
        if (mutating.current) return;
        mutating.current = true; sequence.current++; setBusy(true); setError(null);
        const isDirectory = Object.hasOwn(value, 'snapshotDirectory');
        if (isDirectory) { setDirectoryError(null); setDirectoryStatus('正在验证并保存目录…'); }
        try {
          const result = await request('/settings', value);
          if (mounted.current) {
            if (isDirectory) { directoryDirty.current = false; setDirectoryStatus(value.snapshotDirectory === '' ? '已恢复默认目录' : '目录已保存，后续新快照将使用此位置'); }
            accept(result); setLoadError(null);
          }
        } catch (cause) {
          if (mounted.current) {
            if (isDirectory) { setDirectoryError(cause.message); setDirectoryStatus(''); }
            else setError(cause.message);
          }
        } finally { mutating.current = false; if (mounted.current) setBusy(false); }
      }
      async function scan() {
        if (mutating.current) return;
        mutating.current = true; sequence.current++; setBusy(true); setError(null);
        try { const result = await request('/scan', {}); if (mounted.current) { accept(result); setLoadError(null); } }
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
      const metrics = counts();
      const status = adapter?.status();
      const optimized = enabled && !full && status?.compatible && status.wrapped > 0;
      const categories = data?.scan?.categories ?? [];
      const total = categories.reduce((sum, row) => sum + row.bytes, 0);
      const incomplete = categories.some(row => row.truncated || row.errors);
      const colors = ['#74d7c0', '#75a8e7', '#b4a4e9', '#e4bc79', '#7fb69a'];
      const snapshot = data?.snapshots;
      const note = error ?? loadError ?? data?.settingsError ?? adapterError ?? status?.reason;
      return h('main', { className: 'qz-panel' },
        h('header', { className: 'qz-heading' }, h('div', { className: 'qz-mark' }, h(Mark)),
          h('div', null, h('div', { className: 'qz-eyebrow' }, 'DSH · 长对话与存储'), h('h1', null, '轻舟'), h('p', null, '让长对话轻一点。')),
          h('span', { className: 'qz-version' }, 'v' + VERSION)),
        note ? h('div', { className: 'qz-alert', role: 'alert' }, note) : null,
        h('section', { className: 'qz-hero', 'aria-label': '对话呈现状态' },
          h('div', { className: 'qz-hero-top' }, h('span', { className: 'qz-status' }, h('i', { 'data-active': optimized }),
            full ? '完整呈现中' : optimized ? '轻量呈现已开启' : enabled ? '等待聊天界面' : '使用原生呈现'),
            h(Switch, { id: 'qz-render', label: '轻量呈现', checked: enabled, disabled: busy || !data, onChange: value => change({ enabled: value }) })),
          h('div', { className: 'qz-reading' }, h('strong', null, metrics.sleeping), h('span', null, '条历史内容正在休息'),
            h('small', null, '当前已挂载 ' + (metrics.total - metrics.sleeping) + ' / ' + metrics.total + ' 条消息内容')),
          h('p', null, '屏幕外的已结束消息按需加载。滚回时，内容会自动恢复。'),
          h('div', { className: 'qz-hero-actions' }, h('button', { className: 'qz-button', onClick: () => setFull(!full) }, full ? '恢复轻量呈现' : '切换完整呈现'),
            h('span', null, 'Ctrl + F 或跨屏选择会切换到完整呈现'))),
        h('section', { className: 'qz-tuning', 'aria-label': '长对话调节' },
          h('div', { className: 'qz-section-top' }, h('div', null, h('h2', null, '更快进入，慢慢展开'), h('p', null, '按阅读习惯调节，历史始终可以继续向上加载。'))),
          h('div', { className: 'qz-control-row' }, h('div', null, h('label', { htmlFor: 'qz-initial' }, '首屏消息预算'), h('p', null, '下次打开时生效；按消息事件计数，界面内容条数可能更多。')),
            h('select', { id: 'qz-initial', value: data?.settings.initialMessages ?? 24, disabled: busy || !data, onChange: event => change({ initialMessages: Number(event.target.value) }) },
              h('option', { value: 24 }, '轻盈 · 24 条'), h('option', { value: 50 }, '宽裕 · 50 条'), h('option', { value: 0 }, '沿用原生'))),
          h('div', { className: 'qz-control-row' }, h('div', null, h('label', { htmlFor: 'qz-overscan' }, '滚动预加载'), h('p', null, '预加载越远，滚回越从容，也会多占一些内存。')),
            h('select', { id: 'qz-overscan', value: data?.settings.overscan ?? 900, disabled: busy || !data, onChange: event => change({ overscan: Number(event.target.value) }) },
              h('option', { value: 350 }, '节省内存'), h('option', { value: 900 }, '均衡'), h('option', { value: 1600 }, '滚动优先'))),
          h('div', { className: 'qz-control-row' }, h('div', null, h('label', { htmlFor: 'qz-outline' }, '历史目录加速'),
            h('p', null, data?.performance?.outline?.active ? '本次已加速 ' + ((data.performance.outline.builds ?? 0) + (data.performance.outline.restores ?? 0)) + ' 次重建 · 实时更新沿用原生' : data?.performance?.outline?.reason ?? '等待宿主接口')),
            h(Switch, { id: 'qz-outline', label: '历史目录加速', checked: Boolean(data?.settings.fastOutline), disabled: busy || !data, onChange: value => change({ fastOutline: value }) })),
          h('p', { className: 'qz-muted' }, data?.performance?.opening?.active
            ? '首屏分批已就绪 · 本次命中 ' + (data.performance.opening.limited ?? 0) + ' 次'
            : data?.performance?.opening?.reason ?? '等待聊天打开服务')),
        h('section', { className: 'qz-diagnostics', 'aria-label': '流畅度诊断' },
          h('div', { className: 'qz-section-top' }, h('div', null, h('h2', null, '卡顿，留个线索'), h('p', null, '手动采样当前界面 8 秒，不计算模型等待时间。')),
            h('button', { className: 'qz-button', disabled: sampling, onClick: sampleNow }, sampling ? '采样中，8 秒后完成…' : sample ? '重新采样 8 秒' : '采样 8 秒')),
          h('div', { className: 'qz-sample', role: 'status', 'aria-live': 'polite' }, sample ? [
            h('div', { key: 'tasks' }, h('strong', null, sample.longTaskSupported ? sample.longTasks : '—'), h('span', null, '长任务')),
            h('div', { key: 'blocking' }, h('strong', null, sample.longTaskSupported ? sample.blockingMs + ' ms' : '—'), h('span', null, '阻塞合计')),
            h('div', { key: 'gap' }, h('strong', null, sample.maxFrameGapMs + ' ms'), h('span', null, '最长帧间隔')),
          ] : h('p', { className: 'qz-muted' }, sampling ? '可以在当前界面滚动或操作，采样完成后会显示结果。' : '平时不采集。长任务指占用主线程超过 50 ms 的工作。')),
          h('div', { className: 'qz-hero-actions' }, h('button', { className: 'qz-button', disabled: !data, onClick: copyReport }, '复制诊断'), h('span', { role: 'status' }, copyStatus || '仅含设置与计数，不含聊天正文或账号。')),
          reportText ? h('textarea', { className: 'qz-report', readOnly: true, value: reportText, 'aria-label': '可复制的诊断内容', onFocus: event => event.target.select() }) : null),
        h('section', { className: 'qz-storage', 'aria-label': '存储用量' },
          h('div', { className: 'qz-section-top' }, h('div', null, h('h2', null, '空间，心中有数'),
            h('p', null, data?.scan ? '上次扫描 ' + new Date(data.scan.finishedAt).toLocaleTimeString('zh-CN') + (incomplete ? ' · 部分目录未完整统计' : '') : '按需扫描，平时不在后台遍历文件。')),
            h('button', { className: 'qz-button', disabled: busy || data?.scanning || !data, onClick: scan }, data?.scanning ? '扫描中…' : data?.scan ? '重新扫描' : '扫描用量')),
          h('div', { className: 'qz-total' }, pretty(data?.scan ? total : NaN), h('span', null, data?.scan ? '已统计的应用数据' : '扫描后显示应用数据用量')),
          h('div', { className: 'qz-bar', role: 'img', 'aria-label': '各类应用数据容量分布' }, categories.length ? categories.map((row, index) => h('span', { key: row.id, style: { width: (total ? row.bytes / total * 100 : 0) + '%', background: colors[index] } })) : h('span', { className: 'qz-empty-bar' })),
          h('div', { className: 'qz-categories' }, categories.length ? categories.map((row, index) => h('div', { key: row.id, className: 'qz-category' },
            h('span', { className: 'qz-dot', style: { background: colors[index] } }), h('span', null, row.label),
            h('strong', null, pretty(row.bytes) + (row.truncated ? '+' : '')), h('small', null, row.missing ? '目录尚未创建' : row.errors ? row.errors + ' 项无法读取' : row.files.toLocaleString('zh-CN') + ' 个文件'))) : h('p', { className: 'qz-muted' }, '会话历史、附件、插件数据与快照会分别列出。'))),
        h('section', { className: 'qz-snapshot', 'aria-label': '工作区快照位置' },
          h('div', { className: 'qz-section-top' }, h('div', null, h('h2', null, '给快照安个新家'), h('p', null, '为后续工作区快照指定目录，文件对比照常使用。')),
            h(Switch, { id: 'qz-snapshots', label: '使用指定目录保存新快照', checked: Boolean(data?.settings.snapshotEnabled), disabled: busy || !data, onChange: value => change({ snapshotEnabled: value }) })),
          h('div', { className: 'qz-destination' }, h('span', null, snapshot?.active ? '已接管新快照' : data?.settings.snapshotEnabled ? '尚未接管，请检查目录' : '已关闭目录接管'), h('code', null, snapshot?.target ?? '正在读取…')),
          h('form', { className: 'qz-directory-form', onSubmit: event => { event.preventDefault(); return change({ snapshotDirectory: directory ?? '' }); } },
            h('label', { htmlFor: 'qz-directory' }, '新快照目录'),
            h('input', { id: 'qz-directory', type: 'text', value: directory ?? '', maxLength: 1024, disabled: busy || !data,
              spellCheck: false, autoComplete: 'off', placeholder: snapshot?.defaultTarget ?? 'D:/DSH-Qingzhou/snapshots',
              'aria-describedby': 'qz-directory-help qz-directory-feedback', 'aria-invalid': Boolean(directoryError),
              onChange: event => { directoryDirty.current = true; setDirectory(event.target.value); setDirectoryError(null); setDirectoryStatus(''); } }),
            h('p', { id: 'qz-directory-help', className: 'qz-muted' }, '填写绝对路径，留空使用默认目录。保存时会自动创建并验证可写；已有快照保留原位。'),
            h('div', { className: 'qz-directory-actions' },
              h('button', { className: 'qz-button', type: 'submit', disabled: busy || !data || (directory ?? '') === (data?.settings.snapshotDirectory ?? '') }, busy ? '处理中…' : '保存目录'),
              h('button', { id: 'qz-directory-reset', className: 'qz-button', type: 'button', disabled: busy || !data || (!(data?.settings.snapshotDirectory) && !directory), onClick: () => change({ snapshotDirectory: '' }) }, '恢复默认')),
            h('p', { id: 'qz-directory-feedback', className: directoryError ? 'qz-directory-error' : 'qz-muted', role: directoryError ? 'alert' : 'status', 'aria-live': 'polite' },
              directoryError ?? directoryStatus ?? '')),
          h('p', { className: 'qz-muted' }, snapshot?.error ?? snapshot?.lastError ?? ('本次运行已转存 ' + (snapshot?.routed ?? 0) + ' 个新目录。已有目录保留原位。'))),
        h('footer', { className: 'qz-footer' }, h('span', null, '历史与附件完整保留'),
          h('p', null, '首次打开仍需读取完整日志，轻舟加速历史目录重建并分批呈现正文。日志增长与实时会话事件树仍由宿主管理。')));
    }
    const apply = ctx => {
      const disposers = [];
      try {
        if (typeof document !== 'undefined') {
          const style = document.createElement('style'); style.textContent = CSS; style.dataset.qingzhou = VERSION;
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
      } catch (error) { console.warn('轻舟样式或快捷键未就绪', error); }
      try {
        disposers.push(ctx.slots.inject('settings.section', () => {
          try { return ctx.slots.register({ name: 'settings.section', id: 'dsh-qingzhou', order: 46, label: () => '轻舟' }, Panel); }
          catch (error) { adapterError = '设置页注册失败：' + error.message; return () => {}; }
        }));
      } catch (error) { console.warn('轻舟设置页不可用', error); }
      try {
        if (typeof ctx.slots.entries === 'function' && typeof window !== 'undefined' && window.__DSH_BOOT__?.release?.version === '0.2.2-rc.5') {
          adapter = wrapEntries(ctx.slots, 'conversation.chat.node', makeBoundary);
          disposers.push(() => adapter?.dispose());
          const stop = ctx.on?.('slots/changed', key => { if (key === 'conversation.chat.node') adapter?.refresh(); });
          if (typeof stop === 'function') disposers.push(stop);
        } else adapterError = '当前 DSH 版本尚未适配，已保留原生呈现。';
      } catch (error) { adapterError = '当前宿主接口未适配：' + error.message; }
      if (typeof fetch === 'function') {
        let active = true;
        void request('/panel').then(data => { if (active) applyPreferences(data.settings); }).catch(() => {});
        disposers.push(() => { active = false; });
      }
      console.info('轻舟 client 已激活，消息适配=' + (adapter?.status().wrapped ?? 0));
      return () => {
        applyEnabled(false); setFull(false);
        for (const dispose of disposers.reverse()) { try { dispose?.(); } catch {} }
      };
    };
    return { name: 'dsh-qingzhou', inject: ['slots'], apply };
  },
});
