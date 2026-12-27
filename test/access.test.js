// Starts the real server on a spare port, as if it were hosted, with a throwaway code.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CODE = 'throwaway-test-code';
const SERVER = fileURLToPath(new URL('../server.js', import.meta.url));
let port;
let server;

const start = (env) => spawn(process.execPath, [SERVER], { env: { ...process.env, NODE_ENV: 'production', ...env } });

async function sparePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port: found } = probe.address();
  probe.close();
  return found;
}

const https = (visitor, more = {}) => ({ 'x-forwarded-proto': 'https', 'x-forwarded-for': visitor, 'Content-Type': 'application/json', ...more });
const ask = (path, options = {}) => fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual', ...options });
const signIn = (code, visitor) => ask('/api/login', { method: 'POST', headers: https(visitor), body: JSON.stringify({ code }) });

before(async () => {
  port = await sparePort();
  server = start({ PORT: port, INVITE_CODE: CODE, SESSION_DAYS: '90' });
  await once(server.stdout, 'data');
});
after(() => server.kill());

test('everything but the code page is locked', async () => {
  const front = await (await ask('/', { headers: https('1.0.0.1') })).text();
  assert.match(front, /Invite code/);
  for (const path of ['/index.html', '/js/main.js', '/api/network', '/..%2f.env', '/.env']) {
    assert.equal((await ask(path, { headers: https('1.0.0.1') })).status, 401, path);
  }
});

test('the right code gives a secure cookie, and altered cookies are refused', async () => {
  const response = await signIn(` ${CODE.toUpperCase()} `, '1.0.0.2');
  const cookie = response.headers.get('set-cookie');
  assert.equal(response.status, 200);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(cookie.includes(flag), flag);

  const value = cookie.split(';')[0];
  const page = (sent) => ask('/js/main.js', { headers: https('1.0.0.2', { cookie: sent }) });
  assert.equal((await page(value)).status, 200);
  assert.equal((await page(value.replace('=', '=9'))).status, 401);
});

test('a device in regular use stays signed in, without a new cookie every time', async () => {
  const day = 24 * 60 * 60 * 1000;
  const key = scryptSync(CODE, 't-display session', 32);
  const cookieFor = (days) => {
    const expires = Date.now() + days * day;
    return `t_session=${expires}.${createHmac('sha256', key).update(String(expires)).digest('base64url')}`;
  };
  const use = (days) => ask('/api/nothing', { headers: https('1.0.0.5', { cookie: cookieFor(days) }) });
  const board = (days) => ask('/api/board', { method: 'POST', body: '{', headers: https('1.0.0.5', { cookie: cookieFor(days) }) });
  assert.equal((await use(-1)).status, 401);
  assert.match((await board(10)).headers.get('set-cookie'), /Max-Age=7776000/);
  assert.equal((await board(89)).headers.get('set-cookie'), null);
});

test('many guesses sent at the same moment still hit the limit', async () => {
  const body = JSON.stringify({ code: 'wrong' });
  // Send every request's headers first and hold the bodies back, then release them together.
  const guesses = Array.from({ length: 40 }, () =>
    request({ port, host: '127.0.0.1', path: '/api/login', method: 'POST', headers: { ...https('1.0.0.3'), 'Content-Length': body.length } }));
  const answers = guesses.map((guess) => once(guess, 'response').then(([response]) => { response.resume(); return response.statusCode; }));
  guesses.forEach((guess) => guess.flushHeaders());
  await new Promise((resolve) => setTimeout(resolve, 300));
  guesses.forEach((guess) => guess.end(body));

  const statuses = await Promise.all(answers);
  assert.equal(statuses.filter((status) => status === 401).length, 5);
  assert.equal(statuses.filter((status) => status === 429).length, 35);
  assert.equal((await signIn(CODE, '1.0.0.4')).status, 200, 'other visitors can still sign in');
});

test('http is sent to https, and codes are never accepted over http', async () => {
  const page = await ask('/');
  assert.equal(page.status, 301);
  assert.match(page.headers.get('location'), /^https:/);
  const post = await ask('/api/login', { method: 'POST', body: JSON.stringify({ code: CODE }) });
  assert.equal(post.status, 403);
});

test('a hosted server refuses to start without a strong code', async () => {
  for (const code of ['', 'short']) {
    const [exitCode] = await once(start({ PORT: await sparePort(), INVITE_CODE: code }), 'exit');
    assert.equal(exitCode, 1);
  }
});
