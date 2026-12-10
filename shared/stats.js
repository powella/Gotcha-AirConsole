// Per-player career numbers, kept in AirConsole's persistent data.
//
// The saved copy is public: any device can read it, and any device can write
// whatever it likes over it. So nothing here trusts the saved value - not that
// it is an object, not that a field is a number, and not that the number is in
// range. sanitizeStats() rebuilds a clean record from whatever it is given, and
// every place that reads a stat goes through it.

export const STATS_KEY = 'gotcha.stats';
export const STATS_VERSION = 1;
// Far above any real table, but low enough that a forged 1e300 cannot break the
// counters that are added to later.
const MAX = 1000000;

const COUNTERS = ['games', 'wins', 'hands', 'handsWon', 'streak', 'bestStreak', 'throwIns', 'mercy'];

// One count, or zero. Strings, fractions, negatives, NaN and Infinity all
// become zero instead of leaking into arithmetic.
function count(value) {
  const n = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX, Math.floor(n));
}

// A timestamp is bigger than the counter cap, so it gets its own guard.
function stamp(value) {
  const n = typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function emptyStats() {
  const stats = { v: STATS_VERSION };
  for (const key of COUNTERS) stats[key] = 0;
  stats.lastPlayed = 0;
  return stats;
}

// A record that is safe to show and safe to add to.
export function sanitizeStats(raw) {
  const stats = emptyStats();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return stats;
  for (const key of COUNTERS) stats[key] = count(raw[key]);
  stats.lastPlayed = stamp(raw.lastPlayed);
  // The numbers have to agree with each other: no more wins than games, no
  // streak longer than the games played, and no best streak under the current
  // one. A hand won is still a hand played.
  stats.wins = Math.min(stats.wins, stats.games);
  stats.streak = Math.min(stats.streak, stats.games);
  stats.bestStreak = Math.min(MAX, Math.max(stats.bestStreak, stats.streak));
  stats.handsWon = Math.min(stats.handsWon, stats.hands);
  return stats;
}

// What one finished game means for one seat. Kept here so the screen and the
// tests read the same numbers out of the same game state.
export function resultForGame(game, seat) {
  if (!game || !Array.isArray(game.players)) return null;
  const player = game.players[seat];
  if (!player) return null;
  return {
    won:
      game.winnerTeam !== null &&
      game.winnerTeam !== undefined &&
      player.team === game.winnerTeam,
    hands: game.handNumber,
    handsWon: player.finished ? 1 : 0,
    throwIns: player.throwIns,
    mercy: player.mercyEarned,
  };
}

// One finished game: played, maybe won, plus the numbers that came out of it.
// Returns a new record; the record passed in is not changed.
export function recordGame(previous, result, now) {
  const stats = sanitizeStats(previous);
  const from = result && typeof result === 'object' ? result : {};
  const hands = count(from.hands);
  stats.games = Math.min(MAX, stats.games + 1);
  stats.hands = Math.min(MAX, stats.hands + hands);
  stats.handsWon = Math.min(MAX, stats.handsWon + Math.min(count(from.handsWon), hands));
  stats.throwIns = Math.min(MAX, stats.throwIns + count(from.throwIns));
  stats.mercy = Math.min(MAX, stats.mercy + count(from.mercy));
  if (from.won === true) {
    stats.wins = Math.min(MAX, stats.wins + 1);
    stats.streak = Math.min(MAX, stats.streak + 1);
    if (stats.streak > stats.bestStreak) stats.bestStreak = stats.streak;
  } else {
    stats.streak = 0;
  }
  stats.handsWon = Math.min(stats.handsWon, stats.hands);
  stats.lastPlayed = stamp(now);
  return stats;
}
