import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture as createOutlineFixture } from './outline-fixture.mjs';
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

test('启动中途注册路由失败时撤回全局快照包装、已挂路由和服务监听', async t => {
  for (const failAt of [1, 2, 3]) await t.test('route-' + failAt, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qz-startup-fail-'));
    const original = fs.mkdtemp; const routes = new Map(); const listeners = new Map();
    let registrations = 0; let dispose;
    const failure = new Error('route registration failed');
    try {
      await assert.rejects(async () => {
        dispose = await apply({
          on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); },
          webServer: { register({ path: route, handler }) {
            if (++registrations === failAt) throw failure;
            routes.set(route, handler); return () => routes.delete(route);
          } },
        }, { home: path.join(root, 'home'), snapshotRoot: path.join(root, 'snapshots') });
      }, error => error === failure);
      assert.deepEqual({ restored: fs.mkdtemp === original, routes: routes.size, listeners: listeners.size },
        { restored: true, routes: 0, listeners: 0 }, '激活失败不能留下改变其它插件行为的半启用状态');
    } finally {
      dispose?.(); fs.mkdtemp = original; syncBuiltinESMExports();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

test('服务切换时旧性能接口被锁定，清理失败保留新服务原生且不从微任务抛出',
  { skip: !process.env.DSH_TEST_ROOT && '未设置 DSH_TEST_ROOT，跳过真实宿主集成测试' }, async t => {
  const hostRoot = process.env.DSH_TEST_ROOT;
  const makeRegistry = createOutlineFixture;
  for (const locked of ['none', 'buildCell', 'restore', 'follow']) await t.test(locked, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qz-service-swap-'));
    const home = path.join(root, 'home');
    await fs.mkdir(path.join(home, 'qingzhou'), { recursive: true });
    await fs.writeFile(path.join(home, 'qingzhou/settings.json'), JSON.stringify({ snapshotEnabled: false, overscan: 350 }));
    const listeners = new Map(); const routes = new Map();
    const previousArgv = process.argv[1];
    let registryFixture = await makeRegistry(); let registry = registryFixture.registry;
    let web = { async *follow(request) { yield request; } };
    const oldRegistry = registry; const oldWeb = web;
    const oldNative = { buildCell: registry.buildCell, restore: registry.restore, follow: web.follow };
    let dispose;
    try {
      process.argv[1] = path.join(hostRoot, 'package.json');
      dispose = await apply({
        get(name) { return name === 'sessionProjections' ? registry : name === 'sessionController' ? { webController: web } : undefined; },
        on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name); },
        webServer: { register({ path: route, handler }) { routes.set(route, handler); return () => routes.delete(route); } },
      }, { home });
      const panel = async () => {
        let result; await routes.get('/plugins/dsh-qingzhou/panel')({ method: 'GET' },
          { writeHead(code) { assert.equal(code, 200); }, end(value) { result = JSON.parse(value); } });
        return result;
      };
      assert.equal((await panel()).performance.outline.active, true);
      assert.equal((await panel()).performance.opening.active, true);
      if (locked !== 'none') Object.defineProperty(locked === 'follow' ? oldWeb : oldRegistry, locked, { configurable: false, writable: false });
      registryFixture = await makeRegistry(); registry = registryFixture.registry; web = { async *follow(request) { yield request; } };
      const nextNative = { buildCell: registry.buildCell, restore: registry.restore, follow: web.follow };
      const queued = []; const originalQueue = globalThis.queueMicrotask;
      try {
        globalThis.queueMicrotask = fn => queued.push(fn);
        listeners.get('internal/service')('sessionProjections');
      } finally { globalThis.queueMicrotask = originalQueue; }
      assert.equal(queued.length, 1);
      assert.doesNotThrow(queued[0], '旧接口清理失败不能变成进程顶层异常');
      const state = await panel();
      assert.equal(state.settings.overscan, 350);
      const outlineFailed = locked === 'buildCell' || locked === 'restore';
      assert.equal(state.performance.outline.active, !outlineFailed);
      assert.equal(state.performance.opening.active, locked !== 'follow');
      if (outlineFailed) {
        assert.match(state.performance.outline.reason, /旧接口.*原生/);
        assert.equal(registry.buildCell, nextNative.buildCell); assert.equal(registry.restore, nextNative.restore);
      }
      if (locked === 'follow') { assert.match(state.performance.opening.reason, /旧接口.*原生/); assert.equal(web.follow, nextNative.follow); }
      assert.deepEqual((await panel()).performance, state.performance, '读取面板不能反复重试已失败的清理');
      const definition = oldRegistry.registrations.get('turnOutline').def;
      const header = { version: 4, id: 'qingzhou-swap', createdAt: 0, isSeeded: false };
      assert.deepEqual(oldRegistry.buildCell(definition, header, 0, []), oldNative.buildCell.call(oldRegistry, definition, header, 0, []));
      assert.deepEqual(await Array.fromAsync(oldWeb.follow({ maxMessages: 500 })), [{ maxMessages: 500 }]);
      registryFixture = await makeRegistry(); registry = registryFixture.registry; web = { async *follow(request) { yield request; } };
      const recoveredNative = { buildCell: registry.buildCell, restore: registry.restore, follow: web.follow };
      const recovered = (await panel()).performance;
      assert.equal(recovered.outline.active, true); assert.equal(recovered.opening.active, true);
      assert.equal(recovered.outline.reason, null); assert.equal(recovered.opening.reason, null);
      await dispose(); dispose = undefined;
      assert.equal(registry.buildCell, recoveredNative.buildCell); assert.equal(registry.restore, recoveredNative.restore); assert.equal(web.follow, recoveredNative.follow);
      assert.equal(routes.size, 0); assert.equal(listeners.size, 0);
    } finally {
      await dispose?.(); process.argv[1] = previousArgv;
      await registryFixture.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
