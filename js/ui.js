// Small helpers for building the menus.
export const $ = id => document.getElementById(id);

// Text from books always goes in as text, never as markup.
export function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.attrs ?? {})) e.setAttribute(k, v);
  e.append(...kids.filter(k => k != null));
  return e;
}

// A name with an on and off switch. onchange gets the new state.
export function switchLine(name, on, onchange) {
  const b = el('button', { className: 'switch', attrs: { role: 'switch', 'aria-checked': on, 'aria-label': name }, onclick: () => {
    const now = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', now); onchange(now);
  } });
  return el('div', { className: 'line' }, el('span', { textContent: name }), b);
}
