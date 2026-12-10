# Changelog

What changed for someone running Stashling: on the box, in a config file, in the export, in the
explorer. Internals are in the commit log; reasons are in [docs/WORKLOG.md](docs/WORKLOG.md) and
the [ADRs](docs/decisions/). Nothing has been released yet; everything below is unreleased and
grouped by the branch that carries it.

## Unreleased — `second-brain` (stacked on `collect-m720q`)

### New

- **Raum** (`/raum.html` in the explorer, or its **Raum ↗** button) — your open tabs, or the
  whole collection, as one zoomable plane for phone, tablet, laptop and projector. Far out:
  islands by kind, theme, site, device or age, coloured by kind, brighter when newer, with the
  graph's threads between them; zoom in for pictures, then cards like a browser's tab grid, then
  what the page said, its price, whether a deal expired and why the card sits where it does. A
  *Black Week* lens keeps deals, products, tests and anything with a price; with islands by
  theme that is one island per product. ★ to remember, ✓ to mark done (both stay in that
  browser), `?` for every key. Step by step: [docs/TABS-GUIDE.md](docs/TABS-GUIDE.md).
- **`stashling tabs`** — every open Chrome tab of an Android phone (address and title), read
  over USB or Wi-Fi debugging without opening or touching a tab, as items on list
  `tabs:<device>`. Each run is a snapshot under `--dir`; a tab missing from the next complete
  read is marked closed (`membership: unlisted`), a read that shrank by more than a fifth closes
  nothing. `--into` merges like `stashling import`; `--file` takes a saved list or a shared
  address list (Safari's "Copy Links"); `--enrich` (off by default) reads each page once for
  picture, description, price and whether a deal expired — never MakerWorld, idealo,
  Kleinanzeigen or YouTube. How it works: [docs/TABS.md](docs/TABS.md).
- **The extension is version 0.2.0 and shows its version in the popup**, so two loaded copies can be told apart in `chrome://extensions` and at a glance.
- **"Diese Seite merken" in the extension** — any web page, one click, kept as a link (list
  *Gespeichert*) with what the page says about itself: title, description, preview picture,
  site, date, a product's price — and an optional "Warum?". Read in your own browser at that
  moment, from the page's head (og/twitter meta tags, JSON-LD), never its text; no site
  permission needed (the click is the permission). The same address open as a phone tab is the
  same item.
- **Stashling TV** (`apps/tv`) — Watch Later as linear television. `node apps/tv/server.mjs
  --data <box dir>`, then `http://localhost:8750/`: channel 1 is everything, then one channel
  per theme, per creator you saved often, short ones, long ones. Each plays in a fixed daily
  order against the clock, so you tune in mid-video; ▲▼ zap (the next channel is already cued),
  ◀▶ restart / next, G the guide, 0–9 a channel. For a television on the home network:
  `--host 0.0.0.0 --allow-host <address>` — it then serves video ids, titles, creators and
  lengths to that network, nothing else. `--export <dir>` writes a static copy for any file
  server (a Raspberry Pi). A Pi-hole does not remove YouTube's adverts; see the README.
- **Stashling TV follows Watch Later live; double-tap OK likes.** `stashling collect <url>
  --jsonl wl.jsonl --every 10` keeps the list's tab open (reusing one that already shows it),
  reads it again every N minutes (at least 5) and replaces the file in one step; a login wall
  or a challenge after the first round stops it. `apps/tv/server.mjs --items wl.jsonl` follows
  that file (or the box's export with `--data`), and the page picks up changes within a minute
  without interrupting the video on screen. Channel 2 is now "Neu in Watch Later" (the numbers
  after it moved up by one). OK twice quickly likes what is on screen — in Stashling, kept in
  `<state>/likes.jsonl`; not on YouTube (an owner decision). The TV server gains its one write
  route for that, same-origin only. Optional hardened unit for the box:
  `hosts/edge-linux/extras/stashling-tv.service`.
- **YouTube: a row whose duration overlay never rendered** keeps its length, read from the end
  of an aria-label ("… 12 Minuten, 5 Sekunden"); on a live read 190 of 655 rows had no overlay.
- **Stashling TV for Fire TV** (`hosts/firetv`) — `node hosts/firetv/build.mjs` builds
  `dist/firetv/stashling-tv.apk` with the Android SDK's own tools (no Gradle). Runs on a Fire
  TV Stick 4K (Fire OS 8.1): plays with sound on start. The address may be the bare IP (port
  8750 is added; a port-less address showed a black screen), "Adresse merken" decides whether
  it is kept, the launcher shows a drawn television banner and icon, and the debuggable build
  can be inspected over adb (`chrome://inspect`).
- **Stashling TV: back, scrub, votes, no subtitles.** ◀ right after a skip returns to the skipped
  video at the second it would be at; otherwise ◀ is the video before (first 5 s) or this one
  from the start. Holding ◀ ▶ scrubs (faster the longer), ⏪ ⏩ move 30 s. In the guide, ◀ ▶ on a
  theme channel vote whether its video belongs there (`votes.jsonl` in the TV state directory;
  "passt nicht" takes it off that channel). Captions are off unless `?cc=1`. **Restart the TV
  server and reinstall the APK** — the vote route and the hold-to-scrub keys are new on both.
- **Kleinanzeigen product specs.** Every ad in `market/market.json` now carries what it states
  about its product (`byItem[id].spec`): for a Mac the line, screen, chip and tier, RAM, SSD,
  year, colour, keyboard layout, battery and condition, each with where it was read (title,
  description, attribute table) and how sure; conflicting statements are listed, not guessed,
  and `productKey` (e.g. `apple-macbook-pro-14-m1pro-16gb-512gb`) plus `completeness` say what a
  price lookup still needs. On the box, a product group whose ads differ in chip or RAM rates a
  spec with at least three asking prices of its own as its own group (`<group>~<spec>`), so an
  M1 Pro 16 GB is no longer priced against an M1 Max 32 GB; everything else, including ads with
  unknown RAM or chip, stays in the product group and is rated against all of it, marked
  "Vergleich über ähnliche Konfigurationen" — splitting never removes a rating. Mini PCs, NAS
  and desktops get a `computer` spec (brand, model, CPU, RAM, storage) and a product key.
  Long titles below the site's 65-character limit and snippet endings are no longer treated as
  cut, so a final "Displayschaden", "40-Core GPU" or colour counts; "very good condition" is no
  longer read as "good". `stashling migrate` keeps a full description the companion had
  (`ext.description`). See [docs/MARKET-SPECS.md](docs/MARKET-SPECS.md).
- **Explorer: Entdecken is a "Für dich" feed.** No filters, no sidebar: one column of big cards,
  one idea each — a connection between two sources with both pictures and the words they share,
  a theme as a picture mosaic, a price drop or a cheap listing, the stack of seven, a creator you
  keep coming back to, something new, something saved long ago. Ranked by how surprising the
  evidence is, kinds take turns, no item twice; the order is fixed for the day and reshuffles
  tomorrow. 👍/👎 per card (👎 hides it at once, with undo), kept in this browser only;
  "Bewertungen exportieren" downloads them as `stashling-judgments` v1 for the graph bench.
  j/k move between cards (the arrow keys scroll as on any page); the rest loads as you scroll.
  Since: every sentence is backed by a field — a drop says whether Stashling watched it
  ("Beobachtet vor …") or the seller states it ("Laut Anzeige reduziert"), watched ones first, and
  the card strikes that same old price; "Seit … in deiner Sammlung" replaces "Gemerkt vor …"
  (no field records saving or viewing); "Neu" counts from today, so a collection that stopped
  growing shows no new cards; a deal must save at least 15 € against a median of at least 30 €;
  an ad whose stored title carries the platform's "Gelöscht •" prefix counts as gone. Bridges
  resting on one shared word rank lower, and the stack asks in the source's verb (ansehen,
  drucken, kaufen). A kind — drop and deal count as one — appears at most once in any four
  cards. A card counts as seen (and sinks tomorrow) only after a second in view, not when it is
  rendered. The tab no longer shows the cross-source edge count. The server gains a read-only
  `/data/thumbs-index` (picture counts per cached source, no file names); the page asks the
  picture cache only for sources it holds — on a real box, 81 of 141 picture requests were 404s
  on the first screen, now 0 over the whole feed.
  Scrolling fixed: after a click on a card (👍, a picture) the arrow keys stepped from that card,
  so one press twenty cards on threw the reader back near the top (measured: 24,000 → 1,694 px);
  the arrow keys now scroll natively, j/k step from the card on screen and never backwards, and a
  held j moves on card by card instead of restarting a smooth scroll each press. A wheel over an
  open detail no longer scrolls (and loads) the feed beneath it (measured: +3,000 px on five
  flicks, now 0). The feed keeps 2,400 px of cards ready below the screen and fills the first
  screen without waiting for an observer. Over all 150 cards: scroll position only ever grows
  under steady wheel input, layout shift 0, no card removed or re-rendered, also at phone width.
  Fewer repeated sentences: rediscovery only with something recorded to say (a similar item that
  arrived since, a price that moved since capture, the theme it belongs to) and at most 4 a day
  (was 17 cards of "Seit 3 Monaten in deiner Sammlung"); the stack says how long an item has
  waited, or a video's length or a model's print time, its theme and price, at most 3; a creator
  card ranks low unless something by them arrived in the last 30 days (the owner's 👎), at most 2;
  seller-stated price cuts at most 4 (were 23 of 25 drops), ended ads at most 6; a reserved ad
  says "noch online" only with a check under a week old.
  j/k: a press after a step no longer lands on the card already at the top or steps behind it
  (measured: 8 presses moved 5–6 cards, now 8; k the same backwards), also when a smooth scroll is
  slow. No sentence twice within eight cards: stack, rediscovery, reserved and price cards add a
  recorded fact (the source, the price, the theme, the shared words) when another card already
  says the same; reserved ads at most 2; a seller-stated cut needs at least 10 % and 10 €. A card
  you voted 👍 is exempt from these limits (still at most once per feed).
- **`stashling collect <url>`** — read a list live in a real Chrome: Stashling's own profile
  (`%LOCALAPPDATA%\stashling\chrome-profile` or `~/.local/share/stashling/chrome-profile`),
  signed in once with `stashling collect --login <site>…`, then always signed in. `parse <url>`
  now points there.
- **Kleinanzeigen market** — grosse-kleinanzeigen's product grouping, accessory detection, score
  and a price rating against the group, price alerts and "search similar", computed on the box
  after every sweep (`market/market.json`) and shown in the explorer. Your own product rules
  go in a local `marketRulesFile`; the repository ships only generic examples.
- **`stashling migrate`** — bring the history from grosse-kleinanzeigen and makerworld-suite
  exports (ads with price history and saved searches; liked models with your notes; the
  thumbnail bundle) into Stashling once, as interchange the box imports, its change log and its
  picture cache. See `stashling migrate --help` and docs/HANDOVER.md §7.
- **openbrowsertabs connector.** Import an openbrowsertabs export (`export-*.jsonl`, schema 7)
  through the extension's import; it is recognised by its shape. Your reaction, note and summary
  arrive in the user zone; an unknown reaction is dropped. A plain list of URLs parses with
  `stashling parse <file> --connector openbrowsertabs`; the extension's import does not pick
  that connector for a plain list on its own.
- **Cross-source identity.** The same video from Watch Later and from a shared `youtu.be` link,
  or the same MakerWorld model from Likes and from a shared link, is now recognised as one thing.
- **The knowledge graph** (`packages/graph`, [ADR-0008](docs/decisions/0008-knowledge-graph-is-a-derived-layer.md),
  proposed). Typed, explained connections across all sources; communities; the stack of seven;
  relevance decay; bridges; emerging concepts; JSON-LD and Markdown export.
- **On the box**: after every sweep, `graph/graph.json` is rebuilt next to the export.
  `bootstrap.sh` installs the graph library to `/opt/stashling/graph`.
- **In the explorer**: every card carries its source — KA, MW, YT, OT (open tabs).
- **In the explorer**: a "✦ Entdecken" view (stack, bridges, new connections, what is growing,
  themes), and "Verbindungen" with a reason for each in every item's detail.
- **Vision scorecard** — `npm run vision` ([docs/VISION.md](docs/VISION.md)); graph benchmark
  with a ratcheting baseline — `npm run bench`; the iteration loop in [docs/SDLC.md](docs/SDLC.md).

### Changed

- **Config** (`/etc/stashling/stashling.json`): new keys `graphFile` and `graphDir` (defaults
  match bootstrap). `blockedUrlPatterns` now matches a sign-in, login, challenge or captcha path
  only as a whole path segment — copy the new patterns from `stashling.example.json` if you
  edited yours. Before, a saved search like `/s-10115/login-tisch/k0` reported `needs-human` on
  every sweep.
- Relevance half-life for releases and announcements: 30 days, as openbrowsertabs specifies.

### Fixed

- **The extension loads unpacked in Chrome again, with no errors listed.** Chrome refused the
  folder because of the test-only `extension/_testing/` ("Filenames starting with "_" are
  reserved"); it is now `extension/testing/`. `manifest.json` no longer declares
  `background.scripts` beside `service_worker`, which Chrome listed as "'background.scripts'
  requires manifest version of 2 or lower" (it still loaded). Firefox gets its event-page
  manifest from `npm run package:extension` (`dist/firefox/`), which also leaves the test files
  out. `npm run extension` and the suite now fail on either mistake.
- **`stashling collect` on a signed-in YouTube** (first live run, 2026-11-04): the playlist
  reloads itself once after opening and reloads hidden sign-in frames every half minute; the
  scroll now runs in the page and is polled, and starts over on a reload. Links in a live
  capture are made absolute as a saved page has them (before, 0 of 653 live videos matched
  their saved copies). A German YouTube's "573.023" / "1,2 Mio." / "2 Mrd." now read as views
  (64% → 100%). The extension's capture shares the same function and gets the same fixes.
- **Entdecken's false connections**: two things sharing one weak word (a verb, "managed",
  "pickup") are no longer related, a creator's licence footer is not a topic, and a bridge needs
  two pieces of evidence (graph 1.2.0). On the owner's collection 9/10 bridges are now sensible,
  up from 3/10.
- **Entdecken's themes** (graph 1.3.0): a theme lists the members that carry its words, so an ad
  that one weak link pulled in is no longer what the theme looks like; a theme word must be
  shared by a quarter of the members, so a group with no common subject is not listed; a brand
  of two or three words stays whole and in the titles' order in a label; sizes ("512gb") and
  listing words ("OVP", "mit Etikett") are no theme words and no connections on their own; the
  count reads "— 37 Einträge" instead of a third "·" word. Entdecken lists 15 bridges, not 10.
  On the owner's collection 12 of the top 12 themes are sensible, up from 3. A box rebuilds the
  stale 1.2.0 graph on its next sweep.
- **Entdecken's connections and themes, prevented at the source** (graph 1.4.0): across sources a
  connection needs a shared word that is the subject of one item (its title head, not a format
  word like "Official Documentary", not a word mostly used in passing, and for concepts a word
  both items name); accents fold ("å" = "a"); "4k", "5g", "3ds" are names, not sizes. Themes no
  longer count weak links, authorship alone or members that neither carry the theme nor are held
  by it, and two halves of one theme are one. On the owner's collection the two wrong bridges
  (a film prop ↔ a documentary, a chess set ↔ a game-theory video) are gone, a good robot-arm
  bridge is back, the three favourite bridges rank 1–3, duplicate labels 4 → 0, theme members
  without the theme's words 27 % → 14 %, wrong edges in a hand-judged sample 22 → 10 of 22 with
  every good one kept. Strays are no longer members, so themes are smaller and 345 items stand
  alone. The sidecar's shape is unchanged; a box rebuilds the stale 1.3.0 graph on its next sweep.
- **Fewer coincidences across sources** (graph 1.5.0): one shared word connects a marketplace ad,
  a model and a video only when it names one thing — a model name like "K90", a brand
  written as a name — or when the items share a second word; "fly" (a drone kit, a fishing fly),
  "star", "case" or the German colour "rot" no longer join two unrelated things, two names that differ
  only in their capitals are two words, and "Pro"/"Max"/"Mini" never connect on their own. Videos with nothing
  but a headline no longer gather into themes around a headline word ("Solved", "Impossible").
  Two everyday words that both items name together still connect them, as the owner judged. Bridges
  list one pair per discovery and no longer let two big themes outrank a strong, exact pair. On
  the owner's collection: wrong pairs in a random sample of 30 cross-source pairs 17 → 4 (and 3
  borderline), the three favourite bridges stay 1–3, all three bridges the owner liked in Für dich
  stay connected and listed; cross-source connections 1,770 → 560 pairs. The robot-arm pair is now one theme
  rather than a bridge. A box rebuilds the stale 1.4.0 graph on its next sweep.
- **Accessories find their device again; headline clichés are no theme** (graph 1.5.1): a tier
  word ("Lite", "Mini") counts when both titles write it beside the same word, so ads for a
  printer's "Lite" feeder unit and the models made for it connect again (on the owner's
  collection 8 → 20 such pairs, 1.4 had 23); a camera brand written split in an ad ("Name 360")
  is the one word an adapter writes ("Name360"). Videos with nothing but a headline no longer
  gather on a cliché of everyday words ("billion dollar", "changes everything", "beginner
  tutorial" over unrelated tools, one channel's "Solved …"): such a phrase needs a name, a model
  or a shared context. Wrong pairs in a fresh random 30 cross-source pairs 2 (and 5 borderline);
  favourite bridges stay 1–3 and the owner's three bridges stay connected; cross-source pairs
  560 → 573. A box rebuilds the stale 1.5.0 graph on its next sweep.
- **A model name spammed into tags no longer makes a match** (graph 1.5.2): a joined spelling
  ("Name18") is learnt from titles and summaries only. A phone holder tagged with next year's
  models had turned a film "shot on" that phone into a product bridge, pushing one of the owner's
  👍 bridges out of the top 15; that bridge is back at 15, camera-brand pairs unchanged.
- **"Black Friday", "Deal", "Angebot", "Bestpreis" no longer make a theme** (graph 1.5.3): how a
  page sells is no subject. Open tabs in a shopping week had put a camera deal, a filament bundle
  and a rucksack on one island because all three titles said "Black Friday". The same product
  named in two tabs still connects. Owner's collection: cross-source pairs 821 → 819, the three
  👍 bridges kept (ranks 15, 3, 8), bench without regression.
- **The explorer loads faster**: the box writes a slim `graph/view.json` beside the full graph
  (2.5 MB instead of 7.3 MB on 2,317 items); cards without a picture no longer request one.
- Saved searches migrated from grosse-kleinanzeigen are named by their keywords.
- **YouTube view counts** read 0% on Watch Later pages saved since YouTube dropped the word
  "views" from the metadata line; 100% again.
- MakerWorld identity no longer depends on the URL slug, so a renamed model or a slug-less link
  is the same model. Stored items take the new identity on their next sighting.
- A graph failure on the box no longer fails the sweep; `doctor.sh` warns instead. If you set
  `STASH_OPT`, re-run bootstrap so `graphDir` follows it.
- The explorer marks a graph older than the export as such and never shows a connection to an
  item that has left the export; filters work from the Entdecken view.

- A connector's identity was lost on the second sighting of an item (`mergeItems` recomputed
  `canonicalUrl` from the URL).
- MakerWorld cards took the Likes page as their URL, so every liked model shared one.
- An openbrowsertabs export was mistaken for Stashling's own interchange and imported nothing.
- `canonicalizeUrl` unwrapped only the first `.amp` segment.

### Known

- [ADR-0008](docs/decisions/0008-knowledge-graph-is-a-derived-layer.md) has four open questions
  for the owner; WORKLOG open decision 8 (import precedence) needs an answer.

## Unreleased — `collect-m720q`

- The edge host is ready for the M720q test run: Kleinanzeigen Merkliste watchdog, sell-side
  saved searches, MakerWorld Likes, enrichment, price history and a picture cache after every
  sweep ([hosts/edge-linux/GUIDE.md](hosts/edge-linux/GUIDE.md)).
- Kleinanzeigen connector at parity with grosse-kleinanzeigen's parser; `detail-fetch` status
  checks.
- `apps/explorer`: browse, filter and inspect the collection on the box, built on the export alone.
