/** 沿用官方结束收起策略及最终答复判据，不改写宿主偏好。 */
const endedPolicies = new WeakMap();
export function endedPresentationPolicy(policy) {
  if (!policy || typeof policy !== 'object') return policy;
  if (!endedPolicies.has(policy)) endedPolicies.set(policy, { ...policy, foldCompletedTurns: true, collapseTiming: 'completion', foldedReplies: 'final' });
  return endedPolicies.get(policy);
}

/** 只读识别已结束且确有可收起过程的异常回合。 */
export function endedTurnInfo(node, presentation) {
  if (node?.kind !== 'turn-process' || !['turn', 'step'].includes(node.location?.kind)) return null;
  const turn = node.location.turn;
  const spec = presentation?.spec;
  if (turn?.status !== 'closed' || !Number.isSafeInteger(turn.turn) || turn.turn < 0
    || !Number.isSafeInteger(turn.end?.seq) || turn.end.seq < 0
    || presentation?.turnClosed !== true || presentation.turn !== turn.turn || spec?.turn !== turn.turn
    || !(presentation.hasNonReplyProcess === true || presentation.hasExternalProcess === true || spec.inlineReasoning === true)) return null;
  const reason = turn.end.data?.reason?.kind;
  const labels = { error: '执行失败', aborted: '已停止', interrupted: '已打断' };
  if (!Object.hasOwn(labels, reason) && presentation.hasInterleavedInput !== true) return null;
  if (typeof reason !== 'string' || !reason) return null;
  return { turn: turn.turn, generation: [turn.start?.seq ?? '', turn.end.seq, spec.controlAnchorSeq, spec.answerStep ?? ''].join(':'),
    label: labels[reason] ?? '已完成 · 含补充输入', autoCollapse: true };
}

/** 每个聊天flow拥有独立的临时选择；不持久化或修改原生回合。 */
export function createEndedFoldStore({ coalesce = false } = {}) {
  const records = new Map(); const listeners = new Set(); let revision = 0; let active = true;
  let scheduled = false;
  const flush = () => { scheduled = false; revision++; for (const fn of [...listeners]) fn(); };
  const notify = () => {
    if (!coalesce) { flush(); return; }
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { if (scheduled) flush(); });
  };
  const reveal = turn => { const row = records.get(turn); if (row?.collapsed) { records.set(turn, { ...row, collapsed: false }); notify(); } };
  return {
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => revision,
    collapsed: turn => active && records.get(turn)?.collapsed === true,
    has: turn => records.has(turn),
    update(info) {
      const previous = records.get(info.turn);
      if (previous?.generation === info.generation && previous.label === info.label) return;
      const collapsed = active && info.autoCollapse === true;
      records.set(info.turn, { ...info, collapsed });
      if (previous?.collapsed || collapsed) notify();
    },
    remove(turn, generation) {
      const previous = records.get(turn);
      if (previous && previous.generation === generation) { records.delete(turn); if (previous.collapsed) notify(); }
    },
    toggle(turn) {
      const row = records.get(turn);
      if (active && row) { records.set(turn, { ...row, collapsed: !row.collapsed }); notify(); }
    },
    reveal,
    setActive(value) {
      if (active === value) return;
      active = value;
      if (!value) for (const [turn, row] of records) if (row.collapsed) records.set(turn, { ...row, collapsed: false });
      notify();
    },
    clear() { if (records.size) { records.clear(); notify(); } },
  };
}

function endedTargetState(element, nodeStore, groupSource) {
  const state = { target: null, sources: new Set() };
  try {
    if (typeof element?.getAttribute !== 'function' || typeof element?.hasAttribute !== 'function') return state;
    const value = element.getAttribute('data-chat-turn');
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) return state;
    const turn = Number(value);
    if (!Number.isSafeInteger(turn) || typeof nodeStore?.get !== 'function') return state;
    const observe = source => {
      if (typeof source?.subscribe !== 'function' || typeof source?.getSnapshot !== 'function') return null;
      state.sources.add(source);
      return source;
    };
    const allowed = (key, part) => {
      if (typeof key !== 'string') return false;
      if (!observe(nodeStore.source?.(key))) return false;
      const node = nodeStore.get(key);
      if (node?.key !== key || !['turn', 'step'].includes(node.location?.kind)
        || node.location.turn?.status !== 'closed' || node.location.turn.turn !== turn) return false;
      if (node.kind === 'tool-call' || node.kind === 'model-retry') return true;
      if (node.kind !== 'assistant-step') return false;
      if (part === 'reasoning') return true;
      const process = observe(nodeStore.processSource?.(key))?.getSnapshot();
      const spec = process?.spec;
      // 没有官方最终答复边界时保留部分回复，不能把最后一句猜成最终答复。
      return process?.turnClosed === true && process.turn === turn && spec?.turn === turn
        && Number.isSafeInteger(spec.answerStep) && Number.isSafeInteger(spec.answerAnchorSeq)
        && Number.isSafeInteger(spec.processStartSeq) && Number.isSafeInteger(node.data?.step)
        && node.data.step < spec.answerStep && Number.isSafeInteger(node.anchorSeq)
        && node.anchorSeq >= spec.processStartSeq && node.anchorSeq < spec.answerAnchorSeq;
    };
    if (element.hasAttribute('data-step-process')) {
      const key = element.getAttribute('data-chat-group-key');
      const group = observe(typeof key === 'string' ? groupSource?.(key) : undefined)?.getSnapshot();
      if (group?.key !== key || group?.data?.turn !== turn || group.data.closed !== true
        || !Array.isArray(group.members) || !group.members.length) return state;
      const accepted = group.members.map(member => member?.kind === 'node' && allowed(member.key, member.groupPart));
      if (accepted.every(Boolean)) state.target = turn;
    } else {
      const key = element.getAttribute('data-chat-node-key');
      const part = element.getAttribute('data-chat-group-part');
      if (allowed(key, part) && nodeStore.get(key).kind === element.getAttribute('data-chat-flow-kind')) state.target = turn;
    }
  } catch {}
  return state;
}

/** 仅识别已结束的白名单成员；混合组不额外遮蔽其它内容。 */
export function endedProcessTarget(element, nodeStore, groupSource) {
  return endedTargetState(element, nodeStore, groupSource).target;
}

/** 按组及成员键订阅；同key成员变更也会撤回祖先隐藏。 */
export function createEndedTargetSource(element, nodeStore, groupSource) {
  return {
    getSnapshot: () => endedProcessTarget(element, nodeStore, groupSource),
    subscribe(listener) {
      const subscriptions = new Map(); let active = true;
      const sync = () => {
        const { sources } = endedTargetState(element, nodeStore, groupSource);
        for (const [source, stop] of subscriptions) if (!sources.has(source)) { stop(); subscriptions.delete(source); }
        for (const source of sources) if (!subscriptions.has(source)) subscriptions.set(source, source.subscribe(changed));
      };
      const changed = () => { if (active) { sync(); listener(); } };
      sync();
      return () => { active = false; for (const stop of subscriptions.values()) stop(); subscriptions.clear(); };
    },
  };
}

/** 保留原生锚点与hidden=until-found恢复链，只增加独立的手动选择。 */
export function createEndedFoldComponents(React, preferences) {
  const { createElement: h, createContext, useContext, useMemo, useState, useCallback, useLayoutEffect, useSyncExternalStore } = React;
  if (![h, createContext, useContext, useMemo, useState, useCallback, useLayoutEffect, useSyncExternalStore]
    .every(fn => typeof fn === 'function')) return null;
  const Context = createContext(null);
  const idle = () => () => {}; const empty = () => undefined;
  function wrapFlow(Original) {
    function LongflowEndedFlow(props) {
      useSyncExternalStore(preferences.subscribe, preferences.getSnapshot, preferences.getSnapshot);
      const nodeStore = props.useChat(snapshot => snapshot.nodes);
      const store = useMemo(() => createEndedFoldStore({ coalesce: true }), [nodeStore]);
      const active = preferences.active();
      useLayoutEffect(() => { store.setActive(active); }, [store, active]);
      const nativeAction = props.useGroupAction;
      const nativePresentation = props.usePresentation;
      const usePresentation = useMemo(() => typeof nativePresentation === 'function'
        ? selector => nativePresentation(policy => selector(active ? endedPresentationPolicy(policy) : policy))
        : nativePresentation, [nativePresentation, active]);
      const groupSource = props.keyedHooks?.chatGroup;
      const useGroupAction = useMemo(() => function useEndedGroupAction(hidden, reveal) {
        useSyncExternalStore(active ? store.subscribe : idle, active ? store.getSnapshot : empty, active ? store.getSnapshot : empty);
        const [binding, setBinding] = useState(null);
        const source = useMemo(() => active ? createEndedTargetSource(binding?.element, nodeStore, groupSource)
          : { subscribe: idle, getSnapshot: empty }, [active, binding, nodeStore, groupSource]);
        const target = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
        const revealAll = useCallback(() => { store.reveal(target); reveal(); }, [store, target, reveal]);
        const ref = nativeAction(hidden || store.collapsed(target), revealAll);
        useLayoutEffect(() => {
          const element = ref?.current ?? null;
          // 扩展渲染器可复用同一DOM；提交后身份变化必须切换成员订阅。
          const identity = element ? JSON.stringify(['data-chat-turn', 'data-chat-node-key', 'data-chat-group-key',
            'data-chat-group-part', 'data-chat-flow-kind', 'data-step-process'].map(name => element.getAttribute(name))) : '';
          setBinding(previous => previous?.element === element && previous.identity === identity ? previous : { element, identity });
        });
        return ref;
      }, [active, nativeAction, store, nodeStore, groupSource]);
      const context = useMemo(() => ({ store, nodeStore, active }), [store, nodeStore, active]);
      if (typeof nativeAction !== 'function' || typeof nodeStore?.processSource !== 'function') return h(Original, props);
      return h(Context.Provider, { value: context }, h(Original, { ...props, useGroupAction, usePresentation,
        ...(active ? { deferCollapse: false } : {}) }));
    }
    return function LongflowEndedFlowGate(props) {
      return h(typeof props?.useChat === 'function' && typeof props?.useGroupAction === 'function'
        ? LongflowEndedFlow : Original, props);
    };
  }
  function wrapControl(Original) {
    function LongflowEndedControl(props) {
      const context = useContext(Context);
      const store = context?.store;
      const source = useMemo(() => context?.active ? context.nodeStore.processSource(props.node.key) : null,
        [context?.active, context?.nodeStore, props.node.key]);
      const binding = useMemo(() => source && typeof source.subscribe === 'function' && typeof source.getSnapshot === 'function'
        ? { subscribe: fn => source.subscribe(fn), read: () => source.getSnapshot() } : { subscribe: idle, read: empty }, [source]);
      const presentation = useSyncExternalStore(binding.subscribe, binding.read, binding.read);
      useSyncExternalStore(context?.active ? store.subscribe : idle,
        context?.active ? store.getSnapshot : empty, context?.active ? store.getSnapshot : empty);
      const info = endedTurnInfo(props.node, presentation);
      useLayoutEffect(() => {
        if (!store || !info) return;
        store.update(info);
        return () => store.remove(info.turn, info.generation);
      }, [store, info?.turn, info?.generation, info?.label]);
      if (!context?.active || !info) return h(Original, props);
      // First mount is already collapsed by the active policy; show that
      // state immediately instead of flashing an open control until the
      // coalesced store notification arrives.
      const collapsed = store.collapsed(info.turn) || (context.active && info.autoCollapse && !store.has(info.turn));
      return h('div', { className: 'lf-ended-control', role: 'group', 'aria-label': '已结束回合的过程', 'data-lf-ended-turn': info.turn },
        h('span', { className: 'lf-ended-label' }, h(Original, props)),
        h('button', { className: 'lf-ended-toggle', type: 'button', 'aria-expanded': !collapsed,
          'aria-label': (collapsed ? '展开' : '收起') + '第' + info.turn + '回合的过程',
          onClick: event => { event.currentTarget.focus(); store.toggle(info.turn); } },
        h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', 'aria-hidden': true, 'data-open': !collapsed },
          h('path', { d: 'm4 6 4 4 4-4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' })),
        collapsed ? '展开过程' : '收起过程'));
    }
    return function LongflowEndedControlGate(props) {
      return h(props?.node?.kind === 'turn-process' && typeof props.node.key === 'string'
        ? LongflowEndedControl : Original, props);
    };
  }
  function wrapAssistant(Original) {
    function LongflowEndedAssistant(props) {
      const context = useContext(Context);
      const active = context?.active === true;
      useSyncExternalStore(active ? context.store.subscribe : idle, active ? context.store.getSnapshot : empty,
        active ? context.store.getSnapshot : empty);
      const turn = props.node.location?.turn?.turn;
      const process = props.turnProcess;
      if (!active || !process || !Number.isSafeInteger(turn) || !context.store.has(turn)) return h(Original, props);
      const collapsed = context.store.collapsed(turn);
      const info = endedTurnInfo({ ...props.node, kind: 'turn-process' }, {
        turn, turnClosed: props.node.location.turn.status === 'closed', spec: process.spec, hasNonReplyProcess: process.hasContent,
        hasInterleavedInput: true,
      });
      if (!info) return h(Original, props);
      return h(Original, { ...props, turnProcess: { ...process, foldable: true, open: !collapsed,
        setOpen: open => { if (open) context.store.reveal(turn); else if (!context.store.collapsed(turn)) context.store.toggle(turn); } } });
    }
    return function LongflowEndedAssistantGate(props) {
      return h(props?.node?.kind === 'assistant-step' ? LongflowEndedAssistant : Original, props);
    };
  }
  return { wrapFlow, wrapControl, wrapAssistant };
}
