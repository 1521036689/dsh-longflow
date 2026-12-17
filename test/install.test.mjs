import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function profileHarness(source, root, home, pkgSource, lockSource) {
  const profile = path.join(home, '.dsh/profiles/desktop');
  const pkgFile = path.join(profile, 'package.json');
  const lockFile = path.join(profile, 'pnpm-lock.yaml');
  const link = path.join(profile, 'node_modules/dsh-longflow');
  const files = new Map([[pkgFile, pkgSource], [lockFile, lockSource]]);
  const links = new Set();
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
  const fake = {
    async readFile(file) { if (!files.has(file)) throw missing(); return files.get(file); },
    async mkdir() {}, async chmod() {},
    async copyFile(from, to) { if (!files.has(from)) throw missing(); files.set(to, files.get(from)); },
    async lstat(file) { if (!links.has(file)) throw missing(); return { isSymbolicLink: () => true }; },
    async realpath(file) { return links.has(file) ? root : file; },
    async symlink(target, file) { assert.equal(target, root); links.add(file); },
    async unlink(file) { if (links.delete(file)) return; if (!files.delete(file)) throw missing(); },
    async writeFile(file, value) { files.set(file, value); },
    async rename(from, to) { if (!files.has(from)) throw missing(); files.set(to, files.get(from)); files.delete(from); },
  };
  const executable = source.replace(/^import .*;$/gm, '').replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path.join(root, 'install.mjs')).href));
  const run = args => new Function('fs', 'path', 'os', 'fileURLToPath', 'process', 'console', 'return (async () => {' + executable + '})()')(
    fake, path, { homedir: () => home }, fileURLToPath, { argv: ['node', path.join(root, 'install.mjs'), ...args] }, { log() {} },
  );
  return { run, files, links, pkgFile, lockFile, link, pkgSource, lockSource };
}

test('安装和卸载只增删长流条目，保留 desktop profile 中其它插件', async () => {
  const source = await fs.readFile(new URL('../install.mjs', import.meta.url), 'utf8');
  const root = path.resolve('D:/longflow-fixture');
  const home = path.resolve('C:/Users/longflow-fixture');
  const initialPackage = { dependencies: { 'dsh-workbuddy': 'link:../workbuddy', other: '2.0.0' }, dsh: { profile: { bundles: ['dsh-workbuddy', 'other'] } } };
  const pkgSource = JSON.stringify(initialPackage, null, 2) + String.fromCharCode(10);
  const lockSource = ['importers:', '  .:', '    dependencies:', '      dsh-workbuddy:', '        specifier: link:../workbuddy', '        version: link:../workbuddy', '      other:', '        specifier: 2.0.0', '        version: 2.0.0', ''].join(String.fromCharCode(10));
  const fixture = profileHarness(source, root, home, pkgSource, lockSource);

  await fixture.run([]);
  const installed = JSON.parse(fixture.files.get(fixture.pkgFile));
  assert.equal(installed.dependencies['dsh-longflow'], 'link:' + root.replaceAll(path.sep, '/'));
  assert.deepEqual(installed.dsh.profile.bundles, ['dsh-workbuddy', 'other', 'dsh-longflow']);
  assert.ok(fixture.files.get(fixture.lockFile).includes('      dsh-longflow:'));
  assert.equal(fixture.links.has(fixture.link), true);
  assert.equal(installed.dependencies.other, '2.0.0');

  await fixture.run(['--uninstall']);
  assert.deepEqual(JSON.parse(fixture.files.get(fixture.pkgFile)), initialPackage);
  assert.equal(fixture.files.get(fixture.lockFile), lockSource);
  assert.equal(fixture.links.has(fixture.link), false);
});

test('从仅含旧轻舟和其它插件的 profile 迁移，不依赖 dsh-workbuddy 插入点', async () => {
  const source = await fs.readFile(new URL('../install.mjs', import.meta.url), 'utf8');
  const root = path.resolve('D:/longflow-migration-fixture');
  const home = path.resolve('C:/Users/longflow-migration-fixture');
  const initialPackage = { dependencies: { 'dsh-qingzhou': 'link:../qingzhou', other: '2.0.0' }, dsh: { profile: { bundles: ['dsh-qingzhou', 'other'] } } };
  const pkgSource = JSON.stringify(initialPackage, null, 2) + String.fromCharCode(10);
  const lockSource = ['importers:', '  .:', '    dependencies:', '      dsh-qingzhou:', '        specifier: link:../qingzhou', '        version: link:../qingzhou', '      other:', '        specifier: 2.0.0', '        version: 2.0.0', ''].join(String.fromCharCode(10));
  const fixture = profileHarness(source, root, home, pkgSource, lockSource);

  await fixture.run([]);
  const installed = JSON.parse(fixture.files.get(fixture.pkgFile));
  assert.equal(installed.dependencies['dsh-qingzhou'], undefined);
  assert.equal(installed.dependencies['dsh-longflow'], 'link:' + root.replaceAll(path.sep, '/'));
  assert.deepEqual(installed.dsh.profile.bundles, ['other', 'dsh-longflow']);
  assert.ok(fixture.files.get(fixture.lockFile).includes('      dsh-longflow:'));
  assert.equal(fixture.files.get(fixture.lockFile).includes('      dsh-qingzhou:'), false);
  assert.equal(fixture.links.has(fixture.link), true);
});

test('安装时锁文件写入或提交失败会恢复 profile 并移除本次新建链接', async () => {
  const source = await fs.readFile(new URL('../install.mjs', import.meta.url), 'utf8');
  for (const failure of ['write', 'rename']) {
    const root = path.resolve('D:/qz-fixture');
    const home = path.resolve('C:/Users/qz-fixture');
    const profile = path.join(home, '.dsh/profiles/desktop');
    const pkgFile = path.join(profile, 'package.json');
    const lockFile = path.join(profile, 'pnpm-lock.yaml');
    const link = path.join(profile, 'node_modules/dsh-longflow');
    const pkgSource = JSON.stringify({ dependencies: { 'dsh-workbuddy': 'link:../workbuddy' }, dsh: { profile: { bundles: ['dsh-workbuddy'] } } });
    const lockSource = ['importers:', '  .:', '    dependencies:', '      dsh-workbuddy:', '        specifier: link:../workbuddy', '        version: link:../workbuddy', ''].join(String.fromCharCode(10));
    const files = new Map([[pkgFile, pkgSource], [lockFile, lockSource]]);
    let linked = false; let failed = false;
    const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
    const fake = {
      async readFile(file) { if (!files.has(file)) throw missing(); return files.get(file); },
      async mkdir() {}, async chmod() {},
      async copyFile(from, to) { files.set(to, files.get(from)); },
      async lstat(file) { if (file !== link || !linked) throw missing(); return { isSymbolicLink: () => true }; },
      async realpath(file) { return file === link ? root : file; },
      async symlink() { linked = true; },
      async unlink(file) { if (file === link) linked = false; else if (!files.delete(file)) throw missing(); },
      async writeFile(file, value) {
        files.set(file, value);
        if (failure === 'write' && file.startsWith(lockFile) && !failed) {
          failed = true; files.set(file, value.slice(0, 12));
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        }
      },
      async rename(from, to) {
        if (failure === 'rename' && to === lockFile && !failed) { failed = true; throw Object.assign(new Error('locked'), { code: 'EBUSY' }); }
        if (!files.has(from)) throw missing(); files.set(to, files.get(from)); files.delete(from);
      },
    };
    const executable = source.replace(/^import .*;$/gm, '').replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path.join(root, 'install.mjs')).href));
    const run = new Function('fs', 'path', 'os', 'fileURLToPath', 'process', 'console', 'return (async () => {' + executable + '})()');
    await assert.rejects(run(fake, path, { homedir: () => home }, fileURLToPath, { argv: ['node', path.join(root, 'install.mjs')] }, { log() {} }));
    assert.equal(files.get(pkgFile), pkgSource, failure + ': package.json 必须恢复原文');
    assert.equal(files.get(lockFile), lockSource, failure + ': 锁文件必须恢复原文');
    assert.equal(linked, false, failure + ': 新链接必须回滚');
  }
});
