# Handover — updated 2026-12-05

For the next coding agent. Read this, then [`WORKLOG.md`](./WORKLOG.md), then start. Starting
in a cloud session: §7 first.

This file is a **snapshot**, and snapshots rot. Every claim below that can go stale comes with
the command that re-checks it. Run §2 before you trust §1.

---

## 0. Newest first: the `second-brain` PR (2026-12-05)

- **PR #2 is merged** (`origin/main` = `70d1130`). §1's first table below is the 2026-11-02
  snapshot and says otherwise; trust `git log origin/main`.
- **`collect-m720q` + `second-brain` went to GitHub as ONE squashed commit** on branch
  `second-brain-squash`, PR against `main` — the owner's decision on 2026-12-05. Reason: the
  local history carries near-copies of the owner's real data that later commits removed
  (`8206020`: 15 snippets of real ad texts; `d065cb1`/`dbd8da9`: seller postcodes and an ad id).
  The squashed tree was scanned with `stashling-local/scratch/leakcheck-fuzzy.mjs` (tree mode);
  its only strong hits are one example video title that has been public on `main` since v0.1.0.
- **The local branch `second-brain` keeps the full history** (49 commits over `origin/main`, the
  commit messages explain each step). It is never pushed. After the PR merges, continue from
  `main`; to look up why a line exists, `git log -S` on the local `second-brain`.
- At the time of the PR: 778 tests pass, `npm run vision` 135/153 offline-provable criteria,
  `sync:check` and `check-extension` OK. `npm run bench`'s timing check fails on the owner's
  loaded laptop for every graph version since 1.4 (quality metrics hold) — re-run it on CI.
- **Open PRs #3 (Node 26) and #4 (fold `actually-watch-later`) come from other sessions** and
  were cut from older states; expect conflicts with this one in `CHANGELOG.md`, `docs/`, and
  the YouTube connector. Merge order is the owner's call.
- What the squash contains, newest first, is in [`CHANGELOG.md`](../CHANGELOG.md) under
  "Unreleased — second-brain": Stashling TV and its Fire TV wrapper (§1d), open tabs from a
  phone and the "Raum" view, the For-You feed, graph 1.3–1.5.3, Kleinanzeigen market + specs,
  live `stashling collect`, the idealo ADR-0009 (proposed), the Mini PC rollout plan.

**Deferred by the owner on 2026-12-05, not started — pick up only when the owner asks:**

1. **Fire TV device management.** How the owner gets builds onto the stick: wireless debugging
   (`adb connect`) is the owner's preferred route for now; Obtainium-from-GitHub-Releases and a
   release workflow were discussed, not built (needs a signing key as a GitHub secret, set by
   the owner). A self-hosted runner on the box was advised against (public repo).
2. **Fire TV home-screen adverts that autoplay at boot** (Amazon's own launcher, not YouTube).
   The owner expects solutions exist; nothing was researched yet.

---

## 1. State at the time of writing (2026-11-02 snapshot; §0 is newer)

### `main` is in sync with GitHub; the edge-linux work waits in PR #2

| | |
|---|---|
| `main` | `e1f1cec`, equal to `origin/main`, CI green on Node 20.x and 22.x |
| Open PR | **[#2](https://github.com/krausstt/stashling/pull/2)** `edge-linux-provisioning` — CI green on both Node versions, **including the first-ever `shellcheck` run**; mergeable. **Waiting for the owner to merge** (an automated merge was refused as "merge without review", correctly) |
| Stacked on it | branch **`collect-m720q`** — PR #2 plus 7 commits and a merge of `main`. **Local only, not pushed.** The Kleinanzeigen connector (parity-proven), the `detail-fetch` host, price history + thumbnails on the box, `apps/explorer`, and the M720q test-run setup. See §1b |
| Stacked on that | branch **`second-brain`** — `collect-m720q` plus the openbrowsertabs connector, the knowledge graph and the vision/SDLC infrastructure. **Local only, not pushed.** See §1c |
| Tests | **197** on `main`; **207** with PR #2; **317** on `collect-m720q`; **484** on `second-brain` |
| ADR-0007 | **accepted** by the owner, 2026-10-30 — phase 2 is done |
| ADR-0008 | **proposed** — the knowledge graph is a derived layer; four open questions for the owner |
| ADR-0009 | **proposed** — a new-price reference from the owner's own idealo Merkzettel; docs only, no code until the owner signs in and a counts-only probe has run; seven open questions ([research](./research/2026-11-idealo-price-reference.md)) |

**Until PR #2 is merged, `main` does not contain the provisioning scripts, `GUIDE.md`, or the
three driver fixes below.** Anyone installing a box from `main` before then gets a driver that
fails most sweeps. Merge first, or clone the branch. For the owner's test run, use
`collect-m720q` — it contains everything in PR #2.

### §1b. Branch `collect-m720q` (2026-10-30)

Built for the owner's test run on the M720q: MakerWorld likes collected automatically, a
Kleinanzeigen Merkliste watchdog, price levels for things to sell, and a browsing app.

| Commit | What | How it was proven |
|---|---|---|
| `d065cb1` | Kleinanzeigen connector: grosse-kleinanzeigen's `parse.js` ported onto `_shared/dom.js` | the original (in jsdom) and the port run over 3 synthetic + 3 **real** pages (local only): **334 rows, 0 field differences** |
| `d14f08f` | `detail-fetch` host in the extension (MakerWorld enrichment, Kleinanzeigen status checks) | 16 tests, one per row of its decision table |
| `76c499c` | after each sweep: enrich, slim export, change log (the price history), thumbnail cache | history and thumbnail tests, including the SSRF guard |
| `b614b1e` | `apps/explorer` — reads only the export: watchdog, sell-side price level, catalogue | model + server tests; looked at in the browser pane on synthetic demo data |
| `07e3009` | bootstrap, doctor and GUIDE §4a/§4b for the test run; the explorer's unit | `bash -n` and the unit rendered under real bash (WSL); shellcheck runs in CI only |
| `db5d673` | WORKLOG: phases 5/6, evidence for the open decisions (none decided), hub recon answered | — |

Defects found on the way, all fixed in those commits: MakerWorld's capture scope counted 0 rows
(every unattended MakerWorld sweep would have failed); the row gate checked rendered rows, not
parsed items (a changed remove button would have read as an empty Merkliste); a MakerWorld card
re-scrape would have wiped every enrichment; the example config's "disabled" MakerWorld target
was in fact enabled with a placeholder URL.

**Not verified by anything here:** the whole flow on real hardware; Kleinanzeigen's login
redirect path (assumed to contain `einloggen`); the detail parser against a real *deleted* ad
page (none was saved); that a service-worker `fetch` carries the Kleinanzeigen session (it does
for MakerWorld — makerworld-suite shipped exactly that).

### §1c. Branch `second-brain` (2026-10-30)

A consumption second brain: everything collected, connected across sources, with a reason for
each connection. WORKLOG "Findings — phase 7" has the why; [ADR-0008](./decisions/0008-knowledge-graph-is-a-derived-layer.md)
the design.

| Commit | What | How it was proven |
|---|---|---|
| `0594023` | openbrowsertabs connector; connector-declared identity (`canonicalize`); the URL parity table | openbrowsertabs' 14 Kotlin vectors verbatim; end-to-end import through the worker |
| `5ed1c05` | `packages/graph`: typed edges with evidence, relate/cluster/triage/decay/MMR at openbrowsertabs parity, discovery, bench with baseline | 33 graph tests; golden pairs 7/7 found, 0/5 false; fixed two identity bugs it exposed |
| `97372dd` | the graph on the box (sidecar after every sweep) and in the explorer (Entdecken, Verbindungen) | graphstep tests; looked at in the browser pane on demo data |
| `a1708db` | vision registry + scorecard, SDLC, CI (vision and bench job, Node 20–26, weekly), ADR-0008, the `blockedUrlPatterns` fix | `npm run vision`: 86/104 offline-provable criteria proven (7 partial), 0 broken; bench: no regression |

| `aebbd94` | scrub of real search traces from code and fixtures (history still carries them, §7) | `git grep` on the tree |
| `44ec2f6` | the 27 findings of the adversarial review, fixed | a failing test per code defect; 424 tests |
| `c1a5b5e` | `stashling migrate` for the old tools' exports; YouTube views 0% → 100% on the real page | verified on the owner's real exports, locally; 484 tests |

**Not verified by anything here:** the graph's precision beyond a sampled read of the real
collection (WORKLOG 2026-11-02 has what it gets wrong); openbrowsertabs' real export against the synthetic one (the fixture follows
`Exporter.kt`, schema 7, but no real export was read); the explorer's new view on a phone.

### §1d. Stashling TV (2026-11-14, on `second-brain`)

Watch Later as linear television: channels built from graph themes, creators and video length,
each playing in a fixed daily order against the wall clock; the neighbouring channels are cued
before a zap. Two new directories, nothing else touched:

| Where | What | How far it is proven |
|---|---|---|
| `apps/tv/` | `server.mjs` (its own tiny server; serves only `/data/channels.json` — id, title, creator, length per video), `public/lib/channels.js` (the pure schedule), `public/tv.js` (players, banner, guide, remote) | 9 tests; run in a desktop browser on the owner's 661 videos → 45 channels; two measured zaps: 1.1 s and 1.8 s |
| `hosts/firetv/` | A WebView wrapper for a Fire TV stick (one Java file) and `build.mjs`, which builds and signs the APK with the SDK's own tools — no Gradle | Builds, signs, verifies. **Never installed on a device.** |

Start with [apps/tv/README.md](../apps/tv/README.md); the stick's first-run checklist is in
[hosts/firetv/README.md](../hosts/firetv/README.md). Things a successor should know before
touching it:

- **The player is driven by `postMessage`, not by YouTube's `iframe_api` script** — that keeps
  the CSP at `script-src 'self'`, and it is an undocumented protocol. If embeds stop answering,
  that is the first suspect; the README says what to change.
- **It lives in this repository on purpose** (the owner asked whether it deserves its own): it
  reads the box's export and the graph sidecar, shares the server pattern with the explorer, and
  is two directories that import nothing from `packages/`. Splitting it out later is a `git
  subtree split` of `apps/tv` and `hosts/firetv`; nothing else depends on them.
- **Adverts are an owner decision** (vision `tv-adverts`). A Pi-hole cannot remove YouTube's
  video adverts, and Stashling does not strip them from the player.
- **A Raspberry Pi Zero is a server for it, not a player.** `--export` writes a static copy any
  file server can serve.
- Not wired into `hosts/edge-linux/bootstrap.sh`; `hosts/edge-linux/extras/stashling-tv.service`
  is a hardened unit to install by hand.
- A test browser whose window is hidden stalls YouTube in "buffering". Measure with it visible.
- **Live sync and likes (added the same week):** `stashling collect --every N` follows Watch
  Later in the Stashling Chrome; `server.mjs --items <that file>` (or `--data` on the box) serves
  it; the page polls a stamp. The TV server now has ONE write: `POST /api/like` (same-origin,
  JSON ≤ 1 KB, known video), appended to `<state>/likes.jsonl`. Likes are Stashling-only;
  putting them on YouTube is vision `tv-like-on-youtube` (owner decision). The owner's Pi is a
  Zero W v1.1 (ARMv6, no official Node): static copy only there.

### `hosts/edge-linux/` — what it is and how far it is proven

It turns an always-on Ubuntu 24.04 mini PC into an edge collector: one Chrome on a virtual VNC
display, logged in **by hand** once, driven over CDP by a systemd timer, with a nightly export.
Written for the owner's **Lenovo M720q**. Start at [`hosts/edge-linux/GUIDE.md`](../hosts/edge-linux/GUIDE.md).

Reviewing it line by line (2026-10-30) found three defects in the driver, all fixed in PR #2,
each a failure that would have looked like success or like a quiet day:

1. **A sleeping service worker read as "extension not loaded."** An MV3 worker dies after ~30 s
   idle, so between half-hourly sweeps it has no DevTools target — the only place the driver
   looked. Now the id is derived from the install path and verified against `chrome.runtime.id`.
2. **A killed sweep left its lock forever**, and every later tick exited 0 "already running".
   Stale locks are now reclaimed.
3. **A load-event race** could time out pages that loaded fine.

| Check | Result |
|---|---|
| `shellcheck --severity=warning` | **clean** (CI, PR #2) |
| `bash -n` | passes — under real Linux bash (WSL), not only CI |
| Exec bit / LF in the git index | `100755` / LF on all three scripts |
| Generated systemd lines | rendered and checked; literal `$` uses systemd's `$$` |
| Download URLs it depends on | Node 22.23.4 tarball + checksums, Chrome amd64 `.deb`: all live, checked 2026-10-30 |
| **Run end to end on real hardware** | **never.** The owner's first install on the M720q is that test |

Unverified by anything here, and worth knowing: the extension-id derivation follows Chromium's
documented unpacked-id scheme and is unit-tested against a SHA-256 vector, but its agreement
with a real Chrome is checked only at runtime — by `collect.mjs --check-extension`, which
`doctor.sh` calls. If they ever disagree, `extensionId` in the config overrides it. Several
Chrome-version claims in the script comments (e.g. the release cadence "since Chrome 153") are
the original author's and were not re-verified.

### The second repository: `krausstt/actually-watch-later`

Private, local at `C:\Users\TobiasKrauss\ClaudeCode\actually-watch-later`. Its README now carries
a banner saying it is being folded into Stashling (`0ba0d09`, pushed).

**Do not develop it.** It was diffed against this repo's YouTube connector across all 14 shared
row fields on all 20 fixture rows: **zero differences** — it is the same parser, not a second
one. The agreed direction is to fold its remaining advantages into Stashling and then archive it
(WORKLOG, "YouTube"). Its old plan — "helping you decide what to watch" — is superseded.

Already folded in: the depth-counting chunker and the digit-anchored number parse (`b0639a3`).
Still to fold — see §3, item 3.

Its `eval_assets/` folder holds the real 12.7 MB Watch Later capture, gitignored. It is the only
real page for re-measuring YouTube coverage. Do not delete that folder when archiving the repo.

---

## 2. Verify the state yourself

From the repository root. Everything here installs nothing.

```bash
git fetch origin && git status -sb          # ahead by N? anything staged?
git log --oneline origin/main..main         # the unpushed commits
gh pr list                                  # is PR #2 still open?
npm run check                               # everything below in one go — what CI runs
node --test                                 # expect 197 on main, 207 once PR #2 is merged
node scripts/sync-extension.mjs --check     # vendored copies match packages/
node scripts/check-extension.mjs            # manifest, imports, permissions, facet coverage
node scripts/fixtures.mjs                   # fixture checksums
git ls-files --eol -- 'hosts/*.sh'          # must say i/lf
```

If any number differs from §1, §1 is stale — trust the command, then fix this file.

---

## 3. What to do next, in order

### 1 · PR #2 gets merged — by the owner

Green and mergeable. Do not merge it yourself; ask. Until it lands, see the warning in §1.

### 1b · `collect-m720q` gets pushed and reviewed — with the owner

Push only when the owner says so; then open it against `main` once #2 has merged. It also bears on
`grosse-kleinanzeigen`: that repo's AGENTS.md plans to vendor a pinned copy of this parser back
so markup fixes happen once. Not done — the owner's call.

### 1c · `second-brain` — with the owner

Push only when the owner says so, after `collect-m720q`. Before ADR-0008 can be accepted the
owner answers its four questions, and WORKLOG open decision 8 (can an imported row outrank the
local human). The scorecard (`npm run vision`) lists every `open` and `oracle` criterion — that
list *is* the backlog for the plugin layer, in no particular order; pick by what the owner uses.

### 2 · The first real install on the M720q — with the owner

Nothing in `hosts/edge-linux/` has run on hardware. Walk [`GUIDE.md`](../hosts/edge-linux/GUIDE.md)
with the owner and treat every `doctor.sh` FAIL or WARN as a finding: fix the script or the guide,
not just the box. The things most likely to surface first: the Chrome sandbox under Ubuntu
24.04's AppArmor user-namespace restriction (doctor reports it; **never** answer it with
`--no-sandbox`), and whether `--check-extension` agrees with the id `chrome://extensions` shows.

### 3 · Phase 3: finish folding `actually-watch-later` in, then archive it

Four items remain (WORKLOG has the reasoning for each):

- **Disappearance sweep, gated on scrape completeness.** Nothing in Stashling ever writes
  `membership: 'unlisted'`. AWL has the writer and the rule that matters: an *incomplete*
  scrape marks nothing as gone. Port the rule and its tests, not the code shape — AWL's
  collection model is a flat map that cannot express per-list membership.
- **Coverage in the popup after every scrape.** Stashling's coverage engine is better but
  CLI-only, so the alarm never reaches the person scraping.
- **Fixture rows that make the fallbacks decide.** 16 of 17 fallback selector candidates never
  decide in either repo — the ordered selector table is an untested promise. AWL's row where
  only `badge-shape[aria-label]` carries the duration is the template.
- **Rows-only capture** (strip `<svg>`/`<style>` in-page, ship rows not the 12.7 MB document).
  **Blocked** on open decision 6 below.

Then archive AWL on GitHub — after confirming with the user, and after moving `eval_assets/`
somewhere it survives.

### 4 · Phase 4: the six open contract decisions, as one bump

Listed in WORKLOG, "Open decisions". They interact, so decide them together and ship one
contract version, following the checklist in [`VERSIONS.md`](./VERSIONS.md). They need the
user — they are product decisions, not implementation details.

### 5 · Small, safe, worth doing alongside

Stale claims (all give an old test count): `README.md` line ~30 (`74 tests`), `BLOG.md` line
~259 (`151 tests`), `CONTRIBUTING.md` line ~20 (`151 tests`), `WORKLOG.md` phase-0 row
(`168 tests`). `VERSIONS.md` "last verified" dates are 2026-09-07 — move them only after actually
re-running the suite.

CI maintenance from PR #2's annotations is **done on `second-brain`**: `checkout`/`setup-node`
v7, `runs-on: ubuntu-24.04`, Node 20/22/24/26, a weekly scheduled run. Still the owner's call:
Node 20 reached end of life on 2026-04-30 but stays in the matrix because `engines` declares
`>=20.6.0`; raising the floor is a decision, not a CI edit.

---

## 4. Decisions that are made — do not reopen without the user

| Decision | Where |
|---|---|
| The name is **Stashling**, not Trove. The local folder is called `Trove`; leave it | ADR-0001 |
| Licence **MPL-2.0** | ADR-0001 |
| Connectors are bundled and statically imported, never fetched | ADR-0002 |
| Derived values are source-tagged rows resolved by precedence | ADR-0003 |
| The rendered DOM is primary; embedded JSON is opt-in | ADR-0004 |
| Host permissions are optional, requested inside a click | ADR-0005 |
| Zero dependencies, no build step | ADR-0006 |
| The core is never a container; an optional hub may be; the edge is the only acquirer | ADR-0007 — accepted 2026-10-30 |

Not yet made: [ADR-0008](./decisions/0008-knowledge-graph-is-a-derived-layer.md) (the graph is
a derived layer) is **proposed**, with four questions only the owner can answer.
[ADR-0009](./decisions/0009-price-reference-connector.md) (idealo new-price reference) is
**proposed**, with seven.

---

## 5. Traps — each of these has already cost time

**Data**

- **Real saved pages never enter any repository, private or not.** They are viewing and
  shopping history, and git history outlives the decision to keep a repo private. `fixtures/`
  is synthetic; coverage against real pages is a local command.
- **A false tombstone is worse than a missed one.** No guessed localisations of
  `[Deleted video]`; no "missing" marks from an incomplete scrape. Inventing a disappearance is
  the exact failure this project exists to prevent.
- **The `user` zone is human-owned.** Never rebuild it from a list of known keys — MakerWorld
  did, and silently deleted user data on every re-scrape until it was caught.

**This machine (Windows 11, PowerShell 5.1)**

- **Git has no global identity here.** It auto-derives the user's *work* email into commits.
  This repo is configured `--local` to `krausstt <37511227+krausstt@users.noreply.github.com>`;
  any new clone or repo needs the same before its first commit.
- **PowerShell 5.1 mangles double quotes inside arguments to native programs.** A multi-line
  `git commit -m` containing `"` gets split into pathspecs. Write the message to a file and use
  `git commit -F <file>`.
- **`Set-Content -Encoding utf8` writes a byte-order mark** on PowerShell 5.1. Used for a
  commit-message file, the BOM becomes an invisible first character of the commit subject. Use
  `[IO.File]::WriteAllText(path, text, (New-Object System.Text.UTF8Encoding($false)))`, or
  write the file with the editor tool.
- **`Get-Content … | Out-String` re-joins lines with `\r\n`**, so it reports CRLF in files that
  are pure LF. Ask git instead: `git ls-files --eol`.
- **`node --test test/` (trailing slash, no glob) tries to `require` a module named `test`.**
  Use `node --test test/*.test.js`. The root `node --test` hides this, which is how it shipped
  once already.
- The Bash tool has intermittently failed with `EPERM` on spawn; PowerShell works.
  `wsl.exe -e bash -n <script>` checks shell syntax under real bash; there is no shellcheck.
- **Node's `fetch` silently drops a custom `Host` header** (a forbidden header). Test a
  Host-header guard with `node:http`, as `apps/explorer/test/server.test.mjs` does.
- **`node --test <directory>` on Windows** reports the directory itself as one failed test.
  Pass the files.

**The tooling in this repo**

- **`scripts/fixtures.mjs --update` only fills `null` entries.** A changed fixture is a
  mismatch on purpose; set its `bytes` and `sha256` to `null` in `MANIFEST.json` to re-record
  it, so a re-record is always a visible decision.
- **A `run:` step without `shell:` runs as `bash -e`, without `pipefail`.** `node … | tee`
  then exits with tee's status and hides a failure. The bench step sets `set -eo pipefail`.
- **`\b` treats `-` as a word boundary.** `/login\b` matched the saved search
  `/s-10115/login-tisch/k0`. URL path patterns match whole segments (`(?=[/?#.]|$)`).
- **Vision tags live in test names**, and the scorecard reads them from the runner's output, so a
  tag in a comment counts for nothing. When tagging from an older `file:line` list, recompute
  the lines first: one added import line once shifted every tag in a file onto the wrong test.

**The extension**

- **Dynamic `import()` does not work in an MV3 service worker.** It fails at runtime only, in
  the hardest place to observe. `check-extension.mjs` guards it.
- **`permissions.request()` only resolves inside a user gesture** — never from the worker, and
  never from CDP automation.
- **`runtime.sendMessage` never reaches the sender's own frame**, so a worker cannot message
  itself. The edge driver opens an extension page and sends from there for this reason.
- **A background tab under-collects silently.** Virtualised lists render through
  IntersectionObserver, which does not fire in inactive tabs; the scroll stops growing and the
  capture reports success at a fraction of the list. That is what `minRows` is for.

---

## 6. Where everything is

| What | Where |
|---|---|
| This repo | `C:\Users\TobiasKrauss\ClaudeCode\Trove` → `github.com/krausstt/stashling` (public) |
| Resume point and phase table | [`docs/WORKLOG.md`](./WORKLOG.md) |
| The contract | [`docs/ITEM-CONTRACT.md`](./ITEM-CONTRACT.md), [`docs/VERSIONS.md`](./VERSIONS.md) |
| Writing a connector | [`docs/CONNECTOR-GUIDE.md`](./CONNECTOR-GUIDE.md) |
| Fixture rules | [`docs/FIXTURES.md`](./FIXTURES.md) |
| AWL | `C:\Users\TobiasKrauss\ClaudeCode\actually-watch-later` → `krausstt/actually-watch-later` (private, to be archived) |
| Real YouTube capture | `actually-watch-later\eval_assets\` (gitignored, local only) |
| Source tools being unified | `krausstt/makerworld-suite`, `krausstt/grosse-kleinanzeigen`, `krausstt/openbrowsertabs` |
| What every module promises | [`docs/vision.json`](./vision.json), explained in [`docs/VISION.md`](./VISION.md); `npm run vision` |
| How a change goes round | [`docs/SDLC.md`](./SDLC.md) |
| The second-brain recon (openbrowsertabs design, prior art) | [`docs/research/2026-10-second-brain-recon.md`](./research/2026-10-second-brain-recon.md) |

---

## 7. Moving this work to a cloud session

Everything a new session needs is meant to be in this repository. What follows is what is
*not*, and what to do about it.

**1. The branches must be on GitHub first.** `collect-m720q` and `second-brain` exist only on
the owner's machine; a cloud session clones from GitHub and sees `main`. Pushing is the owner's
decision (CLAUDE.md). The natural order: PR #2 merged → `collect-m720q` pushed and opened as a PR
→ `second-brain` pushed on top.

**2. Before the first push — a scrub the owner must decide on.** Commits on those two branches
(from `d065cb1` on) carried traces of the owner's real data: a real Kleinanzeigen search term,
a postcode and location id from the owner's real search in example URLs and fixtures, and a
real saved page's file name in `fixtures/kleinanzeigen/MANIFEST.json`. The tree was scrubbed to
synthetic Berlin values (`10115`, `l3331`, `retro-kappe`) in the commit titled "Scrub real
search traces", but **the older commits still contain them** — the `-` lines of that commit
show exactly which values. `main` does not (checked with `git grep` on `main`). Either rewrite
the unpushed branches before pushing (they have never been public, so nothing else breaks), or
accept that the history carries them. This file deliberately does not repeat the values. A second pass on 2026-11-02, with the real exports in hand, found more of the same in the Kleinanzeigen fixtures and tests ported in `d065cb1`: ten sellers' postcodes and places from the owner's Merkliste and one real ad id. Scrubbed in the commit titled "Scrub seller postcodes"; the same history caveat applies. `fixtures/makerworld/detail.fixture.html` carried one real profile id since v0.1.0 — that one IS on public `main` (scrubbed in `c1a5b5e`).

**3. Setting up a session.** Nothing to install: Node 22 or newer (CI runs 20, 22, 24 and 26),
then `npm run check` and `npm run vision`. On Linux the PowerShell traps in §5 do not apply; bash
works and `shellcheck` can run locally. Set the git identity before the first commit, because the
default would be whatever the environment provides:

```bash
git config --local user.name krausstt
git config --local user.email 37511227+krausstt@users.noreply.github.com
```

**4. The sibling repositories.** Clone them next to this one when a task needs them as oracles;
nothing in this repository imports them.

| Repo | Visibility | Needed for |
|---|---|---|
| `krausstt/openbrowsertabs` | public | the second-brain design and its Kotlin tests (`obt-*` criteria) |
| `krausstt/grosse-kleinanzeigen` | private — needs `gh auth` | `gk-*` oracles, its own tests, the parity harness |
| `krausstt/makerworld-suite` | private | `mws-*` criteria, the catalogue/today-app algorithms |
| `krausstt/actually-watch-later` | private, to be archived | the phase-3 items in §3 |

**5. What never reaches the cloud.** The owner's real saved pages (Kleinanzeigen Merkliste and
searches, the 12.7 MB Watch Later capture), the M720q, and the logged-in Chrome. Every `field`
criterion in `vision.json` and every real-page parity check is therefore local work. The
Kleinanzeigen parity check, for whoever runs it locally: run grosse-kleinanzeigen's original
`parse.js` in jsdom through its own `tests/helpers.mjs` (`loadKAC`, `docOf`), run this repo's
`parseList` on the same file, and diff the eleven fields the original produces, per ad id. Run
it from the grosse-kleinanzeigen checkout, where jsdom is installed, with
`node --experimental-require-module`. Last result: 334 rows, 0 differences (2026-10-30). The
script names real files, so it lives outside every repository.

**5b. The owner's real data, and how it is used (local only).** The first real exports arrived
on 2026-11-02 — a grosse-kleinanzeigen export, a makerworld-suite likes export and thumbnail
bundle, and a saved Watch Later page. They live in `C:\Users\TobiasKrauss\ClaudeCode\stashling-local\`
on the owner's PC, never in a repository:

| Folder | What |
|---|---|
| `inbox/<date>/` | the exports exactly as downloaded |
| `work/` | each source as interchange (`stashling migrate`, `stashling parse`) and the merged `store.jsonl` (`stashling import --into`) |
| `box/` | the box's data layout: `exports/latest.jsonl` (slim), `history/events-*.jsonl`, `thumbs/`, `graph/graph.json` — the explorer runs on it with `--data` |
| `scratch/` | local-only helper scripts (they name real files): `build-box.mjs` writes the slim export and builds the graph with `hosts/edge-linux/driver/graphstep.mjs`; `sample-graph.mjs` prints connections with their reasons for judging precision by eye; `leakcheck-diff.mjs` searches a pending diff for ~11,000 distinctive real values before a commit |

The commands, in order: `stashling migrate <export> --out work/<s>.jsonl --events box/history`
(and `--thumbs box/thumbs` for the bundle), `stashling parse <Watch later.html> --connector
youtube --url https://www.youtube.com/playlist?list=WL --jsonl work/youtube-watch-later.jsonl`,
`stashling import work/<s>.jsonl --into work/store.jsonl` for each, then `node scratch/build-box.mjs
<repo> work/store.jsonl box`, then `node apps/explorer/server.mjs --data box`. Result on
2026-11-02: 2,317 items (521 Kleinanzeigen, 1,160 MakerWorld, 636 YouTube), the graph in ~3 s.

**Future data does not arrive like this** — it comes from the box's sweeps. The migration is the
one-time bridge: import `work/*.jsonl` once into the box's extension store (collection page →
Import, in the VNC Chrome), and copy `box/history/` and `box/thumbs/` into `/var/lib/stashling/`.
Not yet solved, and the owner should decide before doing it: the box's change-log state
(`history/state.json`) is not seeded by the migration, so the first sweep logs every migrated
item as `new` once more; and seeding list baselines from the export would be wrong, because
neither old tool recorded a single complete capture. A `--seed-state` for the box is the clean
fix.

**5c. Live collection from a laptop (2026-11-04).** `stashling collect <url>` drives a real
Chrome on Stashling's own profile (`%LOCALAPPDATA%\stashling\chrome-profile`); sign in once per
site with `stashling collect --login <urls…>` (a plain window, no DevTools — Google refuses
sign-in in a remote-controlled browser), close it, then `collect` is signed in. Verified so far
only that a signed-out profile is detected and nothing is collected; the first signed-in run
on YouTube, the Merkliste and MakerWorld Likes is the owner's next step. In a cloud session
there is no Chrome with the owner's logins: `collect` is a local tool.
**6. What used to live outside the repository and where it is now.** The recon that shaped the
second brain → [`docs/research/`](./research/). The agent's own notes → this file, WORKLOG and
CLAUDE.md. The review discipline (an adversarial reviewer per area, then a skeptic that tries to
refute each finding) → [`docs/SDLC.md`](./SDLC.md).

*Written by a coding agent on 2026-10-27, updated 2026-10-30; every number in §1 was measured on
the day it was written, with the commands in §2. Sources: `git log`, `git status`, `git ls-files`,
`node --test`, the three `scripts/` checks, GitHub Actions run 41078970344 (PR #2) and the latest
`main` run, `gh pr view 2`, HEAD requests to nodejs.org and dl.google.com, `docs/WORKLOG.md`,
`docs/decisions/0007-*.md`, and a line-by-line read of everything in `hosts/edge-linux/`.*
