// Straight-line distance in meters. Accurate enough at city scale.
export function distance(a, b) {
  const metersPerDegree = 111_320;
  const x = (a.lon - b.lon) * metersPerDegree * Math.cos((a.lat * Math.PI) / 180);
  const y = (a.lat - b.lat) * metersPerDegree;
  return Math.hypot(x, y);
}

// Minutes on foot when there is no real route to go by: streets add about 30%.
export const estimateWalk = (meters) => Math.max(1, Math.ceil((meters * 1.3) / 75));
