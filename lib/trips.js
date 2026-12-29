// Door-to-door suggestions using subway, bus, commuter rail and ferry.
// Transitous is a free, volunteer-run planner: https://transitous.org/api/
// Keep requests light. Their limit for small projects is roughly 720 a day.

import { cached, getJson } from './http.js';
import { countTrip } from './limits.js';

// The planner also knows intercity coaches (Peter Pan, Logan Express). Keep the T, plus
// Massport's shuttles between Airport station and the terminals.
const OPERATORS = ['MBTA', 'Massport'];

// Their usage policy asks for a way to reach whoever runs the app.
const PLANNER_HEADERS = { 'User-Agent': `t-display/0.1 (${process.env.CONTACT || 'personal prototype'})` };

const isHex = (color) => /^[0-9a-f]{6}$/i.test(color ?? '');

function rideName(leg) {
  if (leg.mode === 'BUS') {
    const name = leg.routeShortName || leg.routeLongName || '';
    if (leg.agencyName === 'Massport') return `Airport shuttle ${name}`.trim();
    return /^SL/.test(name) ? `Silver Line ${name}` : `Bus ${name}`.trim();
  }
  return leg.routeLongName || leg.displayName || leg.routeShortName || 'Train';
}

function toLeg(leg) {
  const minutes = Math.max(1, Math.round(leg.duration / 60));
  if (leg.mode === 'WALK') return { type: 'walk', minutes };
  return {
    type: 'ride',
    name: rideName(leg),
    headsign: leg.headsign ?? '',
    from: leg.from.name,
    to: leg.to.name,
    departs: leg.startTime,
    minutes,
    live: Boolean(leg.realTime),
    color: isHex(leg.routeColor) ? `#${leg.routeColor}` : '#5B6670',
    text: isHex(leg.routeTextColor) ? `#${leg.routeTextColor}` : '#FFFFFF',
  };
}

function toOption(itinerary) {
  return {
    leave: itinerary.startTime,
    arrive: itinerary.endTime,
    minutes: Math.round(itinerary.duration / 60),
    legs: itinerary.legs.filter((leg) => leg.mode !== 'WALK' || leg.duration >= 60).map(toLeg),
  };
}

// inMinutes is how long until you're at the starting point, for connections.
export function planTrip(from, to, inMinutes = 0) {
  const wait = Number.isFinite(inMinutes) ? Math.min(120, Math.max(0, Math.round(inMinutes))) : 0;
  const key = `trip:${from.lat},${from.lon}>${to.lat},${to.lon}+${wait}`;
  return cached(key, 60, async () => {
    countTrip();
    const params = new URLSearchParams({
      fromPlace: `${from.lat},${from.lon}`,
      toPlace: `${to.lat},${to.lon}`,
      numItineraries: 10,
    });
    if (wait) params.set('time', new Date(Date.now() + wait * 60_000).toISOString());
    const plan = await getJson(`https://api.transitous.org/api/v5/plan?${params}`, PLANNER_HEADERS);
    const rides = plan.itineraries
      // Walks are skipped here: the planner marks some walks between platforms as "cancelled".
      .filter((itinerary) => itinerary.legs.every((leg) =>
        leg.mode === 'WALK' || (!leg.cancelled && OPERATORS.includes(leg.agencyName))))
      .map(toOption)
      .sort((a, b) => new Date(a.arrive) - new Date(b.arrive))
      .slice(0, 5);
    const walk = plan.direct.find((itinerary) => itinerary.legs.every((leg) => leg.mode === 'WALK'));
    return { rides, walkMinutes: walk ? Math.round(walk.duration / 60) : null };
  });
}
