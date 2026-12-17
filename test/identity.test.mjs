import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply, allowWrite, name as hostName, VERSION } from '../host.js';
import { diagnosticReport } from '../src/diagnostics.js';

test('包、宿主与诊断统一使用长流 1.1.7 身份', async () => {
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.name, 'dsh-longflow');
  assert.equal(pkg.version, '1.1.7');
  assert.equal(pkg.homepage, 'https://github.com/1521036689/dsh-longflow#readme');
  assert.equal(pkg.repository.url, 'git+https://github.com/1521036689/dsh-longflow.git');
  assert.equal(pkg.bugs.url, 'https://github.com/1521036689/dsh-longflow/issues');
  assert.ok(pkg.keywords.includes('longflow'));
  assert.equal(hostName, 'dsh-longflow');
  assert.equal(VERSION, '1.1.7');
  assert.equal(diagnosticReport({}, {}, null).plugin, 'dsh-longflow');
});

test('Cordis bundle 和前置服务使用长流注册 ID', async () => {
  const patch = await fs.readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(patch, /id: dsh-longflow-outline-provenance/);
  assert.match(patch, /id: dsh-longflow\n      name: dsh-longflow/);
  assert.match(patch, /longflowOutlineProvenance/);
});

test('新路由仍读写旧设置目录，并能列出旧快照目录中的内容', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'longflow-identity-'));
  const home = path.join(root, 'home');
  const settingsFile = path.join(home, 'qingzhou', 'settings.json');
  const snapshotRoot = path.join(root, 'DSH-Qingzhou', 'snapshots');
  const oldSnapshot = path.join(snapshotRoot, 'dsh-workspace-changes-abc123');
  const routes = new Map();
  let dispose;
  const send = async (suffix, method = 'GET', body) => {
    const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    req.method = method;
    req.headers = { host: '127.0.0.1:4500', origin: 'http://127.0.0.1:4500', 'content-type': 'application/json', 'x-longflow': '1' };
    let status; let result;
    await routes.get('/plugins/dsh-longflow' + suffix)(req, { writeHead(code) { status = code; }, end(value) { result = JSON.parse(value); } });
    return { status, result };
  };
  try {
    await fs.mkdir(path.dirname(settingsFile), { recursive: true });
    await fs.writeFile(settingsFile, JSON.stringify({ enabled: false, snapshotEnabled: false, overscan: 350 }));
    await fs.mkdir(oldSnapshot, { recursive: true });
    await fs.writeFile(path.join(oldSnapshot, 'preserved.txt'), 'old snapshot');
    dispose = await apply({ webServer: { register({ path: route, handler }) { routes.set(route, handler); return () => routes.delete(route); } } }, { home, snapshotRoot });

    assert.ok(routes.has('/plugins/dsh-longflow/panel'));
    assert.ok(routes.has('/plugins/dsh-longflow/snapshots'));
    const panel = await send('/panel');
    assert.equal(panel.status, 200);
    assert.equal(panel.result.settings.enabled, false, '旧设置必须被回读');
    assert.equal(panel.result.snapshots.defaultTarget, snapshotRoot, '默认快照根仍指向保留目录');
    const snapshots = await send('/snapshots');
    assert.equal(snapshots.status, 200);
    assert.ok(snapshots.result.items.some(item => item.name === path.basename(oldSnapshot)), '旧目录中的快照仍应列出');

    const headers = { host: '127.0.0.1:4500', origin: 'http://127.0.0.1:4500', 'content-type': 'application/json', 'x-longflow': '1' };
    assert.equal(allowWrite({ headers }), true);
    const saved = await send('/settings', 'POST', { enabled: true });
    assert.equal(saved.status, 200, saved.result.error);
    assert.equal(JSON.parse(await fs.readFile(settingsFile, 'utf8')).enabled, true, '设置仍写回旧目录');
  } finally {
    await dispose?.();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('安装说明、更新记录与公开素材采用长流身份并保留迁移数据路径', async () => {
  const [readme, changelog, cover, notices] = await Promise.all([
    fs.readFile(new URL('../README.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../assets/cover.svg', import.meta.url), 'utf8'),
    fs.readFile(new URL('../THIRD-PARTY-NOTICES.txt', import.meta.url), 'utf8'),
  ]);
  assert.match(readme, /插件 → 添加插件/);
  assert.match(readme, /desktop.*profile.*Electron.*独占/);
  assert.doesNotMatch(readme, /dsh plugin --profile desktop (?:add|remove)/);
  assert.match(readme, /dsh-longflow-1\.1\.7\.tgz/);
  assert.match(readme, /移除旧的 `dsh-qingzhou`/);
  assert.match(readme, /\.dsh\/qingzhou\/settings\.json/);
  assert.match(readme, /DSH-Qingzhou\/snapshots/);
  assert.doesNotMatch(readme, /github\.com\/1521036689\/dsh-qingzhou/);
  assert.match(changelog, /^## 1\.1\.7/m);
  assert.match(changelog, /## 1\.1\.5/);
  assert.match(cover, /aria-label="长流 Longflow/);
  assert.match(notices, /长流历史目录优化/);
});
