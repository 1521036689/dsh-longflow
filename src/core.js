import fs from 'node:fs/promises';
import path from 'node:path';
export { wrapEntries, isLiveNode } from './render-core.js';

const winDevicePrefix = '\\\\?\\';
const winUncDevicePrefix = winDevicePrefix + 'UNC\\';

/** Windows realpath 可能返回设备路径；去掉前缀后再做路径身份比较。 */
export function canonicalPath(value) {
  if (process.platform !== 'win32') return path.resolve(value);
  let resolved = path.win32.resolve(value).replaceAll('/', '\\');
  const lower = resolved.toLowerCase();
  if (lower.startsWith(winUncDevicePrefix.toLowerCase())) resolved = '\\\\' + resolved.slice(winUncDevicePrefix.length);
  else if (lower.startsWith(winDevicePrefix.toLowerCase())) resolved = resolved.slice(winDevicePrefix.length);
  return path.win32.resolve(resolved).toLowerCase();
}

/** 检测当前目录本身是否为链接；父目录的 junction 只作为路径别名处理。 */
export async function isLinkedDirectory(value, stat) {
  if (stat.isSymbolicLink()) return true;
  if (!stat.isDirectory()) return false;
  const resolved = path.resolve(value);
  const [parent, actual] = await Promise.all([fs.realpath(path.dirname(resolved)), fs.realpath(resolved)]);
  return canonicalPath(actual) !== canonicalPath(path.join(parent, path.basename(resolved)));
}

/** 只读、串行、有界遍历；链接不能把扫描带出用户指定目录。 */
export async function scanDirectory(root, { maxEntries = 100000, maxMs = 15000, signal, excludeRoots = [] } = {}) {
  const result = { bytes: 0, files: 0, directories: 0, skippedLinks: 0, excludedDirectories: 0, errors: 0, truncated: false, missing: false };
  const normalized = canonicalPath;
  const excluded = new Set(excludeRoots.map(normalized));
  const start = Date.now();
  const pending = [root];
  let visited = 0;
  while (pending.length) {
    if (signal?.aborted || visited >= maxEntries || Date.now() - start > maxMs) { result.truncated = true; break; }
    const current = pending.pop();
    if (excluded.size && excluded.has(normalized(current))) { result.excludedDirectories++; continue; }
    try {
      const stat = await fs.lstat(current);
      visited++;
      if (await isLinkedDirectory(current, stat)) {
        result.skippedLinks++; continue;
      }
      if (stat.isFile()) { result.bytes += stat.size; result.files++; continue; }
      if (!stat.isDirectory()) continue;
      result.directories++;
      const dir = await fs.opendir(current);
      for await (const entry of dir) {
        if (visited + pending.length >= maxEntries || signal?.aborted || Date.now() - start > maxMs) { result.truncated = true; break; }
        pending.push(path.join(current, entry.name));
      }
    } catch (error) {
      if (current === root && error.code === 'ENOENT') result.missing = true;
      else result.errors++;
    }
  }
  return result;
}

/** 保留同一函数签名与原始选项，只接管明确的 DSH 快照前缀。 */
export function installSnapshotRouter({ fs: api, tempRoot, target, sync, paused = false }) {
  const original = api.mkdtemp;
  const prefix = path.join(tempRoot, 'dsh-workspace-changes-');
  let routed = 0;
  let errors = 0;
  let lastError = null;
  let active = !paused;
  let disposed = false;
  const created = new Set();
  const wrapper = async (value, ...options) => {
    if (!active || typeof value !== 'string' || path.normalize(value) !== prefix) return original.call(api, value, ...options);
    const destination = path.join(target, 'dsh-workspace-changes-');
    try {
      const result = await original.call(api, destination, ...options);
      if (typeof result === 'string') created.add(result);
      routed++;
      return result;
    } catch (error) {
      errors++; lastError = String(error.message);
      return original.call(api, value, ...options);
    }
  };
  api.mkdtemp = wrapper;
  try { sync(); }
  catch (error) {
    active = false; disposed = true;
    try { if (api.mkdtemp === wrapper) { api.mkdtemp = original; sync(); } } catch {}
    throw error;
  }
  return {
    status: () => ({ active, target, routed, errors, lastError }),
    createdPaths: () => new Set(created),
    activate() { if (!disposed) active = true; },
    retarget(next) { if (active && next !== target) { target = next; lastError = null; } },
    dispose() {
      active = false; disposed = true;
      try { if (api.mkdtemp === wrapper) { api.mkdtemp = original; sync(); } } catch {}
    },
  };
}
