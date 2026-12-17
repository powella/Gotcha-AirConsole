// Authoritative game state machine. Instances are pure data + functions so the
// same module runs on the screen, in tests and in a headless simulation.

import { buildDeck, shuffle, kindOf, cardLabel } from './cards.js';
import * as R from './rules.js';
import {
  COLOR_NAMES,
  HAND_CYCLE_4P,
  HOME_HOLES,
  MARBLES,
  MERCY_THROW_INS,
  trackLengthFor,
  handSizeFor,
  normalizeTeamSetup,
  teamCountFor,
  teamOf,
  teamName,
  startIndexOf,
} from './config.js';

function logEvent(g, text) {
  g.seq += 1;
  g.log.push({ id: g.seq, text });
  if (g.log.length > 30) g.log.shift();
}

// Lets the screen record table events it owns (a phone taking a seat back, a
// turn running out) in the same log the engine writes to.
export function note(g, text) {
  logEvent(g, text);
}

// ---------------------------------------------------------------- the dealer

// How a seat is named at the table: the nickname the phone sent, or the colour
// of the seat when there is no name to read out.
export function seatLabel(g, seat) {
  const player = g && g.players ? g.players[seat] : null;
  const name = String((player && player.name) || '').trim();
  if (name) return name;
  const n = COLOR_NAMES.length;
  const i = Number.isFinite(seat) ? (((Math.trunc(seat) % n) + n) % n) : 0;
  return COLOR_NAMES[i] || `Seat ${seat + 1}`;
}

// The next seat clockwise. Seats run in order round the table, so the deal
// always passes to the player on the dealer's left.
export function nextDealerSeat(g, from) {
  const count = (g && (g.count || (g.players || []).length)) || 0;
  if (count <= 0) return 0;
  const seat = Number.isFinite(from) ? from : g.dealer;
  const base = Number.isFinite(seat) ? Math.trunc(seat) : 0;
  return (((base + 1) % count) + count) % count;
}

// The next seat clockwise that is still in the game. A seat that left by the
// mercy rule is skipped by the deal and by the turn order alike.
function nextSeatInPlay(g, from) {
  const count = (g && (g.count || (g.players || []).length)) || 0;
  if (count <= 0) return null;
  const base = Number.isFinite(from) ? Math.trunc(from) : g.dealer || 0;
  for (let step = 1; step <= count; step += 1) {
    const seat = (((base + step) % count) + count) % count;
    const player = g.players && g.players[seat];
    if (player && !player.out) return seat;
  }
  return null;
}

// The one place the dealership moves. A new deck passes it on, and the screen
// passes it on between games, so the sign, the log line and the turn order can
// never disagree about who is dealing. A seat that has left the game is skipped.
export function passDealer(g) {
  const next = nextSeatInPlay(g, g.dealer);
  g.dealer = next === null ? nextDealerSeat(g) : next;
  return g.dealer;
}

export function createGame(count, names, opts = {}) {
  const trackLength = trackLengthFor(count);
  // Six-player tables can play two teams of three or three teams of two. The
  // setup is chosen in the lobby before the match and fixed for the whole game.
  const teamSetup = normalizeTeamSetup(count, opts.teamSetup);
  const players = [];
  for (let seat = 0; seat < count; seat += 1) {
    const marbles = [];
    for (let i = 0; i < MARBLES; i += 1) {
      marbles.push({ id: `s${seat}m${i}`, idx: i, zone: 'base', p: -1 });
    }
    players.push({
      seat,
      name: (names && names[seat]) || `Player ${seat + 1}`,
      // A player's colour is the seat they stand in: the lobby hands out
      // positions, so picking red puts a phone in the red seat.
      color: seat,
      team: teamOf(seat, count, teamSetup),
      startIndex: startIndexOf(seat, count, trackLength),
      marbles,
      finished: false,
      assist: null,
      needAssistChoice: false,
      // The mercy rule: throw-ins in a row, one per hand. Only a hand with no
      // card played counts; a card played in a hand clears the run, and a
      // throw-in after playing a card does not count. Two in a row and the
      // player is out on the next hand.
      throwStreak: 0,
      playedThisHand: false,
      out: false,
      // When the player finished or went out, in table order. Used only to pick
      // between teams that become complete in the same check.
      doneAt: 0,
      // Counters for the saved career numbers, never for the rules: every
      // throw-in made, and every mercy exit earned.
      throwIns: 0,
      mercyEarned: 0,
      // Gotchas this player landed during the match, for the final scoreboard.
      captures: 0,
    });
  }

  // Every seat opens with its launch marble already on its start spot, so the
  // first hand has something to move instead of waiting on a Get-Out.
  for (const player of players) {
    const launch = player.marbles[0];
    launch.zone = 'track';
    launch.p = 0;
  }

  // The first dealer of a match is picked at random from the seated players;
  // after that the deal only ever passes clockwise. A caller may pin the seat
  // (the tests do) but the table itself never does.
  const firstDealer = Number.isInteger(opts.dealer)
    ? ((opts.dealer % count) + count) % count
    : Math.floor(Math.random() * count);

  const g = {
    count,
    trackLength,
    homeHoles: HOME_HOLES,
    teamSetup,
    teamCount: teamCountFor(count, teamSetup),
    doneSeq: 0,
    players,
    deck: shuffle(buildDeck()),
    discarded: 0,
    hands: players.map(() => []),
    tossed: players.map(() => false),
    // The dealer is a seat, and it is part of the saved game state like the
    // turn: the TV sign, the phone button and the log all read this one value.
    dealer: firstDealer,
    // House rules: the host can turn the mercy rule off for the original rules.
    // The setting is fixed for the whole match and carried on the state.
    mercyRule: opts.mercyRule !== false,
    handCycle: 0,
    handNumber: 0,
    handSize: 6,
    turnSeat: 0,
    phase: 'playing',
    // The table pauses and deals as explicit phases: both hold play without
    // touching the positions, hands or turn order underneath.
    paused: false,
    dealing: false,
    dealSeq: 0,
    winnerTeam: null,
    // The last card on the table, published so a waiting phone can say what it
    // just missed instead of only whose turn it is.
    lastPlay: null,
    log: [],
    seq: 0,
    selection: {},
    splitAlloc: {},
  };

  logEvent(g, 'Each seat opens with one marble already on its start spot.');
  logEvent(g, `${seatLabel(g, g.dealer)} is the dealer.`);
  if (!g.mercyRule) logEvent(g, 'House rules: mercy rule is off.');
  dealHand(g);
  return g;
}

// ---------------------------------------------------------------- dealing

export function dealHand(g) {
  if (g.phase === 'over') return;
  // Every hand opens with a shuffle and a deal the whole table can see; the
  // screen clears it once the cards have landed (see finishDealing). A new hand
  // also clears the last play: the previous hand's card is no longer news.
  g.lastPlay = null;
  g.dealing = true;
  g.dealSeq = (g.dealSeq || 0) + 1;

  // The mercy rule is settled before a card is cut: a player who threw in on
  // two hands in a row is out on this hand, whatever the cards would be.
  if (applyMercy(g) && g.phase === 'over') {
    // Nobody is left who can bring a team home: the game is over and there is
    // no hand to deal.
    g.dealing = false;
    return;
  }

  // A deck that cannot cover the next hand is replaced, and the deal passes on
  // clockwise: the player who opens a fresh deck is always the next seat, never
  // the one who just ran the old one down.
  if (g.deck.length < handSizeFor(g.count, g.handCycle) * g.count) {
    const leftover = g.deck.length;
    g.deck = shuffle(buildDeck());
    g.discarded += leftover;
    passDealer(g);
    // A fresh deck opens on the first hand of the cadence, the six-card one.
    g.handCycle = 0;
    logEvent(g, `End of deck. New dealer is ${seatLabel(g, g.dealer)}.`);
  }

  // A new hand clears the per-hand mercy flag for every seat.
  for (const player of g.players) player.playedThisHand = false;

  const size = handSizeFor(g.count, g.handCycle);
  g.handSize = size;
  g.handNumber += 1;
  g.hands = [];
  g.tossed = [];
  for (let seat = 0; seat < g.count; seat += 1) {
    // A player who is out gets no cards, and neither does a finished player
    // with nobody left to back.
    const player = g.players[seat];
    const plays =
      player && !player.out && (!player.finished || player.assist !== null || player.needAssistChoice);
    g.hands.push(plays ? g.deck.splice(0, size) : []);
    g.tossed.push(false);
  }

  g.turnSeat = (g.dealer + 1) % g.count;
  const first = nextSeatInPlay(g, g.dealer);
  if (first !== null) g.turnSeat = first;
  g.selection = {};
  g.splitAlloc = {};
  logEvent(g, `New hand dealt by ${seatLabel(g, g.dealer)}: ${size} cards each.`);
}

// A team has finished when every seat on it has either brought all four marbles
// home or left the game by the mercy rule.
function teamSeatsOf(g, team) {
  return g.players.filter((p) => p.team === team);
}

function teamDone(g, team) {
  return teamSeatsOf(g, team).every((p) => p.finished || p.out);
}

// A team wins when every seat on it is finished or out and at least one of
// those seats brought its marbles home. A team whose seats are all out has
// nobody home and cannot win.
function teamWon(g, team) {
  const seats = teamSeatsOf(g, team);
  return seats.every((p) => p.finished || p.out) && seats.some((p) => p.finished);
}

// When a team became complete: the table order of the last seat to finish or go
// out. Only used as a fallback when two teams complete in the same check.
function teamDoneAt(g, team) {
  return teamSeatsOf(g, team).reduce((max, p) => Math.max(max, p.doneAt || 0), 0);
}

// The end of a game. The winner is the first team to get every marble home.
// A team with every seat out is eliminated; the last team still able to play
// wins by walkover. If every team is out, the team that went out first is the
// fallback. Marble counts and Gotchas are never compared.
function checkGameOver(g) {
  if (g.phase === 'over') return true;
  const teams = [...new Set(g.players.map((p) => p.team))];
  const done = teams.filter((team) => teamDone(g, team));
  const won = teams.filter((team) => teamWon(g, team));
  const firstDone = (list) =>
    list.slice().sort((a, b) => teamDoneAt(g, a) - teamDoneAt(g, b) || a - b)[0];
  let winner = null;
  if (won.length) {
    winner = firstDone(won);
  } else {
    const remaining = teams.filter((team) => !done.includes(team));
    if (remaining.length === 0) {
      // Every team is out: a weird state, so the first team to complete goes down
      // as the winner rather than comparing anything else.
      winner = firstDone(teams);
    } else if (remaining.length === 1 && done.length > 0) {
      // Only one team can still bring its marbles home.
      winner = remaining[0];
    } else {
      return false;
    }
  }
  g.phase = 'over';
  g.winnerTeam = winner;
  logEvent(g, `${teamName(winner, g.count, g.teamSetup)} win the game!`);
  return true;
}

// The mercy rule: two throw-ins in a row and the player leaves the game on the
// next hand, whatever the cards are. Their marbles go back to the bay, their
// cards are never dealt, and the deal moves on if they held it. Returns true
// when anyone went out. House rules can turn the mercy rule off: nobody then
// leaves the game, however many hands they throw in.
function applyMercy(g) {
  if (!g.mercyRule) return false;
  const leaving = g.players.filter(
    (player) => !player.finished && !player.out && player.throwStreak >= MERCY_THROW_INS
  );
  if (!leaving.length) return false;
  for (const player of leaving) {
    player.out = true;
    player.doneAt = (g.doneSeq = (g.doneSeq || 0) + 1);
    player.mercyEarned += 1;
    player.throwStreak = 0;
    player.playedThisHand = false;
    player.needAssistChoice = false;
    player.assist = null;
    for (const marble of player.marbles) {
      marble.zone = 'base';
      marble.p = -1;
    }
    if (g.hands[player.seat] && g.hands[player.seat].length) {
      g.discarded += g.hands[player.seat].length;
      g.hands[player.seat] = [];
    }
    logEvent(g, `${player.name}: out - mercy rule.`);
  }
  // A dealer who leaves hands the deck to the next seat still in the game.
  const dealer = g.players[g.dealer];
  if (dealer && dealer.out) {
    const next = nextSeatInPlay(g, g.dealer);
    if (next !== null) g.dealer = next;
  }
  rerouteAssists(g);
  checkGameOver(g);
  return true;
}

// The deal is a short table phase, so the screen ends it once the cards have
// been dealt out rather than leaving the table held forever.
export function finishDealing(g) {
  if (!g || !g.dealing) return false;
  g.dealing = false;
  return true;
}

// Pausing suspends every clock, bot and play: nothing moves until it is lifted.
export function setPaused(g, on) {
  if (!g || g.phase !== 'playing') return Boolean(g && g.paused);
  const next = Boolean(on);
  if (next === Boolean(g.paused)) return next;
  g.paused = next;
  logEvent(g, next ? 'The table is paused.' : 'Play resumes.');
  return next;
}

function endHand(g) {
  if (g.phase === 'over') return;
  // The four-player cadence repeats every third hand, six, six, five. The
  // dealer stays put for the whole deck: only a fresh deck passes the deal on
  // (see dealHand), so a dealership is a deck, not a hand count.
  if (g.count === 4) g.handCycle = (g.handCycle + 1) % HAND_CYCLE_4P.length;
  dealHand(g);
}

// ---------------------------------------------------------------- helpers

export function controlSeatOf(g, seat) {
  const player = g.players[seat];
  if (!player || player.out) return null;
  if (!player.finished) return seat;
  const assist = player.assist;
  if (assist === null || assist === undefined) return null;
  const target = g.players[assist];
  return target && !target.out ? assist : null;
}

function remainingPlayable(g, seat) {
  const player = g.players[seat];
  if (!player || player.out) return false;
  // A finished player plays on only through a partner they can back.
  if (player.finished && controlSeatOf(g, seat) === null && !player.needAssistChoice) return false;
  const hand = g.hands[seat] || [];
  return hand.length > 0 && !g.tossed[seat];
}

export function advanceTurn(g) {
  if (g.phase === 'over') return;
  let seat = g.turnSeat;
  for (let i = 0; i < g.count; i += 1) {
    seat = (seat + 1) % g.count;
    if (remainingPlayable(g, seat)) {
      g.turnSeat = seat;
      g.selection[seat] = null;
      g.splitAlloc[seat] = [];
      return;
    }
  }
  endHand(g);
}

function applyPlan(g, ownerSeat, plan) {
  const owner = g.players[ownerSeat];
  const marble = owner.marbles.find((m) => m.id === plan.marbleId);
  if (!marble) return [];
  const events = [];
  events.push({
    type: 'move',
    seat: ownerSeat,
    marble: marble.id,
    from: { zone: marble.zone, p: marble.p },
    path: plan.path.map((step) => ({ zone: step.zone, p: step.p })),
  });
  const end = plan.path[plan.path.length - 1];
  marble.zone = end.zone;
  marble.p = end.p;

  for (const victim of plan.captures) {
    const target = g.players[victim.seat].marbles.find((m) => m.id === victim.id);
    if (!target || target.zone === 'done' || target.zone === 'base') continue;
    events.push({
      type: 'capture',
      // by: the marble that did the killing, so the screen can light its
      // owner's colour without guessing from whose turn it was.
      by: ownerSeat,
      seat: victim.seat,
      marble: target.id,
      from: { zone: target.zone, p: target.p },
    });
    target.zone = 'base';
    target.p = -1;
    owner.captures += 1;
  }
  return events;
}

function applySwap(g, ownerSeat, plan) {
  const mine = g.players[ownerSeat].marbles.find((m) => m.id === plan.own.id);
  const theirs = g.players[plan.target.seat].marbles.find((m) => m.id === plan.target.id);
  if (!mine || !theirs) return [];
  const events = [{
    type: 'swap',
    a: { seat: ownerSeat, marble: mine.id, from: { zone: mine.zone, p: mine.p }, to: { zone: 'track', p: plan.own.p } },
    b: {
      seat: plan.target.seat,
      marble: theirs.id,
      from: { zone: theirs.zone, p: theirs.p },
      to: { zone: 'track', p: plan.target.p },
    },
  }];
  mine.p = plan.own.p;
  theirs.p = plan.target.p;
  return events;
}

function rerouteAssists(g) {
  for (const player of g.players) {
    if (!player.finished) continue;
    const hasTarget = player.assist !== null && player.assist !== undefined;
    if (hasTarget) {
      const target = g.players[player.assist];
      if (target && !target.finished && !target.out) continue;
    } else if (!player.needAssistChoice) {
      continue;
    }
    const mates = g.players.filter(
      (p) => p.team === player.team && p.seat !== player.seat && !p.finished && !p.out
    );
    if (mates.length === 1) {
      player.assist = mates[0].seat;
      player.needAssistChoice = false;
      logEvent(g, `${player.name} now backs ${mates[0].name}.`);
    } else if (mates.length > 1) {
      player.assist = null;
      player.needAssistChoice = true;
    } else {
      player.assist = null;
      player.needAssistChoice = false;
    }
  }
}

function finishPlayer(g, player) {
  player.finished = true;
  player.doneAt = (g.doneSeq = (g.doneSeq || 0) + 1);
  player.throwStreak = 0;
  player.playedThisHand = false;
  player.needAssistChoice = false;
  player.assist = null;
  if (g.hands[player.seat] && g.hands[player.seat].length > 0) {
    g.discarded += g.hands[player.seat].length;
    g.hands[player.seat] = [];
  }
  logEvent(g, `${player.name} brings all four marbles home!`);

  rerouteAssists(g);

  // A partner who is out cannot be backed; the seat plays on alone instead.
  const mates = g.players.filter(
    (p) => p.team === player.team && p.seat !== player.seat && !p.finished && !p.out
  );
  if (mates.length === 1) {
    player.assist = mates[0].seat;
    logEvent(g, `${player.name} silently takes over ${mates[0].name}'s marbles.`);
  } else if (mates.length > 1) {
    player.needAssistChoice = true;
  }

  checkGameOver(g);
}

// Home is the four-hole row itself: a marble is home as soon as it parks in a
// hole, and a player is home once all four holes are filled. Holes hold one
// marble each, so four marbles in the row is exactly four holes filled.
function checkPlayerDone(g, controlSeat) {
  const player = g.players[controlSeat];
  if (!player || player.finished) return;
  if (player.marbles.every((m) => m.zone === 'home' || m.zone === 'done')) finishPlayer(g, player);
}

// ---------------------------------------------------------------- actions

export function setSelection(g, seat, cardIdx, key) {
  if (!g.players[seat]) return;
  if (cardIdx === null || cardIdx === undefined) {
    g.selection[seat] = null;
    g.splitAlloc[seat] = [];
    return;
  }
  g.selection[seat] = { cardIdx, key: key || null };
  if (key !== 'split') g.splitAlloc[seat] = [];
}

export function setSplitAlloc(g, seat, alloc) {
  g.splitAlloc[seat] = Array.isArray(alloc) ? alloc.slice(0, 7) : [];
}

export function playOption(g, seat, cardIdx, key, alloc) {
  if (g.phase !== 'playing') return { ok: false, error: 'The game is over.' };
  if (g.dealing) return { ok: false, error: 'The cards are still being dealt.' };
  if (g.paused) return { ok: false, error: 'The table is paused.' };
  if (g.turnSeat !== seat) return { ok: false, error: 'It is not your turn.' };
  const hand = g.hands[seat] || [];
  const card = hand[cardIdx];
  if (!card) return { ok: false, error: 'That card is not in your hand.' };
  const player = g.players[seat];
  if (!player || player.out) return { ok: false, error: 'You are out of the game.' };
  if (player.needAssistChoice) return { ok: false, error: 'Pick a partner to assist first.' };

  const controlSeat = controlSeatOf(g, seat);
  if (controlSeat === null || controlSeat === undefined) return { ok: false, error: 'Nobody to play for.' };

  const kind = kindOf(card);
  const events = [];
  let leftBase = false;

  if (kind === 'seven' && key === 'split') {
    const list = Array.isArray(alloc) ? alloc : [];
    if (list.length !== 7) return { ok: false, error: 'All seven steps must be assigned.' };
    const info = R.splitAllocInfo(g, seat, controlSeat, list);
    if (!info.valid) return { ok: false, error: 'That step split is not legal.' };
    for (const id of list) {
      const found = R.findMarbleIn(g, id);
      if (!found) return { ok: false, error: 'Unknown marble.' };
      const plan = R.planForward(g, controlSeat, found.marble, 1);
      if (!plan) return { ok: false, error: 'Illegal step.' };
      events.push(...applyPlan(g, controlSeat, plan));
    }
  } else {
    const options = R.optionsForCard(g, seat, cardIdx, { controlSeat });
    const option = options.find((o) => o.key === key);
    if (!option) return { ok: false, error: 'That move is not legal.' };

    if (option.type === 'swap') {
      const mine = g.players[controlSeat].marbles.find((m) => m.id === option.marble);
      const targetSeat = option.targetSeat;
      const theirs = g.players[targetSeat].marbles.find((m) => m.id === option.target);
      const plan = R.planSwap(g, controlSeat, mine, targetSeat, theirs);
      if (!plan) return { ok: false, error: 'That swap is not legal.' };
      events.push(...applySwap(g, controlSeat, plan));
      logEvent(g, `${player.name} swaps ${g.players[controlSeat].name}'s ${option.short} marble with ${g.players[targetSeat].name}.`);
    } else {
      let plan = null;
      if (option.type === 'exit') {
        plan = R.planExit(g, controlSeat);
        leftBase = true;
      } else if (option.type === 'back') {
        const marble = g.players[controlSeat].marbles.find((m) => m.id === option.marble);
        plan = R.planBackward(g, controlSeat, marble, 4);
      } else {
        const marble = g.players[controlSeat].marbles.find((m) => m.id === option.marble);
        plan = R.planForward(g, controlSeat, marble, option.steps);
      }
      if (!plan) return { ok: false, error: 'That move is not legal.' };
      events.push(...applyPlan(g, controlSeat, plan));
    }
  }

  hand.splice(cardIdx, 1);
  g.discarded += 1;
  g.selection[seat] = null;
  g.splitAlloc[seat] = [];
  // A legal play in this hand clears any run of throw-ins for that player and
  // marks that they played, so a throw-in later in this hand does not count.
  player.throwStreak = 0;
  player.playedThisHand = true;
  if (leftBase) {
    logEvent(g, `${g.players[controlSeat].name} leaves base.`);
  }

  const targetName = controlSeat === seat ? '' : ` for ${g.players[controlSeat].name}`;
  logEvent(g, `${player.name} plays ${cardLabel(card)}${targetName}.`);
  // The phone's own line is shorter than the log's: a waiting player only needs
  // the card and who played it, not who it was played for.
  g.lastPlay = { seat: player.seat, text: `${player.name} played ${cardLabel(card)}` };

  checkPlayerDone(g, controlSeat);
  if (g.phase !== 'over') advanceTurn(g);

  return { ok: true, events, card };
}

export function tossHand(g, seat) {
  if (g.phase !== 'playing') return { ok: false, error: 'The game is over.' };
  if (g.dealing) return { ok: false, error: 'The cards are still being dealt.' };
  if (g.paused) return { ok: false, error: 'The table is paused.' };
  if (g.turnSeat !== seat) return { ok: false, error: 'It is not your turn.' };
  const player = g.players[seat];
  if (!player || player.out) return { ok: false, error: 'You are out of the game.' };
  const controlSeat = controlSeatOf(g, seat);
  if (R.hasAnyMove(g, seat, controlSeat)) return { ok: false, error: 'You have a legal move - you must play.' };

  const count = (g.hands[seat] || []).length;
  g.discarded += count;
  g.hands[seat] = [];
  g.tossed[seat] = true;
  g.selection[seat] = null;
  g.splitAlloc[seat] = [];
  // One throw-in counts per hand, and only when the player played no card at
  // all in that hand. A card played earlier this hand already cleared the run
  // and marks the hand as played, so this throw-in does not count for mercy.
  // With the mercy rule off (house rules), no throw-in counts at all.
  player.throwIns += 1;
  if (!g.mercyRule) {
    logEvent(g, `${player.name}: no legal play - throw in.`);
    g.lastPlay = {
      seat: player.seat,
      text: `${player.name}: no legal play - throw in`,
    };
  } else if (player.playedThisHand) {
    logEvent(g, `${player.name}: no legal play - throw in (played this hand, no mercy count).`);
    g.lastPlay = {
      seat: player.seat,
      text: `${player.name}: no legal play - throw in`,
    };
  } else {
    player.throwStreak = Math.min(MERCY_THROW_INS, player.throwStreak + 1);
    const streak = player.throwStreak;
    const outNext = streak >= MERCY_THROW_INS;
    logEvent(g, `${player.name}: no legal play - throw in ${streak} of ${MERCY_THROW_INS}.`);
    if (outNext) logEvent(g, `${player.name} is out on the next hand - mercy rule.`);
    g.lastPlay = {
      seat: player.seat,
      text: `${player.name}: no legal play - throw in ${streak} of ${MERCY_THROW_INS}${outNext ? ' - out next hand' : ''}`,
    };
  }
  advanceTurn(g);
  return { ok: true };
}

export function chooseAssist(g, seat, targetSeat) {
  const player = g.players[seat];
  if (!player || player.out || !player.finished) return { ok: false, error: 'Only finished players pick a partner.' };
  const target = g.players[targetSeat];
  if (!target || target.finished || target.out || target.team !== player.team || target.seat === seat) {
    return { ok: false, error: 'Pick a teammate who is still playing.' };
  }
  player.assist = targetSeat;
  player.needAssistChoice = false;
  logEvent(g, `${player.name} silently backs ${target.name}.`);
  return { ok: true };
}

// ---------------------------------------------------------------- views

// The squares a legal move will cross, used only by the acting phone's private
// path preview. This never enters publicView, so the table cannot read a card
// off the big screen before it is played.
function optionPath(g, controlSeat, option) {
  if (option.type === 'exit') return R.planExit(g, controlSeat);
  const owner = g.players[controlSeat];
  const marble = owner.marbles.find((m) => m.id === option.marble);
  if (!marble) return null;
  if (option.type === 'back') return R.planBackward(g, controlSeat, marble, 4);
  if (option.type === 'step') return R.planForward(g, controlSeat, marble, option.steps);
  return null;
}

export function personalView(g, seat) {
  const player = g.players[seat];
  const controlSeat = controlSeatOf(g, seat);
  const isTurn = g.turnSeat === seat && g.phase === 'playing';
  const hand = g.hands[seat] || [];

  let cards = [];
  let canToss = false;
  if (isTurn) {
    cards = hand.map((card, idx) => ({
      idx,
      card,
      options: controlSeat === null || controlSeat === undefined
        ? []
        : R.optionsForCard(g, seat, idx, { controlSeat }).map((option) => {
            const plan = optionPath(g, controlSeat, option);
            return plan ? { ...option, path: plan.path } : option;
          }),
    }));
    const hasMove = cards.some((c) => c.options.length > 0);
    canToss = !hasMove && !player.needAssistChoice && !player.out;
  }

  const selection = g.selection[seat] || null;
  let split = null;
  if (isTurn && selection && selection.key === 'split' && controlSeat !== null) {
    const alloc = g.splitAlloc[seat] || [];
    const info = R.splitAllocInfo(g, seat, controlSeat, alloc);
    split = {
      alloc,
      remaining: Math.max(0, 7 - alloc.length),
      canAdd: info.canAdd,
      // Which marbles are even in play, so the phone can leave base and gate
      // marbles out of the step picker instead of listing them as targets.
      active: info.active,
      valid: info.valid,
      complete: alloc.length === 7 && info.valid,
    };
  }

  const teammates = g.players
    .filter((p) => p.team === player.team && p.seat !== seat && !p.finished && !p.out)
    .map((p) => ({ seat: p.seat, name: p.name }));

  return {
    seat,
    name: player.name,
    color: player.color,
    team: player.team,
    teamSetup: g.teamSetup,
    teamCount: g.teamCount,
    mercyRule: g.mercyRule,
    finished: player.finished,
    isTurn,
    controlSeat,
    controlName: controlSeat === null || controlSeat === undefined ? null : g.players[controlSeat].name,
    hand,
    cards,
    canToss,
    out: Boolean(player.out),
    throwStreak: player.throwStreak,
    // True when this player already played a card in the current hand, so a
    // throw-in now is not a mercy-rule throw-in.
    playedThisHand: Boolean(player.playedThisHand),
    assist: player.assist,
    needAssistChoice: Boolean(player.finished && player.needAssistChoice),
    teammates,
    selection,
    split,
    handNumber: g.handNumber,
    handSize: g.handSize,
  };
}

// `turnLeftMs` is filled in by the screen's own clock: the engine keeps no time,
// and the acting phone draws the same deadline the TV is showing.
export function publicView(g, opts = {}) {
  return {
    phase: g.phase,
    count: g.count,
    teamSetup: g.teamSetup,
    teamCount: g.teamCount,
    // The house rule in force for this match: false means the mercy rule is off.
    mercyRule: g.mercyRule,
    turnSeat: g.turnSeat,
    dealer: g.dealer,
    // The dealer's name and colour travel with every state, so the TV and every
    // phone can name the dealer without guessing at the seats.
    dealerName: seatLabel(g, g.dealer),
    dealerColor: COLOR_NAMES[((g.dealer % COLOR_NAMES.length) + COLOR_NAMES.length) % COLOR_NAMES.length],
    handNumber: g.handNumber,
    handSize: g.handSize,
    deckLeft: g.deck.length,
    discarded: g.discarded,
    winnerTeam: g.winnerTeam,
    paused: Boolean(g.paused),
    dealing: Boolean(g.dealing),
    dealSeq: g.dealSeq || 0,
    turnLeftMs: typeof opts.turnLeftMs === 'number' ? opts.turnLeftMs : null,
    players: g.players.map((p) => ({
      seat: p.seat,
      name: p.name,
      color: p.color,
      team: p.team,
      finished: p.finished,
      out: Boolean(p.out),
      home: p.marbles.filter((m) => m.zone === 'home' || m.zone === 'done').length,
      base: p.marbles.filter((m) => m.zone === 'base').length,
      onTrack: p.marbles.filter((m) => m.zone === 'track').length,
      inHomeRow: p.marbles.filter((m) => m.zone === 'home').length,
      assist: p.assist,
      captures: p.captures,
      handCount: (g.hands[p.seat] || []).length,
      tossed: Boolean(g.tossed[p.seat]),
    })),
    // The one move a phone shows under the acting player: shorter than the log
    // line, but it names the card and who played it, and the seat gives the
    // phone the colour to put beside it.
    lastPlay: g.lastPlay ? { seat: g.lastPlay.seat, text: g.lastPlay.text } : null,
    // The panel log is the tall, quiet part of the side rail on a TV, so it
    // carries more history than a phone-sized list would ever show.
    log: g.log.slice(-14).map((entry) => entry.text),
    marbles: g.players.map((p) => p.marbles.map((m) => ({ id: m.id, zone: m.zone, p: m.p }))),
  };
}
