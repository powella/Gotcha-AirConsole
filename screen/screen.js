// Big screen: AirConsole wiring, lobby, and canvas board rendering.

import {
  createGame,
  playOption,
  tossHand,
  chooseAssist,
  personalView,
  publicView,
  controlSeatOf,
  setSelection,
  setSplitAlloc,
  note,
  finishDealing,
  nextDealerSeat,
  setPaused,
} from '../shared/engine.js';
import { buildBoard, countMarks, positionOf } from '../shared/board.js';
import { BOT_STYLES, botChoice, botStyleFor } from '../shared/bots.js';
import {
  COLOR_NAMES,
  HOME_HOLES,
  PLAYER_COLORS,
  colorIndexFor,
  normalizeTeamSetup,
  teamColors,
  teamCountFor,
  teamName,
  teamOf,
} from '../shared/config.js';
import { restorableSeat } from '../shared/seats.js';
import { STATS_KEY, sanitizeStats, recordGame, resultForGame } from '../shared/stats.js';

// Bay tints: a lighter shade of the same hue used for the base bays, which
// need extra brightness to hold up when empty. Blue, purple and orange sit
// darker than red, green and yellow, so their tints are raised furthest.
const BASE_COLORS = ['#ff7070', '#8fd0ff', '#4ee3a0', '#ffe93f', '#d9b4ff', '#ff9a55'];
// A finished seat recedes without becoming invisible: its fills and glows drop
// to FINISHED_FILL, while every boundary stroke holds at FINISHED_EDGE so the
// quadrant layout still reads across a room.
const FINISHED_FILL = 0.62;
const FINISHED_EDGE = 0.88;
const FINISHED_MARBLE = 0.35;
const SDK_URL = 'https://www.airconsole.com/api/airconsole-1.11.0.js';
// The SDK hands back a 64 px avatar unless it is asked for more, and the victory
// card draws the face at 146 CSS px — nearly 300 device pixels on a 2x TV.
const PROFILE_PICTURE_PX = 256;
const TAU = Math.PI * 2;

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const panelStatus = document.getElementById('status');
const panelPlayers = document.getElementById('players');
const panelLog = document.getElementById('log');
const panelActions = document.getElementById('actions');
const muteBtn = document.getElementById('mute');
const clockEl = document.getElementById('clock');
const pauseEl = document.getElementById('pause');
const pauseBtn = document.getElementById('pause-toggle');
const pauseResume = document.getElementById('pause-resume');
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlay-title');
const overlayText = document.getElementById('overlay-text');
const overlayActions = document.getElementById('overlay-actions');
const victoryEl = document.getElementById('victory');
const victoryTitle = document.getElementById('victory-title');
const victorySub = document.getElementById('victory-sub');
const victoryWinners = document.getElementById('victory-winners');
const victoryStats = document.getElementById('victory-stats');
const victoryActions = document.getElementById('victory-actions');
const victoryVotes = document.getElementById('victory-votes');
const victorySeries = document.getElementById('victory-series');
const seriesEl = document.getElementById('series');
const confettiCanvas = document.getElementById('confetti');
const confettiCtx = confettiCanvas.getContext('2d');
const rulesBrief = document.getElementById('rules-brief');
const rulesFull = document.getElementById('rules-full');
const rulesOpen = document.getElementById('rules-open');
const rulesClose = document.getElementById('rules-close');
const creditsEl = document.getElementById('credits');
const creditsLink = document.getElementById('credits-open');
const creditsClose = document.getElementById('credits-close');
const creditsBuild = document.getElementById('credits-build');

// The lobby carries a short rules card; the expanded sheet is one button away.
// Both stay out of the way once a match is on the board.
function setRulesBrief(visible) {
  rulesBrief.hidden = !visible;
}

function openRules(open) {
  rulesFull.hidden = !open;
}

rulesOpen.addEventListener('click', () => openRules(true));
rulesClose.addEventListener('click', () => openRules(false));
rulesFull.addEventListener('click', (event) => {
  if (event.target === rulesFull) openRules(false);
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !rulesFull.hidden) openRules(false);
});

const params = new URLSearchParams(location.search);
const hashParams = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
const demoParam = Number(params.get('demo') || hashParams.get('demo'));
const demoMode = demoParam === 4 || demoParam === 6;
// Motion can be forced either way from the URL, which is also how the harness
// runs the screen without waiting out the card animation on every hand.
const motionParam = params.get('motion');
const reducedMotion =
  Boolean(window.__reduceMotion) ||
  motionParam === 'reduce' ||
  (motionParam !== 'full' &&
    Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches));

let airconsole = null;
let seats = [];
let game = null;
let board = null;
let boardCanvas = null;
// Lobby configuration, driven by the master phone before the match starts.
let lobbyMode = 'auto'; // 'auto' | 'six'
// Six-player tables: the master picks '3v3' (two teams of three) or '3x2'
// (three teams of two) before the match starts. Null until they pick.
let lobbyTeamSetup = null;
// House rules. The master can turn the mercy rule off for the original rules.
// It is set between games only (lobby or result card) and is fixed for a match.
let lobbyMercy = true;
// The master is the phone AirConsole names as its master controller, never the
// first phone to arrive. It is read back from the SDK and refreshed when the
// SDK reports a change, on connects and disconnects, and on the 2 s sweep.
let masterDeviceId = null;
let masterKnown = false;
let connectSeq = 0;
// Every connect and disconnect is kept so a dropped phone can be traced on the
// panel and in the console after the fact, not just while it is happening.
const connLog = [];
let connSeq = 0;
let bootLine = '';
// A human turn gets a deadline so one idle phone cannot stall the table. The
// window is generous: a turn often means reading a fresh hand and counting two
// or three possible landings.
const TURN_MS = 75000;
const HURRY_MS = 10000;
// A phone beats every 4 s. A seat that has said nothing for this long is treated
// as gone even when the SDK never reported a disconnect, and a bot covers it.
const SILENCE_MS = 12000;
// The lobby forgives less: a phone that stops talking there is the one thing
// that can leave the table stuck on Ready, and the worst a false positive costs
// is tapping Ready again. Two missed beats, with the 2 s sweep on top.
const LOBBY_SILENCE_MS = 9000;
// When each device was last heard from, keyed by device id.
const lastSeen = new Map();
let turnKey = '';
let turnEnds = 0;
let turnWarned = false;
// Pause and deal are table phases with their own timers; the last frame time is
// shared so both can be measured against the same clock the turn uses.
let clockNow = 0;
// The shuffle and deal beat at the head of every hand. The dealer's phone opens
// it; if that phone has gone the TV deals by itself after DEAL_WAIT_MS, so a
// dropped controller can never leave the table holding a hand it cannot play.
const DEAL_WAIT_MS = 4000;
const SHUFFLE_MS = 950;
const CARD_MS = 110;
const DEAL_SETTLE_MS = 280;
// Longer than the wait and the whole animation, so it only fires when the frame
// loop itself has stopped: the hand is never held on a stalled TV.
const DEAL_BACKSTOP_MS = DEAL_WAIT_MS + SHUFFLE_MS + 6 * 6 * CARD_MS + DEAL_SETTLE_MS + 1500;
let dealTimer = 0;
let dealKey = '';
let dealPlan = null; // the running beat, or null while the TV waits for the dealer
let dealWaitFrom = 0; // clock when the TV started waiting for the dealer's phone
let dealWaitMs = 0;
let dealAsked = false; // the dealer's phone has pressed Shuffle and deal
// The dealer of the last game, so the next game can start one seat on. Cleared
// only by a reload: a rematch and a fresh lobby match are both new games.
let lastDealerSeat = null;
let lastTurnKey = '';
let lastPhase = 'lobby';
let prevHome = {};
let visual = {};
let tweens = [];
// Bumped by hand whenever the screen changes: the boot line on the panel proves
// which build the TV is actually running.
const BUILD = '2026-12-17 house rules';
// Capture blasts: the hole that was hit, the attacker's colour and the sparks
// thrown out of it. Timed against the move animation so the hit lands on cue.
let blasts = [];
// The marble the acting phone is currently pointing at. Only its current slot
// is shared, so the table learns nothing about cards or destinations.
let focusMarble = null;
let dpr = Math.min(window.devicePixelRatio || 1, 2);
let botTimer = null;
// Phones that asked for another match. Cleared whenever the table resets.
let rematchVotes = new Set();
// A rematch resets the board but not the score: the table plays a short series,
// first to SERIES_TARGET games, and the tally stays on screen between games.
const SERIES_TARGET = 3;
let series = { wins: [0, 0], games: 0, complete: false };
let seriesRecorded = false;
// Saved career numbers, keyed by AirConsole uid. The server copy is public and
// anybody can tamper with it, so a value is only ever read through
// sanitizeStats() before it is shown or added to.
const playerStats = new Map();
const statsRequested = new Set();
// Uids whose finished game is already counted in memory. A slow load that
// arrives afterwards must not put the old saved numbers back.
const statsCounted = new Set();
let statsSaved = false;
// Confetti streams behind the winners' cards on the victory screen.
let confetti = [];
let confettiFrameId = 0;
let victoryShown = false;
// The result is held for a beat before it takes the screen: the winning marble
// finishes its move, the panel writes its last line, and the centre plate
// flashes the win like a capture. `winPending` holds that beat.
let winPending = null;
let winTimer = 0;
const WIN_FLASHES = 3;
const WIN_FLASH_MS = 260;
// The master's phone can lift the celebration and put the finished board back on
// the TV, so the table can see exactly how the last marble came home. The match
// stays over either way: play and the rematch vote are untouched.
let reviewBoard = false;
// Nothing the table can see is still moving after this instant. A win screen
// waits for it instead of cutting the last move off mid-hop.
let animUntil = 0;

// ------------------------------------------------------------------ credits

// The credits are a layer over whatever is showing, so the panel can open them
// in the lobby, mid-match and on the victory card alike. The build printed in
// them is the same BUILD the panel boots with, so the date on screen and the
// URL cache-buster can never disagree.
function openCredits(open) {
  creditsEl.hidden = !open;
}

creditsBuild.textContent = `build ${BUILD}`;
creditsLink.addEventListener('click', () => openCredits(true));
creditsClose.addEventListener('click', () => openCredits(false));
creditsEl.addEventListener('click', (event) => {
  if (event.target === creditsEl) openCredits(false);
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !creditsEl.hidden) openCredits(false);
});

// ------------------------------------------------------------------ helpers

function rgba(hex, alpha) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

// A seat's colour is the seat itself. The lobby hands out positions rather than
// colours, so the player standing in the red seat is red on every surface.
function colorOf(seat) {
  return PLAYER_COLORS[colorIndexFor(seat)];
}

// Lighten a seat colour toward white; the home row fades up with it.
function lighten(hex, t) {
  const h = hex.replace('#', '');
  const k = Math.max(0, Math.min(1, t));
  const parts = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16);
    return Math.round(v + (255 - v) * k).toString(16).padStart(2, '0');
  });
  return `#${parts.join('')}`;
}

// ------------------------------------------------------------------ sound

// Small synthesised cues, no assets. A TV is never clicked - the phones are the
// only input - so nothing can wait for "the first tap" on the screen: the room
// would sit in silence for the whole match. The context is built at startup and
// woken at every chance the page gets, because browsers that permit audio start
// it immediately and browsers that do not need some gesture, any gesture.
let audio = null;
let audioBlockedNoted = false;

function ensureAudio() {
  if (!audio) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try {
      audio = new Ctor();
    } catch {
      return null;
    }
  }
  return audio;
}

function wakeAudio() {
  const ac = ensureAudio();
  if (!ac) return null;
  if (ac.state !== 'running') ac.resume().catch(() => {});
  return ac;
}

// Cues are dropped rather than queued while the context is asleep, so a burst
// of old sounds can never arrive minutes later. A dropped cue still tries to
// wake the context, which is how the first sound after a key press gets out.
function audioCtx() {
  const ac = ensureAudio();
  if (!ac) return null;
  if (ac.state === 'running') return ac;
  if (!audioBlockedNoted) {
    audioBlockedNoted = true;
    if (typeof console !== 'undefined' && console.info) {
      console.info('[gotcha] sound is waiting for a gesture on the TV; any key or tap starts it.');
    }
  }
  ac.resume().catch(() => {});
  return null;
}

// Any pointer, tap, key or TV remote press wakes it, including the ones the
// screen already listens for (P to pause, M to mute) and the arrows a remote
// sends. Foreground switches and a short retry window cover browsers that lift
// the autoplay block on their own a moment after load.
for (const type of ['pointerdown', 'touchstart', 'keydown', 'click']) {
  window.addEventListener(type, wakeAudio, true);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) wakeAudio();
});
wakeAudio();
let wakeTries = 0;
const wakeTimer = setInterval(() => {
  wakeAudio();
  wakeTries += 1;
  if (!audio || audio.state === 'running' || wakeTries >= 24) clearInterval(wakeTimer);
}, 500);

// The cues are always on unless the room asks for quiet. The flag is checked in
// tone(), so muting covers every cue at the source rather than at each call site.
let muted = false;

// The room's mix, set from the master's phone: music and cues have their own
// fader, and the music can be switched off without silencing the cues.
const audioMix = { music: 100, sfx: 100, musicOn: true };
let sfxBus = null;

function audioPayload() {
  return { music: audioMix.music, sfx: audioMix.sfx, musicOn: audioMix.musicOn, track: musicVibe };
}

// The cues share one fader between them, so a phone can quiet the table without
// touching the music, and muting still wins over both.
function sfxOut(ac) {
  if (!sfxBus) {
    sfxBus = ac.createGain();
    sfxBus.gain.value = audioMix.sfx / 100;
    sfxBus.connect(ac.destination);
  }
  return sfxBus;
}

// `resume` is passed only by the controls: startup must not build an AudioContext,
// because a page that has merely loaded has had no gesture to start one with.
function setMuted(next, resume = false) {
  muted = next;
  muteBtn.setAttribute('aria-pressed', String(muted));
  muteBtn.setAttribute('aria-label', muted ? 'Sound off — unmute' : 'Sound on — mute');
  muteBtn.title = muted ? 'Sound off (M) to unmute' : 'Sound on (M) to mute';
  // Unmuting is itself a gesture, so it wakes a TV still waiting for one.
  if (!muted && resume) wakeAudio();
}

muteBtn.addEventListener('click', () => setMuted(!muted, true));
window.addEventListener('keydown', (event) => {
  if (event.key === 'm' || event.key === 'M') setMuted(!muted, true);
});
setMuted(false);

// A mix change arrives from the master's phone and is applied to the nodes that
// already exist; anything not built yet picks the value up when it is created.
function setAudioMix(next) {
  const level = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
  };
  audioMix.music = level(next.music, audioMix.music);
  audioMix.sfx = level(next.sfx, audioMix.sfx);
  if (typeof next.musicOn === 'boolean') audioMix.musicOn = next.musicOn;
  if (sfxBus) sfxBus.gain.setTargetAtTime(audioMix.sfx / 100, audio ? audio.currentTime : 0, 0.05);
  if (music.bus && audio && audio.state === 'running') {
    music.bus.gain.cancelScheduledValues(audio.currentTime);
    music.bus.gain.setTargetAtTime(musicTarget(), audio.currentTime, 0.08);
  }
}

// ------------------------------------------------------------------ pause

// Pausing freezes the table in place: the overlay covers the board, every turn
// clock stops, bots are cancelled and the engine refuses plays until it lifts.
function renderPause() {
  const on = Boolean(game && game.paused && game.phase === 'playing');
  pauseEl.hidden = !on;
  pauseBtn.setAttribute('aria-pressed', String(on));
  pauseBtn.setAttribute('aria-label', on ? 'Resume the match' : 'Pause the match');
  pauseBtn.title = on ? 'Resume (P)' : 'Pause (P)';
  pauseBtn.disabled = !game || game.phase !== 'playing';
}

function togglePause(force) {
  if (!game || game.phase !== 'playing') return false;
  const next = typeof force === 'boolean' ? force : !game.paused;
  if (next === Boolean(game.paused)) return next;
  setPaused(game, next);
  if (next) {
    if (botTimer) {
      clearTimeout(botTimer);
      botTimer = null;
    }
  } else {
    // Resuming restarts the frozen turn instead of handing back the seconds it
    // had left: the clock re-arms at the full window on the next frame, so a
    // turn resumed after a long pause still gets its whole time.
    turnKey = '';
    turnEnds = 0;
    turnWarned = false;
    scheduleBots();
  }
  renderPause();
  sendAll();
  return next;
}

pauseBtn.addEventListener('click', () => togglePause());
pauseResume.addEventListener('click', () => togglePause(false));
window.addEventListener('keydown', (event) => {
  if (event.key === 'p' || event.key === 'P') togglePause();
});

// ---------------------------------------------------------------- shuffle & deal

// Each hand opens with a shuffle and a deal the whole table can see. The dealer's
// phone starts the beat; the TV only watches for that and runs the cards. The
// engine has already dealt the hand, so nothing here can hold a state that is
// already dealt: this is a sign, not a lock.
function watchDeal(now) {
  if (!game || !game.dealing) {
    if (dealKey) clearDeal();
    return;
  }
  const key = `${game.handNumber}:${game.dealSeq || 0}`;
  if (key !== dealKey) {
    clearDeal();
    dealKey = key;
    // Only a live phone is waited for. A bot seat or a lost phone has nobody to
    // press the button, so the TV deals at once instead of stalling.
    dealWaitMs = dealerPhone() ? DEAL_WAIT_MS : 0;
    dealWaitFrom = now;
    dealTimer = setTimeout(finishDealNow, DEAL_BACKSTOP_MS);
  }
  if (!dealPlan) {
    if (!dealAsked && now - dealWaitFrom < dealWaitMs) return;
    startDealBeat(now);
    if (!dealPlan) return;
  }
  if (now - dealPlan.start >= dealPlan.total) finishDealNow();
}

function clearDeal() {
  if (dealTimer) {
    clearTimeout(dealTimer);
    dealTimer = 0;
  }
  dealKey = '';
  dealPlan = null;
  dealAsked = false;
}

// The seat whose phone may open the hand, or null when a bot holds that seat and
// there is nobody to wait for.
function dealerPhone() {
  if (!game) return null;
  const rec = seats[game.dealer];
  if (!rec || rec.bot || !rec.online) return null;
  return rec;
}

// The whole beat for this hand: the shuffle, one card at a time round the table,
// then the settle. Read by the opening marble launch too, so the marbles leave
// the bays after the cards, never under them.
function dealBeatMs() {
  if (!game) return 0;
  return SHUFFLE_MS + game.count * game.handSize * CARD_MS + DEAL_SETTLE_MS;
}

// The dealer's phone pressed the button. Any phone may send the message; only
// the dealer's own seat is taken, and a second press is ignored.
function startDealNow(seat) {
  if (!game || !game.dealing) return false;
  if (seat !== game.dealer) return false;
  if (dealAsked) return true;
  dealAsked = true;
  if (!dealPlan) startDealBeat(clockNow || performance.now());
  return true;
}

// Lays out the card order and starts the clock. The order is the way a table
// deals by hand: one card to each seat in turn, starting on the dealer's left,
// then round again. It is only a picture: the engine hands every seat its cards
// when the hand opens, and this never changes a hand.
function startDealBeat(now) {
  if (!game || !game.dealing) return;
  dealAsked = true;
  const order = [];
  if (!reducedMotion) {
    for (let card = 0; card < game.handSize; card += 1) {
      for (let step = 0; step < game.count; step += 1) {
        order.push((game.dealer + 1 + step) % game.count);
      }
    }
  }
  dealPlan = {
    start: now,
    order,
    total: order.length * CARD_MS + (reducedMotion ? 0 : SHUFFLE_MS + DEAL_SETTLE_MS),
  };
  if (reducedMotion) {
    // No animation: skip straight to the dealt state the engine already holds.
    finishDealNow();
    return;
  }
  SFX.shuffle();
}

function finishDealNow() {
  if (dealTimer) {
    clearTimeout(dealTimer);
    dealTimer = 0;
  }
  if (!game || !game.dealing) return;
  finishDealing(game);
  sendAll();
  scheduleBots();
}

function tone(freq, dur, { to = 0, type = 'sine', gain = 0.06, delay = 0 } = {}) {
  if (muted || audioMix.sfx <= 0) return;
  const ac = audioCtx();
  if (!ac) return;
  const at = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, at + dur);
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(gain, at + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(amp).connect(sfxOut(ac));
  osc.start(at);
  osc.stop(at + dur + 0.03);
}

const SFX = {
  // A soft riffle: five quick ticks under the shuffle, so the table hears the
  // deck being opened even when nobody is looking at the centre plate.
  shuffle: () => {
    for (let i = 0; i < 6; i += 1) {
      tone(340 + i * 26, 0.05, { type: 'triangle', gain: 0.028, delay: i * 0.12 });
    }
  },
  capture: () => tone(220, 0.24, { to: 90, type: 'triangle', gain: 0.09 }),
  swap: () => {
    tone(520, 0.14, { to: 760, gain: 0.055 });
    tone(760, 0.16, { to: 520, gain: 0.05, delay: 0.12 });
  },
  home: () => [523, 659, 784].forEach((f, i) => tone(f, 0.2, { gain: 0.055, delay: i * 0.1 })),
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, { gain: 0.07, delay: i * 0.13 })),
  turn: () => tone(660, 0.07, { gain: 0.03 }),
};

// A marble is Home once it parks in any of the four home-row holes; the deepest
// hole is simply the last of them, so four marbles parked is the win.
function homeCount(player) {
  return player.marbles.filter((m) => m.zone === 'home' || m.zone === 'done').length;
}

// Sound follows the table, not the phone: captures, swaps, marbles coming home
// and the turn passing are audible from across the room.
function tableSounds() {
  if (!game) return;
  for (const player of game.players) {
    const home = homeCount(player);
    if (home > (prevHome[player.seat] || 0)) SFX.home();
    prevHome[player.seat] = home;
  }
  const key = `${game.handNumber}:${game.turnSeat}:${game.phase}`;
  if (lastTurnKey && key !== lastTurnKey && game.phase === 'playing') SFX.turn();
  lastTurnKey = key;
  if (game.phase === 'over' && lastPhase !== 'over') SFX.win();
  lastPhase = game.phase;
}

// ------------------------------------------------------------------ music

// A quiet bed under the table, built from the same oscillators as the cues: no
// audio files to download on a TV and nothing to license. Four vibes share one
// little band - a pad, a bass, a lead figure and a tick - and differ in tempo,
// chords, rhythm and timbre, so the room can change the mood without a single
// download. Each vibe carries a lobby pace and a match pace, so going from the
// lobby to a hand changes the speed, not the tune.
//
// Notes are queued a little ahead of the audio clock from a short timer: timing
// from timers alone drifts as soon as the page is busy painting the board.
// Every sounding vibe has its own gain, so changing the vibe (or the pace) fades
// the old band out under the new one instead of cutting it. All of them feed the
// same music fader, so the master's volume and the music switch cover every
// track alike. Pausing ducks the bed rather than cutting it, because a hard
// silence reads as a fault.

const MUSIC_LEVEL = 0.5;
const MUSIC_DUCKED = 0.3;
// How long a change of vibe or pace takes to cross over, and how long the bed
// takes to open on the first bar of a session.
const MUSIC_FADE = 1.2;
const MUSIC_OPEN = 2.4;

// `pattern` strings are one bar of eighth notes: x plays, . rests. Everything is
// measured in semitones above A2, so a vibe is data rather than code.
const MUSIC_TRACKS = {
  calm: {
    // A minor, F, C, G - low enough to sit under the board.
    bpm: { lobby: 58, match: 72 },
    chords: [
      [0, 3, 7],
      [-4, 0, 3],
      [3, 7, 10],
      [-2, 2, 5],
    ],
    tone: 2000,
    pad: { type: 'triangle', gain: 0.026, attack: 1.2 },
    shimmer: true,
    bass: { type: 'sine', gain: 0.05, pattern: 'x.......', hold: 7 },
    lead: { type: 'sine', gain: 0.018, pattern: 'x...x...', motif: [7, 10, 12, 10, 7, 5, 3, 5], hold: 2.6 },
    tick: null,
  },
  energetic: {
    // Brighter and rising, with the seventh on top and a walking bass.
    bpm: { lobby: 88, match: 118 },
    chords: [
      [0, 3, 7, 10],
      [3, 7, 10, 14],
      [-4, 0, 3, 7],
      [-2, 2, 5, 9],
    ],
    tone: 3200,
    pad: { type: 'sawtooth', gain: 0.012, attack: 0.35 },
    shimmer: false,
    bass: { type: 'sawtooth', gain: 0.028, pattern: 'x.x.x.x.', hold: 1.4 },
    lead: { type: 'square', gain: 0.013, pattern: 'x.xx.x.x', motif: [7, 12, 10, 7, 3, 7, 5, 3], hold: 1.2 },
    tick: { type: 'triangle', gain: 0.008, pattern: '..x...x.', freq: 1800 },
  },
  caffeine: {
    // Chiptune: tight triads, high, staccato, one lead note per eighth.
    bpm: { lobby: 128, match: 168 },
    chords: [
      [0, 4, 7],
      [5, 9, 12],
      [-3, 0, 4],
      [2, 5, 9],
    ],
    tone: 5600,
    pad: { type: 'square', gain: 0.009, attack: 0.06 },
    shimmer: false,
    bass: { type: 'square', gain: 0.026, pattern: 'x.xxx.x.', hold: 0.9 },
    lead: { type: 'square', gain: 0.015, pattern: 'xxxxxxxx', motif: [12, 7, 15, 12, 10, 7, 12, 19], hold: 0.7 },
    tick: { type: 'square', gain: 0.007, pattern: 'x.x.x.x.', freq: 2200 },
  },
  cool: {
    // Seventh chords, a walking bass and a swung eighth: funk, not four to the
    // floor, so the room can be groovy without being loud.
    bpm: { lobby: 76, match: 100 },
    chords: [
      [0, 3, 7, 10],
      [-2, 3, 6, 10],
      [5, 8, 12, 15],
      [3, 6, 10, 14],
    ],
    tone: 2600,
    pad: { type: 'sine', gain: 0.024, attack: 0.6 },
    shimmer: true,
    swing: 0.22,
    bass: { type: 'triangle', gain: 0.036, pattern: 'x..x.x..', hold: 1.1 },
    lead: { type: 'triangle', gain: 0.016, pattern: '.x..x.x.', motif: [10, 7, 5, 3, 7, 12, 10, 7], hold: 1.4 },
    tick: { type: 'sine', gain: 0.006, pattern: '....x...', freq: 2600 },
  },
};

// The vibe is the room's, not a phone's: it survives the lobby, a match, a
// rematch and a reload of the TV. A browser that refuses storage keeps the
// choice for the visit instead of failing.
const MUSIC_STORE = 'gotcha.musicVibe';
const MUSIC_FALLBACK = 'calm';

function readMusicVibe() {
  try {
    const saved = window.localStorage.getItem(MUSIC_STORE);
    return MUSIC_TRACKS[saved] ? saved : MUSIC_FALLBACK;
  } catch {
    return MUSIC_FALLBACK;
  }
}

function saveMusicVibe(id) {
  try {
    window.localStorage.setItem(MUSIC_STORE, id);
  } catch {
    /* storage off: the vibe still holds for this visit */
  }
}

let musicVibe = readMusicVibe();

// The bed's own chain: every voice feeds the fader, the fader feeds a low pass
// that keeps the cues crisp, and the duck sits last.
const music = { mode: '', bus: null, duck: null, filter: null, voices: [], timer: 0 };
let musicCheckedAt = 0;

// The fader is a share of the bed's own level, so 100% is the quiet mix the
// board was tuned around rather than something that drowns the cues.
function musicTarget() {
  return audioMix.musicOn ? Math.max(0.0001, MUSIC_LEVEL * (audioMix.music / 100)) : 0.0001;
}

// The bus is built shut so an off bed is silent, which means every start has to
// open it: a voice fading up inside a closed bus is inaudible, and waiting for
// the master's first mix change to open it left the room in silence until
// somebody touched a fader or switched the music off and on again.
function openMusicBus(ac, seconds = MUSIC_FADE) {
  if (!music.bus) return;
  const gain = music.bus.gain;
  const from = Math.max(0.0001, gain.value);
  gain.cancelScheduledValues(ac.currentTime);
  gain.setValueAtTime(from, ac.currentTime);
  gain.exponentialRampToValueAtTime(Math.max(0.0001, musicTarget()), ac.currentTime + seconds);
}

function musicNodes(ac) {
  if (music.bus) return;
  const bus = ac.createGain();
  const duck = ac.createGain();
  const filter = ac.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 2400;
  // The bus is the mix, not a switch: it is built at the level the room has
  // chosen, and a bed that is switched off ends at 0.0001 through musicTarget().
  bus.gain.value = Math.max(0.0001, musicTarget());
  duck.gain.value = 1;
  bus.connect(filter).connect(duck).connect(ac.destination);
  music.bus = bus;
  music.duck = duck;
  music.filter = filter;
}

function musicNote(ac, dest, freq, at, dur, { type = 'sine', gain = 0.03, attack = 0.02, detune = 0 } = {}) {
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (detune) osc.detune.setValueAtTime(detune, at);
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), at + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + Math.max(attack + 0.04, dur));
  osc.connect(amp).connect(dest);
  osc.start(at);
  osc.stop(at + dur + 0.05);
}

// A voice is one vibe playing at one pace. It owns its gain and its own place in
// the bar, so a change of vibe or pace can fade it out while the next voice
// comes up underneath it, both in time.
function addVoice(ac, mode) {
  musicNodes(ac);
  const gain = ac.createGain();
  gain.gain.value = 0.0001;
  gain.connect(music.bus);
  const voice = {
    vibe: MUSIC_TRACKS[musicVibe] || MUSIC_TRACKS[MUSIC_FALLBACK],
    mode,
    gain,
    chord: 0,
    beat: 0,
    nextAt: 0,
    stopAt: 0,
    removeAt: 0,
  };
  music.voices.push(voice);
  // The low pass is part of the character: a chiptune needs its top end, a
  // lofi bed does not. Glided rather than jumped, so a fade carries it.
  if (music.filter) {
    music.filter.frequency.setTargetAtTime(voice.vibe.tone || 2400, ac.currentTime, 0.25);
  }
  return voice;
}

function fadeIn(ac, voice, seconds = MUSIC_FADE) {
  const now = ac.currentTime;
  voice.gain.gain.cancelScheduledValues(now);
  voice.gain.gain.setValueAtTime(0.0001, now);
  voice.gain.gain.exponentialRampToValueAtTime(1, now + seconds);
}

function fadeOut(ac, voice, seconds = MUSIC_FADE) {
  const now = ac.currentTime;
  voice.stopAt = now + seconds;
  // A second of headroom after the fade: notes already queued are still
  // running, and cutting the node under them would click.
  voice.removeAt = now + seconds + 1.8;
  voice.gain.gain.cancelScheduledValues(now);
  voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value), now);
  voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
}

function pruneVoices(ac) {
  music.voices = music.voices.filter((voice) => {
    if (!voice.removeAt || ac.currentTime < voice.removeAt) return true;
    try {
      voice.gain.disconnect();
    } catch {
      /* already gone */
    }
    return false;
  });
}

function musicBar(ac, voice, at, barDur, beatDur) {
  const vibe = voice.vibe;
  const chord = vibe.chords[voice.chord % vibe.chords.length];
  const eighth = barDur / 8;
  const swing = vibe.swing || 0;
  // The swung eighths land late, which is what makes a funk line lope.
  const step = (index) => at + index * eighth + (swing && index % 2 ? swing * eighth : 0);

  for (const semi of chord) {
    const freq = 110 * Math.pow(2, semi / 12);
    musicNote(ac, voice.gain, freq, at, barDur + 0.9, {
      type: vibe.pad.type,
      gain: vibe.pad.gain,
      attack: vibe.pad.attack,
    });
    if (vibe.shimmer) {
      musicNote(ac, voice.gain, freq * 2, at, barDur + 0.9, {
        type: 'sine',
        gain: vibe.pad.gain * 0.5,
        attack: vibe.pad.attack * 1.2,
        detune: 6,
      });
    }
  }

  if (vibe.bass) {
    for (let i = 0; i < 8; i += 1) {
      if (vibe.bass.pattern[i] !== 'x') continue;
      // Walking the chord tones rather than sitting on the root: the bass is
      // what carries a vibe's character once the pad is under the board.
      const semi = chord[(i >> 1) % chord.length];
      musicNote(ac, voice.gain, 110 * Math.pow(2, semi / 12), step(i), eighth * vibe.bass.hold, {
        type: vibe.bass.type,
        gain: vibe.bass.gain,
        attack: 0.014,
      });
    }
  }

  if (vibe.lead) {
    for (let i = 0; i < 8; i += 1) {
      if (vibe.lead.pattern[i] !== 'x') continue;
      const semi = vibe.lead.motif[(voice.beat + i) % vibe.lead.motif.length];
      musicNote(ac, voice.gain, 440 * Math.pow(2, semi / 12), step(i), eighth * vibe.lead.hold, {
        type: vibe.lead.type,
        gain: vibe.lead.gain,
        attack: 0.02,
      });
    }
  }

  if (vibe.tick) {
    for (let i = 0; i < 8; i += 1) {
      if (vibe.tick.pattern[i] !== 'x') continue;
      musicNote(ac, voice.gain, vibe.tick.freq, step(i), eighth * 0.5, {
        type: vibe.tick.type,
        gain: vibe.tick.gain,
        attack: 0.002,
      });
    }
  }

  voice.chord += 1;
  voice.beat += 8;
}

function startMusicTimer() {
  if (!music.timer) music.timer = setInterval(musicSchedule, 120);
}

function stopMusicTimer() {
  if (!music.timer) return;
  clearInterval(music.timer);
  music.timer = 0;
}

function musicSchedule() {
  // Scheduling needs a running context, but pruning does not: a suspended
  // context is exactly when the bars that were queued need clearing up.
  const ac = audio && audio.state === 'running' ? audio : null;
  if (!ac) return;
  pruneVoices(ac);
  if (!music.voices.length) {
    stopMusicTimer();
    return;
  }
  for (const voice of music.voices) {
    // A voice on its way out plays out what is already queued and is given no
    // new notes: the fade is the last bar it gets.
    if (voice.stopAt) continue;
    const bpm = voice.vibe.bpm[voice.mode] || voice.vibe.bpm.lobby;
    const beatDur = 60 / bpm;
    const barDur = beatDur * 4;
    // A context that fell asleep mid-bar (a hidden tab, a suspended device) must
    // not dump every bar it missed into the speakers at once.
    if (!voice.nextAt || voice.nextAt < ac.currentTime - 1) voice.nextAt = ac.currentTime + 0.15;
    while (voice.nextAt < ac.currentTime + 0.6) {
      musicBar(ac, voice, voice.nextAt, barDur, beatDur);
      voice.nextAt += barDur;
    }
  }
}

function startMusic(mode) {
  const ac = audioCtx();
  if (!ac || !mode) return;
  music.mode = mode;
  fadeIn(ac, addVoice(ac, mode), MUSIC_OPEN);
  openMusicBus(ac, MUSIC_OPEN);
  startMusicTimer();
  musicSchedule();
}

// One pace hands over to the other: the bar that is sounding finishes under the
// fade while the new tempo comes up on top of it.
function setMusicMode(mode) {
  const ac = audio && audio.state === 'running' ? audio : null;
  music.mode = mode;
  if (!ac || !music.voices.some((voice) => !voice.stopAt)) return;
  for (const voice of music.voices) {
    if (!voice.stopAt) fadeOut(ac, voice, MUSIC_FADE);
  }
  fadeIn(ac, addVoice(ac, mode), MUSIC_FADE);
  openMusicBus(ac, MUSIC_FADE);
  startMusicTimer();
  musicSchedule();
}

// A new vibe is a crossfade, never a cut: the band that is playing keeps its bar
// while the new one rises underneath, so the room hears a change of mood rather
// than a gap. Returns false when the choice did not actually change.
function setMusicVibe(id) {
  const next = MUSIC_TRACKS[id] ? id : MUSIC_FALLBACK;
  if (next === musicVibe) return false;
  musicVibe = next;
  saveMusicVibe(next);
  const ac = audio && audio.state === 'running' ? audio : null;
  // Nothing sounding (muted, hidden, not started yet): the choice is stored and
  // the next start opens on it.
  if (!ac || !music.mode || !music.voices.some((voice) => !voice.stopAt)) return true;
  for (const voice of music.voices) {
    if (!voice.stopAt) fadeOut(ac, voice, MUSIC_FADE);
  }
  fadeIn(ac, addVoice(ac, music.mode), MUSIC_FADE);
  openMusicBus(ac, MUSIC_FADE);
  startMusicTimer();
  musicSchedule();
  return true;
}

function stopMusic() {
  music.mode = '';
  const ac = audio && audio.state === 'running' ? audio : null;
  if (!ac) {
    music.voices = [];
    stopMusicTimer();
    return;
  }
  for (const voice of music.voices) {
    if (!voice.stopAt) fadeOut(ac, voice, 0.8);
  }
  // The timer has to outlive the fade so the silent voices are cleared up.
  if (music.voices.length) startMusicTimer();
}

function duckMusic(quiet) {
  if (!music.duck || !audio || audio.state !== 'running') return;
  music.duck.gain.setTargetAtTime(quiet ? MUSIC_DUCKED : 1, audio.currentTime, 0.25);
}

// The pace is derived from the table on every frame rather than pushed from each
// transition: a pause, a rematch or a seat filling up then needs no hook, and the
// bed can never disagree with what the board is showing.
function updateMusic() {
  const now = performance.now();
  if (now - musicCheckedAt < 250) return;
  musicCheckedAt = now;
  if (muted || !audioMix.musicOn || document.hidden) {
    stopMusic();
    return;
  }
  const mode = game && (game.phase === 'playing' || game.phase === 'dealing') ? 'match' : 'lobby';
  if (!music.mode) {
    startMusic(mode);
  } else if (music.mode !== mode) {
    setMusicMode(mode);
  }
  duckMusic(Boolean(game && game.paused));
}

// ------------------------------------------------------------------ turn clock

function syncTurnClock(now) {
  // A paused table keeps its armed deadline: syncTurnClock only clears it when
  // the match itself is no longer being played.
  if (game && game.paused) return;
  if (!game || game.phase !== 'playing') {
    turnKey = '';
    turnEnds = 0;
    return;
  }
  const key = `${game.handNumber}:${game.turnSeat}:${game.phase}`;
  if (key === turnKey) return;
  turnKey = key;
  turnEnds = now + TURN_MS;
  turnWarned = false;
}

// A human who stops playing is covered by the bot chooser rather than pausing
// the table; their phone gets one warning buzz first.
function watchTurn(now) {
  if (!game || game.phase !== 'playing' || game.paused) return;
  syncTurnClock(now);
  const rec = seats[game.turnSeat];
  if (!rec || rec.bot || !turnEnds) return;

  if (now >= turnEnds) {
    // Stop the clock for this turn first: if the chooser cannot move, the next
    // frame must not fire the timeout again.
    turnEnds = 0;
    note(game, `${game.players[game.turnSeat].name} ran out of time, so the table played for them.`);
    pickMove(game.turnSeat);
    sendAll();
    scheduleBots();
    return;
  }

  if (!turnWarned && turnEnds - now <= HURRY_MS) {
    turnWarned = true;
    if (airconsole && rec.online && rec.deviceId !== null && rec.deviceId !== undefined) {
      airconsole.message(rec.deviceId, { t: 'hurry', seconds: Math.round(HURRY_MS / 1000) });
    }
  }
}

// What is left of the acting player's turn, or null when there is no human
// deadline to show. The phones are sent this with every state, so a player
// reading a hand sees the same clock the TV does instead of learning about the
// deadline from a buzz. It arms the clock itself when a message goes out
// between two frames: a turn resumed from a pause is sent before the next frame
// runs, and without that the phone would show no countdown until the next move.
function turnLeftFor(now) {
  if (!game || game.phase !== 'playing' || game.paused || game.dealing) return null;
  const rec = seats[game.turnSeat];
  if (!rec || rec.bot) return null;
  const at = now > 0 ? now : performance.now();
  syncTurnClock(at);
  if (!turnEnds) return null;
  return Math.max(0, turnEnds - at);
}

// The countdown is a panel row beside the status, so it never sits over the
// track, the base bays or a marble on its way home.
function renderClock(now) {
  if (!game || game.phase !== 'playing' || game.paused || game.dealing || !turnEnds) {
    clockEl.hidden = true;
    return;
  }
  const rec = seats[game.turnSeat];
  if (!rec || rec.bot) {
    clockEl.hidden = true;
    return;
  }
  const left = Math.max(0, turnEnds - now);
  const urgency = left <= HURRY_MS;
  const text = `Turn ${Math.ceil(left / 1000)}s`;
  if (clockEl.textContent !== text) clockEl.textContent = text;
  clockEl.classList.toggle('hurry', urgency);
  clockEl.hidden = false;
}

function marbleInfo(id) {
  const m = /^s(\d+)m(\d+)$/.exec(id || '');
  if (!m) return { seat: 0, idx: 0 };
  return { seat: Number(m[1]), idx: Number(m[2]) };
}

function roundRect(c, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + radius, y);
  c.arcTo(x + w, y, x + w, y + h, radius);
  c.arcTo(x + w, y + h, x, y + h, radius);
  c.arcTo(x, y + h, x, y, radius);
  c.arcTo(x, y, x + w, y, radius);
  c.closePath();
}

// ------------------------------------------------------------------ boot

async function loadSdk() {
  if (window.AirConsole) return true;
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

function demoOverlay(title, text) {
  const go = (count) => () => {
    overlay.hidden = true;
    startDemo(count);
  };
  showOverlay(title, text, [
    { label: 'Demo: 4 players', action: go(4) },
    { label: 'Demo: 6 players', action: go(6) },
  ]);
}

async function boot() {
  bootLine = logConn(`screen build ${BUILD} started`);
  setInterval(coverQuietSeats, 2000);
  if (demoMode) {
    startDemo(demoParam);
  } else if (window.parent === window) {
    demoOverlay(
      'Run this screen in AirConsole',
      'Gotcha! The Card & Marble Game is an AirConsole game: players join through the AirConsole app and the screen runs inside the simulator. You can preview the board with bot players instead.'
    );
  } else {
    const ok = await loadSdk();
    if (ok && window.AirConsole) {
      // Player silencing stays off on purpose: this table takes a phone into a
      // bot seat mid-match, so the platform must not hold new devices back until
      // the round ends. The round boundaries are still signalled below, which is
      // what hands out player numbers.
      airconsole = new window.AirConsole({ silence_inactive_players: false });
      airconsole.onConnect = handleConnect;
      airconsole.onDisconnect = handleDisconnect;
      airconsole.onMessage = handleMessage;
      airconsole.onPersistentDataLoaded = handlePersistentData;
      watchMaster();
    } else {
      demoOverlay(
        'No AirConsole',
        'The AirConsole SDK could not be loaded. Open this screen inside the AirConsole simulator, or run the local board demo.'
      );
    }
  }
  updatePanel();
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ stats

// The saved numbers live against a uid, not a device, so a phone that drops and
// comes back with a new device id still finds its own record.
function uidFor(deviceId) {
  if (!airconsole || deviceId === null || deviceId === undefined) return null;
  try {
    const uid = airconsole.getUID(deviceId);
    return typeof uid === 'string' && uid ? uid : null;
  } catch {
    return null;
  }
}

// The screen must name the uids it wants: from API 1.9.0 there is no default
// uid on the screen. One request per uid is enough; the answer is kept.
function loadStats(uid) {
  if (!airconsole || !uid || playerStats.has(uid) || statsRequested.has(uid)) return;
  statsRequested.add(uid);
  try {
    airconsole.requestPersistentData([uid]);
  } catch {
    statsRequested.delete(uid);
  }
}

// Answers requestPersistentData(): an object that maps each uid to its own bag
// of key-value pairs. The bag, the key and every number in it are untrusted.
function handlePersistentData(data) {
  if (!data || typeof data !== 'object') return;
  let changed = false;
  for (const uid of Object.keys(data)) {
    if (!uid || statsCounted.has(uid)) continue;
    const bag = data[uid];
    const saved = bag && typeof bag === 'object' ? bag[STATS_KEY] : undefined;
    playerStats.set(uid, sanitizeStats(saved));
    statsRequested.delete(uid);
    changed = true;
  }
  if (!changed) return;
  if (game) sendAll();
  else sendLobbyAll();
}

// What a phone is shown. Null until the saved numbers arrive, so a first-time
// player sees zeros once the server has said there is nothing to load.
function statsFor(rec) {
  if (!rec || !rec.uid) return null;
  return playerStats.get(rec.uid) || null;
}

// A finished game is counted once per player, at the end screen and never on a
// hand. A phone that has already gone is still credited: the seat kept its uid.
function recordStats() {
  if (!game || game.phase !== 'over' || statsSaved) return;
  statsSaved = true;
  // Without synchronize_time the SDK has no server clock, so the saved time is
  // this screen's own clock in milliseconds.
  const now = Date.now();
  for (const rec of seats.filter(Boolean)) {
    // Seats filled by the house have no uid and no record. A human whose phone
    // dropped is still credited: the bot only covered the seat, and the uid and
    // the colour stayed at the table.
    if (!rec.uid) continue;
    const result = resultForGame(game, rec.seat);
    if (!result) continue;
    const next = recordGame(playerStats.get(rec.uid), result, now);
    playerStats.set(rec.uid, next);
    statsCounted.add(rec.uid);
    try {
      airconsole.storePersistentData(STATS_KEY, next, rec.uid);
    } catch {
      /* storage off: the numbers still hold for this session */
    }
  }
}

// ------------------------------------------------------------------ lobby

function markAlive(deviceId) {
  if (deviceId === null || deviceId === undefined) return;
  lastSeen.set(deviceId, Date.now());
}

function stamp(date = new Date()) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

// One line per connection event, with a wall clock time. The line goes to the
// panel, to the table log the phones receive, and to the browser console, so a
// phone that suspends and comes back can be followed afterwards.
function logConn(text) {
  const line = `${stamp()} ${text}`;
  connLog.push({ id: (connSeq += 1), text: line });
  if (connLog.length > 12) connLog.shift();
  if (typeof console !== 'undefined' && console.info) console.info(`[gotcha] ${line}`);
  if (game) note(game, line);
  return line;
}

// Human controllers only. Bots are seated once a match starts.
// The seats array is indexed by seat, so a hole is a colour nobody is standing
// in; only phones with a live device count.
function liveSeats() {
  return seats.filter((s) => s && !s.bot && s.online);
}

function isBot(seat) {
  const rec = seats[seat];
  return Boolean(rec && rec.bot);
}

// The master picks the board: auto-detect reads the phone count, and the two
// forced sizes hold the table at four or six however many phones turn up.
function boardSizeFor(phones) {
  if (lobbyMode === 'six') return 6;
  if (lobbyMode === 'four') return 4;
  return phones <= 4 ? 4 : 6;
}

function lobbyModeTitle() {
  if (lobbyMode === 'six') return '6-PLAYER BOARD';
  if (lobbyMode === 'four') return '4-PLAYER BOARD';
  return 'AUTO-DETECT BOARD';
}

function lobbyModeLabel() {
  if (lobbyMode === 'six') return '6-player';
  if (lobbyMode === 'four') return '4-player';
  return 'auto-detect';
}

// The lowest seat nobody is standing in. A seat whose phone has gone counts as
// free, so a newcomer is never locked out by a phone that left; -1 means the
// board is full.
function freeSeat(size) {
  for (let i = 0; i < size; i += 1) {
    if (!seats[i]) return i;
  }
  for (let i = 0; i < size; i += 1) {
    if (seats[i].online === false) return i;
  }
  return -1;
}

// Every phone that holds a colour on the current board: the ones a match will
// actually seat.
function seatedPhones() {
  const size = lobbyBoardSize();
  return liveSeats().filter((rec) => rec.seat >= 0 && rec.seat < size);
}

// Moves a phone into a seat, dropping whatever place it held before.
function placePhone(rec, seat) {
  const slot = seats.indexOf(rec);
  if (slot >= 0) seats[slot] = undefined;
  rec.seat = seat;
  rec.choosing = false;
  seats[seat] = rec;
}

// A phone with no colour waits at the end of the list, so giving a colour up
// never loses the phone. It keeps its device, its name and its Ready button; a
// phone that gave its colour away stays choosing even if a seat comes free,
// while one that is only waiting for the next match takes a seat when it can.
function parkPhone(rec, choosing = false) {
  const slot = seats.indexOf(rec);
  if (slot >= 0) seats[slot] = undefined;
  rec.seat = -1;
  rec.ready = false;
  rec.choosing = Boolean(choosing);
  seats[seats.length] = rec;
}

// A colour only exists on the board it is on: when the board shrinks with the
// table, a phone whose seat has gone moves to a free one, or waits if there is
// none left.
function fitSeats() {
  if (game) return;
  const size = lobbyBoardSize();
  for (let seat = size; seat < seats.length; seat += 1) {
    const rec = seats[seat];
    if (!rec || rec.seat < 0) continue;
    const target = freeSeat(size);
    if (target < 0) {
      parkPhone(rec);
      continue;
    }
    seats[seat] = undefined;
    rec.seat = target;
    seats[target] = rec;
  }
  // A seat that came free takes a phone that was waiting for one; a phone that
  // gave its colour away on purpose keeps choosing.
  for (const rec of liveSeats()) {
    if (rec.seat >= 0 || rec.choosing) continue;
    const seat = freeSeat(size);
    if (seat < 0) break;
    placePhone(rec, seat);
  }
  // A team choice belongs to a six-player table; when the board is not six,
  // the master picks again if it grows back.
  if (lobbyBoardSize() !== 6) lobbyTeamSetup = null;
}

// Swap hands the colour on: the phone steps out of Ready and gives up its seat,
// so whoever wanted that colour can pick it. It has to happen before the deal,
// with somebody else still choosing, because a swap at a ready table would only
// leave the swapper out of the match it started.
function swapSeat(rec) {
  if (game || rec.seat < 0) return;
  const others = seatedPhones().filter((s) => s !== rec);
  if (others.length === 0 || others.every((s) => s.ready)) {
    logConn(`device ${rec.deviceId} cannot swap: every other player is ready`);
    return;
  }
  const left = rec.seat;
  parkPhone(rec, true);
  logConn(`device ${rec.deviceId} gives up ${COLOR_NAMES[left]} (${rec.name})`);
}

// Picking a colour moves the phone into that seat, so a player who picks red
// stands in the red lane. Only a seat nobody is standing in can be taken, which
// is what keeps a pick from repainting anybody else's marbles.
function pickColor(rec, index) {
  if (game) return;
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= lobbyBoardSize()) return;
  if (i === rec.seat) return;
  const holder = seats[i];
  if (holder && holder !== rec) return;
  if (rec.ready) rec.ready = false;
  placePhone(rec, i);
  logConn(`device ${rec.deviceId} moves to ${COLOR_NAMES[i]} (${rec.name})`);
}

// A phone that gave its colour away takes the last seat left when it readies, so
// the table never waits on somebody who has nowhere to stand.
function seatForReady(rec) {
  if (rec.seat >= 0) return true;
  const seat = freeSeat(lobbyBoardSize());
  if (seat < 0) return false;
  placePhone(rec, seat);
  logConn(`device ${rec.deviceId} takes the last colour left, ${COLOR_NAMES[seat]} (${rec.name})`);
  return true;
}

function handleConnect(deviceId) {
  markAlive(deviceId);
  refreshMaster('device connect');
  const uid = uidFor(deviceId);
  if (uid) loadStats(uid);
  let rec = seats.find((s) => s && s.deviceId === deviceId);

  if (game) {
    if (!rec) {
      seatNewDevice(deviceId);
      return;
    }
    // A returning phone takes its seat back from the bot that covered it.
    if (uid) rec.uid = uid;
    rec.online = true;
    rec.bot = false;
    if (rec.seat < game.count) game.players[rec.seat].name = rec.name;
    logConn(`device ${deviceId} reconnected to seat ${rec.seat + 1} (${rec.name})`);
    sendStateTo(deviceId);
    sendAll();
    scheduleBots();
    return;
  }

  if (!rec) {
    rec = {
      deviceId,
      uid: uid || null,
      seat: -1,
      name: (airconsole.getNickname(deviceId) || '').trim() || `Guest ${connectSeq + 1}`,
      online: true,
      bot: false,
      ready: false,
      seq: connectSeq++,
    };
    logConn(`device ${deviceId} joined the lobby as ${rec.name}`);
  } else {
    logConn(`device ${deviceId} came back to the lobby (${rec.name})`);
  }
  if (uid) rec.uid = uid;
  rec.online = true;
  // A phone that drops and rejoins confirms again before the match starts.
  rec.ready = false;
  refreshMaster('device connect');
  // A phone keeps the seat it chose; one that has none, or whose seat another
  // phone took while it was away, stands in the lowest free one. With every
  // seat taken it waits for the next match and is told so.
  if (rec.seat < 0 || seats[rec.seat] !== rec) {
    const seat = freeSeat(boardSizeFor(liveSeats().length));
    if (seat >= 0) placePhone(rec, seat);
    else {
      parkPhone(rec);
      logConn(`device ${deviceId} waits for the next match: every seat is taken (${rec.name})`);
    }
  }
  // A fifth or sixth phone grows the board to six seats: let fitSeats move the
  // phones that were waiting into the new colours.
  fitSeats();
  sendLobbyTo(deviceId);
  sendAll();
}

function handleDisconnect(deviceId) {
  refreshMaster('device disconnect');
  const rec = seats.find((s) => s && s.deviceId === deviceId);
  if (!rec) {
    logConn(`device ${deviceId} disconnected (no seat on this table)`);
    updatePanel();
    return;
  }
  rec.online = false;
  rec.ready = false;
  if (!game) {
    const name = rec.name;
    fitSeats();
    logConn(`device ${deviceId} left the lobby (${name})`);
    // The last phone leaving ends the table, and with it the series.
    if (liveSeats().length === 0 && series.games) resetSeries();
    sendAll();
    return;
  }
  // The seat carries on with a bot until the phone comes back.
  rec.bot = true;
  logConn(`device ${deviceId} disconnected — seat ${rec.seat + 1} is covered by a bot until ${rec.name} returns`);
  sendAll();
  scheduleBots();
}

function sendFullNotice(deviceId) {
  if (!airconsole) return;
  const rec = seats.find((s) => s && s.deviceId === deviceId);
  const uid = uidFor(deviceId);
  if (uid) loadStats(uid);
  airconsole.message(deviceId, {
    t: 'notice',
    title: 'Match in progress',
    text: 'Every seat is taken. You can join the next match.',
    // A waiting phone still gets its own saved numbers, even with no seat.
    stats: uid && !statsCounted.has(uid) ? playerStats.get(uid) || null : null,
    // The master phone keeps the room's volume controls even when it has no
    // seat yet, because AirConsole names the master by device.
    isMaster: isMasterDevice(deviceId),
    audio: audioPayload(),
  });
}

// A phone that suspends can stop reporting without the SDK ever calling
// onDisconnect, so silence is treated as a drop. During a match the seat is
// covered by a bot and can still be taken back by the same device when it wakes
// up. In the lobby the phone simply stops counting, which hands the master to
// the next phone and lets an otherwise ready table start without it.
function coverQuietSeats() {
  refreshMaster('sweep');
  if (game && game.phase === 'over') return;
  const now = Date.now();
  const limit = game ? SILENCE_MS : LOBBY_SILENCE_MS;
  let changed = false;
  for (const rec of seats.filter(Boolean)) {
    if (rec.bot || !rec.online) continue;
    if (rec.deviceId === null || rec.deviceId === undefined) continue;
    if (game && rec.seat >= game.count) continue;
    const seen = lastSeen.get(rec.deviceId) || 0;
    if (!seen || now - seen <= limit) continue;
    const quiet = Math.round((now - seen) / 1000);
    rec.online = false;
    rec.ready = false;
    if (game) rec.bot = true;
    logConn(
      game
        ? `device ${rec.deviceId} went quiet ${quiet}s — seat ${rec.seat + 1} is covered by a bot until ${rec.name} returns`
        : `device ${rec.deviceId} went quiet ${quiet}s — dropped from the lobby until ${rec.name} returns`
    );
    changed = true;
  }
  if (!changed) return;
  // A quiet phone must not hold the table on Ready: if the phones that are
  // still here are all ready, the match starts without it.
  if (!game && beginIfReady()) return;
  sendAll();
  scheduleBots();
}

// A phone that arrives mid-match with no seat record: either it is the phone
// that just dropped coming back with a fresh device id, or it is a newcomer.
// AirConsole keeps a player's nickname across a reconnect, so a nickname that
// matches a seat whose phone went offline restores that seat; anything else
// takes a free bot seat.
function seatNewDevice(deviceId) {
  const nickname = (airconsole.getNickname(deviceId) || '').trim();
  const vacated = restorableSeat(seats, game ? game.count : 0, nickname);
  if (vacated) {
    restoreSeat(vacated, deviceId, nickname);
    return;
  }
  takeOverSeat(deviceId);
}

// Hands a phone that was offline its own seat back. The seat keeps its name and
// its place at the table; only the device id changes.
function restoreSeat(rec, deviceId, nickname) {
  const previous = rec.deviceId;
  markAlive(deviceId);
  rec.deviceId = deviceId;
  // The seat keeps its saved numbers only when the same player comes back.
  rec.uid = uidFor(deviceId) || rec.uid || null;
  if (rec.uid) loadStats(rec.uid);
  rec.online = true;
  rec.bot = false;
  rec.ready = false;
  if (nickname) rec.name = nickname;
  if (rec.seat < game.count) game.players[rec.seat].name = rec.name;
  logConn(`device ${deviceId} reclaimed seat ${rec.seat + 1} (${rec.name}), last seen as device ${previous}`);
  sendStateTo(deviceId);
  sendAll();
  scheduleBots();
}

// A phone that joins mid-match takes over a bot seat, so a latecomer or a
// replacement device never sits out a whole game.
function takeOverSeat(deviceId) {
  const target =
    game.phase === 'over'
      ? null
      : seats.find((rec) => rec && rec.bot && rec.deviceId === null && rec.seat < game.count);
  if (!target) {
    sendFullNotice(deviceId);
    return;
  }
  const seat = target.seat;
  const name = (airconsole.getNickname(deviceId) || '').trim() || `Player ${seat + 1}`;
  const previous = game.players[seat].name;
  const uid = uidFor(deviceId);
  if (uid) loadStats(uid);
  seats[seat] = { deviceId, uid: uid || null, seat, name, online: true, bot: false, ready: false, seq: connectSeq++ };
  markAlive(deviceId);
  game.players[seat].name = name;
  logConn(`device ${deviceId} took seat ${seat + 1}: ${previous} is now played by ${name}`);
  sendStateTo(deviceId);
  sendAll();
  scheduleBots();
}

// The SDK's own master controller. AirConsole decides it (premium devices first,
// then its first connected controller) and reports a change through
// onMasterControllerChange and the MASTER_CONTROLLER_CHANGE event where the SDK
// offers them. Reading it back keeps our host controls on the same phone.
function sdkMasterDeviceId() {
  if (!airconsole || typeof airconsole.getMasterControllerDeviceId !== 'function') return null;
  try {
    const id = airconsole.getMasterControllerDeviceId();
    return typeof id === 'number' && id > 0 ? id : null;
  } catch {
    return null;
  }
}

function isMasterDevice(deviceId) {
  return deviceId !== null && deviceId !== undefined && deviceId === masterDeviceId;
}

function refreshMaster(reason) {
  const next = sdkMasterDeviceId();
  if (masterKnown && next === masterDeviceId) return false;
  masterKnown = true;
  if (next === masterDeviceId) return false;
  masterDeviceId = next;
  if (seats.some(Boolean)) {
    logConn(
      next === null
        ? `AirConsole has no master controller (${reason})`
        : `AirConsole master controller is device ${next} (${reason})`
    );
    sendAll();
  }
  return true;
}

// AirConsole changed its master phone: follow it and push the host controls to
// the new phone straight away.
function handleMasterChange() {
  if (!refreshMaster('master change')) sendAll();
}

function watchMaster() {
  if (!airconsole) return;
  try {
    airconsole.onMasterControllerChange = handleMasterChange;
  } catch {
    /* older SDK: no callback */
  }
  // Some SDK builds expose the change as an event instead of a callback.
  const eventName =
    (window.AirConsole && window.AirConsole.MASTER_CONTROLLER_CHANGE) || 'MASTER_CONTROLLER_CHANGE';
  for (const method of ['on', 'addEventListener']) {
    if (typeof airconsole[method] !== 'function') continue;
    try {
      airconsole[method](eventName, handleMasterChange);
      break;
    } catch {
      /* this SDK has the method but not this event */
    }
  }
  refreshMaster('boot');
}

// The seat the master phone is sitting in, if it has one. Host controls follow
// the device, so a master that is still choosing a colour is still the host.
function masterSeat() {
  const rec = masterRecord();
  return rec && rec.seat >= 0 ? rec.seat : null;
}

function masterRecord() {
  return seats.find((s) => s && isMasterDevice(s.deviceId)) || null;
}

function lobbyBoardSize() {
  return boardSizeFor(liveSeats().length);
}

function teamsPicked() {
  return lobbyTeamSetup === '3v3' || lobbyTeamSetup === '3x2';
}

// A six-player table waits for the master's team choice; four-player tables
// start exactly as they did before.
function teamsReady() {
  return lobbyBoardSize() !== 6 || teamsPicked();
}

// House rules: the mercy rule can be turned off for the original rules. It is
// only ever changed between games, so an active match keeps its own setting.
function setLobbyMercy(on) {
  const next = Boolean(on);
  if (next === lobbyMercy) return false;
  lobbyMercy = next;
  logConn(`house rules: mercy rule ${next ? 'on' : 'off'}`);
  return true;
}

// Ready means every phone with a colour is set to go. A phone that swapped its
// colour away holds the table only while it still has a seat it can take; one
// that is only waiting for the next match must not.
function allReady() {
  const live = liveSeats();
  if (live.length === 0) return false;
  if (live.some((rec) => rec.seat < 0) && freeSeat(lobbyBoardSize()) >= 0) return false;
  return live.every((rec) => rec.seat < 0 || rec.ready);
}

// Every connected phone has to press Ready; the master's board choice decides
// how many of the seats are played by bots.
function beginIfReady() {
  if (!allReady() || !teamsReady()) return false;
  return beginGame();
}

function tableReady() {
  return allReady() && teamsReady();
}

function lobbyPayload() {
  const live = seatedPhones();
  const size = lobbyBoardSize();
  const master = masterSeat();
  return {
    mode: lobbyMode,
    boardSize: size,
    teamSetup: size === 6 ? lobbyTeamSetup : null,
    // House rules are visible to every phone, not only the master's.
    houseRules: { mercy: lobbyMercy },
    bots: Math.max(0, size - live.length),
    audio: audioPayload(),
    humans: live.map((rec) => ({
      seat: rec.seat,
      name: rec.name,
      ready: Boolean(rec.ready),
      master: rec.seat === master,
    })),
  };
}

// Every phone asks for a board; 1-4 phones fill a 4 player game, 5-6 fill a
// 6 player game, unless the master forces the six player board.
function beginGame() {
  fitSeats();
  const size = lobbyBoardSize();
  const live = seatedPhones().slice(0, size);
  if (live.length === 0) return false;
  startMatch(live, size, lobbyTeamSetup);
  return true;
}

// The platform models a match as a round: setActivePlayers(n) opens one and
// assigns player numbers to the connected phones, setActivePlayers(0) closes it
// again. Without these calls the platform never learns a match was running, and
// convertPlayerNumberToDeviceId() has nothing to answer with.
let roundPlayers = 0;

function signalRound(players) {
  if (!airconsole || players === roundPlayers) return;
  roundPlayers = players;
  airconsole.setActivePlayers(players);
}

function startMatch(live, count, teamSetup = null) {
  const setup = normalizeTeamSetup(count, teamSetup !== null && teamSetup !== undefined ? teamSetup : lobbyTeamSetup);
  lobbyTeamSetup = setup;
  // A finished series is never extended: the next match opens a fresh one. A
  // change of team count (3v3 to three teams of two) also starts a fresh one.
  const teamTotal = teamCountFor(count, setup);
  if (series.complete || series.wins.length !== teamTotal) resetSeries(teamTotal);
  seriesRecorded = false;
  statsSaved = false;
  // A colour is a seat, so the phones keep the seats they picked and bots stand
  // in the empty ones: every position on the board has one player, and no phone
  // is ever moved out of the colour it chose.
  seats = [];
  for (let i = 0; i < count; i += 1) {
    const rec = live.find((r) => r.seat === i);
    // A demo seat arrives here flagged as a bot and stays one, so the demo
    // board plays itself instead of waiting on a phone that will never answer.
    seats[i] = rec
      ? { ...rec, seat: i, bot: rec.bot === true, online: true }
      : { deviceId: null, seat: i, name: `Bot ${i + 1}`, bot: true, online: true };
  }
  focusMarble = null;
  turnKey = '';
  turnEnds = 0;
  clearDeal();
  lastTurnKey = '';
  lastPhase = 'playing';
  prevHome = {};
  // A new game always moves the deal on by one from the last dealer, so the same
  // seat does not open two games in a row at this table.
  const opts = { teamSetup: setup, mercyRule: lobbyMercy };
  if (lastDealerSeat !== null) opts.dealer = nextDealerSeat({ count, dealer: lastDealerSeat });
  game = createGame(count, seats.map((s) => s.name), opts);
  lastDealerSeat = game.dealer;
  board = buildBoard(count, game.trackLength);
  boardCanvas = null;
  animUntil = 0;
  winPending = null;
  reviewBoard = false;
  if (winTimer) {
    clearTimeout(winTimer);
    winTimer = 0;
  }
  resetVisual();
  launchOpeningMarbles();
  overlay.hidden = true;
  openRules(false);
  hideVictory(false);
  rematchVotes = new Set();
  signalRound(count);
  updatePanel();
  sendAll();
  scheduleBots();
}

// Demo seats carry table nicknames instead of "Bot 1", so the shop window and
// every screenshot read like a real table. They are still bot-driven.
const DEMO_NAMES = ['Marble Mike', 'Card Shark', 'Jack Swap', 'Queen Rox', 'Rook Riot', 'Rollin Ace'];

function startDemo(count) {
  const bots = [];
  for (let i = 0; i < count; i += 1) {
    bots.push({ deviceId: null, seat: i, name: DEMO_NAMES[i % DEMO_NAMES.length], bot: true, online: true });
  }
  startMatch(bots, count);
}

function resetToLobby() {
  // Leaving the board closes whatever round was open, even a half-played one.
  signalRound(0);
  statsSaved = false;
  game = null;
  board = null;
  boardCanvas = null;
  turnKey = '';
  turnEnds = 0;
  lastTurnKey = '';
  lastPhase = 'lobby';
  prevHome = {};
  focusMarble = null;
  // A fresh lobby asks the six-player host to pick teams again.
  lobbyTeamSetup = null;
  clearDeal();
  rematchVotes = new Set();
  clockEl.hidden = true;
  animUntil = 0;
  winPending = null;
  reviewBoard = false;
  if (winTimer) {
    clearTimeout(winTimer);
    winTimer = 0;
  }
  hideVictory(true);
  // The board is back to the lobby, so the game-over card must not linger.
  overlay.hidden = true;
  if (botTimer) {
    clearTimeout(botTimer);
    botTimer = null;
  }
  // The bots go; the phones keep the seats they were standing in.
  seats = seats.map((s) => (s && !s.bot ? { ...s, ready: false } : undefined));
  if (demoMode) {
    startDemo(demoParam);
    return;
  }
  fitSeats();
  sendAll();
}

// ------------------------------------------------------------------ series

function resetSeries(teamTotal = 2) {
  series = { wins: Array.from({ length: teamTotal }, () => 0), games: 0, complete: false };
  seriesRecorded = false;
}

// What this seat's team needs to know about the series: its own wins first, so
// the phone never has to work out which side of the score it is on.
function seriesFor(team) {
  const total = series.wins.length;
  const mine = Number.isInteger(team) && team >= 0 && team < total ? team : 0;
  const rivals = series.wins.filter((_, t) => t !== mine);
  return {
    wins: series.wins[mine] || 0,
    losses: rivals.length ? Math.max(...rivals) : 0,
    games: series.games,
    target: SERIES_TARGET,
    complete: series.complete,
  };
}

// A finished game is counted once; a later state push must not score it again.
function recordSeries() {
  if (!game || game.phase !== 'over' || seriesRecorded) return;
  seriesRecorded = true;
  series.games += 1;
  if (game.winnerTeam === null) return;
  if (!Number.isInteger(series.wins[game.winnerTeam])) return;
  series.wins[game.winnerTeam] += 1;
  if (series.wins[game.winnerTeam] >= SERIES_TARGET) series.complete = true;
}

function seriesSummary() {
  if (!series.games) return '';
  const count = game ? game.count : 4;
  const setup = game ? game.teamSetup : lobbyTeamSetup;
  const ladder = series.wins
    .map((wins, team) => ({ team, wins }))
    .sort((a, b) => b.wins - a.wins || a.team - b.team);
  const leader = ladder[0];
  const runner = ladder[1] || { wins: 0 };
  if (series.complete) {
    return ladder.length > 2
      ? `${teamName(leader.team, count, setup)} take the series with ${leader.wins} wins`
      : `${teamName(leader.team, count, setup)} take the series ${leader.wins}\u2013${runner.wins}`;
  }
  if (leader.wins === runner.wins) {
    return `Series level ${leader.wins}\u2013${runner.wins} \u00b7 first to ${SERIES_TARGET}`;
  }
  return `${teamName(leader.team, count, setup)} lead ${leader.wins}\u2013${runner.wins} \u00b7 first to ${SERIES_TARGET}`;
}

function renderSeries() {
  seriesEl.hidden = series.games === 0;
  // Mid-match the panel is already full, so the tally collapses to one line.
  seriesEl.className = game ? 'series compact' : 'series';
  if (series.games === 0) return;
  const count = game ? game.count : 4;
  const setup = game ? game.teamSetup : lobbyTeamSetup;
  const top = Math.max(...series.wins);
  seriesEl.innerHTML =
    `<div class="series-head"><span>Series</span><span>first to ${SERIES_TARGET}</span></div>` +
    series.wins
      .map((wins, team) => {
        const pips = Array.from(
          { length: SERIES_TARGET },
          (_, i) => `<span class="pip ${i < wins ? 'on' : ''}"></span>`
        ).join('');
        return (
          `<div class="series-row ${top > 0 && wins === top ? 'lead' : ''}">` +
          `<span class="team">${escapeHtml(teamName(team, count, setup))}</span>` +
          `<span class="pips">${pips}</span>` +
          `<span class="score">${wins}</span></div>`
        );
      })
      .join('') +
    `<div class="series-note">${escapeHtml(
      series.complete ? 'Series won \u2014 the next match starts a fresh one' : 'The score carries into the rematch'
    )}</div>` +
    `<div class="series-line"><span>Series</span>${escapeHtml(seriesSummary())}</div>`;
}

// ------------------------------------------------------------------ victory

function winningSeats() {
  if (!game || game.winnerTeam === null) return [];
  return game.players.filter((p) => p.team === game.winnerTeam).map((p) => p.seat);
}

// The phones that are actually in this match: the rematch is their call.
function rematchPhones() {
  if (!game) return [];
  return seats.filter(
    (s) =>
      s && !s.bot && s.online && s.seat < game.count && s.deviceId !== null && s.deviceId !== undefined
  );
}

// AirConsole knows the player's own picture; a bot or a phone without one falls
// back to initials drawn in the team colour.
function profilePicture(seat) {
  const rec = seats[seat];
  if (!airconsole || !rec || rec.deviceId === null || rec.deviceId === undefined) return null;
  try {
    return airconsole.getProfilePicture(rec.deviceId, PROFILE_PICTURE_PX) || null;
  } catch {
    return null;
  }
}

function winnerCard(seat) {
  const rec = seats[seat];
  const name = game.players[seat].name;
  const saved = statsFor(rec);
  const picture = profilePicture(seat);
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0])
      .join('')
      .toUpperCase() || '?';
  return (
    `<div class="winner-card" style="--ring:${colorOf(seat)}">` +
    (picture
      ? `<img src="${escapeHtml(picture)}" alt="${escapeHtml(name)}" />`
      : `<div class="winner-fallback">${escapeHtml(initials)}</div>`) +
    `<div class="winner-name">${escapeHtml(name)}</div>` +
    `<div class="winner-tag">${rec && rec.bot ? 'Bot partner' : 'Winning partner'}</div>` +
    (saved && saved.bestStreak > 0
      ? `<div class="winner-streak">Best streak: ${saved.bestStreak}</div>`
      : '') +
    `</div>`
  );
}

// Marbles brought home and Gotchas landed, winners first.
function statRows() {
  const team = game.winnerTeam;
  const order = game.players
    .slice()
    .sort((a, b) => (a.team === team ? 0 : 1) - (b.team === team ? 0 : 1) || a.seat - b.seat);
  return order
    .map((player) => {
      const home = homeCount(player);
      return (
        `<div class="stat-row ${player.team === team ? 'won' : ''}">` +
        `<span class="chip" style="background:${colorOf(player.seat)}"></span>` +
        `<span class="who">${escapeHtml(player.name)}</span>` +
        `<span class="num">${home}<small>HOME</small></span>` +
        `<span class="num">${player.captures || 0}<small>GOTCHAS</small></span>` +
        `</div>`
      );
    })
    .join('');
}

function updateVictoryVotes() {
  if (!game || game.phase !== 'over') return;
  const voters = rematchPhones().length;
  victoryVotes.textContent = `${rematchVotes.size} of ${voters} player${
    voters === 1 ? '' : 's'
  } voted for a rematch \u00b7 every player starts the next match`;
}

// The result is due: wait out the last move, then flash the centre plate three
// times before the celebration takes the table. A phone that drops in during the
// beat still gets the win screen once it lands.
function requestVictory() {
  if (!game || game.phase !== 'over') return;
  if (reviewBoard) return;
  if (victoryShown) {
    updateVictoryVotes();
    return;
  }
  if (winPending) return;
  const now = performance.now();
  const start = Math.max(animUntil, now) + 120;
  const showAt = start + WIN_FLASHES * WIN_FLASH_MS + 180;
  winPending = { start, showAt, flashes: 0 };
  // A hidden tab or a background frame can stop the frame loop, and the result
  // must still arrive, so the same beat is also held on a timer. The frame path
  // clears it as soon as it gets there first.
  if (winTimer) clearTimeout(winTimer);
  winTimer = setTimeout(() => {
    winTimer = 0;
    winPending = null;
    showVictory();
  }, Math.max(0, showAt - now) + 80);
}

// One flash is the capture blast itself, drawn on the centre plate instead of a
// hole: the same hot halo, shockwave rings and spray of sparks, in the winning
// team's colours.
function flashPlate(colour, now) {
  blasts.push({
    at: now,
    x: 500,
    y: 500,
    color: colour,
    sparks: Array.from({ length: 26 }, () => ({
      angle: Math.random() * TAU,
      speed: 0.09 + Math.random() * 0.18,
      life: 420 + Math.random() * 480,
      size: 2 + Math.random() * 3.4,
    })),
  });
}

// Called every frame while the win is being held: fire any flash that is due,
// then hand the screen to the celebration.
function stepWinSequence(now) {
  if (!winPending || !game) return;
  const colours =
    game.winnerTeam === null ? ['#ffd257'] : teamColors(game.winnerTeam, game.count, game.teamSetup);
  while (
    winPending.flashes < WIN_FLASHES &&
    now >= winPending.start + winPending.flashes * WIN_FLASH_MS
  ) {
    flashPlate(colours[winPending.flashes % colours.length], now);
    winPending.flashes += 1;
  }
  if (now >= winPending.showAt) {
    winPending = null;
    if (winTimer) {
      clearTimeout(winTimer);
      winTimer = 0;
    }
    showVictory();
  }
}

// The master's phone owns the result card: it can put the finished board back on
// the TV for a look, and bring the celebration back when the table is done.
function setReview(on) {
  if (!game || game.phase !== 'over') return;
  const next = Boolean(on);
  if (next === reviewBoard) return;
  reviewBoard = next;
  if (winPending && winTimer) {
    clearTimeout(winTimer);
    winTimer = 0;
    winPending = null;
  }
  if (reviewBoard) {
    hideVictory(false);
  } else {
    victoryShown = false;
    showVictory();
  }
  updatePanel();
  sendAll();
}

function showVictory() {
  if (!game || game.phase !== 'over') return;
  if (reviewBoard) return;
  if (winTimer) {
    clearTimeout(winTimer);
    winTimer = 0;
  }
  if (victoryShown) {
    updateVictoryVotes();
    return;
  }
  // The flash beat is done; nothing may ghost through the board behind the
  // celebration or reappear when the master sends the table back to it.
  blasts = [];
  const team = game.winnerTeam;
  const count = game.count;
  const winners = winningSeats();
  // A team has no single colour: its identity is the gradient between the seats
  // that play it, so the wash, the card borders and the confetti all carry both
  // partners' colours instead of one averaged shade.
  const colours = team === null ? ['#ffd257'] : teamColors(team, count, game.teamSetup);
  victoryEl.style.setProperty('--team', colours[0]);
  victoryEl.style.setProperty('--team-gradient', `linear-gradient(100deg, ${colours.join(', ')})`);
  // The colour names and the shout take a line each. Left to wrap on its own,
  // a four-player table stranded "GAME!" by itself and a six-player one only
  // just fitted its three colours, so the break is part of the headline now.
  victoryTitle.innerHTML =
    team === null
      ? 'GAME OVER'
      : `${escapeHtml(teamName(team, count, game.teamSetup).toUpperCase())} <span class="win-line">WIN THE GAME!</span>`;
  const mercyWinners = team === null ? [] : game.players.filter((p) => p.team === team && p.out);
  victorySub.textContent =
    team === null
      ? 'The match is over.'
      : mercyWinners.length
        ? `${mercyWinners.map((p) => p.name).join(' & ')} went out under the mercy rule; ${teamName(team, count, game.teamSetup)} took the game on hand ${game.handNumber}.`
        : `Every marble on the ${teamName(team, count, game.teamSetup)} team came home on hand ${game.handNumber}.`;
  victoryWinners.innerHTML = winners.map(winnerCard).join('');
  victoryStats.innerHTML = statRows();
  victorySeries.hidden = series.games === 0;
  victorySeries.textContent = seriesSummary();
  victoryActions.innerHTML = '';
  const back = document.createElement('button');
  back.className = 'gold';
  back.textContent = 'BACK TO LOBBY';
  back.onclick = leaveTable;
  victoryActions.appendChild(back);
  // The credits are readable from the celebration too, without giving up the
  // rematch vote or the winning table underneath.
  const credits = document.createElement('button');
  credits.textContent = 'CREDITS';
  credits.onclick = () => openCredits(true);
  victoryActions.appendChild(credits);
  updateVictoryVotes();
  victoryShown = true;
  victoryEl.hidden = false;
  victoryEl.classList.remove('fading');
  startConfetti(colours);
}


function hideVictory(fade) {
  victoryShown = false;
  stopConfetti();
  if (!fade) {
    victoryEl.hidden = true;
    victoryEl.classList.remove('fading');
    return;
  }
  if (victoryEl.hidden) return;
  // Fade the celebration out and reveal the lobby underneath.
  victoryEl.classList.add('fading');
  setTimeout(() => {
    if (victoryShown) return;
    victoryEl.hidden = true;
    victoryEl.classList.remove('fading');
  }, 460);
}

// The phones decide what happens after the last marble: a rematch needs every
// phone still in the match to vote for one, and any single phone can send the
// table back to the lobby instead. Either way the seats survive, so nobody has
// to reconnect.
function voteRematch(rec) {
  if (!game || game.phase !== 'over' || rematchVotes.has(rec.deviceId)) return;
  rematchVotes.add(rec.deviceId);
  const phones = rematchPhones();
  logConn(`device ${rec.deviceId} voted for a rematch (${rematchVotes.size}/${phones.length})`);
  const unanimous = phones.length > 0 && phones.every((s) => rematchVotes.has(s.deviceId));
  if (unanimous) {
    startRematch();
    return;
  }
  sendAll();
}

// Every phone said rematch: the next match deals straight away on the same
// seats, so players keep their colour and their team, and the series carries on.
function startRematch() {
  if (!game) return;
  const count = game.count;
  const live = rematchPhones();
  if (live.length === 0) {
    leaveTable();
    return;
  }
  logConn('every player voted for a rematch \u2014 the next match starts on the same seats');
  startMatch(live, count, game.teamSetup);
}

// One phone asking for the lobby is enough; the seats stay, so a table can
// re-pick colours and start again without anybody reconnecting.
function leaveTable() {
  if (!game) return;
  logConn('a player sent the table back to the lobby');
  resetToLobby();
}

// ------------------------------------------------------------------ confetti

function startConfetti(teamColours) {
  stopConfetti();
  const colours = ['#ffd257', '#ffe9a3', '#fff6d8', ...teamColours];
  confetti = Array.from({ length: 150 }, () => ({
    x: Math.random(),
    y: -Math.random() * 1.1,
    w: 5 + Math.random() * 7,
    h: 9 + Math.random() * 12,
    vy: 0.1 + Math.random() * 0.16,
    drift: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 5,
    angle: Math.random() * Math.PI,
    colour: colours[Math.floor(Math.random() * colours.length)],
  }));
  let last = performance.now();
  const step = (now) => {
    if (!victoryShown) return;
    const dt = Math.min(48, now - last) / 1000;
    last = now;
    drawConfetti(dt);
    confettiFrameId = requestAnimationFrame(step);
  };
  confettiFrameId = requestAnimationFrame(step);
}

function stopConfetti() {
  if (confettiFrameId) cancelAnimationFrame(confettiFrameId);
  confettiFrameId = 0;
  confetti = [];
  confettiCtx.setTransform(1, 0, 0, 1, 0, 0);
  confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
}

function drawConfetti(dt) {
  const width = confettiCanvas.clientWidth;
  const height = confettiCanvas.clientHeight;
  if (!width || !height) return;
  if (confettiCanvas.width !== Math.round(width * dpr) || confettiCanvas.height !== Math.round(height * dpr)) {
    confettiCanvas.width = Math.round(width * dpr);
    confettiCanvas.height = Math.round(height * dpr);
  }
  confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  confettiCtx.clearRect(0, 0, width, height);
  for (const bit of confetti) {
    bit.y += bit.vy * dt;
    bit.drift += dt * 2.2;
    bit.x += Math.cos(bit.drift) * 0.028 * dt;
    bit.angle += bit.spin * dt;
    if (bit.y > 1.06) {
      bit.y = -0.08;
      bit.x = Math.random();
    }
    if (bit.x < -0.06) bit.x = 1.06;
    if (bit.x > 1.06) bit.x = -0.06;
    confettiCtx.save();
    confettiCtx.translate(bit.x * width, bit.y * height);
    confettiCtx.rotate(bit.angle);
    confettiCtx.globalAlpha = 0.92;
    confettiCtx.fillStyle = bit.colour;
    confettiCtx.fillRect(-bit.w / 2, -bit.h / 2, bit.w, bit.h);
    confettiCtx.restore();
  }
}

// ------------------------------------------------------------------ messaging

function sendStateTo(deviceId) {
  if (!game || !airconsole) return;
  const rec = seats.find((s) => s && s.deviceId === deviceId);
  if (!rec || rec.seat >= game.count) return;
  const you = personalView(game, rec.seat);
  you.isMaster = isMasterDevice(rec.deviceId);
  you.audio = audioPayload();
  you.stats = statsFor(rec);
  // A phone needs to know which screen the table is on to offer the right
  // button: the result card, or the finished board the master sent it back to.
  const pub = publicView(game, { turnLeftMs: turnLeftFor(clockNow) });
  pub.review = reviewBoard;
  pub.houseRules = { mercy: lobbyMercy };
  airconsole.message(deviceId, { t: 'state', pub, you });
}

// The lobby is its own little state, so a phone never has to pretend a match
// is running while everyone is still getting ready.
function sendLobbyTo(deviceId) {
  if (!airconsole || game) return;
  const rec = seats.find((s) => s && s.deviceId === deviceId && !s.bot);
  if (!rec || !rec.online) return;
  airconsole.message(deviceId, {
    t: 'lobby',
    lobby: lobbyPayload(),
    you: {
      seat: rec.seat,
      name: rec.name,
      isMaster: isMasterDevice(rec.deviceId),
      ready: Boolean(rec.ready),
      series: seriesFor(
        teamOf(Math.max(0, rec.seat), lobbyBoardSize(), lobbyTeamSetup)
      ),
      stats: statsFor(rec),
    },
  });
}

function sendLobbyAll() {
  if (!airconsole || game) return;
  for (const rec of seats.filter(Boolean)) {
    if (rec.bot || !rec.online || rec.deviceId === null || rec.deviceId === undefined) continue;
    sendLobbyTo(rec.deviceId);
  }
}

function sendAll() {
  settleBotAssists();
  recordSeries();
  recordStats();
  if (game && airconsole) {
    const pub = publicView(game, { turnLeftMs: turnLeftFor(clockNow) });
    pub.review = reviewBoard;
    // The house rules the host has set for the next match, shown on every
    // phone; pub.mercyRule is the rule in force for the match on the table.
    pub.houseRules = { mercy: lobbyMercy };
    const over = game.phase === 'over';
    const phones = over ? rematchPhones() : [];
    for (const rec of seats.filter(Boolean)) {
      if (!rec.online || rec.deviceId === null || rec.deviceId === undefined) continue;
      if (rec.seat >= game.count) continue;
      const you = personalView(game, rec.seat);
      // The phones drive the rematch, so they get the tally with every state.
      you.rematch = {
        votes: rematchVotes.size,
        total: phones.length,
        voted: rematchVotes.has(rec.deviceId),
      };
      you.series = seriesFor(game.players[rec.seat].team);
      // The master's phone owns the room's volume, so every phone is told who
      // that is and what the mix currently is.
      you.isMaster = isMasterDevice(rec.deviceId);
      you.audio = audioPayload();
      // The career numbers ride along with every state, so the phone shows the
      // same record on the end screen as it did in the lobby.
      you.stats = statsFor(rec);
      airconsole.message(rec.deviceId, { t: 'state', pub, you });
    }
  } else if (!game) {
    sendLobbyAll();
  }
  tableSounds();
  updatePanel();
  if (game && game.phase === 'over') {
    signalRound(0);
    requestVictory();
  } else if (victoryShown) hideVictory(false);
}

function flashError(deviceId, message) {
  if (airconsole && deviceId !== null && deviceId !== undefined) {
    airconsole.message(deviceId, { t: 'error', msg: message });
  }
}

function handleMessage(deviceId, data) {
  if (!data || typeof data !== 'object') return;
  const rec = seats.find((s) => s && s.deviceId === deviceId);
  if (rec) markAlive(deviceId);
  if (data.t === 'ping') {
    // A heartbeat is not a seat request: it only proves the phone is awake, and
    // it wakes a seat the screen stopped counting after a silence. A phone that
    // lost its seat to a newcomer comes back in on the same beat.
    if (!rec && !game) {
      handleConnect(deviceId);
      return;
    }
    if (rec && !game && !rec.online) {
      handleConnect(deviceId);
      return;
    }
    if (rec && game && rec.seat < game.count && (!rec.online || rec.bot)) {
      rec.online = true;
      rec.bot = false;
      game.players[rec.seat].name = rec.name;
      logConn(`device ${deviceId} is back in seat ${rec.seat + 1} (${rec.name})`);
      sendStateTo(deviceId);
      sendAll();
      scheduleBots();
    }
    return;
  }
  if (data.t === 'hello') {
    if (!game) {
      // A phone that arrived during a match joins as soon as the table resets,
      // and one the lobby dropped for silence is counted again when it speaks.
      if (!rec || !rec.online) handleConnect(deviceId);
      else sendLobbyTo(deviceId);
      return;
    }
    if (!rec) {
      seatNewDevice(deviceId);
      return;
    }
    if (rec.online && !rec.bot) {
      sendStateTo(deviceId);
      return;
    }
    rec.online = true;
    rec.bot = false;
    logConn(`device ${deviceId} reclaimed seat ${rec.seat + 1} (${rec.name})`);
    sendStateTo(deviceId);
    sendAll();
    scheduleBots();
    return;
  }
  if (!rec || rec.bot) return;

  // The room's volume belongs to the master's phone alone; a stray message from
  // any other phone is ignored rather than fought over.
  if (data.t === 'audio') {
    if (!isMasterDevice(rec.deviceId)) return;
    setAudioMix(data);
    sendAll();
    return;
  }

  // The music vibe is the room's too, down to the same one phone: the screen
  // crossfades to it and hands the new choice back in every payload, so all the
  // phones agree on what is playing.
  if (data.t === 'track') {
    if (!isMasterDevice(rec.deviceId)) return;
    if (setMusicVibe(data.track)) sendAll();
    return;
  }

  // House rules belong to the master and may only change between games: in the
  // lobby or on the result card, never in the middle of a hand or match.
  if (data.t === 'mercy') {
    if (!isMasterDevice(rec.deviceId)) return;
    if (game && game.phase !== 'over') return;
    if (setLobbyMercy(data.on !== false)) sendAll();
    return;
  }

  if (!game) {
    if (data.t === 'ready') {
      // Ready is the deal button. A phone that gave its colour away takes the
      // last seat left on the way in.
      if (data.ready && !seatForReady(rec)) return;
      rec.ready = Boolean(data.ready);
      if (!beginIfReady()) sendAll();
    } else if (data.t === 'color') {
      pickColor(rec, data.color);
      sendAll();
    } else if (data.t === 'swap') {
      swapSeat(rec);
      sendAll();
    } else if (data.t === 'mode') {
      if (!isMasterDevice(rec.deviceId)) return;
      lobbyMode = data.mode === 'six' || data.mode === 'four' ? data.mode : 'auto';
      // A smaller board parks the phones that no longer fit; a larger one seats
      // the phones that were waiting.
      fitSeats();
      sendAll();
    } else if (data.t === 'teams') {
      // Only the master picks the team setup, and only on a six-player table.
      if (!isMasterDevice(rec.deviceId)) return;
      if (lobbyBoardSize() !== 6) return;
      lobbyTeamSetup = data.setup === '3x2' ? '3x2' : '3v3';
      // Picking the teams counts as the host being ready: the match starts as
      // soon as every other phone is ready too.
      rec.ready = true;
      logConn(
        `${rec.name} picked teams: ${lobbyTeamSetup === '3x2' ? 'three teams of two' : '3 v 3'}`
      );
      if (!beginIfReady()) sendAll();
    }
    return;
  }

  if (rec.seat >= game.count) return;
  // Any seated phone can freeze or release the table: once everyone is on the
  // couch, a phone is the only control within reach.
  if (data.t === 'pause') {
    togglePause();
    return;
  }
  if (game.phase === 'over') {
    // The match is done, but the phones still decide what happens next.
    if (data.t === 'rematch') voteRematch(rec);
    else if (data.t === 'exit') leaveTable();
    // Only the master's phone moves the TV between the result and the board.
    else if (data.t === 'review' && isMasterDevice(rec.deviceId)) setReview(data.on !== false);
    return;
  }

  const seat = rec.seat;
  switch (data.t) {
    case 'shuffle':
      // The dealer's phone opens the hand. A message from any other seat is
      // refused inside startDealNow, so the TV cannot be made to deal early.
      startDealNow(seat);
      break;
    case 'select':
      if (data.cardIdx === undefined || data.cardIdx === null) focusMarble = null;
      setSelection(game, seat, data.cardIdx === undefined ? null : data.cardIdx, data.key || null);
      sendAll();
      break;
    case 'focus': {
      // A phone may only point at a marble its player is allowed to move; the
      // guard also drops anything stale after a turn change.
      const control = controlSeatOf(game, seat);
      const owner = control === null || control === undefined ? null : game.players[control];
      const id = typeof data.marble === 'string' ? data.marble : null;
      focusMarble = id && owner && owner.marbles.some((m) => m.id === id) ? { seat: owner.seat, id } : null;
      break;
    }
    case 'alloc':
      setSplitAlloc(game, seat, data.alloc);
      sendAll();
      break;
    case 'play': {
      focusMarble = null;
      const result = playOption(game, seat, data.cardIdx, data.key, data.alloc);
      if (!result.ok) {
        flashError(deviceId, result.error);
      } else {
        animateEvents(result.events);
      }
      sendAll();
      scheduleBots();
      break;
    }
    case 'toss': {
      focusMarble = null;
      const result = tossHand(game, seat);
      if (!result.ok) flashError(deviceId, result.error);
      sendAll();
      scheduleBots();
      break;
    }
    case 'assist': {
      const result = chooseAssist(game, seat, data.target);
      if (!result.ok) flashError(deviceId, result.error);
      sendAll();
      break;
    }
    default:
      break;
  }
}

// ------------------------------------------------------------------ animation

function resetVisual() {
  visual = {};
  tweens = [];
  blasts = [];
  if (!game || !board) return;
  for (const player of game.players) {
    for (const marble of player.marbles) {
      visual[marble.id] = positionOf(board, player.seat, marble.idx, marble.zone, marble.p);
    }
  }
}

// A new match parks each seat's first marble on its start spot. Send it there
// from the base bay once the cards have landed, so the table watches the
// marble come out instead of finding it already sitting on the socket.
function launchOpeningMarbles() {
  if (!game || !board) return;
  const now = performance.now();
  game.players.forEach((player, i) => {
    const launch = player.marbles[0];
    if (!launch || launch.zone !== 'track' || launch.p !== 0) return;
    const from = positionOf(board, player.seat, launch.idx, 'base', -1);
    const to = positionOf(board, player.seat, launch.idx, launch.zone, launch.p);
    visual[launch.id] = { x: from.x, y: from.y };
    tweens.push({
      id: launch.id,
      from,
      to,
      start: now + dealBeatMs() + 40 + i * 80,
      dur: 420,
      hop: true,
    });
  });
}

function animateEvents(events) {
  // Haptics go out before anything visual: a phone must feel the hit even if
  // the board canvas is not ready or the move landed off-screen.
  captureRumble(events);
  if (!board) return;
  const now = performance.now();
  let cursor = 0;
  // A split 7 arrives as one move event per step, and the whole batch is
  // applied to the state before a frame runs, so visual still holds every
  // marble's old hole. Carry each marble's last landed spot forward inside
  // the batch: otherwise every step restarts from that same stale point and
  // the run snaps backwards between holes instead of stepping smoothly.
  const landed = new Map();
  for (const ev of events) {
    if (ev.type === 'move') {
      const info = marbleInfo(ev.marble);
      let from =
        landed.get(ev.marble) ||
        visual[ev.marble] ||
        positionOf(board, ev.seat, info.idx, ev.from.zone, ev.from.p);
      let start = now + cursor;
      for (const step of ev.path) {
        const to = positionOf(board, ev.seat, info.idx, step.zone, step.p);
        tweens.push({ id: ev.marble, from, to, start, dur: 92 });
        from = to;
        start += 92;
      }
      landed.set(ev.marble, from);
      cursor = Math.max(cursor, start - now);
    } else if (ev.type === 'capture') {
      const info = marbleInfo(ev.marble);
      const at = positionOf(board, ev.seat, info.idx, ev.from.zone, ev.from.p);
      const to = positionOf(board, ev.seat, info.idx, 'base', -1);
      tweens.push({ id: ev.marble, from: visual[ev.marble] || at, to, start: now + cursor, dur: 300, hop: true });
      const seat = ev.by === undefined ? ev.seat : ev.by;
      blasts.push({
        at: now + cursor,
        x: at.x,
        y: at.y,
        color: colorOf(seat),
        sparks: Array.from({ length: 34 }, () => ({
          angle: Math.random() * TAU,
          speed: 0.07 + Math.random() * 0.15,
          life: 380 + Math.random() * 460,
          size: 2 + Math.random() * 3.2,
        })),
      });
      cursor += 140;
    } else if (ev.type === 'swap') {
      const a = marbleInfo(ev.a.marble);
      const b = marbleInfo(ev.b.marble);
      const toA = positionOf(board, ev.a.seat, a.idx, 'track', ev.a.to.p);
      const toB = positionOf(board, ev.b.seat, b.idx, 'track', ev.b.to.p);
      tweens.push({ id: ev.a.marble, from: visual[ev.a.marble] || toA, to: toA, start: now + cursor, dur: 380 });
      tweens.push({ id: ev.b.marble, from: visual[ev.b.marble] || toB, to: toB, start: now + cursor, dur: 380 });
      cursor += 420;
    }
  }
  if (events.some((ev) => ev.type === 'capture')) SFX.capture();
  if (events.some((ev) => ev.type === 'swap')) SFX.swap();
  // Remember when this batch lands. The win screen reads it so the last marble
  // is seen arriving rather than being covered by the celebration.
  for (const tw of tweens) animUntil = Math.max(animUntil, tw.start + tw.dur);
}

// Each kill is felt on two phones: a celebratory double pulse for the marble
// that landed, one long sting for the player sent home.
function captureRumble(events) {
  const sent = new Set();
  const ping = (seat, role) => {
    if (seat === null || seat === undefined) return;
    const key = `${seat}:${role}`;
    if (sent.has(key)) return;
    sent.add(key);
    const rec = seats[seat];
    if (!airconsole || !rec || rec.bot || !rec.online) return;
    if (rec.deviceId === null || rec.deviceId === undefined) return;
    airconsole.message(rec.deviceId, { t: 'buzz', role });
  };
  for (const ev of events) {
    if (ev.type !== 'capture') continue;
    ping(ev.by === undefined ? ev.seat : ev.by, 'capture');
    ping(ev.seat, 'hit');
  }
}

// The centre plate answers a kill: a hot pulse in the killer's colour, an
// expanding shockwave and a spray of sparks out of the hole that was hit.
function drawCaptureBlast(now) {
  if (!blasts.length) return;
  for (let i = blasts.length - 1; i >= 0; i -= 1) {
    const blast = blasts[i];
    const t = now - blast.at;
    if (t < 0) continue;
    if (t > 1200) {
      blasts.splice(i, 1);
      continue;
    }

    const fade = Math.max(0, 1 - t / 760);
    const env = fade * fade;
    // A fast double throb makes the logo read as a hit rather than a glow.
    const throb = 0.7 + 0.3 * Math.cos(t / 45);

    ctx.save();
    if (env > 0) {
      const halo = ctx.createRadialGradient(500, 500, 10, 500, 500, 320);
      halo.addColorStop(0, 'rgba(255,255,255,0.92)');
      halo.addColorStop(0.18, lighten(blast.color, 0.55));
      halo.addColorStop(0.5, blast.color);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = env * 0.62 * throb;
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(500, 500, 320, 0, TAU);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(500, 500, 84, 0, TAU);
      ctx.globalAlpha = Math.min(1, env * 1.15);
      ctx.fillStyle = blast.color;
      ctx.fill();

      // Two rings leave the plate at different speeds: the neon wave.
      ctx.beginPath();
      ctx.arc(500, 500, 84 + 210 * (1 - fade), 0, TAU);
      ctx.globalAlpha = env * 0.85;
      ctx.lineWidth = 2 + 12 * env;
      ctx.strokeStyle = lighten(blast.color, 0.55);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(500, 500, 84 + 330 * (1 - fade), 0, TAU);
      ctx.globalAlpha = env * 0.4;
      ctx.lineWidth = 1 + 6 * env;
      ctx.strokeStyle = blast.color;
      ctx.stroke();

      // Redraw the engraved word hot, on the plate's own angle so it lands
      // exactly over the baked-in text instead of double-printing it.
      ctx.save();
      ctx.translate(500, 500);
      ctx.rotate((-20 * Math.PI) / 180);
      ctx.globalAlpha = Math.min(1, env * 1.2);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = blast.color;
      ctx.shadowBlur = 8 + 30 * env;
      ctx.font = '700 24px Orbitron, "Trebuchet MS", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('GOTCHA!', 0, -5);
      ctx.shadowBlur = 0;
      ctx.restore();
    }

    // Glow out of the hole itself, so the eye is pulled to the kill.
    if (env > 0) {
      const well = ctx.createRadialGradient(blast.x, blast.y, 2, blast.x, blast.y, 52);
      well.addColorStop(0, 'rgba(255,255,255,0.9)');
      well.addColorStop(0.35, lighten(blast.color, 0.45));
      well.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = env * 0.9;
      ctx.fillStyle = well;
      ctx.beginPath();
      ctx.arc(blast.x, blast.y, 52, 0, TAU);
      ctx.fill();
    }

    // Shockwave at the hole itself.
    const wave = Math.min(1, t / 330);
    if (wave < 1) {
      ctx.globalAlpha = (1 - wave) * 0.9;
      ctx.beginPath();
      ctx.arc(blast.x, blast.y, 8 + 44 * wave, 0, TAU);
      ctx.lineWidth = 1 + 4 * (1 - wave);
      ctx.strokeStyle = lighten(blast.color, 0.6);
      ctx.stroke();
    }

    // Sparks: fly out fast, drag to a stop and fall a little.
    for (const spark of blast.sparks) {
      const age = t - 60;
      if (age < 0 || age > spark.life) continue;
      const q = age / spark.life;
      const dist = spark.speed * 360 * (1 - Math.pow(1 - q, 2));
      const x = blast.x + Math.cos(spark.angle) * dist;
      const y = blast.y + Math.sin(spark.angle) * dist + 70 * q * q;
      const alpha = 1 - q;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = q < 0.45 ? '#ffffff' : blast.color;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0.6, spark.size * (1 - 0.55 * q)), 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }
}

function applyTweens(now) {
  for (let i = tweens.length - 1; i >= 0; i -= 1) {
    const tw = tweens[i];
    if (now < tw.start) continue;
    const t = Math.min(1, (now - tw.start) / tw.dur);
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    visual[tw.id] = {
      x: tw.from.x + (tw.to.x - tw.from.x) * e,
      y: tw.from.y + (tw.to.y - tw.from.y) * e,
    };
    if (tw.hop) visual[tw.id].y -= Math.sin(Math.PI * t) * 26;
    if (t >= 1) tweens.splice(i, 1);
  }
}

// ------------------------------------------------------------------ rendering

function renderStatic() {
  if (!board) return;
  const S = 2;
  boardCanvas = document.createElement('canvas');
  boardCanvas.width = 1000 * S;
  boardCanvas.height = 1000 * S;
  const c = boardCanvas.getContext('2d');
  c.setTransform(S, 0, 0, S, 0, 0);
  const holeR = board.holeRadius;

  const grad = c.createLinearGradient(0, 0, 1000, 1000);
  grad.addColorStop(0, '#141a25');
  grad.addColorStop(1, '#0a0e15');
  roundRect(c, 6, 6, 988, 988, 46);
  c.fillStyle = grad;
  c.fill();
  c.lineWidth = 3;
  c.strokeStyle = '#212b3b';
  c.stroke();

  // One continuous groove under the holes so the meander reads as a road.
  c.beginPath();
  board.track.forEach((point, i) => (i === 0 ? c.moveTo(point.x, point.y) : c.lineTo(point.x, point.y)));
  c.closePath();
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.lineWidth = holeR * 2 + 16;
  c.strokeStyle = 'rgba(96, 132, 180, 0.10)';
  c.stroke();
  c.lineWidth = holeR * 2 + 5;
  c.strokeStyle = 'rgba(120, 160, 215, 0.07)';
  c.stroke();

  // Counting aids sit halfway between seats and on the start itself, so a
  // player counts a whole section to the next seat. The step comes from
  // countMarks, the same helper the harness checks, so the two cannot drift.
  const { section, tickStep } = countMarks(board.count, board.trackLength);

  const holes = board.track.length;

  for (let i = 0; i < holes; i += 1) {
    const point = board.track[i];
    const tick = i % tickStep === 0;
    const stop = i % section === 0;
    if (tick) {
      // Marks run across the track, never along it. The groove is four holes
      // wide, so a mark that leaves the hole on the board's radial direction
      // lies inside the groove wherever the track is bending, and disappears
      // into it. These leave on the inward normal, starting clear of the groove
      // where the board is open. A short mark counts half a section; the longer
      // one sits on the start hole where the count reaches sixteen again.
      const before = board.track[(i - 1 + holes) % holes];
      const after = board.track[(i + 1) % holes];
      let nx = -(after.y - before.y);
      let ny = after.x - before.x;
      const nlen = Math.hypot(nx, ny) || 1;
      nx /= nlen;
      ny /= nlen;
      if (nx * (point.x - 500) + ny * (point.y - 500) > 0) {
        nx = -nx;
        ny = -ny;
      }
      const inner = holeR + 7;
      const outer = holeR + (stop ? 34 : 22);
      c.beginPath();
      c.moveTo(point.x + nx * inner, point.y + ny * inner);
      c.lineTo(point.x + nx * outer, point.y + ny * outer);
      c.lineCap = 'round';
      c.lineWidth = stop ? 4.5 : 3;
      c.strokeStyle = stop ? 'rgba(255, 210, 87, 0.9)' : 'rgba(255, 210, 87, 0.6)';
      c.stroke();
    }
    c.beginPath();
    c.arc(point.x, point.y, holeR, 0, TAU);
    c.fillStyle = tick ? '#1d2634' : '#151c27';
    c.fill();
    c.lineWidth = tick ? 2.4 : 1.8;
    c.strokeStyle = tick ? 'rgba(164, 200, 250, 0.45)' : 'rgba(66, 86, 112, 0.7)';
    c.stroke();
    if (stop) {
      c.beginPath();
      c.arc(point.x, point.y, holeR * 0.32, 0, TAU);
      c.fillStyle = 'rgba(255, 210, 87, 0.4)';
      c.fill();
    }
  }

  c.beginPath();
  c.arc(500, 500, 84, 0, TAU);
  c.fillStyle = 'rgba(255,255,255,0.025)';
  c.fill();
  c.lineWidth = 2;
  c.strokeStyle = 'rgba(255,255,255,0.07)';
  c.stroke();

  // The centre plate sits at a deliberate angle so it never lines up with the
  // rigid quadrant axes of the track. It carries the wordmark: the name on one
  // line and its subtitle centred directly beneath, both inside the 84 unit
  // plate so neither can reach the tracks, the gate halos or the safe rows.
  // The subtitle is 39% of the wordmark's size, which keeps it clearly a
  // subtitle at TV distance.
  c.save();
  c.translate(500, 500);
  c.rotate((-20 * Math.PI) / 180);
  c.textAlign = 'center';
  c.fillStyle = 'rgba(255,210,87,0.4)';
  c.font = '700 24px Orbitron, "Trebuchet MS", sans-serif';
  c.fillText('GOTCHA!', 0, -5);
  c.fillStyle = 'rgba(255,210,87,0.36)';
  c.font = '600 9.5px Orbitron, "Trebuchet MS", sans-serif';
  c.fillText('THE CARD & MARBLE GAME', 0, 13);
  c.restore();
}

// A dashed, glowing connector with two chevrons. The base entry rail and the
// pushed-in home row both use it, so the two read as the same visual idiom.
function drawEntryLink(from, to, color, active) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 12) return;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.lineWidth = 12;
  ctx.strokeStyle = rgba(color, 0.16);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.setLineDash([12, 10]);
  ctx.lineWidth = 3;
  ctx.strokeStyle = rgba(color, active ? 0.85 : 0.66);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const t of [0.52, 0.8]) {
    const ax = from.x + dx * t;
    const ay = from.y + dy * t;
    const size = 8;
    ctx.beginPath();
    ctx.moveTo(ax - ux * size + px * size, ay - uy * size + py * size);
    ctx.lineTo(ax + ux * size, ay + uy * size);
    ctx.lineTo(ax - ux * size - px * size, ay - uy * size - py * size);
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgba(color, active ? 1 : 0.78);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSeatDecorations(now) {
  const holeR = board.holeRadius;
  for (const player of game.players) {
    const seat = player.seat;
    const color = colorOf(seat);
    const bay = BASE_COLORS[seat % BASE_COLORS.length];
    // A seat that is out by the mercy rule is empty like a finished one, and
    // stays on the board so the table can still see who left.
    const gone = player.finished || player.out;
    const fillAlpha = gone ? FINISHED_FILL : 1;
    const edgeAlpha = gone ? FINISHED_EDGE : 1;
    const base = board.bases[seat];
    const laneAngle = Math.atan2(base.dir.y, base.dir.x);
    const active = game.turnSeat === seat && game.phase === 'playing';
    const isDealer = game.dealer === seat;
    const pulse = 0.5 + 0.5 * Math.sin(now / 320);
    const branch = base.branch;
    const start = board.starts[seat];
    const laneW = holeR * 2 + 30;

    // Entry rail: keeps the side-room base visually tied to its start spot
    // without cutting through the home lane or reading as part of the track.
    ctx.save();
    ctx.globalAlpha = edgeAlpha;
    drawEntryLink(
      { x: base.center.x + base.entry.x * 58, y: base.center.y + base.entry.y * 58 },
      { x: start.x - base.entry.x * (holeR + 18), y: start.y - base.entry.y * (holeR + 18) },
      color,
      active
    );
    ctx.restore();

    // Home lane: the row is pushed inward, so a dashed spur bridges the gap
    // from the perimeter hole to the top of the safe channel.
    ctx.save();
    ctx.globalAlpha = edgeAlpha;
    ctx.translate(branch.x, branch.y);
    ctx.rotate(laneAngle);
    drawEntryLink({ x: holeR + 6, y: 0 }, { x: board.homeStart - holeR - 8, y: 0 }, color, active);

    // The channel itself: a long, bold, glowing colour run to the inner gate.
    ctx.globalAlpha = fillAlpha;
    const laneFrom = board.homeStart - holeR - 12;
    const laneTo = board.homeLength + 22;
    roundRect(ctx, laneFrom, -laneW / 2, laneTo - laneFrom, laneW, laneW / 2);
    const laneGrad = ctx.createLinearGradient(laneFrom, 0, laneTo, 0);
    laneGrad.addColorStop(0, rgba(color, 0.14));
    laneGrad.addColorStop(0.5, rgba(color, 0.38));
    laneGrad.addColorStop(1, rgba(color, 0.85));
    ctx.fillStyle = laneGrad;
    ctx.shadowColor = rgba(color, 0.9);
    ctx.shadowBlur = active ? 34 + 22 * pulse : 24;
    ctx.fill();
    ctx.shadowBlur = 0;
    // Bold frame: a soft outer edge under a crisp colour line.
    ctx.globalAlpha = edgeAlpha;
    ctx.lineWidth = 10;
    ctx.strokeStyle = rgba(color, 0.2);
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.strokeStyle = rgba(color, active ? 1 : 0.9);
    ctx.stroke();
    roundRect(ctx, laneFrom + 7, -laneW / 2 + 8, laneTo - laneFrom - 14, laneW - 16, laneW / 2 - 8);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = rgba('#ffffff', active ? 0.26 : 0.14);
    ctx.stroke();
    ctx.strokeStyle = rgba(color, 0.7);
    ctx.lineWidth = 3;
    for (let d = board.homeStart + 24; d < board.homeLength - 18; d += 36) {
      ctx.beginPath();
      ctx.moveTo(d - 8, -9);
      ctx.lineTo(d + 5, 0);
      ctx.lineTo(d - 8, 9);
      ctx.stroke();
    }
    ctx.restore();

    // The gate gets a halo ring so the safe zone reads as a destination.
    const gateHole = board.homes[seat][HOME_HOLES - 1];
    ctx.save();
    ctx.globalAlpha = fillAlpha;
    ctx.beginPath();
    ctx.arc(gateHole.x, gateHole.y, holeR + 32, 0, TAU);
    const gateGlow = ctx.createRadialGradient(gateHole.x, gateHole.y, holeR, gateHole.x, gateHole.y, holeR + 32);
    gateGlow.addColorStop(0, rgba(color, 0.3));
    gateGlow.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = gateGlow;
    ctx.fill();
    // The dashed ring marks the destination, so it survives the fade.
    ctx.globalAlpha = edgeAlpha;
    ctx.beginPath();
    ctx.arc(gateHole.x, gateHole.y, holeR + 20, 0, TAU);
    ctx.setLineDash([4, 7]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba(color, active ? 0.85 : 0.6);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Home holes: each socket lights up a step brighter than the last, so the
    // row itself shows the climb toward the centre gate.
    for (let i = 0; i < HOME_HOLES; i += 1) {
      const hole = board.homes[seat][i];
      const gate = i === HOME_HOLES - 1;
      const radius = gate ? holeR + 8 : holeR * 0.96;
      const climb = HOME_HOLES > 1 ? i / (HOME_HOLES - 1) : 1;
      const lit = lighten(color, 0.05 + 0.6 * climb);
      ctx.save();
      ctx.globalAlpha = fillAlpha;
      if (gate) {
        ctx.shadowColor = rgba(lit, 1);
        ctx.shadowBlur = active ? 30 + 18 * pulse : 24;
      }
      ctx.beginPath();
      ctx.arc(hole.x, hole.y, radius, 0, TAU);
      if (gate) {
        ctx.fillStyle = rgba(lit, 0.92);
      } else {
        const holeGrad = ctx.createRadialGradient(
          hole.x,
          hole.y - radius * 0.35,
          radius * 0.12,
          hole.x,
          hole.y,
          radius
        );
        holeGrad.addColorStop(0, rgba(lit, 0.42 + 0.5 * climb));
        holeGrad.addColorStop(1, rgba(color, 0.12 + 0.34 * climb));
        ctx.fillStyle = holeGrad;
      }
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = gate ? 4 : 2.2 + climb * 1.4;
      ctx.strokeStyle = gate ? '#ffffff' : rgba(lit, 0.6 + 0.4 * climb);
      ctx.stroke();
      if (gate) {
        ctx.beginPath();
        ctx.arc(hole.x, hole.y, radius + 8, 0, TAU);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = rgba(color, 0.68);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(hole.x, hole.y, radius * 0.42, 0, TAU);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
      }
      ctx.restore();
    }

    // Base: a launch bay that stays lit even when empty or bot-held, so every
    // quadrant boundary is readable from the back of the room.
    ctx.save();
    ctx.globalAlpha = fillAlpha;
    ctx.translate(base.center.x, base.center.y);
    ctx.rotate(base.angle);
    roundRect(ctx, -60, -60, 120, 120, 22);
    const bayGrad = ctx.createRadialGradient(0, 0, 10, 0, 0, 88);
    bayGrad.addColorStop(0, rgba(bay, active ? 0.4 : 0.3));
    bayGrad.addColorStop(1, rgba(bay, 0.14));
    ctx.fillStyle = bayGrad;
    ctx.shadowColor = rgba(bay, 0.75);
    ctx.shadowBlur = active ? 30 + 14 * pulse : 19;
    ctx.fill();
    ctx.shadowBlur = 0;
    // The bay edge is a boundary mark, so it stays strong when finished.
    ctx.globalAlpha = edgeAlpha;
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = rgba(bay, active ? 1 : 0.92);
    ctx.stroke();
    roundRect(ctx, -49, -49, 98, 98, 16);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = rgba('#ffffff', 0.2);
    ctx.stroke();
    // Dashed halo keeps the bay visible against the dark side room.
    ctx.beginPath();
    ctx.arc(0, 0, 72, 0, TAU);
    ctx.setLineDash([5, 7]);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = rgba(bay, active ? 0.68 : 0.44);
    ctx.stroke();
    ctx.setLineDash([]);
    // A small chevron on the launch edge, continuing the entry rail.
    ctx.beginPath();
    ctx.moveTo(38, -13);
    ctx.lineTo(52, 0);
    ctx.lineTo(38, 13);
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = rgba(bay, active ? 1 : 0.88);
    ctx.stroke();

    // The dealer sign: the bay's own border glows in the player's colour. The
    // turn mark is a bright gold ring that pulses with the clock, so this one
    // stays wide, steady and in colour: a calm owner of the deck, not a turn.
    if (isDealer) {
      const breathe = 0.5 + 0.5 * Math.sin(now / 1500);
      ctx.save();
      ctx.globalAlpha = edgeAlpha;
      ctx.shadowColor = rgba(color, 0.95);
      ctx.shadowBlur = 22 + 8 * breathe;
      ctx.lineWidth = 6;
      ctx.strokeStyle = rgba(lighten(color, 0.28), 0.5 + 0.16 * breathe);
      roundRect(ctx, -60, -60, 120, 120, 22);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = rgba('#ffffff', 0.2 + 0.12 * breathe);
      roundRect(ctx, -66, -66, 132, 132, 26);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = fillAlpha;
    for (const slot of base.slots) {
      ctx.beginPath();
      ctx.arc(slot.x, slot.y, holeR * 0.92, 0, TAU);
      const slotGrad = ctx.createRadialGradient(
        slot.x,
        slot.y - holeR * 0.3,
        2,
        slot.x,
        slot.y,
        holeR * 0.92
      );
      slotGrad.addColorStop(0, rgba(bay, 0.44));
      slotGrad.addColorStop(1, '#0b1119');
      ctx.fillStyle = slotGrad;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = rgba(bay, 0.92);
      ctx.stroke();
    }
    ctx.restore();

    // Name label sits inside the board, clear of the outer track.
    const inward = {
      x: board.center.x - base.center.x,
      y: board.center.y - base.center.y,
    };
    const inwardLen = Math.hypot(inward.x, inward.y) || 1;
    const labelX = base.center.x + (inward.x / inwardLen) * 88;
    const labelY = base.center.y + (inward.y / inwardLen) * 88 + 5;
    ctx.save();
    ctx.globalAlpha = edgeAlpha;
    // 16 board units rather than 13: the board is drawn in a 1000 unit box, so
    // a 1080p TV renders these labels at roughly their own size, and 13 was
    // too small to read from the couch.
    ctx.font = '700 16px Orbitron, "Trebuchet MS", sans-serif';
    ctx.textAlign = 'center';
    const label = player.name.slice(0, 12);
    const labelW = ctx.measureText(label).width;
    roundRect(ctx, labelX - labelW / 2 - 9, labelY - 19, labelW + 18, 30, 14);
    ctx.fillStyle = 'rgba(8,12,18,0.78)';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = rgba(color, 0.5);
    ctx.stroke();
    ctx.fillStyle = rgba(color, 1);
    ctx.fillText(label, labelX, labelY);
    ctx.restore();

    // The word DEALER under the name tag, so the sign never rests on colour
    // alone: some of the table cannot tell two of these colours apart.
    if (isDealer) {
      ctx.save();
      ctx.globalAlpha = edgeAlpha;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 11px Orbitron, "Trebuchet MS", sans-serif';
      const tagW = Math.max(62, ctx.measureText('DEALER').width + 18);
      roundRect(ctx, labelX - tagW / 2, labelY + 15, tagW, 19, 9.5);
      ctx.fillStyle = rgba(color, 0.24);
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgba(color, 0.85);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText('DEALER', labelX, labelY + 25);
      ctx.restore();
    }

    // The mercy sign: a player out under the mercy rule is marked in words, not
    // by dimming alone, so the table can read why the bay is empty.
    if (player.out) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 11px Orbitron, "Trebuchet MS", sans-serif';
      const outW = Math.max(58, ctx.measureText('OUT').width + 18);
      roundRect(ctx, labelX - outW / 2, labelY + 15, outW, 19, 9.5);
      ctx.fillStyle = 'rgba(255,93,93,0.24)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(255,150,150,0.92)';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText('OUT', labelX, labelY + 25);
      ctx.font = '600 8px Orbitron, "Trebuchet MS", sans-serif';
      const ruleW = Math.max(74, ctx.measureText('MERCY RULE').width + 14);
      roundRect(ctx, labelX - ruleW / 2, labelY + 37, ruleW, 15, 7.5);
      ctx.fillStyle = 'rgba(8,12,18,0.84)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,150,150,0.65)';
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,206,206,0.96)';
      ctx.fillText('MERCY RULE', labelX, labelY + 45);
      ctx.restore();
    }

    // Start spot: a hollow launch socket, never a filled disc. It reads as the
    // berth the launch marble sits in at the deal and leaves from on its turn,
    // where a solid pad looked like a second marble on the board.
    ctx.save();
    ctx.globalAlpha = edgeAlpha;
    ctx.beginPath();
    ctx.arc(start.x, start.y, holeR + 2, 0, TAU);
    ctx.fillStyle = 'rgba(6,10,16,0.82)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgba(color, 0.95);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(start.x, start.y, holeR + 11, 0, TAU);
    ctx.setLineDash([5, 6]);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = rgba(color, 0.55);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(start.x, start.y, holeR * 0.4, 0, TAU);
    ctx.fillStyle = rgba(color, 0.3);
    ctx.fill();
    ctx.restore();

    // A finished seat is never the one on turn, so the gold focus ring is only
    // drawn for live seats.
    if (active && !player.finished) {
      ctx.save();
      ctx.translate(base.center.x, base.center.y);
      ctx.rotate(base.angle);
      roundRect(ctx, -66, -66, 132, 132, 26);
      ctx.lineWidth = 3;
      ctx.strokeStyle = rgba('#ffd257', 0.35 + 0.45 * pulse);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function stackingOffset(list, index) {
  if (list.length <= 1) return { x: 0, y: 0 };
  const angle = (TAU * index) / list.length - Math.PI / 2;
  const radius = board.holeRadius * (list.length <= 2 ? 0.55 : 0.8);
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

// The deck sits on the centre plate at the plate's own angle, so the shuffle and
// the deal read as the table's deck rather than a panel drawn over the board.
const DECK = { x: 500, y: 490, angle: -0.35 };

// One card back. Plain fills and one short stroke each: this runs up to six at a
// time during the deal, so it must stay cheap on a weak TV.
function dealCard(x, y, rot, alpha, color) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.globalAlpha = alpha;
  roundRect(ctx, -17, -23, 34, 46, 5);
  ctx.fillStyle = '#f6f3eb';
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(8,12,18,0.55)';
  ctx.stroke();
  roundRect(ctx, -12.5, -18.5, 25, 37, 3);
  ctx.fillStyle = rgba(color, 0.4);
  ctx.fill();
  ctx.restore();
}

// The hand number and its size, under the deck and inside the plate.
function drawDealText(handNumber, handSize, waiting) {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '700 12px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillStyle = waiting ? 'rgba(255,210,87,0.85)' : '#ffd257';
  ctx.fillText(`HAND ${handNumber}`, 500, 550);
  ctx.font = '600 9.5px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillStyle = 'rgba(186,202,224,0.92)';
  ctx.fillText(`${handSize} CARDS EACH`, 500, 566);
  ctx.restore();
}

// The shuffle and deal at the head of a hand. It reads the plan watchDeal made
// and never touches the game: the cards are already in the hands, this only
// shows them arriving, so a late frame can neither hold nor change a hand.
function drawDeal(now) {
  if (!game || !game.dealing || !board) return;
  const color = colorOf(game.dealer);
  const dealerName = String(game.players[game.dealer].name || '').toUpperCase();

  // Waiting for the dealer's phone: the deck breathes in their colour.
  if (!dealPlan) {
    const breathe = 0.5 + 0.5 * Math.sin(now / 700);
    const halo = ctx.createRadialGradient(DECK.x, DECK.y, 8, DECK.x, DECK.y, 88);
    halo.addColorStop(0, rgba(color, 0.26 + 0.14 * breathe));
    halo.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(DECK.x, DECK.y, 88, 0, TAU);
    ctx.fill();
    for (let i = 4; i >= 1; i -= 1) {
      dealCard(DECK.x + i * 1.6, DECK.y - i * 2.2, DECK.angle, 0.92, color);
    }
    ctx.save();
    ctx.textAlign = 'center';
    ctx.font = '700 11px Orbitron, "Trebuchet MS", sans-serif';
    ctx.fillStyle = rgba(lighten(color, 0.35), 0.95);
    ctx.fillText(`${dealerName} TO DEAL`, 500, 536);
    ctx.restore();
    drawDealText(game.handNumber, game.handSize, true);
    return;
  }

  const plan = dealPlan;
  const elapsed = Math.max(0, now - plan.start);
  const total = plan.order.length;
  const shuffle = Math.min(1, elapsed / SHUFFLE_MS);

  if (elapsed < SHUFFLE_MS) {
    // The riffle: two halves lean apart, then come back and stack as one deck.
    const split = Math.sin(Math.PI * Math.min(1, shuffle / 0.62));
    for (let i = 3; i >= 1; i -= 1) {
      dealCard(DECK.x + i * 1.4, DECK.y - i * 2, DECK.angle, 0.9, color);
    }
    dealCard(DECK.x - 4 - 25 * split, DECK.y - 2, DECK.angle - 0.1 - 0.14 * split, 1, color);
    dealCard(DECK.x + 4 + 25 * split, DECK.y + 2, DECK.angle + 0.1 + 0.14 * split, 1, color);
  } else {
    // Cards leave the deck one at a time, in the order a table deals them.
    const dealt = Math.min(total, Math.floor((elapsed - SHUFFLE_MS) / CARD_MS) + 1);
    const fly = CARD_MS * 2.6;
    const remaining = total - dealt;
    for (let i = Math.min(4, remaining); i >= 1; i -= 1) {
      dealCard(DECK.x + i * 1.6, DECK.y - i * 2.2, DECK.angle, 0.92, color);
    }
    for (let k = Math.max(0, dealt - 4); k < dealt; k += 1) {
      const q = (elapsed - SHUFFLE_MS - k * CARD_MS) / fly;
      if (q < 0 || q > 1) continue;
      const base = board.bases[plan.order[k]].center;
      const e = q < 0.5 ? 2 * q * q : 1 - Math.pow(-2 * q + 2, 2) / 2;
      const x = DECK.x + (base.x - DECK.x) * e;
      const y = DECK.y + (base.y - DECK.y) * e - Math.sin(Math.PI * e) * 40;
      const alpha = q > 0.82 ? (1 - q) / 0.18 : 1;
      dealCard(x, y, DECK.angle + e * 0.35, alpha, color);
    }

    // The seat that just caught a card answers with a soft pulse of its own
    // colour on its bay border: the receiving chair, never the deck.
    const landed = dealt - 1;
    if (landed >= 0) {
      const since = elapsed - (SHUFFLE_MS + landed * CARD_MS + fly);
      const hold = 420;
      if (since >= 0 && since < hold) {
        const seat = plan.order[landed];
        const base = board.bases[seat];
        ctx.save();
        ctx.globalAlpha = 0.44 * (1 - since / hold);
        ctx.translate(base.center.x, base.center.y);
        ctx.rotate(base.angle);
        roundRect(ctx, -60, -60, 120, 120, 22);
        ctx.lineWidth = 7;
        ctx.strokeStyle = colorOf(seat);
        ctx.stroke();
        ctx.restore();
      }
    }
    drawDealText(game.handNumber, game.handSize, false);
  }
}

function drawMarbles(now) {
  const buckets = new Map();
  for (const player of game.players) {
    for (const marble of player.marbles) {
      if (marble.zone !== 'track') continue;
      const cell = ((player.startIndex + marble.p) % board.trackLength + board.trackLength) % board.trackLength;
      if (!buckets.has(cell)) buckets.set(cell, []);
      buckets.get(cell).push(marble.id);
    }
  }

  // The phone highlight is anchored to where a marble sits right now: the
  // board never shows a destination, a path or a card, so opponents learn
  // nothing more than "this marble is being looked at".
  const controlSeat =
    game.turnSeat === undefined || game.turnSeat === null ? null : controlSeatOf(game, game.turnSeat);
  const focused = focusMarble && focusMarble.seat === controlSeat ? focusMarble.id : null;
  const pulse = 0.5 + 0.5 * Math.sin(now / 260);

  for (const player of game.players) {
    const dim = player.finished || player.out ? FINISHED_MARBLE : 1;
    const color = colorOf(player.seat);
    for (const marble of player.marbles) {
      const pos = visual[marble.id] || positionOf(board, player.seat, marble.idx, marble.zone, marble.p);
      let offset = { x: 0, y: 0 };
      if (marble.zone === 'track') {
        const cell = ((player.startIndex + marble.p) % board.trackLength + board.trackLength) % board.trackLength;
        const list = buckets.get(cell) || [marble.id];
        offset = stackingOffset(list, list.indexOf(marble.id));
      }
      const r = board.marbleRadius;
      const x = pos.x + offset.x;
      const y = pos.y + offset.y;
      const isFocus = focused === marble.id;

      if (isFocus) {
        const halo = r * (1.7 + 0.35 * pulse);
        const glow = ctx.createRadialGradient(x, y, r * 0.55, x, y, halo);
        glow.addColorStop(0, rgba(color, 0.5 + 0.25 * pulse));
        glow.addColorStop(0.55, rgba(color, 0.26 + 0.1 * pulse));
        glow.addColorStop(1, rgba(color, 0));
        ctx.save();
        ctx.globalAlpha = dim;
        ctx.beginPath();
        ctx.arc(x, y, halo, 0, TAU);
        ctx.fillStyle = glow;
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha = dim;
      ctx.beginPath();
      ctx.arc(x, y + 2, r, 0, TAU);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fill();
      const grad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.28, color);
      grad.addColorStop(1, rgba(color, 0.85));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(6,10,16,0.75)';
      ctx.stroke();
      // A static number on every marble: M1..M4 read apart from across the
      // room, and the number is the one the phone calls "Marble 1". The
      // selection highlight below is unchanged.
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${Math.round(r * 1.12)}px Orbitron, "Trebuchet MS", sans-serif`;
      ctx.lineWidth = Math.max(1.6, r * 0.24);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.fillStyle = 'rgba(8,12,18,0.86)';
      const label = String((marble.idx || 0) + 1);
      ctx.strokeText(label, x, y + 0.5);
      ctx.fillText(label, x, y + 0.5);
      if (isFocus) {
        ctx.globalAlpha = dim * (0.5 + 0.5 * pulse);
        ctx.beginPath();
        ctx.arc(x, y, r * 1.42, 0, TAU);
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}

function clipName(text, max) {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max - 1)}\u2026` : value;
}

// The lobby is the game's front door: one card per human, lit once that player
// is ready, plus the bot seats waiting to be filled.
function drawLobby(now) {
  // Only phones holding a colour count towards the table: one that swapped its
  // colour away, or is waiting for the next match, is not in this one.
  const live = seatedPhones();
  const size = lobbyBoardSize();
  const master = masterSeat();
  const masterRec = masterRecord();
  const masterName = masterRec ? masterRec.name : null;
  const ready = live.filter((rec) => rec.ready).length;

  ctx.save();
  ctx.textAlign = 'center';

  ctx.fillStyle = 'rgba(255,210,87,0.97)';
  ctx.font = '700 74px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillText('GOTCHA!', 500, 238);
  ctx.font = '600 20px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillStyle = 'rgba(150,175,205,0.85)';
  ctx.fillText('THE CARD & MARBLE GAME  \u00b7  4 OR 6 PLAYERS', 500, 274);

  ctx.font = '700 27px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillStyle = '#e7eef9';
  ctx.fillText(lobbyModeTitle(), 500, 344);

  const bots = Math.max(0, size - live.length);
  ctx.font = '400 19px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillStyle = 'rgba(160,182,208,0.85)';
  ctx.fillText(
    live.length
      ? `${size}-player match \u00b7 ${live.length} player${live.length === 1 ? '' : 's'}` +
          (bots ? ` + ${bots} bot${bots === 1 ? '' : 's'}` : '')
      : 'Waiting for the first controller\u2026',
    500,
    378
  );

  // One card per seat, in seat order: a bot card is an empty position, drawn in
  // that position's colour, which is exactly what the match will put there.
  const cards = [];
  for (let i = 0; i < size; i += 1) {
    const rec = seats[i];
    if (rec && !rec.bot && rec.online) {
      cards.push({
        name: rec.name,
        ready: Boolean(rec.ready),
        color: colorOf(i),
        master: i === master,
        bot: false,
      });
    } else {
      cards.push({ name: `Bot ${i + 1}`, ready: true, color: colorOf(i), master: false, bot: true });
    }
  }

  const w = 246;
  const h = 126;
  const gapX = 26;
  const gapY = 22;
  const top = 424;
  const pulse = 0.66 + 0.22 * Math.sin(now / 430);

  for (let row = 0; row < Math.ceil(cards.length / 3); row += 1) {
    const items = cards.slice(row * 3, row * 3 + 3);
    const rowWidth = items.length * w + (items.length - 1) * gapX;
    const x0 = 500 - rowWidth / 2;
    const y = top + row * (h + gapY);
    items.forEach((item, i) => {
      const x = x0 + i * (w + gapX);
      roundRect(ctx, x, y, w, h, 16);
      ctx.fillStyle = item.bot
        ? 'rgba(120,150,190,0.04)'
        : item.ready
          ? 'rgba(255,210,87,0.09)'
          : 'rgba(120,150,190,0.07)';
      ctx.fill();
      ctx.lineWidth = item.ready && !item.bot ? 2.5 : 1.5;
      ctx.strokeStyle = item.bot
        ? 'rgba(120,150,190,0.16)'
        : item.ready
          ? `rgba(255,210,87,${pulse})`
          : 'rgba(120,150,190,0.3)';
      ctx.stroke();

      // A bot's dot carries its marble colour too, just dimmer: it is the
      // colour it will play, not a decoration.
      ctx.beginPath();
      ctx.arc(x + 28, y + 38, 9, 0, TAU);
      ctx.fillStyle = item.bot ? rgba(item.color, 0.55) : item.color;
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.font = '700 18px Orbitron, "Trebuchet MS", sans-serif';
      ctx.fillStyle = item.bot ? 'rgba(200,215,235,0.45)' : '#eaf1fb';
      ctx.fillText(clipName(item.name, 11), x + 48, y + 45);

      if (item.master) {
        ctx.font = '700 11px Orbitron, "Trebuchet MS", sans-serif';
        ctx.fillStyle = 'rgba(255,210,87,0.9)';
        ctx.fillText('MASTER', x + 48, y + 64);
      }

      ctx.font = '700 12px Orbitron, "Trebuchet MS", sans-serif';
      ctx.fillStyle = item.bot
        ? 'rgba(150,170,195,0.5)'
        : item.ready
          ? 'rgba(255,210,87,0.95)'
          : 'rgba(150,170,195,0.75)';
      ctx.fillText(item.bot ? 'BOT \u00b7 AUTO' : item.ready ? 'READY' : 'WAITING', x + 20, y + h - 20);

      if (!item.bot) {
        ctx.beginPath();
        ctx.arc(x + w - 26, y + h - 25, 5, 0, TAU);
        ctx.fillStyle = item.ready ? '#ffd257' : 'rgba(120,150,190,0.35)';
        ctx.fill();
      }
      ctx.textAlign = 'center';
    });
  }

  const rows = Math.ceil(cards.length / 3);
  const bottom = top + rows * (h + gapY) - gapY;

  ctx.font = '700 25px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillStyle = tableReady() ? '#ffd257' : 'rgba(225,235,248,0.9)';
  ctx.fillText(
    live.length === 0
      ? 'Open the AirConsole app on your phone'
      : tableReady()
        ? 'All players ready \u2014 starting\u2026'
        : allReady() && !teamsReady()
          ? `Waiting for ${masterName || 'the host'} to pick teams`
          : `${ready} of ${live.length} player${live.length === 1 ? '' : 's'} ready`,
    500,
    bottom + 74
  );

  ctx.font = '400 17px Orbitron, "Trebuchet MS", sans-serif';
  ctx.fillStyle = 'rgba(150,170,195,0.72)';
  ctx.fillText(
    master === null
      ? masterName
        ? `${masterName} is the master \u00b7 waiting for a colour`
        : 'Join with the AirConsole app \u2014 the master phone picks the board'
      : `${seats[master].name} is the master \u00b7 sets the board on their phone`,
    500,
    bottom + 104
  );

  // The house rules are stated on the TV too, so nobody is surprised when the
  // mercy rule is off.
  let noteY = bottom + 130;
  if (!lobbyMercy) {
    ctx.fillStyle = 'rgba(255,210,87,0.9)';
    ctx.fillText('House rules \u00b7 Mercy rule: off', 500, noteY);
    noteY += 26;
  }

  // A phone with no colour left to take is not in this match: say so on the TV
  // as well as on the phone, so the table knows why it is waiting.
  const waiting = liveSeats().length - live.length;
  if (waiting > 0) {
    ctx.fillStyle = 'rgba(255,210,87,0.78)';
    ctx.fillText(
      `${waiting} player${waiting === 1 ? '' : 's'} waiting for the next match`,
      500,
      noteY
    );
  }

  ctx.restore();
}

function frame(now) {
  clockNow = now;
  updateMusic();
  // While the result is held back the board keeps running, so the winning
  // marble is seen landing and the plate flashes play. The celebration freezes
  // the board behind it, and so does a paused table.
  if (game && game.phase === 'over' && !reviewBoard) stepWinSequence(now);
  const paused = Boolean(game && game.paused);
  const frozen = paused || Boolean(game && game.phase === 'over' && victoryShown);
  const at = frozen ? 0 : now;
  watchTurn(now);
  watchDeal(now);
  if (!paused) applyTweens(now);

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width > 0 && height > 0) {
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const side = Math.min(width, height) - 12;
    const ox = (width - side) / 2;
    const oy = (height - side) / 2;
    const scale = side / 1000;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);
    if (!game) {
      drawLobby(now);
    } else {
      if (!boardCanvas) renderStatic();
      if (boardCanvas) ctx.drawImage(boardCanvas, 0, 0, 1000, 1000);
      drawSeatDecorations(at);
      drawMarbles(at);
      renderClock(now);
      drawDeal(at);
      drawCaptureBlast(at);
    }
    ctx.restore();
  }

  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ panel

function updatePanel() {
  renderPause();
  renderSeries();
  if (!game) {
    clockEl.hidden = true;
    setRulesBrief(true);
    const live = seatedPhones();
    const size = lobbyBoardSize();
    const bots = Math.max(0, size - live.length);
    const master = masterSeat();
    const ready = live.filter((rec) => rec.ready).length;
    const waiting = liveSeats().length - live.length;
    panelStatus.innerHTML =
      `<b>Lobby</b> &middot; ${lobbyModeLabel()} board<br>` +
      `${live.length} of ${size} player${size === 1 ? '' : 's'}` +
      (bots ? ` &middot; ${bots} bot${bots === 1 ? '' : 's'}` : '') +
      '<br>' +
      (live.length
        ? `Ready ${ready}/${live.length}` +
          (size === 6
            ? `<br>Teams: ${
                lobbyTeamSetup === '3x2'
                  ? 'three teams of 2'
                  : lobbyTeamSetup === '3v3'
                    ? '3 v 3'
                    : 'waiting for the master to pick'
              }`
            : '') +
          `<br>House rules: mercy rule ${lobbyMercy ? 'on' : 'off'}` +
          (master === null
            ? masterRecord()
              ? `<br>Master: <b>${escapeHtml(masterRecord().name)}</b> (no colour yet)`
              : ''
            : `<br>Master: <b>${escapeHtml(seats[master].name)}</b>`)
        : 'Waiting for a controller.') +
      (waiting ? `<br>${waiting} player${waiting === 1 ? '' : 's'} waiting for the next match` : '');
    panelPlayers.innerHTML = seats
      .filter((s) => s && !s.bot && s.seat >= 0)
      .map(
        (s) =>
          `<div class="player ${s.ready ? 'ready' : ''} ${s.seat === master ? 'master' : ''}">` +
          `<span class="chip" style="background:${colorOf(s.seat)}"></span>` +
          `<span class="name">${escapeHtml(s.name)}</span>` +
          (s.seat === master ? '<span class="tag">host</span>' : '') +
          `<span class="state">${!s.online ? 'offline' : s.ready ? 'ready' : 'waiting'}</span></div>`
      )
      .join('');
    panelLog.innerHTML =
      '<div>Join with the AirConsole app, then tap Ready on your phone.</div>' +
      '<div>The master chooses the board size from their phone.</div>' +
      // The build line stays at the top however many phones come and go.
      (bootLine ? `<div class="conn">${escapeHtml(bootLine)}</div>` : '') +
      connLog
        .filter((entry) => entry.text !== bootLine)
        .slice(-4)
        .map((entry) => `<div class="conn">${escapeHtml(entry.text)}</div>`)
        .join('');
    panelActions.innerHTML = '<button id="demo4">4p demo</button><button id="demo6">6p demo</button>';
    const d4 = document.getElementById('demo4');
    const d6 = document.getElementById('demo6');
    if (d4) d4.onclick = () => startDemo(4);
    if (d6) d6.onclick = () => startDemo(6);
    return;
  }

  setRulesBrief(false);
  const turn = game.players[game.turnSeat];
  const dealer = game.players[game.dealer];
  const finishedSeats = game.players.filter((p) => p.finished).map((p) => p.name);
  const outSeats = game.players.filter((p) => p.out).map((p) => p.name);
  panelStatus.innerHTML =
    `<b>Hand ${game.handNumber}</b> &middot; ${game.handSize} cards<br>` +
    `Dealer: <b style="color:${colorOf(game.dealer)}">${escapeHtml(dealer.name)}</b><br>` +
    `Turn: <b style="color:${colorOf(game.turnSeat)}">${escapeHtml(turn.name)}</b><br>` +
    `Deck left: ${game.deck.length}` +
    (finishedSeats.length ? `<br>Home: ${escapeHtml(finishedSeats.join(', '))}` : '') +
    (outSeats.length ? `<br>Out - mercy rule: ${escapeHtml(outSeats.join(', '))}` : '') +
    (game.mercyRule ? '' : '<br><b>Mercy rule: off</b> (house rules)');

  panelPlayers.innerHTML = game.players
    .map((player) => {
      const home = homeCount(player);
      const dots = Array.from({ length: 4 }, (_, i) => `<span class="dot ${i < home ? 'on' : ''}"></span>`).join('');
      const assist = player.assist !== null ? ` &rarr; ${escapeHtml(game.players[player.assist].name)}` : '';
      return (
        `<div class="player ${game.turnSeat === player.seat ? 'active' : ''} ${player.finished || player.out ? 'done' : ''}">` +
        `<span class="chip" style="background:${colorOf(player.seat)}"></span>` +
        `<span class="name">${escapeHtml(player.name)}${assist}</span>` +
        (game.dealer === player.seat ? '<span class="tag">dealer</span>' : '') +
        (player.out ? '<span class="tag">out</span>' : '') +
        (isBot(player.seat) && !demoMode ? '<span class="tag">bot</span>' : '') +
        `<span class="dots">${dots}</span></div>`
      );
    })
    .join('');

  panelLog.innerHTML =
    (bootLine ? `<div class="conn">${escapeHtml(bootLine)}</div>` : '') +
    game.log
      .slice(-8)
      .map((entry) => `<div>${escapeHtml(entry.text)}</div>`)
      .join('');

  panelActions.innerHTML =
    game.phase === 'over'
      ? (reviewBoard
          ? '<div class="review-note">Board review &middot; the master brings the result back</div>'
          : '') + '<button class="gold" id="again">Back to lobby</button>'
      : '';
  const again = document.getElementById('again');
  if (again) again.onclick = leaveTable;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function showOverlay(title, text, actions) {
  overlayTitle.textContent = title;
  overlayText.textContent = text;
  overlayActions.innerHTML = '';
  for (const action of actions || []) {
    const button = document.createElement('button');
    button.className = 'gold';
    button.textContent = action.label;
    button.style.marginTop = '14px';
    button.onclick = action.action;
    overlayActions.appendChild(button);
  }
  overlay.hidden = false;
}

// ------------------------------------------------------------------ demo bots

// Any seat without a live phone is played by the bot, in demo mode and in a
// live AirConsole match alike.
function scheduleBots() {
  if (botTimer) {
    clearTimeout(botTimer);
    botTimer = null;
  }
  if (!game || game.phase !== 'playing' || game.paused || game.dealing) return;
  const rec = seats[game.turnSeat];
  if (!rec || !rec.bot) return;
  botTimer = setTimeout(botStep, 900);
}

// A finished bot still has to pick a teammate to back before it goes quiet.
function settleBotAssists() {
  if (!game) return;
  for (const rec of seats.filter(Boolean)) {
    if (!rec.bot) continue;
    const player = game.players[rec.seat];
    if (!player || !player.finished || !player.needAssistChoice) continue;
    const mate = game.players.find(
      (p) => p.team === player.team && p.seat !== player.seat && !p.finished && !p.out
    );
    if (mate) chooseAssist(game, rec.seat, mate.seat);
  }
}

// One chooser for bot seats and for human turns that run out of time. The
// manners live in shared/bots.js; a human whose clock ran out is played by the
// balanced house manner rather than by a persona, and no bot ever sends its own
// partner home while another move exists.
function pickMove(seat) {
  const view = personalView(game, seat);

  if (view.needAssistChoice) {
    if (view.teammates[0]) chooseAssist(game, seat, view.teammates[0].seat);
    return;
  }

  const rec = seats[seat];
  const style = rec && rec.bot ? botStyleFor(seat) : BOT_STYLES[0];
  if (game.selection[seat]) setSelection(game, seat, null, null);

  const choice = botChoice(game, seat, style);
  if (!choice) {
    tossHand(game, seat);
    return;
  }

  const result = playOption(game, seat, choice.cardIdx, choice.key, choice.alloc);
  if (!result.ok) setSelection(game, seat, null, null);
  else animateEvents(result.events);
}

function botStep() {
  botTimer = null;
  if (!game || game.phase !== 'playing' || game.paused || game.dealing) return;
  const rec = seats[game.turnSeat];
  if (!rec || !rec.bot) return;
  pickMove(game.turnSeat);
  sendAll();
  scheduleBots();
}

window.addEventListener('resize', () => {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
});

// The board is drawn once with canvas text, so repaint it when the display
// face finishes loading.
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    boardCanvas = null;
  });
}

boot();
