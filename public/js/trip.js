// Trip suggestions from the current place (Home or Work) to a destination.

import { badge, clockTime, h, minutesUntil } from './ui.js';

function renderLeg(leg) {
  if (leg.type === 'walk') return h('li', { class: 'leg' }, h('span', { class: 'leg-walk' }, `Walk ${leg.minutes} min`));
  return h('li', { class: 'leg' },
    badge(leg.name, leg.color, leg.text),
    h('span', {},
      leg.headsign && `toward ${leg.headsign}. `,
      `Board at ${leg.from} at ${clockTime(leg.departs)}, get off at ${leg.to}.`,
      !leg.live && h('span', { class: 'scheduled' }, ' Scheduled time')));
}

// True when the first ride really beats walking the whole way.
export const rideBeatsWalk = (ride, walkMinutes, now = Date.now()) =>
  !walkMinutes || new Date(ride.arrive) < now + walkMinutes * 60_000;

function renderOption(option, isFirst) {
  const wait = minutesUntil(option.leave);
  return h('li', { class: 'trip' },
    h('div', { class: 'trip-head' },
      h('div', { class: wait < 1 ? 'trip-leave urgent' : 'trip-leave' },
        wait < 1 ? 'Leave now' : `Leave in ${wait} min`),
      h('div', { class: 'trip-arrive' },
        `Arrive ${clockTime(option.arrive)}`,
        h('span', {}, `${option.minutes} min${isFirst ? ', gets there first' : ''}`))),
    h('ol', { class: 'legs' }, option.legs.map(renderLeg)));
}

export function renderTrip(root, { from, favorites, trip, onClose, onToggleFavorite }) {
  const { destination, result, error } = trip;
  const isFavorite = favorites.some((f) => f.lat === destination.lat && f.lon === destination.lon);
  // Hide options you have already missed.
  const rides = (result?.rides ?? []).filter((option) => minutesUntil(option.leave) >= -1);

  const walkWins = result?.walkMinutes && !(rides[0] && rideBeatsWalk(rides[0], result.walkMinutes));

  let body;
  if (error && !result) body = h('p', { class: 'empty' }, `${error}. Try again in a moment.`);
  else if (!result) body = h('p', { class: 'empty' }, 'Finding the best way there…');
  else {
    body = [
      error && h('p', { class: 'empty', role: 'status' }, 'Can’t refresh this trip. Times may be out of date.'),
      result.walkMinutes && h('p', { class: 'walk-option' },
        walkWins ? `Walking is fastest: ${result.walkMinutes} min.` : `You could also walk: ${result.walkMinutes} min.`),
      rides.length
        ? h('ul', { class: 'trips' }, rides.map((option, i) => renderOption(option, i === 0 && !walkWins)))
        : !result.walkMinutes && !error && h('p', { class: 'empty' }, 'No trains or buses found for this trip right now.'),
    ];
  }

  root.className = 'content';
  root.replaceChildren(...[
    h('div', { class: 'trip-title' },
      h('h2', {}, `To ${destination.name} `, h('span', { class: 'walk' }, `from ${from}`)),
      // Home and Work already have their own button.
      !destination.isPlace && h('button', { type: 'button', class: 'quiet', onclick: onToggleFavorite },
        isFavorite ? 'Remove favorite' : 'Save as favorite'),
      h('button', { type: 'button', class: 'primary', onclick: onClose }, 'Back to departures')),
    body,
  ].flat().filter(Boolean));
}
