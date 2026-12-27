// Says which app is asking, and nothing about who runs it. Contact details go only to the trip
// planner (see trips.js), so they never travel next to a typed address.
const USER_AGENT = 't-display/0.1';

// An outside service is down, slow or refusing. Not a bug in this app.
export class UpstreamError extends Error {}

export async function getJson(url, headers = {}, timeout = 10_000) {
  // Only the host goes in error messages, because the full URL can contain a location.
  const { host } = new URL(url);
  let response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, ...headers },
      signal: AbortSignal.timeout(timeout),
    });
    if (response.ok) return await response.json();
  } catch (error) {
    throw new UpstreamError(`${host}: ${error.cause?.code ?? error.name}`);
  }
  throw new UpstreamError(`${host} answered ${response.status}`);
}

// A small in-memory cache, so several screens (or quick refreshes) share one request.
// It disappears when the server stops.
const cache = new Map();

function removeExpired() {
  const now = Date.now();
  for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key);
}
// Typed addresses are cached for a few minutes, so don't let them linger on a quiet server.
setInterval(removeExpired, 60_000).unref();

export function cached(key, seconds, load) {
  removeExpired();
  const hit = cache.get(key);
  if (hit) return hit.promise;

  const promise = load();
  cache.set(key, { promise, expires: Date.now() + seconds * 1000 });
  promise.catch(() => { // Never remember a failure.
    if (cache.get(key)?.promise === promise) cache.delete(key);
  });
  return promise;
}

// For things that should never hold up the trains. If a fresh answer takes too long or fails,
// use the last good one (or the backup). The slow request carries on, ready for next time.
const MAX_KEPT = 300;
const kept = new Map();

export function withBackup(key, seconds, load, { wait = 1500, backup } = {}) {
  const fresh = cached(key, seconds, async () => {
    const value = await load();
    kept.delete(key);
    kept.set(key, value);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
    return value;
  });
  fresh.catch((error) => logFailure(key.split(':')[0], error));

  const spare = kept.has(key) ? kept.get(key) : backup;
  if (spare === undefined) return fresh; // Nothing to fall back on, so it has to wait.
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, wait, spare); });
  return Promise.race([fresh, late]).catch(() => spare).finally(() => clearTimeout(timer));
}

// One line a minute for each kind of failure. Never include stations or locations in the label.
const lastLogged = new Map();
export function logFailure(label, error) {
  if (Date.now() - (lastLogged.get(label) ?? 0) < 60_000) return;
  lastLogged.set(label, Date.now());
  // A bug in this app needs the full trail. An outside service being down doesn't.
  console.error(`${label} failed: ${error instanceof UpstreamError ? error.message : error.stack}`);
}
