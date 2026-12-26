// Every colour here is warm: blue is always the weakest channel, and nothing is white.
export const THEMES = {
  cream: { name: 'Cream', paper: '#f1e1c0', desk: '#d9c298', ink: '#43301e', head: '#3a2614', muted: '#846845', accent: '#96451a', ribbon: '#a63f1c', shadow: '74,44,14', tint: '#f6e2b8' },
  lamp:  { name: 'Lamplight', paper: '#dcb985', desk: '#c09a63', ink: '#38220f', head: '#2f1b0a', muted: '#6b4a28', accent: '#7a2f0c', ribbon: '#8f3413', shadow: '60,32,8', tint: '#e8c794' },
  night: { name: 'Night', paper: '#1e130a', desk: '#120a04', ink: '#cf9450', head: '#dda25c', muted: '#91653a', accent: '#e8793a', ribbon: '#a8481d', shadow: '0,0,0', tint: '#c08a50', dark: true },
  ember: { name: 'Ember', paper: '#130805', desk: '#0a0402', ink: '#b2572b', head: '#c26232', muted: '#83401f', accent: '#d9661f', ribbon: '#7e2f12', shadow: '0,0,0', tint: '#a0572c', dark: true },
};

const DEFAULTS = {
  theme: 'cream', dim: 0, font: 'literata', size: 19, leading: 1.5, margins: 'normal',
  justify: true, details: true, turn: 'curl',
};
const KEY = 'bedside-settings';

let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { /* first visit */ }
export const settings = { ...DEFAULTS, ...saved };
if (!THEMES[settings.theme]) settings.theme = DEFAULTS.theme;

export function change(key, value) {
  settings[key] = value;
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* storage is off */ }
}
