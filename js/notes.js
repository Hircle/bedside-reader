// Footnotes: tells a note's mark from an ordinary link, and gathers the note's text.
import { textOf } from './blocks.js';

const MARK = /^\s*[[({]?\s*(?:\d{1,4}|[*†‡§¶]{1,4})\s*[\])}]?\.?\s*$/;
const BACK = /^[\s[({]*(?:\d{1,4}|[*†‡§¶]{1,4}|[↩↑⤴←^])[\s\])}.:\ufe0e\ufe0f]*$/;
const targets = new WeakMap();                            // every block that something links to

function targetsOf(content) {
  if (!targets.has(content)) {
    const set = new Set(content.toc.map(t => t.b));
    for (const b of content.blocks) for (const r of b.runs ?? []) if (r[2] !== undefined) set.add(r[2]);
    targets.set(content, set);
  }
  return targets.get(content);
}

// link: { to, text, raised, first, page }. first: it opens its line; page: the block the page starts with.
export function isNote(link, content) {
  if (!link.raised && !MARK.test(link.text)) return false;
  const to = content.blocks[link.to];
  if (!to || !to.runs || to.k === 'h' || content.toc.some(t => t.b === link.to)) return false;
  return !(link.first && link.to < link.page);             // the number in front of a note leads back to the text
}

// The note's paragraphs, up to the next thing that is linked to or about max letters.
export function noteText(content, at, max = 600) {
  const { blocks } = content, stops = targetsOf(content), out = [];
  let room = max;
  for (let b = at; b < blocks.length && room > 0; b++) {
    const block = blocks[b];
    if (b > at && (stops.has(b) || block.brk || !['p', 'pre'].includes(block.k))) break;
    let runs = block.runs ?? [];
    if (b === at) {
      const i = runs.findIndex(r => r[0].trim());
      if (runs[i] && (runs[i][2] !== undefined && /\d|[*†‡§¶↩↑^]/.test(runs[i][0]) && runs[i][0].length < 14 || BACK.test(runs[i][0]))) runs = runs.slice(i + 1);
    }
    while (runs.length && runs.at(-1)[2] !== undefined && BACK.test(runs.at(-1)[0])) runs = runs.slice(0, -1);
    let text = textOf({ runs }).trim();
    if (!text) continue;
    if (text.length > room) text = text.slice(0, room).replace(/\s+\S*$/, '') + '…';
    out.push(text); room -= text.length;
  }
  return out;
}
