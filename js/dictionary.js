// Looks words up in two lists that are stored with the app: Dune words, and everyday English (WordNet).
const get = name => fetch(new URL('../dict/' + name, import.meta.url)).then(r => { if (!r.ok) throw new Error(name); return r; });
const kept = new Map();
const once = (name, read) => {
  if (!kept.has(name)) kept.set(name, get(name).then(read).catch(e => { kept.delete(name); throw e; }));
  return kept.get(name);
};
const key = s => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const bare = s => s.replace(/['’]s?$/, '');

export const isDune = book => /\bdune\b|\barrakis\b/i.test(book.title) || /\bfrank\b.*\bherbert\b|\bherbert\b.*\bfrank\b/i.test(book.author ?? '');

export const duneWords = () => once('dune.txt', async r => {
  const list = [], index = new Map();
  for (const line of (await r.text()).split('\n')) {
    if (!line.trim() || line[0] === '#') continue;
    const [names, meaning] = line.split(' | ');
    const entry = { word: names.split(', ')[0], meaning: meaning.trim() };
    list.push(entry);
    for (const n of names.split(', ')) if (!index.has(key(n))) index.set(key(n), entry);
  }
  return { list: list.sort((a, b) => a.word.localeCompare(b.word)), index };
});

const plain = w => [w, w.replace(/s$/, ''), w.replace(/es$/, '')];

// words: the words around the one pressed, words[at]. A word split over two lines has .split set on its first half.
export async function lookUp(words, at, dune) {
  const out = { from: at, to: at, word: bare(words[at].text), dune: null, english: null };
  if (dune) {
    const { index } = await duneWords();
    search: for (let n = 5; n > 0; n--) {
      for (let i = Math.max(0, at - n + 1); i <= at && i + n <= words.length; i++) {
        const k = words.slice(i, i + n).map((w, j) => key(j === n - 1 ? bare(w.text) : w.text)).join('');
        const hit = plain(k).map(x => index.get(x)).find(Boolean);
        // A phrase never runs across the end of a sentence or a comma.
        if (hit && !words.slice(i, i + n - 1).some(w => w.stop)) { Object.assign(out, { from: i, to: i + n - 1, dune: hit, word: hit.word }); break search; }
      }
    }
  }
  if (out.dune && (out.to > out.from || /^\p{Lu}/u.test(words[at].text))) return out;
  const half = words[at].split ? at : words[at - 1]?.split ? at - 1 : -1;
  if (half >= 0 && words[half + 1]) {
    const whole = words[half].text + bare(words[half + 1].text);
    out.english = await english(whole);
    if (out.english) { Object.assign(out, { from: half, to: half + 1, word: out.dune?.word ?? whole }); return out; }
  }
  out.english = await english(bare(words[at].text));
  return out;
}

// The list has no entries for little words like these, only odd ones that share their spelling (He: helium).
const LITTLE = new Set(('a an the i me my we us our you your he him his she her hers it its they them their this that these those who whom whose which what ' +
  'and or but nor if so as at by for from in into of off on onto to with is am are was were be been being do does did has had have not no').split(' '));

async function english(text) {
  const w = key(text);
  if (!w || !/^[a-z]/.test(w) || LITTLE.has(w)) return null;
  const forms = await once('forms.json', r => r.json());
  const entry = async t => {
    const list = await once(`words-${t[0]}.json`, r => r.json());
    if (!Object.hasOwn(list, t)) return null;
    // Meanings marked ^ belong to a name, such as a place, so they need a capital letter on the page.
    const senses = list[t].map(([kind, all]) => [kind, all.filter(d => d[0] !== '^' || /^\p{Lu}/u.test(text)).map(d => d.replace(/^\^/, ''))]).filter(([, all]) => all.length);
    return senses.length ? { word: t, senses } : null;
  };
  // "spoke" is most often from "speak", but it is a word of its own too: give both.
  const found = [];
  for (const t of [...(Object.hasOwn(forms, w) ? forms[w] : []), w]) if (!found.some(f => f.word === t)) found.push(await entry(t));
  const known = found.filter(Boolean);
  if (known.length) return known;
  const tries = [];
  for (const [end, put] of [['ies', 'y'], ['es', ''], ['s', ''], ['ied', 'y'], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', ''], ['iest', 'y'], ['ier', 'y'], ['est', 'e'], ['est', ''], ['er', 'e'], ['er', ''], ['ly', '']]) {
    if (!w.endsWith(end) || w.length - end.length < 2) continue;
    const stem = w.slice(0, -end.length) + put;
    tries.push(stem);
    if (!put && /([b-df-hj-np-tv-z])\1$/.test(stem)) tries.push(stem.slice(0, -1));
  }
  for (const t of tries) { const e = await entry(t); if (e) return [e]; }
  return null;
}
