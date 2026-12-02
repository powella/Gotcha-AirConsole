// Shared configuration for Gotcha! The Card & Marble Game.

export const MARBLES = 4; // marbles per player
// Four private home-row holes. A marble is home once it parks in one, and a
// player is home once all four holes hold one marble each.
export const HOME_HOLES = 4;
// Every player owns an equal 18 hole stretch of the perimeter: 72 holes with
// four players, 108 with six. Eighteen holes keeps the big cards (K, Q, J) from
// lapping a player's section too quickly.
export const TRACK_HOLES_PER_PLAYER = 18;
export const TRACK_LENGTHS = { 4: 72, 6: 108 };
export const HAND_CYCLE_4P = [6, 6, 5]; // 4 player dealing cadence per dealer
export const HAND_SIZE_6P = 6; // 6 player dealing cadence is always 6

export function trackLengthFor(count) {
  return TRACK_LENGTHS[count] || TRACK_LENGTHS[4];
}

export function handSizeFor(count, cycle) {
  if (count === 6) return HAND_SIZE_6P;
  return HAND_CYCLE_4P[((cycle % HAND_CYCLE_4P.length) + HAND_CYCLE_4P.length) % HAND_CYCLE_4P.length];
}

// Partners sit opposite each other: even seats vs odd seats.
export function teamOf(seat) {
  return seat % 2;
}

export function startIndexOf(seat, count, trackLength) {
  return Math.round((seat * trackLength) / count) % trackLength;
}

export function goalP(trackLength) {
  return trackLength + HOME_HOLES - 1;
}
