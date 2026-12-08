// Board geometry: a scalloped perimeter track plus bases, start spots and
// private home rows. All coordinates live in a 1000 x 1000 box.
//
// The ring sits just inside the board frame and dips inward in two gentle
// waves per player pocket, so it winds around the pockets instead of hugging
// the border. Because the waves are measured in whole holes, every start spot
// stays exactly on the outermost ring and neighbours never bunch up.

import { HOME_HOLES, startIndexOf } from '../../shared/config.js';

const CENTER = { x: 500, y: 500 };
const TAU = Math.PI * 2;
// The margin is what the TV actually sees: the ring sits as close to the frame
// as the outward bulge plus a marble allows, which lets the whole track use
// more of the square without any hole, marble or home row moving relative to
// another. WAVE is trimmed to the same end so the outer bays stay off the border.
const INSET = 54; // distance from the board edge to the un-waved ring
const RADIUS = 80; // corner radius of the base rounded square
const WAVE = 56; // how far the track wanders in and out of its pocket
const WAVE_BIAS = 0.45; // pull the wander inward so it never crowds the frame
const WAVES_PER_SECTION = 2; // two soft bays per player section
// The home row starts well inside the perimeter so the safe lane reads as its
// own channel, with a visible gap bridged by a dashed entry spur.
const HOME_START = 100; // first home hole, measured from the track
const HOME_STEP = 52; // spacing along a home row
const MIN_GATE_RADIUS = 120; // last home hole stays clear of the centre plate
const BASE_ORBIT = 306; // side-room distance from the centre to a base centre

function segments() {
  const lo = INSET;
  const hi = 1000 - INSET;
  const rad = RADIUS;
  const segs = [];
  const line = (x1, y1, x2, y2) => {
    segs.push({ type: 'line', x1, y1, x2, y2, len: Math.hypot(x2 - x1, y2 - y1) });
  };
  const arc = (cx, cy, r, a1, a2) => {
    segs.push({ type: 'arc', cx, cy, r, a1, a2, len: Math.abs(a2 - a1) * r });
  };
  // Clockwise, starting at the middle of the bottom edge.
  line(500, hi, lo + rad, hi);
  arc(lo + rad, hi - rad, rad, Math.PI / 2, Math.PI);
  line(lo, hi - rad, lo, lo + rad);
  arc(lo + rad, lo + rad, rad, Math.PI, Math.PI * 1.5);
  line(lo + rad, lo, hi - rad, lo);
  arc(hi - rad, lo + rad, rad, Math.PI * 1.5, TAU);
  line(hi, lo + rad, hi, hi - rad);
  arc(hi - rad, hi - rad, rad, 0, Math.PI / 2);
  line(hi - rad, hi, 500, hi);
  return segs;
}

function pointAt(segs, total, distance) {
  let rest = ((distance % total) + total) % total;
  for (const seg of segs) {
    if (rest > seg.len) {
      rest -= seg.len;
      continue;
    }
    const t = seg.len === 0 ? 0 : rest / seg.len;
    if (seg.type === 'line') {
      return { x: seg.x1 + (seg.x2 - seg.x1) * t, y: seg.y1 + (seg.y2 - seg.y1) * t };
    }
    const a = seg.a1 + (seg.a2 - seg.a1) * t;
    return { x: seg.cx + Math.cos(a) * seg.r, y: seg.cy + Math.sin(a) * seg.r };
  }
  return { x: 500, y: 1000 - INSET };
}

function buildTrack(count, trackLength) {
  const segs = segments();
  const perimeter = segs.reduce((sum, seg) => sum + seg.len, 0);
  const waves = WAVES_PER_SECTION * count;
  const samples = Math.max(1600, Math.round(perimeter / 1.4));
  const points = [];
  for (let i = 0; i < samples; i += 1) {
    const d = (i / samples) * perimeter;
    const point = pointAt(segs, perimeter, d);
    const behind = pointAt(segs, perimeter, d - 2);
    const ahead = pointAt(segs, perimeter, d + 2);
    let tx = ahead.x - behind.x;
    let ty = ahead.y - behind.y;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    let nx = -ty;
    let ny = tx;
    if ((point.x - CENTER.x) * nx + (point.y - CENTER.y) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const offset = WAVE * (Math.sin(TAU * waves * (d / perimeter)) - WAVE_BIAS);
    points.push({ x: point.x + nx * offset, y: point.y + ny * offset });
  }

  // Resample the meander at even arc length so every hole gets the same room.
  const n = points.length;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    cum[i + 1] = cum[i] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  const total = cum[n];
  const track = [];
  let seg = 0;
  for (let k = 0; k < trackLength; k += 1) {
    const target = (k / trackLength) * total;
    while (seg < n - 1 && cum[seg + 1] <= target) seg += 1;
    const a = points[seg];
    const b = points[(seg + 1) % n];
    const span = cum[seg + 1] - cum[seg] || 1;
    const t = (target - cum[seg]) / span;
    track.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }

  let sum = 0;
  let min = Infinity;
  for (let k = 0; k < trackLength; k += 1) {
    const next = track[(k + 1) % trackLength];
    const gap = Math.hypot(next.x - track[k].x, next.y - track[k].y);
    sum += gap;
    min = Math.min(min, gap);
  }
  return { track, spacing: sum / trackLength, minGap: min };
}

export function buildBoard(count, trackLength) {
  const { track, spacing, minGap } = buildTrack(count, trackLength);
  const holeRadius = Math.max(10, Math.min(16, minGap * 0.45));
  const marbleRadius = Math.min(minGap * 0.48, holeRadius + 3);

  const starts = [];
  const launches = [];
  const startIndex = [];

  for (let seat = 0; seat < count; seat += 1) {
    const idx = startIndexOf(seat, count, trackLength);
    startIndex.push(idx);
    const startPoint = track[idx];
    starts.push({ seat, index: idx, x: startPoint.x, y: startPoint.y });

    // Home row branches inward from the hole just before the start spot.
    const branch = track[(idx - 1 + trackLength) % trackLength];
    const dxRaw = CENTER.x - branch.x;
    const dyRaw = CENTER.y - branch.y;
    const reach = Math.hypot(dxRaw, dyRaw) || 1;
    launches.push({ seat, startPoint, branch, dir: { x: dxRaw / reach, y: dyRaw / reach }, reach });
  }

  // One shared row length keeps every gate outside the centre plate: a track
  // that dips further inward shortens the rows instead of swallowing a gate.
  const nearest = Math.min(...launches.map((launch) => launch.reach));
  const homeLength = Math.max(
    HOME_START,
    Math.min(HOME_START + (HOME_HOLES - 1) * HOME_STEP, nearest - MIN_GATE_RADIUS)
  );
  const homeStep = HOME_HOLES > 1 ? (homeLength - HOME_START) / (HOME_HOLES - 1) : 0;

  const homes = [];
  const bases = [];
  for (const { seat, startPoint, branch, dir } of launches) {
    const holes = [];
    for (let i = 0; i < HOME_HOLES; i += 1) {
      const d = HOME_START + i * homeStep;
      holes.push({ x: branch.x + dir.x * d, y: branch.y + dir.y * d });
    }
    homes.push(holes);

    // Bases live in the open side room of their own section, halfway between
    // this start spot and the next one. That clears the inward home axis so the
    // start and the objective no longer read as one connected runway.
    const startAngle = Math.atan2(startPoint.y - CENTER.y, startPoint.x - CENTER.x);
    const sideAngle = startAngle - Math.PI / count;
    const baseCenter = {
      x: CENTER.x + Math.cos(sideAngle) * BASE_ORBIT,
      y: CENTER.y + Math.sin(sideAngle) * BASE_ORBIT,
    };

    // The cluster faces its start spot; the entry rail continues that bearing.
    const exitX = startPoint.x - baseCenter.x;
    const exitY = startPoint.y - baseCenter.y;
    const exitReach = Math.hypot(exitX, exitY) || 1;
    const entry = { x: exitX / exitReach, y: exitY / exitReach };
    const entryPerp = { x: -entry.y, y: entry.x };
    const slotGap = Math.max(26, holeRadius * 2);
    const slots = [];
    for (let i = 0; i < 4; i += 1) {
      const along = i < 2 ? slotGap : -slotGap;
      const across = i % 2 === 0 ? -slotGap : slotGap;
      slots.push({
        x: baseCenter.x + entry.x * along + entryPerp.x * across,
        y: baseCenter.y + entry.y * along + entryPerp.y * across,
      });
    }
    bases.push({
      seat,
      center: baseCenter,
      slots,
      dir,
      branch,
      entry,
      angle: Math.atan2(entry.y, entry.x),
    });
  }

  return {
    count,
    trackLength,
    track,
    spacing,
    minGap,
    holeRadius,
    marbleRadius,
    homeStart: HOME_START,
    homeStep,
    homeLength,
    starts,
    homes,
    bases,
    startIndex,
    center: CENTER,
  };
}

export function positionOf(board, seat, marbleIdx, zone, p) {
  if (zone === 'base') {
    const slot = board.bases[seat].slots[marbleIdx % 4];
    return { x: slot.x, y: slot.y };
  }
  if (zone === 'done') {
    // The deepest hole is one more parking spot, so the marble sits in it.
    const gate = board.homes[seat][HOME_HOLES - 1];
    return { x: gate.x, y: gate.y };
  }
  if (zone === 'home') {
    const hole = board.homes[seat][Math.max(0, Math.min(HOME_HOLES - 1, p - board.trackLength))];
    return { x: hole.x, y: hole.y };
  }
  const cell = ((board.startIndex[seat] + p) % board.trackLength + board.trackLength) % board.trackLength;
  const point = board.track[cell];
  return { x: point.x, y: point.y };
}

// Counting aids for the drawn track: a short mark at every half section and a
// long one on each start, so a player can count a section to the next seat. Both
// step from the section rather than from a fixed number of holes, because a step
// that does not divide the lap drifts against the seats.
export function countMarks(count, trackLength) {
  const section = trackLength / count;
  return { section, tickStep: section / 2 };
}

export function trackPointOf(board, cell) {
  const point = board.track[((cell % board.trackLength) + board.trackLength) % board.trackLength];
  return { x: point.x, y: point.y };
}
