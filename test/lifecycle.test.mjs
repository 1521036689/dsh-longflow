import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { installSnapshotRouter } from '../src/core.js';

test('叠加路由乱序卸载后，失活包装始终透传原始位置', async () => {
  const original = async value => value;
  const api = { mkdtemp: original };
  const first = installSnapshotRouter({ fs: api, tempRoot: 'C:/Temp', target: 'D:/first', sync() {} });
  const second = installSnapshotRouter({ fs: api, tempRoot: 'C:/Temp', target: 'D:/second', sync() {} });
  first.dispose(); second.dispose();
  const prefix = path.join('C:/Temp', 'dsh-workspace-changes-');
  assert.equal(await api.mkdtemp(prefix), prefix);
  assert.equal(first.status().routed, 0);
  assert.equal(second.status().routed, 0);
});
