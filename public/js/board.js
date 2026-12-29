// The departures board: one column per station.

import { badge, clockTime, h, minutesUntil } from './ui.js';

const PER_PAGE = 2;
const PAGE_SECONDS = 12;
const COUNTDOWN_LIMIT = 60; // Past an hour, "5:45 PM" is easier to use than "97 min".

// The big text in each row: when to walk out the door. If we don't know how far the walk is,
// it's when the train leaves instead.
// When you're already on your way to the station (arriving), it's how long you'll wait there.
export function whenToGo(time, walk, what = 'Train', arriving = false) {
  const minutes = minutesUntil(time);
  const countdown = (what, left, at) => (left <= COUNTDOWN_LIMIT
    ? { label: `${what} in`, big: `${left} min` }
    : { label: `${what} at`, big: clockTime(at) });

  if (!walk) return minutes < 1 ? { label: what, big: 'Now', state: 'now' } : countdown(what, minutes, time);
  const spare = minutes - walk;
  if (spare < 0) return { label: '', big: 'Too late', state: 'missed' };
  if (arriving) {
    if (spare < 1) return { label: '', big: 'Just in time', state: 'now' };
    return spare <= COUNTDOWN_LIMIT ? { label: 'Wait', big: `${spare} min` } : { label: `${what} at`, big: clockTime(time) };
  }
  if (spare < 1) return { label: '', big: 'Leave now', state: 'now' };
  return countdown('Leave', spare, new Date(time) - walk * 60_000);
}

// Trains are always clock times ("5:32"), so the only countdown on screen is when to leave.
const trainTime = (time) => clockTime(time).replace(/ [AP]M$/, '');

// All trains on one line going to the same place become one row.
export function groupRows(departures, lines) {
  const rows = new Map();
  for (const departure of departures) {
    // An overdue train that is marked as delayed is still coming.
    if (minutesUntil(departure.time) < 0 && !departure.waiting) continue;
    const key = `${departure.line}|${departure.headsign}`;
    if (!rows.has(key)) rows.set(key, { line: departure.line, headsign: departure.headsign, trains: [] });
    rows.get(key).trains.push(departure);
  }
  const order = lines.map((line) => line.id);
  return [...rows.values()].sort((a, b) =>
    order.indexOf(a.line) - order.indexOf(b.line) || a.headsign.localeCompare(b.headsign));
}

const CROWDING = { 1: 'Many seats', 2: 'Few seats', 3: 'Standing room', 4: 'Full' };
const CROWDING_LIMIT = 20; // Minutes. It's how full the train is now, which says little about later.

export function crowdingText({ crowding, time }) {
  if (!crowding || minutesUntil(time) > CROWDING_LIMIT) return '';
  return CROWDING[crowding.level] + (crowding.roomAt ? `, try the ${crowding.roomAt}` : '');
}

// Four small bars, filled up to how full the train is. The words beside them say the same.
const crowdingBars = (level) => h('span', { class: 'bars', 'aria-hidden': 'true' },
  [1, 2, 3, 4].map((bar) => h('span', { class: bar <= level ? 'on' : '' })));

function renderRow(row, { walkMinutes: walk, arriving }, lineById) {
  const line = lineById.get(row.line);
  const what = line.bus ? 'Bus' : 'Train';

  // Lead with the first train you can still reach on foot.
  const reachable = row.trains.findIndex((train) => train.waiting || minutesUntil(train.time) >= (walk ?? 0));
  const main = reachable === -1 ? 0 : reachable;
  const train = row.trains[main];
  const later = row.trains.slice(main + 1, main + 3);
  const go = train.waiting ? { label: '', big: 'Delayed', state: 'waiting' } : whenToGo(train.time, walk, what, arriving);

  // Track and boarding status matter for commuter rail, where they change from train to train.
  const details = [
    line.rail && train.track && `Track ${train.track}`,
    line.rail && !train.waiting && train.status,
    (line.rail || line.bus) && !train.live && !train.waiting && 'Scheduled',
  ].filter(Boolean).join(', ');

  return h('li', { class: `row ${go.state ?? ''}` },
    badge(line.short, line.color, line.text),
    h('div', { class: 'row-where' },
      h('div', { class: 'headsign' }, row.headsign),
      h('div', { class: 'trains' }, `${what} ${train.waiting ? 'was due ' : ''}${trainTime(train.time)}`,
        later.map((next, i) => h('span', { class: `later-${i + 1}` }, `${i ? ', ' : ', then '}${trainTime(next.time)}`))),
      details && h('div', { class: 'trains' }, details),
      crowdingText(train) && h('div', { class: 'trains crowding' }, crowdingBars(train.crowding.level), crowdingText(train))),
    h('div', { class: 'go' },
      go.label && h('div', { class: 'go-label' }, go.label),
      h('div', { class: 'go-big' }, go.big)));
}

// How fresh the trains are. Steps of 5 seconds keep it from ticking like a second clock.
export function freshness(ageMs, error) {
  const seconds = Math.floor(ageMs / 5000) * 5;
  const ago = seconds < 5 ? 'just now' : seconds < 60 ? `${seconds} sec ago` : `${Math.round(ageMs / 60_000)} min ago`;
  if (error) return { text: `Reconnecting. Updated ${ago}`, stale: true };
  return { text: `Updated ${ago}`, stale: seconds >= 60 };
}

// Never say there are no trains when the truth is that we can't tell.
export function emptyMessage(board, error, what = 'trains') {
  if (error) return `Can’t reach the ${what === 'buses' ? 'bus' : 'train'} data. Retrying…`;
  return board ? `No upcoming ${what} right now.` : `Loading ${what}…`;
}

// Which page a rotating screen is on. It goes up by one every few seconds.
export const currentTurn = () => Math.floor(Date.now() / 1000 / PAGE_SECONDS);

// Returns true when there is more than fits, so the screen is taking turns.
export function renderBoard(root, { settings, network, board, error, turn = currentTurn() }) {
  const lines = [...network.lines, ...(board?.busLines ?? [])];
  const lineById = new Map(lines.map((line) => [line.id, line]));
  let stations = settings.stations;

  // A wall screen has no one scrolling it, so stations and rows that don't fit take turns.
  // Phones just scroll. This width matches the one in style.css.
  const wide = matchMedia('(min-width: 700px)').matches;
  const stationPages = wide ? Math.ceil(stations.length / PER_PAGE) : 1;
  if (stationPages > 1) {
    const page = turn % stationPages;
    stations = stations.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
  }

  root.className = 'content board';
  root.replaceChildren(...stations.map((station) => {
    const departures = (board?.departures ?? []).filter((d) =>
      d.station === station.id && lineById.has(d.line) && !settings.hiddenLines.includes(d.line));
    const rows = groupRows(departures, lines);
    const outages = (board?.elevators ?? []).filter((outage) => outage.stations.includes(station.id));

    return h('section', { class: 'station' },
      h('h2', {}, `${station.name} `,
        !station.arriving && station.walkMinutes && h('span', { class: 'walk' }, `${station.walkMinutes} min walk`)),
      outages.map(({ text }) => h('p', { class: 'outage' }, text)),
      rows.length
        ? h('ul', { class: 'rows' }, rows.map((row) => renderRow(row, station, lineById)))
        : h('p', { class: 'empty' }, emptyMessage(board, error, station.bus ? 'buses' : 'trains')));
  }));

  let rotating = stationPages > 1;
  if (wide) {
    // Change rows only after every station page has had its turn.
    const rowTurn = Math.floor(turn / stationPages);
    for (const section of root.children) rotating = fitRows(section, root.clientHeight, rowTurn) || rotating;
  }
  return rotating;
}

// Shows only as many rows as fit, and says which part of the list this is.
// Returns true when some rows had to wait for another turn.
function fitRows(section, height, turn) {
  const rows = [...section.querySelectorAll('.row')];
  if (rows.length === 0) return false;
  const heading = section.querySelector('h2');
  const above = [...section.children].filter((element) => !element.contains(rows[0]));
  const space = height - above.reduce((total, element) => total + element.offsetHeight, 0);

  // Fill each page from the top, starting a new one when the next row won't fit.
  const pages = [[]];
  let used = 0;
  for (const row of rows) {
    if (used + row.offsetHeight > space && used > 0) {
      pages.push([]);
      used = 0;
    }
    pages.at(-1).push(row);
    used += row.offsetHeight;
  }
  if (pages.length === 1) return false;

  const page = turn % pages.length;
  pages.forEach((group, i) => group.forEach((row) => { row.hidden = i !== page; }));
  heading.append(h('span', { class: 'page' }, `${page + 1} of ${pages.length}`));
  return true;
}
