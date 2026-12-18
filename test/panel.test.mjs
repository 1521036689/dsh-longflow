import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const settings = { enabled: true, snapshotEnabled: true, snapshotDirectory: '', fastOutline: true, initialMessages: 24, overscan: 350 };
const data = (patch = {}) => ({ version: '1.1.1', settings: { ...settings, ...patch }, snapshots: { active: true, target: 'D:/default', defaultTarget: 'D:/default' } });
const flush = () => new Promise(resolve => setImmediate(resolve));

async function panel({ deferInitial = false, deferPanel = false, entries = {}, missingEntries = false, version = '0.2.2-rc.5' } = {}) {
  const core = (await Promise.all(['render-core.js', 'diagnostics.js', 'ended-fold.js'].map(file => fs.readFile(new URL('../src/' + file, import.meta.url), 'utf8')))).join('\n').replaceAll('export function ', 'function ');
  const source = (await fs.readFile(new URL('../src/client-runtime.js', import.meta.url), 'utf8')).replace('/* RENDER_CORE */', core);
  let states = []; let effects = []; const pending = []; const intervals = []; const cleanups = []; const events = new Map(); const timers = new Map(); let timerId = 0;
  let cursor = 0; let definition; let Panel; let initialized = false; let pollCurrent;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children: children.flat(Infinity).filter(value => value != null) }; },
    createContext(value) { return { value, Provider() {} }; }, useContext(context) { return context.value; },
    useMemo(fn) { return fn(); }, useCallback(fn) { return fn; },
    useState(initial) { const values = states; const index = cursor++; if (!(index in values)) values[index] = initial; return [values[index], value => { values[index] = typeof value === 'function' ? value(values[index]) : value; }]; },
    useRef(initial) { const index = cursor++; if (!(index in states)) states[index] = { current: initial }; return states[index]; },
    useEffect(fn) { if (!initialized) effects.push(fn); }, useLayoutEffect() {}, useSyncExternalStore() {},
  };
  vm.runInNewContext(source, {
    window: { __DSH_BOOT__: { release: { version } }, __ModuleLoader__: { load(value) { definition = value; } } },
    document: { hidden: false, createElement() { return { dataset: {}, remove() {} }; }, head: { append() {} }, addEventListener() {}, removeEventListener() {} },
    setInterval(fn) { intervals.push(fn); return intervals.length; }, clearInterval() {},
    setTimeout(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId; }, clearTimeout(id) { timers.delete(id); },
    AbortController,
    fetch(url, options) {
      return new Promise((resolve, reject) => {
        const request = { url, options, aborted: false };
        const abort = () => { request.aborted = true; reject(Object.assign(new Error('request cancelled'), { name: 'AbortError' })); };
        request.resolve = value => { options?.signal?.removeEventListener('abort', abort); resolve(value); };
        options?.signal?.addEventListener('abort', abort, { once: true });
        pending.push(request);
      });
    },
    console: { info() {}, warn() {} },
  });
  const plugin = definition.factory(name => { if (name === 'react') return react; throw new Error('unused module'); });
  const context = {
    slots: { inject(key, fn) { return fn(); }, register(spec, component) { Panel = component; return () => {}; }, entries(key) { return entries[key] ?? []; } },
    on(name, fn) { events.set(name, fn); return () => events.delete(name); },
  };
  const readEntries = context.slots.entries;
  if (missingEntries) context.slots.entries = undefined;
  let dispose = plugin.apply(context);
  context.slots.entries = readEntries;
  const reply = async (request, result, ok = true) => { assert.ok(request); request.resolve({ ok, status: ok ? 200 : 400, json: async () => result }); await flush(); };
  const initial = pending.shift();
  if (!deferInitial) await reply(initial, data());
  const render = () => { cursor = 0; const tree = Panel(); if (!initialized) { initialized = true; for (const fn of effects) cleanups.push(fn()); pollCurrent = intervals.at(-1); } return tree; };
  render(); const firstPanel = pending.shift(); if (!deferPanel) await reply(firstPanel, data());
  const unmount = () => { for (const fn of cleanups.splice(0)) fn?.(); };
  const additional = new Set();
  const mountAdditional = () => {
    const own = { states: [], effects: [], initialized: false, cleanups: [] };
    const renderOther = () => {
      const previous = { states, effects, initialized };
      states = own.states; effects = own.effects; initialized = own.initialized; cursor = 0;
      try {
        const tree = Panel();
        if (!initialized) { initialized = true; for (const fn of effects) own.cleanups.push(fn()); own.poll = intervals.at(-1); }
        own.initialized = initialized;
        return tree;
      } finally { ({ states, effects, initialized } = previous); }
    };
    const other = { render: renderOther, poll: () => own.poll(), unmount() { for (const fn of own.cleanups.splice(0)) fn?.(); additional.delete(other); } };
    additional.add(other); renderOther();
    return other;
  };
  const remount = () => { unmount(); states = []; effects = []; initialized = false; return render(); };
  const reactivate = async () => {
    unmount(); dispose(); dispose = plugin.apply(context);
    await reply(pending.shift(), data());
    remount(); await reply(pending.shift(), data());
  };
  const replayEffects = () => { unmount(); for (const fn of effects) cleanups.push(fn()); pollCurrent = intervals.at(-1); };
  return { render, pending, reply, initial, firstPanel, unmount, remount, replayEffects, reactivate, mountAdditional, expire() { for (const [id, timer] of [...timers]) { timers.delete(id); timer.fn(); } }, slotsChanged: key => events.get('slots/changed')?.(key), poll: () => pollCurrent(), close() { for (const other of [...additional]) other.unmount(); unmount(); dispose(); } };
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
}
const text = node => typeof node === 'object' ? (node?.children ?? []).map(text).join(' ') : String(node);

test('首次读取永久无响应时有界报错并可重试，不永久禁用目录', async () => {
  const ui = await panel({ deferPanel: true });
  try {
    ui.expire(); await flush();
    assert.match(text(ui.render()), /超时/);
    const retry = find(ui.render(), node => node.props.id === 'lf-retry');
    assert.ok(retry); assert.equal(retry.props.disabled, false);
    const retrying = retry.props.onClick();
    await ui.reply(ui.pending.shift(), data()); await retrying;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-directory').props.disabled, false);
  } finally { ui.close(); }
});

test('保存请求永久无响应时释放忙状态并提示先核对实际结果', async () => {
  const ui = await panel();
  try {
    const saving = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    const stalled = ui.pending.shift();
    assert.ok(stalled.options.signal, 'POST也必须可取消');
    ui.expire(); await saving;
    assert.match(text(ui.render()), /超时/);
    assert.equal(find(ui.render(), node => node.props.id === 'lf-directory').props.disabled, false);
    assert.equal(stalled.aborted, true);
  } finally { ui.close(); }
});

test('启动读取先完成不应作废面板首次读取', async () => {
  const ui = await panel({ deferInitial: true, deferPanel: true });
  try {
    await ui.reply(ui.initial, data());
    await ui.reply(ui.firstPanel, data());
    assert.equal(find(ui.render(), node => node.props.id === 'lf-directory').props.disabled, false);
  } finally { ui.close(); }
});

for (const version of ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3']) test(version + '聊天接口通过适配门并保留350px', async () => {
  const original = () => null; const entry = { component: original };
  const ui = await panel({ version, entries: { 'conversation.chat.node': [entry] } });
  try { assert.notEqual(entry.component, original); assert.equal(find(ui.render(), node => node.props.id === 'lf-overscan').props.value, 350); }
  finally { ui.close(); }
  assert.equal(entry.component, original, '卸载必须还原原生组件');
});

test('RC4 由宿主管理消息、折叠和滚动，长流不替换聊天插槽', async () => {
  const NativeNode = () => null; const NativeFlow = () => null;
  const entries = {
    'conversation.chat.node': [Object.freeze({ component: NativeNode })],
    'conversation.chat.flow': [Object.freeze({ component: NativeFlow })],
  };
  const ui = await panel({ version: '0.3.0-rc.4', entries });
  try {
    assert.equal(entries['conversation.chat.node'][0].component, NativeNode);
    assert.equal(entries['conversation.chat.flow'][0].component, NativeFlow);
    ui.slotsChanged('conversation.chat.node'); ui.slotsChanged('conversation.chat.flow');
    assert.equal(entries['conversation.chat.node'][0].component, NativeNode, '插槽刷新后也不能重新叠加消息休眠');
    assert.equal(entries['conversation.chat.flow'][0].component, NativeFlow, '不能覆盖用户的回复显示与收起策略');
    const content = text(ui.render());
    assert.match(content, /DSH 原生呈现已接管/);
    assert.match(content, /消息内容、折叠与滚动交给宿主/);
    for (const label of ['首屏预算', '快照目录', '用量扫描', '按需诊断']) assert.match(content, new RegExp(label));
    assert.match(content, /辅助，不接管聊天/);
    assert.doesNotMatch(content, /轻量呈现已开启|等待聊天界面|沿用宿主原生呈现|第二套消息休眠/);
    assert.equal(find(ui.render(), node => node.props.role === 'alert'), undefined);
    for (const id of ['lf-render', 'lf-overscan', 'lf-outline', 'lf-ended-fold']) {
      assert.equal(find(ui.render(), node => node.props.id === id), undefined, '精简模式不再展示宿主已接管或未启用的控件：' + id);
    }
    assert.doesNotMatch(content, /滚动预加载|历史目录加速|回答结束后收起工作步骤/, '文案也不能继续兜售旧渲染功能');
    assert.equal(find(ui.render(), node => node.props.id === 'lf-initial').props.disabled, false, '首屏消息预算仍可使用');
    assert.equal(find(ui.render(), node => node.props.id === 'lf-snapshots').props.disabled, false, '快照目录仍可使用');
    assert.equal(find(ui.render(), node => node.props.id === 'lf-history-load').props.disabled, false, '历史快照仍可查看');
    assert.ok(find(ui.render(), node => node.type === 'button' && text(node).includes('采样')), '按需诊断仍可使用');
  } finally { ui.close(); }
});

test('首次缺接口后重新启用已适配宿主，撤销旧告警且保留350px', async () => {
  const NativeNode = () => null; const NativeFlow = () => null;
  const node = { component: NativeNode }; const flow = { component: NativeFlow };
  const ui = await panel({ missingEntries: true, entries: { 'conversation.chat.node': [node], 'conversation.chat.flow': [flow] } });
  try {
    assert.match(text(find(ui.render(), node => node.props.role === 'alert')), /尚未适配/);
    assert.equal(node.component, NativeNode);
    await ui.reactivate();
    assert.notEqual(node.component, NativeNode, '第二次启用已成功包装消息插槽');
    assert.notEqual(flow.component, NativeFlow);
    assert.match(text(ui.render()), /轻量呈现已开启/);
    assert.equal(find(ui.render(), node => node.props.role === 'alert'), undefined, '成功重新启用后不能继续显示前一次告警');
    assert.equal(find(ui.render(), node => node.props.id === 'lf-overscan').props.value, 350);
  } finally { ui.close(); }
  assert.equal(node.component, NativeNode); assert.equal(flow.component, NativeFlow);
});

test('折叠插槽冻结时明确提示折叠未就绪，恢复后撤销提示', async () => {
  const NativeNode = () => null; const NativeFlow = () => null;
  const node = { component: NativeNode };
  const entries = { 'conversation.chat.node': [node], 'conversation.chat.flow': [Object.freeze({ component: NativeFlow })] };
  const ui = await panel({ entries });
  try {
    assert.notEqual(node.component, NativeNode, '消息适配仍正常，不能借消息失败触发折叠告警');
    const alert = find(ui.render(), node => node.props.role === 'alert');
    assert.ok(alert, '折叠失败不能被正常的消息适配状态掩盖');
    assert.match(text(alert), /折叠.*冻结/);
    entries['conversation.chat.flow'] = [{ component: NativeFlow }];
    ui.slotsChanged('conversation.chat.flow');
    assert.equal(find(ui.render(), node => node.props.role === 'alert'), undefined, '插槽恢复后不再保留旧告警');
  } finally { ui.close(); }
  assert.equal(node.component, NativeNode);
  assert.equal(entries['conversation.chat.flow'][0].component, NativeFlow);
});

test('停用手动折叠后不继续提示无关的折叠插槽故障', async () => {
  const entries = { 'conversation.chat.flow': [Object.freeze({ component() {} })] };
  const ui = await panel({ entries });
  try {
    const saving = find(ui.render(), node => node.props.id === 'lf-ended-fold').props.onChange(false);
    await ui.reply(ui.pending.shift(), data({ manualFold: false })); await saving;
    assert.equal(find(ui.render(), node => node.props.role === 'alert'), undefined);
    assert.equal(find(ui.render(), node => node.props.id === 'lf-overscan').props.value, 350);
  } finally { ui.close(); }
});

test('启动设置请求迟到时不能撤销面板已保存的开关', async () => {
  const ui = await panel({ deferInitial: true });
  try {
    const save = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    await ui.reply(ui.pending.shift(), data({ enabled: false })); await save;
    await ui.reply(ui.initial, data({ enabled: true }));
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false, '后台启动请求不能覆盖用户刚保存的选择');
  } finally { ui.close(); }
});

test('面板读取未完成时合并轮询，慢响应可生效且结束后恢复读取', async () => {
  const ui = await panel();
  try {
    ui.poll(); ui.poll(); ui.poll();
    assert.equal(ui.pending.length, 1, '上一轮读取未返回时不能继续堆积请求或使它过期');
    await ui.reply(ui.pending.shift(), data({ enabled: false }));
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false, '跨越轮询周期的有效响应仍应更新面板');
    ui.poll();
    assert.equal(ui.pending.length, 1, '前一次完成后应允许正常轮询');
    await ui.reply(ui.pending.shift(), data({ enabled: true }));
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, true);
  } finally { ui.close(); }
});

test('离开设置页取消未完成读取；StrictMode重挂时旧结束不能释放新读取', async () => {
  const ui = await panel();
  try {
    ui.poll(); const old = ui.pending.shift();
    ui.replayEffects();
    assert.equal(old.aborted, true, '卸载必须取消读取，不能让每次打开保留一个悬挂请求');
    const current = ui.pending.shift();
    assert.ok(current, '重挂应立即重新读取');
    await flush();
    ui.poll();
    assert.equal(ui.pending.length, 0, '旧请求的finally不能把新读取误标为已完成');
    await ui.reply(current, data({ enabled: false }));
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false);
    ui.poll(); const leaving = ui.pending.shift();
    ui.unmount();
    assert.equal(leaving.aborted, true);
    await flush();
  } finally { ui.close(); }
});

test('插件卸载取消启动读取，面板关闭仍允许已提交保存正常完成', async () => {
  const ui = await panel({ deferInitial: true });
  const initial = ui.initial;
  try {
    const saving = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    const post = ui.pending.shift();
    ui.unmount();
    assert.equal(post.aborted, false, '已提交保存必须跨设置页关闭继续完成');
    await ui.reply(post, data({ enabled: false })); await saving;
    ui.close();
    assert.equal(initial.aborted, true, '插件卸载后启动读取不再占用连接');
    await flush();
  } finally { ui.close(); }
});

test('保存作废悬挂读取后，成功或失败都能继续读取当前面板状态', async t => {
  for (const ok of [true, false]) await t.test(ok ? '保存成功' : '保存失败', async () => {
    const ui = await panel();
    try {
      ui.poll(); const stale = ui.pending.shift();
      const saving = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
      const post = ui.pending.shift();
      await ui.reply(post, ok ? data({ enabled: false }) : { error: 'save denied' }, ok); await saving;
      ui.poll(); const fresh = ui.pending.shift();
      assert.ok(fresh, '已作废的旧GET不能占住后续轮询');
      assert.equal(stale.aborted, true, '不再会被采用的读取应取消');
      await ui.reply(fresh, { ...data({ enabled: !ok }), snapshots: { active: true, target: 'D:/fresh-after-save' } });
      assert.ok(text(ui.render()).includes('D:/fresh-after-save'));
      assert.equal(find(ui.render(), node => node.props.id === 'lf-overscan').props.value, 350);
      if (!ok) assert.match(text(ui.render()), /save denied/, '重新读取仍保留保存失败的反馈');
    } finally { ui.close(); }
  });
});

test('扫描作废悬挂读取后，后续轮询仍能显示扫描完成的结果', async () => {
  const ui = await panel();
  try {
    ui.poll(); const stale = ui.pending.shift();
    const scanning = find(ui.render(), node => node.type === 'button' && text(node) === '扫描用量').props.onClick();
    await ui.reply(ui.pending.shift(), { ...data(), scanning: true }); await scanning;
    assert.match(text(ui.render()), /扫描中…/);
    ui.poll(); const fresh = ui.pending.shift();
    assert.ok(fresh, '扫描POST返回后不能继续等待已经过期的GET');
    assert.equal(stale.aborted, true);
    await ui.reply(fresh, { ...data(), scanning: false, scan: { finishedAt: Date.now(), categories: [
      { id: 'snapshots', label: '新工作区快照', bytes: 123, files: 1 },
    ] } });
    assert.match(text(ui.render()), /重新扫描/);
    assert.match(text(ui.render()), /123 B/);
    assert.doesNotMatch(text(ui.render()), /扫描中…/);
  } finally { ui.close(); }
});

test('同一客户端同时挂载面板时，等值偏好读取不让较慢面板永久等待', async () => {
  const ui = await panel();
  try {
    const other = ui.mountAdditional();
    const initialOther = ui.pending.shift();
    for (let round = 0; round < 3; round++) {
      ui.poll(); const first = ui.pending.shift();
      if (round) other.poll();
      const second = round ? ui.pending.shift() : initialOther;
      const marker = 'D:/round-' + round;
      const result = { ...data(), snapshots: { active: true, target: marker } };
      await ui.reply(first, result); await ui.reply(second, result);
      assert.equal(find(other.render(), node => node.props.id === 'lf-render').props.disabled, false, '较慢的有效GET也必须完成首次加载');
      assert.match(text(other.render()), new RegExp('D:/round-' + round), '连续轮询不能永远丢弃第二面板的结果');
    }
  } finally { ui.close(); }
});

test('其它面板已读取不同的新偏好后，先发后到的旧读取仍不能回滚', async () => {
  const ui = await panel();
  try {
    const other = ui.mountAdditional(); await ui.reply(ui.pending.shift(), data());
    ui.poll(); const stale = ui.pending.shift();
    other.poll(); const current = ui.pending.shift();
    await ui.reply(current, data({ enabled: false }));
    await ui.reply(stale, data({ enabled: true }));
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false, '不能为读取并存而放过不同版本的旧偏好');
  } finally { ui.close(); }
});

test('仅保存目录也必须使另一面板已发起的旧读取过期', async () => {
  const ui = await panel();
  try {
    const other = ui.mountAdditional(); await ui.reply(ui.pending.shift(), data());
    other.poll(); const stale = ui.pending.shift();
    find(ui.render(), node => node.props.id === 'lf-directory').props.onChange({ target: { value: 'D:/new-place' } });
    const saving = find(ui.render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
    await ui.reply(ui.pending.shift(), data({ snapshotDirectory: 'D:/new-place' })); await saving;
    await ui.reply(stale, { ...data(), snapshots: { active: true, target: 'D:/stale-marker' } });
    assert.doesNotMatch(text(other.render()), /D:\/stale-marker/, '非渲染设置的保存同样需要拒绝迟到读取');
    other.poll(); await ui.reply(ui.pending.shift(), data({ snapshotDirectory: 'D:/new-place' }));
    assert.equal(find(other.render(), node => node.props.id === 'lf-directory').props.value, 'D:/new-place');
  } finally { ui.close(); }
});

test('慢读取失败后释放轮询，重试成功会撤销读取告警', async () => {
  const ui = await panel();
  try {
    ui.poll(); ui.poll();
    assert.equal(ui.pending.length, 1);
    await ui.reply(ui.pending.shift(), { error: 'host temporarily unavailable' }, false);
    assert.match(text(ui.render()), /host temporarily unavailable/);
    ui.poll();
    assert.equal(ui.pending.length, 1, '失败不能让面板永久停留在读取中');
    await ui.reply(ui.pending.shift(), data());
    assert.equal(find(ui.render(), node => node.props.role === 'alert'), undefined);
  } finally { ui.close(); }
});

test('手动折叠开关可独立保存，不修改用户预加载档位', async () => {
  const ui = await panel();
  try {
    const toggle = find(ui.render(), node => node.props.id === 'lf-ended-fold');
    assert.ok(toggle, '设置页应提供异常回合手动折叠开关');
    const saving = toggle.props.onChange(false);
    assert.deepEqual(JSON.parse(ui.pending[0].options.body), { manualFold: false });
    await ui.reply(ui.pending.shift(), data({ manualFold: false })); await saving;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-ended-fold').props.checked, false);
    assert.equal(find(ui.render(), node => node.props.id === 'lf-overscan').props.value, 350);
  } finally { ui.close(); }
});

test('离开面板后完成的保存仍更新当前聊天，插件卸载后迟到结果不重新启用', async () => {
  const ui = await panel();
  try {
    const saving = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    ui.unmount();
    await ui.reply(ui.pending.shift(), data({ enabled: false })); await saving;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false, '面板退出不能阻止已保存设置应用到当前聊天');
  } finally { ui.close(); }
  const disposed = await panel();
  const saving = find(disposed.render(), node => node.props.id === 'lf-render').props.onChange(true);
  disposed.close();
  await disposed.reply(disposed.pending.shift(), data({ enabled: true })); await saving;
  assert.equal(find(disposed.render(), node => node.props.id === 'lf-render').props.checked, false, '卸载后的迟到保存不能重新启用消息休眠');
});

test('跨面板保存按用户提交顺序发送，旧面板成功不能撤销新面板选择', async () => {
  const ui = await panel();
  try {
    const first = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    await flush(); const oldSave = ui.pending.shift();
    ui.remount(); await ui.reply(ui.pending.shift(), data({ enabled: false }));
    const second = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(true);
    await flush();
    assert.equal(ui.pending.length, 0, '前一次设置请求完成前不应发送下一次POST');
    await ui.reply(oldSave, data({ enabled: false })); await first; await flush();
    const newSave = ui.pending.shift();
    assert.equal(JSON.parse(newSave.options.body).enabled, true);
    await ui.reply(newSave, data({ enabled: true })); await second;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, true);
  } finally { ui.close(); }
});

test('保存失败的反馈不被正常轮询抹去', async () => {
  const ui = await panel();
  try {
    const toggle = find(ui.render(), node => node.props.id === 'lf-render');
    const save = toggle.props.onChange(false);
    await ui.reply(ui.pending.shift(), { error: 'directory permission denied' }, false); await save;
    assert.match(text(ui.render()), /directory permission denied/);
    ui.poll(); await ui.reply(ui.pending.shift(), data());
    assert.match(text(ui.render()), /directory permission denied/, '下一次正常轮询不能清除保存错误');
  } finally { ui.close(); }
});

test('旧面板保存失败后仍发送新面板排队的设置', async () => {
  const ui = await panel();
  try {
    const first = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    const oldSave = ui.pending.shift();
    ui.remount(); await ui.reply(ui.pending.shift(), data());
    const second = find(ui.render(), node => node.props.id === 'lf-overscan').props.onChange({ target: { value: '1600' } });
    await flush();
    assert.equal(ui.pending.length, 0);
    await ui.reply(oldSave, { error: 'permission denied' }, false); await first; await flush();
    const newSave = ui.pending.shift();
    assert.deepEqual(JSON.parse(newSave.options.body), { overscan: 1600 });
    await ui.reply(newSave, data({ overscan: 1600 })); await second;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-overscan').props.value, 1600);
  } finally { ui.close(); }
});

test('插件卸载后不发送尚未开始的排队设置', async () => {
  const ui = await panel();
  try {
    const first = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    const oldSave = ui.pending.shift();
    ui.remount(); await ui.reply(ui.pending.shift(), data());
    const second = find(ui.render(), node => node.props.id === 'lf-overscan').props.onChange({ target: { value: '1600' } });
    await flush(); ui.close();
    await ui.reply(oldSave, data({ enabled: false })); await Promise.all([first, second]);
    assert.equal(ui.pending.length, 0, '卸载后的排队设置不得继续写入宿主');
  } finally { ui.close(); }
});

test('新面板的旧读取响应不能覆盖离开面板后完成的保存', async () => {
  const ui = await panel();
  try {
    const saving = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    const oldSave = ui.pending.shift();
    ui.remount(); const staleRead = ui.pending.shift();
    await ui.reply(oldSave, data({ enabled: false })); await saving;
    await ui.reply(staleRead, data({ enabled: true }));
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false, '旧GET不得撤销另一面板刚完成的写入');
  } finally { ui.close(); }
});

test('新面板的迟到扫描响应不能撤销另一面板已保存的偏好', async () => {
  const ui = await panel();
  try {
    const saving = find(ui.render(), node => node.props.id === 'lf-render').props.onChange(false);
    const oldSave = ui.pending.shift();
    ui.remount(); await ui.reply(ui.pending.shift(), data());
    const scanning = find(ui.render(), node => node.type === 'button' && text(node) === '扫描用量').props.onClick();
    const staleScan = ui.pending.shift();
    await ui.reply(oldSave, data({ enabled: false })); await saving;
    await ui.reply(staleScan, { ...data(), scanning: true }); await scanning;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false, '扫描返回的旧设置不得撤销刚完成的保存');
  } finally { ui.close(); }
});

test('保存前发起的轮询迟到时不能覆盖已提交设置', async () => {
  const ui = await panel();
  try {
    ui.poll(); const stale = ui.pending.shift();
    const toggle = find(ui.render(), node => node.props.id === 'lf-render');
    const save = toggle.props.onChange(false);
    await ui.reply(ui.pending.shift(), data({ enabled: false })); await save;
    await ui.reply(stale, data({ enabled: true }));
    assert.equal(find(ui.render(), node => node.props.id === 'lf-render').props.checked, false);
  } finally { ui.close(); }
});

test('目录草稿跨轮询保留，保存标准化回填与恢复默认均有明确反馈', async () => {
  const ui = await panel();
  try {
    const input = find(ui.render(), node => node.props.id === 'lf-directory');
    assert.ok(input, '应提供带标签的目录输入');
    input.props.onChange({ target: { value: ' D:/我的快照 ' } });
    ui.poll(); await ui.reply(ui.pending.shift(), data());
    assert.equal(find(ui.render(), node => node.props.id === 'lf-directory').props.value, ' D:/我的快照 ');
    const save = find(ui.render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
    assert.equal(JSON.parse(ui.pending[0].options.body).snapshotDirectory, ' D:/我的快照 ');
    await ui.reply(ui.pending.shift(), data({ snapshotDirectory: 'D:/我的快照' })); await save;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-directory').props.value, 'D:/我的快照');
    assert.match(text(ui.render()), /目录已保存/);
    const reset = find(ui.render(), node => node.props.id === 'lf-directory-reset').props.onClick();
    assert.equal(JSON.parse(ui.pending[0].options.body).snapshotDirectory, '');
    await ui.reply(ui.pending.shift(), data()); await reset;
    assert.equal(find(ui.render(), node => node.props.id === 'lf-directory').props.value, '');
    assert.match(text(ui.render()), /已恢复默认目录/);
  } finally { ui.close(); }
});

test('容量扫描跳过链接时明确显示未完整统计，不能把跳过目录当成空目录', async () => {
  const ui = await panel();
  try {
    ui.poll();
    await ui.reply(ui.pending.shift(), { ...data(), scan: { finishedAt: Date.now(), categories: [
      { id: 'snapshots', label: '新工作区快照', bytes: 0, files: 0, skippedLinks: 1, errors: 0, truncated: false, missing: false },
    ] } });
    const content = text(ui.render());
    assert.match(content, /部分目录未完整统计/, '跳过目录链接意味着结果不完整');
    assert.match(content, /1 项链接已跳过/, '显示实际跳过原因');
  } finally { ui.close(); }
});

test('重叠容量分类说明归属或扣除范围，零值不误报目录为空', async () => {
  const ui = await panel();
  try {
    ui.poll();
    await ui.reply(ui.pending.shift(), { ...data(), scan: { finishedAt: Date.now(), categories: [
      { id: 'attachments', label: '附件', bytes: 0, files: 0, directories: 0, includedIn: '新工作区快照' },
      { id: 'snapshots', label: '新工作区快照', bytes: 300, files: 3, directories: 2, excludedDirectories: 1 },
    ] } });
    assert.match(text(ui.render()), /已计入新工作区快照/);
    assert.match(text(ui.render()), /已扣除 1 处重叠目录/);
  } finally { ui.close(); }
});
