import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

test('客户端工厂同名且故障隔离，设置页注册成功后可卸载', async () => {
  let definition;
  vm.runInNewContext(await fs.readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __DSH_BOOT__: { release: { version: '0.2.2-rc.5' } }, __ModuleLoader__: { load: d => { definition = d; } } }, console: { info() {}, warn() {} },
  });
  assert.equal(definition.id, 'dsh-longflow');
  const react = { createElement() {}, useState() {}, useEffect() {}, useLayoutEffect() {}, useRef() {}, useSyncExternalStore() {} };
  const plugin = definition.factory(name => { assert.equal(name, 'react'); return react; });
  assert.equal(plugin.name, 'dsh-longflow');
  assert.equal(plugin.apply.prototype, undefined);
  let registrations = 0;
  const ctx = { slots: { inject(key, run) { return run(); }, register(spec) { assert.equal(spec.id, 'dsh-longflow'); assert.equal(spec.label(), '长流'); registrations++; return () => {}; }, entries() { return []; } }, on() { return () => {}; } };
  const dispose = plugin.apply(ctx);
  assert.equal(registrations, 1);
  assert.doesNotThrow(dispose);
  assert.doesNotThrow(() => plugin.apply({ slots: { inject() { throw new Error('broken'); } } }));
});

test('旧激活的卸载函数重复调用时不影响后来重新启用的插件', async () => {
  let definition; const styles = new Set();
  vm.runInNewContext(await fs.readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __DSH_BOOT__: { release: { version: '0.2.2-rc.5' } }, __ModuleLoader__: { load: value => { definition = value; } } },
    document: { createElement() { const style = { dataset: {}, remove() { styles.delete(style); } }; return style; },
      head: { append: style => styles.add(style) }, addEventListener() {}, removeEventListener() {} },
    console: { info() {}, warn() {} },
  });
  const react = { createElement() {}, createContext: () => ({}), useContext() {}, useMemo() {}, useState() {},
    useCallback() {}, useEffect() {}, useLayoutEffect() {}, useRef() {}, useSyncExternalStore() {} };
  const plugin = definition.factory(name => { if (name === 'react') return react; throw new Error(name); });
  const nativeNode = () => 'native node'; const nativeFlow = () => 'native flow';
  const node = { component: nativeNode }; const flow = { component: nativeFlow };
  const ctx = { slots: { inject: (key, run) => run(), register: () => () => {},
    entries: key => key === 'conversation.chat.node' ? [node] : key === 'conversation.chat.flow' ? [flow] : [] }, on: () => () => {} };
  const first = plugin.apply(ctx);
  first();
  assert.equal(node.component, nativeNode); assert.equal(flow.component, nativeFlow);
  const second = plugin.apply(ctx);
  const currentNode = node.component; const currentFlow = flow.component;
  try {
    assert.notEqual(currentNode, nativeNode); assert.notEqual(currentFlow, nativeFlow);
    first();
    assert.equal(node.component, currentNode, '已结束的清理不能卸载新激活的消息适配');
    assert.equal(flow.component, currentFlow, '已结束的清理不能卸载新激活的折叠适配');
    assert.equal(styles.size, 1);
  } finally { second(); }
  assert.equal(node.component, nativeNode); assert.equal(flow.component, nativeFlow);
  assert.equal(styles.size, 0);
});
