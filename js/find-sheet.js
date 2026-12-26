// The search sheet. It looks only as far as the page being read, unless asked to go further.
import { $, el } from './ui.js';
import { search } from './search.js';

const MOST = 200;

// jump(hit) goes to a result.
export function findSheet(reader, jump) {
  let state = null, turn = 0, timer;
  const field = el('input', { type: 'search', id: 'find-field', className: 'field', placeholder: 'Search this book', enterKeyHint: 'search', autocomplete: 'off', attrs: { 'aria-label': 'Search this book', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' } });
  const scope = el('p'), widen = el('button', { className: 'plain' });
  const said = el('p', { className: 'none', attrs: { role: 'status' } }), found = el('div', { className: 'rows', id: 'found' });
  $('find').replaceChildren(el('div', { className: 'find-top' }, field, el('div', { className: 'scope' }, scope, widen)), said, found);

  const run = async () => {
    clearTimeout(timer);
    const mine = ++turn, { query, whole, until } = state;
    if (query.trim().length < 2) { said.textContent = ''; found.replaceChildren(); return; }
    const got = await search(reader.content.blocks, query, whole ? null : until, { limit: MOST, alive: () => mine === turn && reader.book === state?.book });
    if (!got || mine !== turn) return;
    const { hits, more } = got;
    said.textContent = more ? `Showing the first ${MOST}. Add another word to narrow it down.` : hits.length ? `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}` : whole ? 'Nothing found.' : `Nothing found up to ${state.upTo}.`;
    found.replaceChildren(...hits.map(h => {
      const page = reader.pageOf(h), chapter = reader.chapterAt(page)?.title;
      return el('button', { className: 'go', onclick: () => { field.blur(); jump(h); state.at = reader.at; } },
        el('span', {}, el('span', { className: 'words' }, h.before, el('b', { textContent: h.match }), h.after), chapter ? el('small', { textContent: chapter }) : null),
        el('span', { textContent: page }));
    }));
  };

  const showScope = () => {
    const { whole, page, upTo } = state;
    scope.textContent = whole ? 'Searching the whole book, including parts you haven’t read' : page ? `Searching up to ${upTo}, so nothing is given away` : 'You’re on the cover, so there’s nothing before this page to search';
    widen.textContent = whole ? `Only search up to ${upTo}` : 'Search the whole book';
  };

  field.oninput = () => { state.query = field.value; clearTimeout(timer); timer = setTimeout(run, 160); };
  field.onkeydown = e => { if (e.key === 'Enter') { field.blur(); run(); } };
  // The keyboard covers half the sheet and can push the page up, so put both back when it goes.
  field.onblur = () => scrollTo(0, 0);
  $('find').addEventListener('touchmove', () => field.blur(), { passive: true });
  widen.onclick = () => { state.whole = !state.whole; showScope(); run(); };

  return {
    open() {
      const { book } = reader, page = reader.shown().at(-1);
      // Coming back from a result keeps the same search, and still stops where the person had read to.
      if (state?.book !== book || state.at !== reader.at) {
        state = { book, query: state?.book === book ? state.query : '', whole: false, page, upTo: page ? `page ${page}` : 'the cover', until: reader.readTo, at: reader.at };
      }
      field.value = state.query;
      showScope(); run();
      if (!state.query) field.focus();
    },
    close() { turn++; clearTimeout(timer); field.blur(); },
  };
}
