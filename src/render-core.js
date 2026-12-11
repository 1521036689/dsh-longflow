/** 未识别的状态宁可保留，开放回合不能卸载。 */
export function isLiveNode(node) {
  if (!node || node.kind === 'turn-process') return true;
  const location = node.location;
  return !location || !['turn', 'step'].includes(location.kind) || location.turn?.status !== 'closed';
}

/** 保留同一 entry 身份及其所有权；退出时不能覆盖后来者的改动。 */
export function wrapEntries(registry, key, wrap) {
  const changes = new Map();
  let compatible = true;
  let reason = null;
  function refresh() {
    try {
      for (const entry of registry.entries(key)) {
        if (changes.has(entry)) continue;
        const original = entry.component;
        if (!original || (typeof original !== 'function' && typeof original !== 'object')) throw new Error('未识别的消息组件');
        if (Object.isFrozen(entry)) throw new Error('宿主消息插槽已冻结');
        const wrapped = wrap(original);
        entry.component = wrapped;
        if (entry.component !== wrapped) throw new Error('宿主拒绝消息适配');
        changes.set(entry, { original, wrapped });
      }
    } catch (error) {
      compatible = false; reason = String(error.message);
      for (const [entry, value] of changes) if (entry.component === value.wrapped) entry.component = value.original;
      changes.clear();
    }
  }
  refresh();
  return {
    refresh,
    status: () => ({ compatible, reason, wrapped: changes.size }),
    dispose() {
      for (const [entry, value] of changes) if (entry.component === value.wrapped) entry.component = value.original;
      changes.clear();
    },
  };
}
