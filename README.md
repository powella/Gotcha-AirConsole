# Gotcha! The Card & Marble Game

An [AirConsole](https://www.airconsole.com/) party game for **4–6 players**: one TV
screen, everyone else on their phone. Play a card to move a marble around the board,
land on a rival and shout *Gotcha!* Bots fill any empty seats, so two phones can start
a four-player table.

![Gotcha! on the TV screen](store/screenshot.png)

## How it plays

- **Move** cards walk one marble along the track; the further you go, the more of your
  hand you spend.
- **Gotcha** knocks a rival's marble back to the start — the game's namesake, and the
  only way to undo someone's lead.
- **Attack, swap and special** cards shift other people's marbles, exchange hands, or
  pull a trick on the whole table.
- A marble that reaches home scores; the table plays until the deck and the board say
  the round is over.

The turn clock keeps the table moving. The phone of the player whose turn it is shows a
colour stripe, a ringed swatch and the colour's name, so nobody argues about whose turn
it was.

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

The master phone — the first non-bot seat at the table — gets the volume controls:
music and effects levels, plus a switch that turns the music off.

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
