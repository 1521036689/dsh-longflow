import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings, allowWrite } from '../host.js';

test('异常回合手动折叠只接受布尔开关', () => {
  assert.deepEqual(validateSettings({ manualFold: false }), { manualFold: false });
  assert.deepEqual(validateSettings({ manualFold: true }), { manualFold: true });
  assert.throws(() => validateSettings({ manualFold: 'true' }), /设置/);
});

test('设置只接受公开布尔开关', () => {
  assert.deepEqual(validateSettings({ enabled: false }), { enabled: false });
  assert.throws(() => validateSettings({ target: 'C:/Windows' }), /设置/);
  assert.throws(() => validateSettings({ enabled: 'false' }), /设置/);
  assert.throws(() => validateSettings([]), /设置/);
});

test('二轮设置只接受明确档位，旧版布尔设置仍可读取', () => {
  assert.deepEqual(validateSettings({ enabled: true, snapshotEnabled: false }), { enabled: true, snapshotEnabled: false });
  const valid = { fastOutline: false, initialMessages: 24, overscan: 350 };
  assert.deepEqual(validateSettings(valid), valid);
  for (const value of [{ initialMessages: -1 }, { initialMessages: 25 }, { initialMessages: '24' }, { overscan: 0 }, { fastOutline: 1 }, { overscan: Infinity }]) assert.throws(() => validateSettings(value), /设置/);
});

test('写接口拒绝跨站、非 JSON 及缺少插件请求标记', () => {
  const headers = { host: '127.0.0.1:4500', origin: 'http://127.0.0.1:4500', 'content-type': 'application/json', 'x-longflow': '1' };
  assert.equal(allowWrite({ headers }), true);
  assert.equal(allowWrite({ headers: { ...headers, origin: 'https://evil.example' } }), false);
  assert.equal(allowWrite({ headers: { ...headers, 'x-longflow': undefined } }), false);
  assert.equal(allowWrite({ headers: { ...headers, 'x-longflow': undefined, 'x-other-plugin': '1' } }), false);
  assert.equal(allowWrite({ headers: { ...headers, 'content-type': 'text/plain' } }), false);
  assert.equal(allowWrite({ headers: { ...headers, origin: 'null' } }), false);
});
