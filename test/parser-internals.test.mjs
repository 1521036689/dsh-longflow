import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHost } from './outline-fixture.mjs';
import { observeOutlineRegistrations, prepareNativeOutlineParser } from '../src/provenance.js';
import { installOutline } from '../src/performance.js';

const host = await loadHost();
const hostTest = { skip: !host && '未设置 DSH_TEST_ROOT，跳过 rc.5 解析器内部回归' };
const { require, Context, Registry, outline } = host ?? {};
let canonical;
if (host) await outline.apply({ sessionProjections: { register(definition) { canonical = definition; } } });
const schema = canonical?.stateSchema;
const header = { version: 4, id: 'parser-internals', createdAt: 0, isSeeded: false };

async function withRegistry(action) {
  const context = new Context();
  let resolve; let reject;
  const done = new Promise((yes, no) => { resolve = yes; reject = no; });
  const fiber = context.plugin(async ctx => {
    let observer; let adapter;
    try {
      await prepareNativeOutlineParser(canonical, require.resolve('@deepseek-ai/dsh-session-turn-outline/package.json'));
      const registry = new Registry(ctx);
      observer = observeOutlineRegistrations(registry);
      await registry.acquire(canonical, () => {});
      adapter = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: canonical });
      await action(registry, adapter); resolve();
    } catch (error) { reject(error); }
    finally { adapter?.dispose(); observer?.dispose(); }
  });
  try { await done; }
  finally { await fiber.dispose(); await context.fiber.dispose(); }
}

function compareRestore(registry, events = [{ type: 'tool/call', seq: 0, data: {} }], value = { turns: [], draft: '', marker: '保留扩展状态' }) {
  const args = () => [{ turnOutline: { ver: 2, seq: -1, val: structuredClone(value) } }, events, 0, header, 0];
  const expected = Registry.prototype.restore.apply(registry, args());
  const actual = registry.restore(...args());
  assert.deepEqual(actual, expected);
  return actual;
}

test('prepare 前改写 catchall 时原生恢复保留的扩展字段不能被加速丢掉', hostTest, async () => {
  const catchall = schema._def.catchall;
  schema._def.catchall = require('zod').any();
  try {
    await withRegistry(registry => {
      const actual = compareRestore(registry);
      assert.equal(actual.checkpoint.turnOutline.val.marker, '保留扩展状态');
    });
  } finally { schema._def.catchall = catchall; }
});

test('同名同参数数的内部执行钩子改写不能丢掉解析器返回的扩展状态', hostTest, async () => {
  const run = schema._zod.run;
  schema._zod.run = function _parse(payload, ctx) {
    const result = run(payload, ctx);
    result.value.marker = '内部解析器扩展';
    return result;
  };
  try {
    await withRegistry(registry => {
      const actual = compareRestore(registry, undefined, { turns: [], draft: '' });
      assert.equal(actual.checkpoint.turnOutline.val.marker, '内部解析器扩展');
    });
  } finally { schema._zod.run = run; }
});

test('运行中改写解析器时保留 symbol 状态并沿用原生清除扩展字段的时机', hostTest, async () => {
  await withRegistry(registry => {
    const run = schema._zod.run;
    const marker = Symbol('扩展状态');
    schema._zod.run = function(payload, ctx) {
      const result = run(payload, ctx);
      result.value[marker] = '保留 symbol';
      return result;
    };
    try {
      const value = { turns: [], draft: '' };
      assert.equal(compareRestore(registry, undefined, value).checkpoint.turnOutline.val[marker], '保留 symbol');
      const boundary = compareRestore(registry, [{ type: 'turn/start', seq: 0, data: { turn: 1 } }], value);
      assert.equal(Object.hasOwn(boundary.checkpoint.turnOutline.val, marker), false);
    } finally { schema._zod.run = run; }
  });
});

for (const fixture of [
  {
    name: '根状态 Proxy 的动态 turns 读取',
    wrap(state) {
      let reads = 0;
      return new Proxy(state, { get(target, key, receiver) {
        if (key === 'turns') return reads++ === 0 ? target.turns : [];
        return Reflect.get(target, key, receiver);
      } });
    },
    event: { type: 'turn/start', seq: 2, data: { turn: 2 } },
    expectedTurns: [{ turn: 2, seq: 2, prompt: '', response: '' }],
  },
  {
    name: 'turns 数组 Proxy 的自定义 slice',
    wrap(state) {
      return { ...state, turns: new Proxy(state.turns, { get(target, key, receiver) {
        if (key === 'slice') return () => [];
        return Reflect.get(target, key, receiver);
      } }) };
    },
    event: { type: 'user/message', seq: 2, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '新增提示' }] } },
    expectedTurns: [{ turn: 1, seq: 1, prompt: '新增提示', response: '' }],
  },
  {
    name: '条目 Proxy 的无操作恢复身份',
    wrap(state) {
      return { ...state, turns: state.turns.map(row => new Proxy(row, {})) };
    },
    event: { type: 'tool/call', seq: 2, data: {} },
    expectedTurns: [
      { turn: 0, seq: 0, prompt: '首轮', response: '' },
      { turn: 1, seq: 1, prompt: '', response: '' },
    ],
    preservesState: true,
  },
]) {
  test('解析器返回' + fixture.name + '时沿用真实原生恢复', hostTest, async () => {
    await withRegistry(registry => {
      const run = schema._zod.run;
      let parsed;
      schema._zod.run = function(payload, ctx) {
        const result = run(payload, ctx);
        parsed = fixture.wrap(result.value);
        result.value = parsed;
        return result;
      };
      const args = () => [{ turnOutline: { ver: 2, seq: 1, val: {
        turns: [
          { turn: 0, seq: 0, prompt: '首轮', response: '' },
          { turn: 1, seq: 1, prompt: '', response: '' },
        ],
        draft: '',
      } } }, [fixture.event], 2, header, 0];
      try {
        const expected = Registry.prototype.restore.apply(registry, args());
        assert.deepEqual(expected.snapshot.values.turnOutline, fixture.expectedTurns);
        if (fixture.preservesState) assert.equal(expected.checkpoint.turnOutline.val, parsed);
        const actual = registry.restore(...args());
        assert.deepEqual(actual.snapshot, expected.snapshot);
        assert.deepEqual(actual.checkpoint, expected.checkpoint);
        if (fixture.preservesState) assert.equal(actual.checkpoint.turnOutline.val, parsed);
      } finally { schema._zod.run = run; }
    });
  });
}
