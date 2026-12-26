import { unzip } from '../vendor/fflate.js';
import {
  ITALIC, BOLD, SUP, SUB, SMALLCAPS, MONO, ImportError,
  tidyRuns, finishChapters, tocFromHeadings, readImage, textOf,
} from './blocks.js';

const FONT_SCRAMBLING = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];
const BLOCK = new Set(('address article aside blockquote body center dd details div dl dt fieldset figcaption figure ' +
  'footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul').split(' '));
const SKIP = new Set('script style head template audio video object iframe math annotation noscript button input select textarea rp rt'.split(' '));
SKIP.delete('math');

const local = el => el.localName?.toLowerCase();
const all = (root, name) => [...root.getElementsByTagNameNS('*', name)];
const attr = (el, name) => el.getAttribute(name) ?? '';

export async function importEpub(buf, progress) {
  const files = await openZip(buf);
  const read = path => {
    const data = files.get(path) ?? files.get(path.toLowerCase());
    return data && new TextDecoder(encodingOf(data)).decode(data);
  };

  checkProtection(read, files);

  const container = parseXml(read('META-INF/container.xml'));
  let opfPath = container && all(container, 'rootfile').map(r => attr(r, 'full-path'))[0];
  opfPath ||= [...files.keys()].find(p => p.endsWith('.opf'));
  const opf = opfPath && parseXml(read(opfPath));
  if (!opf) throw new ImportError('This EPUB is damaged: its table of files is missing.');

  const meta = name => all(opf, name).map(e => e.textContent.trim()).filter(Boolean);
  const manifest = new Map();
  for (const it of all(opf, 'item')) {
    manifest.set(attr(it, 'id'), {
      path: resolve(opfPath, attr(it, 'href')).path, type: attr(it, 'media-type'), props: attr(it, 'properties').split(/\s+/),
    });
  }
  const typeOf = new Map([...manifest.values()].map(m => [m.path, m.type]));
  const nav = [...manifest.values()].find(m => m.props.includes('nav'));
  const spine = all(opf, 'itemref').map(r => manifest.get(attr(r, 'idref'))).filter(Boolean);
  const ncx = manifest.get(attr(all(opf, 'spine')[0] ?? opf, 'toc')) ?? [...manifest.values()].find(m => m.type === 'application/x-dtbncx+xml');

  const images = {}, imageIds = new Map();
  const loadImage = async path => {
    if (imageIds.has(path)) return imageIds.get(path);
    const data = files.get(path) ?? files.get(path.toLowerCase());
    const img = data && await readImage(data.slice().buffer, typeOf.get(path) || guessType(path));
    const id = img ? 'i' + imageIds.size : null;
    if (img) images[id] = img;
    imageIds.set(path, id);
    return id;
  };

  // Cover: EPUB 3 marks it, EPUB 2 names it in a meta tag, and some only link to it.
  let cover = null;
  const coverMeta = all(opf, 'meta').find(m => attr(m, 'name') === 'cover');
  const coverItem = [...manifest.values()].find(m => m.props.includes('cover-image'))
    ?? (coverMeta && manifest.get(attr(coverMeta, 'content')))
    ?? [...manifest].find(([id, m]) => /cover/i.test(id) && m.type.startsWith('image/'))?.[1];
  if (coverItem?.type.startsWith('image/')) cover = images[await loadImage(coverItem.path)] ?? null;

  const blocks = [], anchors = new Map(), starts = new Map();
  for (let i = 0; i < spine.length; i++) {
    progress?.(i / spine.length);
    const { path, type } = spine[i];
    starts.set(path, blocks.length);
    if (nav && path === nav.path) continue;           // the app has its own contents list
    if (type?.startsWith('image/')) {
      const id = await loadImage(path);
      if (id) blocks.push({ k: 'img', img: id, brk: 1 });
      continue;
    }
    const src = read(path);
    const doc = src && parseHtml(src);
    if (!doc) continue;
    const section = readDocument(doc, path, stylesFor(doc, path, read), blocks.length, anchors);
    for (const b of section) if (b.k === 'img') b.img = await loadImage(b.src), delete b.src;
    const kept = section.filter(b => b.k !== 'img' || b.img);
    if (kept.length !== section.length) shiftAnchors(anchors, section, kept, blocks.length);
    // An opening page that is just the cover picture becomes the cover itself.
    if (blocks.length === 0 && kept.length === 1 && kept[0].k === 'img') {
      cover ??= images[kept[0].img];
      for (const [k] of anchors) anchors.set(k, 0);
      continue;
    }
    if (kept.length) kept[0].brk = 1;
    blocks.push(...kept);
    if (i % 4 === 3) await new Promise(r => setTimeout(r));
  }
  if (!blocks.length) throw new ImportError('No readable text was found in this EPUB.');

  const find = ({ path, frag }) => {
    const b = (frag ? anchors.get(path + '#' + frag) : undefined) ?? starts.get(path);
    return b === undefined ? undefined : Math.min(b, blocks.length - 1);
  };
  for (const b of blocks) {
    for (const r of b.runs ?? []) if (r[2] !== undefined) {
      const to = find(r[2]);
      if (to === undefined) r.length = 2; else r[2] = to;
    }
  }

  let toc = [];
  if (nav) toc = readNav(parseHtml(read(nav.path) ?? ''), nav.path);
  if (!toc.length && ncx) toc = readNcx(parseXml(read(ncx.path)), ncx.path);
  toc = toc.map(t => ({ title: t.title, depth: t.depth, b: find(t) })).filter(t => t.b !== undefined);
  toc.forEach((t, i) => { if (i && t.b < toc[i - 1].b) t.b = toc[i - 1].b; });
  if (!toc.length) toc = tocFromHeadings(blocks);
  finishChapters(blocks, toc);

  return {
    title: meta('title')[0] ?? '', author: meta('creator').join(', '), lang: meta('language')[0] ?? 'en',
    cover, blocks, toc, images,
  };
}

function openZip(buf) {
  return new Promise((ok, no) => {
    unzip(new Uint8Array(buf), { filter: f => !/\.(mp3|m4a|mp4|m4v|ogg|wav|webm|ttf|otf|woff2?)$/i.test(f.name) }, (err, out) => {
      if (err) return no(new ImportError('This file could not be opened. It may be damaged or not really an EPUB.'));
      const files = new Map();
      for (const [name, data] of Object.entries(out)) {
        files.set(name, data);
        if (!files.has(name.toLowerCase())) files.set(name.toLowerCase(), data);
      }
      ok(files);
    });
  });
}

function checkProtection(read, files) {
  const enc = read('META-INF/encryption.xml');
  const locked = enc && all(parseXml(enc) ?? document.createElement('i'), 'EncryptedData').some(d =>
    all(d, 'EncryptionMethod').some(m => !FONT_SCRAMBLING.includes(attr(m, 'Algorithm'))));
  if (locked || files.has('META-INF/sinf.xml')) {
    throw new ImportError('This book is copy-protected by the shop it came from, so only that shop’s app can open it.');
  }
}

const encodingOf = d => (d[0] === 0xff && d[1] === 0xfe ? 'utf-16le' : d[0] === 0xfe && d[1] === 0xff ? 'utf-16be'
  : /encoding=["'](?:iso-8859-1|windows-1252|latin-?1)["']/i.test(String.fromCharCode(...d.subarray(0, 100))) ? 'windows-1252' : 'utf-8');
const guessType = p => ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' })[p.split('.').pop().toLowerCase()] ?? 'image/jpeg';

function parseXml(src) {
  if (!src) return null;
  const doc = new DOMParser().parseFromString(src.replace(/^\s+/, ''), 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? new DOMParser().parseFromString(src, 'text/html') : doc;
}
function parseHtml(src) {
  // Strict parsing keeps EPUB's self-closed tags right; sloppy files fall back to HTML rules.
  const doc = new DOMParser().parseFromString(src.replace(/^\s+/, ''), 'application/xhtml+xml');
  return doc.getElementsByTagName('parsererror').length ? new DOMParser().parseFromString(src, 'text/html') : doc;
}

function resolve(from, href) {
  try {
    const u = new URL(href, 'http://book/' + from.split('/').map(encodeURIComponent).join('/'));
    if (u.host !== 'book') return { path: '', frag: '' };
    return { path: decodeURIComponent(u.pathname.slice(1)), frag: decodeURIComponent(u.hash.slice(1)) };
  } catch { return { path: '', frag: '' }; }
}

function shiftAnchors(anchors, before, after, base) {
  const kept = new Set(after);
  const map = [];
  let n = 0;
  for (const b of before) { map.push(n); if (kept.has(b)) n++; }
  for (const [k, v] of anchors) if (v >= base) anchors.set(k, base + (map[v - base] ?? n));
}

/* ---------- the few parts of a book's own CSS that carry meaning ---------- */

function stylesFor(doc, path, read) {
  let css = '';
  for (const l of all(doc, 'link')) if (/stylesheet/i.test(attr(l, 'rel'))) css += '\n' + (read(resolve(path, attr(l, 'href')).path) ?? '');
  for (const s of all(doc, 'style')) css += '\n' + s.textContent;
  const found = new Map();
  if (css.trim()) {
    const el = document.createElement('style');
    el.media = 'not all';                              // parsed, never applied to the app
    el.textContent = css.replace(/@import[^;]*;/g, '').replace(/url\([^)]*\)/g, 'none');
    document.head.append(el);
    try { applyRules(el.sheet.cssRules, doc, found); } catch { /* a broken stylesheet only costs styling */ }
    el.remove();
  }
  return el => {
    const got = {};
    for (const [, , p] of (found.get(el) ?? []).sort((a, b) => a[0] - b[0] || a[1] - b[1])) Object.assign(got, p);
    if (el.getAttribute('style')) {
      const probe = document.createElement('i');
      probe.style.cssText = el.getAttribute('style').replace(/url\([^)]*\)/g, 'none');
      Object.assign(got, pick(probe.style));
    }
    return got;
  };
}

const PROPS = ['fontStyle', 'fontWeight', 'textAlign', 'display', 'fontVariant', 'fontVariantCaps', 'textTransform', 'fontSize', 'marginLeft', 'verticalAlign'];
function pick(style) {
  const out = {};
  for (const p of PROPS) if (style[p]) out[p] = style[p];
  return out;
}
let order = 0;
function applyRules(rules, doc, found) {
  for (const rule of rules) {
    if (!rule.selectorText || !rule.style) continue;
    const props = pick(rule.style);
    if (!Object.keys(props).length) continue;
    for (const sel of rule.selectorText.split(',')) {
      const weight = (sel.match(/#/g)?.length ?? 0) * 100 + (sel.match(/[.[:]/g)?.length ?? 0) * 10 + (sel.match(/(^|[\s>+~])[a-z]/gi)?.length ?? 0);
      let els;
      try { els = doc.querySelectorAll(sel); } catch { continue; }
      for (const el of els) (found.get(el) ?? found.set(el, []).get(el)).push([weight, order++, props]);
    }
  }
}

/* ---------- page markup to blocks ---------- */

function readDocument(doc, path, styleOf, base, anchors) {
  const out = [];
  let runs = [], shape = {};
  const flush = () => {
    const tidy = tidyRuns(runs, shape.k === 'pre');
    runs = [];
    if (!tidy.length) return;
    const b = { k: shape.k ?? 'p', runs: tidy };
    for (const key of ['lvl', 'al', 'ind', 'q', 'mark']) if (shape[key]) b[key] = shape[key];
    const len = textOf(b).length;
    if (b.k === 'p' && shape.size >= 1.25 && len < 90 && (b.al === 'c' || tidy.every(r => r[1] & BOLD))) { b.k = 'h'; b.lvl = shape.size >= 1.6 ? 1 : 2; }
    if (b.k === 'h') { delete b.ind; delete b.q; tidy.forEach(r => { r[1] &= ~BOLD; }); }
    delete shape.mark;
    out.push(b);
  };
  const anchor = id => { if (id && !anchors.has(path + '#' + id)) anchors.set(path + '#' + id, base + out.length); };

  const walk = (node, st) => {
    if (node.nodeType === 3 || node.nodeType === 4) {
      let t = node.data;
      if (shape.k !== 'pre') t = t.replace(/[\n\t]+/g, ' ');
      if (st.upper) t = t.toUpperCase();
      if (t) runs.push(st.link === undefined ? [t, st.f] : [t, st.f, st.link]);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = local(node);
    if (SKIP.has(tag)) return;
    const css = styleOf(node);
    if (css.display === 'none' || node.hasAttribute('hidden')) return;
    const epubType = attr(node, 'epub:type');
    if (/pagebreak/.test(epubType + attr(node, 'role'))) { anchor(attr(node, 'id')); return; }

    if (tag === 'br') { runs.push(['\n', st.f]); return; }
    if (tag === 'img' || tag === 'image') {
      const alt = attr(node, 'alt').trim();
      if (alt.length === 1) { runs.push([alt, st.f]); return; }     // a decorated first letter
      flush(); anchor(attr(node, 'id'));
      const src = attr(node, 'src') || attr(node, 'href') || node.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || attr(node, 'xlink:href');
      const p = resolve(path, src).path;
      if (p) out.push({ k: 'img', src: p });
      return;
    }

    const next = { ...st };
    if (css.fontStyle) next.f = /italic|oblique/.test(css.fontStyle) ? next.f | ITALIC : next.f & ~ITALIC;
    else if (/^(i|em|cite|dfn|var)$/.test(tag)) next.f |= ITALIC;
    if (css.fontWeight) next.f = css.fontWeight === 'bold' || css.fontWeight === 'bolder' || +css.fontWeight >= 600 ? next.f | BOLD : next.f & ~BOLD;
    else if (/^(b|strong|th|dt)$/.test(tag)) next.f |= BOLD;
    if (/small-caps/.test((css.fontVariant ?? '') + (css.fontVariantCaps ?? ''))) next.f |= SMALLCAPS;
    if (css.textTransform) next.upper = css.textTransform === 'uppercase';
    if (/^(code|kbd|samp|tt|pre)$/.test(tag)) next.f |= MONO;
    if (tag === 'sup' || css.verticalAlign === 'super') next.f |= SUP;
    if (tag === 'sub' || css.verticalAlign === 'sub') next.f |= SUB;
    if (css.textAlign) next.al = /center/.test(css.textAlign) ? 'c' : /right|end/.test(css.textAlign) ? 'r' : undefined;
    if (tag === 'center') next.al = 'c';
    if (css.fontSize) next.size = scaleSize(css.fontSize, st.size);
    if (tag === 'a') {
      const href = attr(node, 'href');
      if (href && !/^[a-z][a-z+.-]*:/i.test(href)) next.link = resolve(path, href);
    }

    if (!BLOCK.has(tag)) {
      anchor(attr(node, 'id') || (tag === 'a' ? attr(node, 'name') : ''));
      for (const c of node.childNodes) walk(c, next);
      return;
    }

    flush();
    anchor(attr(node, 'id'));
    if (tag === 'hr') { out.push({ k: 'hr' }); return; }
    if (tag === 'tr') {                                // one table row becomes one line of text
      shape = { k: 'p', ind: next.ind, table: 1 };
      [...node.children].forEach((cell, i) => {
        if (i) runs.push(['  ·  ', st.f]);
        for (const c of cell.childNodes) walk(c, { ...next, f: local(cell) === 'th' ? next.f | BOLD : next.f, inline: 1 });
      });
      flush(); shape = {};
      return;
    }
    if (st.inline) { runs.push([' ', st.f]); for (const c of node.childNodes) walk(c, next); return; }

    const heading = /^h([1-6])$/.exec(tag);
    if (tag === 'blockquote') { next.ind = (st.ind ?? 0) + 1; next.q = 1; }
    if (tag === 'dd') next.ind = (st.ind ?? 0) + 1;
    if (tag === 'ul' || tag === 'ol') {
      next.ind = (st.ind ?? 0) + 1;
      next.list = { ordered: tag === 'ol', n: (+attr(node, 'start') || 1) - 1 };
    }
    if ((tag === 'p' || tag === 'div') && /em|%/.test(css.marginLeft ?? '') && parseFloat(css.marginLeft) >= (css.marginLeft.endsWith('%') ? 6 : 1.8)) next.ind = (st.ind ?? 0) + 1;

    const outer = shape;
    shape = { k: heading ? 'h' : tag === 'pre' ? 'pre' : st.inHead ? 'h' : 'p', lvl: heading ? +heading[1] : st.inHead, al: next.al, ind: next.ind, q: next.q, size: next.size };
    if (heading) next.inHead = +heading[1];
    if (tag === 'li' && st.list) {
      st.list.n++;
      shape.mark = st.list.ordered ? st.list.n + '.' : '•';
    } else shape.mark = st.mark;
    delete next.mark;
    const own = shape;
    for (const c of node.childNodes) {
      const inner = c.nodeType === 1 && BLOCK.has(local(c));
      if (inner && own.mark && !runs.some(r => r[0].trim())) {      // <li><p>…: the paragraph gets the bullet
        const mark = own.mark;
        own.mark = undefined;
        walk(c, { ...next, mark });
      } else walk(c, next);
    }
    flush();
    shape = outer;
  };
  const body = all(doc, 'body')[0] ?? doc.documentElement;
  walk(body, { f: 0, size: 1 });
  flush();
  return out;
}

function scaleSize(v, now = 1) {
  const n = parseFloat(v);
  if (/^(x-large|xx-large|xxx-large)$/.test(v)) return 1.6;
  if (v === 'large' || v === 'larger') return 1.25;
  if (/small/.test(v)) return 0.85;
  if (!n) return now;
  if (v.endsWith('rem')) return n;
  if (v.endsWith('em')) return now * n;
  if (v.endsWith('%')) return now * n / 100;
  if (v.endsWith('px')) return n / 16;
  if (v.endsWith('pt')) return n / 12;
  return now;
}

/* ---------- contents ---------- */

function readNav(doc, path) {
  const navs = all(doc, 'nav');
  const nav = navs.find(n => /\btoc\b/.test(attr(n, 'epub:type') + ' ' + attr(n, 'role'))) ?? navs[0];
  const out = [];
  const walk = (ol, depth) => {
    for (const li of ol.children) {
      if (local(li) !== 'li') continue;
      const a = [...li.children].find(c => /^(a|span)$/.test(local(c))) ?? all(li, 'a')[0];
      const title = a?.textContent.replace(/\s+/g, ' ').trim();
      const sub = [...li.children].find(c => local(c) === 'ol');
      const to = a && attr(a, 'href') ? attr(a, 'href') : sub && attr(all(sub, 'a')[0] ?? sub, 'href');
      if (title && to) out.push({ title, depth, ...resolve(path, to) });
      if (sub) walk(sub, depth + 1);
    }
  };
  const ol = nav && all(nav, 'ol')[0];
  if (ol) walk(ol, 0);
  return out;
}

function readNcx(doc, path) {
  const out = [];
  const walk = (el, depth) => {
    for (const p of el.children) {
      if (local(p) !== 'navpoint') continue;
      const title = all(p, 'text')[0]?.textContent.replace(/\s+/g, ' ').trim();
      const src = attr(all(p, 'content')[0] ?? p, 'src');
      if (title && src) out.push({ title, depth, ...resolve(path, src) });
      walk(p, depth + 1);
    }
  };
  const map = doc && all(doc, 'navMap')[0];
  if (map) walk(map, 0);
  return out;
}
