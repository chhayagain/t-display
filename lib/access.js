// The invite code. Visitors enter it once, then a signed cookie keeps that device signed in.
//
// Settings, in .env or your host's private settings:
//   INVITE_CODE   the code you share. Changing it signs everyone out.
//   SESSION_DAYS  how long a device stays signed in after it was last used (90 if left out).

import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

const COOKIE = 't_session';
const SHORTEST_CODE = 12;
const clean = (code) => String(code ?? '').trim().toLowerCase(); // Phones like to capitalize.

const CODE = clean(process.env.INVITE_CODE);
const DAYS = Number(process.env.SESSION_DAYS) > 0 ? Number(process.env.SESSION_DAYS) : 90;

// The signing key comes from the code, so a new code makes every old cookie invalid.
const KEY = CODE ? scryptSync(CODE, 't-display session', 32) : null;

export const isLocked = Boolean(CODE);

// A site on the public internet must have a code that is hard to guess.
export function codeProblem() {
  if (!CODE) return 'INVITE_CODE is not set';
  if (CODE.length < SHORTEST_CODE) return `INVITE_CODE must be at least ${SHORTEST_CODE} characters`;
  return null;
}

// Compares in constant time, so response times give no hints about the code.
function same(a, b) {
  const hash = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
}

const sign = (expires) => createHmac('sha256', KEY).update(String(expires)).digest('base64url');

export const isCorrectCode = (code) => typeof code === 'string' && same(clean(code), CODE);

export function sessionCookie(secure) {
  const seconds = Math.round(DAYS * 24 * 60 * 60);
  const expires = Date.now() + seconds * 1000;
  // HttpOnly keeps scripts from reading it. Secure keeps it off unencrypted connections.
  return `${COOKIE}=${expires}.${sign(expires)}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

// When this device's sign-in runs out, or 0 if it isn't signed in.
function sessionEnd(req) {
  const cookies = (req.headers.cookie ?? '').split(';').map((part) => part.trim());
  const value = cookies.find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [expires, signature] = (value ?? '').split('.');
  const valid = Boolean(signature) && Number(expires) > Date.now() && same(signature, sign(expires));
  return valid ? Number(expires) : 0;
}

export const isSignedIn = (req) => !isLocked || sessionEnd(req) > 0;

// A device in regular use gets more time, so a wall screen never suddenly asks for the code.
export const shouldRenew = (req) => isLocked && sessionEnd(req) - Date.now() < DAYS * 0.9 * 24 * 60 * 60 * 1000;
