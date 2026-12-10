# AirConsole store listing — copy/paste sheet

Developer dashboard → **Gotcha! The Card & Marble Game** → Edit. Everything below
is ready to paste; the images are beside this file.

| Field | Value | Notes |
| --- | --- | --- |
| Game name | `Gotcha! The Card & Marble Game` | 28 / 40 characters |
| Description | `One TV, 4–6 players: play cards to race your marbles around the board, and land on a rival to shout Gotcha! Bots fill empty seats.` | 130 / 180 characters |
| Category | Card Games | |
| Number of players | 4–6 | The table plays a 4- or 6-seat board; bots cover empty seats, so one player can start either board |
| Author | Andrew Maricel | Confirm the credit name — this is only inferred from the site |
| Author website | `https://andrewmaricel.com` | |
| Game ID | `com.andrewmaricel.gotcha` | Only if the field is still empty; keep an existing one |
| Cover art | `store/cover.jpg` | 1024 × 1024 square, 110 KB (min 512 × 512, under 1 MB) |
| Screenshot | `store/screenshot.png` | 1920 × 1080, 989 KB (min 1280 × 720, under 5 MB) |

## How the images were made

- **Cover:** `store/cover.html` places the Orbitron wordmark and tagline over
  `store/cover-bg.jpg` (generated marble-and-cards artwork). Reopen the page at
  1024 × 1024 to re-shoot it. The PNG version is over the 1 MB limit, so the JPEG
  is the one to upload.
- **Screenshot:** shot from the real TV screen at 1920 × 1080 in demo mode with
  four seats, at the opening deal (each seat's launch marble on its start spot,
  the other three in base, play log on the right). Demo seats
  carry table nicknames (Marble Mike, Card Shark, Jack Swap, Queen Rox) rather
  than `Bot 1`–`Bot 4`, so the still reads as a real table; the bot chips are
  hidden in demo mode for the same reason. The one generated `screen build …`
  debug line was removed from the panel for the still; nothing else was changed
  or staged.

## Not part of the deploy

`store/` is not in `tools/publish.mjs`'s deploy set, so none of this ships to
`andrewmaricel.com/apps/gotcha`.
