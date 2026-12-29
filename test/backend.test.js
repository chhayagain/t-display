// Run with: npm test
// These never contact the real services. fetch is replaced with canned answers.

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.CONTACT = 'owner@example.com';
process.env.MBTA_API_KEY = '';
const { cached, withBackup } = await import('../lib/http.js');
const { crowding, findNearbyBuses, getBoard, mergeDepartures, serviceTime } = await import('../lib/mbta.js');
const { describeLocation, searchPlaces } = await import('../lib/places.js');
const { planTrip } = await import('../lib/trips.js');
const { walkingTip } = await import('../lib/weather.js');

const inMinutes = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();

// Answers each request with the first matching entry, and records what was asked.
function fakeFetch(answers) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), userAgent: options.headers['User-Agent'] });
    const match = Object.entries(answers).find(([part]) => String(url).includes(part));
    if (!match || match[1] === 'fail') return { ok: false, status: 503 };
    return { ok: true, json: async () => match[1] };
  };
  return calls;
}

// ---- Trains ----

const train = (trip, minutes, more = {}) => ({ trip, station: 'place-a', time: inMinutes(minutes), live: false, ...more });

test('live times replace the schedule, one train at a time', () => {
  const merged = mergeDepartures(
    [train('one', 10), train('two', 20), train('one', 30, { station: 'place-b' })],
    [train('one', 12, { live: true, cancelled: false })],
  );
  assert.deepEqual(merged.map((t) => [t.trip, t.station, t.live]), [
    ['one', 'place-a', true], ['two', 'place-a', false], ['one', 'place-b', false],
  ]);
});

test('cancelled trains are removed, and delayed ones without a new time are kept', () => {
  const merged = mergeDepartures(
    [train('gone', 10), train('late', 20)],
    [
      { ...train('gone', 10), cancelled: true },
      { ...train('late', 0), time: null, status: 'Delayed' },
      { ...train('ends-here', 0), time: null },
    ],
  );
  assert.deepEqual(merged.map((t) => [t.trip, t.status]), [['late', 'Delayed']]);
});

test('the service day runs until 3 AM Boston time, in winter and summer', () => {
  const at = (utc) => serviceTime(new Date(utc));
  assert.deepEqual(at('2026-12-28T04:50:00Z'), { date: '2026-12-27', time: '23:50' });
  assert.deepEqual(at('2026-12-28T05:05:00Z'), { date: '2026-12-27', time: '24:05' });
  assert.deepEqual(at('2026-12-28T07:59:00Z'), { date: '2026-12-27', time: '26:59' });
  assert.deepEqual(at('2026-12-28T08:00:00Z'), { date: '2026-12-28', time: '03:00' });
  assert.deepEqual(at('2026-07-04T03:30:00Z'), { date: '2026-07-03', time: '23:30' });
});

const link = (type, id) => ({ data: { type, id } });
const stop = { type: 'stop', id: 's1', attributes: { name: 'Test', latitude: 42.3, longitude: -71, platform_code: '2' }, relationships: { parent_station: link('stop', 'place-test') } };
const trip = (id) => ({ type: 'trip', id, attributes: { headsign: 'Worcester' }, relationships: { route: link('route', 'CR-Worcester'), stops: { data: [{ type: 'stop', id: 's1' }] } } });
const departure = (id, time, attributes = {}) => ({ attributes: { departure_time: time, status: null, schedule_relationship: null, ...attributes }, relationships: { trip: link('trip', id), stop: link('stop', 's1'), route: link('route', 'CR-Worcester') } });
const alert = (header, tripId) => ({ attributes: { header, severity: 5, informed_entity: [{ route: 'CR-Worcester', ...(tripId && { trip: tripId }) }] } });

test('a cancelled train goes away but its alert stays, and alerts for departed trains go', async () => {
  fakeFetch({
    '/route_patterns': { data: [{ relationships: { route: link('route', 'CR-Worcester'), representative_trip: link('trip', 'pattern') } }], included: [stop, trip('pattern')] },
    '/schedules': { data: [departure('left', inMinutes(-5)), departure('cancelled', inMinutes(20)), departure('fine', inMinutes(40))], included: [stop, trip('left'), trip('cancelled'), trip('fine')] },
    '/predictions': { data: [departure('cancelled', null, { schedule_relationship: 'CANCELLED' })], included: [stop, trip('cancelled')] },
    '/alerts': { data: [alert('Train cancelled', 'cancelled'), alert('Old delay', 'left'), alert('Whole line')] },
  });
  const board = await getBoard(['place-test']);
  assert.deepEqual(board.departures.map((d) => d.trip), ['fine'], 'a printed time that passed has already left');
  assert.deepEqual(board.alerts.map((a) => a.text), ['Train cancelled', 'Whole line']);
  await assert.rejects(getBoard(['place-unknown']), /Choose between 1 and 4/);
  const mixed = await getBoard(['place-test', 'place-unknown']);
  assert.equal(mixed.departures.length, 1, 'a station that no longer exists must not hide the others');
});

test('a train that is late with no new time stays on the board after it was due', () => {
  const late = mergeDepartures([train('late', -10)], [{ ...train('late', 0), time: null, status: 'Delayed', live: true }]);
  assert.deepEqual(late.map((t) => [t.trip, t.waiting]), [['late', true]]);
  assert.deepEqual(mergeDepartures([train('gone', -10)], []), []);
});

test('looking an hour back stays on the same service day', () => {
  assert.deepEqual(serviceTime(new Date('2026-12-28T08:30:00Z'), 1), { date: '2026-12-28', time: '02:30' });
});

test('bus stops say where their buses go, and leave out stops where buses only end', async () => {
  const busStop = (id) => ({ type: 'stop', id, attributes: { name: `Stop ${id}`, latitude: 42.33, longitude: -71.05 }, relationships: { parent_station: { data: null } } });
  const stops = { data: [{ type: 'stop', id: '1' }, { type: 'stop', id: '2' }] };
  fakeFetch({
    '/stops': { data: [busStop('1'), busStop('2')] },
    '/route_patterns': {
      data: [{ attributes: { typicality: 1 }, relationships: { route: link('route', '10'), representative_trip: link('trip', 't') } }],
      included: [
        { type: 'route', id: '10', attributes: { short_name: '10', color: 'FFC72C', text_color: '000000' } },
        { type: 'trip', id: 't', attributes: { headsign: 'City Point via South Bay Center' }, relationships: { stops } },
      ],
    },
  });
  const found = await findNearbyBuses({ lat: 42.33, lon: -71.05 });
  assert.deepEqual(found.map((s) => [s.id, s.toward, s.lines, s.walkMinutes]), [['1', 'City Point', ['10'], 1]]);
});

// ---- Crowding ----

test('crowding is reported only when it is known, recent and about this trip', () => {
  const vehicle = (cars, more = {}) => ({
    attributes: { updated_at: inMinutes(0), occupancy_status: null, carriages: cars.map((c) => ({ occupancy_status: { 1: 'MANY_SEATS_AVAILABLE', 2: 'FEW_SEATS_AVAILABLE', 3: 'STANDING_ROOM_ONLY', 4: 'FULL', 0: 'NO_DATA_AVAILABLE' }[c] })), ...more },
    relationships: { trip: link('trip', 't') },
  });
  const read = (cars, more) => crowding(vehicle(cars, more), 't');
  assert.deepEqual(read([], { occupancy_status: 'FULL' }), { level: 4, roomAt: null }, 'a bus');
  assert.deepEqual(read([1, 1, 1, 1, 1, 1]), { level: 1, roomAt: null }, 'no end is worth pointing to when it is empty');
  assert.deepEqual(read([1, 2, 1, 3, 3, 3]), { level: 2, roomAt: 'front' });
  assert.deepEqual(read([4, 3, 3, 2, 2, 1]), { level: 3, roomAt: 'back' });
  assert.deepEqual(read([2, 2, 3, 2, 3, 2]), { level: 2, roomAt: null }, 'about the same at both ends');
  assert.deepEqual(read([3, 3, 3, 0, 1, 1]), { level: 2, roomAt: null }, 'never guesses an end with a car missing');
  assert.equal(read([1, 1, 0, 0, 0, 0]), null, 'most cars unknown');
  assert.equal(read([1, 1], { updated_at: inMinutes(-9) }), null, 'too old');
  assert.equal(crowding(vehicle([1, 1]), 'another trip'), null);
  assert.equal(crowding(undefined, 't'), null);
});

// ---- Addresses ----

const photon = (properties) => ({ properties: { city: 'Boston', ...properties }, geometry: { coordinates: [-71.1, 42.3] } });

test('searches never carry the owner’s contact details', async () => {
  const calls = fakeFetch({ photon: { features: [] }, census: { result: { addressMatches: [] } } });
  await searchPlaces('45 Test Street');
  assert.equal(calls.length, 2);
  for (const call of calls) assert.doesNotMatch(call.url + call.userAgent, /owner|example\.com/);
});

test('house numbers with ranges, letters and short streets reach the Census', async () => {
  for (const text of ['5-7 Test St', '221B Baker St', '12 Mt Vernon St']) {
    const calls = fakeFetch({ photon: { features: [photon({ name: '', street: 'Other Street', housenumber: text.split(' ')[0] })] }, census: { result: { addressMatches: [] } } });
    await searchPlaces(text);
    assert.equal(calls.length, 2, text);
  }
  const calls = fakeFetch({ photon: 'fail', census: { result: { addressMatches: [{ matchedAddress: '8 BACKUP ST, BOSTON, MA, 02127', coordinates: { x: -71, y: 42 } }] } } });
  assert.equal((await searchPlaces('8 Backup St')).length, 1, 'one search service being down is not the end');
  assert.equal(calls.length, 2);
});

test('places come with a street and town that leave out numbers and building names', async () => {
  fakeFetch({
    photon: { features: [photon({ name: 'The Example Apartments', street: 'Main Street', housenumber: '12;14' })] },
    census: { result: { addressMatches: [{ matchedAddress: '99 1ST ST, BOSTON, MA, 02127', coordinates: { x: -71, y: 42 } }] } },
  });
  const places = await searchPlaces('99 First Street');
  assert.deepEqual(places.map((p) => [p.street, p.town]), [['1ST ST', 'BOSTON'], ['Main Street', 'Boston']]);

  const here = await describeLocation({ lat: 42.3, lon: -71.1 });
  assert.deepEqual(here, { street: 'Main Street', town: 'Boston', lat: 42.3, lon: -71.1 });
});

// ---- Trips ----

const ride = (agencyName, more = {}) => ({ mode: 'BUS', agencyName, routeShortName: '1', from: { name: 'A' }, to: { name: 'B' }, duration: 600, startTime: inMinutes(5), ...more });
const walk = (seconds, more = {}) => ({ mode: 'WALK', duration: seconds, ...more });
const itinerary = (arrives, ...legs) => ({ startTime: inMinutes(2), endTime: inMinutes(arrives), duration: 900, legs });

test('trips keep T rides only, sorted by arrival, and only the planner gets contact details', async () => {
  const calls = fakeFetch({
    transitous: {
      itineraries: [
        itinerary(40, walk(120), ride('MBTA')),
        itinerary(30, walk(30), ride('MBTA'), walk(120, { cancelled: true }), ride('MBTA')),
        itinerary(20, ride('Peter Pan')),
        itinerary(10, ride('MBTA', { cancelled: true })),
      ],
      direct: [],
    },
  });
  const places = [{ lat: 42.3, lon: -71.1 }, { lat: 42.4, lon: -71.2 }];
  const { rides, walkMinutes } = await planTrip(...places);
  assert.deepEqual(rides.map((r) => r.legs.map((l) => l.type)), [['ride', 'walk', 'ride'], ['walk', 'ride']]);
  assert.equal(walkMinutes, null);
  assert.match(calls[0].userAgent, /owner@example\.com/);

  await planTrip(...places);
  assert.equal(calls.length, 1, 'the same trip again should come from the cache');
});

test('a trip from a connection starts when you get there', async () => {
  const calls = fakeFetch({ transitous: { itineraries: [], direct: [] } });
  const [from, to] = [{ lat: 42.31, lon: -71.11 }, { lat: 42.41, lon: -71.21 }];
  await planTrip(from, to);
  await planTrip(from, to, 12);
  await planTrip(from, to, 'soon');
  assert.equal(calls.length, 2, 'nonsense counts as leaving now, which is already cached');
  assert.equal(new URL(calls[0].url).searchParams.get('time'), null);
  const wait = (new Date(new URL(calls[1].url).searchParams.get('time')) - Date.now()) / 60_000;
  assert.ok(wait > 11.9 && wait <= 12);
});

// ---- Weather ----

test('walkers get one tip, and only when it matters', () => {
  const tip = ({ now = {}, chances = [0, 0, 0], codes = [3, 3, 3], temperatures = [45, 45, 45] } = {}) => walkingTip({
    current: { time: '2026-12-27T12:15', weather_code: 3, apparent_temperature: 40, wind_gusts_10m: 10, ...now },
    hourly: { time: ['2026-12-27T12:00', '2026-12-27T13:00', '2026-12-27T14:00'], precipitation_probability: chances, weather_code: codes, temperature_2m: temperatures },
    daily: { sunset: ['2026-12-27T16:18'] },
  });
  assert.equal(tip(), null);
  assert.equal(tip({ now: { weather_code: 63 } }), 'Umbrella: rain now');
  assert.equal(tip({ chances: [10, 20, 70] }), 'Umbrella: rain around 2 PM');
  assert.equal(tip({ chances: [80, 80, 80] }), 'Umbrella: rain soon');
  assert.equal(tip({ chances: [0, 60, 90], temperatures: [32, 31, 30] }), 'Boots: snow around 1 PM');
  assert.equal(tip({ chances: [0, 60, 90], codes: [3, 66, 66] }), 'Watch for ice around 1 PM');
  assert.equal(tip({ now: { weather_code: 95, apparent_temperature: 98 } }), 'Thunderstorms now');
  assert.equal(tip({ now: { apparent_temperature: 9 } }), 'Bundle up: very cold');
  assert.equal(tip({ now: { wind_gusts_10m: 34.4 } }), 'Windy: gusts to 34 mph');
  assert.equal(tip({ now: { time: '2026-12-27T15:30' } }), 'Sunset at 4:18 PM');
  assert.equal(tip({ now: { time: '2026-12-27T17:00' } }), null);
});

// ---- Cache ----

test('slow or broken extras never hold things up', async () => {
  const slow = () => new Promise((resolve) => { setTimeout(resolve, 200, 'fresh'); });
  assert.equal(await withBackup('extra:slow', 60, slow, { wait: 20, backup: 'backup' }), 'backup');
  await new Promise((resolve) => { setTimeout(resolve, 250); });
  assert.equal(await withBackup('extra:slow', 60, slow, { wait: 20, backup: 'backup' }), 'fresh', 'the slow answer is ready next time');

  const log = console.error;
  console.error = () => {};
  const broken = async () => { throw new Error('down'); };
  assert.equal(await withBackup('extra:broken', 60, broken, { backup: 'backup' }), 'backup');
  await assert.rejects(withBackup('required:broken', 60, broken), /down/);
  console.error = log;
});

test('the cache shares requests in progress and never remembers a failure', async () => {
  let loads = 0;
  const load = async () => { loads += 1; return loads; };
  assert.deepEqual(await Promise.all([cached('k', 60, load), cached('k', 60, load)]), [1, 1]);

  await assert.rejects(cached('bad', 60, async () => { throw new Error('down'); }));
  assert.equal(await cached('bad', 60, async () => 'back'), 'back');
});
