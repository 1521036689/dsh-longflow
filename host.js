import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { syncBuiltinESMExports, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalPath, scanDirectory, installSnapshotRouter } from './src/core.js';
import { installOutline, installOpening, realService } from './src/performance.js';
import { observeOutlineRegistrations, prepareNativeOutlineParser } from './src/provenance.js';
import { createSnapshotManager } from './src/snapshots.js';

export const name = 'dsh-longflow';
export const inject = ['webServer'];
export const VERSION = '1.3.0';
const BASE = '/plugins/dsh-longflow';
const defaults = { enabled: true, manualFold: true, snapshotEnabled: true, snapshotDirectory: '', fastOutline: true, initialMessages: 24, overscan: 900 };

function snapshotDirectory(value) {
  if (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('快照目录格式无效，请输入完整的绝对路径');
  const directory = value.trim();
  if (!directory) return '';
  if (!path.isAbsolute(directory)) throw new Error('快照目录需要完整的绝对路径，例如 D:/DSH-Longflow/snapshots');
  if (process.platform === 'win32') {
    const root = path.parse(directory).root;
    if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?)$/i.test(root) || /[<>:"|?*]/.test(directory.replace(/^[a-z]:/i, ''))) throw new Error('快照目录包含 Windows 不支持的路径或字符');
  }
  return path.normalize(directory);
}

export function validateSettings(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('设置格式无效');
  const result = { ...value };
  for (const [key, item] of Object.entries(value)) {
    if (key === 'snapshotDirectory') { result[key] = snapshotDirectory(item); continue; }
    const valid = key === 'initialMessages' ? [0, 24, 50].includes(item)
      : key === 'overscan' ? [350, 900, 1600].includes(item)
      : Object.hasOwn(defaults, key) && typeof item === 'boolean';
    if (!valid) throw new Error('设置只接受公开开关及规定档位');
  }
  return result;
}

export function allowWrite(req) {
  const headers = req.headers;
  if (!String(headers['content-type']).startsWith('application/json') || headers['x-longflow'] !== '1') return false;
  if (headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = headers.origin;
  if (!origin) return true;
  if (origin === 'dsh-app://app') return true;
  try { return ['http:', 'https:'].includes(new URL(origin).protocol) && new URL(origin).host === headers.host; } catch { return false; }
}

function send(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 4096) throw new Error('设置请求过大');
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function saveSettings(file, value, signal) {
  signal?.throwIfAborted();
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    const backup = path.join(path.dirname(file), 'backup', 'settings-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json');
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.copyFile(file, backup, 1);
    await fs.chmod(backup, 0o444);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = file + '.' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.new';
  let owned = true; let written = false;
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + String.fromCharCode(10), { encoding: 'utf8', flag: 'wx', signal });
    written = true;
    signal?.throwIfAborted();
    await fs.rename(temporary, file);
  } catch (error) {
    if (!written && error.code === 'EEXIST') owned = false;
    throw error;
  } finally {
    if (owned) try { await fs.unlink(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

async function prepareSnapshotDirectory(target) {
  try {
    await fs.mkdir(target, { recursive: true });
    await fs.access(target, 2);
    const probe = path.join(target, '.longflow-write-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    const handle = await fs.open(probe, 'wx', 0o600);
    try { await handle.writeFile(''); }
    finally { try { await handle.close(); } finally { await fs.unlink(probe); } }
  } catch (error) {
    throw new Error('快照目录无法创建或写入（' + (error.code ?? 'UNKNOWN') + '）：' + error.message);
  }
}

export const apply = async (ctx, config = {}) => {
  if (config.outlineProvenancePrelude === true) {
    try {
      const hostRequire = createRequire(path.resolve(process.argv[1]));
      const outlinePackageJson = hostRequire.resolve('@deepseek-ai/dsh-session-turn-outline/package.json');
      const module = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-session-turn-outline')));
      let definition;
      await module.apply({ sessionProjections: { register(value) { definition = value; } } });
      await prepareNativeOutlineParser(definition, outlinePackageJson);
    } catch { /* 来源未知时保留原生目录重建，仍提供加载顺序服务。 */ }
    const registry = realService(ctx, 'sessionProjections');
    const observer = observeOutlineRegistrations(registry);
    const release = ctx.provide('longflowOutlineProvenance', Object.freeze({ ready: true }));
    return async () => {
      await release();
      observer.dispose();
    };
  }
  const home = config.home ?? path.join(os.homedir(), '.dsh');
  const stateFile = path.join(home, 'longflow/settings.json');
  const drive = path.parse(fileURLToPath(import.meta.url)).root;
  const defaultTarget = config.snapshotRoot ?? path.join(drive, 'DSH-Longflow', 'snapshots');
  let settings = { ...defaults };
  let settingsError = null;
  try { settings = { ...defaults, ...validateSettings(JSON.parse(await fs.readFile(stateFile, 'utf8'))) }; } catch (error) {
    if (error.code !== 'ENOENT') settingsError = String(error.message);
  }
  let target = settings.snapshotDirectory || defaultTarget;
  let router;
  let routerError = null;
  let scan = null;
  let scanRevision = 0;
  let scanning = false;
  let saving = false;
  let disposed = false;
  let pendingSave; let disposal;
  const controller = new AbortController();
  let hostVersion = null;
  let sourceDefinition;
  try {
    const hostRequire = createRequire(path.resolve(process.argv[1]));
    hostVersion = JSON.parse(await fs.readFile(hostRequire.resolve('@deepseek-ai/dsh-session-projection/package.json'), 'utf8')).version;
    const module = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-session-turn-outline')));
    await module.apply({ sessionProjections: { register(def) { sourceDefinition = def; } } });
  } catch {}
  let outline; let opening; let outlineError; let openingError;
  let attachedRegistry; let attachedDefinition; let attachedWeb;
  const attachPerformance = () => {
    if (disposed) return;
    const registry = realService(ctx, 'sessionProjections');
    const outlineSupported = hostVersion === '0.2.2-rc.5';
    if (hostVersion && !outlineSupported) outlineError = '当前宿主版本的目录接口尚未适配，沿用原生';
    const definition = outlineSupported ? registry?.registrations?.get('turnOutline')?.def : undefined;
    if (registry && definition && (registry !== attachedRegistry || definition !== attachedDefinition)) {
      const previous = outline; outline = undefined; outlineError = null;
      attachedRegistry = registry; attachedDefinition = definition;
      try {
        previous?.dispose();
        outline = installOutline(registry, { version: hostVersion, enabled: () => settings.fastOutline, sourceDefinition });
      } catch (error) { outlineError = '旧接口无法完全还原，已保留新服务原生行为：' + String(error.message); }
    }
    const web = realService(ctx, 'sessionController')?.webController;
    const openingSupported = ['0.2.2-rc.5', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4'].includes(hostVersion);
    if (!openingSupported) openingError = '当前宿主版本尚未核验首屏接口，沿用原生';
    if (openingSupported && web && web !== attachedWeb && typeof web.follow === 'function') {
      const previous = opening; opening = undefined; openingError = null; attachedWeb = web;
      try {
        previous?.dispose();
        opening = installOpening(web, { cap: () => settings.initialMessages });
      } catch (error) { openingError = '旧接口无法完全还原，已保留新服务原生行为：' + String(error.message); }
    }
  };
  const stopService = ctx.on?.('internal/service', service => {
    if (['sessionProjections', 'sessionController'].includes(service)) queueMicrotask(attachPerformance);
  });
  const stopReady = ctx.on?.('ready', attachPerformance);
  attachPerformance();
  const configureRouter = () => {
    if (disposed) return;
    if (!settings.snapshotEnabled) { router?.dispose(); router = undefined; routerError = null; return; }
    if (router) router.retarget(target);
    else router = installSnapshotRouter({ fs, tempRoot: os.tmpdir(), target, sync: syncBuiltinESMExports });
    routerError = null;
  };
  if (settings.snapshotEnabled) {
    try { await prepareSnapshotDirectory(target); configureRouter(); }
    catch (error) { routerError = String(error.message); }
  }
  const history = createSnapshotManager({
    roots: () => [target, defaultTarget, os.tmpdir()], activePaths: () => router?.createdPaths() ?? new Set(),
  });
  const state = () => { attachPerformance(); return ({
    version: VERSION, settings, settingsError,
    performance: { hostVersion, outline: outline?.status() ?? { active: false, reason: outlineError || '等待回合目录服务' },
      opening: opening?.status() ?? { active: false, reason: openingError || '等待聊天打开服务' } },
    snapshots: { active: false, target, defaultTarget, routed: 0, errors: 0, ...router?.status(), error: routerError, cleanup: history.status() },
    scan, scanning,
  }); };
  const scanStorage = async () => {
    if (scanning || disposed) return;
    scanning = true;
    const startedAt = Date.now();
    const revision = scanRevision;
    try {
      const roots = [
        ['sessions', '会话历史', path.join(home, 'sessions')],
        ['attachments', '附件', path.join(home, 'attachments')],
        ['storages', '插件数据', path.join(home, 'storages')],
        ['cache', '应用缓存', path.join(home, 'cache')],
        ['snapshots', '新工作区快照', target],
      ];
      const categories = [];
      for (const [index, [id, label, root]] of roots.entries()) {
        if (controller.signal.aborted || revision !== scanRevision) break;
        // 更具体的根独立统计；同根时后列的快照分类优先，分类求和保持互斥。
        const exclusions = roots.filter(([, , other], otherIndex) => {
          const relative = path.relative(canonicalPath(root), canonicalPath(other));
          return relative === '' ? otherIndex > index
            : relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
        });
        const includedIn = exclusions.find(([, , other]) => path.relative(canonicalPath(root), canonicalPath(other)) === '')?.[1];
        categories.push({ id, label, path: root, ...(includedIn ? { includedIn } : {}),
          ...await scanDirectory(root, { signal: controller.signal, excludeRoots: exclusions.map(([, , other]) => other) }) });
      }
      const finishedAt = Date.now();
      if (!disposed && revision === scanRevision) scan = { categories, startedAt, finishedAt, durationMs: finishedAt - startedAt };
    } finally { scanning = false; }
  };
  const routes = [];
  const dispose = () => {
    if (disposed) return disposal;
    disposed = true; controller.abort();
    const historyDisposal = history.dispose();
    const cleanups = [() => router?.dispose(), () => outline?.dispose(), () => opening?.dispose(),
      stopService, stopReady, ...routes.splice(0).reverse()];
    let failure;
    for (const cleanup of cleanups) { try { if (typeof cleanup === 'function') cleanup(); } catch (error) { failure ??= error; } }
    router = undefined;
    const finish = () => { if (failure) throw failure; };
    // rename 一旦提交给文件系统就无法撤销；等旧写入结束再让宿主启动下一实例。
    return disposal = Promise.allSettled([historyDisposal, pendingSave]).then(finish);
  };
  const mount = (suffix, handler) => {
    try {
      routes.push(ctx.webServer.register({ kind: 'exact', path: BASE + suffix, handler: async (req, res) => {
        try { await handler(req, res); } catch (error) { send(res, 400, { error: String(error.message) }); }
      } }));
    } catch (error) {
      try { dispose(); } catch {}
      throw error;
    }
  };
  mount('/panel', (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: '仅接受 GET' });
    send(res, 200, state());
  });
  mount('/scan', (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: '仅接受 POST' });
    if (!allowWrite(req)) return send(res, 403, { error: '请求来源无效' });
    if (scan && Date.now() - scan.finishedAt < 5000) return send(res, 200, state());
    void scanStorage().catch(error => { settingsError = String(error.message); });
    send(res, 202, state());
  });
  mount('/snapshots', async (req, res) => {
    if (req.method !== 'GET') return send(res, 405, { error: '仅接受 GET' });
    send(res, 200, await history.preview());
  });
  mount('/snapshots/cleanup', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: '仅接受 POST' });
    if (!allowWrite(req)) return send(res, 403, { error: '请求来源无效' });
    history.startCleanup(await readBody(req));
    scan = null; scanRevision++;
    send(res, 202, state());
  });
  mount('/settings', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: '仅接受 POST' });
    if (!allowWrite(req)) return send(res, 403, { error: '请求来源无效' });
    if (saving) return send(res, 409, { error: '设置正在保存，请稍后重试' });
    saving = true;
    let candidate;
    try {
      const next = { ...settings, ...validateSettings(await readBody(req)) };
      if (disposed) throw new Error('长流已卸载，请重新打开设置');
      const nextTarget = next.snapshotDirectory || defaultTarget;
      if (nextTarget !== target || (next.snapshotEnabled && !router)) await prepareSnapshotDirectory(nextTarget);
      if (disposed) throw new Error('长流已卸载，请重新打开设置');
      if (next.snapshotEnabled && !router) candidate = installSnapshotRouter({ fs, tempRoot: os.tmpdir(), target: nextTarget, sync: syncBuiltinESMExports, paused: true });
      pendingSave = saveSettings(stateFile, next, controller.signal);
      await pendingSave;
      if (disposed) throw new Error('长流已卸载，请重新打开设置');
      if (nextTarget !== target) { target = nextTarget; scan = null; scanRevision++; }
      settings = next; settingsError = null;
      if (candidate) { candidate.activate(); router = candidate; candidate = undefined; }
      configureRouter();
      send(res, 200, state());
    } finally { candidate?.dispose(); pendingSave = undefined; saving = false; }
  });
  ctx.logger?.info?.('长流 host 就绪：容量面板已挂载，快照路由=' + Boolean(router));
  return dispose;
};
