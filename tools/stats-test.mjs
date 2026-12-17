// Checks the saved-stats rules without a browser: the four player stories Drew
// asked about (first time, returning, leave and rejoin, two in one game) and a
// set of tampered or wrong-typed values that must never crash a phone or the TV.
//
//   node tools/stats-test.mjs

import assert from 'node:assert/strict';
import { STATS_KEY, emptyStats, sanitizeStats, recordGame, resultForGame } from '../shared/stats.js';
import {
  createGame,
  dealHand,
  finishDealing,
  tossHand,
  playOption,
  chooseAssist,
  personalView,
  controlSeatOf,
} from '../shared/engine.js';
import { findSplitAlloc } from '../shared/rules.js';
import { teamCountFor } from '../shared/config.js';

let passed = 0;

function check(name, run) {
  run();
  passed += 1;
  console.log('ok   ' + name);
}

const T = 1700000000000;
const zeros = emptyStats();

check('the key is a plain string and a fresh record is all zeros', () => {
  assert.equal(typeof STATS_KEY, 'string');
  assert.ok(STATS_KEY.length > 0);
  for (const key of ['games', 'wins', 'hands', 'handsWon', 'streak', 'bestStreak', 'throwIns', 'mercy', 'lastPlayed']) {
    assert.equal(zeros[key], 0, key);
  }
});

check('first-time player: nothing saved reads as zeros, then one game counted', () => {
  const loaded = sanitizeStats(undefined);
  assert.deepEqual(loaded, zeros);
  const after = recordGame(loaded, { won: false, hands: 5, handsWon: 0, throwIns: 2, mercy: 0 }, T);
  assert.equal(after.games, 1);
  assert.equal(after.wins, 0);
  assert.equal(after.hands, 5);
  assert.equal(after.handsWon, 0);
  assert.equal(after.streak, 0);
  assert.equal(after.bestStreak, 0);
  assert.equal(after.throwIns, 2);
  assert.equal(after.mercy, 0);
  assert.equal(after.lastPlayed, T);
});

check('first-time player who wins starts a streak at one', () => {
  const after = recordGame(undefined, { won: true, hands: 4, handsWon: 1, throwIns: 0, mercy: 0 }, T);
  assert.equal(after.games, 1);
  assert.equal(after.wins, 1);
  assert.equal(after.streak, 1);
  assert.equal(after.bestStreak, 1);
  assert.equal(after.handsWon, 1);
});

check('returning player: saved numbers are added to, not replaced', () => {
  const saved = {
    v: 1, games: 7, wins: 4, hands: 60, handsWon: 3,
    streak: 2, bestStreak: 3, throwIns: 11, mercy: 1, lastPlayed: 1690000000000,
  };
  const win = recordGame(saved, { won: true, hands: 9, handsWon: 1, throwIns: 0, mercy: 1 }, T + 1);
  assert.equal(win.games, 8);
  assert.equal(win.wins, 5);
  assert.equal(win.streak, 3);
  assert.equal(win.bestStreak, 3);
  assert.equal(win.hands, 69);
  assert.equal(win.handsWon, 4);
  assert.equal(win.mercy, 2);
  assert.equal(win.lastPlayed, T + 1);
  assert.equal(saved.games, 7, 'the record passed in is not changed');

  const streak = recordGame(win, { won: true, hands: 9, handsWon: 1 }, T + 2);
  assert.equal(streak.streak, 4);
  assert.equal(streak.bestStreak, 4);

  const loss = recordGame(streak, { won: false, hands: 9 }, T + 3);
  assert.equal(loss.streak, 0);
  assert.equal(loss.bestStreak, 4);
  assert.equal(loss.games, 10);
});

check('leave and rejoin with the same uid: the saved record comes back unchanged', () => {
  const store = new Map();
  const uid = 'uid-rejoin';
  // First visit: load, play, save.
  const first = recordGame(sanitizeStats(undefined), { won: true, hands: 6, handsWon: 1, throwIns: 1, mercy: 0 }, T);
  store.set(uid, JSON.parse(JSON.stringify(first)));
  // Rejoin: the screen requests the uid again and gets the stored bag back.
  const bag = { [STATS_KEY]: store.get(uid) };
  const again = sanitizeStats(bag[STATS_KEY]);
  assert.deepEqual(again, first, 'a reload adds no game and changes no number');
  // The next finished game continues from there.
  const second = recordGame(again, { won: false, hands: 4, handsWon: 0, throwIns: 0, mercy: 0 }, T + 5);
  assert.equal(second.games, 2);
  assert.equal(second.streak, 0);
  assert.equal(second.bestStreak, 1);
});

check('two players in one game keep separate records', () => {
  const table = new Map();
  table.set('uid-a', recordGame(undefined, { won: true, hands: 4, handsWon: 1, throwIns: 1, mercy: 0 }, T));
  table.set('uid-b', recordGame(undefined, { won: false, hands: 4, handsWon: 0, throwIns: 3, mercy: 1 }, T));
  assert.equal(table.get('uid-a').games, 1);
  assert.equal(table.get('uid-a').wins, 1);
  assert.equal(table.get('uid-a').streak, 1);
  assert.equal(table.get('uid-b').games, 1);
  assert.equal(table.get('uid-b').wins, 0);
  assert.equal(table.get('uid-b').streak, 0);
  assert.equal(table.get('uid-b').throwIns, 3);
  assert.equal(table.get('uid-b').mercy, 1);
});

check('a tampered record cannot inject a number or a type', () => {
  const forged = sanitizeStats({
    games: '99',
    wins: 1e300,
    hands: -5,
    handsWon: 4.7,
    streak: Infinity,
    bestStreak: NaN,
    throwIns: true,
    mercy: { n: 1 },
    lastPlayed: 'yesterday',
    admin: true,
  });
  for (const key of ['games', 'wins', 'hands', 'handsWon', 'streak', 'bestStreak', 'throwIns', 'mercy', 'lastPlayed']) {
    assert.equal(forged[key], 0, key);
  }
  assert.equal('admin' in forged, false, 'unknown keys are dropped');
  assert.equal(sanitizeStats('text').games, 0);
  assert.equal(sanitizeStats(null).games, 0);
  assert.equal(sanitizeStats(42).games, 0);
  assert.equal(sanitizeStats([]).games, 0);
});

check('a tampered record cannot make its own numbers disagree', () => {
  const fixed = sanitizeStats({ games: 2, wins: 9, streak: 7, bestStreak: 1, hands: 3, handsWon: 8 });
  assert.equal(fixed.wins, 2);
  assert.equal(fixed.streak, 2);
  assert.equal(fixed.bestStreak, 2);
  assert.equal(fixed.handsWon, 3);
  const huge = sanitizeStats({ games: 1e300, hands: 1e300 });
  assert.ok(huge.games <= 1000000);
  assert.ok(huge.hands <= 1000000);
});

check('a tampered game result cannot add a phantom win, hand or throw-in', () => {
  const after = recordGame(undefined, { won: 'yes', hands: '4', handsWon: 2, throwIns: -1, mercy: null }, 'soon');
  assert.equal(after.games, 1);
  assert.equal(after.wins, 0);
  assert.equal(after.streak, 0);
  assert.equal(after.hands, 0);
  assert.equal(after.handsWon, 0);
  assert.equal(after.throwIns, 0);
  assert.equal(after.mercy, 0);
  assert.equal(after.lastPlayed, 0);
  assert.equal(recordGame(undefined, null, null).games, 1);
  assert.equal(recordGame(undefined, 'win', null).wins, 0);
});

check('the engine counts throw-ins and a mercy exit after two in a row', () => {
  const g = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
  finishDealing(g);
  const p = g.players[1];
  for (const m of p.marbles) {
    m.zone = 'base';
    m.p = -1;
  }
  // Hand 1: only a Q in hand with every marble in base: nothing legal to play.
  g.turnSeat = 1;
  g.hands[1] = [{ id: 'XQ', rank: 'Q', suit: 'S' }];
  const first = tossHand(g, 1);
  assert.equal(first.ok, true, first.error);
  assert.equal(p.throwStreak, 1);
  assert.equal(p.throwIns, 1);
  assert.equal(p.out, false);

  // Hand 2: the same again. The player is out on the hand after it.
  dealHand(g);
  finishDealing(g);
  for (const m of p.marbles) {
    m.zone = 'base';
    m.p = -1;
  }
  g.turnSeat = 1;
  g.hands[1] = [{ id: 'YQ', rank: 'Q', suit: 'S' }];
  const second = tossHand(g, 1);
  assert.equal(second.ok, true, second.error);
  assert.equal(p.throwStreak, 2);
  assert.equal(p.throwIns, 2);
  assert.equal(p.out, false);

  dealHand(g);
  finishDealing(g);
  assert.equal(p.out, true);
  assert.equal(p.mercyEarned, 1);
  assert.equal(g.hands[1].length, 0);
  assert.equal(tossHand(g, 1).ok, false);
});

check('a throw-in after playing a card in the same hand does not count for mercy', () => {
  const g = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
  finishDealing(g);
  const p = g.players[0];
  const T = g.trackLength;
  for (const m of p.marbles) {
    m.zone = 'base';
    m.p = -1;
  }
  p.marbles[0].zone = 'track';
  p.marbles[0].p = T - 2;
  p.throwStreak = 1;
  g.turnSeat = 0;
  g.hands[0] = [
    { id: 'S5', rank: '5', suit: 'S' },
    { id: 'SQ', rank: 'Q', suit: 'S' },
  ];
  const option = personalView(g, 0).cards[0].options.find((o) => o.type === 'step');
  assert.ok(option, 'the fixture has no legal first card');
  const played = playOption(g, 0, 0, option.key);
  assert.equal(played.ok, true, played.error);
  assert.equal(p.throwStreak, 0);
  assert.equal(p.playedThisHand, true);
  g.turnSeat = 0;
  const rest = personalView(g, 0);
  assert.equal(rest.canToss, true);
  const tossed = tossHand(g, 0);
  assert.equal(tossed.ok, true, tossed.error);
  assert.equal(p.throwStreak, 0);
});

// A whole game, played out with legal moves, so the numbers the screen saves
// come from a real end screen and not from a hand-built object.
function playOut(count, teamSetup) {
  let s = 987654321;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const game = createGame(count, Array.from({ length: count }, (_, i) => `P${i + 1}`), { teamSetup });
  for (let guard = 0; guard < 40000 && game.phase !== 'over'; guard += 1) {
    if (game.dealing) finishDealing(game);
    const seat = game.turnSeat;
    const view = personalView(game, seat);
    if (view.needAssistChoice) {
      chooseAssist(game, seat, view.teammates[0].seat);
      continue;
    }
    const pool = [];
    for (const card of view.cards) for (const option of card.options) pool.push({ cardIdx: card.idx, option });
    if (pool.length === 0) {
      const result = tossHand(game, seat);
      assert.equal(result.ok, true, result.error);
      continue;
    }
    const pick = pool[Math.floor(rand() * pool.length)];
    const alloc = pick.option.type === 'split' ? findSplitAlloc(game, seat, controlSeatOf(game, seat), 7) : null;
    const result = playOption(game, seat, pick.cardIdx, pick.option.key, alloc);
    assert.equal(result.ok, true, result.error);
  }
  return game;
}

check('a finished game gives each seat its own result, and two records stay apart', () => {
  const game = playOut(4);
  assert.equal(game.phase, 'over');
  assert.ok(game.handNumber > 0);
  const records = new Map();
  for (const player of game.players) {
    const result = resultForGame(game, player.seat);
    assert.equal(result.hands, game.handNumber);
    assert.equal(result.won, player.team === game.winnerTeam);
    assert.equal(result.handsWon, player.finished ? 1 : 0);
    assert.equal(result.throwIns, player.throwIns);
    assert.equal(result.mercy, player.mercyEarned);
    assert.ok(Number.isInteger(result.throwIns) && result.throwIns >= 0);
    records.set(`uid-${player.seat}`, recordGame(undefined, result, T + player.seat));
  }
  const winner = game.players.find((p) => p.team === game.winnerTeam);
  const loser = game.players.find((p) => p.team !== game.winnerTeam);
  const won = records.get(`uid-${winner.seat}`);
  const lost = records.get(`uid-${loser.seat}`);
  assert.equal(won.games, 1);
  assert.equal(won.wins, 1);
  assert.equal(won.streak, 1);
  assert.equal(won.bestStreak, 1);
  assert.equal(won.hands, game.handNumber);
  assert.equal(won.lastPlayed, T + winner.seat);
  assert.equal(lost.games, 1);
  assert.equal(lost.wins, 0);
  assert.equal(lost.streak, 0);
  // A finished game still has to be a legal state for nothing to have been read
  // off the wrong seat.
  assert.ok(won.handsWon >= 0 && won.handsWon <= won.hands);
  assert.equal(resultForGame(game, 99), null);
  assert.equal(resultForGame(null, 0), null);
  assert.equal(resultForGame({}, 0), null);
});

check('six-player games give three teams of two their own results', () => {
  const game = playOut(6, '3x2');
  assert.equal(game.phase, 'over');
  assert.equal(game.teamCount, 3);
  const teams = new Set(game.players.map((p) => p.team));
  assert.equal(teams.size, 3);
  assert.equal(teamCountFor(6, '3x2'), 3);
  const winner = game.players.find((p) => p.team === game.winnerTeam);
  const winners = game.players.filter((p) => p.team === game.winnerTeam);
  const loser = game.players.find((p) => p.team !== game.winnerTeam);
  assert.equal(winners.length, 2);
  assert.equal(resultForGame(game, winner.seat).won, true);
  assert.equal(resultForGame(game, loser.seat).won, false);
});

console.log(`stats-test: ${passed} checks passed`);
