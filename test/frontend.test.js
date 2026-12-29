import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const stored = {};
globalThis.localStorage = {
  getItem: (key) => stored[key] ?? null,
  setItem: (key, value) => { stored[key] = value; },
  removeItem: (key) => { delete stored[key]; },
};
const { approximate, load, save, scheduledPlace } = await import('../public/js/store.js');
const { crowdingText, emptyMessage, freshness, groupRows, whenToGo } = await import('../public/js/board.js');
const { rideBeatsWalk } = await import('../public/js/trip.js');
Object.defineProperty(globalThis, 'sessionStorage', { value: { getItem: () => null, setItem() {}, removeItem() {} }, configurable: true });
const { changeArrival, matchStations, minutesAway, visitStation } = await import('../public/js/visit.js');

const KEY = 't-display';
const put = (data) => { stored[KEY] = JSON.stringify(data); };
const point = { lat: 42.3876515, lon: -71.114782 };
beforeEach(() => { delete stored[KEY]; });

test('Home and Work keep only a street, a town and a rounded location', () => {
  const saved = approximate({ name: 'The Example Apartments', detail: '45 Main St, Boston', street: 'Main Street', town: 'Boston', ...point });
  assert.deepEqual(saved, { name: 'Main Street', detail: 'Boston', lat: 42.388, lon: -71.115, approximate: true });
  assert.equal(approximate({ street: '', town: 'Boston', ...point }).name, 'Boston');
});

test('addresses saved by earlier versions are cleaned as soon as they are read', () => {
  const cases = [
    ['45 Elm Street', 'Somerville', 'Elm Street', 'Somerville'],
    ['The Example Apartments', '45 Main St, Boston', 'Main St', 'Boston'],
    ['The Example Apartments', 'Boston', 'Boston', ''],
    ['12;14 Main St', 'Boston', 'Main St', 'Boston'],
    ['12 - 14 Main St', 'Boston', 'Main St', 'Boston'],
    ['12AB Main St', 'Boston', 'Main St', 'Boston'],
    ['1st Street', 'Boston', '1st Street', 'Boston'],
    ['45 ELM ST', 'SOMERVILLE, MA, 02144', 'ELM ST', 'SOMERVILLE'],
  ];
  for (const [name, detail, street, town] of cases) {
    put({ active: 'home', places: { home: { address: { name, detail, ...point }, stations: [], hiddenLines: [] }, work: null }, favorites: [] });
    const { address } = load().places.home;
    assert.deepEqual([address.name, address.detail], [street, town], `${name} / ${detail}`);
    assert.doesNotMatch(stored[KEY], /42\.3876515|Example Apartments/, 'the stored copy must be cleaned too');
  }
});

test('the first version’s single address becomes Home', () => {
  put({ home: { name: '45 Elm Street', detail: 'Somerville', ...point }, stations: [{ id: 'a' }], hiddenLines: ['Red'], favorites: [] });
  const { active, places } = load();
  assert.equal(active, 'home');
  assert.equal(places.home.address.name, 'Elm Street');
  assert.deepEqual(places.home.hiddenLines, ['Red']);
});

test('unreadable data counts as nothing saved, and a missing place is never active', () => {
  stored[KEY] = '{broken';
  assert.deepEqual(load().places, { home: null, work: null });
  const work = { address: null, stations: [{ id: 'a' }], hiddenLines: [] };
  save({ active: 'home', places: { home: null, work } });
  assert.equal(load().active, 'work');
});

test('Work shows on weekdays from 10 AM to 7 PM Boston time, once per time slot', () => {
  const at = (utc) => scheduledPlace(new Date(utc));
  assert.equal(at('2026-12-28T14:59:00Z').id, 'home'); // Monday 9:59 AM
  assert.equal(at('2026-12-28T15:00:00Z').id, 'work'); // Monday 10:00 AM
  assert.equal(at('2026-12-29T00:00:00Z').id, 'home'); // Monday 7:00 PM
  assert.equal(at('2026-12-27T18:00:00Z').id, 'home'); // Sunday 1:00 PM
  assert.equal(at('2026-12-28T15:00:00Z').key, at('2026-12-28T20:00:00Z').key);
  assert.notEqual(at('2026-12-28T14:00:00Z').key, at('2026-12-29T01:00:00Z').key);
});

test('extras start turned off, including for settings saved before they existed', () => {
  put({ active: 'home', places: { home: null, work: null }, favorites: [] });
  assert.deepEqual(load().extras, { elevators: false, bikes: false, autoSwitch: false });
});

test('an outage is never described as having no trains', () => {
  assert.match(emptyMessage({ departures: [] }, true), /Can’t reach/);
  assert.match(emptyMessage(null, true), /Can’t reach/);
  assert.match(emptyMessage({ departures: [] }, false), /No upcoming trains/);
  assert.match(emptyMessage(null, false), /Loading/);
});

test('rows group trains by line and destination, and drop ones that left', () => {
  const at = (minutes) => new Date(Date.now() + minutes * 60_000 + 5000).toISOString();
  const lines = [{ id: 'Red' }, { id: 'Orange' }];
  const rows = groupRows([
    { line: 'Orange', headsign: 'Oak Grove', time: at(3) },
    { line: 'Red', headsign: 'Alewife', time: at(-2) },
    { line: 'Red', headsign: 'Alewife', time: at(4) },
    { line: 'Red', headsign: 'Alewife', time: at(9) },
  ], lines);
  assert.deepEqual(rows.map((r) => [r.line, r.trains.length]), [['Red', 2], ['Orange', 1]]);
  const overdue = { line: 'Red', headsign: 'Alewife', time: at(-9), waiting: true };
  assert.equal(groupRows([overdue], lines).length, 1, 'a delayed train is still coming');
});

test('freshness is honest about old data and lost connections', () => {
  assert.deepEqual(freshness(3000, false), { text: 'Updated just now', stale: false });
  assert.deepEqual(freshness(17_000, false), { text: 'Updated 15 sec ago', stale: false });
  assert.deepEqual(freshness(130_000, false), { text: 'Updated 2 min ago', stale: true });
  assert.deepEqual(freshness(30_000, true), { text: 'Reconnecting. Updated 30 sec ago', stale: true });
});

test('a connection shows how long you would wait', () => {
  const at = (minutes) => new Date(Date.now() + minutes * 60_000 + 5000).toISOString();
  const text = (minutes, away) => { const { label, big } = whenToGo(at(minutes), away, 'Train', true); return `${label} ${big}`.trim(); };
  assert.equal(text(11, 8), 'Wait 3 min');
  assert.equal(text(8, 8), 'Just in time');
  assert.equal(text(6, 8), 'Too late');
  assert.equal(text(5, 0), 'Train in 5 min', 'already on the platform');
});

test('your arrival counts down as you travel, and stays between now and an hour', () => {
  const now = Date.now();
  let visit = changeArrival({ ...visitStation({ id: 'a', name: 'A', lat: 1, lon: 2 }), arriveAt: now }, 8, now);
  assert.equal(minutesAway(visit, now), 8);
  assert.equal(minutesAway(visit, now + 5 * 60_000), 3);
  assert.equal(minutesAway(visit, now + 20 * 60_000), 0);
  visit = changeArrival(visit, 1, now + 5 * 60_000);
  assert.equal(minutesAway(visit, now + 5 * 60_000), 4);
  assert.equal(minutesAway(changeArrival(visit, -99, now), now), 0);
  assert.equal(minutesAway(changeArrival(visit, 99, now), now), 60);
});

test('stations can be found by any word in their name', () => {
  const stations = ['Kendall/MIT', 'Downtown Crossing', 'JFK/UMass', 'South Station', 'North Station'].map((name) => ({ name }));
  const names = (text) => matchStations(stations, text).map((s) => s.name);
  assert.deepEqual(names('mit'), ['Kendall/MIT']);
  assert.deepEqual(names('Down'), ['Downtown Crossing']);
  assert.deepEqual(names('station'), ['North Station', 'South Station']);
  assert.deepEqual(names('x'), []);
  assert.deepEqual(names('(('), []);
});

test('crowding shows only for trains arriving soon', () => {
  const train = (minutes, crowding) => ({ crowding, time: new Date(Date.now() + minutes * 60_000 + 5000).toISOString() });
  assert.equal(crowdingText(train(8, { level: 1, roomAt: null })), 'Many seats');
  assert.equal(crowdingText(train(8, { level: 3, roomAt: 'back' })), 'Standing room, try the back');
  assert.equal(crowdingText(train(45, { level: 1, roomAt: null })), '');
  assert.equal(crowdingText(train(8, null)), '');
});

test('each row says when to leave, not just when the train goes', () => {
  const at = (minutes) => new Date(Date.now() + minutes * 60_000 + 5000).toISOString();
  const text = (minutes, walk) => { const { label, big } = whenToGo(at(minutes), walk); return `${label} ${big}`.trim(); };
  assert.equal(text(13, 11), 'Leave in 2 min');
  assert.equal(text(11, 11), 'Leave now');
  assert.equal(text(10, 11), 'Too late');
  assert.match(text(90, 11), /^Leave at \d+:\d\d [AP]M$/);
  assert.equal(text(13, undefined), 'Train in 13 min');
  assert.equal(text(0, undefined), 'Train Now');
  assert.equal(whenToGo(at(13), undefined, 'Bus').label, 'Bus in');
});

test('a ride only “gets there first” when it beats walking', () => {
  const now = Date.now();
  const ride = { arrive: new Date(now + 26 * 60_000).toISOString() };
  assert.equal(rideBeatsWalk(ride, 25, now), false);
  assert.equal(rideBeatsWalk(ride, 40, now), true);
  assert.equal(rideBeatsWalk(ride, null, now), true);
});
