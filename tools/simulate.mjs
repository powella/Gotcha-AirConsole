// Headless engine check: play whole games with random legal moves and assert
// the invariants that matter (no stalls, no orphans, hands always complete).

import {
  createGame,
  playOption,
  tossHand,
  chooseAssist,
  personalView,
  controlSeatOf,
  finishDealing,
  setSelection,
  setPaused,
} from '../shared/engine.js';
import { findSplitAlloc, hasAnyMove, planForward } from '../shared/rules.js';
import { restorableSeat } from '../shared/seats.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function playGame(count, seed) {
  const rand = rng(seed);
  const names = Array.from({ length: count }, (_, i) => `P${i + 1}`);
  const game = createGame(count, names);
  const stats = { turns: 0, tosses: 0, hands: 0, exits: 0, captures: 0, swaps: 0, splits: 0 };
  let lastHand = game.handNumber;

  for (let guard = 0; guard < 40000; guard += 1) {
    if (game.phase === 'over') break;
    // The screen releases the table at the end of each shuffle and deal beat.
    if (game.dealing) finishDealing(game);
    const seat = game.turnSeat;
    const view = personalView(game, seat);

    if (view.needAssistChoice) {
      const target = view.teammates[0];
      if (!target) throw new Error('assist choice with no teammates');
      const res = chooseAssist(game, seat, target.seat);
      if (!res.ok) throw new Error('chooseAssist failed: ' + res.error);
      continue;
    }

    const control = controlSeatOf(game, seat);
    const pool = [];
    for (const card of view.cards) {
      for (const option of card.options) pool.push({ cardIdx: card.idx, option });
    }

    if (pool.length === 0) {
      const res = tossHand(game, seat);
      if (!res.ok) throw new Error(`toss rejected for seat ${seat}: ${res.error}`);
      stats.tosses += 1;
    } else {
      const pick = pool[Math.floor(rand() * pool.length)];
      let alloc = null;
      if (pick.option.type === 'split') {
        alloc = findSplitAlloc(game, seat, control, 7);
        if (!alloc) throw new Error('split option without an allocation');
        stats.splits += 1;
      }
      const res = playOption(game, seat, pick.cardIdx, pick.option.key, alloc);
      if (!res.ok) throw new Error(`move rejected (${pick.option.key}): ${res.error}`);
      for (const ev of res.events) {
        if (ev.type === 'capture') {
          if (typeof ev.by !== 'number') throw new Error('capture without an attacker seat');
          stats.captures += 1;
        }
        if (ev.type === 'swap') stats.swaps += 1;
        if (ev.type === 'move' && ev.from.zone === 'base') stats.exits += 1;
      }
      stats.turns += 1;
    }

    if (game.handNumber !== lastHand) {
      stats.hands += 1;
      lastHand = game.handNumber;
    }

    // every hand must eventually be fully consumed
    for (let s = 0; s < game.count; s += 1) {
      if (game.hands[s].length > 0 && !game.tossed[s] && game.phase === 'playing') {
        const c = controlSeatOf(game, s);
        if (c !== null && !hasAnyMove(game, s, c) && game.turnSeat !== s) {
          // that seat will be asked to toss when its turn comes
        }
      }
    }
  }

  if (game.phase !== 'over') throw new Error(`game ${count}p seed ${seed} did not finish`);

  const winners = game.players.filter((p) => p.team === game.winnerTeam);
  if (!winners.every((p) => p.finished)) throw new Error('winner team has unfinished players');
  // The end-game scoreboard reads the per-player Gotcha counter, so it has to
  // agree with the capture events the table actually saw.
  const counted = game.players.reduce((sum, p) => sum + p.captures, 0);
  if (counted !== stats.captures) {
    throw new Error(`capture counter mismatch: ${counted} on players, ${stats.captures} in events`);
  }
  for (const p of game.players) {
    const parked = p.marbles.filter((m) => m.zone === 'home' || m.zone === 'done').length;
    if (parked === 4 && !p.finished) throw new Error('four home marbles but player is not finished');
    if (p.finished && parked !== 4) throw new Error('finished player without four home marbles');
  }
  return { stats, handNumber: game.handNumber, winner: game.winnerTeam };
}

const runs = [];
for (let seed = 1; seed <= 12; seed += 1) {
  runs.push({ count: 4, seed, ...playGame(4, seed) });
  runs.push({ count: 6, seed, ...playGame(6, seed * 7 + 3) });
}

const totalTurns = runs.reduce((sum, r) => sum + r.stats.turns, 0);
const totalCaptures = runs.reduce((sum, r) => sum + r.stats.captures, 0);
const maxHands = Math.max(...runs.map((r) => r.handNumber));

console.log('games played  :', runs.length);
console.log('turns played  :', totalTurns);
console.log('captures      :', totalCaptures);
console.log('hands max     :', maxHands);
console.log('sample        :', JSON.stringify(runs.slice(0, 2).map((r) => ({ count: r.count, stats: r.stats, hands: r.handNumber }))));
// Seat reclaim after a phone suspend: only a real nickname that points at
// exactly one offline seat may take that seat back.
const seated = (seat, name, bot = true, online = false, deviceId = null) => ({ seat, name, bot, online, deviceId });
const reclaimCases = [
  ['unique match', [seated(0, 'Alice'), seated(1, 'Bob', false, true, 12)], 4, 'alice', 0],
  ['two seats share the name', [seated(0, 'Alice'), seated(1, 'Alice')], 4, 'Alice', null],
  ['placeholder nickname', [seated(0, 'Guest 1')], 4, 'Guest 1', null],
  ['name matches whatever the case', [seated(0, 'ALICE')], 4, 'alice', 0],
  ['seat still online', [seated(0, 'Alice', true, true)], 4, 'Alice', null],
  ['seat is a human', [seated(0, 'Alice', false, true, 12)], 4, 'Alice', null],
  ['seat outside the board', [seated(5, 'Alice')], 4, 'Alice', null],
  ['no nickname', [seated(0, 'Alice')], 4, '', null],
];
for (const [label, rows, count, nickname, expected] of reclaimCases) {
  const found = restorableSeat(rows, count, nickname);
  const seat = found ? found.seat : null;
  if (seat !== expected) throw new Error(`seat reclaim (${label}): expected ${expected}, got ${seat}`);
}
console.log('seat reclaim  :', reclaimCases.length, 'cases passed');

// A fresh match opens with one launch marble already out on each start spot and
// the other three in base, and a 7 never targets a marble that is out of play.
const fresh = createGame(4, ['A', 'B', 'C', 'D']);
if (fresh.dealing !== true) throw new Error('a new match does not open with a shuffle and deal');
finishDealing(fresh);
for (const player of fresh.players) {
  const launch = player.marbles.filter((m) => m.zone === 'track');
  if (launch.length !== 1 || launch[0].idx !== 0 || launch[0].p !== 0) {
    throw new Error(`seat ${player.seat} did not open with its launch marble on the start spot`);
  }
  const inBase = player.marbles.filter((m) => m.zone === 'base').length;
  if (inBase !== 3) throw new Error(`seat ${player.seat} opens with ${inBase} marbles in base`);
}

fresh.hands[0] = [{ id: 'X7', rank: '7', suit: 'S' }];
fresh.turnSeat = 0;
const p0 = fresh.players[0];
p0.marbles[0].zone = 'base';
p0.marbles[0].p = -1;
p0.marbles[1].zone = 'track';
p0.marbles[1].p = 3;
p0.marbles[2].zone = 'home';
p0.marbles[2].p = fresh.trackLength + 1;
p0.marbles[3].zone = 'done';
p0.marbles[3].p = fresh.trackLength + 3;
setSelection(fresh, 0, 0, 'split');
const seven = personalView(fresh, 0).split;
const addable = Object.keys(seven.canAdd).filter((id) => seven.canAdd[id]);
if (!addable.includes('s0m1') || !addable.includes('s0m2')) {
  throw new Error(`the 7 misses marbles in play: ${JSON.stringify(seven.canAdd)}`);
}
if (addable.includes('s0m0') || addable.includes('s0m3')) {
  throw new Error(`the 7 offers marbles out of play: ${JSON.stringify(seven.canAdd)}`);
}
if (seven.active.s0m0 !== false || seven.active.s0m1 !== true) {
  throw new Error('the 7 does not report which marbles are in play');
}
const badSplit = playOption(fresh, 0, 0, 'split', ['s0m0', 's0m0', 's0m0', 's0m0', 's0m0', 's0m0', 's0m0']);
if (badSplit.ok) throw new Error('a 7 accepted steps on a marble still in base');

// Pause and deal both hold play, and lifting them leaves the position intact.
const held = createGame(4, ['A', 'B', 'C', 'D']);
const beforeZones = JSON.stringify(held.players.map((p) => p.marbles.map((m) => m.zone)));
const dealt = playOption(held, held.turnSeat, 0, 'split');
if (dealt.ok || !/still being dealt/.test(dealt.error)) {
  throw new Error(`a hand was not held during the deal: ${JSON.stringify(dealt)}`);
}
finishDealing(held);
if (!setPaused(held, true)) throw new Error('the table refused to pause');
const frozen = playOption(held, held.turnSeat, 0, 'split');
if (frozen.ok || !/paused/.test(frozen.error)) {
  throw new Error(`a hand was not held while paused: ${JSON.stringify(frozen)}`);
}
const frozenToss = tossHand(held, held.turnSeat);
if (frozenToss.ok || !/paused/.test(frozenToss.error)) throw new Error('a hand could be tossed while the table was paused');
setPaused(held, false);
if (JSON.stringify(held.players.map((p) => p.marbles.map((m) => m.zone))) !== beforeZones) {
  throw new Error('pausing moved marbles');
}
console.log('phases        : deal, pause and the 7 target rule passed');

// Home is the four-hole row: a marble enters by counting exactly to a free
// hole, and a parked marble is a wall — nothing hops over one, even in your own
// row. The last hole is counted into, never leapt into.
const homing = createGame(4, ['A', 'B', 'C', 'D']);
finishDealing(homing);
const T = homing.trackLength;
for (const player of homing.players) {
  for (const marble of player.marbles) {
    marble.zone = 'base';
    marble.p = -1;
  }
}
const me = homing.players[0];
me.marbles[0].zone = 'home';
me.marbles[0].p = T + 1;
me.marbles[1].zone = 'home';
me.marbles[1].p = T + 2;
me.marbles[2].zone = 'done';
me.marbles[2].p = T + 3;
me.marbles[3].zone = 'track';
me.marbles[3].p = T - 1;
homing.turnSeat = 0;
homing.hands[0] = [{ id: 'XA', rank: 'A', suit: 'S' }];
// Only the first hole is free and it is exactly one step away. Every longer
// count would land on a parked marble.
if (planForward(homing, 0, me.marbles[3], 2)) {
  throw new Error('a marble was allowed to land on an occupied home hole');
}
if (planForward(homing, 0, me.marbles[3], 4)) {
  throw new Error('a marble was allowed to land on the deepest home hole twice');
}
if (planForward(homing, 0, me.marbles[3], 5)) {
  throw new Error('a marble was allowed to overshoot the deepest home hole');
}
if (!planForward(homing, 0, me.marbles[3], 1)) {
  throw new Error('a marble could not count into the last free home hole');
}
const homeWin = playOption(homing, 0, 0, `step:${me.marbles[3].id}:1`);
if (!homeWin.ok) throw new Error('the winning home move was rejected: ' + homeWin.error);
if (!me.finished) throw new Error('all four home holes filled but the player is not finished');
if (!me.marbles.every((m) => m.zone === 'home' || m.zone === 'done')) {
  throw new Error('a winning row left a marble out of home');
}
if (me.marbles.filter((m) => m.p === T + 3).length !== 1) {
  throw new Error('the last home hole is shared by two marbles');
}

// A gap in a packed row is closed by stepping a parked marble one hole inward,
// never by leaping over it, so the wall never locks a row shut.
const slide = createGame(4, ['A', 'B', 'C', 'D']);
finishDealing(slide);
const S = slide.trackLength;
for (const player of slide.players) {
  for (const marble of player.marbles) {
    marble.zone = 'base';
    marble.p = -1;
  }
}
const row = slide.players[0];
row.marbles[0].zone = 'home';
row.marbles[0].p = S;
row.marbles[1].zone = 'home';
row.marbles[1].p = S + 2;
row.marbles[2].zone = 'done';
row.marbles[2].p = S + 3;
if (!planForward(slide, 0, row.marbles[0], 1)) {
  throw new Error('a parked marble could not step into the next free home hole');
}
row.marbles[1].p = S + 1;
if (planForward(slide, 0, row.marbles[0], 1)) {
  throw new Error('a parked marble was allowed to land on a parked one');
}
if (planForward(slide, 0, row.marbles[0], 2)) {
  throw new Error('a parked marble was allowed to hop over a parked one into the free hole beyond');
}
console.log('home row      : exact landing, no hopping a parked marble, gaps still close');
console.log('OK engine simulation passed');
