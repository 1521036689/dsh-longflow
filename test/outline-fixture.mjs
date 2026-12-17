import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installOutline as installNativeOutline } from '../src/performance.js';
import { observeOutlineRegistrations, prepareNativeOutlineParser, sourceDefinitionFor } from '../src/provenance.js';

const hostRoot = process.env.DSH_TEST_ROOT;
let require, cordis, projections, outline;
export async function loadHost() {
  if (!hostRoot) return null;
  if (cordis) return { require, Context: cordis.Context, Registry: projections.SessionProjectionRegistry, outline };
  require = createRequire(path.join(hostRoot, 'package.json'));
  const packagePath = require.resolve('@deepseek-ai/dsh-session-projection/package.json');
  const version = JSON.parse(await (await import('node:fs/promises')).readFile(packagePath, 'utf8')).version;
  if (version !== '0.2.2-rc.5') return null;
  cordis = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')));
  projections = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-projection')));
  outline = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-session-turn-outline')));
  return { require, Context: cordis.Context, Registry: projections.SessionProjectionRegistry, outline };
}

export const header = { version: 4, id: 'longflow-fixture', createdAt: 0, isSeeded: false };

export function eventsFor(turns = 40) {
  const events = [];
  const add = (type, data) => events.push({ type, seq: events.length, data });
  const text = value => [{ type: 'text', text: value }];
  add('assistant/message', { message: { content: text('无回合的草稿') } });
  add('turn/end', {});
  for (let turn = 1; turn <= turns; turn++) {
    add('turn/start', { turn }); add('turn/start', { turn });
    add('user/message', { source: { kind: 'model' }, content: text('忽略') });
    add('user/message', { source: { kind: 'user' }, content: [{ type: 'image' }, ...text('  第一段  提问 ' + turn), ...text('x'.repeat(310))] });
    add('user/message', { source: { kind: 'user' }, content: text('后续输入') });
    add('assistant/message', { message: { content: text(' '.repeat(6)) } });
    add('assistant/message', { message: { content: text('回答  ' + turn) } });
    add('assistant/message', { message: { content: text('回答  ' + turn) } });
    add('turn/end', {}); add('turn/end', {}); add('tool/call', {});
  }
  return events;
}

export async function fixture() {
  if (!await loadHost()) throw new Error('真实 outline fixture 需要 DSH_TEST_ROOT');
  let sourceDefinition;
  await outline.apply({ sessionProjections: { register(definition) { sourceDefinition = definition; } } });
  await prepareNativeOutlineParser(sourceDefinition, require.resolve('@deepseek-ai/dsh-session-turn-outline/package.json'));
  const context = new cordis.Context();
  let resolveReady; let rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const owner = context.plugin(async ctx => {
    try {
      const registry = new projections.SessionProjectionRegistry(ctx);
      const observer = observeOutlineRegistrations(registry);
      await registry.acquire(sourceDefinition, () => {});
      resolveReady({ registry, sourceDefinition });
      return () => observer.dispose();
    } catch (error) { rejectReady(error); throw error; }
  });
  await owner;
  const state = await ready;
  return {
    ...state,
    definition: state.registry.registrations.get('turnOutline').def,
    dispose: async () => { await owner.dispose(); await context.fiber.dispose(); },
  };
}

export function installOutline(registry, options = {}) {
  const registration = registry?.registrations?.get('turnOutline');
  return installNativeOutline(registry, {
    sourceDefinition: sourceDefinitionFor(registration?.def),
    ...options,
  });
}
