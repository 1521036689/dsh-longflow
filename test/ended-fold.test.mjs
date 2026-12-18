import test from 'node:test';
import assert from 'node:assert/strict';
import { endedTurnInfo, createEndedFoldStore, endedProcessTarget, createEndedFoldComponents, createEndedTargetSource, endedPresentationPolicy } from '../src/ended-fold.js';

function fixture(reason = 'completed', interleaved = false) {
  const node = { key: 'process:3', kind: 'turn-process', location: { kind: 'turn', turn: { turn: 3, status: 'closed', start: { seq: 10 }, end: { seq: 30, data: { reason: { kind: reason } } } } } };
  const presentation = { turn: 3, turnClosed: true, hasInterleavedInput: interleaved, hasNonReplyProcess: true, hasExternalProcess: true, spec: { turn: 3, controlAnchorSeq: 11, processStartSeq: 11, answerAnchorSeq: 25, answerStep: 2, inlineReasoning: false } };
  return { node, presentation };
}
const info = (reason, inserted) => { const { node, presentation } = fixture(reason, inserted); return endedTurnInfo(node, presentation); };
const element = attributes => ({ getAttribute: name => attributes[name] ?? null, hasAttribute: name => Object.hasOwn(attributes, name) });

test('手动折叠仅接管有结束证据的失败、停止或插入输入回合，不改写原始状态', () => {
  for (const [reason, inserted, label] of [['error', false, '执行失败'], ['aborted', false, '已停止'], ['interrupted', false, '已打断'], ['completed', true, '已完成 · 含补充输入']]) {
    const { node, presentation } = fixture(reason, inserted);
    const before = JSON.stringify({ node, presentation });
    const found = endedTurnInfo(node, presentation);
    assert.equal(found.turn, 3); assert.equal(found.label, label);
    assert.equal(JSON.stringify({ node, presentation }), before);
  }
  assert.equal(info('completed', false), null);
});

test('开放、缺结束证据、跨回合投影及空过程均保留原生', () => {
  for (const change of [
    f => { f.node.location.turn.status = 'open'; },
    f => { delete f.node.location.turn.end; },
    f => { f.node.location.turn.end.seq = NaN; },
    f => { f.presentation.turn = 4; },
    f => { f.presentation.spec.turn = 4; },
    f => { f.presentation.turnClosed = false; },
    f => { f.presentation.hasNonReplyProcess = false; f.presentation.hasExternalProcess = false; },
    f => { f.node.kind = 'assistant-step'; },
  ]) { const f = fixture('error'); change(f); assert.equal(endedTurnInfo(f.node, f.presentation), null); }
});

test('结束证据完整时自动收起；同数字回合在两个会话中互不影响', () => {
  const a = createEndedFoldStore(); const b = createEndedFoldStore();
  a.update(info('error')); b.update(info('error'));
  assert.equal(a.collapsed(3), true); assert.equal(b.collapsed(3), true);
  a.toggle(3); assert.equal(a.collapsed(3), false); assert.equal(b.collapsed(3), true);
  b.reveal(3); assert.equal(b.collapsed(3), false);
});

test('重开、结束边界变化和旧控制行卸载不会留下或误删收起状态', () => {
  const store = createEndedFoldStore(); const first = info('error');
  store.update(first); store.reveal(3);
  const f = fixture('error'); f.node.location.turn.end.seq = 50;
  const next = endedTurnInfo(f.node, f.presentation);
  store.update(next); assert.equal(store.collapsed(3), true);
  store.remove(3, first.generation); assert.equal(store.collapsed(3), true);
  store.remove(3, next.generation); assert.equal(store.collapsed(3), false);
});

test('完整呈现或停用清除手动收起，重新启用仍从展开开始', () => {
  const store = createEndedFoldStore(); store.update(info('error'));
  store.setActive(false); assert.equal(store.collapsed(3), false); store.toggle(3);
  store.setActive(true); assert.equal(store.collapsed(3), false);
  store.toggle(3); assert.equal(store.collapsed(3), true); store.clear(); assert.equal(store.collapsed(3), false);
});

test('已展开回合批量更换代际时不唤醒整张列表，收起状态撤销仍通知', () => {
  const store = createEndedFoldStore(); const stops = []; let checks = 0;
  for (let turn = 0; turn < 64; turn++) {
    store.update({ turn, generation: 'first:' + turn, label: '执行失败' });
    stops.push(store.subscribe(() => { checks++; store.collapsed(turn); }));
  }
  try {
    checks = 0;
    for (let turn = 0; turn < 64; turn++) {
      store.remove(turn, 'first:' + turn);
      store.update({ turn, generation: 'second:' + turn, label: '已停止' });
    }
    store.remove(99);
    assert.equal(checks, 0, '始终展开的元数据变化不能逐回合唤醒整张列表');
    store.toggle(3); assert.equal(store.collapsed(3), true); assert.equal(checks, 64);
    store.update({ turn: 3, generation: 'third:3', label: '执行失败' });
    assert.equal(store.collapsed(3), false); assert.equal(checks, 128, '代际变化撤销真实收起状态时必须广播');
    store.toggle(3); store.remove(3, 'third:3');
    assert.equal(store.collapsed(3), false); assert.equal(checks, 256, '删除收起记录时不能留下隐藏内容');
  } finally { for (const stop of stops) stop(); }
});

test('重复投影不广播，退订后不保留监听器', () => {
  const store = createEndedFoldStore(); let changed = 0; const stop = store.subscribe(() => changed++);
  store.update(info('error')); const revision = store.getSnapshot(); store.update(info('error'));
  assert.equal(store.getSnapshot(), revision); assert.equal(changed, 1);
  stop(); store.toggle(3); assert.equal(changed, 1);
});

test('界面合并同一任务内的收起更新，首次挂载多回合只广播一次', async () => {
  const store = createEndedFoldStore({ coalesce: true }); let changed = 0;
  store.subscribe(() => changed++);
  for (let turn = 0; turn < 64; turn++) {
    store.update({ turn, generation: 'mounted:' + turn, label: '已完成 · 含补充输入', autoCollapse: true });
  }
  assert.equal(store.getSnapshot(), 0, '挂载阶段不逐条同步通知整张列表');
  assert.equal(changed, 0);
  await Promise.resolve();
  assert.equal(store.getSnapshot(), 1);
  assert.equal(changed, 1, '同一微任务内 64 次首次登记合并成一次广播');
  assert.equal(store.collapsed(0), true); assert.equal(store.collapsed(63), true);

  store.toggle(0); store.reveal(1); store.toggle(1); store.setActive(false);
  await Promise.resolve();
  assert.equal(changed, 2, '连续交互也只广播一次最终状态');
  assert.equal(store.collapsed(0), false); assert.equal(store.collapsed(1), false);
  store.clear(); await Promise.resolve();
  assert.equal(changed, 3);
});

test('最终答复边界决定中间回复隐藏；缺少最终答复时保留部分回复', () => {
  const { presentation } = fixture('error');
  const nodes = new Map();
  const source = value => ({ getSnapshot: () => value, subscribe: () => () => {} });
  const store = { get: key => nodes.get(key), source: key => source(nodes.get(key)), processSource: () => source(presentation) };
  const root = (key, part = 'response') => element({ 'data-chat-turn': '3', 'data-chat-node-key': key, 'data-chat-flow-kind': 'assistant-step', 'data-chat-group-part': part });
  for (const [key, step, seq] of [['middle', 1, 15], ['answer', 2, 25]]) nodes.set(key, { key, kind: 'assistant-step', anchorSeq: seq, data: { step }, location: { kind: 'step', turn: { turn: 3, status: 'closed' } } });
  assert.equal(endedProcessTarget(root('middle'), store), 3);
  assert.equal(endedProcessTarget(root('answer'), store), null);
  assert.equal(endedProcessTarget(root('answer', 'reasoning'), store), 3);
  presentation.spec.answerStep = null; presentation.spec.answerAnchorSeq = null;
  assert.equal(endedProcessTarget(root('middle'), store), null);
});

test('正常回合交给官方机制，策略固定为回答结束后仅保留最终回复', () => {
  const original = Object.freeze({ mode: 'standard', foldCompletedTurns: true, foldedReplies: 'all', collapseTiming: 'next-input' });
  const result = endedPresentationPolicy(original);
  assert.equal(endedPresentationPolicy(original), result, '策略对象必须稳定，避免外部订阅重复渲染');
  assert.equal(result.foldedReplies, 'final'); assert.equal(result.collapseTiming, 'completion');
  assert.equal(original.foldedReplies, 'all'); assert.equal(original.collapseTiming, 'next-input');
  assert.equal(info('completed', false), null);
});

test('只隐藏已确认的过程根；输入、回复、错误、控制行和未知节点始终可见', () => {
  const base = { 'data-chat-turn': '3', 'data-chat-node-key': 'n' };
  const nodes = kind => {
    const node = { key: 'n', kind, location: { kind: 'step', turn: { turn: 3, status: 'closed' } } };
    return { get: () => node, source: () => ({ subscribe: () => () => {}, getSnapshot: () => node }) };
  };
  for (const kind of ['tool-call', 'model-retry']) assert.equal(endedProcessTarget(element({ ...base, 'data-chat-flow-kind': kind }), nodes(kind)), 3);
  assert.equal(endedProcessTarget(element({ ...base, 'data-chat-flow-kind': 'assistant-step', 'data-chat-group-part': 'reasoning' }), nodes('assistant-step')), 3);
  for (const kind of ['message', 'assistant-step', 'turn-error', 'turn-tail', 'turn-process', 'unknown']) assert.equal(endedProcessTarget(element({ ...base, 'data-chat-flow-kind': kind }), nodes(kind)), null);
  assert.equal(endedProcessTarget(element({ ...base, 'data-chat-turn': '3x', 'data-step-process': '' })), null);
  assert.equal(endedProcessTarget(null), null);
  assert.equal(endedProcessTarget({}), null);
});

test('混合组不额外遮蔽未知或上下文内容；允许的成员变化会撤回整组隐藏', () => {
  const signals = () => { const listeners = new Set(); return { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, emit: () => { for (const fn of [...listeners]) fn(); }, size: () => listeners.size }; };
  const groupSignal = signals(); const memberSignals = { a: signals(), b: signals() };
  const member = (key, kind) => ({ key, kind, location: { kind: 'step', turn: { turn: 3, status: 'closed' } } });
  const nodes = { a: member('a', 'assistant-step'), b: member('b', 'tool-call') };
  const store = { get: key => nodes[key], source: key => ({ ...memberSignals[key], getSnapshot: () => nodes[key] }) };
  let group = { key: 'g', data: { turn: 3, closed: true }, members: [{ kind: 'node', key: 'a', groupPart: 'reasoning' }, { kind: 'node', key: 'b' }] };
  const groupSource = { ...groupSignal, getSnapshot: () => group };
  const root = element({ 'data-chat-turn': '3', 'data-chat-group-key': 'g', 'data-step-process': '' });
  const binding = createEndedTargetSource(root, store, () => groupSource);
  const seen = []; const stop = binding.subscribe(() => seen.push(binding.getSnapshot()));
  assert.equal(binding.getSnapshot(), 3);
  nodes.b = member('b', 'unknown'); memberSignals.b.emit();
  assert.equal(binding.getSnapshot(), null); assert.deepEqual(seen, [null]);
  nodes.b = member('b', 'context'); groupSignal.emit(); assert.equal(binding.getSnapshot(), null);
  nodes.b = member('b', 'tool-call'); memberSignals.b.emit(); assert.equal(binding.getSnapshot(), 3);
  group = { ...group, data: { turn: 4, closed: true } }; groupSignal.emit(); assert.equal(binding.getSnapshot(), null);
  stop(); assert.equal(groupSignal.size() + memberSignals.a.size() + memberSignals.b.size(), 0);
  assert.equal(endedProcessTarget(root, store, () => { throw new Error('incompatible'); }), null);
});

test('缺少成员或分组的可订阅源时保持展开，防止后续内容变化仍被隐藏', () => {
  const node = { key: 'n', kind: 'tool-call', location: { kind: 'step', turn: { turn: 3, status: 'closed' } } };
  const group = { key: 'g', data: { turn: 3, closed: true }, members: [{ kind: 'node', key: 'n' }] };
  const source = value => ({ getSnapshot: () => value, subscribe: () => () => {} });
  const single = element({ 'data-chat-turn': '3', 'data-chat-node-key': 'n', 'data-chat-flow-kind': 'tool-call' });
  const grouped = element({ 'data-chat-turn': '3', 'data-chat-group-key': 'g', 'data-step-process': '' });
  for (const missing of [undefined, { getSnapshot: () => node }, { subscribe: () => () => {} }]) {
    const store = { get: () => node, source: () => missing };
    assert.equal(endedProcessTarget(single, store), null, '无法订阅成员变化时不能隐藏');
    assert.equal(endedProcessTarget(grouped, store, () => source(group)), null, '分组不能绕过成员订阅检查');
  }
  const store = { get: () => node, source: () => source(node) };
  assert.equal(endedProcessTarget(grouped, store, () => ({ getSnapshot: () => group })), null, '无法订阅分组变化时不能隐藏');
});

test('缺失宿主props或React能力时保持原生组件，避免进入不兼容hook', () => {
  const unexpected = () => { throw new Error('不兼容组件不应进入hook'); };
  const react = {
    createElement: (type, props) => ({ type, props }), createContext: () => ({}),
    useContext: unexpected, useMemo: unexpected, useState: unexpected, useCallback: unexpected,
    useLayoutEffect: unexpected, useSyncExternalStore: unexpected,
  };
  const components = createEndedFoldComponents(react, {});
  const Original = () => null;
  for (const props of [{}, { useChat() {} }, { useGroupAction() {} }]) {
    const result = components.wrapFlow(Original)(props);
    assert.equal(result.type, Original); assert.equal(result.props, props);
  }
  const props = {};
  const result = components.wrapControl(Original)(props);
  assert.equal(result.type, Original); assert.equal(result.props, props);
  assert.equal(createEndedFoldComponents({ ...react, useLayoutEffect: undefined }, {}), null);
});

test('添加手动按钮仍保留原生状态组件及其耗时和无障碍播报', () => {
  const { node, presentation } = fixture('completed', true);
  const store = createEndedFoldStore();
  const context = { active: true, store, nodeStore: { processSource: () => ({ subscribe: () => () => {}, getSnapshot: () => presentation }) } };
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }), createContext: () => ({}),
    useContext: () => context, useMemo: fn => fn(), useState() {}, useCallback: fn => fn,
    useLayoutEffect() {}, useSyncExternalStore: (subscribe, read) => read(),
  };
  const Original = () => null; const props = { node, turnProcess: {} };
  const gate = createEndedFoldComponents(react, {}).wrapControl(Original)(props);
  const tree = gate.type(gate.props);
  const find = value => value?.type === Original ? value : value?.children?.map(find).find(Boolean);
  const original = find(tree);
  assert.ok(original, '必须继续渲染原生状态组件');
  assert.equal(original.props, props);
});
