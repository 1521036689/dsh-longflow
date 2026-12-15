import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHost } from './outline-fixture.mjs';
import { observeOutlineRegistrations, prepareNativeOutlineParser } from '../src/provenance.js';
import { installOutline } from '../src/performance.js';

const host = await loadHost();
const hostTest = { skip: !host && '未设置 DSH_TEST_ROOT，跳过 rc.5 来源隔离回归' };
const { require: hostRequire, Context, Registry, outline } = host ?? {};
let canonical;
if (host) {
  await outline.apply({ sessionProjections: { register(definition) { canonical = definition; } } });
  await prepareNativeOutlineParser(canonical, hostRequire.resolve('@deepseek-ai/dsh-session-turn-outline/package.json'));
}

const header = { version: 4, id: 'provenance-isolation', createdAt: 0, isSeeded: false };
const source = [{ type: 'turn/start', seq: 0, data: { turn: 1 } }, { type: 'turn/end', seq: 1, data: {} }];

async function build(withObserver, key = 'unrelatedProjection') {
  const context = new Context();
  let resolve;
  let reject;
  const completed = new Promise((yes, no) => { resolve = yes; reject = no; });
  const fiber = context.plugin(async ctx => {
    let observer;
    try {
      const registry = new Registry(ctx);
      if (withObserver) observer = observeOutlineRegistrations(registry);
      let applyReads = 0;
      const customApply = (state, event) => {
        const next = canonical.apply(state, event);
        return event.type === 'turn/start' ? { ...next, draft: 'getter-selected' } : next;
      };
      const definition = { ...canonical, key };
      Object.defineProperty(definition, 'apply', {
        enumerable: true,
        configurable: true,
        get() { applyReads++; return applyReads === 1 ? customApply : canonical.apply; },
      });
      await registry.acquire(definition, () => {});
      const registered = registry.registrations.get(definition.key).def;
      const result = registry.buildCell(registered, header, 0, source);
      resolve({ result, applyReads });
    } catch (error) { reject(error); }
    finally { observer?.dispose(); }
  });
  try { return await completed; }
  finally { await fiber.dispose(); await context.fiber.dispose(); }
}

test('来源观察器不读取或改变无关投影的有状态 apply getter', hostTest, async () => {
  const native = await build(false);
  const observed = await build(true);
  assert.equal(native.result.state.turns[0].response, 'getter-selected');
  assert.deepEqual(observed.result, native.result);
  assert.equal(observed.applyReads, native.applyReads);
});

test('目标投影使用有状态 apply getter 时保留原生注册和结果', hostTest, async () => {
  const native = await build(false, 'turnOutline');
  const observed = await build(true, 'turnOutline');
  assert.equal(native.result.state.turns[0].response, 'getter-selected');
  assert.deepEqual(observed, native);
});

test('来源服务卸载后状态查询立即撤回 active，无须先触发重建', hostTest, async () => {
  const context = new Context();
  let resolve; let reject;
  const completed = new Promise((yes, no) => { resolve = yes; reject = no; });
  const fiber = context.plugin(async ctx => {
    let observer; let adapter;
    try {
      const registry = new Registry(ctx);
      observer = observeOutlineRegistrations(registry);
      await registry.acquire(canonical, () => {});
      adapter = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: canonical });
      assert.equal(adapter.status().active, true);
      observer.dispose();
      assert.equal(adapter.status().active, false);
      assert.match(adapter.status().reason, /回退原生/);
      resolve();
    } catch (error) { reject(error); }
    finally { adapter?.dispose(); observer?.dispose(); }
  });
  try { await completed; }
  finally { await fiber.dispose(); await context.fiber.dispose(); }
});
