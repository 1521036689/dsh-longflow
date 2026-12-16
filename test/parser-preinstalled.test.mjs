import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHost } from './outline-fixture.mjs';
import { observeOutlineRegistrations, prepareNativeOutlineParser } from '../src/provenance.js';
import { installOutline } from '../src/performance.js';

const host = await loadHost();
const hostTest = { skip: !host && '未设置 DSH_TEST_ROOT，跳过 rc.5 解析器来源回归' };
const { require, Context, Registry, outline } = host ?? {};
let canonical;
if (host) {
  await outline.apply({ sessionProjections: { register(definition) { canonical = definition; } } });
  await prepareNativeOutlineParser(canonical, require.resolve('@deepseek-ai/dsh-session-turn-outline/package.json'));
}
const header = { version: 4, id: 'preinstalled-parser', createdAt: 0, isSeeded: false };

test('登记前定制 schema.parse 时不得丢失定制 checkpoint 字段', hostTest, async () => {
  const context = new Context();
  let resolve; let reject;
  const done = new Promise((yes, no) => { resolve = yes; reject = no; });
  const fiber = context.plugin(async ctx => {
    let observer; let adapter;
    const schema = canonical.stateSchema;
    const parser = schema.parse;
    schema.parse = (...args) => ({ ...parser(...args), marker: '登记前 parser 定制' });
    try {
      const registry = new Registry(ctx);
      observer = observeOutlineRegistrations(registry);
      await registry.acquire(canonical, () => {});
      adapter = installOutline(registry, { version: '0.2.2-rc.5', enabled: () => true, sourceDefinition: canonical });
      const args = () => [{ turnOutline: { ver: 2, seq: -1, val: { turns: [], draft: '' } } }, [{ type: 'tool/call', seq: 0, data: {} }], 0, header, 0];
      const expected = Registry.prototype.restore.apply(registry, args());
      const actual = registry.restore(...args());
      assert.equal(expected.checkpoint.turnOutline.val.marker, '登记前 parser 定制');
      assert.deepEqual(actual, expected);
      assert.equal(adapter.status().restores, 0);
      resolve();
    } catch (error) { reject(error); }
    finally { schema.parse = parser; adapter?.dispose(); observer?.dispose(); }
  });
  try { await done; }
  finally { await fiber.dispose(); await context.fiber.dispose(); }
});
