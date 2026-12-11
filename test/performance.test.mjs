import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const ROOT = process.env.DSH_TEST_ROOT && path.join(process.env.DSH_TEST_ROOT, 'node_modules/@deepseek-ai');
const hostTest = { skip: !ROOT && '未设置 DSH_TEST_ROOT，跳过真实宿主集成测试' };
export async function fixture() {
  let definition;
  if (!ROOT) throw new Error('真实宿主测试需要 DSH_TEST_ROOT');
  const outline = await import(pathToFileURL(path.join(ROOT, 'dsh-session-turn-outline/lib/index.js')));
  await outline.apply({ sessionProjections: { register(def) { definition = def; } } });
  const module = await import(pathToFileURL(path.join(ROOT, 'dsh-session-projection/lib/index.js')));
  const Registry = Object.values(module).find(value => typeof value === 'function' && value.prototype?.buildCell);
  const registry = Object.create(Registry.prototype);
  registry.registrations = new Map([['turnOutline', { refs: 1, def: definition }]]);
  return { registry, definition };
}
export function eventsFor(turns = 40) {
  const events = [];
  const add = (type, data) => events.push({ type, seq: events.length, data });
  const text = value => [{ type: 'text', text: value }];
  add('assistant/message', { message: { content: text('无回合的草稿') } });
  add('turn/end', {});
  for (let turn = 1; turn <= turns; turn++) {
    add('turn/start', { turn }); add('turn/start', { turn });
    add('user/message', { source: { kind: 'model' }, content: text('忽略') });
    add('user/message', { source: { kind: 'user' }, content: [{ type: 'image' }, ...text('  第一段  提问 ' + turn), ...text('x'.repeat(310))] });
    add('user/message', { source: { kind: 'user' }, content: text('后续输入') });
    add('assistant/message', { message: { content: text(' '.repeat(6)) } });
    add('assistant/message', { message: { content: text('回答  ' + turn) } });
    add('assistant/message', { message: { content: text('回答  ' + turn) } });
    add('turn/end', {}); add('turn/end', {});
    add('tool/call', {});
  }
  return events;
}
const header = { version: 4, id: 'qingzhou-fixture', createdAt: 0, isSeeded: false };

test('真实出厂折叠逐字段相等，实时 apply 与历史视图保持原生', hostTest, async () => {
  const api = await import('../src/performance.js');
  const { registry, definition } = await fixture();
  const events = eventsFor();
  const originalApply = definition.apply;
  const originalInit = definition.init;
  const baseline = registry.buildCell(definition, header, 0, events);
  const before = structuredClone(baseline);
  const plugin = api.installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true });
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
  const { installOutline } = await import('../src/performance.js');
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

test('隐藏转发的底层 definition 被更改后，冷重建停止接管', hostTest, async () => {
  const { installOutline } = await import('../src/performance.js');
  const { registry, definition } = await fixture();
  const erased = { ...definition, init: (...args) => definition.init(...args), apply: (...args) => definition.apply(...args) };
  registry.registrations.get('turnOutline').def = erased;
  const plugin = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: definition });
  assert.equal(plugin.status().active, true);
  const original = definition.apply;
  definition.apply = (state, event) => original(state, event);
  registry.buildCell(erased, header, 0, eventsFor(2));
  assert.equal(plugin.status().builds, 0);
  assert.equal(plugin.status().active, false);
  definition.apply = original; plugin.dispose();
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
  const { installOutline } = await import('../src/performance.js');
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

test('原始非法首屏窗口保留原生校验，不被修正成合法请求', async () => {
  const { clampOpening } = await import('../src/performance.js');
  const request = { activate: true, assistantStream: true, maxMessages: 10, turnWindow: { minMessages: 50, minTurns: 2 } };
  assert.equal(clampOpening(request, 24), request);
});
