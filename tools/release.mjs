// Run `node tools/release.mjs` after any change. It lists every file of the app in sw.js,
// with a version made from their contents, so iPads fetch the new copy and keep it for offline use.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const walk = p => (statSync(p).isDirectory() ? readdirSync(p).flatMap(f => walk(join(p, f))) : [p]);
const files = ['index.html', 'app.css', 'manifest.webmanifest', 'js', 'vendor', 'fonts', 'icons']
  .flatMap(p => walk(join(root, p))).map(p => relative(root, p)).filter(p => !/LICENSE|\.svg$/.test(p)).sort();
const template = readFileSync(join(root, 'tools/sw.template.js'), 'utf8');
const hash = createHash('sha256').update(template);
for (const f of files) hash.update(f).update(readFileSync(join(root, f)));
const version = hash.digest('hex').slice(0, 12);
const list = ['./', ...files.filter(f => f !== 'index.html')];
writeFileSync(join(root, 'sw.js'), template.replace('__VERSION__', version)
  .replace('/*__FILES__*/', '\n' + list.map(f => `  ${JSON.stringify(f)},`).join('\n') + '\n'));
console.log(`${files.length} files, version ${version}`);
