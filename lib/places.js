// Turns typed text ("700 Boylston St", "Fenway Park") into places with coordinates.
// Photon knows both addresses and landmarks. The US Census fills in house numbers it lacks.
//
// Each place has a name and detail to show in the list, plus its street (without the house
// number) and town. Home and Work save only the street and town.

import { cached, getJson, logFailure } from './http.js';
import { AREA, BadRequest } from './validate.js';

async function searchPhoton(text) {
  const params = new URLSearchParams({
    q: text,
    lat: 42.355,
    lon: -71.065,
    limit: 8,
    lang: 'en',
    bbox: [AREA.west, AREA.south, AREA.east, AREA.north].join(','),
  });
  const result = await getJson(`https://photon.komoot.io/api/?${params}`);
  return result.features.map(({ properties: p, geometry }) => {
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const town = p.city ?? p.town ?? p.village ?? p.county;
    return {
      name: p.name || street,
      detail: [p.name ? street : '', town].filter(Boolean).join(', '),
      street: p.street ?? (p.type === 'street' ? p.name : ''),
      town: town ?? '',
      houseNumber: p.housenumber,
      lat: geometry.coordinates[1],
      lon: geometry.coordinates[0],
    };
  });
}

async function searchCensus(text) {
  const params = new URLSearchParams({
    address: /\bMA\b|massachusetts/i.test(text) ? text : `${text}, MA`,
    benchmark: 'Public_AR_Current',
    format: 'json',
  });
  const result = await getJson(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${params}`);
  return result.result.addressMatches.map((match) => {
    const [street, ...rest] = match.matchedAddress.split(', ');
    return {
      name: street,
      detail: rest.join(', '),
      street: street.replace(/^\S*\d\S*\s+/, ''), // These always start with a house number.
      town: rest[0] ?? '',
      lat: match.coordinates.y,
      lon: match.coordinates.x,
    };
  });
}

// The reverse: turns coordinates from the browser into the closest street and town.
export async function describeLocation({ lat, lon }) {
  let street = '';
  let town = '';
  try {
    const params = new URLSearchParams({ lat, lon, limit: 5, lang: 'en' });
    const { features } = await getJson(`https://photon.komoot.io/reverse?${params}`);
    const found = features.map((feature) => feature.properties);
    const nearest = found.find((p) => p.street) ?? found.find((p) => p.type === 'street') ?? found[0];
    street = nearest?.street ?? (nearest?.type === 'street' ? nearest.name : '');
    town = nearest?.city ?? nearest?.town ?? nearest?.village ?? '';
  } catch (error) {
    logFailure('street lookup', error);
    // These are only a label. Stations and trips use the coordinates.
  }
  return { street, town, lat, lon };
}

export async function searchPlaces(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (text.length < 3 || text.length > 200) throw new BadRequest('Type at least 3 characters');

  return cached(`search:${text.toLowerCase()}`, 300, async () => {
    // "45 Elm St", "5-7 Main St" and "221B Baker St" start with a house number.
    const [, houseNumber, rest] = text.match(/^(\d+(?:-\d+)?[a-z]?)\s+(\S.*)$/i) ?? [];
    // Right number, and on the street that was typed rather than another one nearby.
    const isAddress = (place) => Boolean(houseNumber) && place.houseNumber?.toLowerCase() === houseNumber.toLowerCase()
      && place.street && rest.toLowerCase().includes(place.street.toLowerCase().split(' ')[0]);

    let problem;
    let places = await searchPhoton(text).catch((error) => { problem = error; return []; });
    if (houseNumber && !places.some(isAddress)) {
      // For a range like "5-7", the Census wants just the first number.
      const single = text.replace(/^(\d+)-\d+/, '$1');
      const found = await searchCensus(single).catch((error) => { logFailure('census search', error); return []; });
      places = [...found, ...places];
    }
    if (problem && places.length === 0) throw problem;

    // For a typed street address, list the address itself before businesses located there.
    const isPlain = (place) => isAddress(place) && place.name.toLowerCase().startsWith(`${houseNumber.toLowerCase()} `);
    places = [...places.filter(isPlain), ...places.filter((place) => !isPlain(place))];

    const unique = new Map();
    for (const { houseNumber: _, ...place } of places) {
      const { name, detail } = place;
      const key = `${name}|${detail}`.toLowerCase();
      if (name && !unique.has(key)) unique.set(key, place);
    }
    return [...unique.values()].slice(0, 5);
  });
}
