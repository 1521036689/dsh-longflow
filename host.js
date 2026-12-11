import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { syncBuiltinESMExports, createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanDirectory, installSnapshotRouter } from './src/core.js';
import { installOutline, installOpening, realService } from './src/performance.js';

export const name = 'dsh-qingzhou';
export const inject = ['webServer'];
export const VERSION = '1.1.1';
const BASE = '/plugins/dsh-qingzhou';
const defaults = { enabled: true, snapshotEnabled: true, snapshotDirectory: '', fastOutline: true, initialMessages: 24, overscan: 900 };

function snapshotDirectory(value) {
  if (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('快照目录格式无效，请输入完整的绝对路径');
  const directory = value.trim();
  if (!directory) return '';
  if (!path.isAbsolute(directory)) throw new Error('快照目录需要完整的绝对路径，例如 D:/DSH-Qingzhou/snapshots');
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
  if (!String(headers['content-type']).startsWith('application/json') || headers['x-qingzhou'] !== '1') return false;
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
    const probe = path.join(target, '.qingzhou-write-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    const handle = await fs.open(probe, 'wx', 0o600);
    try { await handle.writeFile(''); }
    finally { try { await handle.close(); } finally { await fs.unlink(probe); } }
  } catch (error) {
    throw new Error('快照目录无法创建或写入（' + (error.code ?? 'UNKNOWN') + '）：' + error.message);
  }
}

export const apply = async (ctx, config = {}) => {
  const home = config.home ?? path.join(os.homedir(), '.dsh');
  const stateFile = path.join(home, 'qingzhou/settings.json');
  const drive = path.parse(fileURLToPath(import.meta.url)).root;
  const defaultTarget = config.snapshotRoot ?? path.join(drive, 'DSH-Qingzhou', 'snapshots');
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
  const controller = new AbortController();
  let hostVersion = null;
  let sourceDefinition;
  try {
    const hostRequire = createRequire(path.resolve(process.argv[1]));
    hostVersion = JSON.parse(await fs.readFile(hostRequire.resolve('@deepseek-ai/dsh-session-projection/package.json'), 'utf8')).version;
    const module = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-session-turn-outline')));
    await module.apply({ sessionProjections: { register(def) { sourceDefinition = def; } } });
  } catch {}
  let outline; let opening; let attachedRegistry; let attachedDefinition; let attachedWeb;
  const attachPerformance = () => {
    if (disposed) return;
    const registry = realService(ctx, 'sessionProjections');
    const definition = registry?.registrations?.get('turnOutline')?.def;
    if (registry && definition && (registry !== attachedRegistry || definition !== attachedDefinition)) {
      outline?.dispose();
      outline = installOutline(registry, { version: hostVersion, enabled: () => settings.fastOutline, sourceDefinition });
      attachedRegistry = registry; attachedDefinition = definition;
    }
    const web = realService(ctx, 'sessionController')?.webController;
    if (hostVersion === '0.2.2-rc.5' && web && web !== attachedWeb && typeof web.follow === 'function') {
      opening?.dispose(); opening = installOpening(web, { cap: () => settings.initialMessages }); attachedWeb = web;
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
  const state = () => { attachPerformance(); return ({
    version: VERSION, settings, settingsError,
    performance: { hostVersion, outline: outline?.status() ?? { active: false, reason: '等待回合目录服务' },
      opening: opening?.status() ?? { active: false, reason: '等待聊天打开服务' } },
    snapshots: { active: false, target, defaultTarget, routed: 0, errors: 0, ...router?.status(), error: routerError },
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
      for (const [id, label, root] of roots) {
        if (controller.signal.aborted || revision !== scanRevision) break;
        categories.push({ id, label, path: root, ...await scanDirectory(root, { signal: controller.signal }) });
      }
      const finishedAt = Date.now();
      if (!disposed && revision === scanRevision) scan = { categories, startedAt, finishedAt, durationMs: finishedAt - startedAt };
    } finally { scanning = false; }
  };
  const routes = [];
  const mount = (suffix, handler) => routes.push(ctx.webServer.register({ kind: 'exact', path: BASE + suffix, handler: async (req, res) => {
    try { await handler(req, res); } catch (error) { send(res, 400, { error: String(error.message) }); }
  } }));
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
  mount('/settings', async (req, res) => {
    if (req.method !== 'POST') return send(res, 405, { error: '仅接受 POST' });
    if (!allowWrite(req)) return send(res, 403, { error: '请求来源无效' });
    if (saving) return send(res, 409, { error: '设置正在保存，请稍后重试' });
    saving = true;
    let candidate;
    try {
      const next = { ...settings, ...validateSettings(await readBody(req)) };
      if (disposed) throw new Error('轻舟已卸载，请重新打开设置');
      const nextTarget = next.snapshotDirectory || defaultTarget;
      if (nextTarget !== target || (next.snapshotEnabled && !router)) await prepareSnapshotDirectory(nextTarget);
      if (disposed) throw new Error('轻舟已卸载，请重新打开设置');
      if (next.snapshotEnabled && !router) candidate = installSnapshotRouter({ fs, tempRoot: os.tmpdir(), target: nextTarget, sync: syncBuiltinESMExports, paused: true });
      await saveSettings(stateFile, next, controller.signal);
      if (disposed) throw new Error('轻舟已卸载，请重新打开设置');
      if (nextTarget !== target) { target = nextTarget; scan = null; scanRevision++; }
      settings = next; settingsError = null;
      if (candidate) { candidate.activate(); router = candidate; candidate = undefined; }
      configureRouter();
      send(res, 200, state());
    } finally { candidate?.dispose(); saving = false; }
  });
  ctx.logger?.info?.('轻舟 host 就绪：容量面板已挂载，快照路由=' + Boolean(router));
  return () => {
    disposed = true; controller.abort(); router?.dispose(); router = undefined;
    outline?.dispose(); opening?.dispose();
    if (typeof stopService === 'function') stopService();
    if (typeof stopReady === 'function') stopReady();
    for (const dispose of routes.splice(0).reverse()) dispose?.();
  };
};
