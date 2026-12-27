// The setup page: for Home and Work, enter an address or pick a line, then choose stations.

import { api, badge, h, placeSearch } from './ui.js';
import { PLACE_NAMES, approximate, forget, load, roundLocation, save, scheduledPlace } from './store.js';

const MAX_STATIONS = 4;
const LONGEST_WALK = 60;
const FIRST_WALK = 5; // Where + starts when a station has no walking time yet.
const FINDING = 'Finding stations you can walk to…';
const ROUGH_METERS = 300; // Past this, the detected address could be blocks away.

// Browsers only share location with secure pages: https, or localhost on this computer.
const canLocate = window.isSecureContext && 'geolocation' in navigator;

function getPosition() {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000,
    });
  });
}

const LOCATION_ERRORS = {
  1: 'Location is blocked for this page. Allow it in your browser, or type your address.',
  2: 'Your device couldn’t find its location. Type your address instead.',
  3: 'Finding your location took too long. Try again, or type your address.',
};

const EXTRAS = {
  bikes: ['Bluebikes nearby', 'How many bikes are at the two closest docks. Needs an address.'],
  elevators: ['Elevator outages', 'A note under a station when one of its elevators is out.'],
  autoSwitch: ['Switch between Home and Work by itself', 'Shows Work on weekdays from 10 AM to 7 PM, and Home the rest of the time. Needs both places.'],
};

// startWith is the place to open first: 'home' or 'work'.
export async function showSetup(root, network, startWith, onDone) {
  const saved = load();
  const alreadySetUp = Object.values(saved.places).some(Boolean);
  const hasSavedData = alreadySetUp || saved.favorites.length > 0;
  const lineById = new Map(network.lines.map((line) => [line.id, line]));
  let openLine = null;
  let showBuses = false;
  const extras = { ...saved.extras };

  // Edits to both places are kept here until you save them with the main button.
  const drafts = {};
  for (const id of Object.keys(PLACE_NAMES)) {
    const place = saved.places[id];
    drafts[id] = {
      address: place?.address ?? null,
      // Use the current list of lines at each saved station, in case it has changed since.
      stations: (place?.stations ?? []).map((s) => ({ ...s, ...network.stations.find((n) => n.id === s.id) })),
      hiddenLines: new Set(place?.hiddenLines),
      nearby: [],
      buses: [],
      message: '',
    };
  }
  // Used to tell whether anything has been edited since the last save.
  const snapshot = () => JSON.stringify([extras, Object.values(drafts).map(({ address, stations, hiddenLines }) =>
    [address, stations.map((s) => [s.id, s.walkMinutes]), [...hiddenLines].sort()])]);
  let unchanged = snapshot();

  let placeId = startWith;
  let draft = drafts[placeId];

  // ---- Changing the draft ----

  // isNew means the address just changed, so the old stations and walking times no longer apply.
  async function findNearby(target, address, isNew) {
    target.address = address;
    target.nearby = [];
    target.buses = [];
    if (isNew) target.stations = [];
    target.message = FINDING;
    render();
    const point = { lat: address.lat, lon: address.lon };
    const buses = api('/api/buses', point).catch(() => []); // Stations still work without them.
    try {
      const nearby = await api('/api/nearby', point);
      if (target.address !== address) return; // The address changed while we waited.
      target.nearby = nearby;
      target.message = nearby.length ? '' : 'No subway or commuter rail stations nearby. Pick a bus stop or a line below.';
      // Start with the closest, plus a second one if it is also a short walk.
      if (isNew) target.stations = nearby.filter((s, i) => i === 0 || (i === 1 && s.walkMinutes <= 12));
    } catch (error) {
      if (target.address !== address) return;
      target.message = `${error.message}. You can still pick a line below.`;
    }
    render();

    const found = await buses;
    if (target.address !== address) return;
    target.buses = found;
    // With no station in reach, the closest bus stop is the best guess.
    if (isNew && found.length && !target.nearby.length && !target.stations.length) target.stations = [found[0]];
    render();
  }

  const isChosen = (id) => draft.stations.some((station) => station.id === id);

  function toggleStation(station) {
    if (isChosen(station.id)) draft.stations = draft.stations.filter((s) => s.id !== station.id);
    else if (draft.stations.length < MAX_STATIONS) draft.stations = [...draft.stations, station];
    render();
  }

  // The map's walking time is only a start. You know your real one, door to platform.
  function changeWalk(id, change) {
    draft.stations = draft.stations.map((s) => (s.id !== id ? s
      : { ...s, walkMinutes: s.walkMinutes ? Math.min(LONGEST_WALK, Math.max(1, s.walkMinutes + change)) : FIRST_WALK }));
    render();
  }

  function toggleLine(id) {
    if (!draft.hiddenLines.delete(id)) draft.hiddenLines.add(id);
    render();
  }

  function openPlace(id) {
    placeId = id;
    draft = drafts[id];
    openLine = null;
    stopLocating();
    drawTop();
    render();
    if (draft.address && draft.nearby.length === 0) findNearby(draft, draft.address, false);
  }

  function removePlace() {
    if (!confirm(`Remove ${PLACE_NAMES[placeId]} and its stations? This can’t be undone.`)) return;
    stopLocating();
    const hadEdits = snapshot() !== unchanged;
    Object.assign(draft, { address: null, stations: [], nearby: [], buses: [], message: '' });
    draft.hiddenLines.clear();
    save({ places: { ...load().places, [placeId]: null } });
    if (!hadEdits) unchanged = snapshot(); // Removing is saved right away.
    render();
  }

  const isReady = ({ stations, hiddenLines }) =>
    stations.some((station) => station.lines.some((line) => !hiddenLines.has(line)));

  function finish() {
    const places = load().places;
    for (const [id, { address, stations, hiddenLines }] of Object.entries(drafts)) {
      // An unfinished edit leaves whatever was saved before.
      if (isReady(drafts[id])) places[id] = { address, stations, hiddenLines: [...hiddenLines] };
    }
    // You just chose what to look at, so wait for the next time slot before switching by itself.
    save({ places, extras, active: placeId, autoKey: scheduledPlace().key });
    onDone();
  }

  // ---- Finding your location ----

  let locateRequest = 0;
  const locateStatus = h('p', { class: 'search-status', role: 'status' });
  const locateButton = h('button', { type: 'button', class: 'quiet', onclick: locate }, 'Use my current location');

  function stopLocating() {
    locateRequest += 1; // Makes a lookup in progress ignore its result.
    locateStatus.textContent = '';
    locateButton.disabled = false;
  }

  async function locate() {
    const mine = ++locateRequest;
    const target = draft;
    locateButton.disabled = true;
    locateStatus.textContent = 'Finding your location…';
    try {
      const { coords } = await getPosition();
      // Round before sending, so your exact position never leaves this device.
      const address = await api('/api/locate', {
        lat: roundLocation(coords.latitude), lon: roundLocation(coords.longitude),
      });
      if (mine !== locateRequest) return;
      locateStatus.textContent = coords.accuracy > ROUGH_METERS
        ? 'This is a rough location. If the street below is off, type your address above.'
        : 'If the street below is too far off, type your address above.';
      await findNearby(target, approximate(address), true);
    } catch (error) {
      if (mine === locateRequest) {
        locateStatus.textContent = LOCATION_ERRORS[error.code] ?? `${error.message}. Type your address instead.`;
      }
    } finally {
      if (mine === locateRequest) locateButton.disabled = false;
    }
  }

  // ---- Drawing ----

  // Big stations have up to eight commuter rail lines, so those share one badge.
  const linesOf = (station) =>
    station.lines.map((id) => lineById.get(id) ?? station.routes?.find((route) => route.id === id)).filter(Boolean);
  const lineBadges = (station) => {
    const lines = linesOf(station);
    const rail = lines.find((line) => line.rail);
    return [
      ...lines.filter((line) => !line.rail).map((line) => badge(line.short, line.color, line.text)),
      rail && badge('Commuter Rail', rail.color, rail.text),
    ].filter(Boolean);
  };

  const lineButtons = (lines) => h('div', { class: 'line-buttons' }, lines.map((line) => h('button', {
    type: 'button',
    class: 'line-button',
    'aria-expanded': String(openLine === line.id),
    style: { background: line.color, color: line.text },
    onclick: () => { openLine = openLine === line.id ? null : line.id; render(); },
  }, line.short)));

  const stationOption = (station) => h('li', {}, h('label', { class: 'option' },
    h('input', {
      type: 'checkbox',
      checked: isChosen(station.id),
      disabled: !isChosen(station.id) && draft.stations.length >= MAX_STATIONS,
      onchange: () => toggleStation(station),
    }),
    h('span', { class: 'option-name' }, station.name),
    h('span', { class: 'badges' }, lineBadges(station)),
    station.walkMinutes && h('span', { class: 'option-walk' }, `${station.walkMinutes} min walk`),
    station.toward && h('span', { class: 'option-toward' }, `Toward ${station.toward}`)));

  const walkRow = ({ id, name, walkMinutes }) => {
    const button = (sign, change, action, disabled) => h('button', {
      type: 'button',
      disabled,
      'aria-label': `${action} for ${name}, now ${walkMinutes ? `${walkMinutes} minutes` : 'not set'}`,
      onclick: () => changeWalk(id, change),
    }, sign);
    return h('li', { class: 'walk-row' },
      h('span', { class: 'option-name' }, name),
      h('span', { class: 'stepper' },
        button('−', -1, 'Shorter walk', !walkMinutes || walkMinutes <= 1),
        h('span', { class: 'stepper-value' }, walkMinutes ? `${walkMinutes} min` : 'Not set'),
        button('+', 1, 'Longer walk', walkMinutes >= LONGEST_WALK)));
  };

  // Your own walking time wins over the map's.
  const known = (id) => [...draft.stations, ...draft.nearby, ...draft.buses, ...network.stations].find((s) => s.id === id);
  const stationsOnOpenLine = () => h('ul', { class: 'options' },
    lineById.get(openLine).stations.map((id) => stationOption(known(id))));

  // The top holds the address box. It is only redrawn when you switch places,
  // so typing is never interrupted.
  const top = h('div', {});
  const body = h('div', { class: 'setup-body' });

  function drawTop() {
    const name = PLACE_NAMES[placeId];
    top.replaceChildren(...[
      h('div', { class: 'switcher', role: 'group', 'aria-label': 'Place to set up' },
        Object.entries(PLACE_NAMES).map(([id, label]) => h('button', {
          type: 'button', 'aria-pressed': String(id === placeId), onclick: () => openPlace(id),
        }, label))),
      placeSearch({
        id: 'address', label: `${name} address`, placeholder: 'Street and city, or a landmark',
        onPick: (address) => {
          stopLocating(); // A typed address wins over a location still being looked up.
          findNearby(draft, approximate(address), true);
        },
      }),
      canLocate && h('div', { class: 'locate' }, locateButton, locateStatus),
      h('p', { class: 'hint' },
        'We save only the street, town and approximate location, and only in this browser. ',
        'What you type is sent to map search services to find it. ',
        'Favorites from “Where to?” are saved exactly.'),
    ].filter(Boolean));
  }

  // The line above the main button: what is missing, or what happens next.
  function nextStep() {
    if (isReady(draft) && snapshot() === unchanged) return 'No changes to save.';
    if (isReady(draft)) return `Ready: ${draft.stations.map((s) => s.name).join(', ')}`;
    if (draft.message === FINDING) return FINDING;
    if (draft.stations.length) return 'Turn on at least one line to continue.';
    return draft.address ? 'Pick at least one station to continue.' : 'Enter your address or pick a station to continue.';
  }

  // The first time, the only way is forward. In Settings, there is also a way back.
  function mainButtons() {
    const button = (label, style, onclick, disabled = false) =>
      h('button', { type: 'button', class: style, disabled, onclick }, label);
    const canGoBack = Object.values(load().places).some(Boolean);
    if (!canGoBack) return [button('Show departures', 'primary', finish, !isReady(draft))];
    if (snapshot() === unchanged) return [button('Back to departures', isReady(draft) ? 'primary' : 'quiet', onDone)];
    return [button('Cancel', 'quiet', onDone), button('Save and go back', 'primary', finish, !isReady(draft))];
  }

  function render() {
    const { address, stations, hiddenLines, nearby, message } = draft;
    const name = PLACE_NAMES[placeId];
    const { buses } = draft;
    const served = new Map(stations.flatMap(linesOf).map((line) => [line.id, line]));
    const servedLines = [...network.lines.filter((line) => served.has(line.id)), ...[...served.values()].filter((line) => line.bus)];

    // Everything below is rebuilt, so remember which control the keyboard was on.
    const controls = () => [...body.querySelectorAll('button, input')];
    const focused = controls().indexOf(document.activeElement);

    body.replaceChildren(...[
      address && h('p', { class: 'address' }, `${name} is near `, h('strong', {}, address.name), address.detail && `, ${address.detail}`),
      message && h('p', { class: 'hint', role: 'status' }, message),
      nearby.length > 0 && h('section', {},
        h('h2', {}, 'Closest stations'), h('ul', { class: 'options' }, nearby.map((s) => stationOption(known(s.id))))),
      buses.length > 0 && h('section', {},
        h('h2', {}, 'Bus stops nearby'),
        h('button', {
          type: 'button', class: 'quiet', 'aria-expanded': String(showBuses),
          onclick: () => { showBuses = !showBuses; render(); },
        }, showBuses ? 'Hide bus stops' : `Show ${buses.length} bus stops`),
        showBuses && h('ul', { class: 'options bus-options' }, buses.map((s) => stationOption(known(s.id))))),

      stations.length > 0 && h('section', {},
        h('h2', {}, `On your ${name} screen`),
        h('p', { class: 'hint' }, 'Is the walk right? Time it once, from your door to the platform, and set it here.'),
        h('ul', { class: 'walks' }, stations.map(walkRow)),
        stations.length >= MAX_STATIONS && h('p', { class: 'hint' }, `${MAX_STATIONS} stations and bus stops is the most that fit.`),
        (servedLines.length > 1 || servedLines.some((line) => hiddenLines.has(line.id))) && h('fieldset', {},
          h('legend', {}, 'Lines to show'),
          servedLines.map((line) => h('label', { class: 'line-toggle' },
            h('input', {
              type: 'checkbox', checked: !hiddenLines.has(line.id), onchange: () => toggleLine(line.id),
            }),
            badge(line.short, line.color, line.text))))),

      h('section', {},
        h('h2', {}, address || stations.length ? 'Add stations by line' : 'Or pick a line'),
        [false, true].map((rail) => [
          h('h3', {}, rail ? 'Commuter Rail' : 'Subway'),
          lineButtons(network.lines.filter((line) => line.rail === rail)),
          lineById.get(openLine)?.rail === rail && stationsOnOpenLine(),
        ]).flat()),

      h('section', {},
        h('h2', {}, 'Extras'),
        Object.entries(EXTRAS).map(([id, [title, description]]) => h('label', { class: 'extra' },
          h('input', { type: 'checkbox', checked: extras[id], onchange: () => { extras[id] = !extras[id]; render(); } }),
          h('span', {}, h('strong', {}, title), h('span', {}, description))))),

      h('div', { class: 'actions' },
        load().places[placeId] &&
          h('button', { type: 'button', class: 'quiet', onclick: removePlace }, `Remove ${name}`),
        hasSavedData && h('button', {
          type: 'button',
          class: 'quiet',
          onclick: () => {
            if (!confirm('Erase your addresses, stations and favorites from this browser?')) return;
            forget();
            location.reload();
          },
        }, 'Forget everything')),

      // Stays at the bottom of the screen, so the way forward is always in view.
      h('div', { class: 'next' },
        h('p', {}, nextStep()),
        h('div', { class: 'next-buttons' }, mainButtons())),
    ].filter(Boolean));
    if (focused !== -1) controls()[focused]?.focus({ preventScroll: true });
  }

  root.replaceChildren(
    h('img', { class: 'skyline', src: '/logos/boston.svg', alt: '' }),
    h('div', { class: 'brand' },
      h('img', { class: 'logo', src: '/icon.svg', alt: '' }),
      h('h1', {}, 'Where do you catch the T?')),
    top, body);
  openPlace(startWith);

  // On the very first visit, fill in Home automatically if you already allowed location.
  // Never ask without a tap.
  if (alreadySetUp || !canLocate) return;
  const requestsBefore = locateRequest;
  const permission = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
  if (permission?.state === 'granted' && !draft.address && locateRequest === requestsBefore) locate();
}
