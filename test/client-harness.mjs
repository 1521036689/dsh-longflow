import fs from 'node:fs/promises';
import vm from 'node:vm';

const sameDeps = (left, right) => Array.isArray(left) && Array.isArray(right)
  && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));

/** Small stateful hook runtime for exercising the built browser bundle without a DOM. */
function createHooks(onRender) {
  let current = null;
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children });
  const React = {
    createElement,
    useState(initial) {
      const instance = current; const index = instance.cursor++;
      if (!instance.hooks[index]) {
        const hook = { value: typeof initial === 'function' ? initial() : initial };
        hook.set = value => {
          const next = typeof value === 'function' ? value(hook.value) : value;
          if (Object.is(hook.value, next)) return;
          hook.value = next;
          if (!instance.active) return;
          if (instance.rendering || instance.committing) instance.dirty = true;
          else instance.rerender();
        };
        instance.hooks[index] = hook;
      }
      return [instance.hooks[index].value, instance.hooks[index].set];
    },
    useRef(initial) {
      const instance = current; const index = instance.cursor++;
      if (!instance.hooks[index]) instance.hooks[index] = { current: initial };
      return instance.hooks[index];
    },
    useEffect(fn, deps) { return effect('passive', fn, deps); },
    useLayoutEffect(fn, deps) { return effect('layout', fn, deps); },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot(); },
  };
  function effect(kind, fn, deps) {
    const instance = current; const index = instance.cursor++;
    const previous = instance.hooks[index];
    if (previous && sameDeps(previous.deps, deps)) return;
    const hook = { kind, fn, deps, cleanup: previous?.cleanup };
    instance.hooks[index] = hook;
    (kind === 'layout' ? instance.nextLayout : instance.nextPassive).push(hook);
  }
  function mount(Component, props, { cost = 0, rect, parent = null } = {}) {
    const instance = {
      active: true, hooks: [], cursor: 0, rendering: false, committing: false, dirty: false,
      renders: 0, output: null, props, cost,
      element: {
        parentElement: parent, style: {},
        getBoundingClientRect: rect ?? (() => ({ top: 0, bottom: 96, height: 96 })),
        contains(node) { return node === this; },
      },
    };
    instance.rerender = () => {
      if (!instance.active) return;
      if (instance.rendering || instance.committing) { instance.dirty = true; return; }
      renderOnce();
    };
    instance.unmount = () => {
      if (!instance.active) return;
      instance.active = false;
      for (const hook of instance.hooks.reverse()) {
        try { hook.cleanup?.(); } catch {}
      }
    };
    function renderOnce() {
      const previous = current;
      instance.rendering = true; instance.dirty = false; instance.cursor = 0;
      instance.nextLayout = []; instance.nextPassive = [];
      current = instance;
      let output;
      try { output = Component(props); } finally { current = previous; instance.rendering = false; }
      if (output?.props?.ref && typeof output.props.ref === 'object') output.props.ref.current = instance.element;
      instance.output = output; instance.renders++;
      onRender(instance);
      instance.committing = true;
      try {
        for (const list of [instance.nextLayout, instance.nextPassive]) {
          for (const hook of list) {
            if (typeof hook.cleanup === 'function') hook.cleanup();
            if (!instance.active) continue;
            const cleanup = hook.fn();
            hook.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
          }
        }
      } finally { instance.committing = false; }
      if (instance.dirty) { instance.dirty = false; renderOnce(); }
    }
    instance.rerender();
    return instance;
  }
  return { React, mount };
}

/**
 * Load the shipped client bundle with a controllable clock, frame queue and
 * viewport. Only the wrapper component is rendered; its rich child is observed
 * by identity, which is enough to count how many messages actually mount.
 */
export async function createClientHarness({ settings = { enabled: true, manualFold: false, overscan: 350 }, viewport = { top: 0, bottom: 600, height: 600 }, version = '0.3.0-rc.2' } = {}) {
  let time = 0;
  const frames = new Map(); let nextFrame = 1;
  let observerCallback;
  let selection = { isCollapsed: true };
  const root = {
    parentElement: null, clientHeight: viewport.height, overflowY: 'auto',
    getBoundingClientRect: () => ({ ...viewport }),
  };
  const body = {};
  const hooks = createHooks(instance => { time += instance.cost; });
  const mount = (component, props, options = {}) => {
    return hooks.mount(component, props, { ...options, parent: root });
  };
  const document = {
    body, activeElement: {}, hidden: false,
    head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }),
    addEventListener() {}, removeEventListener() {},
  };
  let definition;
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  vm.runInNewContext(source, {
    window: {
      __DSH_BOOT__: { release: { version } },
      __ModuleLoader__: { load: value => { definition = value; } },
      getSelection: () => selection,
    },
    document, getComputedStyle: element => ({ overflowY: element.overflowY ?? 'visible' }),
    AbortController, setTimeout, clearTimeout, queueMicrotask, performance: { now: () => time },
    requestAnimationFrame: callback => { const id = nextFrame++; frames.set(id, callback); return id; },
    cancelAnimationFrame: id => frames.delete(id),
    IntersectionObserver: class {
      constructor(callback) { observerCallback = callback; }
      observe() {} unobserve() {} disconnect() {}
    },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    fetch: async () => ({ ok: true, json: async () => ({ settings }) }),
    console: { info() {}, warn() {} },
  });
  const plugin = definition.factory(name => {
    if (name === 'react') return hooks.React;
    if (name === 'react-dom') return { flushSync: callback => callback() };
    throw new Error(name);
  });
  const entry = { component: function NativeMessage() { return null; } };
  const native = entry.component;
  const dispose = plugin.apply({
    slots: { entries: key => key === 'conversation.chat.node' ? [entry] : [], inject: (_key, run) => run(), register: () => () => {} },
    on: () => () => {},
  });
  await new Promise(setImmediate);
  return {
    entry, native, document, root, mount,
    now: () => time, setNow: value => { time = value; }, advance: ms => { time += ms; },
    setSelection: value => { selection = value; },
    pendingFrames: () => frames.size,
    stepFrame() {
      const pending = [...frames.values()]; frames.clear();
      for (const callback of pending) callback(time);
    },
    intersect(entries) { observerCallback(entries.map(([target, isIntersecting]) => ({ target, isIntersecting }))); },
    dispose,
  };
}
