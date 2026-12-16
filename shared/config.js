// Shared configuration for Gotcha! The Card & Marble Game.

export const MARBLES = 4; // marbles per player
// Four private home-row holes. A marble is home once it parks in one, and a
// player is home once all four holes hold one marble each.
export const HOME_HOLES = 4;
// Every player owns an equal stretch of the perimeter: sixteen holes a seat, so
// 64 with four players and 96 with six. Sixteen is the stretch the cards were
// built for: a marble that backs up 4 sits twelve holes in front of the next
// seat's start, so that player's Q lands on it exactly, and no card (K, Q, J)
// laps a section in one play.
export const TRACK_LENGTHS = { 4: 64, 6: 96 };
// The four-player dealing cadence. Every third hand is the five-card one; the
// dealer stays put for the whole deck, so the cadence repeats within a deal.
export const HAND_CYCLE_4P = [6, 6, 5];
export const HAND_SIZE_6P = 6; // 6 player dealing cadence is always 6
// The mercy rule: this many throw-ins in a row (one per hand) and the player is
// out of the game on the next hand, whatever the cards are.
export const MERCY_THROW_INS = 2;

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

// A seat owns a colour, so a team is never just "Team 1": it is the colours of
// the seats that play it. Seats 0/2/4 (red, green, purple) sit opposite
// 1/3/5 (blue, yellow, orange).
export const PLAYER_COLORS = ['#ff5d5d', '#49a7ff', '#39d98a', '#ffe93f', '#b07bff', '#f4621f'];
export const COLOR_NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange'];

// A colour index, clamped into the palette. Every colour on the board is a seat,
// so this is only ever used to keep a stray number inside the array.
export function colorIndexFor(seat) {
  const n = PLAYER_COLORS.length;
  const value = Number(seat);
  const i = Number.isFinite(value) ? Math.trunc(value) : 0;
  return ((i % n) + n) % n;
}

export function colorFor(seat) {
  return PLAYER_COLORS[colorIndexFor(seat)];
}

// The seats on a team, in seat order, so a four-player team reads red/green and
// a six-player one red/green/purple.
export function teamSeats(team, count) {
  const size = count === 6 ? 6 : 4;
  const seats = [];
  for (let seat = team; seat < size; seat += 2) seats.push(seat);
  return seats;
}

// The colours a team plays, in seat order. A seat's colour is the seat itself,
// because the lobby hands out positions: pick red and you stand in red.
export function teamColors(team, count) {
  return teamSeats(team, count).map((seat) => PLAYER_COLORS[seat]);
}

// "Red & Green", or "Red, Green & Purple" at a six-player table, named after
// the colours those seats play.
export function teamName(team, count) {
  if (team !== 0 && team !== 1) return 'No team';
  const names = teamSeats(team, count).map((seat) => COLOR_NAMES[seat]);
  if (names.length <= 1) return names[0];
  return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

// The team's identity as a CSS gradient: the partners' colours run into each
// other, so a pair is visible as both seats rather than one averaged shade.
export function teamGradient(team, count, angle = '100deg') {
  return `linear-gradient(${angle}, ${teamColors(team, count).join(', ')})`;
}

// The music beds the master can choose between. The screen owns how each one
// sounds; the names and the one-line description live here, because the name on
// the phone has to be the name of the track the TV is playing.
export const MUSIC_VIBES = [
  { id: 'calm', label: 'Calm', blurb: 'Soft & ambient' },
  { id: 'energetic', label: 'Energetic', blurb: 'Upbeat synthwave' },
  { id: 'caffeine', label: 'Caffeine', blurb: 'Frantic chiptune' },
  { id: 'cool', label: 'Cool', blurb: 'Liquid funk' },
];

export function startIndexOf(seat, count, trackLength) {
  return Math.round((seat * trackLength) / count) % trackLength;
}

export function goalP(trackLength) {
  return trackLength + HOME_HOLES - 1;
}
