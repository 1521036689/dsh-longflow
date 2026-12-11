import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { scanDirectory, installSnapshotRouter, wrapEntries, isLiveNode } from '../src/core.js';

test('容量扫描保留文件并报告缺失目录', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qingzhou-test-'));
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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qingzhou-scan-'));
  try {
    await fs.mkdir(path.join(root, 'real'));
    await fs.writeFile(path.join(root, 'real/a'), 'hello');
    await fs.symlink(path.join(root, 'real'), path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = await scanDirectory(root);
    assert.equal(result.bytes, 5);
    assert.equal(result.skippedLinks, 1);
    assert.equal((await scanDirectory(root, { maxEntries: 1 })).truncated, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('只路由工作区快照且卸载后恢复', async () => {
  const calls = [];
  const original = async (...args) => { calls.push(args); return args[0] + '123'; };
  const fake = { mkdtemp: original };
  const target = path.resolve('D:/dsh-qingzhou-data/snapshots');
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
