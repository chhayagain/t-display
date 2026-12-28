// Stations, live departures and alerts from the MBTA's V3 API.
// Docs: https://api-v3.mbta.com/docs/swagger/index.html

import { distance, estimateWalk } from './distance.js';
import { cached, getJson, logFailure, withBackup } from './http.js';
import { BadRequest } from './validate.js';

const SUBWAY = [
  { id: 'Red', name: 'Red Line', short: 'Red', color: '#DA291C', text: '#FFFFFF' },
  { id: 'Mattapan', name: 'Mattapan Line', short: 'Mattapan', color: '#DA291C', text: '#FFFFFF' },
  { id: 'Orange', name: 'Orange Line', short: 'Orange', color: '#ED8B00', text: '#000000' },
  { id: 'Green-B', name: 'Green Line B', short: 'Green B', color: '#00843D', text: '#FFFFFF' },
  { id: 'Green-C', name: 'Green Line C', short: 'Green C', color: '#00843D', text: '#FFFFFF' },
  { id: 'Green-D', name: 'Green Line D', short: 'Green D', color: '#00843D', text: '#FFFFFF' },
  { id: 'Green-E', name: 'Green Line E', short: 'Green E', color: '#00843D', text: '#FFFFFF' },
  { id: 'Blue', name: 'Blue Line', short: 'Blue', color: '#003DA5', text: '#FFFFFF' },
].map((line) => ({ ...line, rail: false }));

// Commuter rail. The occasional Foxboro event trains (CR-Foxboro) are left out.
const RAIL = [
  ['CR-Fairmount', 'Fairmount Line', 'Fairmount'],
  ['CR-NewBedford', 'Fall River/New Bedford Line', 'New Bedford'],
  ['CR-Fitchburg', 'Fitchburg Line', 'Fitchburg'],
  ['CR-Worcester', 'Framingham/Worcester Line', 'Worcester'],
  ['CR-Franklin', 'Franklin/Foxboro Line', 'Franklin'],
  ['CR-Greenbush', 'Greenbush Line', 'Greenbush'],
  ['CR-Haverhill', 'Haverhill Line', 'Haverhill'],
  ['CR-Kingston', 'Kingston Line', 'Kingston'],
  ['CR-Lowell', 'Lowell Line', 'Lowell'],
  ['CR-Needham', 'Needham Line', 'Needham'],
  ['CR-Newburyport', 'Newburyport/Rockport Line', 'Newburyport'],
  ['CR-Providence', 'Providence/Stoughton Line', 'Providence'],
].map(([id, name, short]) => ({ id, name, short, color: '#80276C', text: '#FFFFFF', rail: true }));

const LINES = [...SUBWAY, ...RAIL];
const RAIL_IDS = new Set(RAIL.map((line) => line.id));
const ROUTE_TYPES = '0,1,2'; // Light rail, subway, commuter rail.

// The MBTA rejects made-up keys, so treat the placeholder in .env as having no key.
const API_KEY = process.env.MBTA_API_KEY === 'paste-your-key-here' ? '' : process.env.MBTA_API_KEY;

function mbta(path, params) {
  const headers = API_KEY ? { 'x-api-key': API_KEY } : {};
  return getJson(`https://api-v3.mbta.com${path}?${new URLSearchParams(params)}`, headers);
}

// Every line with its stations in order, and every station with its lines.
// One request covers it all: each line's usual trips and where they stop.
// This changes rarely, so keep it a day, and keep using it if a refresh fails.
export function getNetwork() {
  return withBackup('network', 24 * 60 * 60, async () => {
    const result = await mbta('/route_patterns', {
      'filter[route]': LINES.map((line) => line.id).join(','),
      'filter[canonical]': 'true',
      include: 'representative_trip.stops',
    });
    const included = new Map(result.included.map((item) => [`${item.type}:${item.id}`, item]));
    const stations = new Map();
    const lines = new Map(LINES.map((line) => [line.id, { ...line, stations: [] }]));

    for (const pattern of result.data) {
      const line = lines.get(pattern.relationships.route.data.id);
      const trip = included.get(`trip:${pattern.relationships.representative_trip.data.id}`);
      for (const { id: stopId } of trip.relationships.stops.data) {
        const stop = included.get(`stop:${stopId}`);
        const id = stop.relationships.parent_station.data?.id ?? stopId;
        if (line.stations.includes(id)) continue;
        line.stations.push(id);
        const { name, latitude, longitude } = stop.attributes;
        if (!stations.has(id)) stations.set(id, { id, name, lat: latitude, lon: longitude, lines: [] });
        stations.get(id).lines.push(line.id);
      }
    }
    // Keep each station's lines in the usual order: subway first, then commuter rail.
    const order = LINES.map((line) => line.id);
    for (const station of stations.values()) {
      station.lines.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    }
    return { lines: [...lines.values()], stations: [...stations.values()] };
  });
}

// The walking service is free and shared, and asks for at most one request a second.
let lastWalk = Promise.resolve();
function oneAtATime(task) {
  const result = lastWalk.then(task);
  lastWalk = result.catch(() => {}).then(() => new Promise((resolve) => { setTimeout(resolve, 1000); }));
  return result;
}

// Straight-line distance finds the candidates, then real walking routes rank them.
// Otherwise a station across the Charles River can look closer than it is.
async function addWalkingTimes(point, places) {
  if (places.length === 0) return [];
  let minutes = [];
  try {
    const coords = [point, ...places].map((p) => `${p.lon},${p.lat}`).join(';');
    const url = `https://routing.openstreetmap.de/routed-foot/table/v1/foot/${coords}?sources=0&annotations=duration`;
    const table = await oneAtATime(() => getJson(url, {}, 4000));
    minutes = table.durations[0].slice(1).map((seconds) => seconds && Math.max(1, Math.ceil(seconds / 60)));
  } catch (error) {
    logFailure('walking times', error); // The estimate below is close enough for now.
  }
  return places
    .map((place, i) => ({ ...place, walkMinutes: minutes[i] || estimateWalk(distance(point, place)) }))
    .sort((a, b) => a.walkMinutes - b.walkMinutes);
}

export async function findNearbyStations(point) {
  const candidates = (await getNetwork()).stations
    .map((station) => ({ station, meters: distance(point, station) }))
    .filter(({ meters }) => meters < 5000)
    .sort((a, b) => a.meters - b.meters)
    .slice(0, 10)
    .map(({ station }) => station);
  return (await addWalkingTimes(point, candidates)).slice(0, 6);
}

// "City Point via South Bay Center" is too long for a row.
const shortHeadsign = (headsign = '') => headsign.replace(/ via .*| \(Limited Stops\)/g, '');

const toBusLine = ({ id, attributes }) => ({
  id,
  short: attributes.short_name || attributes.long_name,
  color: `#${attributes.color}`,
  text: `#${attributes.text_color}`,
  rail: false,
  bus: true,
});

// Bus stops within a short walk. Each side of the street is its own stop, so every stop also
// says which way its buses go.
export async function findNearbyBuses(point) {
  const nearby = await mbta('/stops', {
    'filter[latitude]': point.lat,
    'filter[longitude]': point.lon,
    'filter[radius]': 0.008,
    'filter[route_type]': '3',
    sort: 'distance',
    'page[limit]': 12,
  });
  if (nearby.data.length === 0) return [];

  const patterns = await mbta('/route_patterns', {
    'filter[stop]': nearby.data.map((stop) => stop.id).join(','),
    include: 'route,representative_trip.stops',
    'fields[stop]': 'name',
  });
  const included = new Map(patterns.included.map((item) => [`${item.type}:${item.id}`, item]));
  const usual = patterns.data.filter((pattern) => pattern.attributes.typicality === 1).map((pattern) => {
    const trip = included.get(`trip:${pattern.relationships.representative_trip.data.id}`);
    return {
      route: included.get(`route:${pattern.relationships.route.data.id}`),
      toward: shortHeadsign(trip.attributes.headsign),
      // Leave out the last stop, where the bus ends and nobody can board.
      stops: new Set(trip.relationships.stops.data.slice(0, -1).map((stop) => stop.id)),
    };
  });

  const stops = nearby.data.map(({ id, attributes, relationships }) => {
    const serving = usual.filter((pattern) => pattern.stops.has(id));
    const routes = [...new Map(serving.map(({ route }) => [route.id, toBusLine(route)])).values()];
    return {
      id,
      name: relationships.parent_station.data ? `${attributes.name} (buses)` : attributes.name,
      lat: attributes.latitude,
      lon: attributes.longitude,
      bus: true,
      lines: routes.map((route) => route.id),
      routes,
      toward: [...new Set(serving.map((pattern) => pattern.toward))].join(', '),
    };
  });
  return addWalkingTimes(point, stops.filter((stop) => stop.routes.length > 0).slice(0, 8));
}

// Lets us look up the trip and stop details that arrive alongside a list of results.
function lookup(result) {
  const included = new Map((result.included ?? []).map((item) => [`${item.type}:${item.id}`, item]));
  return (item, name) => {
    const id = item.relationships[name]?.data?.id;
    return included.get(`${name}:${id}`);
  };
}

// The details shared by live predictions and the printed schedule.
function toDeparture(item, find, isBus) {
  const stop = find(item, 'stop');
  const trip = find(item, 'trip');
  // Trains belong to the whole station. Buses belong to one exact stop, even inside a station.
  const stopId = item.relationships.stop.data?.id;
  const station = isBus ? stopId : stop?.relationships.parent_station.data?.id ?? stopId;
  return {
    trip: item.relationships.trip.data?.id,
    station,
    // Some commuter trains are listed under two lines. The trip knows its main one.
    line: trip?.relationships.route.data?.id ?? item.relationships.route.data.id,
    headsign: isBus ? shortHeadsign(trip?.attributes.headsign) : trip?.attributes.headsign ?? '',
    time: item.attributes.departure_time,
    track: stop?.attributes.platform_code ?? null,
    status: null,
    live: false,
  };
}

// The MBTA's day runs until about 3 AM, and writes 12:30 AM as 24:30 of the day before.
// hoursBack gives an earlier time on the same service day.
export function serviceTime(now = new Date(), hoursBack = 0) {
  const boston = (date, options) => date.toLocaleString('en-CA', { timeZone: 'America/New_York', ...options });
  const hour = Number(boston(now, { hour: '2-digit', hourCycle: 'h23' }));
  const minute = boston(now, { minute: '2-digit' }).padStart(2, '0');
  const lateNight = hour < 3;
  const day = lateNight ? new Date(now - 4 * 60 * 60 * 1000) : now;
  return {
    date: boston(day, { year: 'numeric', month: '2-digit', day: '2-digit' }),
    time: `${String((lateNight ? hour + 24 : hour) - hoursBack).padStart(2, '0')}:${minute}`,
  };
}

// How full each status is, from 1 (many seats) to 4 (full). Anything else counts as unknown.
const FULLNESS = {
  MANY_SEATS_AVAILABLE: 1,
  FEW_SEATS_AVAILABLE: 2,
  STANDING_ROOM_ONLY: 3,
  CRUSHED_STANDING_ROOM_ONLY: 4,
  FULL: 4,
};
const average = (numbers) => numbers.reduce((total, n) => total + n, 0) / numbers.length;

// How full a bus or train is right now, or null when the MBTA doesn't say.
//   level: 1 to 4, as above
//   roomAt: 'front' or 'back' when that half of the train is clearly emptier
// Buses report one status. Orange Line trains and newer Red Line trains report every car,
// listed from front to back in the direction of travel.
export function crowding(vehicle, tripId) {
  // Until it starts this trip, the people on board belong to the trip before.
  if (!vehicle || vehicle.relationships.trip.data?.id !== tripId) return null;
  const { occupancy_status: status, carriages, updated_at: updatedAt } = vehicle.attributes;
  if (Date.now() - new Date(updatedAt) > 5 * 60_000) return null;

  const cars = (carriages ?? []).map((car) => FULLNESS[car.occupancy_status]);
  const known = cars.filter(Boolean);
  if (cars.length < 2 || known.length < cars.length / 2) {
    return FULLNESS[status] ? { level: FULLNESS[status], roomAt: null } : null;
  }

  const level = Math.round(average(known));
  const half = Math.floor(cars.length / 2);
  const [front, back] = [cars.slice(0, half), cars.slice(-half)];
  let roomAt = null;
  // Only point to one end when every car in both halves is known and the difference is real.
  if (level > 1 && [...front, ...back].every(Boolean)) {
    const difference = average(back) - average(front);
    if (Math.abs(difference) >= 0.6) roomAt = difference > 0 ? 'front' : 'back';
  }
  return { level, roomAt };
}

// Buses need their route's name and color too. Trains don't, because the network has those.
const includeFor = (isBus) => (isBus ? 'trip,stop,route' : 'trip,stop');

function busLinesIn(result, isBus) {
  return isBus ? (result.included ?? []).filter((item) => item.type === 'route').map(toBusLine) : [];
}

// Goes back an hour, because a late train still counts even though its printed time has passed.
async function getSchedule(ids, isBus) {
  const { date, time } = serviceTime(new Date(), 1);
  const result = await mbta('/schedules', {
    'filter[stop]': ids.join(','),
    'filter[route_type]': isBus ? '3' : '2',
    'filter[date]': date,
    'filter[min_time]': time,
    include: includeFor(isBus),
    sort: 'departure_time',
  });
  const find = lookup(result);
  const departures = result.data.map((item) => toDeparture(item, find, isBus)).filter((departure) => departure.time);
  return { departures, lines: busLinesIn(result, isBus) };
}

async function getPredictions(ids, isBus) {
  const result = await mbta('/predictions', {
    'filter[stop]': ids.join(','),
    'filter[route_type]': isBus ? '3' : ROUTE_TYPES,
    include: `${includeFor(isBus)},vehicle`,
    sort: 'departure_time',
  });
  const find = lookup(result);
  const departures = result.data.map((item) => ({
    ...toDeparture(item, find, isBus),
    status: item.attributes.status,
    crowding: crowding(find(item, 'vehicle'), item.relationships.trip.data?.id),
    cancelled: ['CANCELLED', 'SKIPPED'].includes(item.attributes.schedule_relationship),
    live: true,
  }));
  return { departures, lines: busLinesIn(result, isBus) };
}

// Starts with the printed schedule, then lets live predictions replace it trip by trip.
export function mergeDepartures(schedule, predictions) {
  const keyOf = ({ trip, station }) => `${trip}@${station}`;
  const trains = new Map(schedule.map((departure) => [keyOf(departure), departure]));
  for (const { cancelled, ...prediction } of predictions) {
    const key = keyOf(prediction);
    const planned = trains.get(key);
    if (cancelled) trains.delete(key);
    else if (prediction.time) trains.set(key, prediction);
    // A delayed train can have a status before it has a new time. Keep it, even once it's overdue.
    else if (planned) {
      trains.set(key, { ...planned, status: prediction.status, waiting: /delay|late/i.test(prediction.status ?? '') });
    }
    // Otherwise the train ends here, so nobody can board it.
  }
  // Without a prediction, a printed time that has passed most likely means it already left.
  return [...trains.values()]
    .filter((departure) => departure.live || departure.waiting || new Date(departure.time) >= Date.now() - 60_000)
    .sort((a, b) => new Date(a.time) - new Date(b.time));
}

async function getAlerts(ids) {
  const result = await mbta('/alerts', {
    'filter[stop]': ids.join(','),
    'filter[route_type]': `${ROUTE_TYPES},3`,
    'filter[datetime]': 'NOW',
  });
  const alerts = new Map();
  for (const { attributes } of result.data) {
    if (attributes.severity < 3) continue;
    const affected = (name) => [
      ...new Set(attributes.informed_entity.map((entity) => entity[name]).filter(Boolean)),
    ];
    alerts.set(attributes.header, {
      text: attributes.header,
      severity: attributes.severity,
      lines: affected('route'),
      trips: affected('trip'),
    });
  }
  return [...alerts.values()].sort((a, b) => b.severity - a.severity);
}

async function getElevatorOutages(ids) {
  const result = await mbta('/alerts', {
    'filter[stop]': ids.join(','),
    'filter[activity]': 'USING_WHEELCHAIR',
    'filter[datetime]': 'NOW',
  });
  return result.data
    .filter(({ attributes }) => attributes.effect === 'ELEVATOR_CLOSURE')
    .map(({ attributes }) => ({
      text: attributes.header,
      stations: [...new Set(attributes.informed_entity.map((entity) => entity.stop))].filter((id) => ids.includes(id)),
    }));
}

export async function getBoard(requested, { elevators: wantsElevators = false } = {}) {
  const asked = Array.isArray(requested) ? [...new Set(requested)].filter((id) => typeof id === 'string').sort() : [];
  const known = new Map((await getNetwork()).stations.map((station) => [station.id, station]));
  // Anything the MBTA has renamed or removed is skipped, so it can't take the rest down with it.
  const stations = asked.filter((id) => known.has(id));
  const busStops = asked.filter((id) => /^\d{1,6}$/.test(id));
  if (asked.length > 4 || stations.length + busStops.length === 0) {
    throw new BadRequest('Choose between 1 and 4 stations');
  }

  const railStations = stations.filter((id) => known.get(id).lines.some((line) => RAIL_IDS.has(line)));
  const nothing = { departures: [], lines: [] };
  const live = (ids, isBus) => (ids.length
    ? cached(`predictions:${ids}`, 8, () => getPredictions(ids, isBus)) : nothing);
  const planned = (ids, isBus) => (ids.length
    ? withBackup(`schedule:${ids}`, 600, () => getSchedule(ids, isBus), { backup: nothing }) : nothing);

  const [trainTimes, busTimes, railPlan, busPlan, alerts, elevators] = await Promise.all([
    live(stations, false),
    live(busStops, true),
    // Slow or broken extras must not hold up the live times.
    planned(railStations, false),
    planned(busStops, true),
    withBackup(`alerts:${asked}`, 120, () => getAlerts([...stations, ...busStops]), { backup: [] }),
    wantsElevators && stations.length
      ? withBackup(`elevators:${stations}`, 600, () => getElevatorOutages(stations), { backup: [] }) : [],
  ]);

  const schedule = [...railPlan.departures, ...busPlan.departures];
  const departures = mergeDepartures(schedule, [...trainTimes.departures, ...busTimes.departures]);
  // Look at the schedule too. A cancelled train is no longer in departures, but the alert
  // explaining the cancellation is exactly what someone waiting for it needs.
  const upcoming = new Set([...schedule, ...departures]
    .filter((departure) => departure.waiting || new Date(departure.time) >= Date.now())
    .map((departure) => departure.trip));
  return {
    departures,
    busLines: [...new Map([...busPlan.lines, ...busTimes.lines].map((line) => [line.id, line])).values()],
    // An alert about one particular train only matters until that train has left.
    alerts: alerts.filter(({ trips }) => trips.length === 0 || trips.some((trip) => upcoming.has(trip))),
    elevators,
  };
}
