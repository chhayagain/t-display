// Finds where this device is. Used by setup and by Near me.

import { approximate, roundLocation } from './store.js';
import { api } from './ui.js';

const ROUGH_METERS = 300; // Past this, the detected street could be blocks away.

// Browsers only share location with secure pages: https, or localhost on this computer.
export const canLocate = globalThis.isSecureContext && 'geolocation' in navigator;

// Returns { address, isRough }. The position is rounded before it is sent, so your exact one
// never leaves this device.
export async function whereAmI() {
  const { coords } = await new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000,
    });
  });
  const found = await api('/api/locate', { lat: roundLocation(coords.latitude), lon: roundLocation(coords.longitude) });
  return { address: approximate(found), isRough: coords.accuracy > ROUGH_METERS };
}

const PROBLEMS = {
  1: 'Location is blocked for this page. Allow it in your browser, or type your address.',
  2: 'Your device couldn’t find its location. Type your address instead.',
  3: 'Finding your location took too long. Try again, or type your address.',
};
export const locationProblem = (error) => PROBLEMS[error.code] ?? `${error.message}. Type your address instead.`;
