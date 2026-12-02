// Bot manners. Every bot seat is played with one of three habits, so a table of
// bots always shows all of them: the seat number picks the habit and that seat
// keeps it for the evening. The numbers below are weights for a roll, not rules
// of the game — they only decide how often a bot reaches for one move over
// another. The one absolute rule is shared by all three: a bot never knocks its
// own partner home while it has any other legal move.

import { controlSeatOf, personalView } from './engine.js';
import {
  applyPlanToSim,
  findMarbleIn,
  findSplitAlloc,
  makeSim,
  mod,
  planBackward,
  planExit,
  planForward,
  trackCell,
} from './rules.js';

export const BOT_STYLES = [
  {
    id: 'balanced',
    label: 'Balanced',
    capture: 9, // per rival marble sent home
    progress: 0.06, // extra per hole the victim had already covered
    exit: 3, // a marble out of base
    home: 10, // a marble delivered to the gate
    risk: 1, // per rival that could land on the new hole
    swap: 2, // the pull of a jack swap
  },
  {
    id: 'protective',
    label: 'Protective',
    capture: 4,
    progress: 0.03,
    exit: 5,
    home: 15,
    risk: 5,
    swap: 0.5,
  },
  {
    id: 'angry',
    label: 'Angry',
    capture: 20,
    progress: 0.1,
    exit: 2,
    home: 8,
    risk: 0.2,
    swap: 6,
  },
];

export function botStyleFor(seat) {
  const index = Math.abs(Number(seat) || 0) % BOT_STYLES.length;
  return BOT_STYLES[index];
}

export function styleById(id) {
  return BOT_STYLES.find((style) => style.id === id) || BOT_STYLES[0];
}

function planForOption(g, controlSeat, option) {
  const owner = g.players[controlSeat];
  if (option.type === 'exit') return planExit(g, controlSeat);
  if (option.type === 'back') {
    const marble = owner.marbles.find((m) => m.id === option.marble);
    return planBackward(g, controlSeat, marble, 4);
  }
  if (option.type === 'step') {
    const marble = owner.marbles.find((m) => m.id === option.marble);
    return planForward(g, controlSeat, marble, option.steps);
  }
  return null;
}

// How many rival marbles sit one card behind this hole: 1 to 13 holes back, so
// anything from a step to a king could land there. Deliberately coarse — this
// is a bot's hunch about being caught, not a rule.
function threatCount(g, controlSeat, p) {
  const owner = g.players[controlSeat];
  const target = trackCell(owner, p, g.trackLength);
  let count = 0;
  for (const rival of g.players) {
    if (rival.team === owner.team) continue;
    for (const marble of rival.marbles) {
      if (marble.zone !== 'track') continue;
      const gap = mod(target - trackCell(rival, marble.p, g.trackLength), g.trackLength);
      if (gap >= 1 && gap <= 13) count += 1;
    }
  }
  return count;
}

// A 7 is seven separate steps, so a step can knock a partner home partway
// through. The search is asked for a walk that leaves partners alone; the plain
// walk is used only when no such walk exists, and then the move is a partner
// move like any other.
function scoreSplit(g, seat, controlSeat, style) {
  const owner = g.players[controlSeat];
  const sparesPartner = (plan) => !plan.captures.some((v) => g.players[v.seat].team === owner.team);
  const safe = findSplitAlloc(g, seat, controlSeat, 7, sparesPartner);
  const alloc = safe || findSplitAlloc(g, seat, controlSeat, 7);
  if (!alloc) return null;

  const sim = makeSim(g);
  let score = 3;
  for (const id of alloc) {
    const found = findMarbleIn(sim, id);
    if (!found) return null;
    const plan = planForward(sim, controlSeat, found.marble, 1);
    if (!plan) return null;
    for (const victim of plan.captures) {
      if (g.players[victim.seat].team === owner.team) continue;
      score += style.capture + Math.max(0, victim.marble.p) * style.progress;
    }
    const end = plan.path[plan.path.length - 1];
    if (end.zone === 'done' || end.zone === 'home') score += style.home;
    applyPlanToSim(sim, plan);
  }
  return { score: Math.max(0.1, score), friendly: !safe, alloc };
}

// How much a bot fancies one legal move. `friendly` marks the moves that would
// send a partner's marble home, which are kept only as a last resort.
export function scoreOption(g, seat, controlSeat, option, style) {
  const owner = g.players[controlSeat];
  if (option.type === 'split') return scoreSplit(g, seat, controlSeat, style);

  if (option.type === 'swap') {
    const rival = g.players[option.targetSeat];
    const mine = owner.marbles.find((m) => m.id === option.marble);
    const theirs = rival.marbles.find((m) => m.id === option.target);
    if (!mine || !theirs) return null;
    // A jack is worth most when it carries a marble further up its own track.
    const gain = Math.max(0, theirs.p - mine.p);
    return {
      score: Math.max(0.1, 1 + style.swap + gain * style.progress),
      friendly: rival.team === owner.team,
    };
  }

  const plan = planForOption(g, controlSeat, option);
  if (!plan) return null;

  let score = 1;
  let friendly = false;
  for (const victim of plan.captures) {
    if (g.players[victim.seat].team === owner.team) {
      friendly = true;
      continue;
    }
    // Sending a marble well down the track home hurts more than a fresh one.
    score += style.capture + Math.max(0, victim.marble.p) * style.progress;
  }

  const end = plan.path[plan.path.length - 1];
  if (end.zone === 'done' || end.zone === 'home') score += style.home;
  else score -= threatCount(g, controlSeat, end.p) * style.risk;
  if (option.type === 'exit') score += style.exit;

  return { score: Math.max(0.1, score), friendly };
}

// Which move a bot plays this turn, or null when the hand has nothing playable
// (the caller throws the hand in). `rng` exists so tests can pin the roll.
export function botChoice(g, seat, style, rng = Math.random) {
  const view = personalView(g, seat);
  const control = controlSeatOf(g, seat);
  if (control === null || control === undefined) return null;

  const partners = [];
  const others = [];
  for (const card of view.cards) {
    for (const option of card.options) {
      const value = scoreOption(g, seat, control, option, style);
      if (!value) continue;
      const entry = { cardIdx: card.idx, option, weight: value.score, alloc: value.alloc || null };
      (value.friendly ? partners : others).push(entry);
    }
  }

  // Never send a partner home while another legal move exists.
  const pool = others.length ? others : partners;
  if (pool.length === 0) return null;

  const total = pool.reduce((sum, item) => sum + item.weight, 0);
  let roll = rng() * total;
  let pick = pool[pool.length - 1];
  for (const item of pool) {
    roll -= item.weight;
    if (roll <= 0) {
      pick = item;
      break;
    }
  }

  const alloc = pick.alloc || (pick.option.type === 'split' ? findSplitAlloc(g, seat, control, 7) : null);
  if (pick.option.type === 'split' && !alloc) return null;
  return { cardIdx: pick.cardIdx, key: pick.option.key, alloc };
}
