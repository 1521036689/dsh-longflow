/** 未识别的状态宁可保留，开放回合不能卸载。 */
export function isLiveNode(node) {
  if (!node || node.kind === 'turn-process') return true;
  const location = node.location;
  return !location || !['turn', 'step'].includes(location.kind) || location.turn?.status !== 'closed';
}

/** 保留同一 entry 身份及其所有权；退出时不能覆盖后来者的改动。 */
export function wrapEntries(registry, key, wrap) {
  const changes = new Map();
  let disposed = false;
  let compatible = true;
  let reason = null;
  let restoreFailure = null;
  function restoreEntry(entry, value) {
    if (entry.component === value.wrapped) entry.component = value.original;
    if (entry.component === value.wrapped && value.wrapped !== value.original) throw new Error('宿主拒绝还原消息组件');
    changes.delete(entry);
  }
  function restore() {
    restoreFailure = null;
    for (const [entry, value] of changes) {
      try {
        restoreEntry(entry, value);
      } catch (error) { restoreFailure = '部分消息组件无法还原：' + String(error.message); }
    }
    if (restoreFailure) { compatible = false; reason = restoreFailure; }
  }
  function refresh() {
    if (disposed) return;
    try {
      if (restoreFailure) restore();
      const entries = new Set(registry.entries(key));
      for (const [entry, value] of changes) if (!entries.has(entry)) restoreEntry(entry, value);
      for (const entry of entries) {
        if (changes.has(entry)) continue;
        const original = entry.component;
        if (!original || (typeof original !== 'function' && typeof original !== 'object')) throw new Error('未识别的消息组件');
        if (Object.isFrozen(entry)) throw new Error('宿主消息插槽已冻结');
        const wrapped = wrap(original);
        entry.component = wrapped;
        if (entry.component !== wrapped) throw new Error('宿主拒绝消息适配');
        changes.set(entry, { original, wrapped });
      }
      compatible = !restoreFailure; reason = restoreFailure;
    } catch (error) {
      compatible = false; reason = String(error.message);
      restore();
    }
  }
  refresh();
  return {
    refresh,
    status: () => ({ compatible, reason, wrapped: changes.size }),
    dispose() {
      disposed = true;
      restore();
    },
  };
}
