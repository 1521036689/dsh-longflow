import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHost } from './outline-fixture.mjs';
import { observeOutlineRegistrations, prepareNativeOutlineParser } from '../src/provenance.js';
import { installOutline } from '../src/performance.js';

const host = await loadHost();
const hostTest = { skip: !host && '未设置 DSH_TEST_ROOT，跳过 rc.5 来源守卫回归' };
const { require: hostRequire, Context, Registry, outline } = host ?? {};
let canonical;
if (host) {
  await outline.apply({ sessionProjections: { register(definition) { canonical = definition; } } });
  await prepareNativeOutlineParser(canonical, hostRequire.resolve('@deepseek-ai/dsh-session-turn-outline/package.json'));
}

const header = { version: 4, id: 'provenance-runtime-guards', createdAt: 0, isSeeded: false };
const events = [{ type: 'turn/start', seq: 0, data: { turn: 1 } }, { type: 'turn/end', seq: 1, data: {} }];
const checkpoint = { turnOutline: { ver: 2, seq: -1, val: { turns: [], draft: '' } } };
const restoreArgs = () => [structuredClone(checkpoint), [{ type: 'tool/call', seq: 0, data: {} }], 0, header, 0];

async function withRegistry(run) {
  const context = new Context();
  let resolve; let reject;
  const ready = new Promise((yes, no) => { resolve = yes; reject = no; });
  const fiber = context.plugin(async ctx => {
    try { await run(new Registry(ctx)); resolve(); }
    catch (error) { reject(error); }
  });
  try { await ready; }
  finally { await fiber.dispose(); await context.fiber.dispose(); }
}

test('动态 apply accessor 只由原生注册路径读取一次，不被运行时守卫预读', hostTest, async () => {
  async function execute(withObserver) {
    let applyReads = 0;
    let result;
    await withRegistry(async registry => {
      const definition = canonical;
      const descriptor = Object.getOwnPropertyDescriptor(definition, 'apply');
      const original = definition.apply;
      const custom = (state, event) => {
        const next = original(state, event);
        return event.type === 'turn/start' ? { ...next, draft: '动态 accessor 回应' } : next;
      };
      const observer = withObserver ? observeOutlineRegistrations(registry) : undefined;
      await registry.acquire(definition, () => {});
      const adapter = withObserver
        ? installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: canonical })
        : undefined;
      try {
        if (withObserver) assert.equal(adapter.status().active, true, '先建立可信登记再模拟动态 accessor：' + JSON.stringify(adapter.status()));
        Object.defineProperty(definition, 'apply', {
          configurable: true, enumerable: true,
          get() { applyReads++; return applyReads === 1 ? custom : original; },
        });
        const registered = registry.registrations.get('turnOutline').def;
        result = registry.buildCell(registered, header, 0, events);
        if (withObserver) assert.equal(adapter.status().active, false, '来源属性为 accessor 时必须保留原生路径');
      } finally { Object.defineProperty(definition, 'apply', descriptor); adapter?.dispose(); observer?.dispose(); }
    });
    return { result, applyReads };
  }

  const native = await execute(false);
  const observed = await execute(true);
  assert.deepEqual(observed, native);
  assert.equal(native.result.state.turns[0].response, '动态 accessor 回应');
});

test('rc.5 Zod parse 首次懒绑定后连续恢复仍保持加速，后续替换则安全回退', hostTest, async () => withRegistry(async registry => {
  const observer = observeOutlineRegistrations(registry);
  await registry.acquire(canonical, () => {});
  const adapter = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: canonical });
  const schema = canonical.stateSchema;
  try {
    assert.equal(adapter.status().active, true);
    assert.equal(typeof Object.getOwnPropertyDescriptor(schema, 'parse')?.value, 'function', 'provenance 前置应只完成原生 Zod 惰性绑定');
    registry.restore(...restoreArgs());
    assert.equal(typeof Object.getOwnPropertyDescriptor(schema, 'parse')?.value, 'function', '首次原生 parse 应缓存绑定函数');
    assert.equal(adapter.status().active, true);
    assert.equal(adapter.status().restores, 1);
    registry.restore(...restoreArgs());
    assert.equal(adapter.status().active, true);
    assert.equal(adapter.status().restores, 2);

    const boundParse = schema.parse;
    schema.parse = (...args) => ({ ...boundParse(...args), marker: '外部 schema 替换' });
    const expected = Registry.prototype.restore.apply(registry, restoreArgs());
    const actual = registry.restore(...restoreArgs());
    assert.deepEqual(actual, expected);
    assert.equal(adapter.status().active, false);
    assert.equal(adapter.status().restores, 2, '动态替换后的恢复必须走原生实现');
  } finally { adapter.dispose(); observer.dispose(); }
}));
