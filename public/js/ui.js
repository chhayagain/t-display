// Small helpers shared by every view.

// Builds an element: h('button', { class: 'quiet', onclick: go }, 'Go')
// Text is always added as text, never as HTML, so outside data can't inject code.
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'style') Object.assign(element.style, value);
    else if (name in element && name !== 'list') element[name] = value;
    else element.setAttribute(name === 'class' ? 'class' : name, value);
  }
  element.append(...children.flat().filter((child) => child != null && child !== false));
  return element;
}

export async function api(path, body) {
  const response = await fetch(path, body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => { throw new Error('Can’t reach the app'); });
  // Signed out, or the invite code changed: the front page will ask for the code.
  if (response.status === 401) location.reload();
  // While a host restarts the app, it may answer with a web page instead of data.
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new Error(data?.error ?? 'The app is not responding');
  return data;
}

export const minutesUntil = (time) => Math.floor((new Date(time) - Date.now()) / 60_000);

export const clockTime = (time) =>
  new Date(time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });

export const badge = (label, color, text) =>
  h('span', { class: 'badge', style: { background: color, color: text } }, label);

// A text box that suggests places as you type. Used for both home and destination.
// suggestFirst can offer its own matches straight away, above what the search finds.
export function placeSearch({ id, label, placeholder, onPick, suggestFirst = () => [] }) {
  const list = h('ul', { class: 'suggestions', hidden: true });
  const status = h('p', { class: 'search-status', role: 'status' });
  const input = h('input', {
    id, type: 'text', placeholder, autocomplete: 'off', spellcheck: false, enterKeyHint: 'search',
  });
  let places = [];
  let timer;
  let latest = 0; // Lets us ignore slow answers to older text.

  function clear() {
    clearTimeout(timer);
    latest += 1;
    places = [];
    list.replaceChildren();
    list.hidden = true;
    status.textContent = '';
  }

  function pick(place) {
    clear();
    input.value = '';
    onPick(place);
  }

  function show(found) {
    places = found;
    list.replaceChildren(...found.map((place) =>
      h('li', {}, h('button', { type: 'button', onclick: () => pick(place) },
        h('strong', {}, place.name), h('span', {}, place.detail)))));
    list.hidden = found.length === 0;
  }

  async function search() {
    const text = input.value.trim();
    clear();
    const first = suggestFirst(text);
    show(first);
    if (text.length < 3) return;
    const mine = latest;
    if (!first.length) status.textContent = 'Searching…';
    try {
      const found = [...first, ...await api('/api/search', { text })];
      if (mine !== latest) return;
      show(found);
      status.textContent = found.length ? '' : 'No match. Try adding the city, like "Somerville".';
    } catch (error) {
      if (mine === latest && !first.length) status.textContent = `${error.message}. Try again in a moment.`;
    }
  }

  input.addEventListener('input', () => {
    clear();
    timer = setTimeout(search, 400);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') clear();
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (places.length) pick(places[0]);
    else search();
  });

  return h('div', { class: 'search' },
    h('label', { htmlFor: id }, label), h('div', { class: 'search-box' }, input, list), status);
}
