import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { syncBuiltinESMExports } from 'node:module';
import { apply } from '../host.js';

test('真实 Node 内置命名导入被路由，设置持久化、扫描及卸载闭环', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qz-integration-'));
  const target = path.join(root, 'snapshots');
  const home = path.join(root, 'home');
  const handlers = new Map();
  const messages = [];
  const dispose = await apply({ webServer: { register({ path: route, handler }) { handlers.set(route, handler); return () => handlers.delete(route); } }, logger: { info: line => messages.push(line) } }, { home, snapshotRoot: target });
  const send = async (route, method = 'GET', body) => {
    const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    req.method = method;
    req.headers = { host: '127.0.0.1:4500', origin: 'http://127.0.0.1:4500', 'content-type': 'application/json', 'x-qingzhou': '1' };
    let status; let result;
    await handlers.get('/plugins/dsh-qingzhou' + route)(req, { writeHead(code) { status = code; }, end(value) { result = JSON.parse(value); } });
    return { status, result };
  };
  try {
    const actual = await mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
    assert.equal(path.dirname(actual), target);
    assert.equal((await send('/panel')).result.snapshots.routed, 1);
    assert.equal((await send('/settings', 'POST', { enabled: false })).status, 200);
    assert.equal(JSON.parse(await fs.readFile(path.join(home, 'qingzhou/settings.json'), 'utf8')).enabled, false);
    assert.equal((await send('/settings', 'POST', { enabled: true })).status, 200);
    assert.equal((await fs.readdir(path.join(home, 'qingzhou/backup'))).length, 1);
    assert.equal((await send('/settings', 'POST', { snapshotEnabled: false })).result.snapshots.active, false);
    const original = await mkdtemp(path.join(os.tmpdir(), 'dsh-workspace-changes-'));
    assert.equal(path.dirname(original), os.tmpdir());
    await fs.rm(original, { recursive: true });
    assert.equal((await send('/scan', 'POST', {})).status, 202);
    let panel;
    for (let i = 0; i < 100; i++) { panel = (await send('/panel')).result; if (!panel.scanning) break; await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.equal(panel.scan.categories.length, 5);
    assert.equal(messages.length, 1);
  } finally {
    dispose();
    assert.equal(handlers.size, 0);
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('异步启用期间卸载不会在稍后重新挂载快照路由', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qz-dispose-'));
  const home = path.join(root, 'home');
  const target = path.join(root, 'snapshots');
  await fs.mkdir(path.join(home, 'qingzhou'), { recursive: true });
  await fs.writeFile(path.join(home, 'qingzhou/settings.json'), JSON.stringify({ snapshotEnabled: false }));
  const handlers = new Map();
  const originalAccess = fs.access;
  const originalMkdtemp = fs.mkdtemp;
  let entered; let release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let dispose; let pending;
  try {
    dispose = await apply({ webServer: { register({ path: route, handler }) { handlers.set(route, handler); return () => handlers.delete(route); } } }, { home, snapshotRoot: target });
    fs.access = async (...args) => { if (args[0] === target) { entered(); await gate; } return originalAccess(...args); };
    const req = Readable.from([JSON.stringify({ snapshotEnabled: true })]);
    req.method = 'POST'; req.headers = { 'content-type': 'application/json', 'x-qingzhou': '1' };
    pending = handlers.get('/plugins/dsh-qingzhou/settings')(req, { writeHead() {}, end() {} });
    await waiting;
    dispose();
    release();
    await pending;
    assert.equal(handlers.size, 0);
    assert.equal(fs.mkdtemp, originalMkdtemp, '卸载后的异步工作不能重挂全局 mkdtemp');
  } finally {
    release();
    await pending;
    dispose?.();
    fs.access = originalAccess; fs.mkdtemp = originalMkdtemp; syncBuiltinESMExports();
    await fs.rm(root, { recursive: true, force: true });
  }
});
