export class BadRequest extends Error {}

// Roughly eastern Massachusetts and Rhode Island, where MBTA service runs.
export const AREA = { west: -72.0, south: 41.4, east: -70.4, north: 43.0 };

export function readPoint(value) {
  const lat = value?.lat;
  const lon = value?.lon;
  const inArea =
    Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= AREA.south && lat <= AREA.north && lon >= AREA.west && lon <= AREA.east;
  if (!inArea) throw new BadRequest('Location must be in the Boston area');
  return { lat, lon };
}
