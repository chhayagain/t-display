// Starts the app, fetches fresh data on timers, and decides which view to show.

import { currentTurn, freshness, renderBoard } from './board.js';
import { showSetup } from './setup.js';
import { PLACE_NAMES, load, save, scheduledPlace } from './store.js';
import { renderTrip } from './trip.js';
import { api, h, placeSearch } from './ui.js';
import { arrivalText, changeArrival, loadVisit, minutesAway, renderPicker, renderVisitBar, saveVisit } from './visit.js';

const TRAINS_EVERY = 15_000; // Keep this longer than the predictions cache in lib/mbta.js.
const BIKES_EVERY = 60_000;
const WEATHER_EVERY = 10 * 60_000;
const TRIP_EVERY = 3 * 60_000; // Gentle on the volunteer-run trip planner.
const STALE_AFTER = 2 * 60_000; // Old enough that the times on screen need a clear warning.
const TRIP_CLOSES_AFTER = 30 * 60_000; // Then go back to departures, in case it was left open.

const $ = (id) => document.getElementById(id);

let network; // All lines and stations.
let settings = load();
let board = null;
let boardError = false;
let updatedAt = null;
let pausedTurn = null; // The page a rotating screen is held on, or null while it rotates.
let trip = null; // { destination, result, error } while trip suggestions are open.

let visit = loadVisit(); // Near me, while it's on screen. See visit.js.
let picking = false; //    True while Near me is asking where you are.

// What's on screen: { address, stations, hiddenLines }.
const here = () => visit ?? settings.places[settings.active];
const hereName = () => visit?.name ?? PLACE_NAMES[settings.active];
const isConnection = () => visit?.arriveAt !== undefined;
// On the way to a connection, what counts is when you get there rather than how far you walk.
const boardSetup = () => (isConnection()
  ? { ...visit, stations: visit.stations.map((s) => ({ ...s, walkMinutes: minutesAway(visit), arriving: true })) }
  : here());
const onScreen = () => !$('screen').hidden && !document.hidden;

// ---- Drawing ----

function drawClock() {
  const now = new Date();
  const zone = { timeZone: 'America/New_York' };
  $('clock').textContent = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...zone });
  $('date').textContent = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...zone });
}

function drawContent() {
  if (picking) return; // It has a text box, so leave it alone.
  drawStatus(); // First, because alerts change how much room the trains have.
  $('visit').hidden = !visit || Boolean(trip);
  if (isConnection() && $('arrival').textContent !== arrivalText(visit)) $('arrival').textContent = arrivalText(visit);
  if (trip) {
    // Skip redrawing while a button in the panel has keyboard focus, so focus isn't lost.
    if ($('content').contains(document.activeElement) && trip.drawn === trip.result) return;
    trip.drawn = trip.result;
    $('pause').hidden = true;
    $('next').hidden = true;
    renderTrip($('content'), {
      from: hereName(),
      favorites: settings.favorites,
      trip,
      onClose: closeTrip,
      onToggleFavorite: toggleFavorite,
    });
  } else {
    const rotating = renderBoard($('content'), {
      settings: boardSetup(), network, board, error: boardError, turn: pausedTurn ?? currentTurn(),
    });
    $('pause').hidden = !rotating;
    $('next').hidden = !rotating || pausedTurn === null;
    $('pause').textContent = pausedTurn === null ? 'Pause' : 'Resume';
  }
}

// Shown twice in the page: by the buttons on phones, and in the footer on wide screens.
function drawFreshness() {
  const { text, stale } = updatedAt ? freshness(Date.now() - updatedAt, boardError) : { text: '', stale: false };
  for (const element of document.querySelectorAll('.updated')) {
    element.textContent = text;
    element.classList.toggle('stale', stale);
  }
}

function drawStatus() {
  drawFreshness();
  const age = updatedAt ? Date.now() - updatedAt : 0;

  // Only show alerts about lines on this screen.
  const linesAt = ({ id, bus, lines }) => (bus ? lines
    : network.lines.filter((line) => line.stations.includes(id)).map((line) => line.id));
  const shown = new Set(here().stations.flatMap(linesAt)
    .filter((line) => !here().hiddenLines.includes(line)));
  const alerts = (board?.alerts ?? []).filter(({ lines }) =>
    lines.length === 0 || lines.some((line) => shown.has(line)));
  const messages = alerts.slice(0, 3).map(({ text }) => text);
  if (boardError && age > STALE_AFTER) messages.unshift(`Can’t reach the train data. These times are from ${Math.round(age / 60_000)} min ago.`);

  // Only touch the page when something changed, so screen readers don't repeat it.
  const key = messages.join('\n');
  if ($('alerts').dataset.key === key) return;
  $('alerts').dataset.key = key;
  $('alerts').replaceChildren(...messages.map((text) => h('p', {}, text)));
}

function drawWeather(weather) {
  $('weather').replaceChildren(
    // The icon needs no description, because the summary beside it says the same thing.
    weather.icon ? h('img', { class: 'weather-icon', src: `/weather/${weather.icon}.svg`, alt: '' }) : '',
    h('div', { class: 'temperature' }, `${weather.temperature}°`),
    h('div', { class: 'weather-details' },
      h('div', { class: 'feels' }, `Feels like ${weather.feelsLike}°`),
      h('div', {}, `${weather.summary}, high ${weather.high}°, low ${weather.low}°`),
      weather.tip
        ? h('div', { class: 'tip' }, weather.tip)
        : h('div', {}, `Rain or snow ${weather.rainChance}%, wind ${weather.wind} mph`)));
}

function drawBikes(docks) {
  $('bikes').hidden = docks.length === 0;
  $('bikes').replaceChildren(h('strong', {}, 'Bluebikes'), ...docks.map(({ name, bikes, electric, walkMinutes }) => {
    const count = `${bikes} ${bikes === 1 ? 'bike' : 'bikes'}${electric ? ` (${electric} electric)` : ''}`;
    return h('span', {}, `${count} at ${name}, ${walkMinutes} min walk`);
  }));
}

// Home | Work | Near me. A place that isn't set up yet opens its setup page.
function drawPlaces() {
  const near = Boolean(visit) || picking;
  $('places').replaceChildren(
    ...Object.entries(PLACE_NAMES).map(([id, name]) => h('button', {
      type: 'button',
      'aria-pressed': String(!near && id === settings.active),
      onclick: () => (settings.places[id] ? switchPlace(id) : openSettings(id)),
    }, settings.places[id] ? name : `Add ${name}`)),
    h('button', { type: 'button', class: 'near', 'aria-pressed': String(near), onclick: openPicker }, 'Near me'));
}

// One-tap trips: first to your other place, then to your favorites.
function drawShortcuts() {
  const otherPlaces = Object.entries(PLACE_NAMES)
    .filter(([id]) => (visit || id !== settings.active) && settings.places[id]?.address)
    .map(([id, name]) => ({ ...settings.places[id].address, name, isPlace: true }));
  $('favorites').replaceChildren(...[...otherPlaces, ...settings.favorites].map((place) =>
    h('button', { type: 'button', class: 'favorite', onclick: () => openTrip(place) },
      place.isPlace ? `Trip to ${place.name}` : place.name)));
}

// ---- Fetching ----

async function refreshTrains() {
  if (!onScreen()) return;
  const stationIds = () => here().stations.map((station) => station.id).join(',');
  const ids = stationIds();
  try {
    const fresh = await api('/api/board', { stations: ids.split(','), elevators: settings.extras.elevators });
    if (ids !== stationIds()) return; // You switched places while this was loading.
    board = fresh;
    boardError = false;
    updatedAt = Date.now();
  } catch {
    if (ids !== stationIds()) return;
    boardError = true; // Keep showing the last good data. The footer says how old it is.
  }
  drawContent();
}

async function refreshWeather() {
  if (!onScreen()) return;
  const place = here();
  const { lat, lon } = place.address ?? place.stations[0];
  try {
    const weather = await api('/api/weather', { lat, lon });
    if (place === here()) drawWeather(weather); // You may have switched places while waiting.
  } catch {
    if (place === here() && !$('weather').hasChildNodes()) $('weather').textContent = 'Weather unavailable';
  }
}

async function refreshBikes() {
  const { address } = here() ?? {};
  if (!settings.extras.bikes || !address || !onScreen()) return;
  try {
    const docks = await api('/api/bikes', { lat: address.lat, lon: address.lon });
    if (address === here().address) drawBikes(docks);
  } catch {
    drawBikes([]); // An old bike count is worse than none.
  }
}

async function refreshTrip() {
  if (!trip || !onScreen()) return;
  if (Date.now() - trip.openedAt > TRIP_CLOSES_AFTER) return closeTrip();
  const mine = trip;
  const point = ({ lat, lon }) => ({ lat, lon });
  try {
    mine.result = await api('/api/trip', {
      from: point(here().address), to: point(mine.destination), inMinutes: isConnection() ? minutesAway(visit) : 0,
    });
    mine.error = null;
  } catch (error) {
    mine.error = error.message;
    mine.drawn = null; // Makes sure the error is shown.
  }
  if (trip === mine) drawContent();
}

// ---- Actions ----

function openTrip(destination) {
  if (!here().address) {
    alert(`Add your ${hereName()} address first, so trips have a starting point.`);
    return openSettings();
  }
  picking = false;
  trip = { destination, result: null, error: null, openedAt: Date.now() };
  drawPlaces();
  drawContent();
  refreshTrip();
}

function closeTrip() {
  trip = null;
  drawContent();
}

function toggleFavorite() {
  const { name, detail, lat, lon } = trip.destination;
  const others = settings.favorites.filter((f) => f.lat !== lat || f.lon !== lon);
  const wasFavorite = others.length < settings.favorites.length;
  settings = save({ favorites: wasFavorite ? others : [...others, { name, detail, lat, lon }] });
  drawShortcuts();
  trip.drawn = null;
  drawContent();
}

function switchPlace(id) {
  if (id === settings.active && !visit && !picking) return;
  save({ active: id });
  setVisit(null);
  openScreen();
}

function setVisit(next) {
  visit = next;
  picking = false;
  saveVisit(visit);
}

function openPicker() {
  picking = true;
  trip = null;
  drawPlaces();
  for (const id of ['visit', 'pause', 'next']) $(id).hidden = true;
  renderPicker($('content'), {
    network,
    onPick: (next) => { setVisit(next); openScreen(); },
    onCancel: () => { picking = false; drawPlaces(); drawContent(); },
  });
  $('here').focus();
}

function drawVisitBar() {
  if (!visit) return $('visit').replaceChildren();
  renderVisitBar($('visit'), visit, {
    onArrival: (change) => { setVisit(changeArrival(visit, change)); drawContent(); },
    onChange: openPicker,
  });
}

// Switches between Home and Work by time of day, if you turned that on. Returns true if it did.
function followSchedule() {
  const { extras, places, active, autoKey } = settings;
  if (!extras.autoSwitch || !places.home || !places.work || trip || visit || picking) return false;
  const { id, key } = scheduledPlace();
  if (key === autoKey) return false;
  settings = save({ active: id, autoKey: key });
  return id !== active;
}

function openSettings(placeId = settings.active) {
  setVisit(null);
  $('screen').hidden = true;
  $('setup').hidden = false;
  scrollTo(0, 0);
  showSetup($('setup'), network, placeId, openScreen);
}

function openScreen() {
  settings = load();
  board = null;
  boardError = false;
  updatedAt = null;
  trip = null;
  pausedTurn = null;
  picking = false;
  drawVisitBar();
  drawBikes([]);
  $('weather').replaceChildren(); // Never leave the other place's weather up.
  $('setup').hidden = true;
  $('screen').hidden = false;
  scrollTo(0, 0);
  drawClock();
  drawPlaces();
  drawShortcuts();
  drawContent();
  refreshTrains();
  refreshWeather();
  refreshBikes();
}

// ---- Start ----

async function start() {
  $('setup').hidden = false;
  $('setup').replaceChildren(h('p', { class: 'hint' }, 'Loading stations…'));
  try {
    network = await api('/api/network');
  } catch {
    $('setup').replaceChildren(h('p', { class: 'hint' }, 'Can’t reach the MBTA right now. Trying again shortly…'));
    setTimeout(start, 10_000);
    return;
  }

  $('trip-search').append(placeSearch({
    id: 'destination', label: 'Where to?', placeholder: 'Address or place', onPick: openTrip,
  }));
  $('settings').addEventListener('click', () => openSettings());
  $('pause').addEventListener('click', () => {
    pausedTurn = pausedTurn === null ? currentTurn() : null;
    drawContent();
  });
  $('next').addEventListener('click', () => {
    pausedTurn += 1;
    drawContent();
  });
  $('fullscreen').hidden = !document.fullscreenEnabled;
  $('fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
  });

  setInterval(drawClock, 1000);
  setInterval(drawFreshness, 1000);
  setInterval(() => onScreen() && drawContent(), 4000);
  setInterval(refreshTrains, TRAINS_EVERY);
  setInterval(refreshBikes, BIKES_EVERY);
  setInterval(() => onScreen() && followSchedule() && openScreen(), 30_000);
  setInterval(refreshWeather, WEATHER_EVERY);
  setInterval(refreshTrip, TRIP_EVERY);
  // Catch up right away when you come back to the tab or unlock your phone.
  document.addEventListener('visibilitychange', () => {
    if (onScreen() && followSchedule()) return openScreen();
    refreshBikes();
    refreshTrains();
    refreshWeather();
    refreshTrip();
  });

  followSchedule();
  if (here()) openScreen();
  else openSettings();
}

start();
