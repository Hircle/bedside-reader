// node tools/dictionary.mjs <wordnet dict folder> <folder with the .exc files>
// Builds dict/words-<letter>.json and dict/forms.json from Princeton WordNet. Only needed to rebuild them.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [wn, exc] = process.argv.slice(2);
const out = new URL('../dict/', import.meta.url).pathname;
const words = {}, forms = {}, uses = {};
// How often each word is used as a noun, verb and so on, so the likeliest meaning comes first.
const KIND = { 1: 'noun', 2: 'verb', 3: 'adjective', 4: 'adverb', 5: 'adjective' };
for (const line of readFileSync(join(wn, 'index.sense'), 'utf8').split('\n')) {
  const m = /^([a-z][a-z'-]*)%(\d)\S* \d+ \d+ (\d+)/.exec(line);
  if (m) { const k = m[1].replace(/[^a-z]/g, '') + ' ' + KIND[m[2]]; uses[k] = (uses[k] ?? 0) + +m[3]; }
}
for (const [pos, name] of [['noun', 'noun'], ['verb', 'verb'], ['adj', 'adjective'], ['adv', 'adverb']]) {
  const gloss = new Map();
  for (const line of readFileSync(join(wn, 'data.' + pos), 'utf8').split('\n')) {
    if (!/^\d/.test(line)) continue;
    gloss.set(line.slice(0, 8), line.slice(line.indexOf('|') + 1).split(/;\s*"/)[0].trim().replace(/[:;,]+$/, ''));
  }
  for (const line of readFileSync(join(wn, 'index.' + pos), 'utf8').split('\n')) {
    if (!/^[a-z][a-z'-]* /.test(line)) continue;
    const f = line.trim().split(/\s+/), n = +f[2];
    (words[f[0].replace(/[^a-z]/g, '')] ??= {})[name] ??= f.slice(-n).slice(0, 3).map(o => gloss.get(o)).filter(Boolean);
  }
  for (const line of readFileSync(join(exc, pos + '.exc'), 'utf8').split('\n')) {
    const [form, base] = line.trim().split(/\s+/);
    if (base && /^[a-z]+$/.test(form)) (forms[form] ??= []).includes(base) || forms[form].push(base);
  }
}
const shards = {};
for (const w of Object.keys(words).sort()) (shards[w[0]] ??= {})[w] = Object.entries(words[w]).filter(([, d]) => d.length)
  .sort((a, b) => (uses[w + ' ' + b[0]] ?? 0) - (uses[w + ' ' + a[0]] ?? 0));
for (const [k, v] of Object.entries(shards)) writeFileSync(join(out, `words-${k}.json`), JSON.stringify(v));
writeFileSync(join(out, 'forms.json'), JSON.stringify(forms));
console.log(Object.keys(words).length, 'words');
