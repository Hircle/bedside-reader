// Every colour here is warm: blue is always the weakest channel, and nothing is white.
export const THEMES = {
  cream: { name: 'Cream', paper: '#f1e1c0', desk: '#d9c298', ink: '#43301e', head: '#3a2614', muted: '#785b3a', accent: '#96451a', ribbon: '#a63f1c', shadow: '74,44,14', tint: '#f6e2b8' },
  lamp:  { name: 'Lamplight', paper: '#dcb985', desk: '#c09a63', ink: '#38220f', head: '#2f1b0a', muted: '#5f4021', accent: '#7a2f0c', ribbon: '#8f3413', shadow: '60,32,8', tint: '#e8c794' },
  night: { name: 'Night', paper: '#1e130a', desk: '#120a04', ink: '#cf9450', head: '#dda25c', muted: '#a87544', accent: '#e8793a', ribbon: '#a8481d', shadow: '0,0,0', tint: '#c08a50', dark: true },
  ember: { name: 'Ember', paper: '#130805', desk: '#0a0402', ink: '#c96b3b', head: '#d67844', muted: '#bf6135', accent: '#d9661f', ribbon: '#7e2f12', shadow: '0,0,0', tint: '#a0572c', dark: true },
};

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const DEFAULTS = {
  theme: 'cream', dim: 0, font: 'literata', size: 19, leading: 1.5, margins: 'normal',
  justify: true, details: true, turn: calm ? 'slide' : 'curl',
  corner: 'pages',                        // bottom left of the page: 'pages', 'minutes' or 'none'
  evening: false, eveTheme: 'night', eveStart: 21,
  slideDim: false, bothNext: false,
};
const KEY = 'bedside-settings';

// What each setting may be. Anything else, from an old copy or a damaged backup, is left out.
const oneOf = (...list) => v => list.includes(v);
const between = (lo, hi) => v => Number.isInteger(v) && v >= lo && v <= hi;
const flag = v => typeof v === 'boolean', theme = v => typeof v === 'string' && Object.hasOwn(THEMES, v);
const ALLOWED = {
  theme, dim: between(0, 70), font: oneOf('literata', 'garamond', 'palatino', 'georgia', 'atkinson'), size: between(14, 36),
  leading: oneOf(1.35, 1.5, 1.7), margins: oneOf('narrow', 'normal', 'wide'), justify: flag, details: flag, turn: oneOf('curl', 'slide', 'none'),
  corner: oneOf('pages', 'minutes', 'none'), evening: flag, eveTheme: theme, eveStart: between(17, 23), slideDim: flag, bothNext: flag,
  day: theme, part: v => v && flag(v.eve) && Number.isFinite(v.since),
};
export const cleanSettings = from => Object.fromEntries(Object.entries(from ?? {}).filter(([k, v]) => Object.hasOwn(ALLOWED, k) && ALLOWED[k](v)));

// Only what the person has changed is stored, so a setting they never touched can still follow the iPad.
let chosen = {};
try { chosen = cleanSettings(JSON.parse(localStorage.getItem(KEY))); } catch { /* first visit */ }
export const settings = { ...DEFAULTS, ...chosen };

function store() { try { localStorage.setItem(KEY, JSON.stringify(chosen)); } catch { /* storage is off */ } }
export function change(key, value) { settings[key] = chosen[key] = value; store(); }

/* ---------- evening colours ---------- */
// settings.theme is always the colour in use. settings.part says which evening or day it was last set for, so it changes
// once when that part begins and a colour picked by hand stays until the next one. settings.day keeps the daytime colour.
const MORNING = 7;

function partNow(now = new Date()) {
  const h = now.getHours(), eve = h >= settings.eveStart || h < MORNING;
  const since = new Date(now);
  since.setHours(eve ? settings.eveStart : MORNING, 0, 0, 0);
  if (eve && h < MORNING) since.setDate(since.getDate() - 1);
  return { eve, since: +since };
}

// Switch colours if the evening or the morning has begun. Returns true if the colour is different now.
export function keepTime() {
  if (!settings.evening) return false;
  const part = partNow(), was = settings.part, before = settings.theme;
  if (was?.eve === part.eve && was.since === part.since) return false;
  if (part.eve) {
    if (!was?.eve) change('day', settings.theme);
    change('theme', settings.eveTheme);
  } else if (was?.eve) change('theme', settings.day ?? DEFAULTS.theme);
  change('part', part);
  return settings.theme !== before;
}
export function setEvening(on) {
  if (!on && settings.part?.eve && settings.theme === settings.eveTheme) change('theme', settings.day ?? DEFAULTS.theme);
  change('evening', on); change('part', { eve: false, since: 0 });
  keepTime();
}
export function setEveTheme(name) {
  if (settings.evening && settings.part?.eve && settings.theme === settings.eveTheme) change('theme', name);
  change('eveTheme', name);
}
