import * as pdfjs from '../vendor/pdf/pdf.min.js';
import {
  ITALIC, BOLD, SUP, MONO, ImportError, tidyRuns, finishChapters, tocFromHeadings, canvasImage, textOf, norm,
} from './blocks.js';

const base = new URL('../vendor/pdf/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';

export async function openPdf(buf) {
  try {
    return await pdfjs.getDocument({
      data: new Uint8Array(buf.slice(0)),               // pdf.js takes ownership, so hand it a copy
      cMapUrl: base + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: base + 'standard_fonts/',
      wasmUrl: base + 'wasm/',
      enableXfa: false,
    }).promise;
  } catch (e) {
    if (e?.name === 'PasswordException') throw new ImportError('This PDF needs a password. Save a copy without one, then import that.');
    throw new ImportError('This PDF could not be opened. It may be damaged.');
  }
}

export async function drawPdfPage(pdf, n, width, height, dpr) {
  const page = await pdf.getPage(n);
  const one = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(width / one.width, height / one.height) * dpr });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  page.cleanup();
  return canvas;
}

export async function importPdf(buf, progress) {
  const pdf = await openPdf(buf);
  try {
    const images = {}, pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      progress?.((n - 1) / pdf.numPages);
      pages.push(await readPage(pdf, n, images));
    }
    const info = (await pdf.getMetadata().catch(() => null))?.info ?? {};
    const cover = await canvasImage(await drawPdfPage(pdf, 1, 1100, 1400, 1));

    const chars = pages.reduce((s, p) => s + p.lines.reduce((a, l) => a + l.text.length, 0), 0);
    const reflow = chars / pdf.numPages > 200;
    let blocks = reflow ? toBlocks(pages) : [];
    // The first page is shown as the cover, so don't repeat it when it is only a title.
    if (textLength(blocks.filter(b => b.pg === 1)) < 400) blocks = blocks.filter(b => b.pg !== 1);

    const outline = await readOutline(pdf);
    let toc = blocks.length ? matchOutline(outline, blocks) : [];
    if (blocks.length && !toc.length) toc = tocFromHeadings(blocks);
    finishChapters(blocks, toc);
    if (blocks[0]) blocks[0].brk = 1;

    const title = info.Title?.trim() ?? '';
    return {
      title: /^(untitled|microsoft word|.*\.(docx?|indd|tex|pdf|dvi|qxd)$)/i.test(title) ? '' : title,
      author: info.Author?.trim() ?? '', lang: info.Language ?? 'en',
      cover, blocks, toc, images: blocks.length ? images : {},
      numPages: pdf.numPages,
      pdfToc: outline.length ? outline : toc.map(t => ({ title: t.title, depth: t.depth, pg: blocks[t.b].pg })),
    };
  } finally { pdf.loadingTask.destroy(); }
}

const textLength = blocks => blocks.reduce((s, b) => s + textOf(b).length, 0);

/* ---------- one page: positioned text to lines, plus pictures ---------- */

async function readPage(pdf, n, images) {
  const page = await pdf.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();              // also loads fonts, which tell us bold and italic
  const tc = await page.getTextContent();
  const styles = new Map();
  const styleOf = name => {
    if (!styles.has(name)) {
      let f = 0;
      try {
        const font = page.commonObjs.get(name);
        const id = font?.name ?? '';
        if (font?.italic || /ital|obli|(cmti|cmmi|sfti)\d/i.test(id)) f |= ITALIC;
        if (font?.bold || font?.black || /bold|black|heavy|semibd|(cmbx|sfbx)\d/i.test(id)) f |= BOLD;
        if (/mono|courier|(cmtt|sftt)\d/i.test(id)) f |= MONO;
      } catch { /* font never used for drawing */ }
      styles.set(name, f);
    }
    return styles.get(name);
  };

  const lines = [];
  let line = null;
  for (const it of tc.items) {
    if (it.str === undefined) continue;
    const m = pdfjs.Util.transform(vp.transform, it.transform);
    const size = Math.hypot(m[2], m[3]);
    if (!size || Math.abs(m[1]) > Math.abs(m[0]) * 0.1) continue;      // sideways text
    if (!it.str) { if (it.hasEOL && line) line.done = true; continue; }
    const x = m[4], y = m[5], w = it.width;
    if (!it.str.trim()) { if (line) line.gap = true; continue; }
    const small = line && size < line.size * 0.85;
    const sameLine = line && Math.abs(y - line.y) < Math.max(size, line.size) * (small ? 0.6 : 0.35)
      && x > line.x1 - size && x < line.x1 + size * 4;
    if (!sameLine) {
      line = { x0: x, x1: x, y, size, runs: [], pg: n };
      lines.push(line);
    } else if (line.gap || x - line.x1 > size * 0.17) {
      line.runs.push([' ', line.runs.at(-1)?.[1] & ~SUP]);
    }
    if (size > line.size) { line.size = size; line.y = y; }
    line.gap = false;
    let f = styleOf(it.fontName);
    if (sameLine && small && y < line.y - size * 0.15) f |= SUP;
    line.runs.push([it.str, f]);
    line.x1 = Math.max(line.x1, x + w);
  }
  for (const l of lines) { l.runs = tidyRuns(l.runs); l.text = l.runs.map(r => r[0]).join(''); }
  const kept = lines.filter(l => l.text);

  const chars = kept.reduce((s, l) => s + l.text.length, 0);
  const spots = pictures(ops, vp).filter(b => chars < 40 || b.w < vp.width * 0.9 || b.h < vp.height * 0.8);
  if (spots.length && spots.length < 12 && Object.keys(images).length < 300) {
    const shot = await drawPdfPage(pdf, n, vp.width, vp.height, 2);
    for (const s of spots) {
      const c = document.createElement('canvas');
      c.width = Math.round(s.w * 2); c.height = Math.round(s.h * 2);
      c.getContext('2d').drawImage(shot, -s.x * 2, -s.y * 2);
      const id = 'p' + Object.keys(images).length;
      images[id] = await canvasImage(c);
      s.img = id;
    }
    shot.width = shot.height = 0;
  }
  page.cleanup();
  return { n, w: vp.width, h: vp.height, lines: kept, pics: spots.filter(s => s.img) };
}

function pictures(ops, vp) {
  const { OPS, Util } = pdfjs;
  const out = [], stack = [];
  let ctm = vp.transform;
  ops.fnArray.forEach((fn, i) => {
    const a = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = Util.transform(ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a?.[0]) ctm = Util.transform(ctm, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]];
      const ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]];
      const x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys));
      const w = Math.min(vp.width, Math.max(...xs)) - x, h = Math.min(vp.height, Math.max(...ys)) - y;
      if (w < vp.width * 0.12 || h < 30) return;
      const last = out.at(-1);                          // pictures are often stored as strips
      if (last && Math.abs(last.x - x) < 2 && Math.abs(last.w - w) < 2 && Math.abs(last.y + last.h - y) < 2) last.h += h;
      else out.push({ x, y, w, h });
    }
  });
  return out;
}

/* ---------- lines to paragraphs, headings and pictures ---------- */

function toBlocks(pages) {
  const all = pages.flatMap(p => p.lines);
  const weight = new Map();
  for (const l of all) { const s = Math.round(l.size * 2) / 2; weight.set(s, (weight.get(s) ?? 0) + l.text.length); }
  const body = [...weight].sort((a, b) => b[1] - a[1])[0][0];

  dropRunningHeads(pages, body);

  const gaps = [];
  for (const p of pages) p.lines.forEach((l, i) => {
    const d = l.y - (p.lines[i - 1]?.y ?? Infinity);
    if (d > 0 && d < body * 3 && Math.abs(l.size - body) < 1) gaps.push(d);
  });
  gaps.sort((a, b) => a - b);
  const pitch = gaps[gaps.length >> 1] || body * 1.3;

  const out = [];
  let para = null;
  const close = () => { if (para) out.push(finishPara(para, body)); para = null; };

  for (const p of pages) {
    const pics = [...p.pics].sort((a, b) => a.y - b.y);
    p.lines.forEach((l, i) => {
      while (pics.length && pics[0].y < l.y && pics[0].x < l.x1 && pics[0].x + pics[0].w > l.x0) {
        close(); out.push({ k: 'img', img: pics.shift().img, pg: p.n });
      }
      const col = p.lines.filter(o => Math.abs(o.size - l.size) < 1 && Math.abs(o.x0 - l.x0) < body * 5);
      l.left = Math.min(...col.map(o => o.x0));
      l.right = col.map(o => o.x1).sort((a, b) => b - a)[Math.floor(col.length * 0.1)];
      const prev = para?.lines.at(-1);
      if (prev && startsParagraph(prev, l, p.lines[i + 1], body, pitch)) close();
      para ??= { lines: [], pg: p.n };
      para.lines.push(l);
    });
    if (pics.length) { close(); for (const s of pics) out.push({ k: 'img', img: s.img, pg: p.n }); }
  }
  close();
  return out;
}

function dropRunningHeads(pages, body) {
  // Page numbers vary, so digits are ignored, except in "Chapter 3", which may be a real heading.
  const key = l => CHAPTER.test(l.text) ? l.text.toLowerCase() : l.text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ');
  const edge = p => {
    const s = [...p.lines].sort((a, b) => a.y - b.y);
    return [...s.slice(0, 2).filter(l => l.y < p.h * 0.14), ...s.slice(-2).filter(l => l.y > p.h * 0.86)];
  };
  const seen = new Map();
  for (const p of pages) for (const k of new Set(edge(p).map(key))) seen.set(k, (seen.get(k) ?? 0) + 1);
  for (const p of pages) {
    const drop = new Set(edge(p).filter(l => (l.size < body * 1.2 && seen.get(key(l)) >= 3) || /^[\s\-–—|]*(\d{1,4}|[ivxlc]{1,7})[\s\-–—|.]*$/i.test(l.text)));
    p.lines = p.lines.filter(l => !drop.has(l));
  }
}

const ENDS = /[.!?:;…]["'”’»)\]]*\d*$/;

function startsParagraph(a, b, next, body, pitch) {
  if (Math.abs(a.size - b.size) > Math.max(a.size, b.size) * 0.08) return true;
  const indent = b.x0 - b.left;
  const em = body;
  const short = a.x1 < a.right - em * 2.5;
  if (a.pg !== b.pg || b.y < a.y - em) {                 // carried on to the next page or column
    if (/[-\u00ad]$/.test(a.text) || /^\p{Ll}/u.test(b.text)) return false;
    return ENDS.test(a.text) ? short || indent > em * 0.6 : short;
  }
  if (b.y - a.y > Math.max(pitch, a.size * 1.2) * 1.4) return true;
  if (indent > em * 0.6 && b.x0 - a.x0 > em * 0.6 && (!next || next.x0 < b.x0 - em * 0.6)) return true;
  if (indent > em * 0.6 && a.x0 - a.left > em * 0.6 && Math.abs(indent - (a.x0 - a.left)) < 1 && (!next || next.x0 < b.x0 - 1)) return true;
  if (/^([•●▪◦‣]|\(?\d{1,2}[.)])\s/.test(b.text) && short) return true;
  return short && ENDS.test(a.text);
}

const CHAPTER = /^(chapter|part|book|prologue|epilogue|introduction|preface|foreword|afterword|appendix|acknowledge?ments)\b/i;

function finishPara({ lines, pg }, body) {
  const runs = [];
  lines.forEach((l, i) => {
    const prev = runs.at(-1);
    if (i) {
      if (/\p{L}[-\u00ad]$/u.test(prev[0]) && /^\p{Ll}/u.test(l.text)) prev[0] = prev[0].slice(0, -1);
      else runs.push([' ', prev[1] & ~SUP]);
    }
    for (const r of l.runs) runs.push([...r]);
  });
  const b = { k: 'p', runs: tidyRuns(runs), pg };
  const text = textOf(b), first = lines[0];
  const size = first.size / body;
  const allBold = b.runs.every(r => r[1] & BOLD);
  const caps = text === text.toUpperCase() && /\p{L}{3}/u.test(text);
  const label = lines.length <= 2 && text.length < 70 && CHAPTER.test(text) && !/[.,;]$/.test(text);
  const middle = lines.every(l => l.x0 - l.left > body && Math.abs((l.x0 - l.left) - (l.right - l.x1)) < body * 2);
  let lvl = 0;
  if (/\p{L}|\d/u.test(text) && text.length < 160) {
    if (size >= 1.6) lvl = 1;
    else if (size >= 1.25) lvl = 2;
    else if (label && (allBold || caps || size >= 1.08 || lines.length === 1)) lvl = 1;
    else if (size >= 1.12 && text.length < 90) lvl = 3;
    else if (allBold && lines.length <= 2 && text.length < 90 && !/[.,;]$/.test(text)) lvl = 3;
  }
  if (lvl) { b.k = 'h'; b.lvl = lvl; b.runs.forEach(r => { r[1] &= ~BOLD; }); }
  else if (middle && lines.length <= 3) b.al = 'c';
  const bullet = !lvl && /^([•●▪◦‣]|\(?\d{1,2}[.)])\s+/.exec(text);
  if (bullet && b.runs[0][0].length >= bullet[0].length) {
    b.mark = bullet[1].replace(/[●▪◦‣]/, '•'); b.ind = 1;
    b.runs[0][0] = b.runs[0][0].slice(bullet[0].length);
    b.runs = tidyRuns(b.runs);
  }
  return b;
}

/* ---------- contents ---------- */

async function readOutline(pdf) {
  const out = [];
  const walk = async (items, depth) => {
    for (const it of items ?? []) {
      try {
        const dest = typeof it.dest === 'string' ? await pdf.getDestination(it.dest) : it.dest;
        const ref = dest?.[0];
        const pg = typeof ref === 'number' ? ref + 1 : ref ? await pdf.getPageIndex(ref) + 1 : 0;
        if (pg && it.title.trim()) out.push({ title: it.title.trim().replace(/\s+/g, ' '), depth, pg });
      } catch { /* a contents entry that points nowhere */ }
      await walk(it.items, depth + 1);
    }
  };
  await walk(await pdf.getOutline().catch(() => null), 0);
  return out;
}

function matchOutline(outline, blocks) {
  let from = 0;
  const out = [];
  for (const t of outline) {
    const start = blocks.findIndex((b, i) => i >= from && b.pg >= t.pg);
    if (start < 0) continue;
    const want = norm(t.title);
    let hit = start;
    for (let i = start; i < blocks.length && blocks[i].pg <= t.pg; i++) {
      const have = norm(textOf(blocks[i]));
      if (have && have.length < 200 && (have === want || (have.length > 3 && (want.includes(have) || have.includes(want)) && blocks[i].k === 'h'))) { hit = i; break; }
    }
    if (blocks[hit].k === 'p' && norm(textOf(blocks[hit])) === want) { blocks[hit].k = 'h'; blocks[hit].lvl = Math.min(t.depth + 1, 3); }
    from = hit;
    out.push({ title: t.title, depth: t.depth, b: hit });
  }
  return out;
}
