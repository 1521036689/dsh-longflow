import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { apply } from '../host.js';

const ROOT = process.env.DSH_RC2_TEST_ROOT;
const EXPECTED = process.env.DSH_HOST_VERSION || '0.3.0-rc.2';
const rc2 = { skip: !ROOT && '未设置 DSH_RC2_TEST_ROOT，跳过官方 RC 集成测试' };

test('RC 宿主(' + EXPECTED + ')启用首屏预算、保留用户偏好并明确回退原生目录', rc2, async () => {
  const require = createRequire(path.join(ROOT, 'package.json'));
  for (const name of ['dsh-session-projection', 'dsh-session-data', 'dsh-session-turn-outline', 'dsh-api-session-controller', 'dsh-client-ui-chat']) {
    const pkg = JSON.parse(await fs.readFile(require.resolve('@deepseek-ai/' + name + '/package.json'), 'utf8'));
    assert.equal(pkg.version, EXPECTED, '必须使用真实目标版本');
  }
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')));
  const { SessionDataService } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-data')));
  const { SessionProjectionRegistry } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-projection')));
  const outline = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-turn-outline')));
  const context = new Context();
  let registry; let data; let registration;
  const owner = context.plugin(async ctx => {
    data = new SessionDataService(ctx);
    registry = new SessionProjectionRegistry(ctx);
    await outline.apply(ctx);
    registration = registry.viewCells.get('turnOutline');
  });
  await owner;
  assert.ok(registration, '必须使用已登记原生 turnOutline 的真实宿主服务');
  assert.equal(registry.registrations, undefined);
  assert.equal(registry.buildCell, undefined);
  assert.equal(registry.restore, undefined);
  const acquire = registry.acquire; const register = data.register;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qz-rc2-'));
  const savedArgv = process.argv[1];
  let dispose;
  const routes = new Map(); const events = new Map(); const seen = [];
  const web = { async *follow(request, signal) { seen.push([request, signal]); yield { type: 'snapshot', hasMore: true }; yield { type: 'event', seq: 71 }; } };
  const native = web.follow;
  const ctx = {
    get(name) { return name === 'sessionController' ? { webController: web } : name === 'sessionProjections' ? registry : undefined; },
    on(name, fn) { events.set(name, fn); return () => events.delete(name); },
    webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } },
  };
  try {
    await fs.mkdir(path.join(root, 'qingzhou'));
    const file = path.join(root, 'qingzhou/settings.json');
    const settings = JSON.stringify({ snapshotEnabled: false, initialMessages: 24, overscan: 350 });
    await fs.writeFile(file, settings);
    process.argv[1] = path.join(ROOT, 'lib/bin.js');
    dispose = await apply(ctx, { home: root, snapshotRoot: path.join(root, 'snapshots') });
    let state;
    await routes.get('/plugins/dsh-longflow/panel')({ method: 'GET' }, { writeHead() {}, end(value) { state = JSON.parse(value); } });
    assert.equal(state.performance.hostVersion, EXPECTED);
    assert.equal(state.performance.opening.active, true);
    assert.equal(state.performance.outline.active, false);
    assert.match(state.performance.outline.reason, /版本|原生|sessionData/);
    assert.equal(state.settings.overscan, 350);
    assert.equal(state.settings.initialMessages, 24);
    assert.equal(registry.acquire, acquire, 'RC2 投影登记必须保留原生实现');
    assert.equal(data.register, register, 'RC2 sessionData 登记必须保留原生实现');
    assert.equal(registry.viewCells.get('turnOutline'), registration);
    const request = { address: { kind: 'session', sessionId: 'fixture' }, activate: true, assistantStream: true, maxMessages: 50, turnWindow: { minMessages: 50, minTurns: 2 } };
    const saved = structuredClone(request); const signal = new AbortController().signal;
    assert.deepEqual(await Array.fromAsync(web.follow(request, signal)), [{ type: 'snapshot', hasMore: true }, { type: 'event', seq: 71 }]);
    assert.equal(seen[0][0].maxMessages, 24);
    assert.deepEqual(seen[0][0].turnWindow, { minMessages: 24, minTurns: 2 });
    assert.equal(seen[0][1], signal);
    assert.deepEqual(request, saved);
    await Array.fromAsync(web.follow({ ...request, activate: false }, signal));
    assert.equal(seen.at(-1)[0].maxMessages, 50);
    assert.equal(await fs.readFile(file, 'utf8'), settings, '启动不得改写用户设置');
    const stale = web.follow;
    await dispose(); dispose = undefined;
    assert.equal(web.follow, native);
    await Array.fromAsync(stale.call(web, request, signal));
    assert.equal(seen.at(-1)[0], request, '卸载后残留包装必须透传');
    assert.equal(routes.size, 0); assert.equal(events.size, 0);
    assert.equal(registry.acquire, acquire);
    assert.equal(data.register, register);
  } finally {
    await dispose?.(); process.argv[1] = savedArgv;
    await owner.dispose(); await context.fiber.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});
