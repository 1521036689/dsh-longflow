import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
const core = (await Promise.all(['src/render-core.js', 'src/diagnostics.js', 'src/ended-fold.js'].map(file => fs.readFile(path.join(root, file), 'utf8')))).join('\n').replaceAll('export function ', 'function ');
const css = await fs.readFile(path.join(root, 'src/client.css'), 'utf8');
const runtime = (await fs.readFile(path.join(root, 'src/client-runtime.js'), 'utf8')).replace('/* RENDER_CORE */', core).replace("'__LONGFLOW_CSS__'", JSON.stringify(css));
const out = path.join(root, 'client.js');
if (process.argv.includes('--check')) {
  if (await fs.readFile(out, 'utf8') !== runtime) throw new Error('client.js 与源码不一致，请运行 npm run build');
  console.log('client.js 与源码一致：' + Buffer.byteLength(runtime) + ' 字节');
  process.exit(0);
}
try {
  await fs.access(out);
  const backup = path.join(root, 'backup', 'client-' + Date.now() + '.js');
  await fs.mkdir(path.dirname(backup), { recursive: true });
  await fs.copyFile(out, backup, 1); await fs.chmod(backup, 0o444);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
await fs.writeFile(out, runtime, 'utf8');
console.log('client.js 已构建：' + Buffer.byteLength(runtime) + ' 字节');
