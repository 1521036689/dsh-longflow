import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
const profile = path.join(os.homedir(), '.dsh/profiles/desktop');
const removing = process.argv.includes('--uninstall');
const pkgFile = path.join(profile, 'package.json');
const lockFile = path.join(profile, 'pnpm-lock.yaml');
const link = path.join(profile, 'node_modules/dsh-qingzhou');
const specifier = 'link:' + root.replaceAll(path.sep, '/');
async function atomicWrite(file, value) {
  const temporary = file + '.qingzhou-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.new';
  let owned = true; let written = false;
  try {
    await fs.writeFile(temporary, value, { encoding: 'utf8', flag: 'wx' });
    written = true;
    await fs.rename(temporary, file);
  } catch (error) {
    if (!written && error.code === 'EEXIST') owned = false;
    throw error;
  } finally {
    if (owned) try { await fs.unlink(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
async function removeOwnLink() {
  try {
    const stat = await fs.lstat(link);
    if (stat.isSymbolicLink() && await fs.realpath(link) === await fs.realpath(root)) await fs.unlink(link);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const pkgSource = await fs.readFile(pkgFile, 'utf8');
const lockSource = await fs.readFile(lockFile, 'utf8');
const pkg = JSON.parse(pkgSource);
const backup = path.join(root, 'backup', 'profile-' + Date.now());
await fs.mkdir(backup, { recursive: true });
for (const file of [pkgFile, lockFile]) {
  const copy = path.join(backup, path.basename(file));
  await fs.copyFile(file, copy, 1); await fs.chmod(copy, 0o444);
}
const nl = String.fromCharCode(10);
const lines = lockSource.split(nl);
const index = lines.findIndex(line => line.trimEnd() === '      dsh-qingzhou:');
if (index >= 0) {
  if (!lines[index + 1]?.includes('specifier: link:') || !lines[index + 2]?.includes('version: link:')) throw new Error('锁文件已有未知轻舟配置，停止');
  lines.splice(index, 3);
}
const committed = [];
let createdLink = false;
delete pkg.dependencies['dsh-qingzhou'];
pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(value => value !== 'dsh-qingzhou');
try {
if (!removing) {
  pkg.dependencies['dsh-qingzhou'] = specifier;
  pkg.dsh.profile.bundles.push('dsh-qingzhou');
  const after = index >= 0 ? index : lines.findIndex(line => line.trimEnd() === '      dsh-workbuddy:');
  if (after < 0) throw new Error('未找到 desktop importer，停止');
  lines.splice(after, 0, '      dsh-qingzhou:', '        specifier: ' + specifier, '        version: ' + specifier);
  try {
    const stat = await fs.lstat(link);
    if (!stat.isSymbolicLink() || await fs.realpath(link) !== await fs.realpath(root)) throw new Error('安装路径被其它目录占用');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.symlink(root, link, 'junction');
    createdLink = true;
  }
}
await atomicWrite(pkgFile, JSON.stringify(pkg, null, 2) + nl);
committed.push([pkgFile, pkgSource]);
await atomicWrite(lockFile, lines.join(nl));
committed.push([lockFile, lockSource]);
if (removing) await removeOwnLink();
} catch (error) {
  const errors = [error];
  for (const [file, source] of committed.reverse()) {
    try { await atomicWrite(file, source); } catch (rollbackError) { errors.push(rollbackError); }
  }
  if (createdLink) try { await removeOwnLink(); } catch (rollbackError) { errors.push(rollbackError); }
  if (errors.length > 1) throw new AggregateError(errors, '安装失败且自动恢复未完成；原配置备份：' + backup);
  throw error;
}
console.log(JSON.stringify({ action: removing ? 'uninstalled' : 'installed', profile, backup, path: root }));
