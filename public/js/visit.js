// Near me: where you are right now, or the station where you're changing trains.
// Unlike Home and Work it isn't saved. It lasts until you close the app.

import { canLocate, locationProblem, whereAmI } from './locate.js';
import { approximate } from './store.js';
import { api, h, placeSearch } from './ui.js';

const KEY = 't-display-visit';
const LONGEST = 2 * 60 * 60_000; // By then you've moved on.
const LATEST_ARRIVAL = 60;

// A visit looks like a saved place, plus:
//   name       what to call it
//   arriveAt   when you reach the station (a time in milliseconds), for connections only
export function loadVisit() {
  try {
    const visit = JSON.parse(sessionStorage.getItem(KEY));
    return visit && Date.now() - visit.startedAt < LONGEST ? visit : null;
  } catch {
    return null;
  }
}

export function saveVisit(visit) {
  if (visit) sessionStorage.setItem(KEY, JSON.stringify(visit));
  else sessionStorage.removeItem(KEY);
}

// Minutes until you reach the station, counting down as you get closer.
export const minutesAway = ({ arriveAt }, now = Date.now()) => Math.max(0, Math.ceil((arriveAt - now) / 60_000));

export function changeArrival(visit, change, now = Date.now()) {
  const minutes = Math.min(LATEST_ARRIVAL, Math.max(0, minutesAway(visit, now) + change));
  return { ...visit, arriveAt: now + minutes * 60_000 };
}

export function visitStation(station) {
  const { name, lat, lon } = station;
  return {
    name, address: { name, detail: '', lat, lon }, stations: [station], hiddenLines: [], startedAt: Date.now(), arriveAt: Date.now(),
  };
}

async function visitAddress(address) {
  const nearby = await api('/api/nearby', { lat: address.lat, lon: address.lon });
  if (nearby.length === 0) throw new Error('No subway or commuter rail stations nearby');
  return {
    name: address.name,
    address,
    stations: nearby.filter((station, i) => i === 0 || (i === 1 && station.walkMinutes <= 12)),
    hiddenLines: [],
    startedAt: Date.now(),
  };
}

// Stations whose name starts with what was typed come first, then ones that contain it.
export function matchStations(stations, text) {
  const plain = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const wanted = plain(text);
  if (wanted.length < 2) return [];
  return stations
    .map((station) => ({ station, at: plain(station.name).search(new RegExp(`(^| )${wanted}`)) }))
    .filter(({ at }) => at !== -1)
    .sort((a, b) => a.at - b.at || a.station.name.localeCompare(b.station.name))
    .slice(0, 4)
    .map(({ station }) => station);
}

// The page that asks where you are.
export function renderPicker(root, { network, onPick, onCancel }) {
  const status = h('p', { class: 'search-status', role: 'status' });
  let latest = 0;

  async function use(find) {
    const mine = ++latest;
    try {
      const visit = await find();
      if (mine === latest && root.contains(status)) onPick(visit);
    } catch (error) {
      if (mine === latest) status.textContent = locationProblem(error);
    }
  }

  const lineNames = ({ lines }) => {
    const found = network.lines.filter((line) => lines.includes(line.id));
    return [...new Set(found.map((line) => (line.rail ? 'Commuter Rail' : line.short)))].join(', ');
  };

  root.className = 'content picker';
  root.replaceChildren(...[
    h('h2', {}, 'Where are you now?'),
    h('p', { class: 'hint' }, 'Changing trains? Pick the station where you’ll switch.'),
    placeSearch({
      id: 'here',
      label: 'Station or address',
      placeholder: 'Like “Downtown Crossing”',
      suggestFirst: (text) => matchStations(network.stations, text)
        .map((station) => ({ name: station.name, detail: `Station: ${lineNames(station)}`, station })),
      onPick: (place) => {
        if (place.station) return onPick(visitStation(place.station));
        status.textContent = 'Finding stations you can walk to…';
        return use(() => visitAddress(approximate(place)));
      },
    }),
    h('div', { class: 'picker-buttons' },
      canLocate && h('button', {
        type: 'button',
        class: 'primary',
        onclick: () => {
          status.textContent = 'Finding your location…';
          use(async () => visitAddress((await whereAmI()).address));
        },
      }, 'Use my current location'),
      h('button', { type: 'button', class: 'quiet', onclick: onCancel }, 'Cancel')),
    status,
    h('p', { class: 'hint' }, 'This isn’t saved. It’s forgotten when you close the app.'),
  ]);
}

// The bar above the trains: where you are, and for a connection, when you'll get there.
export function renderVisitBar(root, visit, { onArrival, onChange }) {
  const button = (sign, change, label) => h('button', { type: 'button', 'aria-label': label, onclick: () => onArrival(change) }, sign);
  const isConnection = visit.arriveAt !== undefined;
  root.replaceChildren(...[
    isConnection
      ? h('div', { class: 'arrival' }, h('span', {}, 'I’ll be there'),
        h('span', { class: 'stepper' },
          button('−', -1, 'One minute sooner'),
          h('span', { class: 'stepper-value', id: 'arrival', role: 'status' }),
          button('+', 1, 'One minute later')))
      : h('p', {}, 'Near ', h('strong', {}, visit.name)),
    h('button', { type: 'button', class: 'quiet', onclick: onChange }, 'Change'),
  ]);
}

export const arrivalText = (visit) => (minutesAway(visit) === 0 ? 'now' : `in ${minutesAway(visit)} min`);
