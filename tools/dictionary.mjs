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
  const gloss = new Map(), names = new Map();
  for (const line of readFileSync(join(wn, 'data.' + pos), 'utf8').split('\n')) {
    if (!/^\d/.test(line)) continue;
    const id = line.slice(0, 8), f = line.split(' '), text = line.slice(line.indexOf('|') + 1).split(/;\s*"/)[0].trim().replace(/[:;,]+$/, '');
    if (/^street names? for/.test(text)) continue;
    gloss.set(id, text);
    names.set(id, Array.from({ length: parseInt(f[3], 16) }, (_, i) => f[4 + i * 2]).filter(w => /^[A-Z]/.test(w)));
  }
  for (const line of readFileSync(join(wn, 'index.' + pos), 'utf8').split('\n')) {
    if (!/^[a-z][a-z'-]* /.test(line)) continue;
    const f = line.trim().split(/\s+/), n = +f[2];
    (words[f[0].replace(/[^a-z]/g, '')] ??= {})[name] ??= f.slice(-n).filter(o => gloss.has(o)).map(o => [gloss.get(o), names.get(o).some(w => w.toLowerCase() === f[0])]);
  }
  for (const line of readFileSync(join(exc, pos + '.exc'), 'utf8').split('\n')) {
    const [form, base] = line.trim().split(/\s+/);
    if (base && /^[a-z]+$/.test(form)) (forms[form] ??= []).includes(base) || forms[form].push(base);
  }
}
// A name that shares its spelling with an everyday word gets a ^ in front, so it is only shown when the word on the
// page has a capital ("here" is also a goddess). Three meanings of each kind are plenty.
for (const kinds of Object.values(words)) {
  const ordinary = Object.values(kinds).flat().some(([, name]) => !name);
  for (const k of Object.keys(kinds)) {
    const usual = kinds[k].filter(([, name]) => !name).slice(0, 3), named = kinds[k].filter(([, name]) => name).slice(0, ordinary ? 1 : 3);
    kinds[k] = [...usual.map(([text]) => text), ...named.map(([text]) => (ordinary ? '^' : '') + text)];
  }
}
// The counts come from American texts, so British spellings borrow them.
const used = (w, kind) => Math.max(...[w, w.replace(/our/, 'or'), w.replace(/is(e|ed|ing|ation)$/, 'iz$1'), w.replace(/tre$/, 'ter'), w.replace('grey', 'gray')].map(x => uses[x + ' ' + kind] ?? 0));
const shards = {};
for (const w of Object.keys(words).filter(w => Object.values(words[w]).some(d => d.length)).sort()) (shards[w[0]] ??= {})[w] = Object.entries(words[w]).filter(([, d]) => d.length)
  .sort((a, b) => used(w, b[0]) - used(w, a[0]));
for (const [k, v] of Object.entries(shards)) writeFileSync(join(out, `words-${k}.json`), JSON.stringify(v));
writeFileSync(join(out, 'forms.json'), JSON.stringify(forms));
console.log(Object.keys(words).length, 'words');
