# Stashling TV

Watch Later as linear television, about 2010: you do not pick a video, you **tune in** — it is
already running — and you **zap**. Channels are built from what the box already knows about your
collection. No account, no build step, no dependencies.

```
node apps/tv/server.mjs --data /var/lib/stashling            # then http://localhost:8750/
```

Or, on a laptop without a box — follow your Watch Later live (see [Following Watch Later](#following-watch-later)):

```
stashling collect "https://www.youtube.com/playlist?list=WL" --jsonl wl.jsonl --every 10
node apps/tv/server.mjs --items wl.jsonl
```

Status (2026-11-14): works in a desktop browser on the owner's real collection (661 videos →
45 channels). The Fire TV wrapper builds; **nothing has run on a stick or a Pi yet**. What is
measured and what is only expected is marked below.

## What you get

| | |
|---|---|
| **Channels** | 1 = everything, 2 = **new in Watch Later** (the last 7 days; only there while something is new, and the numbers after it never move). Then one per knowledge-graph theme with ≥ 3 videos, one per creator you saved ≥ 5 videos from, "Kurz & knapp" (≤ 10 min), "Lange Abende" (≥ 40 min). A video can run on several channels. |
| **Linear** | Each channel plays its videos in a fixed order against the wall clock, in a loop. The order is seeded by the day: stable all day, different tomorrow, the same on every device. |
| **Zapping** | The neighbouring channels have a player loaded and cued at the right second *before* you press the key. A zap is "show it and press play". Measured twice: 1.1 s and 1.8 s to moving pictures (laptop, visible window). |
| **Banner** | Channel number and name, what is on, how far in, what comes next. A quarter second of static between channels. |
| **Guide** | All channels with what is on now and how long it still runs. |
| **Live** | The page asks once a minute whether Watch Later changed and swaps the channels in without touching the picture: the video on screen plays to its end. "2 neue Videos in Watch Later" appears as a note. |
| **Like** | OK twice, quickly: ♥ — the video is liked *in Stashling* (not yet on YouTube; see [Likes](#likes)). Twice again takes it back. |

### Keys

| Remote / keyboard | Does |
|---|---|
| ▲ ▼ (PageUp/PageDown) | channel up / down — hold to keep zapping |
| ▶ | on to the next video of this channel |
| ◀ | right after a ▶ (20 s): back to the skipped video, at the second it would be at now; otherwise in a video's first 5 s the video before, later this one from the start |
| ◀ ▶ held | scrub inside the video (faster the longer you hold); lands where the banner shows when you let go |
| ⏪ ⏩ (rewind / fast-forward) | 30 s back / on — hold to scrub |
| OK / Enter / click | banner on, off (acts after 0.35 s, the time a second press may follow) |
| OK OK (twice within 0.35 s) / L | like or unlike what is on screen |
| Play/Pause / Space | pause — the channel waits for you (its clock is moved back when you resume) |
| Menu / G | the guide (▲▼ choose, OK tune, ◀ ▶ vote on a theme channel, Back close) |
| 0–9 | channel number |
| A | let the mouse through to the player for 10 s (a consent box, a "skip" button) |
| Back / Esc | closes the guide; otherwise the wrapper asks twice, then leaves |

▶, ◀ and scrubbing are not television, but a remote has the keys. They move *that channel's*
clock for this viewer; afterwards it runs on as if it had always been so. ◀ ▶ act when the key
is let go, so that holding can scrub (the Fire TV wrapper sends the release; a keyboard's key
repeat does the same in a browser).

Subtitles are off: the player's language follows the page (`hl`), and captions an upload
switches on by itself are unloaded whenever a video starts (some showed Chinese captions on the
stick). `?cc=1` keeps captions, `?hl=en` picks another language.

## How it is built

```
box: exports/latest.jsonl + graph/view.json
        │  apps/tv/server.mjs   (reads both, serves ONE derived thing)
        ▼
/data/channels.json   { channels: [{ n, id, kind, name, videos: [{ v, t, d, c }] }] }
        │  public/lib/channels.js   (pure: programme, scheduleAt, shiftFor, preloadPlan)
        ▼
public/tv.js          players, banner, guide, remote
```

- **`public/lib/channels.js`** is all the logic and is pure — no DOM, no clock of its own, no
  `Math.random`; every function takes `now`. The server imports it to build the list, the page
  imports it to ask what is on. Tests: `apps/tv/test/channels.test.mjs`.
- **`public/tv.js`** owns up to three YouTube embeds (two on a stick, `?players=N` overrides):
  the channel on screen plays, the predicted neighbours are *cued*. No player plays hidden.
- **The player is driven by `postMessage`** — the protocol YouTube's own `iframe_api` script
  speaks (`{"event":"listening"}`, then `{"event":"command","func":"playVideo"}`; the frame
  answers with `onReady`, `infoDelivery`, `onStateChange`, `onError`). So the page loads **no
  remote script** and the CSP stays `script-src 'self'`. It is not a documented API. If YouTube
  changes it, the fix is to load `https://www.youtube.com/iframe_api` and allow it in the CSP
  (in `server.mjs` **and** the `<meta>` in `index.html`).
- **The clock and the player disagree** (an advert first, a rounded duration). When a video
  ends, the programme is re-aligned to the player: the next video starts at its first second.
- **A video that will not embed** (owner forbids it, removed, private: errors 2, 5, 100, 101,
  150) is skipped and remembered in `localStorage`, so it leaves the programme on this device.
- `window.stashlingTv()` in the console prints what each player is doing.

## What it serves, and to whom

A television cannot use an SSH tunnel, so this server — unlike the explorer — may be bound to
the home network:

```
node apps/tv/server.mjs --data /var/lib/stashling --host 0.0.0.0 --allow-host 192.168.1.20
```

`--allow-host` is the name or address the TV types; the Host header is checked against it
(DNS rebinding), and `0.0.0.0` itself is never accepted as a name. Because it is reachable, it
serves the least it can: per video the **id, title, creator and length**. No other source's
items, no notes, no sightings. **Anyone on that network can read your Watch Later titles, and
like or unlike them in Stashling.** GET/HEAD, plus one POST (`/api/like`: only from this page —
Origin must equal the Host —, JSON, at most 1 KB, only a video that is on a channel; it appends
one line and can do nothing else). Frames only from YouTube's two embed hosts; thumbnails only
from `i.ytimg.com`.

It writes two small files in its state directory (`--state`, default `<data>/tv`, or
`stashling-tv/` next to `--items`): `seen.json` (when each video was first seen — the dates stay
there, the channel list does not carry them) and `likes.jsonl`.

`youtube-nocookie.com` is used by default, so the TV writes no YouTube history. `?yt=cookie`
switches to `www.youtube.com` (a signed-in browser's own settings then apply).

## Following Watch Later

"The Watch Later page open in another tab" is literal: a Stashling Chrome keeps the playlist
open and reads it again every few minutes; the TV server notices the file changed; the page
notices the channel list changed.

```
Watch Later tab ──(stashling collect --every N: reload, scroll, parse)──▶ wl.jsonl (replaced in one step)
                                                                            │ server.mjs --items: rebuilt on change
                                                                            ▼
                                                     /data/channels.json  (stamp changes)
                                                                            │ the page polls every 60 s
                                                                            ▼
                                                     channels swapped, the picture untouched
```

- **On the laptop now:**

  ```
  stashling collect "https://www.youtube.com/playlist?list=WL" --jsonl wl.jsonl --every 10
  node apps/tv/server.mjs --items wl.jsonl --graph <box>/graph/view.json      # --graph optional: theme channels
  ```

  `collect --every` uses Stashling's own signed-in Chrome profile (`stashling collect --login`
  once), reuses a tab that already shows the playlist, reloads and scrolls it at most every 5
  minutes, and prints `+added / −removed` per round. **The window must stay visible** while it
  scrolls: a covered or minimised window gets only YouTube's first 100 rows (measured: 655 → 100).
  It restores a minimised window and warns when the page reports itself hidden, and a read that
  shrinks the list by more than a fifth in one round is **not believed** — the previous file is
  kept (a false removal is worse than a missed one). A login wall or a challenge after the first
  round **stops** it — it is never retried in a loop.
- **On the Mini PC later:** nothing extra. The box's sweep already reads Watch Later and rewrites
  `exports/latest.jsonl`; run the TV server with `--data` (an optional, hardened unit is in
  `hosts/edge-linux/extras/stashling-tv.service`, not installed by bootstrap).
- **How fast:** a change reaches the TV at most one collect interval plus one minute later.
- **Measured on the owner's laptop (2026-11-14):** a first read of 655 rows took 101 s of
  scrolling with the window covered (it renders anyway: the collecting Chrome is started with
  `--disable-backgrounding-occluded-windows` and two related switches); the next round reloaded
  the same tab and took 21 s, `+0 / −0`. When the file went from 100 to 655 videos, the page
  swapped its channels within its poll and the video on screen played on. An add or remove made
  in Watch Later by hand has **not** been watched arriving yet — that is the owner's first test.
- **Not followed:** the order of Watch Later (channels have their own), and what you watched —
  watching on TV changes nothing on YouTube.

## Likes

Double-tap OK on the remote (or press L): a heart, and one line in `likes.jsonl`:

```
{"type":"stashling-tv-like","v":"<video id>","liked":true,"at":1794620000000}
```

The second press must come within 0.35 s; a slow remote can be given more with `?tap=500` in
the address the wrapper opens. (Measured in a desktop browser through the keyboard path with
presses 150 ms apart; not yet on the stick's remote.)

**This is a like in Stashling, not on YouTube.** It stays on your machine; the banner shows ♥
for liked videos. Putting it on YouTube is an **owner decision**, not built (vision `tv-like-on-youtube`):

1. **YouTube Data API** (`videos.rate`): needs a Google Cloud project and an OAuth sign-in by
   you, and a token kept on the box. Official, but a credential the project does not hold today.
2. **The box's signed-in Chrome clicks Like**, from `likes.jsonl`, at the box's pace. No new
   credential, but it acts on your account and could break on any YouTube redesign.

A static copy (the Pi) takes no likes; the page says so.

## Channel votes — teaching the grouping

The theme channels are the knowledge graph's guess at what belongs together, and it guesses
wrong sometimes. In the guide (Menu), on a theme channel, ◀ says *the video it is showing does
not belong here*, ▶ says *it does*; the same key again takes a "passt" back. Each vote is one
line in `votes.jsonl` next to `likes.jsonl`:

```
{"type":"stashling-tv-vote","channel":"theme:<id>","kind":"theme","name":"<as shown>","v":"<video id>","vote":-1,"at":…}
```

What it does today: a **"passt nicht" takes the video off that theme channel** at the next build
(the page asks at once, so the row shows the channel's next video and you can go on — ◀ ◀ ◀
cleans a channel), and nowhere else; the guide shows each theme channel's ✓/✗ count. Creator and
length channels are facts, not guesses, and are not voted on. A "passt nicht" cannot be taken
back from the remote once the video has left the row; delete its line in `votes.jsonl` (or send
`vote: 0` to `/api/vote`).

What it does not do yet (vision `tv-votes-tune-graph`, open): feed the grouping itself. This is
human feedback, not reinforcement learning: the votes are labelled pairs (*video belongs / does
not belong to this theme*), and the next step is to turn them into golden pairs for
`packages/graph/bench` and tune the graph's theme parameters against them, the bench judging. The
channel's name and kind are in every line so the labels outlive a regrouping that renumbers the
themes.

## Adverts — read this before buying a Pi for it

**A Pi-hole does not remove YouTube's video adverts.** They are served from the same hosts as
the videos, so a DNS blocker cannot tell them apart; it blocks other trackers on your network,
which is still worth having, but not these. The official embedded player this page uses may
show adverts (in practice fewer than the YouTube app; not measured here). Stashling does not
strip adverts out of the player. Honest options: live with them, or YouTube Premium — which
does **not** reach the cookie-less embed; with `?yt=cookie` in a browser signed in to a Premium
account it may (untested). On a stick there is no pointer, so a "skip" button cannot be pressed.

## On a television

Three ways, most recommended first. Details for the first in
[hosts/firetv/README.md](../../hosts/firetv/README.md).

1. **Fire TV stick + the wrapper APK** (`hosts/firetv`). The stick decodes the video and has the
   remote; the page comes from the box, the laptop or a Pi on the same network.
2. **Any browser on a TV or laptop over HDMI**: open the address, press Enter once.
3. **A Raspberry Pi as the server** — see below. *Not* as the player.

### Where the Pi Zero fits

The owner's Pi is a **Pi Zero W v1.1**: ARMv6, one core at 1 GHz, 512 MB, Wi-Fi. Node.js has no
official build for ARMv6 (the Zero 2 W is ARMv8 and has one); unofficial ARMv6 builds exist but
are not something to rely on. So on this Pi: **a static copy served by Python, no likes, no live
following** — the full server belongs on the laptop or the Mini PC.

- **As the server: yes, the static way.** Export a copy and serve it with anything:

  ```
  node apps/tv/server.mjs --data <box dir> --export /tmp/stashling-tv     # on the box or laptop
  scp -r /tmp/stashling-tv pi@pizero.local:tv
  ssh pi@pizero.local 'cd tv && python3 -m http.server 8750'
  ```

  A static copy is stale until exported again (a cron job after the box's sweep, re-copying
  `data/channels.json`), has no Host check, takes no likes, and is plain http: fine on a home
  network, not beyond it.
- **As the Pi-hole: yes, for what a Pi-hole does** (see Adverts).
- **As the player on the HDMI port: no.** A Pi Zero cannot play YouTube in a browser at a
  watchable frame rate (expected from its CPU and 512 MB; not tried). The stick is the player.

## Not done yet

- Never run on a Fire TV stick or a Pi (see `hosts/firetv/README.md` for the first-run list).
- The TV is not installed by `hosts/edge-linux/bootstrap.sh`; `hosts/edge-linux/extras/stashling-tv.service` is installed by hand.
- Removals arrive with the next read of Watch Later (collect interval, or the box's sweep). With
  `--data` the box's export decides: a video it marks unlisted is still in the export, and still on TV.
- Watching does not write back — nothing is marked watched, nothing leaves Watch Later.
- Likes stay in Stashling (see [Likes](#likes)); the explorer does not show them yet.
- Channel names are the graph's theme labels, title-cased; a weak theme makes a weak channel.
- The day turns at 00:00 UTC (01:00/02:00 in Germany): the programme reshuffles then.
