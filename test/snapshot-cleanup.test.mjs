import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createSnapshotManager, snapshotProcessBoundary } from '../src/snapshots.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const taskRoot = path.resolve(process.env.DSH_TEST_TEMP ?? 'temp/snapshot-tests');
async function fixture(options = {}) {
  await fs.mkdir(taskRoot, { recursive: true });
  const root = await fs.mkdtemp(path.join(taskRoot, 'snapshot-test-'));
  const now = Date.now() + 3 * 86400000;
  const active = new Set();
  const manager = createSnapshotManager({ roots: () => [root], activePaths: () => active, now: () => now,
    processBoundary: async () => now - 86400000, ...options });
  const make = async (name = 'dsh-workspace-changes-ABC123') => { const file = path.join(root, name); await fs.mkdir(file); await fs.writeFile(path.join(file, 'capture.txt'), '快照测试'); return file; };
  return { root, manager, active, make, async close() { await manager.dispose(); await fs.rm(root, { recursive: true }); } };
}

test('历史列表仅枚举DSH快照，默认不删除，返回容量和不可伪造的选择ID', async () => {
  const f = await fixture();
  try {
    const candidate = await f.make(); await f.make('other-data');
    const preview = await f.manager.preview();
    assert.equal(preview.items.length, 1); assert.equal(preview.items[0].eligible, true);
    assert.ok(preview.items[0].bytes > 0); assert.ok(preview.items[0].id); assert.ok(preview.token);
    assert.equal(await fs.readFile(path.join(candidate, 'capture.txt'), 'utf8'), '快照测试');
  } finally { await f.close(); }
});

test('只有明确确认且列入同一预览的选择可以清理，重复提交不能再次执行', async () => {
  const f = await fixture();
  try {
    const candidate = await f.make(); const other = await f.make('dsh-workspace-changes-DEF456');
    const preview = await f.manager.preview(); const row = preview.items.find(item => item.name.endsWith('ABC123'));
    assert.throws(() => f.manager.startCleanup({ token: preview.token, ids: [row.id] }), /确认/);
    assert.throws(() => f.manager.startCleanup({ token: preview.token, ids: ['../other-data'], confirm: true }), /选择/);
    f.manager.startCleanup({ token: preview.token, ids: [row.id], confirm: true }); await f.manager.settled();
    assert.equal(f.manager.status().results[0].deleted, true);
    await assert.rejects(fs.stat(candidate), { code: 'ENOENT' }); assert.ok(await fs.stat(other));
    assert.throws(() => f.manager.startCleanup({ token: preview.token, ids: [row.id], confirm: true }), /预览|失效/);
  } finally { await f.close(); }
});

test('活跃、较新、不可确认进程边界与备份快照都不可清理', async () => {
  const f = await fixture();
  try {
    const first = await f.make(); f.active.add(first);
    const second = await f.make('dsh-workspace-changes-DEF456'); await fs.mkdir(path.join(second, 'backup'));
    const preview = await f.manager.preview(); assert.ok(preview.items.every(item => !item.eligible));
    assert.match(preview.items.map(item => item.reason).join(' '), /使用|备份/);
  } finally { await f.close(); }
  const recent = await fixture({ now: () => Date.now(), processBoundary: async () => Date.now() - 1000 });
  try { await recent.make(); assert.equal((await recent.manager.preview()).items[0].eligible, false); } finally { await recent.close(); }
  const unknown = await fixture({ processBoundary: async () => null });
  try { await unknown.make(); assert.equal((await unknown.manager.preview()).items[0].eligible, false); } finally { await unknown.close(); }
});

test('预览后文件变化或根设置改变时拒绝删除并报告逐项原因', async () => {
  const f = await fixture();
  try {
    const candidate = await f.make(); const preview = await f.manager.preview();
    await fs.writeFile(path.join(candidate, 'new-file'), '新内容');
    f.manager.startCleanup({ token: preview.token, ids: [preview.items[0].id], confirm: true }); await f.manager.settled();
    assert.equal(f.manager.status().results[0].deleted, false); assert.match(f.manager.status().results[0].error, /变化/);
    assert.ok(await fs.stat(candidate));
  } finally { await f.close(); }
});

test('链接及只读备份不会被递归清理', async () => {
  const f = await fixture();
  try {
    const candidate = await f.make(); const backup = path.join(candidate, 'saved.bak');
    await fs.writeFile(backup, '保留'); await fs.chmod(backup, 0o444);
    try { const preview = await f.manager.preview(); assert.equal(preview.items[0].eligible, false); assert.match(preview.items[0].reason, /备份|只读/); }
    finally { await fs.chmod(backup, 0o644); }
  } finally { await f.close(); }
});

test('目录链接和目录内的junction都受保护，链接目标保持可读', async () => {
  const f = await fixture();
  try {
    const target = path.join(f.root, 'original-data'); await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'keep.txt'), '链接目标');
    await fs.symlink(target, path.join(f.root, 'dsh-workspace-changes-LNK123'), 'junction');
    const candidate = await f.make(); await fs.symlink(target, path.join(candidate, 'linked'), 'junction');
    const preview = await f.manager.preview();
    assert.equal(preview.items.length, 2);
    assert.ok(preview.items.every(row => !row.eligible && /链接/.test(row.reason)));
    assert.throws(() => f.manager.startCleanup({ token: preview.token, ids: preview.items.map(row => row.id), confirm: true }), /受保护/);
    assert.equal(await fs.readFile(path.join(target, 'keep.txt'), 'utf8'), '链接目标');
  } finally { await f.close(); }
});

test('预览后根目录设置变化，旧选择不再获准删除', async () => {
  let currentRoot; const f = await fixture({ roots: () => [currentRoot] }); currentRoot = f.root;
  try {
    const candidate = await f.make(); const preview = await f.manager.preview();
    currentRoot = path.join(f.root, 'new-root');
    f.manager.startCleanup({ token: preview.token, ids: [preview.items[0].id], confirm: true }); await f.manager.settled();
    assert.equal(f.manager.status().results[0].deleted, false);
    assert.match(f.manager.status().results[0].error, /目录设置已变化/); assert.ok(await fs.stat(candidate));
  } finally { await f.close(); }
});

test('过期预览和卸载后的清理请求不会删除数据', async () => {
  let current = Date.now() + 3 * 86400000;
  const f = await fixture({ now: () => current });
  try {
    const candidate = await f.make(); const preview = await f.manager.preview(); current += 5 * 60000;
    assert.throws(() => f.manager.startCleanup({ token: preview.token, ids: [preview.items[0].id], confirm: true }), /失效/);
    await f.manager.dispose(); await assert.rejects(f.manager.preview(), /卸载/);
    assert.throws(() => f.manager.startCleanup({ token: preview.token, ids: [preview.items[0].id], confirm: true }), /卸载/);
    assert.ok(await fs.stat(candidate));
  } finally { await f.close(); }
});

test('Windows进程边界保留反斜杠路径匹配，兼容CLI宿主', { skip: process.platform !== 'win32' }, async () => {
  const execute = promisify(execFile);
  const boundary = await snapshotProcessBoundary({ executeProcess: async (command, args, options) => {
    const script = args.at(-1);
    const setup = String.raw`function Get-CimInstance { [pscustomobject]@{ Name='node.exe'; ProcessId=${process.pid}; CommandLine='C:\Tools\node_modules\@deepseek-ai\dsh\bin\cli.js'; CreationDate=[datetime]'2026-01-02T03:04:05Z' } }; `;
    return execute(command, [...args.slice(0, -1), setup + script], options);
  } });
  assert.equal(boundary, Date.parse('2026-01-02T03:04:05Z'));
});
