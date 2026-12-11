import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const settings = { enabled: true, snapshotEnabled: true, snapshotDirectory: '', fastOutline: true, initialMessages: 24, overscan: 350 };
const data = (patch = {}) => ({ version: '1.1.1', settings: { ...settings, ...patch }, snapshots: { active: true, target: 'D:/default', defaultTarget: 'D:/default' } });
const flush = () => new Promise(resolve => setImmediate(resolve));

async function panel() {
  const core = (await Promise.all(['render-core.js', 'diagnostics.js'].map(file => fs.readFile(new URL('../src/' + file, import.meta.url), 'utf8')))).join('\n').replaceAll('export function ', 'function ');
  const source = (await fs.readFile(new URL('../src/client-runtime.js', import.meta.url), 'utf8')).replace('/* RENDER_CORE */', core);
  const states = []; const effects = []; const pending = []; const intervals = []; const cleanups = [];
  let cursor = 0; let definition; let Panel; let initialized = false;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children: children.flat(Infinity).filter(value => value != null) }; },
    useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }]; },
    useRef(initial) { const index = cursor++; if (!(index in states)) states[index] = { current: initial }; return states[index]; },
    useEffect(fn) { if (!initialized) effects.push(fn); }, useLayoutEffect() {}, useSyncExternalStore() {},
  };
  vm.runInNewContext(source, {
    window: { __DSH_BOOT__: { release: { version: '0.2.2-rc.5' } }, __ModuleLoader__: { load(value) { definition = value; } } },
    document: { hidden: false, createElement() { return { dataset: {}, remove() {} }; }, head: { append() {} }, addEventListener() {}, removeEventListener() {} },
    setInterval(fn) { intervals.push(fn); return intervals.length; }, clearInterval() {},
    fetch(url, options) { return new Promise(resolve => pending.push({ url, options, resolve })); },
    console: { info() {}, warn() {} },
  });
  const plugin = definition.factory(name => { if (name === 'react') return react; throw new Error('unused module'); });
  const dispose = plugin.apply({ slots: { inject(key, fn) { return fn(); }, register(spec, component) { Panel = component; return () => {}; }, entries() { return []; } }, on() { return () => {}; } });
  const reply = async (request, result, ok = true) => { assert.ok(request); request.resolve({ ok, status: ok ? 200 : 400, json: async () => result }); await flush(); };
  await reply(pending.shift(), data());
  const render = () => { cursor = 0; const tree = Panel(); if (!initialized) { initialized = true; for (const fn of effects) cleanups.push(fn()); } return tree; };
  render(); await reply(pending.shift(), data());
  return { render, pending, reply, poll: () => intervals[0](), close() { for (const fn of cleanups) fn?.(); dispose(); } };
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
}
const text = node => typeof node === 'object' ? (node?.children ?? []).map(text).join(' ') : String(node);

test('保存失败的反馈不被正常轮询抹去', async () => {
  const ui = await panel();
  try {
    const toggle = find(ui.render(), node => node.props.id === 'qz-render');
    const save = toggle.props.onChange(false);
    await ui.reply(ui.pending.shift(), { error: 'directory permission denied' }, false); await save;
    assert.match(text(ui.render()), /directory permission denied/);
    ui.poll(); await ui.reply(ui.pending.shift(), data());
    assert.match(text(ui.render()), /directory permission denied/, '下一次正常轮询不能清除保存错误');
  } finally { ui.close(); }
});

test('保存前发起的轮询迟到时不能覆盖已提交设置', async () => {
  const ui = await panel();
  try {
    ui.poll(); const stale = ui.pending.shift();
    const toggle = find(ui.render(), node => node.props.id === 'qz-render');
    const save = toggle.props.onChange(false);
    await ui.reply(ui.pending.shift(), data({ enabled: false })); await save;
    await ui.reply(stale, data({ enabled: true }));
    assert.equal(find(ui.render(), node => node.props.id === 'qz-render').props.checked, false);
  } finally { ui.close(); }
});

test('目录草稿跨轮询保留，保存标准化回填与恢复默认均有明确反馈', async () => {
  const ui = await panel();
  try {
    const input = find(ui.render(), node => node.props.id === 'qz-directory');
    assert.ok(input, '应提供带标签的目录输入');
    input.props.onChange({ target: { value: ' D:/我的快照 ' } });
    ui.poll(); await ui.reply(ui.pending.shift(), data());
    assert.equal(find(ui.render(), node => node.props.id === 'qz-directory').props.value, ' D:/我的快照 ');
    const save = find(ui.render(), node => node.type === 'form').props.onSubmit({ preventDefault() {} });
    assert.equal(JSON.parse(ui.pending[0].options.body).snapshotDirectory, ' D:/我的快照 ');
    await ui.reply(ui.pending.shift(), data({ snapshotDirectory: 'D:/我的快照' })); await save;
    assert.equal(find(ui.render(), node => node.props.id === 'qz-directory').props.value, 'D:/我的快照');
    assert.match(text(ui.render()), /目录已保存/);
    const reset = find(ui.render(), node => node.props.id === 'qz-directory-reset').props.onClick();
    assert.equal(JSON.parse(ui.pending[0].options.body).snapshotDirectory, '');
    await ui.reply(ui.pending.shift(), data()); await reset;
    assert.equal(find(ui.render(), node => node.props.id === 'qz-directory').props.value, '');
    assert.match(text(ui.render()), /已恢复默认目录/);
  } finally { ui.close(); }
});
