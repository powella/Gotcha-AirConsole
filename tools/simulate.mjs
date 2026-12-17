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
  dealHand,
  advanceTurn,
  passDealer,
  nextDealerSeat,
  seatLabel,
  setSelection,
  setPaused,
} from '../shared/engine.js';
import { findSplitAlloc, hasAnyMove, planForward } from '../shared/rules.js';
import { restorableSeat } from '../shared/seats.js';
import { teamName, teamSeats, teamOf, teamCountFor } from '../shared/config.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function playGame(count, seed, teamSetup, mercyRule = true) {
  const rand = rng(seed);
  const names = Array.from({ length: count }, (_, i) => `P${i + 1}`);
  const game = createGame(count, names, { teamSetup, mercyRule });
  const stats = { turns: 0, tosses: 0, hands: 0, exits: 0, captures: 0, swaps: 0, splits: 0 };
  // The chosen team setup has to shape the seats exactly as requested.
  if (count === 6) {
    if (teamSetup === '3x2') {
      if (game.teamCount !== 3 || game.teamSetup !== '3x2') {
        throw new Error(`six-player 3x2 game opened as ${game.teamSetup} with ${game.teamCount} teams`);
      }
      for (const player of game.players) {
        if (player.team !== player.seat % 3) throw new Error(`seat ${player.seat} has team ${player.team} in 3x2`);
      }
      for (let team = 0; team < 3; team += 1) {
        if (teamSeats(team, 6, '3x2').join(',') !== `${team},${team + 3}`) {
          throw new Error(`3x2 team ${team} seats are wrong: ${teamSeats(team, 6, '3x2').join(',')}`);
        }
      }
    } else {
      if (game.teamCount !== 2 || game.teamSetup !== '3v3') {
        throw new Error(`six-player 3v3 game opened as ${game.teamSetup} with ${game.teamCount} teams`);
      }
      for (const player of game.players) {
        if (player.team !== player.seat % 2) throw new Error(`seat ${player.seat} has team ${player.team} in 3v3`);
      }
    }
  }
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
  // With the mercy rule off (house rules), nobody is ever marked out and no
  // throw-in is ever counted.
  if (mercyRule === false) {
    if (game.players.some((p) => p.out)) {
      throw new Error(`game ${count}p seed ${seed} marked a player out with the mercy rule off`);
    }
    if (game.players.some((p) => p.throwStreak !== 0)) {
      throw new Error(`game ${count}p seed ${seed} kept a throw-in count with the mercy rule off`);
    }
  } else if (game.mercyRule !== true) {
    throw new Error(`game ${count}p seed ${seed} did not carry the mercy rule setting`);
  }

  // A winner may carry a partner who left by the mercy rule. A team is done
  // once every seat on it is finished or out. The game ends when a team is done,
  // and the only way a team that is not done can win is when every seat of the
  // other team has gone out.
  const losers = game.players.filter((p) => p.team !== game.winnerTeam);
  const winners = game.players.filter((p) => p.team === game.winnerTeam);
  const winnersDone = winners.every((p) => p.finished || p.out);
  const losersAllOut = losers.every((p) => p.out);
  if (!winnersDone && !losersAllOut) {
    throw new Error('the game ended with both teams still in play');
  }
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
    if (p.out && p.marbles.some((m) => m.zone !== 'base')) {
      throw new Error('a player out by the mercy rule still has marbles on the board');
    }
    if (p.out && p.finished) throw new Error('a finished player was sent out by the mercy rule');
    // A player can still hold a count of 2 when the match ends on that hand:
    // the mercy exit is only applied when the next hand is dealt.
  }
  return {
    stats,
    handNumber: game.handNumber,
    winner: game.winnerTeam,
    mercyOuts: game.players.filter((p) => p.out).length,
  };
}

const runs = [];
for (let seed = 1; seed <= 12; seed += 1) {
  runs.push({ count: 4, seed, ...playGame(4, seed) });
  runs.push({ count: 6, teamSetup: '3v3', seed, ...playGame(6, seed * 7 + 3, '3v3') });
  runs.push({ count: 6, teamSetup: '3x2', seed, ...playGame(6, seed * 7 + 3, '3x2') });
  if (seed <= 4) runs.push({ count: 4, mercyRule: false, seed, ...playGame(4, seed + 100, undefined, false) });
}

const totalTurns = runs.reduce((sum, r) => sum + r.stats.turns, 0);
const totalCaptures = runs.reduce((sum, r) => sum + r.stats.captures, 0);
const maxHands = Math.max(...runs.map((r) => r.handNumber));

const totalMercy = runs.reduce((sum, r) => sum + r.mercyOuts, 0);

console.log('games played  :', runs.length);
console.log('turns played  :', totalTurns);
console.log('captures      :', totalCaptures);
console.log('mercy exits   :', totalMercy);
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

// ------------------------------------------------------------ the dealer
// The first dealer of a match is random but seated. After that the deal only
// passes clockwise, a new deck hands the dealership on, and a new game starts
// one seat on from the last dealer.
const seatedOnly = (seat, count) => Number.isInteger(seat) && seat >= 0 && seat < count;
const firstDealers = Array.from({ length: 60 }, () => createGame(4, ['A', 'B', 'C', 'D']).dealer);
if (!firstDealers.every((s) => seatedOnly(s, 4))) {
  throw new Error(`the first dealer is not a seated player: ${firstDealers.join(',')}`);
}
if (new Set(firstDealers).size < 2) {
  throw new Error(`the first dealer is not picked at random: ${firstDealers.join(',')}`);
}

// A full lap in seat order, and the lap wraps back to the first seat.
const lap = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
const lapSeats = [lap.dealer];
for (let i = 0; i < 4; i += 1) lapSeats.push(passDealer(lap));
if (lapSeats.join(',') !== '0,1,2,3,0') {
  throw new Error(`the dealer does not pass clockwise: ${lapSeats.join(',')}`);
}
if (nextDealerSeat({ count: 6, dealer: 5 }) !== 0) throw new Error('the six-seat deal does not wrap');

// A new game opens one seat on from the last dealer, never on the same seat.
const nextGame = createGame(4, ['A', 'B', 'C', 'D'], {
  dealer: nextDealerSeat({ count: 4, dealer: lap.dealer }),
});
if (nextGame.dealer !== 1) throw new Error(`a new game did not move the dealer on: ${nextGame.dealer}`);

// A deck that runs out passes the deal on, says so, and opens on six cards.
const deck = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 2 });
finishDealing(deck);
if (deck.dealer !== 2) throw new Error('the pinned dealer was not seated');
deck.deck = deck.deck.slice(0, 3); // too few for the next hand
const handsBefore = deck.handNumber;
dealHand(deck);
if (deck.dealer !== 3) throw new Error(`a new deck did not pass the deal on: ${deck.dealer}`);
if (!deck.log.some((e) => e.text === 'End of deck. New dealer is D.')) {
  throw new Error(`the new deck is not announced: ${deck.log.slice(-2).map((e) => e.text).join(' / ')}`);
}
if (deck.handSize !== 6) throw new Error(`a new deck opened on ${deck.handSize} cards, not six`);
if (!deck.log.some((e) => e.text === 'New hand dealt by D: 6 cards each.')) {
  throw new Error('the dealer is not named when a hand is dealt');
}
if (deck.handNumber !== handsBefore + 1) throw new Error('the new deck did not deal a hand');
finishDealing(deck);

// The dealer stays put for the whole deck, and the five-card third hand still
// comes round on time at a four-player table.
const cadence = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(cadence);
const cadenceSizes = [cadence.handSize];
for (let i = 0; i < 2; i += 1) {
  cadence.hands = cadence.hands.map(() => []);
  advanceTurn(cadence);
  finishDealing(cadence);
  cadenceSizes.push(cadence.handSize);
}
if (cadenceSizes.join(',') !== '6,6,5') {
  throw new Error(`the four-player cadence changed: ${cadenceSizes.join(',')}`);
}
if (cadence.dealer !== 0) throw new Error('the dealer moved inside one deck');

// With no nickname to read out, a seat is named by its colour.
if (seatLabel({ players: [{ name: '' }] }, 2) !== 'Green') {
  throw new Error('an unnamed dealer is not named by colour');
}
console.log('dealer        : random first seat, clockwise lap, new deck and new game pass it on');

// ------------------------------------------------------------ the mercy rule
// No card can move anything: the hand is thrown in, the count is said, and the
// turn moves on. A player with any legal play must play instead.
const mercy = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(mercy);
const stuckSeat = 2;
const stuckPlayer = mercy.players[stuckSeat];
for (const m of stuckPlayer.marbles) {
  m.zone = 'base';
  m.p = -1;
}
mercy.turnSeat = stuckSeat;
mercy.hands[stuckSeat] = [{ id: 'MQ', rank: 'Q', suit: 'S' }];
const stuckView = personalView(mercy, stuckSeat);
if (!stuckView.canToss || stuckView.cards.some((c) => c.options.length > 0)) {
  throw new Error('the no-move fixture still has a legal play');
}
const tossed = tossHand(mercy, stuckSeat);
if (!tossed.ok) throw new Error('throw-in rejected: ' + tossed.error);
if (stuckPlayer.throwStreak !== 1 || stuckPlayer.throwIns !== 1) {
  throw new Error(`throw-in was not counted: streak ${stuckPlayer.throwStreak}, total ${stuckPlayer.throwIns}`);
}
if (mercy.turnSeat === stuckSeat) throw new Error('the turn did not move on after a throw-in');
if (!mercy.log.some((e) => /no legal play - throw in 1 of 2/.test(e.text))) {
  throw new Error('the throw-in message is missing from the log: ' + mercy.log.slice(-2).map((e) => e.text).join(' / '));
}
if (!mercy.lastPlay || !/no legal play - throw in 1 of 2/.test(mercy.lastPlay.text)) {
  throw new Error('the throw-in message is missing from the table line');
}

// A player with a legal play cannot throw in, and a card played clears the run.
const mustPlay = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(mustPlay);
mustPlay.turnSeat = 0;
mustPlay.hands[0] = [{ id: 'S5', rank: '5', suit: 'H' }];
mustPlay.players[0].throwStreak = 1;
const refused = tossHand(mustPlay, 0);
if (refused.ok || !/must play/.test(refused.error)) {
  throw new Error('a player with a legal play was allowed to throw in: ' + JSON.stringify(refused));
}
if (mustPlay.players[0].throwStreak !== 1 || mustPlay.players[0].throwIns !== 0) {
  throw new Error('a refused throw-in changed the throw-in count');
}
const mustMove = personalView(mustPlay, 0).cards[0].options.find((o) => o.type === 'step');
if (!mustMove) throw new Error('the must-play fixture has no legal step');
const playedCard = playOption(mustPlay, 0, 0, mustMove.key);
if (!playedCard.ok) throw new Error('the legal play was rejected: ' + playedCard.error);
if (mustPlay.players[0].throwStreak !== 0) {
  throw new Error('a legal play did not reset the throw-in count');
}

// Two throw-ins in a row put the player out on the next hand, whatever the
// cards are. A dealer who leaves hands the deck on clockwise.
const mercyGame = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 1 });
finishDealing(mercyGame);
const leavingSeat = 1;
const leaving = mercyGame.players[leavingSeat];
for (const m of leaving.marbles) {
  m.zone = 'base';
  m.p = -1;
}
for (let hand = 1; hand <= 2; hand += 1) {
  if (hand > 1) {
    dealHand(mercyGame);
    finishDealing(mercyGame);
    for (const m of leaving.marbles) {
      m.zone = 'base';
      m.p = -1;
    }
  }
  mercyGame.turnSeat = leavingSeat;
  mercyGame.hands[leavingSeat] = [{ id: `MQ${hand}`, rank: 'Q', suit: 'S' }];
  const turnToss = tossHand(mercyGame, leavingSeat);
  if (!turnToss.ok) throw new Error(`throw-in ${hand} rejected: ${turnToss.error}`);
  if (leaving.throwStreak !== hand) {
    throw new Error(`throw-in count after hand ${hand} is ${leaving.throwStreak}, not ${hand}`);
  }
}
if (leaving.out) throw new Error('the player left before the next hand was dealt');
dealHand(mercyGame);
finishDealing(mercyGame);
if (!leaving.out) throw new Error('two throw-ins in a row did not put the player out on the next hand');
if (leaving.mercyEarned !== 1) throw new Error('the mercy exit was not counted');
if (mercyGame.hands[leavingSeat].length !== 0) throw new Error('a player out by the mercy rule was dealt cards');
if (leaving.marbles.some((m) => m.zone !== 'base')) throw new Error('an out player still has marbles on the board');
if (mercyGame.turnSeat === leavingSeat) throw new Error('the turn landed on a player who is out');
if (mercyGame.dealer === leavingSeat) throw new Error('the dealer who went out kept the deck');
if (mercyGame.dealer !== 2) throw new Error(`the deal did not pass to the next seat: ${mercyGame.dealer}`);
if (!mercyGame.log.some((e) => e.text === 'B: out - mercy rule.')) {
  throw new Error('the mercy exit is missing from the log: ' + mercyGame.log.slice(-3).map((e) => e.text).join(' / '));
}
if (!personalView(mercyGame, leavingSeat).out) throw new Error('the out player is not told they are out');
if (tossHand(mercyGame, leavingSeat).ok) throw new Error('an out player was allowed to throw in');

// The partner carries the team: with seat 0 out, seat 2 brings all four home
// and the win is announced for the whole team.
const carry = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(carry);
const carryT = carry.trackLength;
const carryOut = carry.players[0];
carryOut.out = true;
carryOut.mercyEarned = 1;
for (const m of carryOut.marbles) {
  m.zone = 'base';
  m.p = -1;
}
const hero = carry.players[2];
hero.marbles[0].zone = 'home';
hero.marbles[0].p = carryT + 1;
hero.marbles[1].zone = 'home';
hero.marbles[1].p = carryT + 2;
hero.marbles[2].zone = 'done';
hero.marbles[2].p = carryT + 3;
hero.marbles[3].zone = 'track';
hero.marbles[3].p = carryT - 1;
carry.turnSeat = 2;
carry.hands[2] = [{ id: 'WA', rank: 'A', suit: 'H' }];
const carried = playOption(carry, 2, 0, `step:${hero.marbles[3].id}:1`);
if (!carried.ok) throw new Error('the winning move was rejected: ' + carried.error);
if (!hero.finished) throw new Error('the carrying partner did not finish');
if (carry.phase !== 'over' || carry.winnerTeam !== 0) {
  throw new Error(`an out partner stopped the team from winning: phase ${carry.phase}, team ${carry.winnerTeam}`);
}
if (!carry.log.some((e) => e.text === 'Red & Green win the game!')) {
  throw new Error('the win was not announced: ' + carry.log.slice(-2).map((e) => e.text).join(' / '));
}

// When every seat on a team is out, the other team wins the game.
const walkover = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(walkover);
walkover.players[0].throwStreak = 2;
walkover.players[2].throwStreak = 2;
dealHand(walkover);
if (!walkover.players[0].out || !walkover.players[2].out) throw new Error('the walkover seats did not go out');
if (walkover.phase !== 'over' || walkover.winnerTeam !== 1) {
  throw new Error(`a team with both seats out did not hand the game to the other team: phase ${walkover.phase}, team ${walkover.winnerTeam}`);
}
if (walkover.dealing) throw new Error('a finished game was left holding a deal');

// A new deck skips a seat that has left the game.
const skipDeck = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(skipDeck);
skipDeck.players[1].out = true;
skipDeck.deck = skipDeck.deck.slice(0, 3);
dealHand(skipDeck);
if (skipDeck.dealer !== 2) throw new Error(`a new deck did not skip the out seat: ${skipDeck.dealer}`);
finishDealing(skipDeck);

// A throw-in after playing a card in the same hand does not count for mercy.
// Seat 5 sits two holes from home with a 5 and a Q: the 5 brings the marble
// home, then the Q cannot move and the hand is thrown in.
const afterPlay = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(afterPlay);
const AP = afterPlay.trackLength;
const apSeat = 0;
const apPlayer = afterPlay.players[apSeat];
for (const m of apPlayer.marbles) {
  m.zone = 'base';
  m.p = -1;
}
apPlayer.marbles[0].zone = 'track';
apPlayer.marbles[0].p = AP - 2;
apPlayer.throwStreak = 1;
afterPlay.turnSeat = apSeat;
afterPlay.hands[apSeat] = [
  { id: 'AP5', rank: '5', suit: 'S' },
  { id: 'APQ', rank: 'Q', suit: 'S' },
];
const apView = personalView(afterPlay, apSeat);
const apOption = apView.cards[0].options.find((o) => o.type === 'step');
if (!apOption) throw new Error('the played-then-stuck fixture has no legal first card');
const apPlay = playOption(afterPlay, apSeat, 0, apOption.key);
if (!apPlay.ok) throw new Error('the first card was rejected: ' + apPlay.error);
if (apPlayer.throwStreak !== 0) throw new Error('playing a card did not reset the throw-in count');
// Bring the turn back to the same seat for the throw-in of the remaining card.
afterPlay.turnSeat = apSeat;
const apRest = personalView(afterPlay, apSeat);
if (!apRest.canToss || !apRest.playedThisHand) {
  throw new Error('the played-then-stuck fixture is not ready to throw in');
}
const apToss = tossHand(afterPlay, apSeat);
if (!apToss.ok) throw new Error('the throw-in after a played card was rejected: ' + apToss.error);
if (apPlayer.throwStreak !== 0) {
  throw new Error(`a throw-in after a played card changed the count to ${apPlayer.throwStreak}`);
}
if (!afterPlay.log.some((e) => /throw in \(played this hand, no mercy count\)/.test(e.text))) {
  throw new Error('the no-mercy throw-in is not explained in the log');
}

// A played hand clears the run, so a throw-in on the next hand counts as the
// first of two, not the second.
const apNext = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(apNext);
const np = apNext.players[0];
for (const m of np.marbles) {
  m.zone = 'base';
  m.p = -1;
}
np.marbles[0].zone = 'track';
np.marbles[0].p = apNext.trackLength - 2;
apNext.turnSeat = 0;
apNext.hands[0] = [
  { id: 'NP5', rank: '5', suit: 'S' },
  { id: 'NPQ', rank: 'Q', suit: 'S' },
];
const npOpt = personalView(apNext, 0).cards[0].options.find((o) => o.type === 'step');
if (!npOpt || !playOption(apNext, 0, 0, npOpt.key).ok) throw new Error('next-hand fixture play failed');
dealHand(apNext);
finishDealing(apNext);
for (const m of np.marbles) {
  m.zone = 'base';
  m.p = -1;
}
apNext.turnSeat = 0;
apNext.hands[0] = [{ id: 'NPQ2', rank: 'Q', suit: 'S' }];
if (!tossHand(apNext, 0).ok) throw new Error('next-hand fixture toss failed');
if (np.throwStreak !== 1) {
  throw new Error(`a throw-in on the hand after a played hand counted as ${np.throwStreak}`);
}
dealHand(apNext);
finishDealing(apNext);
if (np.out) throw new Error('one throw-in after a played hand led to a mercy exit');

console.log('mercy rule    : throw-in count, legal play reset, out on the next hand, dealer passes on');
console.log('mercy count   : a throw-in after playing a card does not count');

// Six-player team setups: 3 v 3 and three teams of two. A three-team game ends
// when one team brings all its marbles home, and a team that is all out does
// not end the game while two teams can still play.
const threeSetup = createGame(6, ['A', 'B', 'C', 'D', 'E', 'F'], { dealer: 0, teamSetup: '3x2' });
finishDealing(threeSetup);
const TD = threeSetup.trackLength;
for (const s of [0, 3]) {
  const player = threeSetup.players[s];
  player.marbles[0].zone = 'home';
  player.marbles[0].p = TD + 1;
  player.marbles[1].zone = 'home';
  player.marbles[1].p = TD + 2;
  player.marbles[2].zone = 'done';
  player.marbles[2].p = TD + 3;
  player.marbles[3].zone = 'track';
  player.marbles[3].p = TD - 1;
  threeSetup.turnSeat = s;
  threeSetup.hands[s] = [{ id: `TW${s}`, rank: 'A', suit: 'H' }];
  const res = playOption(threeSetup, s, 0, `step:s${s}m3:1`);
  if (!res.ok) throw new Error(`three-team winning move for seat ${s} was rejected: ${res.error}`);
  if (s === 0 && threeSetup.phase === 'over') throw new Error('one finished seat ended the three-team game');
}
if (threeSetup.phase !== 'over' || threeSetup.winnerTeam !== 0) {
  throw new Error(`three-team game did not end for team 0: phase ${threeSetup.phase}, team ${threeSetup.winnerTeam}`);
}
if (!threeSetup.log.some((e) => e.text === 'Red & Yellow win the game!')) {
  throw new Error('the three-team win is not named by its colours: ' + threeSetup.log.slice(-2).map((e) => e.text).join(' / '));
}
if (teamName(0, 6, '3x2') !== 'Red & Yellow' || teamName(1, 6, '3x2') !== 'Blue & Purple' || teamName(2, 6, '3x2') !== 'Green & Orange') {
  throw new Error('the three-team names are wrong');
}
if (teamOf(4, 6, '3x2') !== 1 || teamCountFor(6, '3x2') !== 3 || teamCountFor(6, '3v3') !== 2 || teamCountFor(4, null) !== 2) {
  throw new Error('the team setup helpers are wrong');
}

// One team all out leaves the other two playing; a second team all out hands
// the game to the last team standing.
const threeOut = createGame(6, ['A', 'B', 'C', 'D', 'E', 'F'], { dealer: 0, teamSetup: '3x2' });
finishDealing(threeOut);
threeOut.players[0].throwStreak = 2;
threeOut.players[3].throwStreak = 2;
dealHand(threeOut);
finishDealing(threeOut);
if (threeOut.phase !== 'playing' || !threeOut.players[0].out || !threeOut.players[3].out) {
  throw new Error('one team all out ended the three-team game');
}
threeOut.players[1].throwStreak = 2;
threeOut.players[4].throwStreak = 2;
dealHand(threeOut);
if (threeOut.phase !== 'over' || threeOut.winnerTeam !== 2) {
  throw new Error(`two teams out did not leave the third team as winner: phase ${threeOut.phase}, team ${threeOut.winnerTeam}`);
}

// If every seat on every team is out, the game still ends and picks the team
// that completed first, never a marble count.
const allOut = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0 });
finishDealing(allOut);
for (const player of allOut.players) player.throwStreak = 2;
dealHand(allOut);
if (allOut.phase !== 'over' || allOut.winnerTeam !== 0) {
  throw new Error(`an all-out table did not end: phase ${allOut.phase}, team ${allOut.winnerTeam}`);
}
console.log('team setups   : 3v3 and three teams of two, walkovers and the all-out fallback passed');

// House rules: the mercy rule can be turned off. Throw-ins still skip the hand
// and play moves on, but nothing is counted and nobody is ever marked out.
const noMercy = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0, mercyRule: false });
if (noMercy.mercyRule !== false) throw new Error('the mercy rule was not turned off');
finishDealing(noMercy);
const nm = noMercy.players[1];
for (const m of nm.marbles) {
  m.zone = 'base';
  m.p = -1;
}
for (let hand = 1; hand <= 3; hand += 1) {
  if (hand > 1) {
    dealHand(noMercy);
    finishDealing(noMercy);
    for (const m of nm.marbles) {
      m.zone = 'base';
      m.p = -1;
    }
  }
  noMercy.turnSeat = 1;
  noMercy.hands[1] = [{ id: `NM${hand}`, rank: 'Q', suit: 'S' }];
  const tossed = tossHand(noMercy, 1);
  if (!tossed.ok) throw new Error(`mercy-off throw-in ${hand} was rejected: ${tossed.error}`);
  if (nm.throwStreak !== 0) throw new Error(`mercy-off counted a throw-in: ${nm.throwStreak}`);
  if (nm.out) throw new Error('mercy-off marked a player out');
  if (noMercy.turnSeat === 1) throw new Error('mercy-off throw-in did not move the turn on');
}
if (!noMercy.log.some((e) => /no legal play - throw in\.$/.test(e.text))) {
  throw new Error('mercy-off throw-in is not logged plainly');
}
if (noMercy.log.some((e) => /throw in \d of|is out on the next hand|out - mercy rule/.test(e.text))) {
  throw new Error('mercy-off logged a mercy count or an out');
}
dealHand(noMercy);
finishDealing(noMercy);
if (nm.out || noMercy.hands[1].length === 0) {
  throw new Error('mercy-off skipped the next hand for the throwing seat');
}
// Even a table full of would-be mercy exits is never marked out when it is off.
for (const player of noMercy.players) player.throwStreak = 2;
const beforeHand = noMercy.handNumber;
dealHand(noMercy);
finishDealing(noMercy);
if (noMercy.players.some((p) => p.out) || noMercy.phase !== 'playing') {
  throw new Error('mercy-off applied a mercy exit');
}
if (noMercy.handNumber !== beforeHand + 1) throw new Error('mercy-off did not deal the next hand');
if (!noMercy.log.some((e) => e.text === 'House rules: mercy rule is off.')) {
  throw new Error('the mercy-off house rule is not in the game log');
}

// The game still ends the same way with the mercy rule off: the first team
// with every marble home wins.
const noMercyWin = createGame(4, ['A', 'B', 'C', 'D'], { dealer: 0, mercyRule: false });
finishDealing(noMercyWin);
const NW = noMercyWin.trackLength;
for (const s of [0, 2]) {
  const player = noMercyWin.players[s];
  player.marbles[0].zone = 'home';
  player.marbles[0].p = NW + 1;
  player.marbles[1].zone = 'home';
  player.marbles[1].p = NW + 2;
  player.marbles[2].zone = 'done';
  player.marbles[2].p = NW + 3;
  player.marbles[3].zone = 'track';
  player.marbles[3].p = NW - 1;
  noMercyWin.turnSeat = s;
  noMercyWin.hands[s] = [{ id: `NW${s}`, rank: 'A', suit: 'H' }];
  const res = playOption(noMercyWin, s, 0, `step:s${s}m3:1`);
  if (!res.ok) throw new Error(`mercy-off winning move was rejected: ${res.error}`);
}
if (noMercyWin.phase !== 'over' || noMercyWin.winnerTeam !== 0) {
  throw new Error(`mercy-off game did not end with the finishing team: phase ${noMercyWin.phase}, team ${noMercyWin.winnerTeam}`);
}
console.log('house rules   : mercy rule off keeps throw-ins uncounted, no outs, and normal wins');
console.log('OK engine simulation passed');
