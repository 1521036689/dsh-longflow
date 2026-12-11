import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

test('客户端工厂同名且故障隔离，设置页注册成功后可卸载', async () => {
  let definition;
  vm.runInNewContext(await fs.readFile(new URL('../client.js', import.meta.url), 'utf8'), {
    window: { __DSH_BOOT__: { release: { version: '0.2.2-rc.5' } }, __ModuleLoader__: { load: d => { definition = d; } } }, console: { info() {}, warn() {} },
  });
  assert.equal(definition.id, 'dsh-qingzhou');
  const react = { createElement() {}, useState() {}, useEffect() {}, useLayoutEffect() {}, useRef() {}, useSyncExternalStore() {} };
  const plugin = definition.factory(name => { assert.equal(name, 'react'); return react; });
  assert.equal(plugin.name, 'dsh-qingzhou');
  assert.equal(plugin.apply.prototype, undefined);
  let registrations = 0;
  const ctx = { slots: { inject(key, run) { return run(); }, register(spec) { assert.equal(spec.id, 'dsh-qingzhou'); registrations++; return () => {}; }, entries() { return []; } }, on() { return () => {}; } };
  const dispose = plugin.apply(ctx);
  assert.equal(registrations, 1);
  assert.doesNotThrow(dispose);
  assert.doesNotThrow(() => plugin.apply({ slots: { inject() { throw new Error('broken'); } } }));
});
