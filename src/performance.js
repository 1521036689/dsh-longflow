import { createHash } from 'node:crypto';

// preview 与线性重建思路参考 dsh-large-proj-perf（MIT）；版权见 THIRD-PARTY-NOTICES.txt。
const SIGNATURES = {
  buildCell: 'ee8105229fb5449cd9ad9563f4543e258aaf5c3309ab65bab3e3db90af370842',
  restore: '2207d572f7fa98b5dfe0a1167631167b612f826b140b869757075f597ffcccfc',
};
const SOURCE = { init: '70341de1e76f22e865af6bbf398b65d311810d25093251fc6e51fbc9c1dd39cc', apply: '39681c369fc79464316b5d63f156984ac91a8d22b14f4d9ff1690ffbebe0d8f8' };
const digest = fn => createHash('sha256').update(Function.prototype.toString.call(fn)).digest('hex');
function preview(content, limit) {
  let text = ''; let unread = false;
  for (const block of content) {
    if (block.type !== 'text') continue;
    if (text.length >= limit * 2) { unread = true; break; }
    const clipped = block.text.length > limit * 2;
    const chunk = clipped ? block.text.slice(0, limit * 2) : block.text;
    text += text === '' ? chunk : ' ' + chunk;
    if (clipped) { unread = true; break; }
  }
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length > limit - 1) return normalized.slice(0, limit - 1).trimEnd() + '…';
  return unread ? normalized + '…' : normalized;
}
function privateFold(def) {
  let owned;
  return { ...def,
    init(...args) {
      const base = def.init(...args);
      owned = { turns: [...base.turns], draft: base.draft };
      return owned;
    },
    apply(state, event) {
      // restore 的 schema.parse 结果也单独复制，绝不原地修改传入的 checkpoint。
      if (owned !== state) owned = { turns: [...state.turns], draft: state.draft };
      const turns = owned.turns; const last = turns.at(-1);
      switch (event.type) {
        case 'turn/start':
          if (last !== undefined && event.data.turn <= last.turn) break;
          turns.push({ turn: event.data.turn, seq: event.seq, prompt: '', response: '' }); owned.draft = ''; break;
        case 'user/message': {
          if (event.data.source.kind !== 'user' || !last || last.prompt !== '') break;
          const prompt = preview(event.data.content, 50);
          if (prompt !== '') turns[turns.length - 1] = { ...last, prompt };
          break;
        }
        case 'assistant/message': {
          const next = preview(event.data.message.content, 120);
          if (next !== '') owned.draft = next;
          break;
        }
        case 'turn/end':
          if (owned.draft !== '' && last && last.response !== owned.draft) turns[turns.length - 1] = { ...last, response: owned.draft };
          owned.draft = ''; break;
      }
      return owned;
    },
  };
}
function probe(def) {
  const header = { version: 4, id: 'qingzhou-probe', createdAt: 0, isSeeded: false };
  const fast = privateFold(def);
  let a = def.init(header, 0); let b = fast.init(header, 0);
  const text = value => [{ type: 'text', text: value }];
  const cases = [
    ['assistant/message', { message: { content: text('orphan') } }], ['turn/end', {}],
    ['turn/start', { turn: 1 }], ['turn/start', { turn: 1 }],
    ['user/message', { source: { kind: 'model' }, content: text('ignored') }],
    ['user/message', { source: { kind: 'user' }, content: text('   ') }],
    ['user/message', { source: { kind: 'user' }, content: [...text('a\nb'), ...text('x'.repeat(301))] }],
    ['user/message', { source: { kind: 'user' }, content: text('later') }],
    ['assistant/message', { message: { content: text('x'.repeat(301)) } }],
    ['assistant/message', { message: { content: [{ type: 'image' }] } }],
    ['assistant/message', { message: { content: text('new draft') } }],
    ['assistant/message', { message: { content: text('new draft') } }],
    ['turn/end', {}], ['turn/end', {}], ['turn/start', { turn: 2 }], ['tool/call', {}],
  ];
  for (let seq = 0; seq < cases.length; seq++) {
    const [type, data] = cases[seq]; const event = { type, data, seq };
    a = def.apply(a, event); b = fast.apply(b, event);
    if (JSON.stringify(a) !== JSON.stringify(b)) return false;
  }
  return true;
}

export function installOutline(registry, { version, enabled, sourceDefinition }) {
  let active = false; let disposed = false; let reason = null;
  let builds = 0; let restores = 0; let events = 0;
  const undo = [];
  try {
    if (version !== '0.2.2-rc.5') throw new Error('当前宿主版本尚未适配');
    const registration = registry?.registrations?.get('turnOutline');
    const def = registration?.def;
    if (!Object.getOwnPropertyDescriptor(registration, 'def')?.writable) throw new Error('目录登记不可写，已保留原生恢复');
    const source = sourceDefinition ?? def;
    const sourceInit = source?.init; const sourceApply = source?.apply;
    if (digest(sourceInit) !== SOURCE.init || digest(sourceApply) !== SOURCE.apply) throw new Error('出厂目录定义已变化或被其他插件接管');
    if (def?.stateVersion !== 2 || !probe(def)) throw new Error('回合目录等价探针未通过');
    for (const key of Object.keys(SIGNATURES)) {
      if (typeof registry[key] !== 'function' || digest(registry[key]) !== SIGNATURES[key]) throw new Error('历史重建接口已变化或被其他插件接管');
    }
    const originalBuild = registry.buildCell;
    const originalRestore = registry.restore;
    const ready = () => {
      if (source.init !== sourceInit || source.apply !== sourceApply) { active = false; reason = '目录定义在运行中已变化，已回退原生'; }
      return active && !disposed && enabled() && registration.def === def;
    };
    const wrappedBuild = function(current, header, inherited, source) {
      if (!ready() || current !== def) return originalBuild.apply(this, arguments);
      const result = originalBuild.call(this, privateFold(def), header, inherited, source);
      builds++; events += source.length; return result;
    };
    const wrappedRestore = function(...args) {
      if (!ready()) return originalRestore.apply(this, args);
      const temporary = privateFold(def);
      try { registration.def = temporary; }
      catch { active = false; reason = '目录登记已锁定，已回退原生恢复'; return originalRestore.apply(this, args); }
      try { const result = originalRestore.apply(this, args); restores++; events += args[1].length; return result; }
      finally { if (registration.def === temporary) registration.def = def; }
    };
    for (const [key, replacement] of [['buildCell', wrappedBuild], ['restore', wrappedRestore]]) {
      const descriptor = Object.getOwnPropertyDescriptor(registry, key);
      Object.defineProperty(registry, key, { configurable: true, writable: true, value: replacement });
      undo.push(() => { if (registry[key] === replacement) { if (descriptor) Object.defineProperty(registry, key, descriptor); else delete registry[key]; } });
    }
    active = true;
  } catch (error) { reason = String(error.message); for (const fn of undo.splice(0).reverse()) fn(); }
  return { status: () => ({ active: active && !disposed, enabled: Boolean(enabled()), reason, builds, restores, events }),
    dispose() { disposed = true; for (const fn of undo.splice(0).reverse()) fn(); } };
}

/** 只修改明确来自聊天 UI 的打开请求；旧页、其他工具和模型上下文不受影响。 */
export function clampOpening(request, cap) {
  if (![24, 50].includes(cap) || request?.activate !== true || request.assistantStream !== true) return request;
  const current = request.maxMessages ?? 50;
  if (!Number.isSafeInteger(current) || current <= 0) return request;
  const maxMessages = Math.min(cap, current);
  const window = request.turnWindow;
  if (window !== undefined && (!Number.isSafeInteger(window?.minMessages) || window.minMessages <= 0 || window.minMessages > current || !Number.isSafeInteger(window.minTurns) || window.minTurns <= 0)) return request;
  const turnWindow = window === undefined ? undefined : { ...window, minMessages: Math.min(window.minMessages, maxMessages) };
  return { ...request, maxMessages, ...(turnWindow === undefined ? {} : { turnWindow }) };
}
export function installOpening(web, { cap }) {
  let disposed = false; let active = false; let reason = null; let openings = 0; let limited = 0; let last = null;
  let original; let descriptor;
  const wrapped = async function*(request, signal, ...rest) {
    const next = disposed ? request : clampOpening(request, cap());
    if (!disposed) { openings++; if (next !== request) limited++; last = { requested: request.maxMessages ?? 50, effective: next.maxMessages ?? 50 }; }
    yield* original.call(this, next, signal, ...rest);
  };
  try {
    original = web.follow; descriptor = Object.getOwnPropertyDescriptor(web, 'follow');
    if (typeof original !== 'function') throw new Error('聊天打开接口不可用');
    Object.defineProperty(web, 'follow', { configurable: true, writable: true, value: wrapped });
    active = true;
  } catch (error) { reason = '首屏适配未启用，已保留原生：' + String(error.message); }
  return { status: () => ({ active: active && !disposed, reason, openings, limited, last }), dispose() {
    disposed = true;
    if (web.follow === wrapped) { if (descriptor) Object.defineProperty(web, 'follow', descriptor); else delete web.follow; }
  } };
}

export function realService(ctx, name) {
  try {
    const value = ctx.get?.(name);
    return value?.[Symbol.for('cordis.original')] ?? ctx.reflect?.get?.(name, false) ?? value;
  } catch { return undefined; }
}
