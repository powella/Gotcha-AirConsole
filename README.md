# Gotcha! The Card & Marble Game

An [AirConsole](https://www.airconsole.com/) party game for **4–6 players**: one TV
screen, everyone else on their phone. Play a card to move a marble around the board,
land on a rival and shout *Gotcha!* Bots fill any empty seats, so two players can start
a four-player table.

![Gotcha! on the TV screen](store/screenshot.png)

## How it plays

- **One card a turn.** Everyone holds a hand — six cards, and five on every third deal at a
  four-player table. Play one card to move a marble, and the turn passes clockwise. A turn
  lasts 75 seconds, then the table plays a card for you.
- **Get out, then run.** A, K and Jokers bring a marble out of base onto your start spot;
  number cards walk it round the board (a K moves 13 once base is empty), a 7 splits seven
  steps between marbles, a 4 backs one up, and a Jack moves 11 or swaps marbles with a rival.
- **Gotcha** knocks a rival's marble back to base when you land exactly on it — the game's
  namesake, and the only way to undo someone's lead. Passing over it does nothing.
- **Home.** A full lap leads into your own four-hole home row: one marble per hole, exact
  counts, and a parked marble stays home for good. A parked marble is a wall — a marble
  never lands on one or hops over one, so the last hole has to be counted into, never leapt.
- **Win a seat, then the team.** Bring all four of your marbles home and you back your
  partner for the rest of the match. Your team wins when every seat on it is home — eight
  marbles at a four-player table, twelve at six.
- **A series, not a one-off.** The victory screen takes a rematch vote from every player,
  and the first team to win three matches takes the series. The result never lands on a
  half-finished move: the last marble is watched home and the centre plate flashes the win
  three times before the card appears, and the master can send the TV back to the finished
  board for a look.

The turn clock keeps the table moving, and it is on the phone as well as the TV: every
phone shows how long the acting player has left, and the countdown turns amber and buzzes
in the last ten seconds. A waiting phone also names the last card played, under the player
whose turn it is. Run it out and the log says so — "ran out of time, so the table
played for them" — before the house plays that turn. The phone of the player whose turn it
is also shows a colour stripe, a ringed swatch and the colour's name, so nobody argues
about whose turn it was.

## Before the first card

- AirConsole's master controller phone is the master and picks the board from its phone:
  **auto-detect** (four players up to four, six from five), a fixed **4-player** board, or a
  fixed **6-player** board. Empty seats are played by bots. On a six-player table the master
  also picks the teams before the match starts: **3 v 3** (two teams of three) or **three
teams of 2** (seat N paired with seat N + 3). The other phones wait for the host to pick.
- Players pick a colour in the lobby, and a colour is a seat: picking red puts you in the red
  place on the board and never repaints anyone else.
- **Swap** hands your colour to the player who asked for it and sends you back to choosing;
  tap Ready with no colour and you take the last seat left. Swap is only allowed while
  another player is still not ready.
- The last player to tap Ready takes the seat still open and the match begins. Extra players
  beyond the board's seats are told they will join the next match, and the table starts
  without them.

## Local development

No build step and no dependencies — it is plain HTML, CSS and ES modules.

```bash
npm start            # static server on http://localhost:3000
```

Then open `http://localhost:3000/screen.html` for the TV screen. It runs on its own in
demo mode (four seats, table nicknames) with no AirConsole connection. The **Credits**
link in the panel opens the credits sheet; **Esc** or **Back to the table** closes it.

The controller is a phone page and expects the AirConsole SDK on the page, so
`controller.html` on its own only shows its “open this from inside the AirConsole
simulator” message. To exercise it locally, open `tools/harness/harness.html`: the
harness stubs the bridge and drives a real controller against the real engine.

The controller keeps the top of the screen clear for AirConsole's own bar. The platform
floats a logo control over every controller and a game may not hide it, so each screen
starts just below that band: the nameplate, the hand badge and the help and sound sheets
all sit under it rather than behind it.

When there is more under the fold — a Jack's swap lists your marble, then the rivals',
with Confirm beneath both — three chevrons appear at the bottom edge; a tap takes the
player down to the next step, and they fade out at the bottom. Picking a card, a move or
a swap target keeps the page where it was instead of throwing it back to the top.

The master's phone — the phone AirConsole's `getMasterControllerDeviceId()` names — carries the room's sound:
music and effects levels, a switch that turns the music off, and the **music vibe**. Four beds are built
from oscillators rather than files, so nothing is downloaded or licensed: **Calm** (soft and ambient),
**Energetic** (synthwave), **Caffeine** (fast chiptune) and **Cool** (swung liquid funk). Each one has a
lobby pace and a match pace, and changing the vibe crossfades over about a second instead of cutting. The
choice is kept on the TV across lobby, match, rematch and reload, and the volume faders apply to every
track alike.

### Checks

`tools/harness/harness.html` is a self-contained in-browser harness covering the rules,
the TV screen and the phone controller. Open it at
`http://localhost:3000/tools/harness/harness.html`; it runs on load and reports pass or
fail per check. `npm run simulate` plays full bot-only games headlessly and prints the
results.

## Layout

| Path | What lives there |
| --- | --- |
| `screen.html`, `screen/` | TV screen: board, table, turn clock, credits sheet |
| `controller.html`, `controller/` | Phone controller; scrolls like a phone page, sized for a big screen and a small one |
| `shared/` | Rules (`rules.js`), game engine (`engine.js`), seat handling, config |
| `tools/publish.mjs` | Builds `dist/` — the deploy set, with cache-busted URLs |
| `tools/harness/` | Browser harness for the whole game |
| `store/` | AirConsole listing copy, cover art and screenshot |

## Publishing

```bash
npm run publish      # writes dist/ (14 files, ?v=<stamp>-<hash> on every asset)
```

`dist/` is the exact upload set for `andrewmaricel.com/apps/gotcha`; it is gitignored,
so it is rebuilt per release rather than committed. The `BUILD` stamp at the top of
`screen/screen.js` drives the cache-busting token and is shown on the TV, so a URL can
be matched to the build that produced it.

## Roots

Gotcha! is a marble-and-card board game of the kind played on tables across South Asia
and the Caribbean, where the shout gives the game its name. This one was built for the
TV-plus-phones shape of AirConsole.

Made by Andrew Maricel, with Freebuff (2 December 2026).
