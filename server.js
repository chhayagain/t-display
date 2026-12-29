// The backend. It does three jobs:
//   1. Asks for the invite code before showing anything.
//   2. Sends the web page files in /public to the browser.
//   3. Answers /api/... requests by asking the MBTA, weather and map services.
//
// It never writes anything to disk and never logs addresses or stations.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { codeProblem, isCorrectCode, isLocked, isSignedIn, sessionCookie, shouldRenew } from './lib/access.js';
import { findNearbyBikes } from './lib/bikes.js';
import { logFailure } from './lib/http.js';
import { TooMany, checkCodeAttempts, checkRequest, countWrongCode } from './lib/limits.js';
import { findNearbyBuses, findNearbyStations, getBoard, getNetwork } from './lib/mbta.js';
import { describeLocation, searchPlaces } from './lib/places.js';
import { planTrip } from './lib/trips.js';
import { getWeather } from './lib/weather.js';
import { BadRequest, readPoint } from './lib/validate.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const ON_WIFI = process.argv.includes('--wifi');
// True on Heroku and most other hosts. Turns on https-only and requires an invite code.
const HOSTED = process.env.NODE_ENV === 'production' || Boolean(process.env.DYNO);
// On your own server, LISTEN_ON=127.0.0.1 makes sure visitors can only come in through https.
const HOST = process.env.LISTEN_ON || (HOSTED || ON_WIFI ? '0.0.0.0' : '127.0.0.1');

const FILE_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

// The only files a visitor can load before entering the code.
const OPEN_FILES = new Set([
  '/style.css', '/js/login.js', '/icon.svg', '/manifest.webmanifest', '/logos/boston.svg',
  '/icon-180.png', '/icon-512.png',
]);

// Anything about a location uses POST. That keeps it out of URLs, which hosts often log.
const API = {
  'GET /api/network': () => getNetwork(),
  'POST /api/board': (body) => getBoard(body.stations, { elevators: body.elevators === true }),
  'POST /api/search': (body) => searchPlaces(body.text),
  'POST /api/locate': (body) => describeLocation(readPoint(body)),
  'POST /api/nearby': (body) => findNearbyStations(readPoint(body)),
  'POST /api/buses': (body) => findNearbyBuses(readPoint(body)),
  'POST /api/bikes': (body) => findNearbyBikes(readPoint(body)),
  'POST /api/weather': (body) => getWeather(readPoint(body)),
  'POST /api/trip': (body) => planTrip(readPoint(body.from), readPoint(body.to), body.inMinutes),
};

// Hosts put the visitor's real address last in this header. Earlier entries can be faked.
function visitorOf(req) {
  const forwarded = HOSTED ? req.headers['x-forwarded-for']?.split(',').at(-1).trim() : null;
  return forwarded || req.socket.remoteAddress;
}

async function readBody(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000) throw new BadRequest('Request is too large');
  }
  try {
    const body = JSON.parse(text || '{}');
    if (body && typeof body === 'object') return body;
  } catch {
    // Falls through to the error below.
  }
  throw new BadRequest('Request must be a JSON object');
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function signIn(req, res) {
  const visitor = visitorOf(req);
  const { code } = await readBody(req);
  // Nothing may wait between this check and the count below. Otherwise many guesses sent at
  // the same moment would all pass the check before any of them was counted.
  checkCodeAttempts(visitor);
  if (isLocked && !isCorrectCode(code)) {
    countWrongCode(visitor);
    return sendJson(res, 401, { error: 'That code isn’t right' });
  }
  if (isLocked) res.setHeader('Set-Cookie', sessionCookie(HOSTED));
  sendJson(res, 200, { ok: true });
}

async function handleApi(req, res, path) {
  try {
    const route = `${req.method} ${path}`;
    if (route === 'POST /api/login') return await signIn(req, res);
    if (!isSignedIn(req)) return sendJson(res, 401, { error: 'Enter the invite code first' });

    const handler = API[route];
    if (!handler) return sendJson(res, 404, { error: 'Not found' });
    checkRequest(visitorOf(req), path);
    if (shouldRenew(req)) res.setHeader('Set-Cookie', sessionCookie(HOSTED));
    const body = req.method === 'POST' ? await readBody(req) : {};
    sendJson(res, 200, await handler(body));
  } catch (error) {
    if (error instanceof BadRequest) return sendJson(res, 400, { error: error.message });
    if (error instanceof TooMany) return sendJson(res, 429, { error: error.message });
    logFailure(path, error);
    sendJson(res, 502, { error: 'That service is not responding right now' });
  }
}

async function handleFile(req, res, urlPath) {
  if (!['GET', 'HEAD'].includes(req.method)) return sendJson(res, 405, { error: 'Not allowed' });

  let page = urlPath === '/' ? '/index.html' : urlPath;
  if (!isSignedIn(req) && !OPEN_FILES.has(page)) {
    if (urlPath !== '/') return sendJson(res, 401, { error: 'Enter the invite code first' });
    page = '/login.html';
  }

  let path;
  try {
    path = normalize(join(PUBLIC_DIR, decodeURIComponent(page)));
  } catch {
    return sendJson(res, 400, { error: 'Bad path' });
  }
  // Stops requests like /../.env from escaping the public folder.
  if (!path.startsWith(PUBLIC_DIR + sep)) return sendJson(res, 404, { error: 'Not found' });
  try {
    const file = await readFile(path);
    res.writeHead(200, {
      'Content-Type': FILE_TYPES[extname(path)] ?? 'application/octet-stream',
      // "/" is either the app or the code page, so never keep an old copy of it.
      'Cache-Control': urlPath === '/' ? 'no-store' : 'no-cache',
    });
    res.end(file);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

const server = createServer((req, res) => {
  // Only let the page run its own scripts and talk to this server.
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex'); // Keep it out of search engines.

  if (HOSTED) {
    // The host handles encryption and tells us here how the visitor connected.
    if (req.headers['x-forwarded-proto'] !== 'https') {
      if (req.method !== 'GET') return sendJson(res, 403, { error: 'Use https' });
      res.writeHead(301, { Location: `https://${req.headers.host}${req.url}` });
      return res.end();
    }
    // Tells browsers to use only https for this site for the next year.
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }

  let path;
  try {
    path = new URL(req.url, 'http://localhost').pathname;
  } catch {
    return sendJson(res, 400, { error: 'Bad path' });
  }
  if (path.startsWith('/api/')) return handleApi(req, res, path);
  return handleFile(req, res, path);
});

// Heroku keeps idle connections open for 90 seconds. Closing them sooner causes random errors.
server.keepAliveTimeout = 95_000;

server.on('error', (error) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`Port ${PORT} is already in use. Close the other program or set PORT in .env.`);
  process.exit(1);
});

if (HOSTED && codeProblem()) {
  console.error(`Not starting: ${codeProblem()}. Add it to your host's private settings.`);
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log(`T display is running at http://localhost:${PORT}`);
  console.log(isLocked ? 'Invite code: on' : 'Invite code: off. Set INVITE_CODE in .env to turn it on.');
  if (!ON_WIFI) return;
  for (const address of Object.values(networkInterfaces()).flat()) {
    if (address.family === 'IPv4' && !address.internal) {
      console.log(`On other devices, try    http://${address.address}:${PORT}`);
    }
  }
});
