import * as db from './db.js';
import { ImportError } from './blocks.js';
import { Reader, drawPlainCover } from './reader.js';
import { FONTS } from './layout.js';
import { THEMES, settings, change, keepTime, setEvening, setEveTheme } from './settings.js';
import { $, el, switchLine } from './ui.js';
import { duneWords, isDune, lookUp } from './dictionary.js';
import { noteText } from './notes.js';
import { findSheet } from './find-sheet.js';
import { claimWaiting, showBackup } from './backup.js';
import { minutesFor, pageTurned, pauseClock } from './pace.js';
import { welcomeBook } from './welcome.js';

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

// Colours change for the evening only when the app opens, comes back, or has just turned a page.
function checkEvening() {
  if (!keepTime()) return;
  applyTheme();
  if (view.hidden) return;
  reader.applyTheme();
  if ($('look').classList.contains('open')) showLook();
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
      const back = claimWaiting(book);                    // a restored backup may have been waiting for this book
      await db.addBook(book, content, buf);
      if (back) back.settle();
      books.push(book);
      busy.box.remove();
      showShelf();
      if (back?.told) notice(`Your place and bookmarks in ${book.title} are back.`);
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
let wake = null, wakeTimer, lastSpot = null;

const reader = new Reader($('pages'), {
  measure: measureGap,
  busy: on => { $('opening').hidden = !on; },
  tap: () => menu(true),
  touch: () => {
    $('jump-back').hidden = true;
    const open = view.classList.contains('menu') || !$('meaning').hidden;
    if (open) menu(false);
    hideMeaning();
    return open;
  },
  hold: showMeaning,
  note: showNote,
  dim: level => {                                          // null: the finger has lifted
    if (level === null) { $('dim-pill').hidden = true; change('dim', settings.dim); return; }
    settings.dim = level; applyTheme();
    $('dim-pill').textContent = level ? `Dimmed ${Math.round(level / 0.7)}%` : 'Not dimmed';
    $('dim-pill').hidden = false;
  },
  change: (info, moved) => {
    if (moved) { pageTurned(reader.at === lastSpot?.at + 1, lastSpot?.letters, lastSpot?.pages); checkEvening(); } else if (moved === false) pauseClock();
    if (moved !== undefined) lastSpot = { at: reader.at, letters: reader.lettersTo(info.end + 1) - reader.lettersTo(info.page), pages: reader.shown().length };
    hideMeaning(); showPlace(info); matchEdges(); stayAwake();
  },
  jumped: () => {
    const b = $('jump-back');
    b.textContent = 'Go back to where I was'; b.hidden = reader.backPage === null;
    clearTimeout(b.timer); b.timer = setTimeout(() => { b.hidden = true; }, 12000);
  },
});

const jump = page => { menu(false); reader.goto(page, true); };
const finder = findSheet(reader, hit => { jump(reader.pageOf(hit)); lightUp(reader.boxesFor(hit)); });

/* ---------- dictionary ---------- */

let asked = 0;
function hideMeaning() { asked++; $('meaning').hidden = true; $('word-marks').replaceChildren(); }

function duneEntry(entry) {
  return el('section', {}, el('h2', { textContent: entry.word }), el('small', { textContent: 'Dune words' }), el('p', { textContent: entry.meaning }));
}

function meaningParts(found) {
  const parts = found?.dune ? [duneEntry(found.dune)] : [];
  for (const e of found?.english ?? []) {
    parts.push(el('section', {}, el('h2', { textContent: e.word === found.word.toLowerCase() ? found.word : e.word }), ...e.senses.flatMap(([pos, defs]) => [
      el('small', { textContent: pos }), el('ol', { className: defs.length > 1 ? '' : 'one' }, ...defs.map(d => el('li', { textContent: d }))),
    ])));
  }
  return parts;
}

// boxes: places on the pages, as { x, y, w, h }.
function lightUp(boxes) {
  const page = $('pages').getBoundingClientRect();
  $('word-marks').replaceChildren(...boxes.map(w => {
    const m = el('i');
    Object.assign(m.style, { left: page.left + w.x - 3 + 'px', top: page.top + w.y + 'px', width: w.w + 6 + 'px', height: w.h + 'px' });
    return m;
  }));
}

// Show a card beside these boxes: below them if there is room, otherwise above.
function showCard(parts, boxes) {
  lightUp(boxes);
  const card = $('meaning'), page = $('pages').getBoundingClientRect();
  card.style.maxHeight = '';
  card.replaceChildren(...parts); card.hidden = false; card.scrollTop = 0;
  const first = boxes[0], last = boxes.at(-1), W = innerWidth, H = innerHeight, cw = card.offsetWidth;
  const below = page.top + last.y + last.h + 12, above = page.top + first.y - 12;
  const under = H - below - 24 >= Math.min(card.scrollHeight, 220) || H - below > above;
  card.style.maxHeight = Math.min(380, under ? H - below - 24 : above - 50) + 'px';
  card.style.left = Math.max(14, Math.min(W - cw - 14, page.left + first.x + first.w / 2 - cw / 2)) + 'px';
  card.style.top = under ? below + 'px' : above - card.offsetHeight + 'px';
}

async function showMeaning({ words, at, page }) {
  menu(false); hideMeaning();
  const mine = asked, { book } = reader;
  let found;
  try { found = await lookUp(words, at, isDune(book)); } catch (e) { console.warn(e); }
  if (mine !== asked || view.hidden) return;
  let parts = meaningParts(found);
  if (parts.length) {                                      // keep the last hundred for the Words list
    book.words = [{ w: found.word, ...reader.posOf(page), at: Date.now() }, ...(book.words ?? []).filter(x => x.w !== found.word)].slice(0, 100);
    reader.save();
  } else parts = [el('section', {}, el('h2', { textContent: found?.word ?? words[at].text }), el('p', { textContent: found ? 'There’s no entry for this word.' : 'The dictionary isn’t on this iPad yet. Connect to the internet once and try again.' }))];
  showCard(parts, found ? words.slice(found.from, found.to + 1) : [words[at]]);
}

// Shows a footnote where it is mentioned. Returns false if there is no text to show.
function showNote(link) {
  const paras = noteText(reader.content, link.to);
  if (!paras.length) return false;
  hideMeaning();
  showCard([el('section', {}, el('h2', { textContent: 'Note' }), ...paras.map(t => el('p', { textContent: t })),
    el('button', { className: 'plain', textContent: 'Go to note', onclick: () => { hideMeaning(); reader.follow(link.to); } }))], [link.box]);
  return true;
}

async function openBook(book) {
  $('library').hidden = true; view.hidden = false; matchEdges();
  $('top-title').firstElementChild.textContent = book.title;
  $('top-title').lastElementChild.textContent = book.author ?? '';
  $('jump-back').hidden = true;
  menu(false); hideMeaning(); checkEvening();
  try {
    await reader.open(book);
    $('open-find').hidden = !reader.content?.blocks.length;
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
  $('strip-left').textContent = cornerText(i);
  const back = reader.backPage;
  $('back-to').hidden = back === null;
  $('back-to').textContent = `Back to page ${back}`;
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

// What is left before the chapter ends, or before a break if one comes sooner.
function cornerText({ end, total, stop }) {
  if (!end || settings.corner === 'none') return '';
  if (end === total) return 'The end';
  const minutes = settings.corner === 'minutes' && stop.letters !== null ? minutesFor(stop.letters) : null;
  const where = stop.gap ? ' to the next break' : reader.toc.length ? ' left in chapter' : ' left';
  if (minutes !== null) return minutes < 1 ? `Under a minute${where}` : `About ${minutes} min${where}`;
  if (!stop.pages) return stop.gap ? 'Break after this page' : 'Last page of chapter';
  return `${stop.pages} ${stop.pages === 1 ? 'page' : 'pages'}${where}`;
}

// Tap the corner: pages, then minutes, then nothing.
function nextCorner() {
  const { stop } = reader.info, timed = stop.letters !== null;
  hideMeaning();
  change('corner', settings.corner === 'pages' && timed ? 'minutes' : settings.corner === 'none' ? 'pages' : 'none');
  const corner = $('strip-left');
  corner.textContent = cornerText(reader.info);
  if (settings.corner === 'minutes' && reader.info.end && minutesFor(1) === null) {
    corner.textContent = 'Minutes after a few more pages';
    setTimeout(() => { if (reader.pages) corner.textContent = cornerText(reader.info); }, 3000);
  }
}

function menu(on) {
  if (on) hideMeaning();
  view.classList.toggle('menu', on); matchEdges();
  $('top').inert = $('bottom').inert = !on;
  if (!on) sheet(null);
}

function sheet(name) {
  for (const s of ['contents', 'find', 'look']) {
    const open = s === name;
    $(s).classList.toggle('open', open); $(s).inert = !open;
    $('open-' + s).setAttribute('aria-expanded', open);
  }
  if (name === 'contents') showList('toc');
  if (name === 'look') showLook();
  if (name === 'find') finder.open(); else finder.close();
}

// Words looked up in this book, newest first, and in a Dune book the list of Dune words after them.
async function showWords() {
  const { book } = reader, dune = isDune(book), mine = book.words ?? [];
  const find = el('input', { type: 'search', id: 'word-search', className: 'field', placeholder: 'Find a word', autocomplete: 'off', attrs: { 'aria-label': 'Find a word', autocapitalize: 'off', spellcheck: 'false' } });
  const box = el('div', { id: 'words' });
  find.hidden = !dune && !mine.length;
  $('list').replaceChildren(find, box);
  const { list } = dune ? await duneWords().catch(() => ({ list: [] })) : { list: [] };
  const none = textContent => el('p', { className: 'none', textContent });
  const fill = () => {
    const want = find.value.trim().toLowerCase(), wanted = w => w.toLowerCase().includes(want);
    const looked = mine.filter(x => wanted(x.w)), some = list.filter(x => wanted(x.word));
    box.replaceChildren();
    if (dune) box.append(el('h3', { textContent: 'Looked up' }));
    box.append(...(looked.length ? looked.map(lookedUp) : [none(mine.length ? 'No looked-up word matches that.' : 'Press and hold a word on the page to look it up. It will be kept here.')]));
    if (dune) box.append(el('h3', { textContent: 'Dune words' }), el('div', { className: 'dune-list' }, ...(some.length ? some.map(duneEntry) : [none(list.length ? 'No Dune word matches that.' : 'The word list couldn’t be loaded.')])));
  };
  find.oninput = fill; fill();
}

// One looked-up word. Tapping it opens its meaning underneath.
function lookedUp(item) {
  const page = reader.pageOf(item), under = el('div', { className: 'meant', hidden: true });
  const row = el('button', { className: 'go', attrs: { 'aria-expanded': false }, onclick: async () => {
    if (!under.childElementCount) {
      const found = await lookUp(item.w.split(/[\s-]+/).map(text => ({ text })), 0, isDune(reader.book)).catch(() => null);
      const parts = meaningParts(found);
      under.replaceChildren(...(parts.length ? parts : [el('p', { textContent: 'The meaning couldn’t be loaded.' })]), el('button', { className: 'plain', textContent: `Go to page ${page}`, onclick: () => jump(page) }));
    }
    under.hidden = !under.hidden; row.setAttribute('aria-expanded', !under.hidden);
  } }, el('span', { textContent: item.w }), el('span', { textContent: page }));
  return el('div', {}, row, under);
}

function showList(which) {
  for (const t of ['toc', 'marks', 'words']) $('tab-' + t).setAttribute('aria-selected', which === t);
  if (which === 'words') { showWords(); return; }
  let rows;
  if (which === 'toc') {
    const now = reader.chapterAt(reader.shown().at(-1));
    rows = [el('button', { className: 'go', onclick: () => jump(0) }, el('span', { textContent: 'Cover' }), el('span'))];
    rows.push(...reader.toc.map(t => {
      const b = el('button', { className: 'go', onclick: () => jump(t.page) }, el('span', { textContent: t.title }), el('span', { textContent: t.page }));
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
      return el('div', { className: 'row' }, el('button', { className: 'go', onclick: () => jump(page) },
        el('span', {}, el('span', { className: 'words', textContent: m.words }), chapter ? el('small', { textContent: chapter }) : null), el('span', { textContent: page })), bin);
    });
    if (!rows.length) rows = [el('p', { className: 'none', textContent: 'Tap the top right corner of a page to bookmark it.' })];
  }
  $('list').replaceChildren(...rows);
  $('list').querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
}

let relayoutTimer;
const relayout = () => { clearTimeout(relayoutTimer); relayoutTimer = setTimeout(() => reader.relayout(), 180); };

let moreOpen = false;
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
  const toggle = (name, key, after) => switchLine(name, settings[key], on => { change(key, on); after?.(); });
  const swatches = Object.entries(THEMES).map(([k, t]) => [k, t.name, { background: t.paper, color: t.ink }]);
  const recolour = () => { applyTheme(); reader.applyTheme(); showLook(); };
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
  kids.push(group('Colours', choices('theme', swatches, () => { applyTheme(); reader.applyTheme(); }, 'swatches')));
  kids.push(el('fieldset', {}, el('label', { htmlFor: 'dim-range', className: 'name', textContent: 'Dim the screen further' }), dim));
  if (!original) {
    kids.push(el('fieldset', {}, el('div', { className: 'line' }, el('span', { textContent: 'Text size' }),
      el('div', { className: 'stepper' }, el('button', { textContent: 'A', onclick: () => size(-1), attrs: { 'aria-label': 'Smaller text' } }), out, el('button', { textContent: 'A', onclick: () => size(1), attrs: { 'aria-label': 'Larger text' } })))));
    kids.push(group('Font', choices('font', Object.entries(FONTS).map(([k, f]) => [k, f[0], { fontFamily: f[1] }]), relayout, 'fonts')));
    kids.push(group('Line spacing', choices('leading', [[1.35, 'Close'], [1.5, 'Normal'], [1.7, 'Open']], relayout)));
    kids.push(group('Margins', choices('margins', [['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Wide']], relayout)));
  }
  kids.push(group('Page turn', choices('turn', [['curl', 'Curl'], ['slide', 'Slide'], ['none', 'None']], () => {})));

  // Things people set once, tucked away at the bottom.
  const more = el('div', { hidden: !moreOpen });
  const opener = el('button', { className: 'line more-options', attrs: { 'aria-expanded': moreOpen }, onclick: () => {
    moreOpen = !moreOpen; more.hidden = !moreOpen; opener.setAttribute('aria-expanded', moreOpen);
    if (moreOpen) more.scrollIntoView({ block: 'nearest' });
  } });
  opener.innerHTML = '<span>More options</span><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>';
  if (!original) more.append(toggle('Straight right edge', 'justify', relayout));
  more.append(toggle('Show title and page details', 'details', () => { reader.applyTheme(); showPlace(reader.info); }));
  more.append(toggle('Tap either side for the next page', 'bothNext', showLook));
  if (settings.bothNext) more.append(el('p', { className: 'hint', textContent: 'Swipe right to go back a page.' }));
  more.append(toggle('Slide up or down the left edge to dim', 'slideDim'));
  more.append(switchLine('Change colours in the evening', settings.evening, on => { setEvening(on); recolour(); }));
  if (settings.evening) {
    const box = el('div', { className: 'choices swatches' });
    for (const [k, textContent, style] of swatches) {
      const b = el('button', { textContent, attrs: { 'aria-pressed': settings.eveTheme === k }, onclick: () => { setEveTheme(k); recolour(); } });
      Object.assign(b.style, style); box.append(b);
    }
    const start = by => { change('eveStart', Math.max(17, Math.min(23, settings.eveStart + by))); keepTime(); recolour(); };
    more.append(el('div', { className: 'sub' }, box,
      el('div', { className: 'line' }, el('span', { textContent: 'Start at' }), el('div', { className: 'stepper wide' },
        el('button', { textContent: '−', onclick: () => start(-1), attrs: { 'aria-label': 'Earlier' } }), el('output', { textContent: settings.eveStart + ':00' }), el('button', { textContent: '+', onclick: () => start(1), attrs: { 'aria-label': 'Later' } }))),
      el('p', { textContent: 'Your daytime colours come back at 7:00. If you pick a colour by hand, it stays until the next change.' })));
  }
  const top = $('look').scrollTop;
  $('look').replaceChildren(...kids, opener, more);
  $('look').scrollTop = top;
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
$('tab-words').onclick = () => showList('words');
$('open-find').onclick = () => sheet($('find').classList.contains('open') ? null : 'find');
$('strip-left').onclick = nextCorner;
$('open-backup').onclick = () => showBackup({ books: () => books, installed, ask, notice, done: () => { applyTheme(); showShelf(); } });
$('jump-back').onclick = $('back-to').onclick = () => { $('jump-back').hidden = true; menu(false); reader.goBack(); };
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pauseClock(); return; }
  checkEvening();
  if (!view.hidden && reader.pages) stayAwake();
});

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
// How much is left above the keyboard, so the search results end where it begins.
window.visualViewport?.addEventListener('resize', () => document.documentElement.style.setProperty('--seen', visualViewport.height + 'px'));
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
  keepTime(); measureGap(); applyTheme();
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
