// Request limits. They stop code guessing and keep one visitor from using up the free services.

export class TooMany extends Error {}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// Counts uses per key in fixed time windows. Kept in memory only.
function counter(limit, windowMs) {
  const windows = new Map();
  const current = (key) => {
    const now = Date.now();
    for (const [k, w] of windows) if (w.ends <= now) windows.delete(k);
    return windows.get(key);
  };
  return {
    isFull: (key) => (current(key)?.count ?? 0) >= limit,
    add(key) {
      const window = current(key) ?? { count: 0, ends: Date.now() + windowMs };
      window.count += 1;
      windows.set(key, window);
    },
  };
}

const wrongCodes = counter(5, 15 * MINUTE); //      Per visitor.
// Everyone together, in case guesses come from many places. Kept higher on purpose: a low number
// would let a stranger lock everyone out just by typing wrong codes.
const allWrongCodes = counter(100, 15 * MINUTE);
const requests = counter(120, MINUTE); //           Per visitor. One screen uses about 5.
const lookups = counter(40, MINUTE); //             Per visitor: address searches and trips.
const trips = counter(700, DAY); //                 Everyone together. Transitous asks for under about 720.

export function checkCodeAttempts(visitor) {
  if (wrongCodes.isFull(visitor) || allWrongCodes.isFull('all')) {
    throw new TooMany('Too many wrong codes. Try again in 15 minutes');
  }
}

export function countWrongCode(visitor) {
  wrongCodes.add(visitor);
  allWrongCodes.add('all');
}

export function checkRequest(visitor, path) {
  const isLookup = ['/api/search', '/api/locate', '/api/nearby', '/api/buses', '/api/trip'].includes(path);
  if (requests.isFull(visitor) || (isLookup && lookups.isFull(visitor))) {
    throw new TooMany('Too many requests. Wait a minute');
  }
  requests.add(visitor);
  if (isLookup) lookups.add(visitor);
}

// Called only when a trip really goes out to the planner, not when it comes from the cache.
export function countTrip() {
  if (trips.isFull('all')) throw new TooMany('The free trip planner has reached its daily limit');
  trips.add('all');
}
