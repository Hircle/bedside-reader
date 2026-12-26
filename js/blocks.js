// The one format every book is turned into, whether it came from an EPUB or a PDF.
//
// block: { k: 'p' | 'h' | 'img' | 'hr' | 'pre',
//          runs: [[text, styleBits, linkTarget?], ...],
//          lvl   heading level 1-6      al    'c' | 'r'
//          ind   left indent steps      mark  list marker
//          q     1 when quoted          brk   1 to start a new page
//          img   image id               pg    PDF page it came from }
export const ITALIC = 1, BOLD = 2, SUP = 4, SUB = 8, SMALLCAPS = 16, MONO = 32;

export const textOf = b => (b.runs ? b.runs.map(r => r[0]).join('') : '');
export const norm = s => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

export class ImportError extends Error {}

// Tidy the text of a book as it opens. prev and next are the characters on either side of s.
//  - Badly converted books hold a stray "?" where a hyphen may break a line ("bird-?bright"), or a stray space.
//  - Spaced dots become one … that can't stretch or split over two lines.
//  - Long dashes become shorter ones with a space on each side.
//  - Typewriter quotes become curly ones.
export function mend(s, prev = '', next = '') {
  if (/["']/.test(s)) s = curlQuotes(s, prev, next);
  if (/[?\ufffd]/.test(s)) {
    s = s.replace(/([\p{L}\p{N}][-\u2010\u2011])[?\ufffd]+(?=[\p{L}\p{N}]|$)/gu, (m, a, at) => (at + m.length < s.length || /[\p{L}\p{N}]/u.test(next) ? a : m));
    if (/[-\u2010\u2011]$/.test(prev)) s = s.replace(/^[?\ufffd]+(?=[\p{L}\p{N}])/u, '');
  }
  s = s.replace(/(\p{L}-) (?!(?:and|or|to|nor|but|as|in|than|through|und|oder|et|ou)\b)(?=\p{Ll}{2})/gu, '$1');
  s = s.replace(/[ \u00a0\u2009\u202f]*\.(?:[ \u00a0\u2009\u202f]?\.){2,}/g, '…').replace(/[ \u00a0\u2009\u202f]+…/g, '…');
  return s.replace(/([ \u00a0\u2009\u202f]*)(?:\u2014|\u2015|(?<!-)--(?!-))([ \u00a0\u2009\u202f]*)/g, (m, l, r, at, all) => {
    const before = at ? all[at - 1] : l ? 'x' : prev.slice(-1), after = at + m.length < all.length ? all[at + m.length] : r ? 'x' : next[0] ?? '';
    // No space where a speaker breaks off ("But –”) or a line opens with a dash.
    const left = l || (before && !/[\s“‘"'(\[–—]/.test(before) && after && !/[\s”’"'.,;:!?)\]–—]/.test(after)) ? ' ' : '';
    const right = r || (after && !/[\s”’"'.,;:!?)\]–—]/.test(after) && before && !/[\s“‘"'(\[–—]/.test(before)) ? ' ' : '';
    return left + '–' + right;
  });
}
// Contractions that start with an apostrophe, which must not be taken for an opening quote.
const CLIPPED = /^(?:tis|twas|twere|twill|twould|em|cause|til|till|bout|round|ere|n|\d\ds?)(?![\p{L}\p{N}])/iu;

function curlQuotes(s, prev, next) {
  const around = (at, all) => [at ? all[at - 1] : prev.slice(-1), at + 1 < all.length ? all[at + 1] : next[0] ?? ''];
  s = s.replace(/"/g, (m, at, all) => {
    const [before, after] = around(at, all);
    if (/^[\s(\[{‘“']?$/.test(before)) return !after || /\s/.test(after) ? m : '“';
    return /[–—-]/.test(before) && /[\p{L}\p{N}…'‘]/u.test(after) ? '“' : '”';
  });
  return s.replace(/'/g, (m, at, all) => {
    const [before, after] = around(at, all);
    if (!/^[\s(\[{“"–—]?$/.test(before)) return '’';
    if (!/[\p{L}\p{N}…]/u.test(after)) return before && !/\s/.test(before) ? '’' : m;
    const rest = all.slice(at + 1);
    // An opening quote has a partner further on. Without one it stands for missing letters ('ave).
    return !CLIPPED.test(rest) && /[^\s]'(?![\p{L}\p{N}])/u.test(rest) ? '‘' : '’';
  });
}
export function mendBook({ blocks, toc }) {
  for (const b of blocks) {
    if (!b.runs || b.k === 'pre') continue;
    const raw = b.runs.map(r => r[0]);
    b.runs.forEach((r, i) => { if (!(r[1] & MONO)) r[0] = mend(raw[i], raw[i - 1], raw[i + 1]); });
    b.runs = b.runs.filter(r => r[0]);
  }
  for (const t of toc) t.title = mend(t.title);
}

// Merge neighbouring runs of the same style and tidy white space.
export function tidyRuns(runs, keepSpace = false) {
  const out = [];
  let space = true;
  for (let [text, style, link] of runs) {
    if (!keepSpace) {
      text = text.replace(/[ \t\r\f]+/g, ' ').replace(/ ?\n ?/g, '\n');
      if (space) text = text.replace(/^ +/, '');
    }
    if (!text) continue;
    space = /[ \n]$/.test(text);
    const last = out.at(-1);
    if (last && last[1] === style && last[2] === link) last[0] += text;
    else out.push(link === undefined ? [text, style] : [text, style, link]);
  }
  while (out.length) {
    const last = out.at(-1);
    last[0] = last[0].replace(/[ \n]+$/, '');
    if (last[0]) break;
    out.pop();
  }
  return out;
}

// Give chapters their own page, and make sure each one opens with a heading.
export function finishChapters(blocks, toc) {
  for (const entry of toc) {
    const want = norm(entry.title);
    if (!want) continue;
    for (let i = entry.b; i < Math.min(entry.b + 4, blocks.length); i++) {
      const b = blocks[i];
      if (b.k === 'h') break;
      if (b.k === 'p' && textOf(b).length < 160 && norm(textOf(b)) === want) {
        b.k = 'h'; b.lvl = Math.min(entry.depth + 1, 3); delete b.ind; delete b.q;
        break;
      }
    }
    const b = blocks[entry.b];
    if (!b || b.brk || entry.depth > 1 || b.k !== 'h') continue;
    // "Part One" directly followed by "Chapter 1" stays on one page.
    let i = entry.b - 1, body = false;
    for (; i >= 0; i--) {
      if (blocks[i].k !== 'h') { body = true; break; }
      if (blocks[i].brk) break;
    }
    if (body) b.brk = 1;
  }
  return toc;
}

export function tocFromHeadings(blocks) {
  const heads = blocks.map((b, i) => [b, i]).filter(([b]) => b.k === 'h' && textOf(b).length < 120);
  for (let max = 1; max <= 4; max++) {
    const some = heads.filter(([b]) => b.lvl <= max);
    if (some.length >= 4) {
      const min = Math.min(...some.map(([b]) => b.lvl));
      return some.map(([b, i]) => ({ title: textOf(b).replace(/\n/g, ' '), depth: b.lvl - min, b: i }));
    }
  }
  return heads.filter(([b]) => b.lvl <= 3).map(([b, i]) => ({ title: textOf(b).replace(/\n/g, ' '), depth: 0, b: i }));
}

// Decode an image, note its size, and shrink very large ones.
export async function readImage(buf, type, maxSide = 2000) {
  const url = URL.createObjectURL(new Blob([buf], { type }));
  try {
    const im = new Image();
    im.src = url;
    await new Promise((ok, no) => { im.onload = ok; im.onerror = no; });
    let w = im.naturalWidth || 800, h = im.naturalHeight || 1000;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    if (scale === 1 && !/svg/.test(type)) return { buf, type, w, h };
    w = Math.round(w * scale); h = Math.round(h * scale);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    const png = /svg|png|gif|webp/.test(type);
    g.drawImage(im, 0, 0, w, h);
    return { ...(await canvasImage(c, png ? 'image/png' : 'image/jpeg')), w, h };
  } catch { return null; }
  finally { URL.revokeObjectURL(url); }
}

export async function canvasImage(canvas, type = 'image/jpeg') {
  const blob = await new Promise(r => canvas.toBlob(r, type, 0.88));
  const out = { buf: await blob.arrayBuffer(), type, w: canvas.width, h: canvas.height };
  canvas.width = canvas.height = 0;     // iPad Safari frees canvas memory only when told
  return out;
}
