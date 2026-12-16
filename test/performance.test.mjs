import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, eventsFor, header, installOutline as install } from './outline-fixture.mjs';
const ROOT = process.env.DSH_TEST_ROOT;
const hostTest = { skip: !ROOT && '未设置 DSH_TEST_ROOT，跳过真实宿主集成测试' };

test('真实出厂折叠逐字段相等，实时 apply 与历史视图保持原生', hostTest, async () => {
  const { registry, definition } = await fixture();
  const events = eventsFor();
  const originalApply = definition.apply;
  const originalInit = definition.init;
  const baseline = registry.buildCell(definition, header, 0, events);
  const before = structuredClone(baseline);
  const plugin = install(registry, { version: '0.2.2-rc.5', enabled: () => true });
  assert.equal(plugin.status().active, true);
  const result = registry.buildCell(definition, header, 0, events);
  assert.deepEqual(result, baseline);
  assert.equal(definition.apply, originalApply); assert.equal(definition.init, originalInit);
  assert.deepEqual(baseline, before);
  const live = originalApply(baseline.state, { type: 'turn/start', seq: events.length, data: { turn: 99 } });
  assert.notEqual(live, baseline.state); assert.notEqual(live.turns, baseline.state.turns);
  assert.equal(baseline.state.turns.length, 40);
  const checkpoint = { turnOutline: { ver: 2, seq: events.at(-1).seq, val: baseline.state } };
  const saved = structuredClone(checkpoint);
  const next = { type: 'turn/start', seq: events.length, data: { turn: 41 } };
  const restored = registry.restore(checkpoint, [next], events.length, header, 0);
  assert.equal(restored.snapshot.values.turnOutline.length, 41);
  assert.deepEqual(checkpoint, saved); assert.equal(registry.registrations.get('turnOutline').def, definition);
  assert.throws(() => registry.restore({}, [next], 20, header, 0));
  assert.equal(registry.registrations.get('turnOutline').def, definition);
  assert.equal(plugin.status().builds, 1); assert.ok(plugin.status().restores >= 1);
  plugin.dispose();
});

test('关闭、版本漂移、签名变化和卸载后旧包装都回退', hostTest, async () => {
  const installOutline = install;
  const { registry, definition } = await fixture();
  const original = registry.buildCell; let enabled = false;
  const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => enabled });
  registry.buildCell(definition, header, 0, eventsFor(2));
  assert.equal(plugin.status().builds, 0); enabled = true;
  const wrapped = registry.buildCell;
  registry.buildCell = function(...args) { return wrapped.apply(this, args); };
  plugin.dispose(); registry.buildCell(definition, header, 0, eventsFor(2));
  assert.equal(plugin.status().builds, 0);
  assert.equal(installOutline(registry, { version: 'new', enabled: () => true }).status().active, false);
  registry.buildCell = original;
  const apply = definition.apply;
  definition.apply = () => ({ turns: [], draft: '' });
  assert.equal(installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true }).status().active, false);
  definition.apply = apply;
});

test('首屏只缩小浏览器 follow 请求且不修改原对象与直播流', async () => {
  const { clampOpening, installOpening } = await import('../src/performance.js');
  const request = { address: { kind: 'session', sessionId: 'test' }, activate: true, assistantStream: true, maxMessages: 500, turnWindow: { minMessages: 50, minTurns: 2 } };
  const saved = structuredClone(request);
  assert.deepEqual(clampOpening(request, 24), { ...request, maxMessages: 24, turnWindow: { minMessages: 24, minTurns: 2 } });
  assert.deepEqual(request, saved);
  assert.equal(clampOpening(request, 0), request);
  assert.equal(clampOpening({ ...request, activate: false }, 24).maxMessages, 500);
  const seen = []; let returned = 0;
  const web = { async *follow(value, signal) { seen.push([value, signal]); try { yield { type: 'snapshot', hasMore: true }; yield { type: 'event', seq: 42 }; } finally { returned++; } } };
  const plugin = installOpening(web, { cap: () => 24 });
  const signal = new AbortController().signal;
  const stream = web.follow(request, signal);
  assert.equal((await stream.next()).value.hasMore, true); await stream.return();
  assert.equal(returned, 1); assert.equal(seen[0][0].maxMessages, 24); assert.equal(seen[0][1], signal);
  assert.deepEqual(await Array.fromAsync(web.follow(request, signal)), [{ type: 'snapshot', hasMore: true }, { type: 'event', seq: 42 }]);
  plugin.dispose(); await Array.fromAsync(web.follow(request, signal));
  assert.equal(seen.at(-1)[0], request);
});

test('登记包装闭包捕获的原始 definition 被更改后，冷重建停止接管', hostTest, async () => {
  const installOutline = install;
  const { registry, definition, sourceDefinition } = await fixture();
  const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition });
  assert.equal(plugin.status().active, true);
  const original = sourceDefinition.apply;
  sourceDefinition.apply = (state, event) => original(state, event);
  registry.buildCell(definition, header, 0, eventsFor(2));
  assert.equal(plugin.status().builds, 0);
  assert.equal(plugin.status().active, false);
  sourceDefinition.apply = original; plugin.dispose();
});

test('安装前被其它插件复制并改写 apply 时，必须回退原生而不丢定制语义', hostTest, async () => {
  const installOutline = install;
  const { registry, definition: source } = await fixture();
  const customized = {
    ...source,
    apply(state, event) {
      const next = source.apply(state, event);
      if (event.type !== 'turn/start' || event.data.turn !== 701) return next;
      return { ...next, turns: next.turns.map(turn => turn.turn === 701 ? { ...turn, prompt: '定制提示' } : turn) };
    },
  };
  registry.registrations.get('turnOutline').def = customized;
  const native = { buildCell: registry.buildCell, restore: registry.restore };
  const events = [
    { type: 'turn/start', seq: 0, data: { turn: 701 } },
    { type: 'turn/end', seq: 1, data: {} },
  ];
  const expected = native.buildCell(customized, header, 0, events);
  assert.equal(expected.state.turns[0].prompt, '定制提示');
  const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: source });
  try {
    assert.equal(plugin.status().active, false);
    assert.match(plugin.status().reason, /来源|定制|变化|等价探针/);
    assert.deepEqual(registry.buildCell(customized, header, 0, events), expected);
    assert.equal(plugin.status().builds, 0);
    assert.equal(registry.buildCell, native.buildCell);
    assert.equal(registry.restore, native.restore);
  } finally { plugin.dispose(); }
});

test('来源凭据排除只在稀疏回合出现的定制闭包', hostTest, async () => {
  const installOutline = install;
  const { registry, definition: source } = await fixture();
  const customized = {
    ...source,
    apply(state, event) {
      const next = source.apply(state, event);
      if (event.type !== 'turn/start' || event.data.turn !== 701) return next;
      return { ...next, turns: next.turns.map(turn => turn.turn === 701 ? { ...turn, prompt: '定制提示' } : turn) };
    },
  };
  registry.registrations.get('turnOutline').def = customized;
  const events = [
    { type: 'turn/start', seq: 0, data: { turn: 701 } },
    { type: 'turn/end', seq: 1, data: {} },
  ];
  const expected = registry.buildCell(customized, header, 0, events);
  assert.equal(expected.state.turns[0].prompt, '定制提示');
  const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: source });
  try {
    assert.equal(plugin.status().active, false);
    assert.match(plugin.status().reason, /来源/);
    assert.deepEqual(registry.buildCell(customized, header, 0, events), expected);
    assert.equal(plugin.status().builds, 0);
  } finally { plugin.dispose(); }
});

test('已登记转发定义被原位改写后，冷重建立即回退并保留新行为', hostTest, async t => {
  const installOutline = install;
  for (const method of ['buildCell', 'restore']) for (const key of ['init', 'apply']) {
    await t.test(method + ':' + key, async () => {
      const { registry, definition } = await fixture();
      const originalMethod = registry[method];
      const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true });
      try {
        assert.equal(plugin.status().active, true);
        const original = definition[key];
        definition[key] = (...args) => ({ ...original(...args), draft: '后装插件的目录状态' });
        const events = key === 'init' ? [] : eventsFor(2);
        const args = method === 'buildCell' ? [definition, header, 0, events] : [{}, events, 0, header, 0];
        const expected = originalMethod.apply(registry, args);
        const actual = registry[method](...args);
        assert.deepEqual(actual, expected, key + '变化后必须完整保留当前原生重建结果');
        assert.equal(plugin.status().active, false, key + '变化后不能继续宣称加速生效');
        assert.equal(plugin.status().builds + plugin.status().restores, 0);
        assert.match(plugin.status().reason, /定义.*变化/);
        definition[key] = original;
      } finally { plugin.dispose(); }
    });
  }
});

test('运行中替换状态schema时回退原生，保留checkpoint新增字段且不修改输入', hostTest, async () => {
  const installOutline = install;
  const slow = await fixture(); const fast = await fixture();
  const native = { buildCell: fast.registry.buildCell, restore: fast.registry.restore };
  const events = eventsFor(1);
  const cell = slow.registry.buildCell(slow.definition, header, 0, events);
  const checkpoint = { turnOutline: { ver: 2, seq: events.at(-1).seq, val: cell.state } };
  const saved = structuredClone(checkpoint);
  const plugin = install(fast.registry, { version: '0.2.2-rc.5', enabled: () => true });
  try {
    assert.equal(plugin.status().active, true);
    for (const current of [slow, fast]) current.definition.stateSchema = current.definition.stateSchema
      .transform(value => ({ ...value, marker: 'schema-change' }));
    const next = { type: 'tool/call', seq: events.length, data: {} };
    const args = [checkpoint, [next], events.length, header, 0];
    const expected = slow.registry.restore(...args);
    assert.equal(expected.checkpoint.turnOutline.val.marker, 'schema-change');
    assert.deepEqual(fast.registry.restore(...args), expected, '不能在加速恢复时丢掉新schema的字段');
    assert.deepEqual(checkpoint, saved);
    assert.equal(plugin.status().active, false);
    assert.match(plugin.status().reason, /定义.*变化/);
    assert.equal(plugin.status().builds + plugin.status().restores, 0);
    assert.equal(fast.registry.registrations.get('turnOutline').def, fast.definition);
  } finally { plugin.dispose(); }
  assert.equal(fast.registry.buildCell, native.buildCell);
  assert.equal(fast.registry.restore, native.restore);
});

test('安装前不透明登记的状态schema变化仍按未知来源回退', hostTest, async t => {
  const installOutline = install;
  for (const forwarded of [false, true]) await t.test(forwarded ? 'forwarded' : 'direct', async () => {
    const { registry, definition: source } = await fixture();
    const definition = { ...source,
      ...(forwarded ? { init: (...args) => source.init(...args), apply: (...args) => source.apply(...args) } : {}),
      stateSchema: source.stateSchema.transform(value => ({ ...value, marker: 'preinstalled-schema' })),
    };
    registry.registrations.get('turnOutline').def = definition;
    const native = { buildCell: registry.buildCell, restore: registry.restore };
    const events = eventsFor(1);
    const cell = registry.buildCell(definition, header, 0, events);
    const checkpoint = { turnOutline: { ver: 2, seq: events.at(-1).seq, val: cell.state } };
    const saved = structuredClone(checkpoint);
    const next = { type: 'tool/call', seq: events.length, data: {} };
    const args = [checkpoint, [next], events.length, header, 0];
    const expected = native.restore.apply(registry, args);
    assert.equal(expected.checkpoint.turnOutline.val.marker, 'preinstalled-schema');
    const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: source });
    try {
      assert.deepEqual(registry.restore(...args), expected, '不能丢掉先装插件schema解析产生的字段');
      assert.equal(plugin.status().active, false);
      assert.match(plugin.status().reason, /来源/);
      assert.deepEqual(checkpoint, saved);
      assert.equal(registry.registrations.get('turnOutline').def, definition);
    } finally { plugin.dispose(); }
    assert.equal(registry.buildCell, native.buildCell); assert.equal(registry.restore, native.restore);
  });
});

test('follow 保留额外参数、this、异常及尚未消费流的懒执行', async () => {
  const { installOpening } = await import('../src/performance.js');
  let entered = 0; const fault = new Error('upstream');
  const extra = Symbol('extra');
  const web = { async *follow(request, signal, third) { entered++; assert.equal(this, web); assert.equal(third, extra); throw fault; } };
  const plugin = installOpening(web, { cap: () => 24 });
  const stream = web.follow({ activate: true, assistantStream: true }, null, extra);
  assert.equal(entered, 0);
  await assert.rejects(stream.next(), error => error === fault);
  plugin.dispose();
});

test('首屏方法被锁定时停用包装，原生 follow 仍可消费', async () => {
  const { installOpening } = await import('../src/performance.js');
  const web = Object.freeze({ async *follow() { yield { type: 'snapshot', hasMore: false }; } });
  const plugin = installOpening(web, { cap: () => 24 });
  assert.equal(plugin.status().active, false);
  assert.ok(plugin.status().reason);
  assert.deepEqual(await Array.fromAsync(web.follow({})), [{ type: 'snapshot', hasMore: false }]);
  assert.doesNotThrow(() => plugin.dispose());
});

test('目录登记只读或运行中锁定时保留原生 restore', hostTest, async () => {
  const installOutline = install;
  for (const lockedBefore of [true, false]) {
    const { registry } = await fixture();
    const registration = registry.registrations.get('turnOutline');
    const baseline = registry.restore({}, [], 0, header, 0);
    if (lockedBefore) Object.freeze(registration);
    const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true });
    if (!lockedBefore) Object.freeze(registration);
    assert.deepEqual(registry.restore({}, [], 0, header, 0), baseline);
    assert.equal(plugin.status().active, false);
    assert.ok(plugin.status().reason);
    plugin.dispose();
  }
});

test('部分重建接口卸载时锁定，仍恢复其它可写接口并保留清理错误', hostTest, async t => {
  const installOutline = install;
  for (const locked of ['restore', 'buildCell']) await t.test(locked, async () => {
    const { registry, definition } = await fixture();
    const native = { buildCell: registry.buildCell, restore: registry.restore };
    const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true });
    const wrapped = registry[locked];
    Object.defineProperty(registry, locked, { configurable: false, writable: false });
    assert.throws(() => plugin.dispose(), TypeError, '无法还原的锁定接口仍须向宿主报告');
    const other = locked === 'restore' ? 'buildCell' : 'restore';
    assert.equal(registry[other], native[other], '一个接口失败不能阻止恢复其它接口');
    assert.equal(registry[locked], wrapped);
    assert.equal(plugin.status().active, false);
    const args = locked === 'buildCell' ? [definition, header, 0, eventsFor(2)] : [{}, eventsFor(2), 0, header, 0];
    assert.deepEqual(registry[locked](...args), native[locked].apply(registry, args), '残留失活包装只透传原生结果');
  });
});

test('原始非法首屏窗口保留原生校验，不被修正成合法请求', async () => {
  const { clampOpening } = await import('../src/performance.js');
  const request = { activate: true, assistantStream: true, maxMessages: 10, turnWindow: { minMessages: 50, minTurns: 2 } };
  assert.equal(clampOpening(request, 24), request);
});

test('首屏限制统计只计算实际缩小的请求，较小请求保持原生参数', async () => {
  const { installOpening } = await import('../src/performance.js');
  const seen = [];
  const web = { async *follow(request) { seen.push(request); yield request.maxMessages ?? 50; } };
  let cap = 24;
  const plugin = installOpening(web, { cap: () => cap });
  try {
    const small = { activate: true, assistantStream: true, maxMessages: 10, turnWindow: { minMessages: 5, minTurns: 1 } };
    assert.deepEqual(await Array.fromAsync(web.follow(small)), [10]);
    assert.equal(plugin.status().limited, 0, '未减少正文数量时不能记成一次限制');
    assert.deepEqual(seen.at(-1), small);
    cap = 50;
    assert.deepEqual(await Array.fromAsync(web.follow({ activate: true, assistantStream: true })), [50]);
    assert.equal(plugin.status().limited, 0, '原生默认50条且选择50档时未发生限制');
    cap = 24;
    assert.deepEqual(await Array.fromAsync(web.follow({ activate: true, assistantStream: true, maxMessages: 100 })), [24]);
    assert.equal(plugin.status().limited, 1);
    assert.equal(plugin.status().openings, 3);
  } finally { plugin.dispose(); }
});
