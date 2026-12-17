import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { apply, validateSettings } from '../host.js';

async function fixture(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qz-settings-'));
  const home = path.join(root, 'home');
  const target = path.join(root, 'default');
  const file = path.join(home, 'qingzhou/settings.json');
  const handlers = new Map();
  let dispose;
  const start = async () => {
    dispose = await apply({ webServer: { register({ path: route, handler }) { handlers.set(route, handler); return () => handlers.delete(route); } } }, { home, snapshotRoot: target });
  };
  const stop = () => { const pending = dispose?.(); dispose = undefined; return pending; };
  const send = async (route, body, chunks) => {
    const req = Readable.from(chunks ?? (body === undefined ? [] : [JSON.stringify(body)]));
    req.method = body === undefined ? 'GET' : 'POST';
    req.headers = { 'content-type': 'application/json', 'x-longflow': '1' };
    let status; let result;
    await handlers.get('/plugins/dsh-longflow' + route)(req, { writeHead(code) { status = code; }, end(value) { result = JSON.parse(value); } });
    return { status, result };
  };
  try { await start(); await run({ root, home, target, file, send, stop, start }); }
  finally { stop(); await fs.rm(root, { recursive: true, force: true }); }
}

test('自定义目录只接受绝对路径，空值回到默认，旧设置兼容', () => {
  const directory = path.join(os.tmpdir(), '新快照 with spaces');
  assert.equal(validateSettings({ snapshotDirectory: '  ' + directory + '  ' }).snapshotDirectory, directory);
  assert.equal(validateSettings({ snapshotDirectory: ' ' }).snapshotDirectory, '');
  assert.deepEqual(validateSettings({ enabled: false }), { enabled: false });
  for (const value of ['relative/path', '../other', 'D:relative', '\0bad', 42, null, 'x'.repeat(1025)]) {
    assert.throws(() => validateSettings({ snapshotDirectory: value }), /目录|路径/);
  }
  if (process.platform === 'win32') {
    for (const value of ['\\root-relative', 'D:/bad*path', 'D:/bad:stream', '\\\\?\\D:\\data']) assert.throws(() => validateSettings({ snapshotDirectory: value }), /目录|路径/);
  }
});

test('切换立即影响命名导入，新旧快照保留，重启回读并可恢复默认', async () => fixture(async ({ root, target, file, send, stop, start }) => {
  const old = await mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
  await fs.writeFile(path.join(old, 'keep.txt'), 'old snapshot');
  const custom = path.join(root, '自定义 快照');
  const changed = await send('/settings', { snapshotDirectory: custom });
  assert.equal(changed.status, 200, changed.result.error);
  assert.equal(changed.result.settings.snapshotDirectory, custom);
  assert.equal(changed.result.snapshots.target, custom);
  assert.equal(changed.result.snapshots.defaultTarget, target);
  const next = await mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
  assert.equal(path.dirname(next), custom);
  assert.equal(changed.result.snapshots.routed, 1, '切换不重置运行计数');
  assert.equal(await fs.readFile(path.join(old, 'keep.txt'), 'utf8'), 'old snapshot');
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).snapshotDirectory, custom);
  stop(); await start();
  assert.equal((await send('/panel')).result.snapshots.target, custom);
  assert.equal((await send('/settings', { snapshotDirectory: '' })).result.snapshots.target, target);
  const restored = await mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
  assert.equal(path.dirname(restored), target);
  assert.ok((await fs.stat(next)).isDirectory(), '恢复默认保留自定义目录的快照');
}));

test('不可写目录与设置提交失败保持原文件、原路由并允许重试', async () => fixture(async ({ root, target, file, send }) => {
  assert.equal((await send('/settings', { overscan: 1600 })).status, 200);
  const saved = await fs.readFile(file, 'utf8');
  const invalid = path.join(root, 'not-directory');
  await fs.writeFile(invalid, 'keep');
  assert.equal((await send('/settings', { snapshotDirectory: invalid })).status, 400);
  assert.equal(await fs.readFile(file, 'utf8'), saved);
  const custom = path.join(root, 'custom');
  const open = fs.open; const rename = fs.rename;
  try {
    fs.open = async (...args) => {
      if (path.dirname(String(args[0])) === custom) throw Object.assign(new Error('write denied'), { code: 'EACCES' });
      return open(...args);
    };
    assert.equal((await send('/settings', { snapshotDirectory: custom })).status, 400);
    fs.open = open;
    fs.rename = async (...args) => { if (args[1] === file) throw Object.assign(new Error('settings busy'), { code: 'EBUSY' }); return rename(...args); };
    assert.equal((await send('/settings', { snapshotDirectory: custom })).status, 400);
    assert.equal(await fs.readFile(file, 'utf8'), saved);
    const panel = (await send('/panel')).result;
    assert.equal(panel.snapshots.target, target);
    assert.equal(panel.settings.overscan, 1600);
    const actual = await mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
    assert.equal(path.dirname(actual), target);
  } finally { fs.open = open; fs.rename = rename; }
  assert.equal((await send('/settings', { snapshotDirectory: custom })).status, 200);
  assert.equal((await fs.readdir(custom)).length, 0, '写入探测不留下文件');
}));

test('请求分块恰好切开中文 UTF-8 时，保存路径逐字节不变', async () => fixture(async ({ root, file, send }) => {
  const custom = path.join(root, '长流目录');
  const body = Buffer.from(JSON.stringify({ snapshotDirectory: custom }));
  const split = body.indexOf(Buffer.from('轻')) + 1;
  const saved = await send('/settings', {}, [body.subarray(0, split), body.subarray(split)]);
  assert.equal(saved.status, 200, saved.result.error);
  assert.equal(saved.result.settings.snapshotDirectory, custom);
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).snapshotDirectory, custom);
}));

test('路径切换丢弃旧容量缓存与进行中的旧扫描结果', async () => fixture(async ({ root, home, send }) => {
  await fs.mkdir(path.join(home, 'sessions'), { recursive: true });
  const settle = async () => {
    for (let i = 0; i < 200; i++) { const panel = (await send('/panel')).result; if (!panel.scanning) return panel; await new Promise(resolve => setTimeout(resolve, 5)); }
    throw new Error('扫描未结束');
  };
  await send('/scan', {});
  assert.ok((await settle()).scan);
  const custom = path.join(root, 'next');
  const changed = await send('/settings', { snapshotDirectory: custom });
  assert.equal(changed.status, 200, changed.result.error);
  assert.equal(changed.result.scan, null, '目标改变后不可显示旧目标容量');
  const original = fs.lstat; let release; let entered;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  try {
    fs.lstat = async (...args) => { if (args[0] === path.join(home, 'sessions')) { entered(); await gate; } return original(...args); };
    await send('/scan', {}); await waiting;
    assert.equal((await send('/settings', { snapshotDirectory: path.join(root, 'newest') })).status, 200);
    release();
    assert.equal((await settle()).scan, null, '旧扫描迟到不能覆盖新目标状态');
  } finally { release(); fs.lstat = original; }
  await send('/scan', {});
  const current = await settle();
  assert.equal(current.scan.categories.find(row => row.id === 'snapshots').path, path.join(root, 'newest'));
}));

test('启用失败不写入成功设置，准备目录时卸载不提交或重挂载', async () => fixture(async ({ root, target, file, send, stop, start }) => {
  assert.equal((await send('/settings', { snapshotEnabled: false })).status, 200);
  const saved = await fs.readFile(file, 'utf8');
  const originalAccess = fs.access; const nativeMkdtemp = fs.mkdtemp;
  let release; let entered; let pending;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  try {
    fs.access = async (...args) => { if (args[0] === target) throw Object.assign(new Error('directory denied'), { code: 'EACCES' }); return originalAccess(...args); };
    const failed = await send('/settings', { snapshotEnabled: true });
    assert.equal(failed.status, 400, '不可写不能返回成功并保存 enabled=true');
    assert.equal((await send('/panel')).result.settings.snapshotEnabled, false);
    assert.equal(await fs.readFile(file, 'utf8'), saved);
    const custom = path.join(root, 'pending');
    fs.access = async (...args) => { if (args[0] === custom) { entered(); await gate; } return originalAccess(...args); };
    pending = send('/settings', { snapshotEnabled: true, snapshotDirectory: custom });
    await waiting; stop(); release();
    assert.equal((await pending).status, 400);
    assert.equal(fs.mkdtemp, nativeMkdtemp);
    assert.equal(await fs.readFile(file, 'utf8'), saved);
  } finally { release(); await pending; fs.access = originalAccess; }
  await start();
  assert.equal((await send('/panel')).result.settings.snapshotEnabled, false);
}));

test('临时设置文件写入期间卸载，在原子提交前中止保存', async () => fixture(async ({ root, file, send, stop }) => {
  await send('/settings', { snapshotEnabled: false });
  const saved = await fs.readFile(file, 'utf8');
  const writeFile = fs.writeFile;
  let release; let entered; let pending;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  try {
    fs.writeFile = async (...args) => { if (String(args[0]).startsWith(file + '.') && String(args[0]).endsWith('.new')) { entered(); await gate; } return writeFile(...args); };
    pending = send('/settings', { snapshotDirectory: path.join(root, 'pending-save') });
    await waiting; stop(); release();
    assert.equal((await pending).status, 400);
    assert.equal(await fs.readFile(file, 'utf8'), saved, '卸载不能把未提交的新设置写入配置');
    assert.equal((await fs.readdir(path.dirname(file))).filter(name => name.endsWith('.new')).length, 0);
  } finally { release(); await pending; fs.writeFile = writeFile; }
}));

test('原子替换进行中卸载等待保存收尾，新实例保存不被旧请求覆盖', async () => fixture(async ({ file, send, stop, start }) => {
  await send('/settings', { snapshotEnabled: false, overscan: 350 });
  const rename = fs.rename;
  let release; let entered; let pending; let stopping;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  try {
    fs.rename = async (...args) => {
      if (args[1] === file) { entered(); await gate; }
      return rename(...args);
    };
    pending = send('/settings', { manualFold: false });
    await waiting;
    let stopped = false;
    stopping = Promise.resolve(stop()).then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(stopped, false, '卸载完成前必须等无法取消的原子替换收尾');
    release();
    await stopping;
    assert.equal((await pending).status, 400, '已卸载的请求不能声称当前实例保存成功');
    assert.equal((await fs.readdir(path.dirname(file))).some(name => name.endsWith('.new')), false);
    await start();
    assert.equal((await send('/panel')).result.settings.manualFold, false, '新实例按已完成的磁盘提交回读');
    assert.equal((await send('/settings', { manualFold: true, fastOutline: false })).status, 200);
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(saved.manualFold, true);
    assert.equal(saved.fastOutline, false);
    assert.equal(saved.overscan, 350);
  } finally { release(); await pending; await stopping; fs.rename = rename; }
}));

test('快照接口锁定时拒绝启用，不提交磁盘或内存设置', async () => fixture(async ({ root, file, send }) => {
  await send('/settings', { snapshotEnabled: false });
  const saved = await fs.readFile(file, 'utf8');
  const descriptor = Object.getOwnPropertyDescriptor(fs, 'mkdtemp');
  try {
    Object.defineProperty(fs, 'mkdtemp', { ...descriptor, writable: false });
    assert.equal((await send('/settings', { snapshotEnabled: true, snapshotDirectory: path.join(root, 'locked') })).status, 400);
    assert.equal(await fs.readFile(file, 'utf8'), saved);
    const panel = (await send('/panel')).result;
    assert.equal(panel.settings.snapshotEnabled, false);
    assert.equal(panel.settings.snapshotDirectory, '');
    assert.equal(panel.snapshots.active, false);
  } finally { Object.defineProperty(fs, 'mkdtemp', descriptor); }
}));

test('路由准备期透传原位置，保存失败卸载候选包装不提前生效', async () => fixture(async ({ root, file, send }) => {
  await send('/settings', { snapshotEnabled: false });
  const saved = await fs.readFile(file, 'utf8');
  const originalWrite = fs.writeFile; const nativeMkdtemp = fs.mkdtemp;
  let release; let entered; let pending;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  try {
    fs.writeFile = async (...args) => {
      if (String(args[0]).startsWith(file + '.') && String(args[0]).endsWith('.new')) { entered(); await gate; throw new Error('write busy'); }
      return originalWrite(...args);
    };
    pending = send('/settings', { snapshotEnabled: true, snapshotDirectory: path.join(root, 'candidate') });
    await waiting;
    const before = await mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
    assert.equal(path.dirname(before), os.tmpdir(), '设置未提交时必须透传');
    await fs.rm(before, { recursive: true });
    release(); assert.equal((await pending).status, 400);
    assert.equal(fs.mkdtemp, nativeMkdtemp, '失败后撤销候选包装');
    assert.equal(await fs.readFile(file, 'utf8'), saved);
  } finally { release(); await pending; fs.writeFile = originalWrite; }
}));

test('快照目录重叠时每个文件只归入一个容量分类，目录不被修改', async t => {
  const cases = ['same-root', 'snapshot-child', 'snapshot-parent', 'near-prefix'];
  if (process.platform === 'win32') cases.push('same-root-case');
  for (const kind of cases) await t.test(kind, async () => fixture(async ({ home, file, send }) => {
    const sessions = path.join(home, 'sessions');
    const attachments = path.join(home, 'attachments');
    const nested = path.join(attachments, 'snaps');
    await fs.mkdir(sessions, { recursive: true });
    await fs.mkdir(nested, { recursive: true });
    const originalFiles = [[path.join(sessions, 'history'), 100], [path.join(attachments, 'image'), 200], [path.join(nested, 'snapshot'), 50]];
    for (const [name, bytes] of originalFiles) await fs.writeFile(name, Buffer.alloc(bytes, 7));
    const target = kind === 'snapshot-child' ? nested : kind === 'snapshot-parent' ? home
      : kind === 'near-prefix' ? attachments + '-copy' : kind === 'same-root-case' ? attachments.toUpperCase() : attachments;
    if (kind === 'near-prefix') { await fs.mkdir(target); await fs.writeFile(path.join(target, 'snapshot'), Buffer.alloc(30, 8)); }
    const saved = await send('/settings', { snapshotDirectory: target, overscan: 350 });
    assert.equal(saved.status, 200, saved.result.error);
    await send('/scan', {});
    let panel;
    for (let i = 0; i < 200; i++) {
      panel = (await send('/panel')).result;
      if (!panel.scanning) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(panel.scanning, false, '隔离扫描必须结束');
    const expected = 350 + (kind === 'snapshot-parent' ? (await fs.stat(file)).size : kind === 'near-prefix' ? 30 : 0);
    assert.equal(panel.scan.categories.reduce((sum, row) => sum + row.bytes, 0), expected, '分类求和不能重复计算重叠文件');
    const byId = Object.fromEntries(panel.scan.categories.map(row => [row.id, row]));
    if (kind === 'same-root' || kind === 'same-root-case') {
      assert.equal(byId.attachments.bytes, 0);
      assert.equal(byId.attachments.includedIn, '新工作区快照', '同根分类说明已计入其它分类，不能伪装成空目录');
      assert.equal(byId.snapshots.bytes, 250);
    } else if (kind === 'snapshot-child') {
      assert.equal(byId.attachments.bytes, 200); assert.equal(byId.snapshots.bytes, 50);
      assert.equal(byId.attachments.excludedDirectories, 1);
    } else if (kind === 'snapshot-parent') {
      assert.equal(byId.sessions.bytes, 100); assert.equal(byId.attachments.bytes, 250);
      assert.equal(byId.snapshots.bytes, (await fs.stat(file)).size);
    } else { assert.equal(byId.attachments.bytes, 250); assert.equal(byId.snapshots.bytes, 30); }
    assert.equal(panel.settings.overscan, 350);
    for (const [name, bytes] of originalFiles) assert.deepEqual(await fs.readFile(name), Buffer.alloc(bytes, 7));
    assert.ok(panel.scan.categories.every(row => !row.truncated && !row.errors));
  }));
});
