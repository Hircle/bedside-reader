// Finds words in the open book. Capitals, accents and the shape of quotes and dashes make no difference.
import { textOf, mend } from './blocks.js';

const SAME = { '’': "'", '‘': "'", 'ʼ': "'", '′': "'", '“': '"', '”': '"', '„': '"', '«': '"', '»': '"', '″': '"', '–': '-', '—': '-', '‐': '-', '‑': '-', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'ł': 'l' };
const DROP = /[\p{M}\u00ad\u200b\u2060\ufeff]/gu;

const flat = s => s.toLowerCase().normalize('NFKD').replace(DROP, '').replace(/[’‘ʼ′“”„«»″–—‐‑ßæœøł]/g, c => SAME[c]).replace(/\s/g, ' ');
export const fold = s => flat(s).replace(/ +/g, ' ');

// The folded text, and for each of its characters where that came from in the original.
function foldWithMap(s) {
  let out = '';
  const from = [];
  for (let i = 0; i < s.length;) {
    const c = String.fromCodePoint(s.codePointAt(i)), f = flat(c);
    if (f && !(f === ' ' && out.endsWith(' '))) { out += f; for (let n = 0; n < f.length; n++) from.push(i); }
    i += c.length;
  }
  from.push(s.length);
  return { out, from };
}

// until: { b, o } to stop at, or null for the whole book. Returns null if alive() turns false before the end.
// Each hit is { b, o, len, before, match, after }.
export async function search(blocks, query, until, { limit = 200, alive = () => true } = {}) {
  const want = fold(mend(query)).trim(), hits = [];
  if (!want) return { hits, more: false };
  let clock = performance.now();
  for (let b = 0; b < blocks.length && !(until && b > until.b); b++) {
    if (performance.now() - clock > 10) {                // let typing and drawing through
      await new Promise(r => setTimeout(r));
      if (!alive()) return null;
      clock = performance.now();
    }
    const text = textOf(blocks[b]);
    if (!text || !fold(text).includes(want)) continue;
    const { out, from } = foldWithMap(text);
    for (let i = out.indexOf(want); i >= 0; i = out.indexOf(want, i + want.length)) {
      const o = from[i], end = from[i + want.length];
      if (until && b === until.b && o >= until.o) break;
      if (hits.length === limit) return { hits, more: true };
      hits.push({ b, o, len: end - o, ...snippet(text, o, end) });
    }
  }
  return { hits, more: false };
}

// A few words on each side, cut between words.
function snippet(text, o, end) {
  const line = s => s.replace(/\s+/g, ' ');
  let a = Math.max(0, o - 46), z = Math.min(text.length, end + 90);
  if (a) { const gap = text.slice(a, o).search(/\s/); if (gap >= 0) a += gap + 1; }
  if (z < text.length) { const gap = text.slice(end, z).search(/\s\S*$/); if (gap >= 0) z = end + gap; }
  return { before: (a ? '…' : '') + line(text.slice(a, o)), match: line(text.slice(o, end)), after: line(text.slice(end, z)) + (z < text.length ? '…' : '') };
}
