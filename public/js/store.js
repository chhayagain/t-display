// Remembers your choices in this browser (localStorage), so you only set up once per device.
// The server never stores any of this.

const KEY = 't-display';

export const PLACE_NAMES = { home: 'Home', work: 'Work' };

// Home and Work never keep an exact address: only the street, the town, and a location rounded
// to about a block. The house number and any building name are dropped. That is enough for
// stations and trips, and it means there is nothing precise to leak later. (The text typed
// into the search box does go to a map search service, which needs it to find the place.)
export const roundLocation = (degrees) => Math.round(degrees * 1000) / 1000;

export function approximate({ street, town, lat, lon }) {
  return {
    name: street || town || 'your area',
    detail: street ? town : '',
    lat: roundLocation(lat),
    lon: roundLocation(lon),
    approximate: true, // Marks it as already cleaned.
  };
}

// Earlier versions could save a house number or building name. Keep only what is clearly a street.
const HOUSE_NUMBER = /^(?!\d+(st|nd|rd|th)\b)\S*\d\S*\s+(-\s*\d+\s+)?/i; // "45 ", "5-7 ", not "1st "
const STREET = /\b(st|street|ave|avenue|rd|road|dr|drive|ln|lane|ct|court|pl|place|sq|square|ter|terrace|way|blvd|boulevard|pkwy|parkway|hwy|highway|cir|circle|row|wharf|path)\.?$/i;

function cleanOldAddress(address) {
  if (!address || address.approximate) return address;
  const [first = '', second = ''] = (address.detail ?? '').split(', ').map((part) => part.replace(HOUSE_NUMBER, ''));
  const name = (address.name ?? '').replace(HOUSE_NUMBER, '');
  const { lat, lon } = address;
  if (STREET.test(first)) return approximate({ street: first, town: second, lat, lon });
  return approximate({ street: STREET.test(name) ? name : '', town: first, lat, lon });
}

// Each place remembers its own setup:
//   { address: { name, detail, lat, lon, approximate } or null,
//     stations: [{ id, name, lat, lon, lines, walkMinutes }],
//     hiddenLines: ['Green-B', ...] }
const empty = () => ({
  active: 'home', //                      Which place is on screen.
  places: { home: null, work: null },
  favorites: [], //                       [{ name, detail, lat, lon }]
  extras: { elevators: false, bikes: false, autoSwitch: false },
  autoKey: null, //                       The last time slot that switched places by itself.
});

// The first version knew only one address. Treat that one as Home.
function upgrade(saved) {
  if (!saved || saved.places) return saved;
  const { home, stations, hiddenLines, favorites } = saved;
  const place = stations?.length ? { address: home, stations, hiddenLines: hiddenLines ?? [] } : null;
  return { active: 'home', places: { home: place, work: null }, favorites: favorites ?? [] };
}

export function load() {
  let saved = null;
  try {
    const text = localStorage.getItem(KEY);
    saved = upgrade(JSON.parse(text));
    // Replace any exact address saved by an earlier version.
    for (const place of Object.values(saved?.places ?? {})) {
      if (place) place.address = cleanOldAddress(place.address);
    }
    if (saved && JSON.stringify(saved) !== text) localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Unreadable data counts as nothing saved.
  }
  const settings = { ...empty(), ...saved, extras: { ...empty().extras, ...saved?.extras } };
  // If the active place isn't set up, use the one that is.
  if (!settings.places[settings.active]) {
    settings.active = Object.keys(PLACE_NAMES).find((id) => settings.places[id]) ?? 'home';
  }
  return settings;
}

// Which place suits the time of day in Boston. On weekdays from 10 AM to 7 PM that's Work, so the
// trip home is ready when you leave. The key names the time slot, so each one switches only once
// and never overrides a choice you make yourself.
export function scheduledPlace(now = new Date()) {
  const part = (options) => now.toLocaleString('en-US', { timeZone: 'America/New_York', ...options });
  const hour = Number(part({ hour: '2-digit', hourCycle: 'h23' }));
  const weekend = ['Sat', 'Sun'].includes(part({ weekday: 'short' }));
  const slot = weekend ? 'weekend' : hour < 10 ? 'morning' : hour < 19 ? 'workday' : 'evening';
  return { id: slot === 'workday' ? 'work' : 'home', key: `${part({ dateStyle: 'short' })} ${slot}` };
}

export function save(changes) {
  localStorage.setItem(KEY, JSON.stringify({ ...load(), ...changes }));
  // Ask the browser not to clear this when it is low on space.
  navigator.storage?.persist?.();
  return load();
}

export function forget() {
  localStorage.removeItem(KEY);
}
