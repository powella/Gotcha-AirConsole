// Phone controller: renders only this player's hand and sends intents.

import { drawPreview } from './preview.js';
import {
  COLOR_NAMES,
  MERCY_THROW_INS,
  MUSIC_VIBES,
  PLAYER_COLORS,
  colorIndexFor,
  teamGradient,
  teamName,
} from '../shared/config.js';

const SDK_URL = 'https://www.airconsole.com/api/airconsole-1.11.0.js';
const root = document.getElementById('root');

// The seats' colours come from shared/config.js, so the board and the phone can
// never drift apart and a team can be named after the marbles it owns.
const SUIT_SYMBOL = { S: '\u2660', H: '\u2665', D: '\u2666', C: '\u2663' };

let airconsole = null;
let pub = null;
let you = null;
// Set while the match is still being configured; the game state arrives later.
let lobby = null;
let sel = { cardIdx: null, cardId: null, key: null };
let alloc = [];
let errorText = '';
let errorTimer = null;
let helloTimer = null;
let heartbeatTimer = null;
// The marble this phone is looking at, mirrored as a soft pulse on the big
// screen. Only the marble's current slot is shared, never its destination.
let focusMarble = null;
// A Jack offers two different plays, so the phone walks the player through one
// of them before anything is sent to the screen.
let jackMode = null; // 'move' | 'swap' | null
let swapMine = null;
// Shown when the table is full and this phone is waiting for the next match.
let notice = null;
// This player's saved career numbers. The screen loads them and sends them with
// the lobby, the game state and the full-table notice.
let stats = null;
let wasTurn = false;
// The dealer's phone opens each hand. The flag only stops a double tap from
// showing the button again; the screen is the one that decides what a press
// does, and it takes a press from the dealer's seat alone.
let shuffleSent = false;
let seenDealSeq = null;
// The room's mix, mirrored from the screen. Only the master's phone edits it.
// `track` is the music vibe the screen is crossfaded to.
let audio = { music: 100, sfx: 100, musicOn: true, track: 'calm' };
let toastTimer = null;
// The turn clock. The screen sends what was left of the acting player's turn
// when it built the state; this phone counts down from there, so a player
// reading a hand can see the deadline without looking away from it.
let turnLeftMs = null;
let turnClockBase = 0;
let turnClockTimer = null;
const HURRY_MS = 10000;

// ------------------------------------------------------------------ messaging

function send(data) {
  if (!airconsole) return;
  // The platform's own constant for the big screen; 0 only if an old SDK is
  // missing it.
  airconsole.message(window.AirConsole ? window.AirConsole.SCREEN : 0, data);
}

function sendSelect() {
  send({ t: 'select', cardIdx: sel.cardIdx, key: sel.key });
}

function sendAlloc() {
  send({ t: 'alloc', alloc });
}

function sendFocus(marble) {
  const id = marble || null;
  if (focusMarble === id) return;
  focusMarble = id;
  send({ t: 'focus', marble: id });
}

// The marble behind the current selection, so the screen can pulse it in place.
function marbleOfSelection() {
  if (!you || sel.cardIdx === null) return null;
  const entry = (you.cards || [])[sel.cardIdx];
  if (!entry) return null;
  if (sel.key && sel.key !== 'split') {
    const option = entry.options.find((o) => o.key === sel.key);
    if (option && option.marble) return option.marble;
  }
  return null;
}

function sayHi() {
  send({ t: 'hello' });
}

// The screen cannot rely on the SDK reporting a suspended phone, so the phone
// proves it is awake on its own. Four seconds is comfortably inside the
// screen's silence window, and a beat is a few bytes.
const HEARTBEAT_MS = 4000;

function startHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => send({ t: 'ping' }), HEARTBEAT_MS);
}

// Coming back from a lock or a tab switch should not wait for the next beat or
// for the player to tap something.
function wakeUp() {
  if (document.hidden) return;
  sayHi();
  send({ t: 'ping' });
}

async function connect() {
  if (!window.AirConsole) {
    const ok = await new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = SDK_URL;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
    if (!ok) {
      root.innerHTML =
        '<div class="loading">The AirConsole SDK could not be loaded.<br>Open this page from inside the AirConsole simulator.</div>';
      return;
    }
  }
  // setup_document: false stops AirConsole locking the document: this page
  // scrolls like a normal phone page, and the rules sheet scrolls on its own.
  airconsole = new window.AirConsole({ setup_document: false });
  airconsole.onMessage = (from, data) => {
    if (!data || typeof data !== 'object') return;
    if (data.t === 'notice') {
      notice = {
        title: data.title || 'Gotcha!',
        text: data.text || '',
        // A phone with no seat can still be the table's master, and then it
        // keeps the room's volume controls.
        master: Boolean(data.isMaster),
      };
      if (data.audio) audio = data.audio;
      stats = data.stats || null;
      pub = null;
      lobby = null;
      you = null;
      wasTurn = false;
      turnLeftMs = null;
      // Keep asking until a seat opens up; the screen answers with a lobby or
      // game state as soon as one does.
      if (!helloTimer) helloTimer = setInterval(sayHi, 5000);
      render();
      refreshSound();
      return;
    }
    if (data.t === 'hurry') {
      flashToast(`${data.seconds || 10} seconds left`);
      buzz([80, 60, 80]);
      return;
    }
    if (data.t === 'buzz') {
      rumble(data.role);
      return;
    }
    if (data.t === 'lobby') {
      lobby = data.lobby;
      pub = null;
      you = data.you;
      stats = data.you.stats || null;
      if (data.lobby.audio) audio = data.lobby.audio;
      notice = null;
      wasTurn = false;
      turnLeftMs = null;
      sel = { cardIdx: null, cardId: null, key: null };
      alloc = [];
      jackMode = null;
      swapMine = null;
      if (helloTimer) {
        clearInterval(helloTimer);
        helloTimer = null;
      }
      render();
      refreshSound();
      return;
    }
    if (data.t === 'state') {
      lobby = null;
      notice = null;
      pub = data.pub;
      you = data.you;
      // Every hand is a new deal: a phone that pressed last time can press
      // again, and one that missed the state does not keep a stale button.
      if (pub.dealSeq !== seenDealSeq) {
        seenDealSeq = pub.dealSeq;
        shuffleSent = false;
      }
      if (!pub.dealing) shuffleSent = false;
      stats = data.you.stats || null;
      // The deadline belongs to this state, so any later tick counts from now.
      turnLeftMs = typeof data.pub.turnLeftMs === 'number' ? data.pub.turnLeftMs : null;
      turnClockBase = performance.now();
      if (data.you.audio) audio = data.you.audio;
      if (helloTimer) {
        clearInterval(helloTimer);
        helloTimer = null;
      }
      const myTurn = Boolean(data.you && data.you.isTurn);
      if (myTurn && !wasTurn) buzz([40, 50, 40]);
      wasTurn = myTurn;
      reconcile();
      render();
      refreshSound();
    } else if (data.t === 'error') {
      showError(data.msg);
    }
  };
  airconsole.onConnect = sayHi;
  airconsole.onReady = sayHi;
  document.addEventListener('visibilitychange', wakeUp);
  window.addEventListener('pageshow', wakeUp);
  startHeartbeat();
  sayHi();
  helloTimer = setInterval(sayHi, 1500);
  setTimeout(() => {
    if (helloTimer) {
      clearInterval(helloTimer);
      helloTimer = null;
    }
  }, 15000);
  startTurnClock();
  render();
}

// Keep the local selection valid across state pushes.
function reconcile() {
  if (!you) return;
  const cards = you.cards || [];
  if (!you.isTurn) {
    focusMarble = null;
  }
  if (sel.cardIdx === null) {
    alloc = [];
    sendFocus(null);
    return;
  }
  const card = cards[sel.cardIdx];
  if (!card || card.card.id !== sel.cardId) {
    sel = { cardIdx: null, cardId: null, key: null };
    alloc = [];
    jackMode = null;
    swapMine = null;
    sendFocus(null);
    return;
  }
  if (sel.key && sel.key !== 'split' && !card.options.some((o) => o.key === sel.key)) {
    sel.key = null;
  }
  if (sel.key === 'split' && you.split && you.split.remaining === 0) {
    alloc = you.split.alloc.slice();
  }
}

function showError(message) {
  errorText = message || 'Invalid move';
  render();
  if (errorTimer) clearTimeout(errorTimer);
  errorTimer = setTimeout(() => {
    errorText = '';
    render();
  }, 2200);
}

// ------------------------------------------------------------------ render

// A seat's colour is the seat: the lobby hands out positions, so the phone only
// has to know where it is standing.
function colorOf(seat) {
  return PLAYER_COLORS[colorIndexFor(seat)];
}

// The move trail is private: the big screen shows nothing until the card is
// played, so the preview of where a marble would land lives on this phone.
function previewTarget() {
  if (!you || !you.cards) return null;
  const entry = sel.cardIdx !== null ? you.cards[sel.cardIdx] : null;
  if (!entry) return null;
  const selected = entry.options.find((o) => o.key === sel.key) || null;
  const paths =
    jackMode === 'swap' ? [] : entry.options.filter((o) => o.path && o.path.length);
  const swap = Boolean(selected && selected.type === 'swap');
  if (!paths.length && !swap) return null;
  return { selected, paths };
}

function previewHtml() {
  if (!pub || !you || !you.isTurn || pub.phase === 'over') return '';
  if (!previewTarget()) return '';
  return (
    '<div class="preview"><div class="preview-tag">Private path &middot; only you can see this</div>' +
    '<canvas id="preview"></canvas></div>'
  );
}

function paintPreview() {
  const canvas = document.getElementById('preview');
  if (!canvas || !pub || !you) return;
  const target = previewTarget();
  if (!target) return;
  const seat = you.controlSeat === null || you.controlSeat === undefined ? you.seat : you.controlSeat;
  drawPreview(canvas, {
    count: pub.count,
    marbles: pub.marbles,
    seat,
    color: colorOf(seat),
    chosen: target.selected,
    options: target.paths,
  });
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// Only the master's phone carries the room's volume controls. That holds on
// the results screen and on the notice screen too: neither has a topbar, and
// the master would otherwise be locked out of the volume until the next match.
function canSetSound() {
  if (you && you.isMaster) return true;
  return Boolean(notice && notice.master);
}

function soundButton() {
  if (!canSetSound()) return '';
  return '<button class="help-btn sound-btn" data-act="sound" aria-label="Sound settings">\u266a</button>';
}

// ------------------------------------------------------------------ turn clock

function turnLeftNow() {
  if (turnLeftMs === null) return null;
  return Math.max(0, turnLeftMs - (performance.now() - turnClockBase));
}

// The pill sits in the topbar beside the badge, so it is one glance from the
// hand. Ten seconds out it turns amber and pulses, matching the buzz.
function clockHtml() {
  const left = turnLeftNow();
  if (left === null) return '';
  const secs = Math.ceil(left / 1000);
  return (
    `<span class="turn-clock${left <= HURRY_MS ? ' hurry' : ''}" id="turn-clock" ` +
    `aria-label="${secs} second${secs === 1 ? '' : 's'} left this turn">${secs}s</span>`
  );
}

// A half-second beat keeps the countdown honest without redrawing the screen:
// only this element changes, so a chosen card and the scroll position survive it.
function paintTurnClock() {
  const el = document.getElementById('turn-clock');
  if (!el) return;
  const left = turnLeftNow();
  if (left === null) {
    el.hidden = true;
    return;
  }
  const secs = Math.ceil(left / 1000);
  if (el.textContent !== `${secs}s`) el.textContent = `${secs}s`;
  el.classList.toggle('hurry', left <= HURRY_MS);
  el.setAttribute('aria-label', `${secs} second${secs === 1 ? '' : 's'} left this turn`);
}

function startTurnClock() {
  if (turnClockTimer) return;
  turnClockTimer = setInterval(paintTurnClock, 500);
}

function topbar(badge, isTurn) {
  if (!you) return '';
  const colour = COLOR_NAMES[colorIndexFor(you.seat)];
  // The colour is the player's identity at the table, so it is spelled out
  // next to the nameplated swatch rather than left as a bare dot.
  const sub =
    you.controlSeat !== null && you.controlSeat !== you.seat
      ? `<span class="me-colour">${colour}</span> &middot; playing ${escapeHtml(
          you.controlName || ''
        )}'s marbles`
      : `<span class="me-colour">${colour}</span> marbles &middot; ${escapeHtml(
          teamName(you.team, (pub && pub.count) || 4, pub && pub.teamSetup)
        )}`;
  // The clock is drawn before the badge so the deadline sits next to the name.
  // The bar also says it is carrying one, which is what a narrow screen uses to
  // drop the hand badge rather than squeeze the player's name.
  const clock = clockHtml();
  return (
    `<div class="topbar${clock ? ' timed' : ''}">` +
    `<span class="me-swatch" aria-hidden="true"></span>` +
    `<div class="me-text"><div class="me">${escapeHtml(you.name)}</div>` +
    `<div class="sub">${sub}</div></div>` +
    clock +
    `<div class="badge ${isTurn ? 'turn' : ''}">${badge}</div>` +
    soundButton() +
    `<button class="help-btn pause-btn" data-act="pause" aria-label="${
      pub && pub.paused ? 'Resume the match' : 'Pause the match'
    }">${pub && pub.paused ? '\u25B6' : 'II'}</button>` +
    `<button class="help-btn" data-act="help" aria-label="How to play">?</button>` +
    `</div>`
  );
}

function cardHtml(card, idx, opts = {}) {
  const entry = (you.cards || [])[idx];
  const live =
    opts.playable === undefined ? Boolean(entry && entry.options.length > 0) : Boolean(opts.playable);
  const selected = opts.selected === undefined ? sel.cardIdx === idx : Boolean(opts.selected);
  const readonly = Boolean(opts.readonly);
  const isJoker = card.rank === 'JOKER';
  const red = card.suit === 'H' || card.suit === 'D';
  const rankText = isJoker ? 'JOKER' : card.rank;
  const suitText = isJoker ? '\u2605' : SUIT_SYMBOL[card.suit] || '';
  return (
    `<div class="card ${red ? 'red' : ''} ${isJoker ? 'joker' : ''} ${live ? '' : 'dead'} ${
      selected ? 'selected' : ''
    } ${readonly ? 'readonly' : ''}" ` +
    (readonly ? '' : `data-act="card" data-idx="${idx}"`) +
    `>` +
    `<span class="rank">${escapeHtml(rankText)}</span>` +
    `<span class="suit">${suitText}</span>` +
    `</div>`
  );
}

function optionRow(o) {
  return (
    `<div class="opt ${sel.key === o.key ? 'selected' : ''}" data-act="opt" data-key="${o.key}">` +
    `<span class="key">${escapeHtml(o.short || 'move')}</span><span class="label">${escapeHtml(o.label)}</span></div>`
  );
}

function optionsHtml(cardEntry) {
  if (!cardEntry || cardEntry.options.length === 0) return '';
  const selectedOption = cardEntry.options.find((o) => o.key === sel.key);

  if (selectedOption && selectedOption.type === 'split') {
    return splitHtml();
  }

  if (cardEntry.card && cardEntry.card.rank === 'J') {
    return jackHtml(cardEntry);
  }

  return (
    `<div class="section-title">Pick a move</div><div class="options">` +
    cardEntry.options.map(optionRow).join('') +
    `</div>`
  );
}

function marbleShort(id) {
  const match = /^s(\d+)m(\d+)$/.exec(id || '');
  return match ? `M${Number(match[2]) + 1}` : 'M?';
}

function nameOfSeat(seat) {
  const player = pub && pub.players ? pub.players[seat] : null;
  return player ? player.name : `Player ${seat + 1}`;
}

// A jack is either 11 forward or one swap, so the phone asks which game the
// player is playing before listing anything. Only legal swap options are ever
// listed, which keeps base and home-row marbles out of reach on both sides.
function jackHtml(cardEntry) {
  const steps = cardEntry.options.filter((o) => o.type === 'step');
  const swaps = cardEntry.options.filter((o) => o.type === 'swap');
  const mine = [...new Set(swaps.map((o) => o.marble))];
  const actor = you.controlSeat === null || you.controlSeat === undefined ? you.seat : you.controlSeat;

  const modes =
    `<div class="jack-modes">` +
    `<button class="jack-btn ${jackMode === 'move' ? 'on' : ''}" data-act="jack-move" ${steps.length ? '' : 'disabled'}>Move 11 Spaces Forward</button>` +
    `<button class="jack-btn ${jackMode === 'swap' ? 'on' : ''}" data-act="jack-swap" ${swaps.length ? '' : 'disabled'}>Swap Marbles</button>` +
    `</div>`;

  if (jackMode === 'move') {
    return (
      modes +
      `<div class="section-title">Pick a move</div><div class="options">${steps.map(optionRow).join('')}</div>`
    );
  }

  if (jackMode !== 'swap') return modes;

  const picks = [0, 1, 2, 3]
    .map((idx) => {
      const id = `s${actor}m${idx}`;
      const valid = mine.includes(id);
      return (
        `<button class="swap-pick ${swapMine === id ? 'on' : ''}" data-act="swap-mine" data-id="${id}" ${valid ? '' : 'disabled'}>` +
        `<span class="radio"></span><span class="who">Marble ${idx + 1}</span>` +
        (valid ? '' : `<span class="why">not on track</span>`) +
        `</button>`
      );
    })
    .join('');

  let targets = '';
  if (swapMine) {
    const rows = swaps
      .filter((o) => o.marble === swapMine)
      .sort((a, b) => a.targetSeat - b.targetSeat || String(a.target).localeCompare(String(b.target)))
      .map(
        (o) =>
          `<button class="swap-target ${sel.key === o.key ? 'on' : ''}" data-act="swap-target" data-key="${o.key}">` +
          `<span class="chip" style="background:${colorOf(o.targetSeat)}"></span>` +
          `<span class="label">${escapeHtml(nameOfSeat(o.targetSeat))}'s ${marbleShort(o.target)}</span>` +
          `</button>`
      )
      .join('');
    targets = `<div class="section-title">Step 2 &middot; Select target marble</div><div class="options">${rows}</div>`;
  }

  return (
    modes +
    `<div class="section-title">Step 1 &middot; Select your marble</div><div class="swap-grid">${picks}</div>` +
    targets
  );
}

function splitHtml() {
  const split = you.split || { alloc: [], remaining: 7, canAdd: {}, valid: true };
  const actor = you.controlSeat === null ? you.seat : you.controlSeat;
  const marbles = (pub && pub.marbles && pub.marbles[actor]) || [];
  // A seven only moves marbles that are already out; base and gate marbles are
  // left out of the picker rather than being listed as targets that refuse.
  const inPlay = [0, 1, 2, 3].filter((idx) => {
    const id = `s${actor}m${idx}`;
    if (split.active) return split.active[id] !== false;
    const marble = marbles[idx];
    return Boolean(marble && (marble.zone === 'track' || marble.zone === 'home'));
  });
  const rows = inPlay
    .map((idx) => {
      const id = `s${actor}m${idx}`;
      const used = alloc.filter((x) => x === id).length;
      const canAdd = Boolean(split.canAdd && split.canAdd[id]) && split.remaining > 0;
      return (
        `<div class="split-row"><span class="who">Marble ${idx + 1}</span>` +
        `<div class="stepper">` +
        `<button data-act="split-minus" data-id="${id}" ${used ? '' : 'disabled'}>&minus;</button>` +
        `<span class="value">${used}</span>` +
        `<button data-act="split-plus" data-id="${id}" ${canAdd ? '' : 'disabled'}>+</button>` +
        `</div></div>`
      );
    })
    .join('');
  const parked = 4 - inPlay.length;
  const parkedNote = parked
    ? `<div class="split-note">${parked} marble${parked === 1 ? '' : 's'} still in base or home &mdash; ` +
      `a 7 only moves marbles already out.</div>`
    : '';
  const left = split.remaining;
  const ready = left === 0 && split.complete;
  const title = ready
    ? 'Split 7 steps &middot; all 7 placed'
    : left === 0
      ? 'Split 7 steps &middot; not a legal split'
      : `Split 7 steps &middot; ${left} left`;
  return (
    `<div class="section-title ${ready ? 'ready' : left === 0 ? 'warn' : ''}">${title}</div>` +
    parkedNote +
    `<div class="options">${rows}</div>`
  );
}

function renderTurn() {
  const cards = you.cards || [];
  const cardEntry = sel.cardIdx !== null ? cards[sel.cardIdx] : null;
  const canConfirm =
    cardEntry &&
    (sel.key === 'split' ? Boolean(you.split && you.split.complete) : Boolean(sel.key));

  const hand = (you.hand || []).map((card, idx) => cardHtml(card, idx)).join('');

  root.innerHTML =
    topbar(`Hand ${pub.handNumber}`, true) +
    dealerLine() +
    (you.needAssistChoice ? assistHtml() : '') +
    (you.canToss
      ? noMovesHtml()
      : `<div class="section-title"><span class="title-dot"></span>Your hand</div>`) +
    // The hand stays on screen when it is locked, so the player can study what
    // they are about to throw away; only the muted styling says "not playable".
    `<div class="hand ${sel.cardIdx !== null && !you.canToss ? 'has-selection' : ''} ${you.canToss ? 'locked' : ''}" style="--focus:${colorOf(you.seat)}">${hand}</div>` +
    (you.canToss
      ? `<button class="toss" data-act="toss">Throw in Hand<small>discard all ${you.hand.length} cards and skip the rest of this hand</small></button>`
      : previewHtml() +
        optionsHtml(cardEntry) +
        `<button class="primary" data-act="confirm" ${canConfirm ? '' : 'disabled'}>Confirm</button>`) +
    (errorText ? `<div class="error">${escapeHtml(errorText)}</div>` : '');
  paintPreview();
}

// No card can move: the throw-in is the only play, and the count is said
// before the hand is thrown so the player knows where it leaves them. A hand
// where a card was already played is thrown in but does not count for mercy.
function noMovesHtml() {
  if (pub && pub.mercyRule === false) {
    return (
      `<div class="no-moves"><b>No legal play - throw in</b>` +
      `<br>The mercy rule is off (house rules), so throw-ins do not count.</div>`
    );
  }
  if (you.playedThisHand) {
    return (
      `<div class="no-moves"><b>No legal play - throw in</b>` +
      `<br>You already played a card this hand, so this does not count towards the mercy rule.</div>`
    );
  }
  const next = Math.min(MERCY_THROW_INS, (Number(you.throwStreak) || 0) + 1);
  const last = next >= MERCY_THROW_INS;
  return (
    `<div class="no-moves"><b>No legal play - throw in ${next} of ${MERCY_THROW_INS}</b>` +
    (last ? `<br>This throw-in puts you out on the next hand (mercy rule).` : '') +
    `</div>`
  );
}

function assistHtml() {
  const buttons = (you.teammates || [])
    .map((mate) => `<button class="chip-btn" data-act="assist" data-seat="${mate.seat}">${escapeHtml(mate.name)}</button>`)
    .join('');
  return (
    `<div class="waiting">All four of your marbles are home.<br><b>Choose a teammate to assist.</b></div>` +
    `<div class="chips">${buttons}</div>`
  );
}

// The hand stays on the phone while someone else is playing: that is when a
// player works out which card to hold. Read-only cards, no taps.
function handOnlyHtml(label) {
  const hand = (you && you.hand) || [];
  if (!hand.length) return '';
  const cards = hand
    .map((card, idx) => cardHtml(card, idx, { readonly: true, playable: true }))
    .join('');
  return (
    `<div class="section-title"><span class="title-dot"></span>${escapeHtml(label || 'Your hand')}</div>` +
    `<div class="hand readonly" style="--focus:${colorOf(you.seat)}">${cards}</div>`
  );
}

function renderWaiting() {
  const turnPlayer = pub.players[pub.turnSeat];
  const badge = you.finished ? 'Home' : `${pub.handSize} cards`;
  const handCount = (you.hand || []).length;
  // A waiting phone shows the move it just missed under the player who is
  // thinking now, so the table reads as a sequence rather than a guess.
  const last = pub.lastPlay;
  root.innerHTML =
    topbar(badge, false) +
    dealerLine() +
    `<div class="waiting"><b>${escapeHtml(turnPlayer ? turnPlayer.name : 'Someone')}</b> is playing&hellip;` +
    `<br>Hand ${pub.handNumber} &middot; you hold ${handCount} card${handCount === 1 ? '' : 's'}` +
    (last
      ? `<div class="last-play"><span class="chip" style="background:${colorOf(last.seat)}"></span>` +
        `${escapeHtml(last.text)}</div>`
      : '') +
    `</div>` +
    handOnlyHtml('Your hand') +
    (errorText ? `<div class="error">${escapeHtml(errorText)}</div>` : '');
}

// A paused table: the phone keeps the hand readable but nothing can be sent.
function renderPaused() {
  root.innerHTML =
    topbar('Paused', false) +
    (pub.mercyRule === false ? `<div class="dealer-line">House rules &middot; mercy rule off</div>` : '') +
    `<div class="paused-banner"><b>Table paused</b><br>Clocks, bots and hands are on hold. ` +
    `Any player can resume.</div>` +
    handOnlyHtml('Your hand') +
    `<button class="primary" data-act="pause">Resume the match</button>` +
    (errorText ? `<div class="error">${escapeHtml(errorText)}</div>` : '');
}

// A player who threw in on two hands in a row has left the game by the mercy
// rule: the phone says so plainly and stops offering moves.
function renderOut() {
  const mates = (pub.players || []).filter(
    (p) => p.team === you.team && p.seat !== you.seat && !p.out && !p.finished
  );
  root.innerHTML =
    topbar('Out', false) +
    dealerLine() +
    `<div class="waiting"><b>Out - mercy rule</b><br>` +
    `You threw in on two hands in a row with no legal play, so you are out of the game.` +
    (mates.length
      ? `<br>Your team plays on: ${escapeHtml(mates.map((p) => p.name).join(', '))}.`
      : '') +
    `</div>` +
    (errorText ? `<div class="error">${escapeHtml(errorText)}</div>` : '');
}

// The dealer is on every phone, where the other turn information already sits.
// The colour is a visible swatch, and the name is always spelled out, so the
// line never rests on colour alone.
function dealerLine() {
  if (!pub || pub.dealer === undefined || pub.dealer === null) return '';
  const name = pub.dealerName || nameOfSeat(pub.dealer);
  const mine = pub.dealer === you.seat;
  const house = pub.mercyRule === false ? ' &middot; mercy rule off' : '';
  return (
    `<div class="dealer-line"><span class="chip" style="background:${colorOf(pub.dealer)}"></span>` +
    `Dealer: <b>${escapeHtml(name)}</b>${mine ? ' &middot; you deal' : ''}${house}</div>`
  );
}

// The shuffle and deal beat at the head of a hand is visible on the phone too.
// Only the dealer's phone gets the button: the rest wait, so the table can see
// who is opening the hand.
function renderDealing() {
  const mine = pub.dealer === you.seat;
  const name = pub.dealerName || nameOfSeat(pub.dealer);
  root.innerHTML =
    topbar('Dealing', false) +
    dealerLine() +
    `<div class="waiting">` +
    (mine
      ? `<b>You are the dealer.</b><br>Shuffle the deck and deal hand ${pub.handNumber}.` +
        `<button class="primary deal-btn" data-act="shuffle" ${shuffleSent ? 'disabled' : ''}>` +
        `${shuffleSent ? 'Shuffling\u2026' : 'Shuffle and deal'}</button>`
      : `<b>Waiting for ${escapeHtml(name)} to deal.</b><br>Hand ${pub.handNumber} &middot; ` +
        `${pub.handSize} cards each`) +
    `</div>` +
    (errorText ? `<div class="error">${escapeHtml(errorText)}</div>` : '');
}

// A kill is felt on the phone: a celebratory double pulse for the marble that
// landed, one long sting for the player sent back to base. AirConsole's own
// vibrate() drives a real handset's motor; navigator.vibrate covers the same
// code running in a plain browser.
function rumble(role) {
  const hit = role === 'hit';
  const pattern = hit ? [500] : [200, 100, 200];
  // The platform motor and the browser motor are separate on a handset, so both
  // are driven: either one reaching hardware is enough, and firing both is
  // harmless. The browser motor also covers a phone whose AirConsole bridge
  // stops answering, which is what made the death buzz go missing.
  if (airconsole && typeof airconsole.vibrate === 'function') {
    try {
      if (hit) {
        airconsole.vibrate(500);
      } else {
        airconsole.vibrate(200);
        setTimeout(() => {
          try {
            airconsole.vibrate(200);
          } catch {
            buzz(pattern);
          }
        }, 300);
      }
    } catch {
      buzz(pattern);
      return;
    }
  }
  buzz(pattern);
}

// Haptics are a nicety, never a requirement.
function buzz(pattern) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch {
    /* no haptics on this device */
  }
}

// A short gold toast that does not disturb whatever screen is underneath.
function flashToast(text) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('on');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 2400);
}

// ---------------------------------------------------------------- help sheet

// The rulebook is one tap from every screen and lives outside #root, so state
// pushes keep redrawing the hand underneath without resetting a scroll or
// closing the sheet mid-sentence.
let helpEl = null;

function helpHtml() {
  return (
    `<div class="help-sheet" role="dialog" aria-modal="true" aria-labelledby="help-title">` +
    `<div class="help-head">` +
    `<div class="help-heading">` +
    `<div class="help-title" id="help-title">How to play</div>` +
    `<div class="help-brand">Gotcha! The Card &amp; Marble Game</div>` +
    `</div>` +
    `<button class="help-x" data-help-close aria-label="Close rules">&times;</button>` +
    `</div>` +
    `<div class="help-body scrollable">` +
    `<p class="help-goal">Partners sit opposite. Play one card a turn, knock rivals back to base, ` +
    `and be the first team with every marble Home: eight at a four-player table, twelve at six.</p>` +
    `<h3>Before you start</h3>` +
    `<ul>` +
    `<li>AirConsole names the <b>master</b> phone (its master controller). On that phone the host ` +
    `picks the board: auto-detect (a four-player table for 1 to 4 players, a six-player table for ` +
    `5 or 6), a fixed four-player table (1 to 4 players) or a fixed six-player table (1 to 6). ` +
    `Empty seats are played by bots.</li>` +
    `<li>At a six-player table the host also picks the teams before the match starts: ` +
    `<b>3 v 3</b> (two teams of three) or <b>three teams of 2</b>. The other phones wait for the host ` +
    `to pick, and the match starts as soon as they do.</li>` +
    `<li>The host phone has <b>House rules</b> settings, changed between games only. The ` +
    `<b>mercy rule</b> can be turned off for the original rules: throw-ins still skip the hand, but ` +
    `nobody is counted out. It is on by default, and every phone and the TV show when it is off.</li>` +
    `<li>Tap a colour and you sit at that colour. A colour is a seat, so your pick never moves anyone ` +
    `else's marbles.</li>` +
    `<li><b>Swap</b> hands your colour to the player who asked for it, then you pick again &mdash; or ` +
    `tap Ready with no colour and take the last seat left. Swap needs another player still not ready.</li>` +
    `<li>The last player to tap Ready takes the open seat and starts the match; anyone past the last ` +
    `seat joins the next one.</li>` +
    `</ul>` +
    `<h3>Every turn</h3>` +
    `<ul>` +
    `<li>Tap a card, pick a move, then <b>Confirm</b>. The turn passes clockwise.</li>` +
    `<li>The deck is two standard packs with four jokers, 108 cards. A hand is six cards each; at a ` +
    `four-player table every third hand drops to five.</li>` +
    `<li>75 seconds a turn, with the clock in your top bar: it turns amber and buzzes with ` +
    `10 seconds left, then the table plays the turn for you.</li>` +
    `<li>When every player has played or thrown in, a fresh hand is dealt.</li>` +
    `<li>The dealer is picked at random for the first game, then the deal passes one seat ` +
    `clockwise when a new deck is opened. The dealer starts each hand.</li>` +
    `<li>Every seat starts with its first marble already out on its start spot, and three in base.</li>` +
    `</ul>` +
    `<h3>The cards</h3>` +
    `<div class="help-cards">` +
    helpCard('A &middot; Joker', 'Get a marble out of base, or move 1.') +
    helpCard('K', 'Get a marble out; with nothing left in base, move 13.') +
    helpCard('Q', 'Move 12.') +
    helpCard('J', 'Move 11, or swap marbles.') +
    helpCard('7', 'Seven steps: all on one marble, or split between several.') +
    helpCard('4', 'Move one of your track marbles back 4 holes.') +
    helpCard('Numbers', '2, 3, 5, 6, 8, 9, 10 move that many holes forward.') +
    `</div>` +
    `<h3>Splits &amp; swaps</h3>` +
    `<ul>` +
    `<li>A <b>7</b> is seven steps total: all on one marble or shared between several. Every step ` +
    `must be legal, and all seven must be used or the card cannot be played.</li>` +
    `<li>A <b>Jack swap</b> exchanges one of your on-track marbles with any rival on-track marble. ` +
    `It is two picks &mdash; yours first, then theirs &mdash; and then <b>Confirm</b>. Base and ` +
    `home-row marbles are safe.</li>` +
    `<li>When the second pick or <b>Confirm</b> is below the fold, three chevrons at the bottom edge ` +
    `say so &mdash; tap them to go down.</li>` +
    `<li>A <b>4</b> is the backward move: only a marble that is on the track can take it. Backing up ` +
    `runs along the track, so it goes past your own home row and the marbles parked in it &mdash; they ` +
    `are never in that line and never block it. It captures the same way a forward move does: land ` +
    `exactly on a rival and that marble goes back to base.</li>` +
    `<li>On the track you can never land on, or jump over, one of your own marbles.</li>` +
    `</ul>` +
    `<h3>Gotchas &amp; the home row</h3>` +
    `<ul>` +
    `<li>Land exactly on a rival and it goes back to base &mdash; that is a <b>Gotcha</b>. Passing over does nothing.</li>` +
    `<li>Coming out of base knocks a rival off your start spot; your own marble is never knocked, ` +
    `so move it on before a Get-Out can use the spot.</li>` +
    `<li>A full lap leads into your private four-hole home row. Park one marble in every hole and ` +
    `you are Home &mdash; one marble per hole.</li>` +
    `<li>Counts must be exact to reach a home hole: no landing on a parked marble and no hopping ` +
    `over one, even in your own row. A parked marble stays home for good.</li>` +
    `</ul>` +
    `<h3>Toss &amp; mercy</h3>` +
    `<ul>` +
    `<li>No card in your hand can move anything? <b>Throw in the whole hand</b> and sit out the rest ` +
    `of that hand. If any card has a legal move, you must play it.</li>` +
    `<li>A throw-in counts only when you play no card at all in that hand. Throw in on two hands ` +
    `in a row and you are out of the game on the next hand (mercy rule), whatever your cards are. ` +
    `Playing a card clears your count to zero, and a throw-in after you have played a card in the ` +
    `same hand does not count. With the mercy rule turned off in House rules, throw-ins never ` +
    `count and nobody is out by mercy.</li>` +
    `<li>Your marbles leave the board when you are out. Your team plays on without you: bring ` +
    `your own four marbles home to win. The deal passes on if you held the deck.</li>` +
    `</ul>` +
    `<h3>Assists</h3>` +
    `<p class="help-line">With all four of your marbles home, pick your partner to <b>back</b> for the rest of ` +
    `the match, and your team can still win when the partner brings all of their marbles home. ` +
    `The winner is the first team to get all of its marbles home; the team size comes from the ` +
    `host's choice at six players (two teams of three, or three teams of two). Then every player ` +
    `votes on a rematch, and the first team to win three matches takes the series. The win is ` +
    `flashed on the TV before the result card appears, and the master can send the TV back to the ` +
    `final board to look at it.</p>` +
    `<h3>Bots</h3>` +
    `<p class="help-line">Empty seats are played by bots, and each one has its own temper: some play it ` +
    `balanced, some guard their marbles, some hunt <b>Gotchas</b>. None of them will send their own ` +
    `partner home while they have any other move.</p>` +
    `<p class="help-note">The turn clock keeps running while this sheet is open.</p>` +
    `<button class="help-done" data-help-close>Back to the game</button>` +
    `</div>` +
    `</div>`
  );
}

function helpCard(rank, text) {
  return `<div class="help-card"><span class="r">${rank}</span><span class="d">${text}</span></div>`;
}

function helpSheet() {
  if (helpEl) return helpEl;
  helpEl = document.createElement('div');
  helpEl.className = 'help';
  helpEl.hidden = true;
  helpEl.innerHTML = helpHtml();
  helpEl.addEventListener('click', (event) => {
    if (event.target === helpEl || event.target.closest('[data-help-close]')) setHelp(false);
  });
  document.body.appendChild(helpEl);
  return helpEl;
}

function setHelp(open) {
  helpSheet().hidden = !open;
  paintMoreCue();
}

// ---------------------------------------------------------------- sound sheet

// The master's phone sets the room's mix. The sheet lives outside #root like the
// rulebook, so a state push cannot close it halfway through an adjustment.
let soundEl = null;

function mixRow(label, key, value) {
  return (
    `<div class="sound-row"><span class="sound-label">${label}</span>` +
    `<span class="sound-step">` +
    `<button data-act="mix-down" data-key="${key}" aria-label="Turn ${label.toLowerCase()} down">&minus;</button>` +
    `<b>${value}%</b>` +
    `<button data-act="mix-up" data-key="${key}" aria-label="Turn ${label.toLowerCase()} up">+</button>` +
    `</span></div>`
  );
}

// The four beds, as a grid of pills: the one the room is hearing is lit, so a
// phone can see the current vibe at a glance rather than working it out.
function vibeGrid() {
  return (
    '<div class="vibe-grid">' +
    MUSIC_VIBES.map((vibe) => {
      const on = audio.track === vibe.id;
      return (
        `<button class="vibe-opt${on ? ' on' : ''}" data-act="track" data-track="${vibe.id}" aria-pressed="${on}">` +
        `<span class="t">${vibe.label}</span>` +
        `<span class="s">${vibe.blurb}</span>` +
        `</button>`
      );
    }).join('') +
    '</div>'
  );
}

function soundHtml() {
  return (
    `<div class="help-sheet sound-sheet" role="dialog" aria-modal="true" aria-labelledby="sound-title">` +
    `<div class="help-head"><div class="help-heading">` +
    `<div class="help-title" id="sound-title">Sound</div>` +
    `<div class="help-brand">Set from the master's phone</div>` +
    `</div><button class="help-x" data-sound-close aria-label="Close sound">&times;</button></div>` +
    `<div class="help-body scrollable">` +
    `<div class="section-title">Music vibe</div>` +
    vibeGrid() +
    mixRow('Music', 'music', audio.music) +
    mixRow('Effects', 'sfx', audio.sfx) +
    `<div class="sound-row"><span class="sound-label">Music bed</span>` +
    `<button class="sound-toggle ${audio.musicOn ? 'on' : ''}" data-act="music-toggle">` +
    `${audio.musicOn ? 'On' : 'Off'}</button></div>` +
    `<p class="help-note">Changing the vibe crossfades the music over a second; the volume covers every track. Turning the music off leaves every cue on.</p>` +
    `</div></div>`
  );
}

function paintSound() {
  if (soundEl) soundEl.innerHTML = soundHtml();
}

// A state push carries a mix that may have been changed elsewhere, so an open
// sheet is repainted rather than left showing stale levels. A phone that has
// lost the master seat (its owner went quiet and another phone took over) puts
// the sheet away instead of offering controls the screen would refuse.
function refreshSound() {
  if (!soundEl || soundEl.hidden) return;
  if (!canSetSound()) {
    soundEl.hidden = true;
    return;
  }
  paintSound();
}

function openSound() {
  if (!soundEl) {
    soundEl = document.createElement('div');
    soundEl.className = 'help';
    soundEl.hidden = true;
    soundEl.addEventListener('click', (event) => {
      if (event.target === soundEl || event.target.closest('[data-sound-close]')) {
        soundEl.hidden = true;
        return;
      }
      const target = event.target.closest('[data-act]');
      if (!target) return;
      const act = target.getAttribute('data-act');
      const key = target.getAttribute('data-key');
      if (act === 'mix-up' || act === 'mix-down') {
        if (key !== 'music' && key !== 'sfx') return;
        audio[key] = Math.max(0, Math.min(100, audio[key] + (act === 'mix-up' ? 10 : -10)));
      } else if (act === 'music-toggle') {
        audio.musicOn = !audio.musicOn;
      } else if (act === 'track') {
        // Painted before the round trip: the pill lights the moment it is
        // tapped, and the screen's next payload confirms it.
        const track = target.getAttribute('data-track');
        if (!track) return;
        audio.track = track;
        paintSound();
        send({ t: 'track', track });
        return;
      } else {
        return;
      }
      paintSound();
      send({ t: 'audio', music: audio.music, sfx: audio.sfx, musicOn: audio.musicOn });
    });
    document.body.appendChild(soundEl);
  }
  paintSound();
  soundEl.hidden = false;
}

function renderNotice() {
  root.innerHTML =
    `<div class="topbar"><div><div class="me">Gotcha!</div><div class="sub">Waiting for a seat</div></div>` +
    `<div class="badge">Wait</div>` +
    soundButton() +
    `</div>` +
    `<div class="waiting"><b>${escapeHtml(notice.title)}</b><br>${escapeHtml(notice.text)}</div>` +
    statsHtml();
}

// The screen keeps the series score across rematches; this phone says where the
// player's own team stands in it, in their own words.
function seriesLine() {
  const s = you && you.series;
  if (!s || !s.games) return '';
  const score = `${s.wins}\u2013${s.losses}`;
  const up = s.wins > s.losses;
  if (s.complete) {
    return (
      `<div class="series-line ${up ? 'up' : ''}">` +
      `Series ${up ? 'won' : 'lost'} ${score} \u00b7 a fresh series starts in the lobby</div>`
    );
  }
  const standing = up
    ? `You're up ${score}`
    : s.wins < s.losses
      ? `You're down ${score}`
      : `Level at ${score}`;
  return `<div class="series-line ${up ? 'up' : ''}">${standing} in the series \u00b7 first to ${s.target}</div>`;
}

function masterName() {
  const master = (lobby && lobby.humans ? lobby.humans : []).find((p) => p.master);
  return master ? master.name : 'The master';
}

// The saved numbers are public, so they are checked again here before they are
// drawn: a string, a negative number or a missing field just reads as zero.
function statsHtml() {
  const s = stats;
  if (!s || typeof s !== 'object') return '';
  const n = (value) => {
    const num = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : 0;
    return num > 0 ? Math.min(1000000, num) : 0;
  };
  const cell = (label, value) =>
    `<div class="stat"><span class="k">${label}</span><span class="v">${value}</span></div>`;
  return (
    `<div class="stats">` +
    `<div class="stats-head">Your stats</div>` +
    `<div class="stats-grid">` +
    cell('Games', n(s.games)) +
    cell('Won', n(s.wins)) +
    cell('Hands', n(s.hands)) +
    cell('Hands won', n(s.handsWon)) +
    cell('Streak', n(s.streak)) +
    cell('Best streak', n(s.bestStreak)) +
    cell('Throw-ins', n(s.throwIns)) +
    cell('Mercy outs', n(s.mercy)) +
    `</div></div>`
  );
}

function renderLobby() {
  const humans = lobby.humans || [];
  const bots = lobby.bots || 0;
  const board = lobby.boardSize;
  const readyCount = humans.filter((p) => p.ready).length;
  // No seat means the phone gave its colour away (so it can pick again), or the
  // table is full and it is waiting for the next match.
  const myColour = Number.isInteger(you.seat) && you.seat >= 0 ? you.seat : null;
  const notice =
    myColour === null
      ? bots > 0
        ? '<div class="waiting">No colour yet \u2014 pick a free one, or tap Ready to take the last seat.</div>'
        : '<div class="waiting">The table is full. You will join the next match.</div>'
      : '';
  const modeButton = (mode, title, sub) =>
    `<button class="lobby-opt ${lobby.mode === mode ? 'on' : ''}" data-act="mode" data-mode="${mode}">` +
    `<span class="t">${title}</span><span class="s">${sub}</span></button>`;

  // Every colour is a place at the table: your own, one another phone is
  // standing in, or empty. A four-player board offers four colours because the
  // other two are not positions on it.
  const holders = new Map();
  for (const h of humans) holders.set(h.seat, h);
  const colourGrid =
    '<div class="colour-grid">' +
    PLAYER_COLORS.slice(0, board).map((hex, i) => {
      const mine = i === myColour;
      const holder = mine ? null : holders.get(i);
      const note = mine ? 'You' : holder ? holder.name : 'Open';
      return (
        `<button class="colour-opt${mine ? ' on' : ''}${holder ? ' locked' : ''}"` +
        ` data-act="color" data-color="${i}" aria-pressed="${mine}"` +
        `${holder ? ' disabled' : ''}>` +
        `<span class="dot" style="background:${hex}"></span>` +
        `<span class="t">${COLOR_NAMES[i]}</span>` +
        `<span class="s">${escapeHtml(note)}</span></button>`
      );
    }).join('') +
    '</div>';

  const mercyOn = !lobby.houseRules || lobby.houseRules.mercy !== false;
  const teamPicked = lobby.teamSetup === '3v3' || lobby.teamSetup === '3x2';
  const teamButton = (setup, title, sub) =>
    `<button class="lobby-opt ${lobby.teamSetup === setup ? 'on' : ''}" data-act="teams" data-setup="${setup}">` +
    `<span class="t">${title}</span><span class="s">${sub}</span></button>`;
  // Only the host phone chooses the teams, and only on a six-player board.
  const teamPicker =
    board === 6
      ? `<div class="section-title">Team setup${teamPicked ? ' &middot; picked' : ''}</div>` +
        `<div class="lobby-options">` +
        teamButton('3v3', '3 v 3', 'Two teams of three &middot; Red, Green &amp; Purple vs Blue, Yellow &amp; Orange') +
        teamButton('3x2', 'Three teams of 2', 'Red &amp; Yellow, Blue &amp; Purple, Green &amp; Orange') +
        `</div>` +
        (teamPicked
          ? ''
          : `<div class="lobby-foot">Pick the teams and the match starts once everyone is ready.</div>`)
      : '';
  // House rules: one heading for this and any switches added later. Only the
  // host phone gets the switch; every phone shows the current value in the
  // lobby header above.
  const houseRules =
    `<div class="section-title">House rules</div>` +
    (you.isMaster
      ? `<div class="lobby-options">` +
        `<button class="lobby-opt ${mercyOn ? 'on' : ''}" data-act="mercy" data-on="${mercyOn ? 'false' : 'true'}">` +
        `<span class="t">Mercy rule: ${mercyOn ? 'ON' : 'OFF'}</span>` +
        `<span class="s">${
          mercyOn
            ? 'Two throw-in hands in a row and a player is out on the next hand'
            : 'Original rules: throw-ins skip the hand, nobody is out by mercy'
        }</span></button></div>` +
        `<div class="lobby-foot">House rules can only be changed between games.</div>`
      : `<div class="lobby-foot">Mercy rule: ${mercyOn ? 'ON' : 'OFF'} &middot; set by the host</div>`);
  const setup = you.isMaster
    ? `<div class="section-title">Board size</div><div class="lobby-options">` +
      modeButton('auto', 'Auto-Detect Board', '4-player board for 1-4 players &middot; 6-player for 5+') +
      modeButton('four', '4-Player Board', 'Always 4 players &middot; extra players wait for the next match') +
      modeButton('six', '6-Player Board', 'Always 6 players, empty seats filled by bots') +
      `</div>` +
      teamPicker +
      houseRules
    : (board === 6 && !teamPicked
        ? `<div class="waiting"><b>Waiting for the host to pick teams</b></div>`
        : board === 6
          ? `<div class="waiting"><b>Teams are set.</b><br>Tap Ready and the match starts once everyone is ready.</div>`
          : `<div class="waiting"><b>${escapeHtml(masterName())}</b> is choosing the board.<br>You can get ready meanwhile.</div>`) +
      houseRules;

  const rows = humans
    .map(
      (p) =>
        `<div class="lobby-row ${p.ready ? 'ready' : ''} ${p.seat === you.seat ? 'you' : ''}">` +
        `<span class="chip" style="background:${colorOf(p.seat)}"></span>` +
        `<span class="name">${escapeHtml(p.name)}${p.master ? ' &middot; host' : ''}</span>` +
        (p.seat === you.seat ? '<span class="tag-you">you</span>' : '') +
        `<span class="state">${p.ready ? 'Ready' : 'Waiting'}</span></div>`
    )
    .join('');

  root.innerHTML =
    `<div class="topbar"><div><div class="me">Gotcha!</div><div class="sub">${you.isMaster ? 'You are the master' : 'Lobby'}</div></div>` +
    `<div class="badge ${you.ready ? 'turn' : ''}">${you.ready ? 'Ready' : 'Lobby'}</div>` +
    soundButton() +
    `</div>` +
    `<div class="lobby-board"><b>${board}-player board</b>` +
    `<span>${humans.length} player${humans.length === 1 ? '' : 's'}` +
    (bots ? ` + ${bots} bot${bots === 1 ? '' : 's'}` : '') +
    ` &middot; ${lobby.mode === 'six' ? 'set to 6' : lobby.mode === 'four' ? 'set to 4' : 'auto'}</span>` +
    `<span>House rules &middot; Mercy rule: ${mercyOn ? 'ON' : 'OFF'}</span>` +
    seriesLine() +
    `</div>` +
    statsHtml() +
    setup +
    `<div class="section-title">Your colour &middot; ${myColour === null ? 'waiting for one' : COLOR_NAMES[myColour]}</div>` +
    notice +
    colourGrid +
    `<div class="section-title">Players &middot; ${readyCount}/${humans.length} ready</div>` +
    `<div class="lobby-list">${rows}</div>` +
    `<button class="ready-btn ${you.ready ? 'on' : ''}" data-act="ready">${you.ready ? 'Ready \u2713 \u2014 tap to cancel' : 'Ready'}</button>` +
    (myColour === null ? '' : '<button class="swap-btn" data-act="swap">Swap colour</button>') +
    `<div class="lobby-foot">${
      myColour === null
        ? 'Ready takes the last seat left when every other player is ready.'
        : you.ready
          ? 'Swap hands your colour to whoever asked for it, and you pick again.'
          : 'Pick a free colour to sit at, then Ready.'
    }</div>`;
}

// Where this phone finished: winning team first, then marbles home, then the
// Gotchas it landed.
function placementOf(seat) {
  const rows = pub.players.slice().sort((a, b) => {
    const aw = a.team === pub.winnerTeam ? 1 : 0;
    const bw = b.team === pub.winnerTeam ? 1 : 0;
    if (aw !== bw) return bw - aw;
    if (b.home !== a.home) return b.home - a.home;
    return (b.captures || 0) - (a.captures || 0) || a.seat - b.seat;
  });
  return { index: rows.findIndex((p) => p.seat === seat) + 1, total: rows.length };
}

function ordinal(n) {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
  return `${n}${suffix}`;
}

function renderOver() {
  const team = pub.winnerTeam;
  const won = you && team !== null && you.team === team;
  const place = placementOf(you.seat);
  const rematch = you.rematch || {};
  const mercyOn = !pub.houseRules || pub.houseRules.mercy !== false;
  const houseLine = `<div class="over-place">House rules &middot; Mercy rule: ${mercyOn ? 'ON' : 'OFF'}</div>`;
  const rows = pub.players
    .slice()
    .sort((a, b) => (a.team === team ? 0 : 1) - (b.team === team ? 0 : 1) || a.seat - b.seat)
    .map(
      (p) =>
        `<div class="over-row ${p.team === team ? 'won' : ''}">` +
        `<span class="chip" style="background:${colorOf(p.seat)}"></span>` +
        `<span class="name">${escapeHtml(p.name)}</span>` +
        `<span class="num">${p.home}<small>HOME</small></span>` +
        `<span class="num">${p.captures || 0}<small>GOTCHAS</small></span></div>`
    )
    .join('');
  root.innerHTML =
    `<div class="over ${won ? 'won' : ''}">` +
    `<div class="over-tools">${soundButton()}</div>` +
    `<div class="over-kicker">${won ? 'Victory' : 'Game over'}</div>` +
    `<h2>${won ? 'YOUR TEAM WINS!' : team === null ? 'GAME OVER' : `${escapeHtml(teamName(team, pub.count, pub.teamSetup).toUpperCase())} WIN`}</h2>` +
    `<div class="over-place">You finished <b>${ordinal(place.index)}</b> of ${place.total}` +
    ` &middot; <span class="team-swatch" style="background:${teamGradient(you.team, pub.count, pub.teamSetup)}"></span>` +
    `${escapeHtml(teamName(you.team, pub.count, pub.teamSetup))}</div>` +
    seriesLine() +
    statsHtml() +
    `<div class="section-title">Match stats</div><div class="teams">${rows}</div>` +
    houseLine +
    // The host can change the house rules between games, here or in the lobby.
    (you.isMaster
      ? `<button class="review-btn" data-act="mercy" data-on="${mercyOn ? 'false' : 'true'}">` +
        `HOUSE RULES &middot; MERCY RULE: ${mercyOn ? 'ON' : 'OFF'} &middot; TAP TO TURN ${
          mercyOn ? 'OFF' : 'ON'
        } FOR THE NEXT MATCH</button>`
      : '') +
    // The master owns the TV's result card: they can lift it to put the finished
    // board back up for a look, and bring the result back afterwards.
    (you.isMaster
      ? `<button class="review-btn ${pub.review ? 'on' : ''}" data-act="review">` +
        `${pub.review ? 'SHOW THE RESULT' : 'REVIEW THE FINAL BOARD'}</button>`
      : '') +
    `<button class="rematch-btn ${rematch.voted ? 'on' : ''}" data-act="rematch">` +
    `${rematch.voted ? 'REMATCH VOTED \u2713' : 'REMATCH'}</button>` +
    `<button class="exit-btn" data-act="exit">RETURN TO LOBBY</button>` +
    `<div class="over-votes">${rematch.votes || 0}/${rematch.total || 0} voted for a rematch` +
    ` \u00b7 everyone has to agree</div>` +
    `</div>`;
}

function render() {
  // Every screen carries the player's colour: the stripe along the top edge and
  // the nameplate both read --me, and it is kept current across state pushes.
  if (you && you.seat >= 0) document.documentElement.style.setProperty('--me', colorOf(you.seat));
  else document.documentElement.style.removeProperty('--me');
  if (notice) {
    renderNotice();
    return;
  }
  if (lobby) {
    renderLobby();
    return;
  }
  if (!pub || !you) {
    if (!root.querySelector('.loading')) {
      root.innerHTML = '<div class="loading">Connecting to the screen&hellip;</div>';
    }
    return;
  }
  if (pub.phase === 'over') {
    renderOver();
    return;
  }
  if (pub.paused) {
    renderPaused();
    return;
  }
  if (pub.dealing) {
    renderDealing();
    return;
  }
  if (you.out) {
    renderOut();
    return;
  }
  if (you.needAssistChoice) {
    root.innerHTML =
      topbar('Home', false) +
      (pub.mercyRule === false ? `<div class="dealer-line">House rules &middot; mercy rule off</div>` : '') +
      assistHtml();
    return;
  }
  if (!you.isTurn) {
    renderWaiting();
    return;
  }
  renderTurn();
}

// ------------------------------------------------------- "more below" cue

// A Jack swap lists your own marbles, then the rivals' marbles, and Confirm
// sits under both: on a short phone that is more than one screen, and a player
// who has never seen the layout does not know to scroll. This cue is three
// chevrons pinned to the bottom edge. It shows only while there is something
// below the fold, a tap takes the player down to the next step, and it is gone
// the moment the bottom is reached, so it never sits over a button.
let moreEl = null;

function moreCue() {
  if (moreEl) return moreEl;
  moreEl = document.createElement('button');
  moreEl.type = 'button';
  moreEl.className = 'more-below';
  moreEl.setAttribute('aria-label', 'More below. Scroll down to the next step.');
  moreEl.innerHTML =
    `<svg viewBox="0 0 24 28" width="22" height="26" aria-hidden="true" focusable="false">` +
    `<path d="M3 3 L12 9.5 L21 3" /><path d="M3 11 L12 17.5 L21 11" /><path d="M3 19 L12 25.5 L21 19" />` +
    `</svg>`;
  moreEl.addEventListener('click', () => {
    // The next step is the button that plays the card; if that is already on
    // screen, step down a screenful instead.
    const step = root.querySelector('[data-act="confirm"], .toss, [data-act="rematch"], [data-act="exit"]');
    const box = step ? step.getBoundingClientRect() : null;
    if (box && box.bottom > window.innerHeight) {
      step.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    window.scrollBy({ top: Math.round(window.innerHeight * 0.8), behavior: 'smooth' });
  });
  document.body.appendChild(moreEl);
  return moreEl;
}

function paintMoreCue() {
  const el = moreCue();
  const sheetOpen = Boolean(document.querySelector('.help:not([hidden])'));
  const below = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
  el.classList.toggle('on', !sheetOpen && below > 28);
}

// A tap that only redraws the options under the hand keeps the page where it
// was: a player already scrolled down to Confirm must not be thrown back to the
// top of the page by the redraw.
function renderHere() {
  const y = window.scrollY;
  render();
  if (window.scrollY !== y) window.scrollTo(0, y);
}

// ------------------------------------------------------------------ input

root.addEventListener('click', (event) => {
  const target = event.target.closest('[data-act]');
  if (!target) return;
  const act = target.getAttribute('data-act');

  // The rulebook is available whenever there is a topbar, and it must still
  // close if a notice arrives and clears the player state underneath it.
  if (act === 'help') {
    setHelp(true);
    return;
  }

  if (act === 'sound') {
    openSound();
    return;
  }

  if (!you) return;

  // Any phone at the table can freeze it and any can release it again.
  if (act === 'pause') {
    send({ t: 'pause' });
    return;
  }

  // Only the dealer holds the button, and the screen ignores the message from
  // any other seat, so this check is a courtesy rather than the rule.
  if (act === 'shuffle') {
    if (!pub || !pub.dealing || pub.dealer !== you.seat) return;
    shuffleSent = true;
    renderHere();
    send({ t: 'shuffle' });
    return;
  }

  if (act === 'mode' && lobby) {
    lobby.mode = target.getAttribute('data-mode') === 'six' ? 'six' : 'auto';
    render();
    send({ t: 'mode', mode: lobby.mode });
    return;
  }

  // The host picks the teams on a six-player table; picking also counts as the
  // host being ready, so the match starts as soon as everyone else is ready.
  if (act === 'teams' && lobby) {
    const setup = target.getAttribute('data-setup') === '3x2' ? '3x2' : '3v3';
    lobby.teamSetup = setup;
    you.ready = true;
    render();
    send({ t: 'teams', setup });
    return;
  }

  // House rules: the host turns the mercy rule on or off between games, in the
  // lobby or on the result card. The screen refuses changes during a match.
  if (act === 'mercy') {
    const next = target.getAttribute('data-on') !== 'false';
    if (lobby) {
      lobby.houseRules = { ...(lobby.houseRules || {}), mercy: next };
      render();
      send({ t: 'mercy', on: next });
    } else if (pub && pub.phase === 'over' && you && you.isMaster) {
      pub.houseRules = { ...(pub.houseRules || {}), mercy: next };
      render();
      send({ t: 'mercy', on: next });
    }
    return;
  }

  if (act === 'ready' && lobby) {
    you.ready = !you.ready;
    render();
    send({ t: 'ready', ready: you.ready });
    return;
  }

  // Picking a colour moves the phone into that seat, and it also steps a ready
  // phone back out of Ready, so a table can rearrange before the deal.
  if (act === 'color' && lobby) {
    const index = Number(target.getAttribute('data-color'));
    if (!Number.isInteger(index)) return;
    you.seat = index;
    you.ready = false;
    render();
    send({ t: 'color', color: index });
    return;
  }

  // Swap gives the colour up rather than trading it: the screen frees the seat
  // and this phone goes back to choosing, which is how a table arranges itself
  // without anyone being moved against their will.
  if (act === 'swap' && lobby) {
    you.seat = -1;
    you.ready = false;
    render();
    send({ t: 'swap' });
    return;
  }

  if (act === 'rematch' && pub && pub.phase === 'over') {
    (you.rematch = you.rematch || {}).voted = true;
    render();
    send({ t: 'rematch', vote: true });
    return;
  }

  if (act === 'exit' && pub && pub.phase === 'over') {
    send({ t: 'exit' });
    return;
  }

  if (act === 'review' && pub && pub.phase === 'over' && you && you.isMaster) {
    send({ t: 'review', on: !pub.review });
    return;
  }

  if (act === 'card') {
    const idx = Number(target.getAttribute('data-idx'));
    const entry = (you.cards || [])[idx];
    if (!entry || entry.options.length === 0) return;
    if (sel.cardIdx === idx) {
      sel = { cardIdx: null, cardId: null, key: null };
      alloc = [];
      jackMode = null;
      swapMine = null;
              sendSelect();
        sendAlloc();
        sendFocus(null);
        renderHere();
        return;
    }
    sel = { cardIdx: idx, cardId: entry.card.id, key: null };
    alloc = [];
    jackMode = null;
    swapMine = null;
    if (entry.options.length === 1) sel.key = entry.options[0].key;
    if (sel.key === 'split') {
      alloc = [];
      sendAlloc();
    }
    sendSelect();
    sendFocus(marbleOfSelection());
    renderHere();
    return;
  }

  if (act === 'opt') {
    sel.key = target.getAttribute('data-key');
    sendSelect();
    sendFocus(marbleOfSelection());
    renderHere();
    return;
  }

  if (act === 'jack-move') {
    jackMode = 'move';
    sel.key = null;
    sendSelect();
    render();
    return;
  }

  if (act === 'jack-swap') {
    jackMode = 'swap';
    swapMine = null;
    sel.key = null;
    sendSelect();
    render();
    return;
  }

  if (act === 'swap-mine') {
    const id = target.getAttribute('data-id');
    const entry = (you.cards || [])[sel.cardIdx];
    const valid = entry && entry.options.some((o) => o.type === 'swap' && o.marble === id);
    if (!valid) return;
    swapMine = id;
    sel.key = null;
    sendSelect();
    sendFocus(id);
    renderHere();
    return;
  }

  if (act === 'swap-target') {
    const key = target.getAttribute('data-key');
    const entry = (you.cards || [])[sel.cardIdx];
    const option = entry && entry.options.find((o) => o.type === 'swap' && o.key === key && o.marble === swapMine);
    if (!option) return;
    sel.key = option.key;
    sendSelect();
    renderHere();
    return;
  }

  if (act === 'split-plus') {
    const id = target.getAttribute('data-id');
    sendFocus(id);
    if (alloc.length >= 7) return;
    alloc = alloc.concat(id);
    sendAlloc();
    renderHere();
    return;
  }

  if (act === 'split-minus') {
    const id = target.getAttribute('data-id');
    sendFocus(id);
    let index = -1;
    for (let i = alloc.length - 1; i >= 0; i -= 1) {
      if (alloc[i] === id) {
        index = i;
        break;
      }
    }
    if (index >= 0) {
      alloc = alloc.slice(0, index).concat(alloc.slice(index + 1));
      sendAlloc();
      renderHere();
    }
    return;
  }

  if (act === 'confirm') {
    if (sel.cardIdx === null || !sel.key) return;
    send({
      t: 'play',
      cardIdx: sel.cardIdx,
      key: sel.key,
      alloc: sel.key === 'split' ? alloc : undefined,
    });
    sel = { cardIdx: null, cardId: null, key: null };
    alloc = [];
    jackMode = null;
    swapMine = null;
    sendFocus(null);
    render();
    return;
  }

  if (act === 'toss') {
    send({ t: 'toss' });
    sel = { cardIdx: null, cardId: null, key: null };
    alloc = [];
    jackMode = null;
    swapMine = null;
    sendFocus(null);
    render();
    return;
  }

  if (act === 'assist') {
    send({ t: 'assist', target: Number(target.getAttribute('data-seat')) });
  }
});

// Every redraw can change how much of the page is under the fold, so the cue is
// repainted with it; scrolling moves the fold, so it is repainted then too.
new MutationObserver(paintMoreCue).observe(root, { childList: true, subtree: true });
window.addEventListener('scroll', paintMoreCue, { passive: true });

window.addEventListener('resize', () => {
  paintPreview();
  paintMoreCue();
});

window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  setHelp(false);
  if (soundEl) soundEl.hidden = true;
});

connect();
