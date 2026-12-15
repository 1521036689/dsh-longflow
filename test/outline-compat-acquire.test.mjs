import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as api from '../src/performance.js';
import { observeOutlineRegistrations, prepareNativeOutlineParser, sourceDefinitionFor } from '../src/provenance.js';

const hostRoot = process.env.DSH_TEST_ROOT;
const hostTest = { skip: !hostRoot && '未设置 DSH_TEST_ROOT，跳过真实宿主集成测试' };
const version = '0.2.2-rc.5';
const header = { version: 4, id: 'qingzhou-provenance', createdAt: 0, isSeeded: false };
const require = hostRoot && createRequire(path.join(hostRoot, 'package.json'));
let Context, Registry, canonical;
const hostFiles = new Map();
const digest = value => createHash('sha256').update(value).digest('hex');
if (require) {
  for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-session-turn-outline']) {
    const filename = require.resolve(name);
    hostFiles.set(filename, digest(await fs.readFile(filename)));
  }
  ({ Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis'))));
  ({ SessionProjectionRegistry: Registry } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-projection'))));
  const outline = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-turn-outline')));
  await outline.apply({ sessionProjections: { register(value) { canonical = value; } } });
  await prepareNativeOutlineParser(canonical, require.resolve('@deepseek-ai/dsh-session-turn-outline/package.json'));
}
const eventsFor = () => [{ type: 'turn/start', seq: 0, data: { turn: 701 } }, { type: 'turn/end', seq: 1, data: {} }];
const customDefinition = (kind = 'prompt') => ({ ...canonical, apply(state, event) {
  const next = canonical.apply(state, event);
  if (event.type !== 'turn/start' || event.data.turn !== 701) return next;
  return kind === 'draft' ? { ...next, draft: '先装插件自定义回应' }
    : { ...next, turns: next.turns.map(turn => turn.turn === 701 ? { ...turn, prompt: '先装插件自定义提问' } : turn) };
} });
async function withRegistry(run) {
  const context = new Context();
  const errors = [];
  context.on('internal/error', error => errors.push(error));
  let resolve, reject;
  const done = new Promise((yes, no) => { resolve = yes; reject = no; });
  const fiber = context.plugin(async ctx => {
    try { await run({ ctx, context, registry: new Registry(ctx) }); resolve(); } catch (error) { reject(error); }
  });
  try { await done; } finally { await fiber.dispose(); await context.fiber.dispose(); }
  assert.deepEqual(errors, [], '隔离 Cordis 不应产生内部错误');
}
const observe = registry => observeOutlineRegistrations(registry);
const install = (registry, options = {}) => api.installOutline(registry, { version, enabled: () => true, sourceDefinition: canonical, ...options });
async function acquire(registry, definition) {
  let release;
  const handle = await registry.acquire(definition, value => { release = value; });
  return { handle, release, registration: registry.registrations.get(definition.key) };
}
function assertReplay(registry, method, events = eventsFor(), native = Registry.prototype[method]) {
  const definition = registry.registrations.get('turnOutline').def;
  const args = method === 'buildCell' ? [definition, header, 0, events] : [{}, events, 0, header, 0];
  const saved = structuredClone(args.slice(1));
  const expected = native.apply(registry, args);
  const actual = registry[method](...args);
  assert.deepEqual(actual, expected, '必须逐字段保留实际登记闭包的结果');
  assert.deepEqual(args.slice(1), saved, '不能修改事件或 checkpoint 输入');
}

test('真实 Registry 48 场景：native/direct/acquire/custom701 零偏差', hostTest, async t => {
  for (const behavior of ['native', 'custom-draft', 'custom-prompt']) for (const acquired of [false, true])
    for (const enabled of [true, false]) for (const hostVersion of [version, '0.3.0-alpha.1'])
      for (const method of ['buildCell', 'restore']) await t.test([behavior, acquired, enabled, hostVersion, method].join(' / '), async () => withRegistry(async ({ registry }) => {
        const observer = observe(registry);
        const definition = behavior === 'native' ? canonical : customDefinition(behavior === 'custom-draft' ? 'draft' : 'prompt');
        if (acquired) await acquire(registry, definition);
        else registry.registrations.set('turnOutline', { refs: 1, def: definition, cells: new WeakMap() });
        const adapter = install(registry, { enabled: () => enabled, version: hostVersion });
        try {
          assertReplay(registry, method);
          assert.equal(adapter.status().active, acquired && behavior === 'native' && hostVersion === version);
          const accelerated = acquired && behavior === 'native' && enabled && hostVersion === version;
          assert.equal(adapter.status().builds + adapter.status().restores, accelerated ? 1 : 0);
        } finally { adapter.dispose(); observer?.dispose(); }
      }));
});

test('观察器之前的不透明登记，后来 native 同键共享不能补认证', hostTest, async t => {
  for (const first of ['native', 'custom701']) await t.test(first, async () => withRegistry(async ({ registry }) => {
    await acquire(registry, first === 'native' ? canonical : customDefinition());
    const original = registry.registrations.get('turnOutline');
    const observer = observe(registry);
    await acquire(registry, canonical);
    assert.equal(registry.registrations.get('turnOutline'), original);
    const adapter = install(registry);
    try {
      for (const method of ['buildCell', 'restore']) assertReplay(registry, method);
      assert.equal(adapter.status().active, false, '既有转发闭包的实际输入未知');
      assert.equal(adapter.status().builds + adapter.status().restores, 0);
    } finally { adapter.dispose(); observer?.dispose(); }
  }));
});

test('custom701 首次 acquire 后共享 native 或原位换成 native，不得改写来源', hostTest, async t => {
  for (const change of ['share-native', 'mutate-native']) await t.test(change, async () => withRegistry(async ({ registry }) => {
    const observer = observe(registry); const input = customDefinition();
    const first = await acquire(registry, input);
    if (change === 'share-native') await acquire(registry, canonical); else input.apply = canonical.apply;
    const adapter = install(registry);
    try {
      for (const method of ['buildCell', 'restore']) assertReplay(registry, method);
      assert.equal(registry.registrations.get('turnOutline'), first.registration);
      assert.equal(adapter.status().active, false);
    } finally { adapter.dispose(); observer?.dispose(); }
  }));
});

test('native 首次登记共享 custom，释放原 owner 后仍按第一次来源加速', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry); const first = await acquire(registry, canonical);
  const second = await acquire(registry, customDefinition()); await first.release();
  assert.equal(second.registration, first.registration); assert.equal(first.registration.refs, 1);
  const adapter = install(registry);
  try {
    assert.equal(adapter.status().active, true);
    for (const method of ['buildCell', 'restore']) assertReplay(registry, method);
    assert.equal(adapter.status().builds + adapter.status().restores, 2);
  } finally { adapter.dispose(); observer?.dispose(); }
}));

test('输入闭包或登记对象运行中更换回调、schema、版本时立即回退', hostTest, async t => {
  for (const target of ['source', 'registered']) for (const key of ['init', 'apply', 'stateSchema', 'stateVersion'])
    for (const method of ['buildCell', 'restore']) await t.test([target, key, method].join(' / '), async () => withRegistry(async ({ registry }) => {
      const observer = observe(registry); const input = canonical;
      const { registration } = await acquire(registry, input); const adapter = install(registry);
      let original; const object = target === 'source' ? input : registration.def;
      try {
        assert.equal(adapter.status().active, true); original = object[key];
        if (key === 'stateSchema') object[key] = object[key].transform(value => ({ ...value, marker: '动态 schema 字段' }));
        else if (key === 'stateVersion') object[key] = 3;
        else { const original = object[key]; object[key] = (...args) => ({ ...original(...args), draft: '动态目录状态' }); }
        assertReplay(registry, method);
        assert.equal(adapter.status().active, false);
        assert.equal(adapter.status().builds + adapter.status().restores, 0);
      } finally { if (original !== undefined) object[key] = original; adapter.dispose(); observer?.dispose(); }
    }));
});

test('释放及重新登记不能沿用旧凭据，真正的新 native 可以重新认证', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry); const first = await acquire(registry, canonical);
  const old = install(registry); await first.release(); const second = await acquire(registry, customDefinition());
  try {
    assert.notEqual(second.registration, first.registration);
    for (const method of ['buildCell', 'restore']) assertReplay(registry, method);
    assert.equal(old.status().active, false); assert.equal(old.status().builds + old.status().restores, 0);
    old.dispose(); await second.release(); await acquire(registry, canonical); const next = install(registry);
    try { assert.equal(next.status().active, true, JSON.stringify(next.status())); assertReplay(registry, 'restore'); } finally { next.dispose(); }
  } finally { old.dispose(); observer?.dispose(); }
}));

test('观察器卸载撤销凭据并保留后来者 acquire，旧包装继续透传', hostTest, async () => withRegistry(async ({ registry }) => {
  const original = registry.acquire; const observer = observe(registry); await acquire(registry, canonical);
  const adapter = install(registry); const observed = registry.acquire;
  const later = function(...args) { return observed.apply(this, args); }; registry.acquire = later; observer?.dispose();
  try {
    assert.equal(registry.acquire, later); assert.notEqual(observed, original, '必须实际经过观察器');
    for (const method of ['buildCell', 'restore']) assertReplay(registry, method);
    assert.equal(adapter.status().active, false); assert.equal(adapter.status().builds + adapter.status().restores, 0);
  } finally { adapter.dispose(); observer?.dispose(); }
}));

test('acquire 锁定仍正常登记，来源未知时保留原生', hostTest, async () => withRegistry(async ({ registry }) => {
  Object.defineProperty(registry, 'acquire', { value: registry.acquire, configurable: false, writable: false });
  const observer = observe(registry); await acquire(registry, { ...canonical }); const adapter = install(registry);
  try {
    assertReplay(registry, 'restore'); assert.equal(adapter.status().active, false);
    assert.equal(observer?.status().active ?? false, false);
  } finally { adapter.dispose(); observer?.dispose(); }
}));

test('先装 acquire 包装改换输入 definition 时，不能认证外层 native 参数', hostTest, async () => withRegistry(async ({ registry }) => {
  const nativeAcquire = registry.acquire;
  registry.acquire = function(_definition, onEffect) { return nativeAcquire.call(this, customDefinition(), onEffect); };
  const observer = observe(registry); await acquire(registry, canonical); const adapter = install(registry);
  try {
    for (const method of ['buildCell', 'restore']) assertReplay(registry, method);
    assert.equal(adapter.status().active, false);
  } finally { adapter.dispose(); observer.dispose(); }
}));

test('onEffect 将 native 回调换成定制时撤销认证', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry); const original = canonical.apply;
  const custom = (state, event) => {
    const next = original(state, event);
    return event.type === 'turn/start' ? { ...next, turns: next.turns.map(turn => ({ ...turn, prompt: 'acquire 效果内定制' })) } : next;
  };
  try {
    await registry.acquire(canonical, () => { canonical.apply = custom; });
    const adapter = install(registry);
    try { assertReplay(registry, 'restore'); assert.equal(adapter.status().active, false); } finally { adapter.dispose(); }
  } finally { canonical.apply = original; observer.dispose(); }
}));

test('onEffect 将初始 custom 回调改回 native，不能补发先前的凭据', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry); const original = canonical.apply;
  canonical.apply = (state, event) => original(state, event);
  try {
    await registry.acquire(canonical, () => { canonical.apply = original; });
    const adapter = install(registry);
    try { assertReplay(registry, 'restore'); assert.equal(adapter.status().active, false); } finally { adapter.dispose(); }
  } finally { canonical.apply = original; observer.dispose(); }
}));

test('onEffect 内原位改写实际登记闭包后不得认证', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry);
  await registry.acquire(canonical, onEffect => {
    onEffect(() => {});
    registry.registrations.get('turnOutline').def.apply = customDefinition().apply;
  });
  const adapter = install(registry);
  try { assertReplay(registry, 'restore'); assert.equal(adapter.status().active, false); } finally { adapter.dispose(); observer.dispose(); }
}));

test('同一 registration.def 被替换后 restore 不得临时覆盖后来者', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry); const { registration } = await acquire(registry, canonical); const adapter = install(registry);
  registration.def = customDefinition();
  try {
    assertReplay(registry, 'restore'); assert.equal(adapter.status().active, false);
    assert.equal(registration.def.apply.name, 'apply');
  } finally { adapter.dispose(); observer.dispose(); }
}));

test('schema.parse 原位更换时保留 checkpoint 新字段', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry); await acquire(registry, canonical); const adapter = install(registry);
  const schema = canonical.stateSchema; const original = schema.parse;
  schema.parse = (...args) => ({ ...original(...args), marker: '原位 parse 变化' });
  const events = [{ type: 'tool/call', seq: 0, data: {} }];
  const checkpoint = { turnOutline: { ver: 2, seq: -1, val: { turns: [], draft: '' } } };
  const saved = structuredClone(checkpoint); const args = [checkpoint, events, 0, header, 0];
  try {
    const expected = Registry.prototype.restore.apply(registry, args);
    assert.equal(expected.checkpoint.turnOutline.val.marker, '原位 parse 变化');
    assert.deepEqual(registry.restore(...args), expected); assert.deepEqual(checkpoint, saved);
    assert.equal(adapter.status().active, false);
  } finally { schema.parse = original; adapter.dispose(); observer.dispose(); }
}));


test('冷重建保留线性遍历，原生 immutable fold 为二次成本', hostTest, async () => withRegistry(async ({ registry }) => {
  const observer = observe(registry); await acquire(registry, canonical); const definition = registry.registrations.get('turnOutline').def;
  const events = Array.from({ length: 512 }, (_, index) => ({ type: 'turn/start', seq: index, data: { turn: index + 1 } }));
  const count = run => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator); let visited = 0;
    Object.defineProperty(Array.prototype, Symbol.iterator, { ...descriptor, value: function() { visited += this.length; return descriptor.value.call(this); } });
    try { return { result: run(), visited }; } finally { Object.defineProperty(Array.prototype, Symbol.iterator, descriptor); }
  };
  const native = count(() => registry.buildCell(definition, header, 0, events)); const adapter = install(registry);
  try {
    const accelerated = count(() => registry.buildCell(definition, header, 0, events));
    assert.deepEqual(accelerated.result, native.result); assert.ok(native.visited >= 512 * 511 / 2);
    assert.ok(accelerated.visited <= 512 * 3, '加速遍历成本必须为 O(events + turns)，实际=' + accelerated.visited);
    assert.equal(adapter.status().builds, 1);
  } finally { adapter.dispose(); observer?.dispose(); }
}));

test('真实宿主核心文件逐字节未改', hostTest, async () => {
  for (const [filename, sha] of hostFiles) assert.equal(digest(await fs.readFile(filename)), sha, filename);
});

test('真实 Cordis Loader 先等待 provenance 服务，再运行官方 outline acquire', hostTest, async () => {
  const projectRoot = fileURLToPath(new URL('../', import.meta.url));
  const { Loader } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis-plugin-loader')));
  const { WebServer } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-host-webserver')));
  const { composeEntries } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')));
  const yaml = require('js-yaml');
  const ownPatches = yaml.load(await fs.readFile(path.join(projectRoot, 'cordis.patch.yml'), 'utf8'));
  const rows = composeEntries([[{ insert: [{ id: 'session-turn-outline', name: '@deepseek-ai/dsh-session-turn-outline', inject: ['sessionProjections'] }] }], ownPatches]);
  const prelude = rows.find(row => row.id === 'dsh-qingzhou-outline-provenance');
  const outline = rows.find(row => row.id === 'session-turn-outline');
  assert.ok(prelude); assert.deepEqual(prelude.inject, ['sessionProjections']);
  assert.deepEqual(outline.inject, ['sessionProjections', 'qingzhouOutlineProvenance']);

  const context = new Context();
  context.baseUrl = pathToFileURL(hostRoot + path.sep).href;
  const web = context.plugin(WebServer, { host: '127.0.0.1', port: 0 });
  const projections = context.plugin(Registry);
  const loaderFiber = context.plugin(Loader);
  try {
    await Promise.all([web, projections, loaderFiber]);
    const loader = context.get('loader');
    await loader.root.create(outline);
    await loader.await();
    const registry = context.get('sessionProjections');
    assert.equal(registry.registrations.has('turnOutline'), false, '缺少 provenance 依赖时官方插件必须等待');

    const preludeOptions = { ...prelude, name: pathToFileURL(path.join(projectRoot, 'host.js')).href };
    await loader.root.create(preludeOptions);
    await loader.await();
    const registered = registry.registrations.get('turnOutline')?.def;
    assert.ok(registered, '提供 provenance 服务后官方插件应完成 acquire');
    assert.strictEqual(sourceDefinitionFor(registered), canonical, '真实 Loader acquire 必须关联官方输入 definition');
    assert.equal(registry.acquire.name, 'wrapped', 'observer 必须在官方服务登记前安装');

    await loader.resolve('dsh-qingzhou-outline-provenance').fiber.dispose();
    assert.equal(sourceDefinitionFor(registered), undefined, '卸载前置服务后认证须失效');
  } finally {
    await context.fiber.dispose();
  }
});
