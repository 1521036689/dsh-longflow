import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

test('跨消息选区的中间消息离屏后仍保留，普通消息可以休眠', async () => {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  for (const selected of [true, false]) {
    let definition;
    let intersect;
    const awake = [];
    const body = {};
    const element = { parentElement: body, contains: () => false, getBoundingClientRect: () => ({ height: 48 }) };
    const entry = { component: () => null };
    const selection = {
      isCollapsed: !selected, anchorNode: {}, focusNode: {}, rangeCount: 1,
      getRangeAt: () => ({ intersectsNode: node => node === element }),
    };
    const react = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: value => [value, value => awake.push(value)], useRef: () => ({ current: element }),
      useEffect: run => run(), useLayoutEffect: run => run(), useSyncExternalStore() {},
    };
    const document = { body, activeElement: {}, head: { append() {} },
      createElement: () => ({ dataset: {}, remove() {} }), addEventListener() {}, removeEventListener() {} };
    vm.runInNewContext(source, {
      window: { __DSH_BOOT__: { release: { version: '0.2.2-rc.5' } },
        __ModuleLoader__: { load: value => { definition = value; } }, getSelection: () => selection },
      document, AbortController, setTimeout, clearTimeout, console: { info() {}, warn() {} },
      fetch: async () => ({ ok: true, json: async () => ({ settings: { enabled: true } }) }),
      IntersectionObserver: class { constructor(callback) { intersect = callback; } observe() {} unobserve() {} disconnect() {} },
      ResizeObserver: class { observe() {} disconnect() {} },
    });
    const plugin = definition.factory(name => { if (name === 'react') return react; throw new Error(name); });
    const dispose = plugin.apply({ slots: { entries: () => [entry], inject: () => () => {} }, on: () => () => {} });
    await new Promise(setImmediate);
    entry.component({ node: { location: { kind: 'turn', turn: { status: 'closed' } } } });
    intersect([{ target: element, isIntersecting: false }]);
    assert.equal(awake.at(-1), selected, selected ? '中间节点与 Range 相交时不能卸载' : '没有选区的历史消息应能卸载');
    dispose();
  }
});

test('先休眠的消息被跨屏选中时主动恢复，复制前也有同步兜底', async () => {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  for (const event of ['selectionchange', 'copy']) {
    let definition;
    const events = new Map();
    const body = {};
    const element = { parentElement: body, contains: () => false, getBoundingClientRect: () => ({ height: 48 }) };
    const entry = { component: () => null };
    const selection = { isCollapsed: true, rangeCount: 1, getRangeAt: () => ({ intersectsNode: node => node === element }) };
    const react = { createElement: (type, props, ...children) => ({ type, props, children }),
      useState: () => [false, () => {}], useRef: () => ({ current: element }),
      useEffect: run => run(), useLayoutEffect: run => run(), useSyncExternalStore() {} };
    const document = { body, activeElement: {}, head: { append() {} },
      createElement: () => ({ dataset: {}, remove() {} }),
      addEventListener: (name, callback) => events.set(name, callback), removeEventListener: name => events.delete(name) };
    vm.runInNewContext(source, {
      window: { __DSH_BOOT__: { release: { version: '0.2.2-rc.5' } }, __ModuleLoader__: { load: value => { definition = value; } }, getSelection: () => selection },
      document, AbortController, setTimeout, clearTimeout, console: { info() {}, warn() {} },
      fetch: async () => ({ ok: true, json: async () => ({ settings: { enabled: true } }) }),
      IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
      ResizeObserver: class { observe() {} disconnect() {} },
    });
    const plugin = definition.factory(name => { if (name === 'react') return react; if (name === 'react-dom') return { flushSync: run => run() }; throw new Error(name); });
    const original = entry.component;
    const dispose = plugin.apply({ slots: { entries: () => [entry], inject: () => () => {} }, on: () => () => {} });
    await new Promise(setImmediate);
    const props = { node: { location: { kind: 'turn', turn: { status: 'closed' } } } };
    assert.equal(entry.component(props).props['data-qz-state'], 'sleep');
    selection.isCollapsed = false;
    assert.equal(typeof events.get(event), 'function', '必须监听 ' + event);
    events.get(event)();
    assert.equal(entry.component(props).props['data-qz-state'], 'awake');
    dispose();
    assert.equal(entry.component, original);
    assert.equal(events.size, 0, '退出应移除全部选择/快捷键监听');
  }
});
