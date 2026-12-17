import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { apply } from '../host.js';

test('重命名失败后可以重试保存，遗留的旧临时文件不阻塞新请求', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lf-save-'));
  const stateFile = path.join(root, 'longflow/settings.json');
  await fs.mkdir(path.dirname(stateFile), { recursive: true });
  await fs.writeFile(stateFile, JSON.stringify({ snapshotEnabled: false }));
  const handlers = new Map();
  const originalRename = fs.rename;
  let failed = false; let dispose;
  try {
    dispose = await apply({ webServer: { register({ path: route, handler }) { handlers.set(route, handler); return () => handlers.delete(route); } } }, { home: root });
    const send = async () => {
      const req = Readable.from([JSON.stringify({ enabled: false })]);
      req.method = 'POST'; req.headers = { 'content-type': 'application/json', 'x-longflow': '1' };
      let status;
      await handlers.get('/plugins/dsh-longflow/settings')(req, { writeHead(code) { status = code; }, end() {} });
      return status;
    };
    fs.rename = async (...args) => {
      if (args[1] === stateFile && !failed) { failed = true; throw Object.assign(new Error('temporary busy'), { code: 'EBUSY' }); }
      return originalRename(...args);
    };
    assert.equal(await send(), 400);
    assert.equal(await send(), 200, '保存失败后应能直接重试');
    assert.equal((await fs.readdir(path.dirname(stateFile))).filter(name => name.endsWith('.new')).length, 0);
    await fs.writeFile(stateFile + '.new', 'stale');
    assert.equal(await send(), 200, '旧版本崩溃遗留文件不能阻塞后续保存');
    assert.equal(await fs.readFile(stateFile + '.new', 'utf8'), 'stale');
  } finally {
    dispose?.(); fs.rename = originalRename;
    await fs.rm(root, { recursive: true, force: true });
  }
});
