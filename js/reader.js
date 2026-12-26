import { getContent, getFile, saveBook, savePlace } from './db.js';
import { textOf, mendBook } from './blocks.js';
import { paginate, pageAt, loadFont, FONTS } from './layout.js';
import { PageStage } from './curl.js';
import { THEMES, settings } from './settings.js';
import { fold } from './search.js';
import { isNote } from './notes.js';

const BAR = 30;                          // progress strip under the pages
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const ease = t => 1 - (1 - t) ** 3;
const smooth = t => t * t * (3 - 2 * t);
const letters = s => fold(s).replace(/[^\p{L}\p{N}]/gu, '');
// A paragraph that is only stars, dashes or an ornament marks a break in the story.
const ORNAMENT = /^[\s*⁂❦❧☙•·~–—\-_=#+✻✽✦❖◆◇○●∗]{1,24}$/;

export class Reader {
  // on: { tap, touch, hold, note, change, jumped, dim, busy, measure }
  constructor(canvas, on) {
    this.canvas = canvas; this.on = on;
    this.stage = new PageStage(canvas);
    this.stage.onrestore = () => this.paint();
    this.cache = new Map();
    this.pictures = new Map();
    this.gestures();
    addEventListener('resize', () => { clearTimeout(this.rs); this.rs = setTimeout(() => this.book && this.relayout(), 120); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.save(); else if (this.book) this.paint();
    });
    addEventListener('pagehide', () => this.save());
  }

  async open(book) {
    this.close();
    const token = this.token = {};
    this.book = book;
    this.pos = book.pos ?? { b: 0, o: 0, pg: 1, cover: true };
    this.on.busy?.(true);
    const content = await getContent(book.id);
    if (this.token !== token) return;
    if (!content) throw new Error('This book’s text is missing from the iPad. Remove it and import it again.');
    mendBook(content);                                  // here, so books already on the shelf are fixed too
    this.content = content;
    let sum = 0;                                         // letters before each block, to tell how much is left
    this.sums = content.blocks.map(b => { const n = sum; sum += textOf(b).length; return n; });
    this.sums.push(sum);
    if (book.loose) this.settleIn(book);
    this.view = content.blocks.length ? book.view ?? 'text' : 'pages';
    await this.relayout();
  }

  close() {
    this.save();
    this.token = null; this.turn = null; this.pages = null;
    cancelAnimationFrame(this.raf); this.raf = 0;
    for (const p of this.cache.values()) this.drop(p);
    this.cache.clear();
    for (const p of this.pictures.values()) p.then?.(im => im?.close?.());
    this.pictures.clear();
    this.pdf?.then(p => p.loadingTask.destroy()).catch(() => {});
    this.pdf = null; this.book = null; this.content = null;
    this.on.busy?.(false);
  }

  drop(page) { this.stage.forget(page); page.width = page.height = 0; }
  clearPages() { for (const p of this.cache.values()) this.drop(p); this.cache.clear(); }

  // This place came from a backup made with another edition of the file, so find the nearest matching spot.
  settleIn(book) {
    const { blocks } = this.content, plain = s => s.replace(/\s+/g, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    if (!blocks.length) { delete book.loose; return; }
    const at = Math.max(0, this.sums.findIndex(n => n >= book.frac * this.sums.at(-1)));
    if (book.loose === 'place' && !book.pos?.cover) this.pos = book.pos = { b: Math.min(at, blocks.length - 1), o: 0, pg: blocks[at]?.pg };
    book.marks = (book.marks ?? []).map(({ loose, ...m }) => {
      if (!loose) return m;
      const want = plain(m.words ?? '').slice(0, 40).trim(), b = want.length > 8 ? blocks.findIndex(x => plain(textOf(x)).includes(want)) : -1;
      return b < 0 ? m : { ...m, b, o: plain(textOf(blocks[b])).indexOf(want), pg: blocks[b].pg };
    });
    delete book.loose;
  }

  /* ---------- layout ---------- */

  async relayout() {
    const job = this.job = {};
    const { content, book } = this;
    this.finishTurn();
    this.on.busy?.(true);
    await loadFont(settings.font);
    if (this.job !== job || this.book !== book) return;

    this.on.measure?.();
    // Ask the page itself for the space and the iPad's status bar and home bar insets.
    const inset = (id, side) => parseFloat(getComputedStyle(document.getElementById(id))['padding' + side]) || 0;
    const { width: W, height: H } = this.canvas.parentElement.getBoundingClientRect();
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.spread = W > H && W >= 700;
    const foot = BAR + inset('strip', 'Bottom');
    this.w = Math.floor(this.spread ? W / 2 : W);
    const band = Math.ceil(document.getElementById('top-band').offsetHeight);
    this.canvas.style.top = band + 'px';              // pages start below the clock
    this.h = Math.floor(H - foot - band);

    let pages;
    if (this.view === 'pages') {
      pages = Array.from({ length: content.numPages - 1 }, (_, i) => ({ pdf: i + 2 }));
    } else {
      const [, family, scale] = FONTS[settings.font];
      const size = settings.size * scale;
      const wide = { narrow: 0.075, normal: 0.105, wide: 0.15 }[settings.margins];
      this.mx = Math.round(Math.max(this.w * wide, (this.w - size * 38) / 2));
      this.my = 66;
      this.box = { width: this.w - this.mx * 2, height: this.h - this.my - 46 };
      pages = await paginate(content.blocks, content.images, {
        ...this.box, size, leading: settings.leading, family, justify: settings.justify, lang: content.lang,
      }, () => this.job === job);
      if (!pages || this.job !== job || this.book !== book) return;
    }
    this.clearPages();
    this.pages = [{ cover: true }, ...pages];          // page 0 is always the cover
    this.stage.resize(this.spread ? this.w * 2 : this.w, this.h, this.dpr);
    this.applyTheme(false);

    const toc = this.view === 'pages' ? content.pdfToc.map(t => ({ ...t, page: Math.min(t.pg, content.numPages) - 1 }))
      : content.toc.map(t => ({ ...t, page: 1 + pageAt(pages, t.b) }));
    this.toc = toc;
    this.breaks = this.view === 'pages' ? [] : this.findBreaks(pages);
    this.at = this.spotOf(this.pageOf(this.pos));
    this.on.busy?.(false);
    this.paint();
    this.changed(false);
  }

  // Natural places to stop within a chapter: { page, top, b }. top: the page opens with it.
  findBreaks(pages) {
    const out = [];
    this.content.blocks.forEach((x, i) => {
      const gap = x.k === 'hr' || (x.k === 'p' && ORNAMENT.test(textOf(x)));
      if (!i || !(gap || x.brk)) return;
      const n = pageAt(pages, gap ? i + 1 : i), p = pages[n];
      out.push({ page: n + 1, top: p.o === 0 && (p.b === i || p.b === i + 1), b: i });
    });
    return out;
  }

  applyTheme(redraw = true) {
    const t = this.theme = THEMES[settings.theme];
    this.stage.desk = rgb(t.desk); this.stage.paper = rgb(t.paper); this.stage.dark = t.dark ? 0.35 : 0;
    if (redraw && this.pages) { this.finishTurn(); this.clearPages(); this.paint(); }
  }

  setView(view) {
    if (view === this.view || !this.content) return;
    this.view = this.book.view = view;
    this.relayout();
  }

  /* ---------- where am I ---------- */

  get last() { return this.pages.length - 1; }
  get lastSpot() { return this.spread ? Math.ceil(this.last / 2) : this.last; }
  spotOf(page) { return this.spread ? Math.ceil(page / 2) : page; }
  firstPage(spot = this.at) { return this.spread ? Math.max(0, spot * 2 - 1) : spot; }
  shown(spot = this.at) { return (this.spread ? [spot * 2 - 1, spot * 2] : [spot]).filter(p => p >= 0 && p <= this.last); }

  pageOf(pos) {
    if (pos.cover) return 0;
    if (this.view === 'pages') return Math.max(0, Math.min(this.last, (this.content.blocks[pos.b]?.pg ?? pos.pg ?? 1) - 1));
    return 1 + pageAt(this.pages.slice(1), pos.b, pos.o);
  }
  posOf(page) {
    const p = this.pages[page];
    if (p.cover) return { b: 0, o: 0, pg: 1, cover: true };
    if (p.pdf) {
      const b = this.content.blocks.findIndex(x => x.pg >= p.pdf);
      return b < 0 ? { b: 0, o: 0, pg: p.pdf } : { b, o: 0, pg: p.pdf };
    }
    return { b: p.b, o: p.o, pg: this.content.blocks[p.b]?.pg };
  }
  // Where the pages now showing end: { b, o }.
  get readTo() {
    const end = this.shown().at(-1), { blocks } = this.content, stop = { b: blocks.length, o: 0 };
    if (this.view === 'pages') { const b = blocks.findIndex(x => x.pg > (this.pages[end].pdf ?? 0)); return b < 0 ? stop : { b, o: 0 }; }
    return end < this.last ? { b: this.pages[end + 1].b, o: this.pages[end + 1].o } : stop;
  }
  chapterAt(page) {
    let hit = null;
    for (const t of this.toc) { if (t.page > page) break; hit = t; }
    return hit;
  }
  // Letters in the book before this page starts.
  lettersTo(page) {
    if (page > this.last) return this.sums.at(-1);
    const { b, o } = this.pages[page]?.cover ? { b: 0, o: 0 } : this.posOf(page);
    return (this.sums[b] ?? 0) + o;
  }
  // The nearest place to stop after these pages: how far off it is in pages, and in letters from the top of this one.
  stopAfter(end, start) {
    const next = this.toc.find(t => t.page > end), to = next ? next.page : this.last + 1;
    const gap = this.breaks.find(x => x.page > end && (!next || x.b + 1 < next.b));
    const pages = to - 1 - end, near = gap && gap.page - (gap.top ? 1 : 0) - end;
    const text = this.content.blocks.length && this.pages[end].b !== undefined, from = text ? this.lettersTo(start) : 0;
    if (gap && near < pages) return { gap: true, pages: near, letters: text ? this.sums[gap.b] - from : null };
    return { gap: false, pages, letters: text ? (next ? this.sums[next.b] : this.sums.at(-1)) - from : null };
  }
  get info() {
    const shown = this.shown(), end = shown.at(-1), total = this.last;
    return {
      page: shown[0], end, total, chapter: this.chapterAt(end)?.title ?? '',
      frac: total ? end / total : 1,
      stop: this.stopAfter(end, shown[0]),
      marked: shown.some(p => this.isMarked(p)),
    };
  }

  // moved: false when the same place was only laid out again.
  changed(moved = true) {
    if (moved) {
      this.pos = this.posOf(this.firstPage());
      const { book } = this;
      book.pos = this.pos; book.frac = this.info.frac;
      book.lastRead = Math.max(Date.now(), (book.lastRead ?? 0) + 1);     // always newer, even if the clock was put back
      if (!savePlace(book)) { clearTimeout(this.saver); this.saver = setTimeout(() => this.save(), 200); }
    }
    this.on.change?.(this.info, moved);
  }
  save() {
    clearTimeout(this.saver);
    if (this.book) { savePlace(this.book); saveBook(this.book).catch(() => {}); }
  }

  /* ---------- bookmarks ---------- */

  isMarked(page) { return page > 0 && (this.book.marks ?? []).some(m => this.pageOf(m) === page); }
  toggleMark(page = this.shown().at(-1)) {
    if (!page) return;
    const marks = this.book.marks ?? [];
    if (this.isMarked(page)) this.book.marks = marks.filter(m => this.pageOf(m) !== page);
    else {
      const pos = this.posOf(page);
      let words = '';
      if (this.view === 'text') for (let b = pos.b, o = pos.o; words.length < 110 && b < this.content.blocks.length; b++, o = 0) words += textOf(this.content.blocks[b]).slice(o).replace(/\s+/g, ' ') + ' ';
      else words = 'Page ' + pos.pg;
      this.book.marks = [...marks, { ...pos, words: words.trim().slice(0, 110), at: Date.now() }];
    }
    this.redraw(page);
    this.save();
    this.on.change?.(this.info);
  }
  removeMark(mark) {
    const page = this.pageOf(mark);
    this.book.marks = this.book.marks.filter(m => m !== mark);
    this.redraw(page); this.save(); this.on.change?.(this.info);
  }

  /* ---------- drawing a page ---------- */

  redraw(page) {
    const c = this.cache.get(page);
    if (c) this.render(page, c);
    this.paint();
  }

  page(n) {
    if (n < 0 || n > this.last) return null;
    let c = this.cache.get(n);
    if (c) { this.cache.delete(n); this.cache.set(n, c); return c; }
    c = document.createElement('canvas');
    c.width = this.w * this.dpr; c.height = this.h * this.dpr;
    this.cache.set(n, c);
    this.render(n, c);
    const keep = this.spread ? 10 : 6;
    for (const [k, old] of this.cache) {
      if (this.cache.size <= keep) break;
      if (Math.abs(k - this.firstPage()) <= (this.spread ? 4 : 2)) continue;
      this.cache.delete(k); this.drop(old);
    }
    return c;
  }

  render(n, c) {
    const g = c.getContext('2d', { alpha: false }), t = this.theme, { w, h } = this;
    const page = this.pages[n];
    c.stamp = (c.stamp ?? 0) + 1;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = t.paper; g.fillRect(0, 0, w, h);

    if (page.cover) this.drawCover(g, n, c);
    else if (page.pdf) this.drawOriginal(g, n, c);
    else {
      g.save(); g.translate(this.mx, this.my);
      for (const it of page.items) {
        if (it.img) this.drawPicture(g, it, n, c);
        else if (it.hr) this.drawBreak(g, it);
        else {
          for (const [x, text, font, rise, link] of it.segs) {
            g.font = font; g.fillStyle = link === undefined ? (it.head ? t.head : t.ink) : t.accent;
            g.fillText(text, it.x + x, it.y + rise);
          }
        }
      }
      g.restore();
    }

    if (this.spread) {                                  // the paper dips towards the binding
      const left = n % 2 === 1, s = left ? w : 0, e = left ? w - 46 : 46;
      const shade = g.createLinearGradient(s, 0, e, 0);
      const k = t.dark ? 0.42 : 0.2;
      shade.addColorStop(0, `rgba(${t.shadow},${k})`); shade.addColorStop(0.35, `rgba(${t.shadow},${k * 0.28})`); shade.addColorStop(1, `rgba(${t.shadow},0)`);
      g.fillStyle = shade; g.fillRect(left ? w - 46 : 0, 0, 46, h);
    }
    if (!page.cover) this.drawFurniture(g, n);
  }

  drawFurniture(g, n) {
    const t = this.theme, { w, h } = this;
    const mx = this.view === 'pages' ? 28 : this.mx;
    if (settings.details) {
      g.fillStyle = t.muted;
      const ui = '"Literata", Georgia, serif';
      const fit = (s, max) => { if (g.measureText(s).width <= max) return s; while (s && g.measureText(s + '…').width > max) s = s.slice(0, -1); return s.trimEnd() + '…'; };
      const room = w - mx * 2, y = 42, fy = h - 14;
      const left = this.spread && n % 2 === 1;
      g.font = `italic 13px ${ui}`;
      const title = this.book.title, author = this.book.author ?? '';
      if (!this.spread) {
        g.textAlign = 'right'; const a = fit(author, room * 0.4); g.fillText(a, w - mx, y);
        g.textAlign = 'left'; g.fillText(fit(title, room - g.measureText(a).width - 24), mx, y);
      } else if (left) { g.textAlign = 'left'; g.fillText(fit(title, room), mx, y); }
      else { g.textAlign = 'right'; g.fillText(fit(author, room - 30), w - mx, y); }
      g.font = `13px ${ui}`;
      const chapter = this.chapterAt(n)?.title ?? '', count = `${n} of ${this.last}`;
      if (left) { g.textAlign = 'left'; g.fillText(`${n}`, mx, fy); g.textAlign = 'right'; g.fillText(fit(chapter, room - 60), w - mx, fy); }
      else {
        g.textAlign = 'right'; g.fillText(count, w - mx, fy);
        if (!this.spread) { g.textAlign = 'left'; g.fillText(fit(chapter, room - 110), mx, fy); }
      }
      g.textAlign = 'left';
    }
    if (this.isMarked(n)) {
      const x = w - 40, b = 46;
      g.fillStyle = t.ribbon;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 20, 0); g.lineTo(x + 20, b); g.lineTo(x + 10, b - 9); g.lineTo(x, b); g.fill();
    }
  }

  drawBreak(g, it) {
    g.fillStyle = this.theme.muted;
    for (const d of [-22, 0, 22]) { g.beginPath(); g.arc(it.x + d, it.y, 1.8, 0, 7); g.fill(); }
  }

  picture(id) {
    if (!this.pictures.has(id)) {
      const im = id === 'cover' ? this.book.cover : this.content.images[id];
      const load = im ? decode(im) : Promise.resolve(null);
      this.pictures.set(id, load);
      load.then(p => { if (this.pictures.get(id) === load) this.pictures.set(id, p ?? 'none'); });
    }
    return this.pictures.get(id);
  }

  // Draw now if the picture is decoded; otherwise draw the page again when it is.
  withPicture(id, n, c, draw) {
    const p = this.picture(id);
    if (p instanceof Promise) p.then(() => { if (this.cache.get(n) === c) this.redraw(n); });
    else if (p !== 'none') draw(p);
  }

  drawPicture(g, it, n, c) {
    this.withPicture(it.img, n, c, im => {
      g.globalCompositeOperation = this.theme.dark ? 'source-over' : 'multiply';
      g.drawImage(im, it.x, it.y, it.w, it.h);
      if (this.theme.dark) this.warm(g, it.x, it.y, it.w, it.h);
    });
  }

  // Take the white and blue out of pictures so they suit the page.
  warm(g, x, y, w, h) {
    g.globalCompositeOperation = 'multiply'; g.fillStyle = this.theme.tint; g.fillRect(x, y, w, h);
    g.globalCompositeOperation = 'source-over';
  }

  drawCover(g, n, c) {
    const { w, h } = this, t = this.theme;
    g.fillStyle = t.desk; g.fillRect(0, 0, w, h);
    if (!this.book.cover) { drawPlainCover(g, this.book, w, h, t); return; }
    this.withPicture('cover', n, c, im => {
      const k = Math.min(w * 0.94 / im.width, h * 0.94 / im.height), iw = im.width * k, ih = im.height * k;
      const x = (w - iw) / 2, y = (h - ih) / 2;
      g.shadowColor = `rgba(${t.shadow},.5)`; g.shadowBlur = 24 * this.dpr; g.shadowOffsetY = 6 * this.dpr;
      g.drawImage(im, x, y, iw, ih);
      g.shadowColor = 'transparent'; g.shadowBlur = g.shadowOffsetY = 0;
      this.warm(g, x, y, iw, ih);
    });
  }

  drawOriginal(g, n, c) {
    const key = 'pdf' + this.pages[n].pdf, t = this.theme;
    const ready = c.original;
    if (ready) {
      const iw = ready.width / this.dpr, ih = ready.height / this.dpr, x = (this.w - iw) / 2, y = c.originalY;
      g.drawImage(ready, x, y, iw, ih);
      return;
    }
    if (c.loading) return;
    c.loading = true;
    const top = 52, room = this.h - top - 34;
    this.pdf ??= Promise.all([import('./pdf.js'), getFile(this.book.id)]).then(([m, f]) => { this.drawPdf = m.drawPdfPage; return m.openPdf(f.buf); });
    this.pdf.then(pdf => this.cache.get(n) === c && this.drawPdf(pdf, this.pages[n].pdf, this.w - 24, room, this.dpr)).then(im => {
      if (!im || this.cache.get(n) !== c) return;
      const q = im.getContext('2d');
      q.setTransform(1, 0, 0, 1, 0, 0);
      const fill = (mode, colour) => { q.globalCompositeOperation = mode; q.fillStyle = colour; q.fillRect(0, 0, im.width, im.height); };
      if (t.dark) { fill('difference', '#fff'); fill('multiply', t.ink); fill('lighten', t.paper); }
      else { fill('lighten', t.ink); fill('multiply', t.paper); }
      c.original = im; c.originalY = top + (room - im.height / this.dpr) / 2;
      this.redraw(n);
    }).catch(e => console.warn(key, e));
  }

  /* ---------- showing and turning ---------- */

  pair(spot) { return this.spread ? [this.page(spot * 2 - 1), this.page(spot * 2)] : [null, this.page(spot)]; }
  get geometry() { return { half: this.w, h: this.h, spine: this.spread ? this.w : 0 }; }

  paint() {
    if (!this.pages || this.raf) return;
    this.raf = requestAnimationFrame(now => {
      this.raf = 0;
      if (!this.pages) return;
      const t = this.turn;
      if (t?.anim) {
        const k = Math.min(1, (now - (t.anim.start ??= now)) / t.anim.ms);
        t.anim.step(k);
        if (k === 1) this.finishTurn();
      }
      this.drawNow();
      if (this.turn?.anim) this.paint(); else if (!this.turn) this.prepare();
    });
  }

  drawNow() {
    const t = this.turn, geo = this.geometry;
    if (!t) return this.stage.draw({ ...geo, under: this.pair(this.at) });
    const [l0, r0] = this.pair(t.low), [l1, r1] = this.pair(t.low + 1);
    if (t.style === 'curl') {
      this.stage.draw({ ...geo, under: [l0, r1], leaf: { front: r0, back: this.spread ? l1 : null, gx: geo.spine + this.w, gy: t.gy, fx: t.fx, fy: t.fy } });
    } else {
      const full = this.spread ? this.w * 2 : this.w;
      // Going forward the new pages push in from the right; p runs 0 to 1 from low to low + 1.
      this.stage.draw({ ...geo, under: [l0, r0], over: [l1, r1], slide: { under: -t.p * full, over: (1 - t.p) * full } });
    }
  }

  // Draw the neighbouring pages in quiet moments, so a turn never has to wait.
  prepare() {
    clearTimeout(this.idle);
    const at = this.at;
    const want = [at + 1, at - 1].filter(s => s >= 0 && s <= this.lastSpot).flatMap(s => this.shown(s));
    const next = () => {
      if (this.turn || this.at !== at || !this.pages) return;
      const n = want.shift();
      if (n === undefined) return;
      this.stage.warm(this.page(n));
      this.idle = setTimeout(next, 12);
    };
    this.idle = setTimeout(next, 40);
  }

  // Start a turn: dir 1 is forward. y is where the paper is held.
  begin(dir, y) {
    this.finishTurn();
    const low = dir > 0 ? this.at : this.at - 1;
    if (low < 0 || low >= this.lastSpot) return null;
    const style = settings.turn === 'curl' && !this.stage.canCurl ? 'slide' : settings.turn;
    const right = this.geometry.spine + this.w, left = right - this.w * 2;
    const t = { dir, low, style, gy: y, fy: y, right, left, fx: dir > 0 ? right : left, p: dir > 0 ? 0 : 1 };
    this.turn = t;
    return t;
  }

  settle(go, speed = 0) {
    const t = this.turn;
    if (!t) return;
    const forward = go === (t.dir > 0);                 // ends on the later page?
    t.to = forward ? t.low + 1 : t.low;
    if (t.style === 'none') { this.finishTurn(); this.paint(); return; }
    const x0 = t.fx, y0 = t.fy, p0 = t.p, x1 = forward ? t.left : t.right, p1 = forward ? 1 : 0;
    const share = t.style === 'curl' ? Math.abs(x1 - x0) / (t.right - t.left) : Math.abs(p1 - p0);
    const fresh = share > 0.98;                         // a tap: play the whole turn, lifting a corner
    const base = t.style === 'curl' ? 760 : 380;
    t.anim = {
      ms: Math.max(180, base * (fresh ? 1 : 0.35 + share * 0.6) / (1 + Math.min(1.2, Math.abs(speed) * 0.5))),
      step: k => {
        const e = fresh ? smooth(k) * 0.55 + ease(k) * 0.45 : ease(k);
        t.p = p0 + (p1 - p0) * e;
        t.fx = x0 + (x1 - x0) * e;
        t.fy = fresh ? t.gy - Math.sin(e * Math.PI) * this.h * 0.13 * (t.gy > this.h * 0.35 ? 1 : -1) : y0 + (t.gy - y0) * e;
      },
    };
    this.paint();
  }

  finishTurn() {
    const t = this.turn;
    if (!t) return;
    this.turn = null;
    const to = t.to ?? (t.dir > 0 ? t.low : t.low + 1);
    if (to !== this.at) { this.at = to; this.changed(); }
  }

  flip(dir, y = this.h * 0.8) {
    if (!this.pages) return;
    if (this.begin(dir, y)) { this.on.touch?.(); this.settle(true); }
    else this.paint();
  }

  goto(page, remember = false) {
    this.finishTurn();
    const from = this.at, to = Math.max(0, Math.min(this.lastSpot, this.spotOf(page))), jump = remember && to !== from;
    if (jump) {
      // Several jumps in a row, with no reading in between, still lead back to where the first one began. A link always leads back to itself.
      const hopping = remember !== 'link' && this.book.back && this.hop?.at === from && Date.now() - this.hop.time < 30000;
      if (!hopping) this.book.back = this.pos.cover ? null : this.pos;      // nobody needs a way back to the cover
      this.hop = { at: to, time: Date.now() };
    }
    this.at = to;
    this.changed(); this.paint();
    if (jump && this.book.back) this.on.jumped?.();
  }
  // The page a jump began on, or null if there is none or it is showing now.
  get backPage() {
    const page = this.book?.back && this.pages ? this.pageOf(this.book.back) : null;
    return page === null || this.shown().includes(page) ? null : page;
  }
  goBack() {
    const page = this.backPage;
    if (page === null) return;
    this.book.back = this.hop = null;
    this.goto(page);
  }

  gestures() {
    let d = null;
    const el = this.canvas;
    const at = e => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    el.addEventListener('pointerdown', e => {
      if (d || !this.pages || e.button) return;
      const [x, y] = at(e);
      d = { id: e.pointerId, x, y, x0: x, y0: y, t: e.timeStamp, v: 0, lx: x, lt: e.timeStamp };
      const press = d;
      press.edge = settings.slideDim && e.clientX < 44;
      if (!press.edge) press.hold = setTimeout(() => {                    // still down and not moved: look the word up
        if (d !== press || press.turn || press.dead || this.turn) return;
        const hit = this.wordAt(x, y);
        if (hit) { press.dead = true; this.on.hold?.(hit); }
      }, 420);
      try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    });
    el.addEventListener('pointermove', e => {
      if (!d || e.pointerId !== d.id || !this.pages) return;
      const [x, y] = at(e), dx = x - d.x0;
      if (e.timeStamp > d.lt) { d.v = d.v * 0.6 + (x - d.lx) / (e.timeStamp - d.lt) * 0.4; d.lx = x; d.lt = e.timeStamp; }
      if (Math.hypot(dx, y - d.y0) > 9) clearTimeout(d.hold);
      if (d.edge && !d.turn && !d.dead && !d.dim && Math.abs(y - d.y0) > 9 && Math.abs(y - d.y0) > Math.abs(dx)) d.dim = { y, from: settings.dim };
      if (d.dim) { this.on.dim?.(Math.round(Math.max(0, Math.min(70, d.dim.from + (y - d.dim.y) / (this.h * 0.7) * 70)))); return; }
      if (!d.turn && !d.dead && Math.abs(dx) > 9) {
        if (Math.abs(y - d.y0) > Math.abs(dx) * 1.6) { d.dead = true; return; }
        this.on.touch?.();
        d.turn = this.begin(dx < 0 ? 1 : -1, d.y0);
        if (!d.turn) d.dead = true;
      }
      const t = d.turn;
      if (!t || this.turn !== t) return;
      // The paper's edge starts where it lies and catches up with the finger.
      const rest = t.dir > 0 ? t.right : t.left;
      const pull = Math.min(1, Math.abs(dx) / (this.w * 0.35));
      t.fx = Math.max(t.left, Math.min(t.right, x + (rest - d.x0) * (1 - smooth(pull))));
      t.fy = t.gy + (y - d.y0) * 0.8;
      const full = t.right - t.left, travel = this.spread ? full : this.w;
      t.p = Math.max(0, Math.min(1, (t.dir > 0 ? 0 : 1) - dx / travel));
      this.paint();
    });
    const end = e => {
      if (!d || e.pointerId !== d.id) return;
      const was = d; d = null;
      clearTimeout(was.hold);
      if (was.dim) { this.on.dim?.(null); return; }
      if (!this.pages) return;
      const [x, y] = at(e);
      if (was.turn) {
        if (this.turn !== was.turn) return;
        const t = was.turn, v = e.timeStamp - was.lt > 90 ? 0 : was.v, done = t.style === 'curl' ? (t.right - t.fx) / (t.right - t.left) : t.p;
        const go = e.type === 'pointercancel' ? false : Math.abs(v) > 0.35 ? Math.sign(-v) === t.dir : t.dir > 0 ? done > 0.4 : done < 0.6;
        this.settle(go, v);
        return;
      }
      if (e.type === 'pointercancel' || was.dead || Math.hypot(x - was.x0, y - was.y0) > 12 || e.timeStamp - was.t > 700) return;
      this.tap(x, y);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  tap(x, y) {
    if (this.on.touch?.()) return;                       // the tap only closed a menu
    const W = this.spread ? this.w * 2 : this.w;
    if (x > W - 76 && y < 64 && this.shown().at(-1) > 0) return this.toggleMark();
    if (!this.turn) {
      const link = this.linkAt(x, y);
      if (link && isNote(link, this.content) && this.on.note?.(link)) return;
      if (link) return this.follow(link.to);
    }
    if (x < W * 0.27) this.flip(settings.bothNext ? 1 : -1, Math.max(this.h * 0.55, y));
    else if (x > W * 0.73) this.flip(1, Math.max(this.h * 0.55, y));
    else this.on.tap?.();
  }

  follow(block) { this.goto(1 + pageAt(this.pages.slice(1), block), 'link'); }

  // Where a search result lies on the screen, as boxes. It must be on a page that is showing.
  boxesFor({ b, o, match }) {
    const n = this.pageOf({ b, o }), page = this.pages[n], want = letters(match);
    if (!page?.items || !want || !this.shown().includes(n)) return [];
    const { blocks } = this.content, chars = [];
    let text = '', before = 0;                          // letters on this page ahead of the match
    for (let i = page.b; i <= b; i++) before += letters(textOf(blocks[i]).slice(i === page.b ? page.o : 0, i === b ? o : undefined)).length;
    for (const it of page.items) for (const seg of it.segs ?? []) {
      let i = 0;
      for (const c of seg[1]) { const f = letters(c); for (const x of f) { text += x; chars.push({ it, seg, i, end: i + c.length }); } i += c.length; }
    }
    let at = -1;
    for (let i = text.indexOf(want); i >= 0; i = text.indexOf(want, i + 1)) if (at < 0 || Math.abs(i - before) < Math.abs(at - before)) at = i;
    let size = want.length;
    if (at < 0) {                                        // it runs over to the next page: mark the part that is here
      while (size > 1 && !text.endsWith(want.slice(0, size))) size--;
      if (size < 2) return [];
      at = text.length - size;
    }
    const g = this.ruler ??= document.createElement('canvas').getContext('2d');
    const ox = this.mx + (this.spread && n % 2 === 0 ? this.w : 0), parts = new Map();
    for (const c of chars.slice(at, at + size)) { const p = parts.get(c.seg); if (p) p.end = c.end; else parts.set(c.seg, { ...c }); }
    return [...parts.values()].map(({ it, seg: [x, s, font, rise], i, end }) => {
      g.font = font;
      const px = parseFloat(/([\d.]+)px/.exec(font)[1]), left = g.measureText(s.slice(0, i)).width;
      return { x: ox + it.x + x + left, y: this.my + it.y + rise - px * 0.95, w: g.measureText(s.slice(0, end)).width - left, h: px * 1.28 };
    });
  }

  // The word at a point, with every word on that page and where each one lies on the screen.
  wordAt(x, y) {
    const right = this.spread && x > this.w;
    const page = this.spread ? this.at * 2 - (right ? 0 : 1) : this.at, items = this.pages[page]?.items;
    if (!items) return null;
    const g = this.ruler ??= document.createElement('canvas').getContext('2d');
    const ox = this.mx + (right ? this.w : 0), oy = this.my, words = [];
    for (const it of items) {
      if (!it.segs) continue;
      let line = null;
      for (const [sx, text, font, rise] of it.segs) {
        g.font = font;
        const px = parseFloat(/([\d.]+)px/.exec(font)[1]);
        let from = 0;
        for (const m of text.matchAll(/[\p{L}\p{N}\p{M}]+(?:[’'ʼ][\p{L}\p{M}]+)*/gu)) {
          if (line && /[.,;:!?)”"…]/.test(text.slice(from, m.index))) line.stop = true;
          from = m.index + m[0].length;
          const left = g.measureText(text.slice(0, m.index)).width;
          line = { text: m[0], x: ox + it.x + sx + left, y: oy + it.y + rise - px * 0.95, w: g.measureText(m[0]).width, h: px * 1.28 };
          words.push(line);
        }
        if (line && /[.,;:!?)”"…]/.test(text.slice(from))) line.stop = true;
      }
      if (line && /\p{L}-$/u.test(it.segs.at(-1)[1])) line.split = true;
    }
    let at = -1, near = 14;
    words.forEach((w, i) => {
      const d = Math.hypot(Math.max(0, w.x - x, x - w.x - w.w), Math.max(0, w.y - y, y - w.y - w.h));
      if (d < near) { near = d; at = i; }
    });
    return at < 0 ? null : { words, at, page };
  }

  // The link at a point: { to, text, raised, first, page, box }. See notes.js for what they are used for.
  linkAt(x, y) {
    const right = this.spread && x > this.w;
    const n = this.spread ? this.at * 2 - (right ? 0 : 1) : this.at;
    const items = this.pages[n]?.items;
    if (!items) return;
    const ox = this.mx + (right ? this.w : 0);
    x -= ox; y -= this.my;
    let best, near = 18;
    for (const it of items) for (const s of it.segs ?? []) {
      if (s[4] === undefined) continue;
      const pad = Math.max(8, (34 - s[5]) / 2);
      const dx = Math.max(0, it.x + s[0] - pad - x, x - (it.x + s[0] + s[5] + pad)), dy = Math.abs(it.y - 6 + s[3] - y);
      if (dx === 0 && dy < near) { near = dy; best = [it, s]; }
    }
    if (!best) return;
    const [it, s] = best, px = parseFloat(/([\d.]+)px/.exec(s[2])[1]);
    return { to: s[4], text: s[1], raised: s[3] < 0, first: s === it.segs[0], page: this.pages[n].b,
      box: { x: ox + it.x + s[0], y: this.my + it.y + s[3] - px * 0.95, w: s[5], h: px * 1.28 } };
  }
}

async function decode({ buf, type }) {
  const url = URL.createObjectURL(new Blob([buf], { type }));
  try {
    const im = new Image();
    im.src = url;
    await im.decode();
    // iPad Safari needs the pixels copied out before the address is released.
    const c = document.createElement('canvas');
    c.width = im.naturalWidth || 800; c.height = im.naturalHeight || 1000;
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    return c;
  } catch { return null; }
  finally { URL.revokeObjectURL(url); }
}

const CLOTHS = [['#6d2f1c', '#e9c48c'], ['#5a4a1f', '#ecd59a'], ['#7a4a22', '#f3d6a2'], ['#4b2a1e', '#dba868'], ['#8a5a2b', '#f6dfb4'], ['#5f3524', '#e6b98a']];
export function drawPlainCover(g, book, w, h) {
  let hash = 0;
  for (const ch of book.title) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const [cloth, foil] = CLOTHS[hash % CLOTHS.length];
  const cw = Math.min(w * 0.94, h * 0.94 * 0.68), ch = cw / 0.68, x = (w - cw) / 2, y = (h - ch) / 2;
  g.fillStyle = cloth; g.fillRect(x, y, cw, ch);
  g.fillStyle = 'rgba(0,0,0,.16)'; g.fillRect(x, y, cw * 0.045, ch);
  g.strokeStyle = foil; g.lineWidth = cw * 0.006;
  g.strokeRect(x + cw * 0.11, y + cw * 0.075, cw * 0.815, ch - cw * 0.15);
  g.fillStyle = foil; g.textAlign = 'center';
  const mid = x + cw * 0.5175;
  let size = cw * 0.115, lines;
  for (; size > cw * 0.04; size *= 0.9) {
    g.font = `700 ${size}px "Literata", Georgia, serif`;
    lines = wrap(g, book.title, cw * 0.68);
    if (lines.length <= 5 && lines.every(l => g.measureText(l).width <= cw * 0.7)) break;
  }
  lines.slice(0, 6).forEach((l, i) => g.fillText(l, mid, y + ch * 0.26 + i * size * 1.22));
  g.font = `italic ${cw * 0.055}px "Literata", Georgia, serif`;
  wrap(g, book.author || '', cw * 0.68).slice(0, 2).forEach((l, i) => g.fillText(l, mid, y + ch * 0.84 + i * cw * 0.07));
  g.textAlign = 'left';
}
function wrap(g, text, max) {
  const out = [''];
  for (const word of text.split(/\s+/)) {
    const next = (out.at(-1) + ' ' + word).trim();
    if (g.measureText(next).width > max && out.at(-1)) out.push(word); else out[out.length - 1] = next;
  }
  return out.filter(Boolean);
}
