// Live Bluebikes counts from their public feed: https://bluebikes.com/system-data
// The feed covers every dock at once, so your location never leaves this server.

import { distance, estimateWalk } from './distance.js';
import { cached, getJson, withBackup } from './http.js';

const FEED = 'https://gbfs.bluebikes.com/gbfs/en';
const FARTHEST = 800; // Meters. Past that, it's not really "nearby".

export async function findNearbyBikes(point) {
  const [docks, counts] = await Promise.all([
    withBackup('bike docks', 24 * 60 * 60, async () => (await getJson(`${FEED}/station_information.json`)).data.stations),
    cached('bike counts', 55, async () => {
      const { data } = await getJson(`${FEED}/station_status.json`);
      return new Map(data.stations.map((dock) => [dock.station_id, dock]));
    }),
  ]);
  return docks
    .map((dock) => ({ name: dock.name, meters: distance(point, dock), now: counts.get(dock.station_id) }))
    .filter(({ meters, now }) => meters <= FARTHEST && now?.is_installed && now.is_renting)
    .sort((a, b) => a.meters - b.meters)
    .slice(0, 2)
    .map(({ name, meters, now }) => ({
      name,
      bikes: now.num_bikes_available,
      electric: now.num_ebikes_available ?? 0,
      walkMinutes: estimateWalk(meters),
    }));
}
