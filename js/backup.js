// Saves places, bookmarks and settings to a small file, and puts them back. The books themselves are not in it.
import { norm } from './blocks.js';
import { settings, cleanSettings, change, keepTime } from './settings.js';
import { saveBook, savePlace } from './db.js';
import { el, switchLine } from './ui.js';

const WAITING = 'bedside-waiting', LAST = 'bedside-backed-up', VERSION = 1;
const day = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const names = list => list.length < 8 ? list.join(', ') : `${list.slice(0, 6).join(', ')} and ${list.length - 6} more`;
const stored = (key, or) => { try { return JSON.parse(localStorage.getItem(key)) ?? or; } catch { return or; } };
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };

/* ---------- the file ---------- */

const place = p => p && { b: p.b, o: p.o, pg: p.pg, cover: p.cover };

export function makeBackup(books) {
  const { part, day: daytime, ...rest } = settings;       // which evening it is belongs to this iPad, not to the file
  if (settings.evening && part?.eve) rest.theme = daytime ?? rest.theme;
  return {
    app: 'bedside', version: VERSION, made: Date.now(), settings: cleanSettings(rest),
    books: [...books.filter(b => b.kind !== 'guide').map(b => ({
      title: b.title, author: b.author ?? '', kind: b.kind, size: b.size, view: b.view, frac: b.frac ?? 0, lastRead: b.lastRead ?? null, pos: place(b.pos) ?? null,
      marks: (b.marks ?? []).map(m => ({ ...place(m), words: m.words, at: m.at })),
      words: (b.words ?? []).map(w => ({ ...place(w), w: w.w, at: w.at })),
    })), ...stored(WAITING, [])],                          // books that were never imported again stay in the next backup too
  };
}

const whole = (v, min = 0) => Number.isSafeInteger(v) && v >= min;
const time = v => v == null || (Number.isFinite(v) && v >= 0);
const text = (v, max) => typeof v === 'string' && v.length <= max;
const isPlace = p => !!p && typeof p === 'object' && whole(p.b) && whole(p.o) && (p.pg === undefined || whole(p.pg, 1)) && (p.cover === undefined || typeof p.cover === 'boolean');
const listOf = (v, max, ok) => Array.isArray(v) && v.length <= max && v.every(ok);
const isEntry = e => !!e && typeof e === 'object' && text(e.title, 2000) && !!e.title && text(e.author, 2000) && ['epub', 'pdf'].includes(e.kind) && whole(e.size, 1)
  && Number.isFinite(e.frac) && e.frac >= 0 && e.frac <= 1 && time(e.lastRead) && (e.pos === null || isPlace(e.pos))
  && listOf(e.marks, 10000, m => isPlace(m) && text(m.words, 400) && time(m.at))
  && listOf(e.words, 100, w => isPlace(w) && text(w.w, 200) && time(w.at));

// Returns the backup, or throws an Error with a message for the person.
export function readBackup(src) {
  let got;
  try { got = JSON.parse(src.replace(/^\ufeff/, '')); } catch { /* handled below */ }
  if (got?.app !== 'bedside') throw new Error('That isn’t a Bedside backup.');
  if (got.version > VERSION) throw new Error('That backup was made by a newer version of Bedside. Close the app, open it again and retry.');
  if (got.version !== VERSION || !Number.isFinite(got.made) || Math.abs(got.made) > 8e15 || !got.settings || typeof got.settings !== 'object' || !listOf(got.books, 5000, isEntry)) throw new Error('That backup is damaged, so nothing was changed.');
  const books = got.books.map(e => ({
    title: e.title, author: e.author, kind: e.kind, size: e.size, view: e.view === 'pages' ? 'pages' : 'text', frac: e.frac, pos: e.pos && place(e.pos),
    lastRead: e.lastRead == null ? null : Math.min(e.lastRead, Date.now()),
    marks: e.marks.map(m => ({ ...place(m), words: m.words, at: m.at })), words: e.words.map(w => ({ ...place(w), w: w.w, at: w.at })),
  }));
  return { made: got.made, settings: cleanSettings(got.settings), books };
}

/* ---------- putting it back ---------- */

const same = (book, e) => book.kind === e.kind && book.size === e.size;
const alike = (book, e) => norm(book.title) === norm(e.title) && norm(book.author ?? '') === norm(e.author);

// Pairs each entry with a book: the very same file first, then the same title and author.
export function pairUp(entries, books) {
  const pairs = [], free = new Set(books);
  let left = entries;
  for (const test of [(b, e) => same(b, e) && alike(b, e), same, alike]) {
    left = left.filter(entry => {
      const book = [...free].find(b => b.kind !== 'guide' && test(b, entry));
      if (book) { free.delete(book); pairs.push({ book, entry }); }
      return !book;
    });
  }
  return { pairs, missing: left };
}
export const isNewer = ({ book, entry }) => !!book.lastRead && book.lastRead > (entry.lastRead ?? 0) && !!entry.pos && Math.abs(book.frac - entry.frac) > 1e-6;

// Changes the book's record, but does not save it. Bookmarks are added to the ones already there.
function apply({ book, entry }, usePlace) {
  const loose = !same(book, entry);                       // another edition: the reader finds the nearest spot when it opens
  const add = (have, more, key) => { const seen = new Set(have.map(key)); return [...have, ...more.filter(m => !seen.has(key(m)))]; };
  const key = loose ? m => m.words : m => m.b + ':' + m.o;
  book.marks = add(book.marks ?? [], entry.marks.map(m => (loose ? { ...m, loose: true } : m)), key);
  if (!loose) book.words = add(book.words ?? [], entry.words, w => w.w).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 100);
  if (loose && entry.marks.length) book.loose = 'marks';
  if (usePlace && entry.pos) {
    Object.assign(book, { pos: entry.pos, frac: entry.frac, lastRead: entry.lastRead ?? book.lastRead, back: null });
    if (loose) book.loose = 'place';
    else if (book.kind === 'pdf' && book.view !== 'pages') book.view = entry.view;
  }
}

// For a book that has just been imported: gives it its place if a backup was waiting for it.
export function claimWaiting(book) {
  const waiting = stored(WAITING, []), { pairs, missing } = pairUp(waiting, [book]);
  if (!pairs.length) return false;
  apply(pairs[0], true);
  const { entry } = pairs[0];
  return { told: !!(entry.pos || entry.marks.length), settle: () => { savePlace(book); store(WAITING, missing); } };
}

async function restore(backup, { pairs, missing }, useOlder, useSettings) {
  for (const pair of pairs) { apply(pair, useOlder || !isNewer(pair)); savePlace(pair.book); await saveBook(pair.book); }
  // Keep the rest for when those books are imported. A later backup replaces an earlier one for the same book.
  store(WAITING, [...stored(WAITING, []).filter(w => ![...missing, ...pairs.map(p => p.entry)].some(e => same(w, e) || alike(w, e))), ...missing]);
  if (useSettings) {
    for (const [k, v] of Object.entries(backup.settings)) change(k, v);
    change('part', { eve: false, since: 0 }); keepTime();
  }
}

/* ---------- the sheet ---------- */

function fileFor(books) {
  const src = JSON.stringify(makeBackup(books), null, 1), d = new Date(), two = n => String(n).padStart(2, '0');
  const name = `Bedside backup ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  for (const [end, type] of [['.json', 'application/json'], ['.txt', 'text/plain']]) {
    const file = new File([src], name + end, { type });
    if (navigator.canShare?.({ files: [file] })) return { file, share: true };
  }
  return { file: new File([src], name + '.json', { type: 'application/json' }), share: false };
}

// app: { books, installed, ask, notice, done } where done() runs after a restore.
export async function showBackup({ books, installed, ask, notice, done }) {
  const kept = await navigator.storage?.persisted?.().catch(() => null);
  ask(close => {
    const said = el('p', { className: 'said', attrs: { role: 'status' } });
    const last = stored(LAST, null);
    const saved = () => { store(LAST, Date.now()); said.textContent = 'Done. Keep the file somewhere outside this app, such as iCloud Drive.'; };
    const save = async () => {
      said.textContent = '';
      const { file, share } = fileFor(books());
      if (share) {
        try { await navigator.share({ files: [file] }); saved(); }
        catch (e) { if (e.name !== 'AbortError') said.textContent = 'The backup couldn’t be shared. Please try again.'; }
      } else if (installed) said.textContent = 'This iPad can’t share the file from here. Check that iPadOS is up to date.';
      else {
        const url = URL.createObjectURL(file);
        said.replaceChildren(el('a', { href: url, download: file.name, textContent: 'Download the backup', onclick: () => { store(LAST, Date.now()); setTimeout(() => URL.revokeObjectURL(url), 60000); } }));
      }
    };
    const pick = el('input', { type: 'file', id: 'restore-file', accept: '.json,.txt,application/json,text/plain', onchange: async () => {
      const file = pick.files[0];
      pick.value = '';
      if (!file) return;
      try {
        if (file.size > 20e6) throw new Error('That isn’t a Bedside backup.');
        confirmRestore(readBackup(await file.text()), { books, ask, notice, done });
      } catch (e) { said.textContent = e.message; }
    } });
    return [
      el('h2', { textContent: 'Backup' }),
      el('p', { textContent: 'A backup is a small file with your place, bookmarks and looked-up words for every book, and your settings. The books aren’t in it, so keep those files too.' }),
      kept === false ? el('p', { textContent: 'The iPad could clear this app’s storage if space runs very low, so a backup now and then is worth having.' }) : null,
      last ? el('p', { className: 'quiet', textContent: `Last backup: ${day(last)}` }) : null,
      said,
      el('div', { className: 'acts' }, el('button', { className: 'button', textContent: 'Close', onclick: close }),
        el('label', { className: 'button' }, pick, 'Restore'),
        el('button', { className: 'button main', textContent: 'Save a backup', onclick: save })),
    ].filter(Boolean);
  });
}

function confirmRestore(backup, { books, ask, notice, done }) {
  const match = pairUp(backup.books, books()), newer = match.pairs.filter(isNewer), total = backup.books.length;
  let useOlder = false, useSettings = false;
  ask(close => [
    el('h2', { textContent: 'Restore this backup?' }),
    el('p', { textContent: `It was made on ${day(backup.made)}. ${!total ? 'It has no books in it.' : match.missing.length ? `${match.pairs.length} of its ${total} books ${match.pairs.length === 1 ? 'is' : 'are'} in your library.` : total === 1 ? 'Its one book is in your library.' : `All ${total} of its books are in your library.`}` }),
    match.missing.length ? el('p', { textContent: `Import ${match.missing.length === 1 ? 'this one' : 'these'} again and your place will come back by itself: ${names(match.missing.map(e => e.title))}.` }) : null,
    newer.length ? el('p', { textContent: `You’ve read ${names(newer.map(p => p.book.title))} more recently than this backup, so your place there will stay as it is.` }) : null,
    newer.length ? switchLine('Go back to the older place instead', false, on => { useOlder = on; }) : null,
    switchLine('Use its text and colour settings too', false, on => { useSettings = on; }),
    el('div', { className: 'acts' }, el('button', { className: 'button', textContent: 'Cancel', onclick: close }),
      el('button', { className: 'button main', textContent: 'Restore', onclick: async () => {
        close();
        try {
          await restore(backup, match, useOlder, useSettings);
          const n = match.pairs.length;
          notice(`Your places and bookmarks are back for ${n} ${n === 1 ? 'book' : 'books'}.${match.missing.length ? ` Still to import: ${names(match.missing.map(e => e.title))}.` : ''}`);
        } catch (e) { console.error(e); notice('The backup couldn’t be restored completely. Please try again.'); }
        done();
      } })),
  ].filter(Boolean));
}
