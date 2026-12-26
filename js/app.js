import * as db from './db.js';
import { ImportError } from './blocks.js';
import { Reader, drawPlainCover } from './reader.js';
import { FONTS } from './layout.js';
import { THEMES, settings, change } from './settings.js';
import { duneWords, isDune, lookUp } from './dictionary.js';
import { welcomeBook } from './welcome.js';

const $ = id => document.getElementById(id);
// Text from books always goes in as text, never as markup.
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.attrs ?? {})) e.setAttribute(k, v);
  e.append(...kids.filter(k => k != null));
  return e;
}

let books = [];
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

/* ---------- colours ---------- */

function applyTheme() {
  const t = THEMES[settings.theme], root = document.documentElement;
  for (const k of ['paper', 'desk', 'ink', 'head', 'muted', 'accent']) root.style.setProperty('--' + k, t[k]);
  root.style.setProperty('--tint', t.tint);
  root.style.colorScheme = t.dark ? 'dark' : 'light';
  $('dim').style.opacity = settings.dim / 100;
  matchEdges();
}

// iPadOS paints the strip behind the clock, and any gap at the bottom, in these colours.
function matchEdges() {
  const t = THEMES[settings.theme], reading = !$('reader').hidden && !$('reader').classList.contains('menu') && reader.at !== 0;
  const part = (hex, i) => parseInt(hex.slice(i, i + 2), 16);
  const over = (base, hex, k) => base.map((v, n) => Math.round(v * (1 - k) + part(hex, 1 + n * 2) * k));
  let dimmed = [1, 3, 5].map(i => part(reading ? t.paper : t.desk, i));
  if (!$('scrim').hidden) dimmed = over(dimmed, '#1e0e04', 0.5);
  dimmed = over(dimmed, '#0c0400', settings.dim / 100);
  const edge = `rgb(${dimmed})`;
  document.documentElement.style.setProperty('--edge', edge);
  document.querySelector('meta[name=theme-color]').content = edge;
}

function measureGap() {
  const probe = el('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:0;height:100vh;height:100lvh';
  document.body.append(probe);
  document.documentElement.classList.toggle('short', installed && probe.offsetHeight - innerHeight >= 15);
  probe.remove();
}

/* ---------- library ---------- */

const covers = new Map();
function showShelf() {
  for (const url of covers.values()) URL.revokeObjectURL(url);
  covers.clear();
  books.sort((a, b) => (b.lastRead ?? b.added) - (a.lastRead ?? a.added));
  $('shelf').replaceChildren(...books.map(book => {
    let face;
    if (book.cover) {
      const url = URL.createObjectURL(new Blob([book.cover.buf], { type: book.cover.type }));
      covers.set(book.id, url);
      face = el('img', { src: url, alt: '' });
    } else {
      face = el('canvas', { width: 400, height: 588 });
      const g = face.getContext('2d');
      g.setTransform(1 / 0.94, 0, 0, 1 / 0.94, -400 * 0.0319, -588 * 0.0319);
      drawPlainCover(g, book, 400, 588);
    }
    const read = book.frac >= 0.995 ? 'Finished' : book.frac > 0 ? `${Math.max(1, Math.round(book.frac * 100))}% read` : 'New';
    const open = el('button', { className: 'cover', onclick: () => openBook(book), attrs: { 'aria-label': `Read ${book.title}` } }, el('span', {}, face));
    const more = el('button', { className: 'more', onclick: () => bookMenu(book), attrs: { 'aria-label': `Options for ${book.title}` } });
    more.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
    return el('li', {}, open, el('div', { className: 'card' },
      el('div', {}, el('b', { textContent: book.title }), el('small', { textContent: book.author || 'Unknown author' }), el('small', { textContent: read })), more));
  }));
}

function notice(text, bar = false) {
  const p = el('p', { textContent: text }), fill = el('i');
  const box = el('div', { className: 'notice' }, p, bar ? el('div', { className: 'track' }, fill) : el('button', { textContent: 'OK', onclick: () => box.remove() }));
  $('notices').append(box);
  return { box, text: s => { p.textContent = s; }, at: f => { fill.style.width = Math.round(f * 100) + '%'; } };
}

async function importFiles(files) {
  busyImporting++;
  for (const file of files) {
    const name = file.name.replace(/\.(epub|pdf)$/i, '').replace(/_/g, ' ').trim();
    const busy = notice(`Adding ${name}`, true);
    try {
      const buf = await file.arrayBuffer();
      const head = new TextDecoder('latin1').decode(buf.slice(0, 1024));
      const kind = head.startsWith('PK') ? 'epub' : head.includes('%PDF-') ? 'pdf' : null;
      if (!kind) throw new ImportError('This isn’t an EPUB or a PDF.');
      const parsed = kind === 'epub' ? await (await import('./epub.js')).importEpub(buf, busy.at) : await (await import('./pdf.js')).importPdf(buf, busy.at);
      const { title, author, cover, ...content } = parsed;
      const book = {
        id: crypto.randomUUID?.() ?? String(Date.now()) + Math.random(), kind, title: title || name, author, cover,
        added: Date.now(), frac: 0, marks: [], view: content.blocks.length ? 'text' : 'pages', size: buf.byteLength,
      };
      const twin = books.find(b => b.kind === kind && b.size === book.size && b.title === book.title);
      if (twin) { busy.box.remove(); notice(`${book.title} is already in your library.`); continue; }
      await db.addBook(book, content, buf);
      books.push(book);
      busy.box.remove();
      showShelf();
      if (kind === 'pdf' && !content.blocks.length) notice(`${book.title} is made of scanned pictures, so it will show its original pages.`);
    } catch (e) {
      busy.box.remove();
      const full = e?.name === 'QuotaExceededError';
      if (!(e instanceof ImportError)) console.error(e);
      notice(`${name} wasn’t added. ${full ? 'There isn’t enough free space on this iPad.' : e instanceof ImportError ? e.message : 'Something in the file couldn’t be read.'}`);
    }
  }
  busyImporting--;
  navigator.storage?.persist?.().catch(() => {});
}

function ask(build) {
  const d = $('dialog');
  // Not showModal(): that would cover the band that keeps the top of the screen clear.
  const close = () => { d.close(); $('scrim').hidden = true; $('library').inert = false; matchEdges(); };
  d.replaceChildren(...build(close));
  $('scrim').onclick = close; $('scrim').hidden = false; $('library').inert = true; matchEdges();
  d.onkeydown = e => { if (e.key === 'Escape') close(); };
  d.show();
}

function bookMenu(book) {
  ask(close => {
    const title = el('input', { value: book.title, id: 'edit-title', autocomplete: 'off' });
    const author = el('input', { value: book.author ?? '', id: 'edit-author', autocomplete: 'off' });
    return [
      el('h2', { textContent: 'Book details' }),
      el('label', {}, 'Title', title), el('label', {}, 'Author', author),
      el('div', { className: 'acts' },
        el('button', { className: 'button', textContent: 'Remove', onclick: () => { close(); confirmRemove(book); } }),
        el('button', { className: 'button', textContent: 'Cancel', onclick: close }),
        el('button', { className: 'button main', textContent: 'Save', onclick: async () => {
          book.title = title.value.trim() || book.title; book.author = author.value.trim();
          close(); await db.saveBook(book); showShelf();
        } })),
    ];
  });
}

function confirmRemove(book) {
  ask(close => [
    el('h2', { textContent: `Remove ${book.title}?` }),
    el('p', { textContent: 'This removes the book, your place in it and its bookmarks from this iPad. The file you imported it from is not touched.' }),
    el('div', { className: 'acts' },
      el('button', { className: 'button', textContent: 'Keep it', onclick: close }),
      el('button', { className: 'button main', textContent: 'Remove book', onclick: async () => {
        close(); await db.removeBook(book.id); books = books.filter(b => b !== book); showShelf();
      } })),
  ]);
}

/* ---------- reader ---------- */

const view = $('reader');
let jumpFrom = null, wake = null, wakeTimer;

const reader = new Reader($('pages'), {
  measure: measureGap,
  busy: on => { $('opening').hidden = !on; },
  tap: () => menu(true),
  touch: () => {
    $('jump-back').hidden = true;
    const open = view.classList.contains('menu') || !$('meaning').hidden;
    if (open) { menu(false); hideMeaning(); }
    return open;
  },
  hold: showMeaning,
  change: info => { hideMeaning(); showPlace(info); matchEdges(); stayAwake(); },
  jumped: from => {
    jumpFrom = from;
    const b = $('jump-back');
    b.textContent = 'Go back to where I was'; b.hidden = false;
    clearTimeout(b.timer); b.timer = setTimeout(() => { b.hidden = true; }, 12000);
  },
});

/* ---------- dictionary ---------- */

let asked = 0;
function hideMeaning() { asked++; $('meaning').hidden = true; $('word-marks').replaceChildren(); }

function duneEntry(entry) {
  return el('section', {}, el('h2', { textContent: entry.word }), el('small', { textContent: 'Dune words' }), el('p', { textContent: entry.meaning }));
}

async function showMeaning({ words, at }) {
  menu(false); hideMeaning();
  const mine = asked;
  let found;
  try { found = await lookUp(words, at, isDune(reader.book)); } catch (e) { console.warn(e); }
  if (mine !== asked || view.hidden) return;
  const picked = found ? words.slice(found.from, found.to + 1) : [words[at]];
  const page = $('pages').getBoundingClientRect();
  $('word-marks').replaceChildren(...picked.map(w => {
    const m = el('i');
    Object.assign(m.style, { left: page.left + w.x - 3 + 'px', top: page.top + w.y + 'px', width: w.w + 6 + 'px', height: w.h + 'px' });
    return m;
  }));
  const parts = [];
  if (found?.dune) parts.push(duneEntry(found.dune));
  for (const e of found?.english ?? []) {
    parts.push(el('section', {}, el('h2', { textContent: e.word === found.word.toLowerCase() ? found.word : e.word }), ...e.senses.flatMap(([pos, defs]) => [
      el('small', { textContent: pos }), el('ol', { className: defs.length > 1 ? '' : 'one' }, ...defs.map(d => el('li', { textContent: d }))),
    ])));
  }
  if (!parts.length) parts.push(el('section', {}, el('h2', { textContent: found?.word ?? words[at].text }), el('p', { textContent: found ? 'There’s no entry for this word.' : 'The dictionary isn’t on this iPad yet. Connect to the internet once and try again.' })));
  const card = $('meaning');
  card.replaceChildren(...parts); card.hidden = false; card.scrollTop = 0;
  // Sit beside the word: below it if there is room, otherwise above.
  const first = picked[0], last = picked.at(-1), W = innerWidth, H = innerHeight, cw = card.offsetWidth;
  const below = page.top + last.y + last.h + 12, above = page.top + first.y - 12;
  const under = H - below - 24 >= Math.min(card.scrollHeight, 220) || H - below > above;
  card.style.maxHeight = Math.min(380, under ? H - below - 24 : above - 50) + 'px';
  card.style.left = Math.max(14, Math.min(W - cw - 14, page.left + first.x + first.w / 2 - cw / 2)) + 'px';
  card.style.top = under ? below + 'px' : above - card.offsetHeight + 'px';
}

async function openBook(book) {
  $('library').hidden = true; view.hidden = false; matchEdges();
  $('top-title').firstElementChild.textContent = book.title;
  $('top-title').lastElementChild.textContent = book.author ?? '';
  $('jump-back').hidden = true;
  $('tab-dune').hidden = !isDune(book);
  menu(false); hideMeaning();
  try {
    await reader.open(book);
    try { localStorage.setItem('bedside-open', book.id); } catch { /* storage is off */ }
  } catch (e) { console.error(e); closeBook(); notice(e.message); }
}

function closeBook() {
  reader.close(); menu(false); hideMeaning();
  try { localStorage.removeItem('bedside-open'); } catch { /* storage is off */ }
  view.hidden = true; $('library').hidden = false; matchEdges();
  wake?.release().catch(() => {}); wake = null;
  showShelf(); useUpdate();
}

function showPlace(i) {
  const pct = Math.round(i.frac * 100);
  const cover = i.end === 0;
  $('bar').firstElementChild.style.width = i.frac * 100 + '%';
  $('strip').classList.toggle('bare', !settings.details);
  $('strip-left').textContent = cover ? '' : i.end === i.total ? 'The end' : i.left ? `${i.left} ${i.left === 1 ? 'page' : 'pages'} left${reader.toc.length ? ' in chapter' : ''}` : 'Last page of chapter';
  $('strip-right').textContent = `${pct}%`;
  $('where-chapter').textContent = cover ? 'Cover' : i.chapter;
  $('where-page').textContent = cover ? `${i.total} pages` : (i.page && i.page !== i.end ? `Pages ${i.page} and ${i.end}` : `Page ${i.end}`) + ` of ${i.total}`;
  const s = $('scrub');
  s.max = reader.lastSpot;
  if (document.activeElement !== s || !s.moving) s.value = reader.at;
  s.style.setProperty('--fill', (s.value / (s.max || 1)) * 100 + '%');
  $('mark').setAttribute('aria-pressed', i.marked);
  $('mark').disabled = cover;
  $('spoken').textContent = reader.shown().flatMap(p => reader.pages[p].items ?? []).flatMap(it => (it.segs ?? []).map(x => x[1])).join(' ');
}

function menu(on) {
  if (on) hideMeaning();
  view.classList.toggle('menu', on); matchEdges();
  $('top').inert = $('bottom').inert = !on;
  if (!on) sheet(null);
}

function sheet(name) {
  for (const s of ['contents', 'look']) {
    const open = s === name;
    $(s).classList.toggle('open', open); $(s).inert = !open;
    $('open-' + s).setAttribute('aria-expanded', open);
  }
  if (name === 'contents') showList('toc');
  if (name === 'look') showLook();
}

async function showWords() {
  const find = el('input', { type: 'search', id: 'word-search', placeholder: 'Find a word', autocomplete: 'off', attrs: { 'aria-label': 'Find a Dune word', autocapitalize: 'off', spellcheck: 'false' } });
  const box = el('div', { id: 'words' });
  $('list').replaceChildren(find, box);
  const { list } = await duneWords().catch(() => ({ list: [] }));
  const fill = () => {
    const want = find.value.trim().toLowerCase();
    const some = list.filter(w => w.word.toLowerCase().includes(want));
    box.replaceChildren(...(some.length ? some.map(duneEntry) : [el('p', { className: 'none', textContent: list.length ? 'No Dune word matches that.' : 'The word list couldn’t be loaded.' })]));
  };
  find.oninput = fill; fill();
}

function showList(which) {
  for (const t of ['toc', 'marks', 'dune']) $('tab-' + t).setAttribute('aria-selected', which === t);
  if (which === 'dune') { showWords(); return; }
  const go = page => { menu(false); reader.goto(page, true); };
  let rows;
  if (which === 'toc') {
    const now = reader.chapterAt(reader.shown().at(-1));
    rows = [el('button', { className: 'go', onclick: () => go(0) }, el('span', { textContent: 'Cover' }), el('span'))];
    rows.push(...reader.toc.map(t => {
      const b = el('button', { className: 'go', onclick: () => go(t.page) }, el('span', { textContent: t.title }), el('span', { textContent: t.page }));
      b.style.paddingLeft = 10 + Math.min(t.depth, 4) * 18 + 'px';
      if (t === now) b.setAttribute('aria-current', 'true');
      return b;
    }));
  } else {
    const marks = (reader.book.marks ?? []).map(m => ({ m, page: reader.pageOf(m) })).sort((a, b) => a.page - b.page);
    rows = marks.map(({ m, page }) => {
      const bin = el('button', { className: 'icon', attrs: { 'aria-label': 'Remove bookmark' }, onclick: () => { reader.removeMark(m); showList('marks'); } });
      bin.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>';
      const chapter = reader.chapterAt(page)?.title;
      return el('div', { className: 'row' }, el('button', { className: 'go', onclick: () => go(page) },
        el('span', {}, el('span', { className: 'words', textContent: m.words }), chapter ? el('small', { textContent: chapter }) : null), el('span', { textContent: page })), bin);
    });
    if (!rows.length) rows = [el('p', { className: 'none', textContent: 'Tap the top right corner of a page to bookmark it.' })];
  }
  $('list').replaceChildren(...rows);
  $('list').querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
}

let relayoutTimer;
const relayout = () => { clearTimeout(relayoutTimer); relayoutTimer = setTimeout(() => reader.relayout(), 180); };

function showLook() {
  const pdf = reader.book.kind === 'pdf' && reader.content.blocks.length;
  const original = reader.view === 'pages';
  const choices = (key, options, after, cls = '') => {
    const box = el('div', { className: 'choices ' + cls });
    for (const [value, label, style] of options) {
      const b = el('button', { textContent: label, onclick: () => {
        change(key, value);
        for (const o of box.children) o.setAttribute('aria-pressed', o === b);
        after();
      }, attrs: { 'aria-pressed': settings[key] === value } });
      Object.assign(b.style, style);
      box.append(b);
    }
    return box;
  };
  const group = (name, body) => el('fieldset', {}, el('legend', { textContent: name }), body);
  const toggle = (name, key, after) => {
    const b = el('button', { className: 'switch', attrs: { role: 'switch', 'aria-checked': settings[key], 'aria-label': name }, onclick: () => { change(key, !settings[key]); b.setAttribute('aria-checked', settings[key]); after(); } });
    return el('div', { className: 'line' }, el('span', { textContent: name }), b);
  };
  const out = el('output', { textContent: settings.size });
  const size = by => { change('size', Math.max(14, Math.min(36, settings.size + by))); out.textContent = settings.size; relayout(); };
  const dim = el('input', { type: 'range', id: 'dim-range', min: 0, max: 70, value: settings.dim, oninput: () => { change('dim', +dim.value); dim.style.setProperty('--fill', dim.value / 0.7 + '%'); applyTheme(); } });
  dim.style.setProperty('--fill', settings.dim / 0.7 + '%');

  const kids = [];
  if (pdf) {
    const box = el('div', { className: 'choices' });
    for (const [v, label] of [['text', 'Book layout'], ['pages', 'Original pages']]) box.append(el('button', { textContent: label, attrs: { 'aria-pressed': reader.view === v }, onclick: () => { reader.setView(v); showLook(); } }));
    kids.push(group('Show this PDF as', box));
  }
  kids.push(group('Colours', choices('theme', Object.entries(THEMES).map(([k, t]) => [k, t.name, { background: t.paper, color: t.ink }]), () => { applyTheme(); reader.applyTheme(); }, 'swatches')));
  kids.push(el('fieldset', {}, el('label', { htmlFor: 'dim-range', className: 'name', textContent: 'Dim the screen further' }), dim));
  if (!original) {
    kids.push(el('fieldset', {}, el('div', { className: 'line' }, el('span', { textContent: 'Text size' }),
      el('div', { className: 'stepper' }, el('button', { textContent: 'A', onclick: () => size(-1), attrs: { 'aria-label': 'Smaller text' } }), out, el('button', { textContent: 'A', onclick: () => size(1), attrs: { 'aria-label': 'Larger text' } })))));
    kids.push(group('Font', choices('font', Object.entries(FONTS).map(([k, f]) => [k, f[0], { fontFamily: f[1] }]), relayout, 'fonts')));
    kids.push(group('Line spacing', choices('leading', [[1.35, 'Close'], [1.5, 'Normal'], [1.7, 'Open']], relayout)));
    kids.push(group('Margins', choices('margins', [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']], relayout)));
  }
  kids.push(group('Page turn', choices('turn', [['curl', 'Curl'], ['slide', 'Slide'], ['none', 'None']], () => {})));
  if (!original) kids.push(toggle('Straight right edge', 'justify', relayout));
  kids.push(toggle('Show title and page details', 'details', () => { reader.applyTheme(); showPlace(reader.info); }));
  $('look').replaceChildren(...kids);
}

// Keep the screen on while someone is reading, but let it sleep if they nod off.
async function stayAwake() {
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => { wake?.release().catch(() => {}); wake = null; }, 6 * 60000);
  if (wake && !wake.released) return;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; }
}

/* ---------- controls ---------- */

$('picker').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; importFiles(f); });
$('to-library').onclick = closeBook;
$('open-contents').onclick = () => sheet($('contents').classList.contains('open') ? null : 'contents');
$('open-look').onclick = () => sheet($('look').classList.contains('open') ? null : 'look');
$('mark').onclick = () => reader.toggleMark();
$('tab-toc').onclick = () => showList('toc');
$('tab-marks').onclick = () => showList('marks');
$('tab-dune').onclick = () => showList('dune');
$('jump-back').onclick = () => { $('jump-back').hidden = true; if (jumpFrom) reader.goto(reader.pageOf(jumpFrom)); };

const scrub = $('scrub');
scrub.addEventListener('input', () => {
  scrub.moving = true;
  const page = reader.shown(+scrub.value).at(-1);
  $('where-chapter').textContent = page ? reader.chapterAt(page)?.title ?? '' : 'Cover';
  $('where-page').textContent = `Page ${page} of ${reader.last}`;
  scrub.style.setProperty('--fill', (scrub.value / (scrub.max || 1)) * 100 + '%');
});
scrub.addEventListener('change', () => { scrub.moving = false; reader.goto(reader.firstPage(+scrub.value), true); });

addEventListener('keydown', e => {
  if (view.hidden || e.target.matches('input')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); reader.flip(1); }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); reader.flip(-1); }
  if (e.key === 'Escape') menu(!view.classList.contains('menu'));
});
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (view.hidden) importFiles([...e.dataTransfer.files]); });
document.addEventListener('gesturestart', e => e.preventDefault());

/* ---------- start ---------- */

function installHint() {
  if (installed || self !== top || !/iPad|iPhone|Macintosh/.test(navigator.userAgent) || !navigator.maxTouchPoints) return;
  $('install').hidden = false;
  $('install').append(el('p', {}, el('b', { textContent: 'Add this to your Home Screen before you import books. ' }),
    'Tap Safari’s Share button, then Add to Home Screen, and open it from the new icon. Books you import here in Safari won’t show up there.'));
}

// Updates download by themselves and are switched on from the library, never in the middle of a book.
let updates = null, busyImporting = 0;
function useUpdate() {
  if (updates?.waiting && view.hidden && $('scrim').hidden && !busyImporting) updates.waiting.postMessage('take-over');
}
async function keepUpdated() {
  if (!('serviceWorker' in navigator) || self !== top) return;
  try {
    let first = !navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (first) first = false; else location.reload(); });
    updates = await navigator.serviceWorker.register('sw.js');
    useUpdate();
    updates.addEventListener('updatefound', () => updates.installing?.addEventListener('statechange', useUpdate));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) updates.update().catch(() => {}); });
  } catch (e) { console.warn('Offline copy not saved', e); }
}

async function start() {
  measureGap(); applyTheme();
  installHint();
  keepUpdated();
  await Promise.all(['400 20px Literata', '700 20px Literata', 'italic 400 20px Literata'].map(f => document.fonts.load(f).catch(() => {})));
  try {
    books = await db.listBooks();
    let greeted = true;
    try { greeted = localStorage.getItem('bedside-greeted'); localStorage.setItem('bedside-greeted', '1'); } catch { /* storage is off */ }
    if (!greeted && !books.length) {
      const { book, content } = welcomeBook();
      await db.addBook(book, content);
      books.push(book);
    }
  } catch (e) {
    console.error(e);
    notice('Your library couldn’t be opened. Close the app fully and open it again.');
  }
  showShelf();
  let open = null;
  try { open = localStorage.getItem('bedside-open'); } catch { /* storage is off */ }
  const book = books.find(b => b.id === open);
  if (book) openBook(book);
}
start();
