// Pure rule engine: marble positions, legality of card plays, and step simulation.
// Nothing in here mutates game state except the explicit sim/apply helpers.

import { HOME_HOLES } from './config.js';
import { kindOf, isGetOutKind } from './cards.js';

export function mod(n, m) {
  return ((n % m) + m) % m;
}

export function goalP(trackLength) {
  return trackLength + HOME_HOLES - 1;
}

export function trackCell(player, p, trackLength) {
  return mod(player.startIndex + p, trackLength);
}

// Map track cell index -> occupants [{ seat, id, marble }]
export function trackOccupancy(g) {
  const map = new Map();
  for (const player of g.players) {
    for (const marble of player.marbles) {
      if (marble.zone !== 'track') continue;
      const cell = trackCell(player, marble.p, g.trackLength);
      let list = map.get(cell);
      if (!list) {
        list = [];
        map.set(cell, list);
      }
      list.push({ seat: player.seat, id: marble.id, marble });
    }
  }
  return map;
}

function ownHomePositions(g, seat) {
  const set = new Set();
  for (const marble of g.players[seat].marbles) {
    // Every parked marble holds its hole, the deepest one included, so two
    // marbles never share a home hole.
    if (marble.zone === 'home' || marble.zone === 'done') set.add(marble.p);
  }
  return set;
}

// Plan a clockwise move of `steps` holes for one marble.
// Returns { path: [{zone,p}], captures: [{seat,id}] } or null when illegal.
export function planForward(g, ownerSeat, marble, steps, opts = {}) {
  if (!marble || (marble.zone !== 'track' && marble.zone !== 'home')) return null;
  if (!Number.isInteger(steps) || steps <= 0) return null;

  const T = g.trackLength;
  const goal = goalP(T);
  const owner = g.players[ownerSeat];
  const occupancy = trackOccupancy(g);
  const homeOwned = ownHomePositions(g, ownerSeat);
  const p0 = marble.p;
  const usedMarble = marble.id;
  const path = [];
  const captures = [];
  const captured = new Set();

  for (let k = 1; k <= steps; k += 1) {
    const q = p0 + k;
    if (q > goal) return null; // cannot overshoot the home gate, exact counts only

    if (q >= T) {
      // Your own home row is a wall: a marble may not land on a parked marble
      // and may not hop over one either, even to reach a free hole further in.
      // Every place in the row is counted into exactly; a gap is closed by
      // stepping the parked marble one hole inward, not by leaping past it.
      if (homeOwned.has(q)) return null;
      path.push({ zone: 'home', p: q });
      if (k === steps && q === goal) path.push({ zone: 'done', p: q });
    } else {
      const cell = trackCell(owner, q, T);
      const here = occupancy.get(cell) || [];
      if (here.some((o) => o.seat === ownerSeat && o.id !== usedMarble)) return null; // no self passing
      if (k === steps || opts.captureOnPass) {
        for (const other of here) {
          if (other.seat === ownerSeat || captured.has(other.id)) continue;
          captured.add(other.id);
          captures.push(other);
        }
      }
      path.push({ zone: 'track', p: q });
    }
  }

  return { path, captures, marbleId: usedMarble };
}

// Plan a counter clockwise move. Home marbles are immune and never move backwards.
export function planBackward(g, ownerSeat, marble, steps = 4) {
  if (!marble || marble.zone !== 'track') return null;
  const T = g.trackLength;
  const owner = g.players[ownerSeat];
  const occupancy = trackOccupancy(g);
  let q = marble.p;
  const path = [];

  for (let k = 1; k <= steps; k += 1) {
    q = mod(q - 1, T);
    const cell = trackCell(owner, q, T);
    const here = occupancy.get(cell) || [];
    if (here.some((o) => o.seat === ownerSeat && o.id !== marble.id)) return null;
    path.push({ zone: 'track', p: q });
  }

  const cell = trackCell(owner, q, T);
  const here = occupancy.get(cell) || [];
  return { path, captures: here.filter((o) => o.seat !== ownerSeat), marbleId: marble.id };
}

// Get out of base onto the coloured start spot. Any marble already sitting there is knocked home.
export function planExit(g, ownerSeat) {
  const owner = g.players[ownerSeat];
  const marble = owner.marbles.find((m) => m.zone === 'base');
  if (!marble) return null;
  const cell = trackCell(owner, 0, g.trackLength);
  const here = trackOccupancy(g).get(cell) || [];
  if (here.some((o) => o.seat === ownerSeat)) return null; // own marble blocks our start spot
  return {
    path: [{ zone: 'track', p: 0 }],
    captures: here.filter((o) => o.seat !== ownerSeat),
    marbleId: marble.id,
  };
}

// Jack swap: exchange the perimeter position of one of your marbles with another player's.
export function planSwap(g, ownerSeat, ownMarble, targetSeat, targetMarble) {
  if (!ownMarble || !targetMarble) return null;
  if (ownMarble.zone !== 'track' || targetMarble.zone !== 'track') return null;
  if (ownerSeat === targetSeat) return null;
  const T = g.trackLength;
  const ownCell = trackCell(g.players[ownerSeat], ownMarble.p, T);
  const targetCell = trackCell(g.players[targetSeat], targetMarble.p, T);
  return {
    own: {
      seat: ownerSeat,
      id: ownMarble.id,
      from: ownCell,
      to: targetCell,
      p: mod(targetCell - g.players[ownerSeat].startIndex, T),
    },
    target: {
      seat: targetSeat,
      id: targetMarble.id,
      from: targetCell,
      to: ownCell,
      p: mod(ownCell - g.players[targetSeat].startIndex, T),
    },
  };
}

// ---------------------------------------------------------------- simulation

export function makeSim(g) {
  return {
    trackLength: g.trackLength,
    players: g.players.map((player) => ({
      seat: player.seat,
      startIndex: player.startIndex,
      marbles: player.marbles.map((m) => ({ id: m.id, idx: m.idx, zone: m.zone, p: m.p })),
    })),
  };
}

export function cloneSim(sim) {
  return {
    trackLength: sim.trackLength,
    players: sim.players.map((player) => ({
      seat: player.seat,
      startIndex: player.startIndex,
      marbles: player.marbles.map((m) => ({ id: m.id, idx: m.idx, zone: m.zone, p: m.p })),
    })),
  };
}

export function findMarbleIn(container, id) {
  for (const player of container.players) {
    for (const marble of player.marbles) {
      if (marble.id === id) return { seat: player.seat, player, marble };
    }
  }
  return null;
}

export function applyPlanToSim(sim, plan) {
  const found = findMarbleIn(sim, plan.marbleId);
  if (!found) return [];
  const end = plan.path[plan.path.length - 1];
  found.marble.zone = end.zone;
  found.marble.p = end.p;
  const captured = [];
  for (const victim of plan.captures) {
    const target = findMarbleIn(sim, victim.id);
    if (target) {
      target.marble.zone = 'base';
      target.marble.p = -1;
      captured.push(victim.id);
    }
  }
  return captured;
}

function simKey(sim, ownerSeat, remaining) {
  const marbles = sim.players[ownerSeat].marbles;
  let key = String(remaining);
  for (const m of marbles) key += `|${m.zone[0]}${m.p}`;
  return key;
}

// Assign exactly `total` forward steps across the player's marbles, all legal.
// `stepFilter` can refuse a single step (the bots use it to keep a 7 off their
// own partner) without changing what counts as a legal allocation.
export function findSplitAlloc(g, seat, ownerSeat, total = 7, stepFilter = null) {
  const sim = makeSim(g);
  const out = [];
  const seen = new Set();

  function dfs(state, remaining) {
    if (remaining === 0) return true;
    const key = simKey(state, ownerSeat, remaining);
    if (seen.has(key)) return false;
    seen.add(key);
    for (const marble of state.players[ownerSeat].marbles) {
      if (!inPlayMarble(marble)) continue;
      const plan = planForward(state, ownerSeat, marble, 1);
      if (!plan) continue;
      if (stepFilter && !stepFilter(plan)) continue;
      const next = cloneSim(state);
      applyPlanToSim(next, plan);
      out.push(marble.id);
      if (dfs(next, remaining - 1)) return true;
      out.pop();
    }
    return false;
  }

  return dfs(sim, total) ? out.slice() : null;
}

// A step can only be spent on a marble that is actually in play: base marbles
// and marbles already sitting on the gate are never 7 targets.
export function inPlayMarble(marble) {
  return Boolean(marble && (marble.zone === 'track' || marble.zone === 'home'));
}

// Validate a step allocation and report which marbles may take one more step.
export function splitAllocInfo(g, seat, ownerSeat, alloc) {
  const sim = makeSim(g);
  const list = Array.isArray(alloc) ? alloc : [];
  let valid = true;

  for (const id of list) {
    const found = findMarbleIn(sim, id);
    if (!found || found.seat !== ownerSeat || !inPlayMarble(found.marble)) {
      valid = false;
      break;
    }
    const plan = planForward(sim, ownerSeat, found.marble, 1);
    if (!plan) {
      valid = false;
      break;
    }
    applyPlanToSim(sim, plan);
  }

  const active = {};
  const canAdd = {};
  for (const marble of sim.players[ownerSeat].marbles) {
    active[marble.id] = inPlayMarble(marble);
    canAdd[marble.id] = active[marble.id] && Boolean(planForward(sim, ownerSeat, marble, 1));
  }
  if (!valid || list.length >= 7) {
    for (const id of Object.keys(canAdd)) canAdd[id] = false;
  }

  return { valid, used: list.length, remaining: 7 - list.length, active, canAdd, sim };
}

// ---------------------------------------------------------------- card options

function marbleName(marble) {
  return `M${(marble.idx || 0) + 1}`;
}

export function optionsForCard(g, seat, cardIdx, ctx) {
  const card = (g.hands[seat] || [])[cardIdx];
  const ownerSeat = ctx && ctx.controlSeat;
  if (!card || ownerSeat === null || ownerSeat === undefined) return [];

  const player = g.players[seat];
  const owner = g.players[ownerSeat];
  const kind = kindOf(card);
  const opts = [];
  const hand = g.hands[seat] || [];
  const handHasGetOut = hand.some((c) => isGetOutKind(kindOf(c)));
  const mercyAvailable = Boolean(player.mercy) && !handHasGetOut;
  const hasBaseMarble = owner.marbles.some((m) => m.zone === 'base');

  if (isGetOutKind(kind) || mercyAvailable) {
    const exit = planExit(g, ownerSeat);
    if (exit) {
      const marble = owner.marbles.find((m) => m.id === exit.marbleId);
      opts.push({
        key: `exit:${exit.marbleId}`,
        type: 'exit',
        marble: exit.marbleId,
        label: `${marbleName(marble)} out to start`,
        short: 'Get out',
      });
    }
  }

  const addForward = (steps) => {
    for (const marble of owner.marbles) {
      if (marble.zone !== 'track' && marble.zone !== 'home') continue;
      const plan = planForward(g, ownerSeat, marble, steps);
      if (!plan) continue;
      const last = plan.path[plan.path.length - 1];
      opts.push({
        key: `step:${marble.id}:${steps}`,
        type: 'step',
        marble: marble.id,
        steps,
        label: `${marbleName(marble)} forward ${steps}${last.zone === 'done' ? ' \u2192 HOME' : ''}`,
        short: `+${steps}`,
      });
    }
  };

  switch (kind) {
    case 'ace':
    case 'joker':
      addForward(1);
      break;
    case 'king':
      if (!hasBaseMarble) addForward(13);
      break;
    case 'queen':
      addForward(12);
      break;
    case 'jack': {
      addForward(11);
      for (const mine of owner.marbles) {
        if (mine.zone !== 'track') continue;
        for (const rival of g.players) {
          if (rival.seat === ownerSeat) continue;
          for (const theirs of rival.marbles) {
            if (theirs.zone !== 'track') continue;
            if (!planSwap(g, ownerSeat, mine, rival.seat, theirs)) continue;
            opts.push({
              key: `swap:${mine.id}:${theirs.id}`,
              type: 'swap',
              marble: mine.id,
              target: theirs.id,
              targetSeat: rival.seat,
              label: `swap ${marbleName(mine)} with ${rival.name} ${marbleName(theirs)}`,
              short: 'swap',
            });
          }
        }
      }
      break;
    }
    case 'seven': {
      const alloc = findSplitAlloc(g, seat, ownerSeat, 7);
      if (alloc) {
        opts.push({
          key: 'split',
          type: 'split',
          marble: null,
          label: 'split 7 steps between your marbles',
          short: 'split',
        });
      }
      break;
    }
    case 'four':
      for (const marble of owner.marbles) {
        if (marble.zone !== 'track') continue;
        if (!planBackward(g, ownerSeat, marble, 4)) continue;
        opts.push({
          key: `back:${marble.id}:4`,
          type: 'back',
          marble: marble.id,
          steps: 4,
          label: `${marbleName(marble)} back 4`,
          short: '-4',
        });
      }
      break;
    default:
      addForward(Number(card.rank));
      break;
  }

  return opts;
}

export function hasAnyMove(g, seat, ownerSeat) {
  if (ownerSeat === null || ownerSeat === undefined) return false;
  const hand = g.hands[seat] || [];
  for (let i = 0; i < hand.length; i += 1) {
    if (optionsForCard(g, seat, i, { controlSeat: ownerSeat }).length > 0) return true;
  }
  return false;
}
