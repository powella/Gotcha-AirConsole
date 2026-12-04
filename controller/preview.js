// Private move-path preview for the acting player's phone.
//
// A glowing trail on the big screen would tell the whole table which card was
// picked before it is played, so the trail lives here instead: on the one
// screen only its owner can see. The view is framed on the marble and its
// destination rather than the whole board, so it stays readable on a phone.

import { buildBoard, positionOf } from '../shared/board.js';
import { TRACK_LENGTHS, colorFor } from '../shared/config.js';

const TAU = Math.PI * 2;
const cache = new Map();

function boardFor(count) {
  const size = count === 6 ? 6 : 4;
  if (!cache.has(size)) cache.set(size, buildBoard(size, TRACK_LENGTHS[size]));
  return cache.get(size);
}

function refOf(id) {
  const match = /^s(\d+)m(\d+)$/.exec(id || '');
  return match ? { seat: Number(match[1]), idx: Number(match[2]) } : null;
}

function marbleAt(board, marbles, id) {
  const ref = refOf(id);
  if (!ref) return null;
  const list = (marbles && marbles[ref.seat]) || [];
  const entry = list.find((m) => m.id === id) || list[ref.idx];
  if (!entry) return null;
  return positionOf(board, ref.seat, ref.idx, entry.zone, entry.p);
}

function pathPoints(board, marbles, option) {
  const points = [];
  const start = marbleAt(board, marbles, option.marble);
  if (start) points.push(start);
  const ref = refOf(option.marble);
  if (ref) {
    for (const step of option.path || []) {
      points.push(positionOf(board, ref.seat, ref.idx, step.zone, step.p));
    }
  }
  return points;
}

// state: { count, marbles, seat, color, chosen, options }
export function drawPreview(canvas, state) {
  if (!canvas || !state) return;
  const { count = 4, marbles = [], seat = 0, color = '#ffe93f', colors = null } = state;
  // Rivals are drawn in the colours their phones picked, which are not always
  // the colours of their seats.
  const colorAt = (s) => colorFor(Array.isArray(colors) && Number.isInteger(colors[s]) ? colors[s] : s);
  const options = (state.options || []).filter((option) => option && option.path && option.path.length);
  const swap = state.chosen && state.chosen.type === 'swap' ? state.chosen : null;
  const chosen = swap ? null : state.chosen || null;
  if (!options.length && !swap) return;

  const rect = canvas.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const c = canvas.getContext('2d');
  if (!c) return;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, rect.width, rect.height);

  const board = boardFor(count);

  // Frame only what matters: the marble, its path and its destination.
  const focus = [];
  if (swap) {
    for (const id of [swap.marble, swap.target]) {
      const point = marbleAt(board, marbles, id);
      if (point) focus.push(point);
    }
  } else {
    for (const option of chosen ? [chosen] : options) {
      focus.push(...pathPoints(board, marbles, option));
    }
  }
  if (!focus.length) return;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of focus) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const fit = (pad) =>
    Math.min((rect.width - 14) / (width + pad * 2), (rect.height - 14) / (height + pad * 2));
  // Keep room for the destination badge even when a long path zooms far out.
  let pad = board.holeRadius * 5;
  let scale = fit(pad);
  const needed = 14 / scale;
  if (pad < needed) {
    pad = needed;
    scale = fit(pad);
  }

  c.save();
  c.translate(rect.width / 2, rect.height / 2);
  c.scale(scale, scale);
  c.translate(-(minX + maxX) / 2, -(minY + maxY) / 2);
  const px = 1 / scale; // one CSS pixel, in board units

  c.beginPath();
  board.track.forEach((point, i) => (i === 0 ? c.moveTo(point.x, point.y) : c.lineTo(point.x, point.y)));
  c.closePath();
  c.strokeStyle = 'rgba(150,176,212,0.2)';
  c.lineWidth = 1.4 * px;
  c.stroke();

  marbles.forEach((list, s) => {
    (list || []).forEach((marble, idx) => {
      const point = positionOf(board, s, idx, marble.zone, marble.p);
      c.beginPath();
      c.arc(point.x, point.y, (s === seat ? 3.6 : 2.6) * px, 0, TAU);
      // Every marble is public on the TV, so the private view shows them all;
      // rivals keep their own seat colour so the trail is easy to judge.
      c.globalAlpha = s === seat ? 0.9 : 0.55;
      c.fillStyle = s === seat ? color : colorAt(s);
      c.fill();
    });
  });
  c.globalAlpha = 1;

  const trail = (points, bright) => {
    if (points.length < 2) return;
    c.beginPath();
    points.forEach((point, i) => (i === 0 ? c.moveTo(point.x, point.y) : c.lineTo(point.x, point.y)));
    c.lineJoin = 'round';
    c.lineCap = 'round';
    if (bright) {
      c.save();
      c.shadowColor = 'rgba(255,255,255,0.5)';
      c.shadowBlur = 10 * px;
      c.strokeStyle = color;
      c.globalAlpha = 0.55;
      c.lineWidth = 7 * px;
      c.stroke();
      c.restore();
    }
    c.strokeStyle = bright ? 'rgba(255,255,255,0.95)' : color;
    c.globalAlpha = bright ? 1 : 0.5;
    c.lineWidth = (bright ? 2.4 : 1.5) * px;
    c.setLineDash(bright ? [5 * px, 4 * px] : [3 * px, 5 * px]);
    c.stroke();
    c.setLineDash([]);
    c.globalAlpha = 1;
  };

  if (swap) {
    const mine = marbleAt(board, marbles, swap.marble);
    const theirs = marbleAt(board, marbles, swap.target);
    if (mine && theirs) {
      c.save();
      c.setLineDash([4 * px, 4 * px]);
      c.strokeStyle = 'rgba(255,255,255,0.85)';
      c.lineWidth = 2 * px;
      c.beginPath();
      c.moveTo(mine.x, mine.y);
      c.lineTo(theirs.x, theirs.y);
      c.stroke();
      c.restore();
    }
    for (const point of [mine, theirs]) {
      if (!point) continue;
      c.beginPath();
      c.arc(point.x, point.y, 8 * px, 0, TAU);
      c.strokeStyle = 'rgba(255,255,255,0.95)';
      c.lineWidth = 2 * px;
      c.stroke();
    }
  } else {
    for (const option of options) {
      trail(pathPoints(board, marbles, option), Boolean(chosen) && option === chosen);
    }
    if (chosen) {
      const start = marbleAt(board, marbles, chosen.marble);
      if (start) {
        c.beginPath();
        c.arc(start.x, start.y, 7.5 * px, 0, TAU);
        c.strokeStyle = 'rgba(255,255,255,0.95)';
        c.lineWidth = 2 * px;
        c.stroke();
      }
      const points = pathPoints(board, marbles, chosen);
      const end = points[points.length - 1];
      if (end) {
        c.beginPath();
        c.arc(end.x, end.y, 8.5 * px, 0, TAU);
        c.fillStyle = 'rgba(8,12,18,0.92)';
        c.fill();
        c.strokeStyle = 'rgba(255,255,255,0.95)';
        c.lineWidth = 1.8 * px;
        c.stroke();
        c.fillStyle = '#ffffff';
        c.font = `700 ${11 * px}px Orbitron, "Trebuchet MS", sans-serif`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(String(chosen.path.length), end.x, end.y + px);
      }
    }
  }
  c.restore();
}
