// Learns how fast this person reads, on the iPad only, to say how many minutes are left.
const KEY = 'bedside-pace', ENOUGH = 8;
let pace = { rate: 0, n: 0 };                              // letters a minute, and pages counted
try {
  const p = JSON.parse(localStorage.getItem(KEY));
  if (p?.rate > 0 && Number.isInteger(p.n)) pace = { rate: p.rate, n: p.n };
} catch { /* nothing learnt yet */ }

let since = null;                                          // when the pages now showing were turned to
export const pauseClock = () => { since = null; };

// Call when a page has been turned. letters is how many the pages just left held; pages is how many there were.
export function pageTurned(forward, letters, pages) {
  const now = Date.now(), ms = since === null ? 0 : (now - since) / pages;
  since = now;
  if (!forward || letters < 200 * pages || ms < 4000 || ms > 240000) return;
  let rate = letters / (ms * pages / 60000);
  if (pace.n >= ENOUGH) rate = Math.max(pace.rate / 2.5, Math.min(pace.rate * 2.5, rate));      // one odd page can't throw it
  pace.n++;
  pace.rate += (rate - pace.rate) / Math.min(pace.n, 25);
  try { localStorage.setItem(KEY, JSON.stringify(pace)); } catch { /* storage is off */ }
}

// Minutes for this many letters, or null until enough pages have been read.
export function minutesFor(letters) {
  if (pace.n < ENOUGH) return null;
  const m = letters / pace.rate;
  return m > 20 ? Math.round(m / 5) * 5 : Math.round(m);
}
