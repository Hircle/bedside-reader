// Sets a book into pages: line breaking, hyphenation, justification and page breaks.
import { ITALIC, BOLD, SUP, SUB, SMALLCAPS, MONO } from './blocks.js';
import { Hypher } from '../vendor/hypher.js';
import { enUS } from '../vendor/hyphen-en-us.js';

export const FONTS = {
  literata: ['Literata', '"Literata", Georgia, serif', 1],
  garamond: ['Garamond', '"EB Garamond", Garamond, Georgia, serif', 1.13],
  palatino: ['Palatino', 'Palatino, "Palatino Linotype", "Book Antiqua", Georgia, serif', 1],
  georgia: ['Georgia', 'Georgia, serif', 0.96],
  atkinson: ['Atkinson (extra clear)', '"Atkinson Hyperlegible", "Helvetica Neue", sans-serif', 1],
};

export async function loadFont(key) {
  const name = FONTS[key][1].split(',')[0];
  const styles = ['400', 'italic 400', '700', 'italic 700'];
  await Promise.all(styles.map(s => document.fonts.load(`${s} 20px ${name}`, 'aāé“').catch(() => {})));
}

const hypher = new Hypher(enUS);
const ctx = document.createElement('canvas').getContext('2d');
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
// Pieces a line may break after: spaces are handled apart, dashes and hyphens here.
const PIECES = /[^\u2014\u2013\-\u2026/]*[\u2014\u2013\-\u2026/]+(?=[\p{L}\p{N}“‘"'])|[^]+$/gu;

export function fontOf(style, size, family) {
  const px = style & (SUP | SUB) ? size * 0.68 : style & MONO ? size * 0.86 : size;
  const fam = style & MONO ? 'Menlo, "Courier New", monospace' : family;
  return `${style & ITALIC ? 'italic ' : ''}${style & SMALLCAPS ? 'small-caps ' : ''}${style & BOLD ? '700' : '400'} ${px.toFixed(2)}px ${fam}`;
}

const widths = new Map();
function measure(font, text) {
  let m = widths.get(font);
  if (!m) { if (widths.size > 60) widths.clear(); widths.set(font, m = new Map()); }
  let w = m.get(text);
  if (w === undefined) { ctx.font = font; m.set(text, w = ctx.measureText(text).width); }
  return w;
}

/* A unit is something a line can't break inside: { parts: [{s, f, w, link}], w, sp, off, nl } */
function unitsOf(block, size, family) {
  const units = [];
  let off = 0, sp = 0, glue = false;
  for (const [text, style, link] of block.runs) {
    const font = fontOf(style, size, family);
    for (const m of text.matchAll(/\n|[ \u2002\u2003\u2009]+|[^ \n\u2002\u2003\u2009]+/g)) {
      const s = m[0], at = off + m.index;
      if (s === '\n') { units.push({ parts: [], w: 0, sp: 0, off: at, nl: true }); glue = false; sp = 0; continue; }
      if (/^[ \u2002\u2003\u2009]/.test(s)) { sp = measure(font, ' '); glue = false; continue; }
      let from = 0;
      const pieces = CJK.test(s) ? [...s] : s.match(PIECES) ?? [s];
      for (const raw of pieces) {
        const part = { s: raw.replace(/[\u00ad\u200b]/g, ''), raw, f: style, font, link, w: 0 };
        part.w = measure(font, part.s);
        const last = units.at(-1);
        if (glue && last && !last.nl && from === 0 && !CJK.test(raw[0])) { last.parts.push(part); last.w += part.w; }
        else units.push({ parts: [part], w: part.w, sp, off: at + from });
        sp = 0; from += raw.length;
      }
      glue = !/[\u2014\u2013\-]$/.test(s);
    }
    off += text.length;
  }
  return units;
}

function hyphenate(unit, room, english) {
  if (unit.parts.length !== 1) return null;
  const p = unit.parts[0];
  let cuts;
  if (p.raw.includes('\u00ad')) cuts = p.raw.split('\u00ad');
  else {
    const m = english && /^([^\p{L}]*)([\p{Ll}\p{Lu}][\p{Ll}’']{5,})([^\p{L}]*)$/u.exec(p.s);
    if (!m) return null;
    cuts = hypher.hyphenate(m[2]);
    cuts[0] = m[1] + cuts[0];
    cuts[cuts.length - 1] += m[3];
  }
  for (let i = cuts.length - 1; i > 0; i--) {
    const head = cuts.slice(0, i).join('');
    if (head.replace(/[^\p{L}]/gu, '').length < 3) return null;
    const w = measure(p.font, head + '-');
    if (w > room) continue;
    const tail = cuts.slice(i).join(p.raw.includes('\u00ad') ? '\u00ad' : '');
    const shown = tail.replace(/\u00ad/g, '');
    return [
      { ...unit, parts: [{ ...p, s: head + '-', raw: head + '-', w }], w },
      { parts: [{ ...p, s: shown, raw: tail, w: measure(p.font, shown) }], w: measure(p.font, shown), sp: 0, off: unit.off + head.length },
    ];
  }
  return null;
}

// Break one block into lines: [{ segs: [[x, text, font, rise, link, width]], off }]
function breakLines(block, o) {
  const { size, family, width, indent = 0, align, justify, hyphens } = o;
  const units = unitsOf(block, size, family);
  const lines = [];
  let line = [], used = 0, room = width - indent;
  const emit = last => {
    if (!line.length) return;
    const gaps = line.filter((u, i) => i && u.sp).length;
    const spare = room - used;
    const spread = justify && !last && gaps && spare / gaps < size * 0.7 ? spare / gaps : 0;
    let x = (lines.length ? 0 : indent) + (align === 'c' ? spare / 2 : align === 'r' ? spare : 0);
    const segs = [];
    line.forEach((u, i) => {
      if (i && u.sp) x += u.sp + spread;
      for (const p of u.parts) {
        const rise = p.f & SUP ? -size * 0.36 : p.f & SUB ? size * 0.14 : 0;
        const prev = segs.at(-1);
        if (prev && !spread && prev[2] === p.font && prev[3] === rise && prev[4] === p.link) {
          prev[1] += (i && u.sp && p === u.parts[0] ? ' ' : '') + p.s;
          prev[5] = x + p.w - prev[0];
        } else segs.push([x, p.s, p.font, rise, p.link, p.w]);
        x += p.w;
      }
    });
    lines.push({ segs, off: line[0].off });
    line = []; used = 0; room = width;
  };
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.nl) { emit(true); continue; }
    const sp = line.length ? u.sp : 0;
    // Keep a dash on the same line as the word before it.
    const next = units[i + 1], dash = line.length && next?.parts.length === 1 && next.parts[0].s === '–' ? next.sp + next.w : 0;
    if (used + sp + u.w + dash <= room + 0.01) { line.push(u); used += sp + u.w; continue; }
    if (dash && used + sp + u.w <= room + 0.01) { emit(); i--; continue; }
    const split = o.breakWords !== false && room - used - sp > size * 1.2 ? hyphenate(u, room - used - sp, hyphens) : null;
    if (split) { line.push(split[0]); used += sp + split[0].w; units[i] = split[1]; emit(); i--; continue; }
    if (line.length) { emit(); i--; continue; }
    // A single thing wider than the line, such as a web address: cut it where it fits.
    const cut = chop(u, room);
    line.push(cut[0]); used = cut[0].w;
    if (cut[1]) { units[i] = cut[1]; emit(); i--; }
  }
  emit(true);
  return lines;
}

function chop(u, room) {
  const p = u.parts[0];
  if (u.parts.length > 1 && p.w <= room) {
    const rest = u.parts.slice(1);
    return [{ ...u, parts: [p], w: p.w }, { ...u, parts: rest, w: u.w - p.w, sp: 0, off: u.off + p.raw.length }];
  }
  const chars = [...p.s];
  let n = chars.length;
  while (n > 1 && measure(p.font, chars.slice(0, n).join('')) > room) n = Math.ceil(n * 0.9) - 1 || 1;
  if (n >= chars.length) return [u, null];
  const a = chars.slice(0, n).join(''), b = chars.slice(n).join('');
  const wb = measure(p.font, b), rest = [{ ...p, s: b, raw: b, w: wb }, ...u.parts.slice(1)];
  return [
    { ...u, parts: [{ ...p, s: a, raw: a, w: measure(p.font, a) }], w: measure(p.font, a) },
    { ...u, parts: rest, w: rest.reduce((s, r) => s + r.w, 0), sp: 0, off: u.off + a.length },
  ];
}

/* Returns pages: [{ items, b, o }]. b and o say where in the book the page starts.
   item: { y, x, segs } | { y, x, w, h, img } | { y, x, w, hr } */
export async function paginate(blocks, images, opt, alive = () => true) {
  const { width: W, height: H, size, leading, family, justify, lang } = opt;
  const LH = Math.round(size * leading);
  const rows = Math.max(6, Math.floor(H / LH));
  const english = /^en/i.test(lang || 'en');
  const pages = [];
  let page = null, y = 0;                                  // y counts rows, so facing pages line up
  const open = (b, o) => { pages.push(page = { items: [], b, o }); y = 0; };
  let plain = true, clock = performance.now();

  for (let i = 0; i < blocks.length; i++) {
    if (performance.now() - clock > 30) {
      await new Promise(r => setTimeout(r));
      if (!alive()) return null;
      clock = performance.now();
    }
    const b = blocks[i];
    if (!page || (b.brk && page.items.length)) open(i, 0);
    const opening = b.brk || (b.k === 'h' && chapterTop(blocks, i));

    if (b.k === 'hr') {
      if (y + 2 > rows) open(i, 0);
      if (y) { page.items.push({ y: (y + 1) * LH, x: W / 2, hr: 1 }); y += 2; }
      plain = true;
      continue;
    }
    if (b.k === 'img') {
      const im = images[b.img];
      if (!im) continue;
      let w = Math.min(W, im.w * Math.max(1, size / 18)), h = w * im.h / im.w;
      const max = (rows - 1) * LH;
      if (h > max) { w *= max / h; h = max; }
      let need = Math.ceil(h / LH + 0.6);
      if (y + need > rows && y) {
        const left = (rows - y) * LH - LH * 0.6;           // a slightly smaller picture beats a big gap
        if (left > h * 0.7) { w *= left / h; h = left; need = rows - y; } else open(i, 0);
      }
      const alone = need > rows * 0.8 && !y;
      const top = alone ? (rows * LH - h) / 2 : y * LH + (need * LH - h) / 2;
      page.items.push({ y: top, x: (W - w) / 2, w, h, img: b.img });
      y += need; plain = true;
      continue;
    }

    if (b.k === 'h') {
      const lvl = opening ? Math.min(b.lvl ?? 1, 2) : b.lvl ?? 3;
      const s = size * [0, 1.7, 1.45, 1.2, 1.08, 1, 1][lvl];
      const lines = breakLines({ runs: b.runs.map(r => [r[0], lvl > 2 ? r[1] | BOLD : r[1], r[2]]) },
        { size: s, family, width: W * (lvl <= 2 ? 0.9 : 1), align: lvl <= 2 ? 'c' : undefined, breakWords: false });
      const step = Math.max(LH, s * 1.22);
      const prevHead = page.items.length && blocks[i - 1]?.k === 'h';
      let before = !y ? (opening ? Math.round(rows * 0.12) : 0) : prevHead ? 0.35 : lvl <= 2 ? 2 : 1;
      const rowsFor = Math.ceil((lines.length * step) / LH);
      if (y && y + before + rowsFor + 2.5 > rows) { open(i, 0); before = 0; }
      const total = Math.ceil(before + (lines.length * step) / LH + (lvl <= 2 ? 0.8 : 0.3));
      const top = (y + total) * LH - lines.length * step - (lvl <= 2 ? 0.7 : 0.15) * LH;
      lines.forEach((l, n) => page.items.push({ y: top + n * step + step * 0.5 + s * 0.32, x: lvl <= 2 ? W * 0.05 : 0, segs: l.segs, head: lvl }));
      y += total; plain = true;
      continue;
    }

    const left = Math.min(b.ind ?? 0, 4) * size * 1.5;
    const quote = !!b.q && !b.mark;
    const centre = b.al === 'c';
    const s = b.k === 'pre' ? size * 0.95 : size;
    const indent = plain || centre || b.al === 'r' || b.mark || b.k === 'pre' || (quote && !blocks[i - 1]?.q) ? 0 : size * 1.35;
    const lines = breakLines(b, {
      size: s, family, width: W - left - (quote ? size * 1.5 : 0), indent, align: b.al,
      justify: justify && !b.al && b.k !== 'pre', hyphens: english && b.k !== 'pre',
    });
    if (!lines.length) continue;
    const setApart = quote !== !!(blocks[i - 1]?.q && !blocks[i - 1]?.mark) || !!b.mark !== !!blocks[i - 1]?.mark;
    if (y && setApart && blocks[i - 1]?.k === 'p') y = Math.min(rows, y + 0.5);
    lines.forEach((l, n) => {
      const more = lines.length - n;
      const room = Math.floor(rows - y + 0.001);
      const orphan = n === 0 && more > 1 && room === 1;
      const widow = more === 2 && room === 1;
      if (room < 1 || ((orphan || widow) && y > 2)) open(i, l.off);
      if (!page.items.length && n) { page.b = i; page.o = l.off; }
      if (n === 0 && b.mark) page.items.push({ y: y * LH + LH * 0.5 + size * 0.32, x: left - size * 0.45 - measure(fontOf(0, size, family), b.mark), segs: [[0, b.mark, fontOf(0, size, family), 0]] });
      page.items.push({ y: y * LH + LH * 0.5 + size * 0.32, x: left, segs: l.segs });
      y++;
    });
    plain = false;
  }
  return pages.filter(p => p.items.length);
}

// Is this heading part of the run of headings that opens a page?
function chapterTop(blocks, i) {
  while (i >= 0 && blocks[i].k === 'h') { if (blocks[i].brk) return true; i--; }
  return false;
}

export function pageAt(pages, b, o = 0) {
  let lo = 0, hi = pages.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1, p = pages[mid];
    if (p.b < b || (p.b === b && p.o <= o)) lo = mid; else hi = mid - 1;
  }
  return lo;
}
