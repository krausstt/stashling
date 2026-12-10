# Worklog — the connector-hub programme

Long work, split into chunks that each end with something committed and something written down.
If a session stops mid-programme, **start here**: the phase table says what is done, what is
next, and what the next step depends on.

This is a working document, not a spec. The specs are [`ITEM-CONTRACT.md`](./ITEM-CONTRACT.md),
[`VERSIONS.md`](./VERSIONS.md) and the [decision records](./decisions/).

> **Latest state: [`HANDOVER.md`](./HANDOVER.md).** Since the findings below were written: an
> edge-linux host exists (CDP driver plus provisioning scripts, reviewed and fixed 2026-10-30, see
> [`hosts/edge-linux/GUIDE.md`](../hosts/edge-linux/GUIDE.md)), ADR-0007 is **accepted**, and
> the suite is **207** tests.

---

## Where this is going

Four collectors exist as separate tools. Each one solves the same problem for one source and
none of them can talk to any other:

| Repo | Source | State |
|---|---|---|
| [makerworld-suite](https://github.com/krausstt/makerworld-suite) | MakerWorld models | scraper + web app + Android app; **connector already ported** |
| [grosse-kleinanzeigen](https://github.com/krausstt/grosse-kleinanzeigen) | Kleinanzeigen classifieds | MV3 extension, price history, tombstones |
| [openbrowsertabs](https://github.com/krausstt/openbrowsertabs) | shared links | Android; mostly the **plugin layer**, not a connector |
| [actually-watch-later](https://github.com/krausstt/actually-watch-later) | YouTube Watch Later | standalone MV3 extension — **overlaps Stashling's own YouTube connector** |

The goal is not to absorb four codebases into one. It is that each source becomes a **pure
connector** against one Item contract, so every capability written once — liveness, metric
history, relate, triage, export — works on all of them at once. That is the whole argument of
[the blog post](./BLOG.md): the gaps in each tool are the case for unifying, because each is
missing something another already solved.

---

## Phases

| # | Phase | State | Ends with |
|---|---|---|---|
| 0 | Extension made to actually work | **done** (`6ea0b68`) | 168 tests, first extension tests, UI harness |
| 1 | Recon: map 4 repos onto the contract, review `6ea0b68`, gather hub evidence | **in progress** | this file filled in + ADR-0007 + migration plan |
| 2 | Decide the topology: edge vs hub, and what a container is for | **done** — ADR-0007 accepted 2026-10-30 | ADR-0007 accepted |
| 3 | YouTube: resolve the duplicate implementation | pending phase 1 | one connector, one fixture corpus, the other repo archived or reduced |
| 4 | Contract gaps the connectors expose | pending phase 1 | contract v1.1: create-vs-enrich, cohort annotations, sidecars |
| 5 | Kleinanzeigen connector | **largely done** on branch `collect-m720q` (`d065cb1`, `d14f08f`) — parser at parity, `detail-fetch` host built; `passive-capture` not | connector + `passive-capture` + `detail-fetch` hosts |
| 6 | First plugins: liveness, metric-history | **host-side first cut** (`76c499c`, `b614b1e`) — status checks via `detail-fetch`, metric history as the box's change log, read by `apps/explorer` | the premise becomes operational |
| 7 | openbrowsertabs: share-target + relate/cluster/triage plugins | **largely done** on branch `second-brain` — connector (export import), `packages/graph` with relate/cluster/triage/decay/MMR at parity, graph on the box and in the explorer, [ADR-0008](./decisions/0008-knowledge-graph-is-a-derived-layer.md) proposed; share-target stays openbrowsertabs' own | the plugin layer exists |
| 8 | The hub (if ADR-0007 says so) | pending phase 2 | optional self-hosted container |
| 9 | The plugin hub / connector registry | pending phase 8 | a way to distribute connectors |

Phases 3–7 each follow the same shape, which is the SDLC discipline this project already uses
and should keep using:

1. **Measure first.** Run the existing tool's parser over a real saved page, locally, and write
   down the coverage percentages. Never start from the old code's assumptions.
2. **Synthetic fixture.** Reproduce the measured shapes with invented values. Real saved pages
   are personal history and never enter the repo ([FIXTURES.md](./FIXTURES.md)).
3. **Connector, pure.** String in, plain objects out. No network, no DOM, no dependencies.
4. **Tests assert percentages**, not spot values, and every extraction bug found in real data
   becomes a fixture row.
5. **Contract change?** Follow the checklist in [VERSIONS.md](./VERSIONS.md) — including
   updating every consumer in the same commit.
6. **Then, and only then**, the host capability and the surface.

---

## Standing constraints

Re-derived too often; they bound every option below.

- A connector is **pure** and declares an acquisition strategy it never implements.
- The extension imports connectors **statically**. Dynamic `import()` does not work in an MV3
  background service worker and remote connector code is a store rejection
  ([ADR-0002](./decisions/0002-connectors-are-bundled-not-remote.md)). **A Node host has neither
  limit** — that asymmetry is the single most important input to the hub decision.
- **Zero dependencies, no build step** ([ADR-0006](./decisions/0006-no-build-step-no-dependencies.md)).
- Acquisition mostly **cannot move to a server**: bot protection fingerprints browser and TLS and
  throttles datacenter IPs, and the session is the user's
  ([ACQUISITION-STRATEGIES.md](./ACQUISITION-STRATEGIES.md)).
- The `user` zone is human-owned. A connector never writes it.

---

## Findings — phase 1 (partial: 4 of 6 recon tracks complete)

### The container question is settled: [ADR-0007](./decisions/0007-edge-collectors-optional-hub.md)

Short version. The **core must not be a container** — it is a pure dependency-free library, so
there is nothing to isolate; a container cannot reach a logged-in session behind bot protection
that fingerprints browser and TLS; and MV3 forbids the extension from delegating logic to it
anyway, so a container would be a *second implementation* of the thing this project has already
been burned by three times.

The instinct is still right about something. **An optional self-hosted hub** is the correct home
for durable storage, the expensive plugin layer, scheduled liveness, and multi-device
convergence — and one asymmetry makes it genuinely valuable rather than merely convenient:
**a Node process can `import()` a connector at runtime and the extension never can.** The
connector registry this project wants to become is only fully expressible on the hub side.

Boundary: **the edge is the only acquirer, and the edge alone is a complete product.** Delete the
container and nothing you collected becomes unreachable.

### YouTube: `actually-watch-later` is not a second implementation, it is the same one

Both parsers were run over both fixtures and diffed across all 14 shared row fields on all 20
rows: **zero differences.** Same selector table, same three duration candidates, same
optional-origin channel regex, same measured percentages in the `why` strings, same
`[Private video]` table with the same "no guessed localisations" note. One parser, two
checkouts, five days apart.

Drift has nonetheless already started, in the shared helpers — AWL's `decodeEntities`
double-decodes `&amp;quot;` and handles no numeric or hex entities, and its `stripTags`
reintroduces the floating-full-stop bug this repo documents as a scar. That is the
openbrowsertabs three-ports failure at t = 5 days.

**Direction: fold in and archive.** Stashling is the survivor because it has everything AWL has
plus the Item contract, precedence, round-trip interchange, the store with raw splitting, the
facets UI, the CLI, MakerWorld as a second connector proving the abstraction, and per-list
`order`/`lists` that AWL structurally cannot express (its `position` is a bare number, so
collecting Watch Later and then Liked videos would overwrite it). A shared parity fixture is the
wrong answer for the same reason: it institutionalises two copies and only detects drift after
it has happened.

What AWL has that Stashling does not, and should take:

| From AWL | Why it matters | State |
|---|---|---|
| depth-counting chunker | Stashling's split-based one gave the **last chunk the rest of the document** | **done**, `b0639a3` |
| digit-anchored number parse | `'.'` parsed to a finite **0** and landed in `metrics.views` | **done**, `b0639a3` |
| disappearance sweep gated on scrape completeness | nothing in Stashling ever wrote `membership: 'unlisted'` | **done**, PR #4: complete runs only, per source, two consecutive misses, mass guard |
| rows-only capture, `<svg>`/`<style>` stripped in-page | Stashling ships the whole 12.7 MB document across the boundary | phase 3, blocked on the §7 ruling |
| coverage reported in the popup after every scrape | Stashling's better coverage engine was CLI-only, so the alarm never reached the person scraping | **done**, PR #4 |
| fixture row where only `badge-shape[aria-label]` carries the duration | **16 of 17 fallback candidates never decide in either repo** — the ordered table is an untested promise | phase 3 |

### Kleinanzeigen exercises three things nothing else does

It is the hardest connector and the most valuable, because each of these is a genuine gap in the
contract rather than a porting chore:

1. **Two markup generations dispatched per tile, not per page** — so a partial A/B rollout parses
   completely instead of half-failing.
2. **Two orthogonal "gone" axes**, which is exactly `liveness` + `membership` — and it is the
   only implementation of `unlisted` anywhere in the corpus. Stashling *defines* the state,
   *counts* it and *renders* it, and has no writer for it.
3. **A create-vs-enrich admission rule** — `if (!known && !opts.markSaved) continue`: only the
   watchlist may CREATE a record; search and detail pages may only ENRICH. Without it every ad
   you idly click joins the collection. **The connector interface cannot express this at all.**

Also worth knowing before starting: it needs **three acquisition strategies at once**
(`passive-capture`, a list-fetch shape that does not exist in the enum, and `detail-fetch`),
while `connector.acquisition` declares exactly one. MakerWorld already smuggles a second in as
`acquisition.detail`, which `validateConnector` never looks at — unvalidated precedent, not a
design.

And two live bugs in its runner, both the terminal/retryable collapse the contract warns about:
a 429 or 500 permanently tombstones an ad with an `endedAt`, and a thrown fetch never writes
`lastChecked`, so a broken URL camps at the head of the least-recently-checked queue forever.

### Defects found and fixed this phase

| Defect | Impact | Commit |
|---|---|---|
| `chunkByElement` gave the last chunk everything to EOF | on the real page the last row's raw swallowed a 1.8 MB blob, exceeded `MAX_RAW_BYTES`, and was silently dropped | `b0639a3` |
| `parseCompactNumber` returned a finite `0` for `'.'`, `'...'` | wrote `metrics.views: 0`, which ITEM-CONTRACT §3 forbids | `b0639a3` |
| MakerWorld declared `resolveId`; all four hosts read `instanceId` | every collection filed under the family id `collection`, not `collection:<id>` — silent, because the fallback is legitimate | `183 tests` |
| oversize raw destroyed a good body already stored | a page growing past 256 KB deleted its own last lossless capture | `7fd65e7` |
| `putItems` wiped the raw hash history an import touched | two copies of one merge rule, disagreeing | `7fd65e7` |
| `safeHref` promoted `//evil.example/x` to https | a hostile `.jsonl` could point a click at any host | `7fd65e7` |

After the chunker fix, re-measured against the real 582-row page: **every coverage number
unchanged** (100% id/title/duration/views/order, 99.48%/96.74% byline, 0 validation problems),
max raw size **16,144 bytes** instead of 1.8 MB, zero raws over the cap.

### Known-unfixed, from the adversarial review of `6ea0b68`

Recorded so they are not rediscovered. None is a regression; all predate that commit.

- **`exportAll` never bumps the generation**, so exporting and re-importing your own untouched
  backup is refused as stale. The confirm-and-force path in the UI papers over it.
- **Two concurrent exports mint two lineages**; the file carrying the losing one bypasses the
  generation guard permanently.
- **Import during collect silently reverts the collect** — `importFile` reads the whole
  collection, merges in memory, and writes the pre-merge snapshot back. Window is the whole
  store; `upsertItems` has the same shape with a 20-item window.
- **Nothing serialises the message hub**, so `clearAll` can interleave with a collect.
- **`closeDb()` does not cancel an in-flight open**, so a pending `onsuccess` resurrects a handle
  the caller believes closed.
- **The CLI and the extension emit different Items for the same page** — `membership.checkedAt`
  and `raw.capturedAt` are still 0 from the CLI.
- **The IndexedDB fake is weaker than the real API** in specific, listed ways: no error path is
  reachable at all (no quota, no blocked upgrade, no forced close), keys are `JSON.stringify`d
  so a `Date` and its ISO string collide, cursors yield insertion order rather than key order,
  and `objectStore.index()` does not exist. It is honest enough to have caught four real bugs;
  it is not honest enough to prove an absence.

## Open decisions

These block phase 4 and interact, so they should be decided together in one contract bump.

1. **Admission policy** — how does a connector say "this page may enrich but not create"?
   Proposal: `lists[i].admits: 'create' | 'enrich'`, defaulting to `create` so nothing changes
   for YouTube or MakerWorld, with `parseDetail` output defaulting to `enrich`. It must be
   enforced in the store above `mergeItems`, because `mergeItems` returns `incoming` when
   `existing` is null and so cannot refuse a creation.
2. **Multi-strategy acquisition** — one connector, several strategies, validated. Today the
   shape is a single `strategy` plus an unvalidated `acquisition.detail` escape hatch.
3. **`liveness.stateSince`** — Kleinanzeigen's `endedAt`. Is "when did this become gone" a
   first-class field?
4. **Is `reserved` a liveness state** or does it stay `ext.saleState` plus a term facet?
5. **Cohort-scoped annotations** — `refPrices` is user-owned data attached to a *group*, not an
   item. The `user` zone is per-item. Where does a cohort annotation live, and what happens to
   it when regrouping moves an item?
6. **Does `raw` promise verbatim bytes or verbatim-for-parsing?** This blocks the payload
   reduction, and it changes what `hash` means.
7. **Entry URLs.** *(New, from the edge host.)* A connector's `lists[i]` can RECOGNISE a list
   page (`match`, `instanceId`) but cannot say where one lives, because a human was always
   already on it. A scheduler has to navigate there, so the URLs live in the box's config today
   (`hosts/edge-linux/stashling.example.json`). A `lists[i].url(ctx)` would let a host offer
   "collect my Likes" without the user finding the URL — MakerWorld's needs the user's handle,
   which is why it cannot be a constant.
8. **Can an imported row outrank the local human?** *(New, from the vision audit.)* Both
   ITEM-CONTRACT.md:276-277 and the CLI's import help (`packages/cli/src/cmd-import.js:27`)
   promise that an import is `source: "import"` and "can never outrank the user". The code does
   not keep that promise: `interchange.js:170` keeps each row's own `source`, so an attr another
   collection wrote as `user` arrives as `user` and competes with the local human on
   `observedAt`. Either restamp imported `user` rows (keep the promise), or decide that a human's
   own rows from another of their collections should count as theirs, and change contract and
   CLI to say so. Tracked as `core-import-cannot-outrank-local-user` in
   [vision.json](./vision.json). The same question decides how ADR-0008's confirm/reject edges
   travel between collections.
9. **A new-price reference (idealo)** — [ADR-0009](./decisions/0009-price-reference-connector.md), proposed 2026-11-04, **revised the same day**: the owner has no idealo account and no list, and idealo is a highly restrictive source like MakerWorld. No Merkzettel, no account, no CDP, no box. The explorer offers a plain search link once an ad's spec (`kleinanzeigen-specs`: `productKey` + completeness) is complete enough; the owner picks the product page in the owner's own Chrome; one extension click stores five visible values; the owner confirms the `productKey` mapping; a reference is shown with its age and never refreshed automatically. Seven questions: terms, which browser, rating vs side line, age cutoff, explorer visibility, per-key vs per-ad, hand-added specs. No code until the search-URL format and one saved product page (counts-only probe) are in hand.
10. **Mini PC rollout** — [ROLLOUT-MINIPC.md](./ROLLOUT-MINIPC.md), 2026-11-04: four stages per source (supervised VNC → scheduled, watched → unsupervised with a push → self-healing), never headless. The 2026-11-04 evidence splits sources: YouTube and the Merkliste read fine through a CDP-driven Chrome (laptop `stashling collect`, not yet the box), MakerWorld was challenged under CDP. Eight owner decisions (D1–D8): disk unlock, MakerWorld option (a) no-port Chrome + `chrome.alarms` + a downloads channel back / (b) owner click on the laptop synced via a box inbox / (c) makerworld-suite export — proposal (b) with (c) as bridge; notification channel (ntfy proposed); phone VNC; stage thresholds; where a coding agent may run; which branch the box follows; the backoff ladder. To build, in order: per-source `health.json` with a coverage alarm and an in-page challenge check, pause-and-notify with backoff, the inbox, extension reload after an update.
11. **Fire TV: getting builds onto the stick, and the launcher's adverts** — deferred by the owner on 2026-12-05. (a) Delivery: wireless debugging (`adb connect` + `adb install -r`) is the owner's route for now; an Obtainium-from-GitHub-Releases path needs a release workflow and a signing key the owner stores as a GitHub secret; a self-hosted runner on the box was advised against for a public repo. (b) Amazon's home screen autoplays adverts at boot; not researched. Nothing built for either.
12. **The squashed PR** — 2026-12-05 the owner chose to push `collect-m720q` + `second-brain` as one squashed commit (branch `second-brain-squash`) so that intermediate commits carrying near-copies of real data stay local. Local `second-brain` keeps the full history and is never pushed; HANDOVER §0.
9. **Per-list membership.** `membership` is one state per item, `lists` can hold several. The
   sweep (`core/src/sweep.js`) therefore only marks an item whose ONLY list is the swept one
   and holds the rest. Leaving Watch Later while staying in Liked cannot be recorded today.
   Per-list membership would be a contract change (VERSIONS.md).

### What the M720q work found about these — evidence, not decisions

Nothing above was decided. The work on branch `collect-m720q` was built so that none of it
had to be, and it produced concrete cases for three of them:

- **Decision 1 (admission)** is enforced *by the host* for now: `detail-fetch` only ever selects
  items already in the store, and the Kleinanzeigen detail normalizer writes no `lists` and no
  `membership`. Saved searches are lists the user configured on purpose, so they create; that
  needed no `admits` field. Passive capture — the case `admits` exists for — is still unbuilt.
- **Decision 2 (multi-strategy)** has its sharpest case yet. `mergeItems` replaces `ext`
  wholesale when the incoming one is non-empty, so two acquisition paths writing one connector's
  `ext` clobber each other: a Kleinanzeigen list sweep replaces the `ext.attributes` a detail
  check wrote. MakerWorld would have lost every enrichment on the next Likes sweep; that was
  avoided by making cards write an empty `ext` (`d065cb1`). The host's queue state was kept out
  of `ext` for the same reason. Also: `acquisition.detail` gained `enrichOnce`,
  `recheckAfterHours`, `skipIfSeenWithinHours`, `budgetPerRun` — still inside the unvalidated
  escape hatch, which `validateConnector` does not look at.
- **Decision 4 (reserved)** was implemented as the option that changes no contract:
  `ext.saleState` plus a term facet, liveness stays `live`.

## Answered since — the self-hosted-hub evidence

The third recon track ran on 2026-10-26 (`prior-art`, workflow `wf_fea1f447-036`) and **confirms
ADR-0007**: linkding's docs say server-side snapshots of login-walled pages "will not show the
same content you would see in your browser"; Karakeep moved capture of authenticated pages
*into its browser extension* and added runtime host-permission requests — the same mechanism as
this repo; ArchiveBox ships a noVNC page so a human can log in by hand on a headless box, which
is this repo's edge host. The makerworld-suite comparison was done for detail fetching and
thumbnails (both now on the box); catalogue-app's algorithms are still to map.

## Findings — phase 7, the second brain (branch `second-brain`)

The openbrowsertabs recon ran on 2026-10-30 (six tracks: its graph design, its algorithms, its
acquisition and UX, every module's vision, the fit with Stashling, prior art for personal
knowledge graphs), followed by an adversarial check of the recon itself.

- **The graph is a derived layer** — [ADR-0008](./decisions/0008-knowledge-graph-is-a-derived-layer.md),
  proposed, with four open questions. openbrowsertabs had designed most of it; its `GraphStore`
  tables exist but nothing writes them, so there was no data to migrate, only a design to build.
- **Joining sources exposed two identity bugs that one source never could.** `mergeItems`
  recomputed `canonicalUrl` from the URL on every merge, so a connector's own identity survived
  only until the second sighting; and MakerWorld cards took the Likes page as their URL, so five
  liked models looked like one thing. Both fixed and tested (`5ed1c05`, `mw-card-url-is-the-model`).
- **The URL parity table the docs claimed did not exist.** ITEM-CONTRACT.md and `url.js` both
  pointed at it. It does now: openbrowsertabs' 14 `UrlNormalizerTest` vectors, verbatim
  (`url.parity.test.js`). Building it found that `.amp` was unwrapped only once.
- **Graph quality is measured, not eyeballed.** `packages/graph/bench`: golden pairs, hidden-tag
  recovery, coverage, build time, with a baseline that only ratchets up. The fixes that moved it
  were all general: a site's boilerplate is not a topic, an organisation's name is not a topic,
  creator and category are not text.
- **Every module's vision is now a checkable registry** ([VISION.md](./VISION.md)). Auditing it
  found that the recon had overclaimed three criteria as tested. `ka-pace` and the explorer's
  on-screen caveat (`gk-sell-side-reference`) are `partial` with the gap written down; for
  YouTube, nothing produces 'restricted', so the criterion now says what the code does (`gone`,
  with the reason kept) and whether a private video should be 'restricted' is a note on
  `yt-placeholder-tombstone`. It also found that grosse-kleinanzeigen had already replaced the
  grouping algorithm the recon cited.
- **A test written for a criterion found a live defect.** `blockedUrlPatterns` used `\b`, which
  treats `-` as a boundary, so a saved search like `/s-10115/login-tisch/k0` would have reported
  `needs-human` on every sweep. The patterns now match whole path segments.

Known-unfixed, written down so nobody rediscovers them:

- The CLI round-trip test failed once in a full run and never in 25 isolated or 3 further full
  runs; nothing on its path reads a clock. Its assertion now names the fields that moved, so the
  next failure says why.
- openbrowsertabs' Categorizer, the gazetteer behind `discusses_same_standard`, `cites` edges,
  the model radar (`supersedes`) and the NotebookLM bundle are not built; each is an `open`
  criterion.
- The phone share-target stays openbrowsertabs' job. Stashling imports its export.

## Findings — the first real data (2026-11-02)

The owner's real exports were run through everything, locally (HANDOVER §7, 5b). What the
synthetic fixtures could never have shown:

- **YouTube had dropped the unit word.** Views read 0% on the real 636-row page: the metadata
  line now says "612K", not "612K views". Fixed with a synthetic fixture in the new shape; 100%.
- **The migrations are faithful.** All 1,160 real MakerWorld records rebuilt through the
  connector give identical items; 521 Kleinanzeigen items, 0 invalid, 0 identity mismatches.
  Two traps were caught by verifiers reading the old tools' source: grosse-kleinanzeigen writes
  `deleted` when ANY status check fails (a 403 included), and makerworld-suite seeds
  `printed:false` on every record.
- **The graph on 2,317 real items** (3 s, 22,890 edges, 2,792 cross-source) finds real
  connections — a printable accessory with the classified ads for the device it fits, ads for
  similar devices with each other, videos on one subject together — but 98.9% of items get at
  least one connection, which is too many. (Examples are described, not quoted: the real titles
  are the owner's viewing and shopping history.) Three weaknesses, each now an `open` criterion
  to fix the SDLC way (synthetic golden pair first):
  - **one shared common word is enough** — two videos whose titles share only an everyday noun
    used in two unrelated senses, or only a German verb. Single-term text evidence needs a
    higher bar (`kg-single-term-is-weak`);
  - **a creator's standard footer reads as shared text** (licence and membership boilerplate);
    boilerplate must be learned per creator, not only per source (`kg-creator-boilerplate`);
  - **bridges rest on the weakest evidence** — the most visible output picked the flimsiest
    edges (`kg-bridges-need-strong-evidence`).

## Findings — themes on the real collection (2026-11-04, graph 1.3.0)

The owner judged Entdecken's themes on 2,382 items: five themes showed an unrelated member (a
tape deck ad in a pegboard theme, an e-reader ad among construction-kit models, and three more),
one theme was a bag of words from unrelated videos, and three labels split or reordered a brand.
Causes, found with local scripts on the real build (counts only here):

- **The shown members were the first six by id**, and marketplace ids sort first — so the strays
  label propagation pulls in on one weak link (a shared condition word, a headline filler, one
  brand word on a single neighbour) were what a theme looked like. Communities now carry
  `shown`: members that carry the theme's words, both words first, then the best held.
- **The label was the two most frequent concepts**, however few members carried them: 8 and 7
  of 44 in the bag-of-words theme, from different sub-groups. A theme word now needs a quarter
  of the members, the second together with the first; otherwise the community is `coherent:
  false` and not listed (1 of the 30 largest communities).
- **Labels ignored the titles' word order**, and a brand whose middle word is too common to be
  a concept was split. Each label word now grows into its title phrase (a neighbour in ≥ 60 % of
  the carriers' titles) and the label keeps the titles' order. Phrases are labels only, not yet
  one term in the similarity (`kg-theme-labels` gap).
- **The "number" in two labels was the theme's size**, rendered as one more "·" word; the
  explorer now writes "— N Einträge". Sizes and model numbers did become concepts, though; they
  no longer are, and never connect on their own (`kg-measure-not-subject`).
- Listing condition words ("OVP", "mit Etikett", "kaum benutzt", "defekt") joined WEAK_TERMS.

Before → after on the owner's build: flagged strays shown 5/5 in the owner's view (3/5 on a
rebuild of the same code today, the store having moved) → 0/5; the bag-of-words theme listed →
not listed; the three brand labels fixed (3/3); top-12 themes sensible 3/12 → 12/12; the three
favourite bridges at digest ranks 3, 4 and not listed → 1, 4, 3 (the list is now 15 long). Items
with a connection 2,346 → 2,344; cross-source edges 3,026 → 3,045. Bench unchanged.

## Findings — prevention at edge creation and clustering (2026-11-06, graph 1.4.0)

The owner's second round on 2,382 items: a prop box from a streaming film bridged to a
documentary of that service; a chess set bridged to a game-theory video; a good robot-arm pair
missing; five strays still MEMBERS of their themes (1.3 only hid them); four duplicate labels;
one pegboard brand split by its Nordic letter; 43 hidden incoherent communities; single-word
mega-themes. An analysis with local scripts (counts only here) found two causes, not display
problems: cross-source edges resting on one word, and label propagation pulling members in on
weak links. On a hand-judged random sample of 40 cross-source edges 22 were wrong, 21 of them on
one word, 17 of those a word in two senses. A quarter of all theme members (27.3 %) carried no
theme word. Each rule below was measured alone on the owner's store, in this order:

| rule (where) | effect on the owner's collection |
|---|---|
| accents fold after German (`foldTerm`) | the pegboard brand is one word; its marketplace ad carries its theme |
| 4k/8k/5g/4g/3ds/2ds are names (`isMeasureTerm`) | no edge changes here; correctness |
| format words cross-source (`MEDIUM_TERMS`) | with the two rows above: cross-source edges 3,045 → 3,018, sample wrong 22 → 21 |
| genericness ≥ 2.5 for one word alone and all-concept topics (`buildGraph`) | sample: wrong kept 21 → 11, good 14/14; cross-source edges 3,018 → 2,403 |
| shared word in a title head of one item (`headTerms`, `crossOk`) | the streaming-film bridge and edge gone; −84 edges; favourites unchanged |
| concept-only topic needs a word both NAME (title or one-word tag) | the chess bridge and edge gone; −65 / +23 edges, by eye mostly wrong ones; sample wrong 11 → 10 |
| pairs below 0.15 do not vote (`communities`) | top themes 139/133/110 → 129/104/60; the robot-arm bridge back; wheelset stray out |
| release non-carriers held < 50 % inside | 267 members released (by eye 21/25 strays, ~4 borderline, none clearly wrong); e-reader stray out |
| creator votes only with a shared word | incoherent multi-member communities 5 → 0; the chip-video stray out |
| merge coherent communities with equal theme words and a link | duplicate labels 3 → 0 |

Before → after (1.3.0 → 1.4.0): favourite bridges #1/#4/#3 → #1/#2/#3; robot-arm bridge absent
→ #5; streaming-film bridge #12 → gone; chess bridge #10 → gone; of the five flagged strays three
were still members of their theme on a fresh 1.3 build (e-reader, wheelset, chip video) → 0 (the
tape deck already sat in a two-member pair on a brand word that names two technologies, and
still does; the booster stands alone); duplicate labels 4 → 0; incoherent multi-member communities 5 → 0; themes showing
fewer than min(6, size) members 61 → 42; theme members carrying no theme word 27.3 % → 13.9 %;
biggest communities 154/139/132 → 116/97/82; cross-source text/topic edges 3,045 → 2,277; items
with a cross-source connection 1,480 → 1,167; items with any connection 2,344 → 2,339;
singletons 38 → 345 (the released strays: honest sizes, not hidden ones). Top-12 themes and
top-15 bridges sensible by eye; one wrong bridge in the 15 (two shared everyday words, "smart"
and "home"), and the 15 repeat two product families more than before, because a released item
is a singleton and a singleton is a small corner (surprise uses the smaller community's size).

Tried and not adopted: one bridge per pair of communities (the repeats sit in different
community pairs; no gain); requiring the shared word in BOTH titles' heads (fixes the chess pair
but loses a golden positive); dropping all single-concept cross-source edges, mutual top-5
neighbours, two evidence words at clustering, phrase-collapsing and -ism/-ist folding (each lost
favourites or cost as many right bridges as wrong ones). Unsolved: a documentary is best matched
by style ("minimalist designs"), which word overlap cannot see; a specific noun both items name
in two senses (board game vs video game); headline words of sources without descriptions look
specific to genericness.

Bench: the corpus gained 13 synthetic items (judged.js (8)–(11)) and four golden pairs, which
1.3 fails (hit 0.92, false-positive-free 0.82) and 1.4 passes (1, 1). The hidden-tag rate drops
from 0.3333 to 0.0588 for 1.3 and 1.4 alike: the seeded sample of hidden tags changed with the
corpus. On the old 56 items 1.4 equals 1.3 on every metric. Baseline updated deliberately for
that reason; the timing baseline is kept.

## Findings — one shared word, and the owner's verdicts as a gate (2026-11-06, graph 1.5.0)

An independent verifier drew a seeded random 30 of the owner's 1,770 cross-source pairs (1.4):
17 wrong. Almost every wrong one rested on ONE word at the head of both titles, used in two
senses (a fishing fly and a drone's flying kit, a star in a game and in the sky, a case as an
enclosure and as a computer case, the German colour "rot" and decay; a radio standard and a
fine-tuning method that tokenize to one word). The right single-word pairs were names: a model
number, a console, a camera brand. And videos, which carry nothing but a headline, gathered into
themes around headline words (solved, impossible, bought, introducing, stop, anywhere; one-word
theme labels 65 → 78 from 1.3 to 1.4). The owner then exported ten verdicts from Für dich
(local only): three bridges UP, each on two everyday words both items name — one of them a pair
the verifier had called wrong. The owner wins: two words both items name are corroboration.

| rule (where) | effect |
|---|---|
| one shared word, across sources and between two bare headlines, must be a model name, a name (written capitalised where capitals carry information, `nameEvidence`), have one sense (its carriers share other words), or be corroborated (`singleTermSpecific: 'bare'`, `enough`) | cross-source pairs 1,770 → 654; items with a cross-source link 1,167 → 467 |
| across sources a word's sense coherence no longer vouches for one pair (`senseAcross: false`, 2026-11-10): one word needs a name, a model or a second word in the pair | a fresh seeded 30 of the draft's cross-source pairs, judged by eye: 12 wrong — a word's main sense carried its minority senses (a computer and a rapper of one name, a flower model and a pots video, a car's CD player and a music player, a sensor and a voice assistant); 5 of them and 1 right pair go; cross-source pairs 654 → 560 |
| two words both items name corroborate each other, even when one is said in passing (owner's verdicts) | without it the rule above dropped one of the owner's three UP bridges; with it 3/3 stay |
| camelCase spelt two ways is two words (`camelForms`); tier words (Pro, Max, Mini, Air) never alone | the radio/fine-tuning pair gone |
| one bridge per evidence word (`perWord`); corner size counts up to 8 (`sizeCap`) | third favourite #4 → #3 (caps 6–12 alike); the owner's bridges at ranks 15, 4, 8 (1.4: 25, 6, 11) |

Tried and not adopted: the rule within EVERY source (`'all'`): bench catalog coverage 0.87 → 0.57,
within-source one-word links between tagged, described models are mostly right; option
`singleTermSpecific: 'cross'` keeps the videos' one-word links but brings the headline themes back.
Counting measure words ("3d") as shared context, and sense coherence 0.2: no gain within videos.

Also tried (2026-11-10): `corroborateNamedOnce: false` as well — 3 more wrong pairs of that sample
gone, but the bench's canonical cross-source positive (a drying video and a drying guide) lost.

Before → after on the owner's 2,382 items (1.4.0 → 1.5.0 as committed): a fresh seeded 30
cross-source pairs judged by eye, 4 clearly wrong (two-word "modular system" and "tower game"
coincidences, a one-concept "trail", one brand on two products) and 3 borderline (one brand, two
different product lines) — 13–23 % (1.4: 17 of 30 in the verifier's sample); headline-word themes
(one theme word, mostly videos, by eye) ~19 → 3–4, one-term video themes 40 → 12; one-word theme
labels 78 → 41; edges 22,849 → 19,605; cross-source text/topic edges 2,277 → 795, pairs 1,770 → 560;
items with a cross-source link 1,167 → 423; items with any connection 2,339 → 2,105; singletons
345 → 552; top-12 themes and top-15 bridges sensible by eye; favourite bridges #1/#2/#3; the
owner's 3 UP bridge verdicts (the export holds 3 bridges among its 10 verdicts) connected and listed at
ranks 15, 4, 8; the DOWN verdict is a creator card, not a bridge, so the graph does not score it. Local gate:
`judgments-eval.mjs` (outside the repo) rebuilds the graph and reports each bridge verdict; the
repo side is `judgmentScore(graph, doc)`, given the file at runtime.

Given up: videos with any text or topic connection 610 → 281 (before `senseAcross`). Between two bare headlines a
single shared word cannot be told apart from a headline habit (sense coherence and naming by
other sources do not separate an AI product's name from a headline verb); a sample of 25 lost video pairs was
about half right. The good robot-arm bridge is gone as a bridge: its strongest model now sits
with the arm videos in one cross-source theme of seven (6 of 7 carry the word), no longer in the
big building-kit theme. Right single-word pairs on a common noun go with the wrong ones (bench
`GIVEN_UP`). Unsolved: a brand shared by two unrelated things (a phone stand and a film shot on
that phone); two-word headline clichés still gather 3 small themes.

Bench: corpus +21 synthetic items (judged.js (12)–(20)), ten new golden pairs (two older positives
moved to `GIVEN_UP`, scored apart) and a headline-theme score. Hidden tags are hidden one item at a time over every tagged item (36, was a
17-item sample with 1 hit). The baseline now carries a corpus fingerprint — a changed corpus fails
the bench until it is re-recorded — and the previous version measured on the new corpus
(`--reference`): 1.4.0 → 1.5.0 golden false-positive-free 0.61 → 1, hidden tags 0.39 → 0.42,
headline-theme-free 0 → 1, catalog coverage 0.87 → 0.68, cross-source share 0.28 → 0.13. The
coverage drop is deliberate: of the 17 items no longer reached, 12 belong to the wrong pairs
(no longer linked), 2 to the given-up pair, 2 are placeholder videos; one is a right one-word link
lost. Coverage counts every link, right or wrong. Cross-source share 0.16 → 0.13 from `senseAcross`:
the four edges lost are one-word coincidences (a hose reel and a flower pot on "garden", a pencil
cup and a bit caddy on "hex"). The timing baseline (2,349 ms) is kept: on 2026-11-10 the machine was
loaded and 1.4.0 itself built 5,000 items in 7.2–7.7 s, 1.5.0 in 7.2–8.7 s, so the 3× timing
check fails for both versions alike there.

## Findings — Entdecken scrolling and repeated sentences (2026-11-10)

Owner report: after ~20 cards strong jitter, sometimes thrown back to the top, once carried far
too far down. Reproduced on the owner's box in a real browser (1280×800 and 375×812), HEAD
against the fix side by side, real wheel events, PerformanceObserver `layout-shift`, a
MutationObserver counting removed cards.

| suspect | measured at HEAD | verdict |
|---|---|---|
| lazy append re-rendering / `replaceChildren` | 0 cards removed, 0 panel swaps over 48 cards | not it |
| images without reserved size, thumbnail fallback swap | layout shift 0 while scrolling (only the view switch itself, 0.77, before any scroll) | not it |
| `content-visibility`, `overflow-anchor` | not used | not it |
| arrow keys taken over by j/k stepping from `document.activeElement` | focus left on a 👍 of card 3, one ArrowDown at card ~41: scrollY 24,000 → 1,694 (smooth, backwards) | **root cause: "thrown back to the top"** |
| wheel over the open detail | dialog scrolls 101 px of its own, the page beneath +3,000 px on five flicks (and loads cards) | **root cause: "far too far down"** |
| held key restarting `scrollIntoView({smooth})` each press | 8 presses: 7 cards, no reversal in this browser | plausible jitter, removed |

After: the same stale focus and ArrowDown 0 px, j from it goes forward to the card on screen;
the wheel over the detail 0 px; 8 × j = 8 cards, each card top under the header. Steady wheel to
the end: 150/150 cards, 84 scroll events all non-decreasing, CLS 0, 0 cards removed; at 375 px 66
cards, the same, no horizontal scroll. The test browser delivers no IntersectionObserver
callbacks in a hidden pane: the feed stopped at six cards on a phone until the first scroll, so
the first fill no longer waits for the observer.

Feed sentences on the owner's box (150 cards, before → after): seller-stated drops 23 → 4
(observed 2 → 2), rediscovery 17 identical with an empty sub → 4, each beside a related item
that arrived since; stack 6 identical → 3 with three different hooks (the three video stack items
carry no capture time, so their length tells them apart); creator 21 → 2, both with something
new in 30 days (the owner's 👎 on a creator card); reserved "noch online" without a check time
2 → 0 (checks were up to 3 months old: said as past). Capping those left ended ads at 38 of 150
("Nicht mehr online"); capped at 6. Bridges 31 → 64, themes 26 → 59. Of the owner's 10 verdicts
the 3 UP bridges that are still candidates are all in today's feed; 3 UP cards (2 deals, 1 new)
no longer qualify on the current data. Bridges with 2+ shared words already rank +0.08 over one
word; the owner's UP bridges (all two words) confirm it, nothing changed there.

## Findings — j/k reading line, sentences on one screen, 👍 and the caps (2026-11-11)

The checker's j-step case reproduced with the pure function: card 66 parked at inset + 12 =
69 px, the focus on card 69 below the screen, `stepTarget` fell back to "first card whose top is
below inset + 4" and returned 66, the card already parked. Now one reading line (`STEP_PARK`, the
same constant app.js scrolls to, ±4 px slack): j never returns the card at the line or an earlier
one, k never that card (parked) or a later one. In the real browser (owner's box, 1280×800) a
second cause showed: a smooth scroll there takes longer than the 450 ms a step stayed pending, so
the next press read the half-scrolled screen and stepped behind (logged: 44 → 43). A step is now
pending until the page arrives at its scroll position (wheel, touch, click or another key end it,
2.5 s backstop). Measured after: from a focus left three cards below the screen, 4 bursts of 8 × j
= +8 each (20→28, 40→48, 60→68, 66→74), 8 × k = −8 (74→66). Regression guard: 150/150 cards at
1280 px and 375 px, scroll position only growing, layout shift 0, 0 cards removed, no horizontal
scroll.

Sentences (owner's box, 150 cards, before → after): identical hooks 16 pairs (min 4 cards apart)
→ 3 pairs, all ≥ 8 apart (`HOOK_WINDOW`); stack 2 of 3 alike → 3 different; rediscovery 4
identical → 4 different (source pair, the shared words); reserved 6 → 2 (`moment:reserved` cap,
ones with a recorded time first). A card takes the first of its hook variants not yet said in the
feed, each variant adding one recorded fact; with none left it waits HOOK_WINDOW cards or is
dropped. Seller-stated cuts now need ≥ 10 % and ≥ 10 € (the −3 % on 180 € and two cuts of 4 € and
7 € are out). 👍 cards are exempt from the caps and the daily rediscovery rotation and do not use
up a cap's places: the owner's up-voted 7 € cut stays in the feed; never twice, never with an
item already shown.

## Findings — residual defects of graph 1.5.0 (2026-11-11, graph 1.5.1)

An independent check of 1.5.0 on the owner's collection found four things. Causes and changes:

| finding | cause | change (graph 1.5.1) |
|---|---|---|
| all pairs between ads for the owner's printer feeder unit ("… Lite") and models made for it lost (1.4: 23, 1.5.0: 8, measured by title match) | the tier word was dropped from the words both items name, so only the unit's acronym was left: one word, neither a model nor a name (written in capitals, which `nameEvidence` reads as no evidence), and no second word | a tier word counts when both titles write it beside the same shared word (`tierPhrase`, title bigrams): 8 → 20. Treating short all-caps acronyms as names was not taken: "LED", "DIY", "USB" are written the same way |
| a 360-camera ad lost its tripod-adapter pair | not the same class: the ad wrote the brand split in its title ("Name 360"), the joined name only in its description, so the word was not one both items name | `joinSplitNames`: a title's "word + 2–4 digits" gains the joined word when the collection writes it as one somewhere; the word stays as well (dropping it lost iPhone pairs). Camera-brand pairs 7 → 9 |
| of the 1.4 → 1.5 lost pairs that shared 2+ words, about a third right | 117 such pairs: 23 had a tier word as the second word (the feeder unit pairs, and two chips' "Max"); 66 had one word both name and a second word named by one side only but used in passing (genericness ≥ 2.5: "silicone" beside "mold", "designer" beside "lamp", "crash" beside "fpv"); 21 shared no word both name; 7 had two named words, mostly wrong ("button + matter", "usb + power") | the tier class is fixed above. Raising the genericness bar for that second word to 4 was measured and rejected: +29 cross-source pairs, about half of them wrong ("game + played", "brick + studio", "code + website") |
| 5–6 video themes on headline clichés ("billion dollar", "changes everything", "beginner tutorial" over three tools, "operating system · interview") | between two bare headlines two words both name always corroborated each other (the owner's rule for bridges), and "tutorial" (a format word) counted as a word's shared context; one channel's habit ("… Solved …") was corroborated by the same creator | two bare headlines of one source now ask the full rule for every connection (`headlinePhrase`): a phrase needs a model, a name or a word that is not EVERYDAY (written lower case mid-sentence in the collection's prose at least as often as capitalised), or one sense besides the phrase; format and tier words never count as a word's sense; the same creator corroborates one word only when it is not everyday |

Before → after on the owner's 2,382 items (1.5.0 → 1.5.1): feeder-unit pairs 8 → 20; camera-brand
pairs 7 → 9; cross-source text/topic edges 795 → 815, pairs 560 → 573, items with a cross-source
link 423 → 431; edges 19,605 → 19,200; items with any connection 2,105 → 2,079, singletons 552 →
609 (videos on clichés); video-dominated themes (size ≥ 2, ≥ 50 % videos) 63 → 45, cliché themes
of three or more members 4–5 → 0–1 ("game theory · life" is two game-theory videos and a stray),
of two members 7 → 3; a fresh seeded 30 cross-source pairs (seed 1111) judged by eye: 2 clearly
wrong (a style word "modern", a solar word between a car-roof node and a generator video), 5
borderline — 7–23 % (< 30 %); favourite bridges #1/#2/#3; owner gate 3/3 UP bridges kept (ranks
16, 4, 8; the first was 15: a new iPhone bridge on the joined model name sits at #11). Lost real
video themes: two-word everyday phrases with no prose context ("open source", "robot dog", "green
screen", "second brain") — the cost of the cliché rule. Given up: telling those from clichés
needs a dictionary.

Bench: corpus +16 synthetic items (judged.js (21)–(23)), six golden pairs, four headline-cliché
cases (`NOT_THEMES` was one word), and the given-up pairs are now recorded in the baseline and
reported on every run: more pairs given up or fewer found again fails the bench
(`compareGivenUp`). 1.5.0 → 1.5.1 on the new corpus: golden hit 0.875 → 1, false-positive-free
0.857 → 1, headline-theme-free 0.25 → 1, hidden tags 0.375 → 0.375, catalog coverage 0.755 → 0.679
(exactly the eight cliché videos, no longer linked), cross-source share 0.110 → 0.133. On the old
90-item corpus 1.5.1 equals 1.5.0 on every metric. The timing baseline (2,349 ms) is kept; the
machine was loaded again (`--update` measured 6,007 ms).

## Findings — open tabs as a place (2026-11-23, Raum, graph 1.5.3)

The owner's first problem, before any connector: hundreds of open tabs across phones, a laptop
and a tablet. Goal for the week: which products and deals matter for Black Week. Two pieces: getting the phone's tabs in (`stashling tabs`, docs/TABS.md) and a view that
gives oversight and control (Raum, apps/explorer/README.md).

**How the tabs get off the phone.** Chrome on Android serves its tab list over the DevTools
socket once USB or Wi-Fi debugging is on: `adb forward … localabstract:chrome_devtools_remote`,
then `/json/list` — address and title of every tab, without loading or touching one. A report
of ~7,700 tabs exported this way exists; whether current Chrome still lists tabs it has not
loaded since its start is **unverified until the first real run**. Chrome sync ("tabs from other
devices") was ruled out: reported to show only about the last 50 tabs. Chrome's "Select tabs →
Share tabs" and Safari's "Copy Links" give a plain address list, which the openbrowsertabs
connector already read; they are the fallback without a cable.

**The view.** One canvas. Card detail follows the card's width on screen (`lodOf`): colour,
picture with title, a browser-tab card, then the page's own words and the evidence. Kinds are
rules over host, address, title and what the page said (`lib/tabkind.js`), each with its
evidence. Measured on the owner's 2,209-item collection in the in-app browser: 2–10 ms a frame,
one 94 ms frame on entering "Details" from measuring text — now spread over frames (36 new
texts a frame), worst frame after 21 ms. A shared website alone is no thread (every deal on one
portal has it).

**Graph 1.5.3.** On invented tabs, "Black Friday" in three unrelated titles made one theme;
how a page sells (black, friday, deal, angebot, bestpreis, statt, rabatt …) is now a weak term.
Owner's collection: cross-source 821 → 819, the three 👍 bridges kept (ranks 15, 3, 8), bench
without regression. Expect more of this kind once real tabs are in: shop names, "kaufen",
"Test" — tune on the real data, not ahead of it.

**Open for the owner.** Whether `stashling tabs --enrich` may fetch the pages at all (it is off
by default; it never touches MakerWorld, idealo or Kleinanzeigen); whether the Raum should one
day close ✓ tabs on the phone itself (the DevTools socket can, `/json/close/<id>` — a write to
the owner's phone, not built).

## Still unknown — recon batch 2 did not run

Three tracks were scoped and lost to the session limit. They should run before phase 7 or 8:

- ~~**openbrowsertabs**~~ — answered above (phase 7 findings).
- **makerworld-suite gap analysis** — what the original scraper captures that the ported
  connector does not, the thumbnail sidecar format, and which of catalogue-app's algorithms
  become plugins.
- ~~**Self-hosted-hub evidence**~~ — answered above.
