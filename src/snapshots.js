import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const DAY = 86400000;
const PREFIX = /^dsh-workspace-changes-[A-Za-z0-9]{6}$/;
const protectedName = name => /^(?:backup|backups|rollback|archive)(?:[._ -]|$)|.(?:bak|backup)$/i.test(name);
const canonical = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

/** 只输出进程身份和启动时刻，不读取或暴露命令行内容。无法确认时不放行清理。 */
export async function snapshotProcessBoundary({ executeProcess = execute } = {}) {
  if (process.platform !== 'win32') return null;
  const script = String.raw`$rows = @(Get-CimInstance Win32_Process -Filter "Name = 'DeepSeek Harness.exe' OR Name = 'node.exe'" | Where-Object { $_.Name -eq 'DeepSeek Harness.exe' -or $_.CommandLine -match 'dsh-desktop-host|@deepseek-ai[\\/]dsh[\\/]|[\\/]dsh\.(?:mjs|cjs|js)' }); @($rows | ForEach-Object { @{ pid = $_.ProcessId; started = $_.CreationDate.ToUniversalTime().ToString('o') } }) | ConvertTo-Json -Compress`;
  try {
    const { stdout } = await executeProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 5000, maxBuffer: 65536 });
    const value = JSON.parse(stdout.replace(/^\uFEFF/, ''));
    const rows = Array.isArray(value) ? value : [value];
    if (!rows.some(row => row.pid === process.pid) || rows.some(row => !Number.isFinite(Date.parse(row.started)))) return null;
    return Math.min(...rows.map(row => Date.parse(row.started)));
  } catch { return null; }
}

async function realRoot(root) {
  const resolved = path.resolve(root);
  if (resolved.split(/[\\/]/).some(protectedName)) throw new Error('备份或归档目录受保护');
  const stat = await fs.lstat(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('目录链接或非目录受保护');
  if (canonical(await fs.realpath(resolved)) !== canonical(resolved)) throw new Error('目录包含链接，保留原位');
  return resolved;
}

/** 有界读取元数据；任一链接、备份、只读项或无法读取的文件都使整份快照受保护。 */
async function inspect(directory, deadline, signal) {
  const pending = [directory]; const entries = []; let bytes = 0; let files = 0; let reason = null;
  let createdAt = null; let modifiedAt = 0;
  while (pending.length) {
    if (signal.aborted || entries.length >= 30000 || Date.now() >= deadline) return { bytes, files, createdAt, modifiedAt, reason: '目录较大或扫描未完成，暂不清理', fingerprint: null };
    const current = pending.pop();
    const stat = await fs.lstat(current);
    if (current === directory) createdAt = stat.birthtimeMs > 0 ? stat.birthtimeMs : null;
    modifiedAt = Math.max(modifiedAt, stat.mtimeMs);
    entries.push([path.relative(directory, current), stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs, stat.birthtimeMs]);
    if (stat.isSymbolicLink() || stat.isDirectory() && canonical(await fs.realpath(current)) !== canonical(current)) {
      reason ??= '包含目录或文件链接，保留原位'; continue;
    }
    if (protectedName(path.basename(current))) reason ??= '包含备份或归档，保留原位';
    if ((stat.mode & 0o222) === 0) reason ??= '包含只读文件，保留原位';
    if (stat.isFile()) { bytes += stat.size; files++; }
    else if (stat.isDirectory()) {
      for await (const entry of await fs.opendir(current)) {
        if (pending.length + entries.length >= 30000 || Date.now() >= deadline) return { bytes, files, createdAt, modifiedAt, reason: '扫描未完成，暂不清理', fingerprint: null };
        pending.push(path.join(current, entry.name));
      }
    } else reason ??= '包含未知文件类型，保留原位';
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return { bytes, files, createdAt, modifiedAt, reason, fingerprint: createHash('sha256').update(JSON.stringify(entries)).digest('hex') };
}

/** 预览不删除；服务端只接受短期令牌与预览ID，调用者不能提供删除路径。 */
export function createSnapshotManager({ roots, activePaths = () => new Set(), processBoundary = snapshotProcessBoundary, now = Date.now } = {}) {
  let previewing = false; let disposed = false; let selection = null; let job = null; let work = Promise.resolve();
  const controller = new AbortController();
  const active = value => [...activePaths()].some(item => canonical(item) === canonical(value));
  const eligibility = (item, directory, boundary) => {
    if (item.reason) return item.reason;
    if (active(directory)) return '本次运行创建，可能仍在使用';
    if (!Number.isFinite(boundary)) return '无法确认宿主进程启动边界，暂不清理';
    if (!item.createdAt || item.createdAt >= boundary - 2000) return '当前宿主可能仍在使用';
    if (now() - Math.max(item.createdAt, item.modifiedAt) < DAY) return '不足24小时，暂时保留';
    return null;
  };
  return {
    status: () => job ? { ...job, results: [...job.results] } : null,
    settled: () => work,
    async preview() {
      if (disposed) throw new Error('轻舟已卸载');
      if (previewing || job?.running) throw new Error('快照任务正在进行，请稍后重试');
      previewing = true; selection = null;
      try {
        const boundary = await processBoundary(); const items = []; const errors = []; const retained = new Map();
        const deadline = Date.now() + 8000; let visited = 0; let truncated = false;
        const knownRoots = [...new Map(roots().map(root => [canonical(root), root])).values()];
        for (const requested of knownRoots) {
          let root;
          try { root = await realRoot(requested); } catch (error) { if (error.code !== 'ENOENT') errors.push({ root: requested, error: error.message }); continue; }
          try {
            for await (const entry of await fs.opendir(root)) {
              if (++visited > 10000 || items.length >= 500 || Date.now() >= deadline || controller.signal.aborted) { truncated = true; break; }
              if (!PREFIX.test(entry.name)) continue;
              const directory = path.join(root, entry.name); const id = randomUUID();
              let facts;
              try { facts = await inspect(directory, deadline, controller.signal); }
              catch (error) { facts = { bytes: 0, files: 0, createdAt: null, modifiedAt: null, reason: '无法完整读取：' + error.message }; }
              const reason = eligibility(facts, directory, boundary);
              items.push({ id, name: entry.name, root, bytes: facts.bytes, files: facts.files, createdAt: facts.createdAt, modifiedAt: facts.modifiedAt, eligible: !reason, reason });
              retained.set(id, { root, directory, facts, eligible: !reason });
            }
          } catch (error) { errors.push({ root, error: error.message }); }
        }
        const token = randomUUID(); const expiresAt = now() + 5 * 60000;
        if (disposed) throw new Error('轻舟已卸载');
        selection = { token, expiresAt, retained };
        return { token, expiresAt, items, errors, truncated, minimumAgeHours: 24 };
      } finally { previewing = false; }
    },
    startCleanup(value) {
      if (disposed) throw new Error('轻舟已卸载');
      if (value?.confirm !== true) throw new Error('请明确确认清理所选历史快照');
      if (previewing || job?.running) throw new Error('快照任务正在进行，请稍后重试');
      if (!selection || value.token !== selection.token || now() >= selection.expiresAt) throw new Error('预览已失效，请重新扫描');
      if (!Array.isArray(value.ids) || !value.ids.length || value.ids.length > 100 || new Set(value.ids).size !== value.ids.length
        || value.ids.some(id => typeof id !== 'string' || !selection.retained.get(id)?.eligible)) throw new Error('选择无效或包含受保护的快照');
      const selected = value.ids.map(id => ({ id, ...selection.retained.get(id) }));
      selection = null;
      const current = { id: randomUUID(), running: true, startedAt: now(), total: selected.length, results: [] }; job = current;
      work = (async () => {
        let boundary = null; try { boundary = await processBoundary(); } catch {}
        for (const row of selected) {
          const result = { id: row.id, name: path.basename(row.directory), deleted: false, bytes: 0 };
          try {
            if (controller.signal.aborted) throw new Error('任务已取消，未清理');
            if (!roots().some(root => canonical(root) === canonical(row.root))) throw new Error('快照目录设置已变化，请重新扫描');
            await realRoot(row.root);
            if (path.dirname(row.directory) !== row.root || !PREFIX.test(path.basename(row.directory))) throw new Error('快照路径不在授权范围');
            const facts = await inspect(row.directory, Date.now() + 8000, controller.signal);
            const reason = eligibility(facts, row.directory, boundary); if (reason) throw new Error(reason);
            if (facts.fingerprint !== row.facts.fingerprint) throw new Error('预览后内容发生变化，请重新扫描');
            await fs.rm(row.directory, { recursive: true, force: false, maxRetries: 0 });
            result.deleted = true; result.bytes = facts.bytes;
          } catch (error) { result.error = String(error.message); }
          current.results.push(result);
        }
      })().finally(() => { current.running = false; current.finishedAt = now(); });
      return { ...current, results: [...current.results] };
    },
    async dispose() { disposed = true; selection = null; controller.abort(); await work; },
  };
}
