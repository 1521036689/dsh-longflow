import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { canonicalPath, scanDirectory, installSnapshotRouter, wrapEntries, isLiveNode } from '../src/core.js';

test('容量扫描保留文件并报告缺失目录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'longflow-test-'));
  try {
    await fs.mkdir(path.join(root, 'sub'));
    await fs.writeFile(path.join(root, 'a'), Buffer.alloc(13));
    await fs.writeFile(path.join(root, 'sub/b'), Buffer.alloc(29));
    const result = await scanDirectory(root);
    assert.equal(result.bytes, 42);
    assert.equal(result.files, 2);
    assert.equal((await fs.readFile(path.join(root, 'a'))).length, 13);
    assert.equal((await scanDirectory(path.join(root, 'missing'))).missing, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('扫描跳过链接并在限制处报告未完成', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'longflow-scan-'));
  try {
    await fs.mkdir(path.join(root, 'real'));
    await fs.writeFile(path.join(root, 'real/a'), 'hello');
    await fs.symlink(path.join(root, 'real'), path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = await scanDirectory(root);
    assert.equal(result.bytes, 5);
    assert.equal(result.skippedLinks, 1);
    const alias = path.join(root, 'parent-alias');
    await fs.symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const throughAlias = await scanDirectory(path.join(alias, 'real'));
    assert.equal(throughAlias.bytes, 5, '父目录 junction 是路径别名，不应误判成当前目录链接');
    assert.equal(throughAlias.skippedLinks, 0);
    if (process.platform === 'win32') {
      assert.equal(canonicalPath('\\\\?\\D:\\data'), canonicalPath('D:\\data'));
      assert.equal(canonicalPath('\\\\?\\UNC\\server\\share'), canonicalPath('\\\\server\\share'));
    }
    assert.equal((await scanDirectory(root, { maxEntries: 1 })).truncated, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('只路由工作区快照且卸载后恢复', async () => {
  const calls = [];
  const original = async (...args) => { calls.push(args); return args[0] + '123'; };
  const fake = { mkdtemp: original };
  const target = path.resolve('D:/dsh-longflow-data/snapshots');
  const router = installSnapshotRouter({ fs: fake, tempRoot: 'C:/Temp', target, sync() {} });
  await fake.mkdtemp(path.join('C:/Temp', 'dsh-workspace-changes-'), { encoding: 'utf8' });
  await fake.mkdtemp(path.join('C:/Temp', 'something-else-'));
  assert.equal(calls[0][0], path.join(target, 'dsh-workspace-changes-'));
  assert.deepEqual(calls[0][1], { encoding: 'utf8' });
  assert.equal(calls[1][0], path.join('C:/Temp', 'something-else-'));
  assert.equal(router.status().routed, 1);
  router.dispose();
  assert.equal(fake.mkdtemp, original);
});

test('路由原位切换不叠加包装，已开始的调用保持旧目标，卸载后不再激活', async () => {
  const calls = []; let release;
  const pending = new Promise(resolve => { release = resolve; });
  const original = async value => { calls.push(value); if (calls.length === 1) await pending; return value + '123'; };
  const api = { mkdtemp: original };
  const router = installSnapshotRouter({ fs: api, tempRoot: os.tmpdir(), target: path.resolve('first'), sync() {} });
  const wrapper = api.mkdtemp;
  const before = api.mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
  try {
    router.retarget(path.resolve('second'));
    assert.equal(api.mkdtemp, wrapper);
    await api.mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
    assert.equal(calls[1], path.join(path.resolve('second'), 'dsh-workspace-changes-'));
    release();
    assert.equal(await before, path.join(path.resolve('first'), 'dsh-workspace-changes-') + '123');
    assert.equal(router.status().routed, 2);
    router.dispose(); router.retarget(path.resolve('third'));
    assert.equal(api.mkdtemp, original);
    assert.equal(router.status().active, false);
  } finally { release(); router.dispose(); await before; }
});

test('渲染包装不重复、不篡改注入和子插槽，卸载只恢复自己的改动', () => {
  const original = () => 'native';
  const entry = { component: original, children: { node: {} }, inject: () => ({ original: true }) };
  const registry = { entries: () => [entry] };
  const wrap = component => props => ({ component, props });
  const adapter = wrapEntries(registry, 'conversation.chat.node', wrap);
  const wrapped = entry.component;
  adapter.refresh();
  assert.equal(entry.component, wrapped);
  assert.equal(wrapped({ id: 1 }).component, original);
  assert.equal(entry.inject().original, true);
  assert.ok(entry.children.node);
  adapter.dispose();
  assert.equal(entry.component, original);
  const again = wrapEntries(registry, 'conversation.chat.node', wrap);
  entry.component = () => 'other-plugin';
  const other = entry.component;
  again.dispose();
  assert.equal(entry.component, other);
});

test('冻结接口回退并保留原生；开放回合与未知节点都不卸载', () => {
  const frozen = Object.freeze({ component: () => null });
  const result = wrapEntries({ entries: () => [frozen] }, 'conversation.chat.node', x => x);
  assert.equal(result.status().compatible, false);
  assert.equal(isLiveNode({ location: { kind: 'turn', turn: { status: 'open' } } }), true);
  assert.equal(isLiveNode(undefined), true);
  assert.equal(isLiveNode({ location: { kind: 'turn', turn: { status: 'closed' } } }), false);
});

test('聊天插槽卸载或重载后释放旧包装，统计只保留仍在注册的成员', () => {
  const native = () => 'native';
  const first = { component: native }; const second = { component: native };
  let entries = [first];
  const adapter = wrapEntries({ entries: () => entries }, 'conversation.chat.node', component => () => 'light:' + component());
  try {
    entries = [second]; adapter.refresh();
    assert.equal(first.component, native, '已卸载的插槽不应继续持有长流包装');
    assert.equal(second.component(), 'light:native');
    assert.equal(adapter.status().wrapped, 1, '重载次数不能累加为仍挂载的消息适配数');
    entries = []; adapter.refresh();
    assert.equal(second.component, native);
    assert.equal(adapter.status().wrapped, 0);
    entries = [first]; adapter.refresh();
    assert.equal(first.component(), 'light:native', '同一原生entry重新注册后仍可正常适配');
    assert.equal(adapter.status().wrapped, 1);
  } finally { adapter.dispose(); }
  assert.equal(first.component, native);
});

test('卸载插槽的后来者改动保留，冻结的旧插槽仍报告恢复失败', () => {
  const native = () => 'native'; const later = () => 'later';
  const entry = { component: native }; let entries = [entry];
  const adapter = wrapEntries({ entries: () => entries }, 'conversation.chat.node', component => () => component());
  try {
    entry.component = later; entries = []; adapter.refresh();
    assert.equal(entry.component, later, '卸载时不能覆盖其它插件接管的组件');
    assert.equal(adapter.status().wrapped, 0);
    entries = [entry]; adapter.refresh();
    Object.defineProperty(entry, 'component', { writable: false });
    entries = []; adapter.refresh();
    assert.equal(adapter.status().compatible, false);
    assert.match(adapter.status().reason, /无法还原/);
    Object.defineProperty(entry, 'component', { writable: true });
    adapter.refresh();
    assert.equal(entry.component, later);
    assert.equal(adapter.status().wrapped, 0);
    assert.equal(adapter.status().compatible, true);
  } finally { adapter.dispose(); }
});

test('临时不兼容插槽移除后重新适配，面板状态同步恢复且卸载还原', () => {
  const original = () => 'native';
  const entry = { component: original };
  let entries = [entry, Object.freeze({ component: () => 'locked' })];
  const adapter = wrapEntries({ entries: () => entries }, 'conversation.chat.node', component => () => 'light:' + component());
  assert.equal(adapter.status().compatible, false);
  assert.equal(entry.component(), 'native', '首次失败应还原已包装的成员');
  entries = [entry]; adapter.refresh();
  assert.equal(entry.component(), 'light:native');
  assert.equal(adapter.status().compatible, true, '接口恢复后不能继续报告不兼容');
  assert.equal(adapter.status().reason, null);
  adapter.dispose();
  assert.equal(entry.component, original);
});

test('渲染适配卸载后，迟到的刷新不会重新包装聊天组件', () => {
  const original = () => 'native';
  const entry = { component: original };
  const adapter = wrapEntries({ entries: () => [entry] }, 'conversation.chat.node', component => () => component());
  assert.notEqual(entry.component, original);
  adapter.dispose(); adapter.refresh();
  assert.equal(entry.component, original, '卸载后的旧回调不能重新挂载适配');
  assert.equal(adapter.status().wrapped, 0);
});

test('部分插槽在运行中被冻结，回退和卸载仍恢复其它可写插槽', () => {
  for (const action of ['refresh', 'dispose']) {
    const native = () => 'native';
    const locked = { component: native }; const writable = { component: native };
    const entries = [locked, writable];
    const adapter = wrapEntries({ entries: () => entries }, 'conversation.chat.node', component => () => component());
    Object.freeze(locked);
    if (action === 'refresh') entries.push(Object.freeze({ component: native }));
    assert.doesNotThrow(() => adapter[action](), action + '不能因一个冻结成员中断全部恢复');
    assert.equal(writable.component, native, '仍可恢复的成员必须恢复');
    assert.equal(adapter.status().compatible, false);
    assert.match(adapter.status().reason, /无法还原/);
    assert.doesNotThrow(() => adapter.dispose());
  }
});

test('刷新成功不能抹掉尚未恢复的插槽告警，恢复后才清除', () => {
  const native = () => 'native';
  const entry = { component: native };
  const entries = [entry];
  const adapter = wrapEntries({ entries: () => entries }, 'conversation.chat.node', component => () => component());
  Object.defineProperty(entry, 'component', { writable: false });
  entries.push(Object.freeze({ component: native }));
  adapter.refresh();
  assert.equal(adapter.status().compatible, false);
  assert.match(adapter.status().reason, /无法还原/);
  entries.pop(); adapter.refresh();
  assert.equal(adapter.status().compatible, false, '还有未还原成员时必须保留告警');
  assert.match(adapter.status().reason, /无法还原/);
  Object.defineProperty(entry, 'component', { writable: true });
  adapter.refresh();
  assert.equal(adapter.status().compatible, true);
  assert.equal(adapter.status().reason, null);
  assert.equal(adapter.status().wrapped, 1);
  adapter.dispose();
  assert.equal(entry.component, native);
});
