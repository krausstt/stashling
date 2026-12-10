# Rolling out the Mini PC — from a watched VNC session to an unwatched box

The owner's question (2026-11-04): test the Mini PC with a VNC viewer and a regular Chrome
window, then move gradually to something more unsupervised — knowing this is a duct-taped,
agent-built browser-extension system, not an API or a production crawler, and that the owner
will always jump into a Tailscale VNC session when human hands are needed, with a self-healing,
autonomous process as the goal.

**Short answer.** Yes: VNC plus a regular, visible Chrome is the right start — and it is also the
right end state. What changes from stage to stage is *who triggers a run and who watches it*,
not the browser. "Unsupervised" here means **a visible Chrome on a virtual display that nobody
is looking at**, never headless. The box drives that Chrome over CDP; the evidence from
2026-11-04 says the sites split into two classes on exactly that point, so the plan has one
track for sources that tolerate a CDP-driven browser and none for those that do not, until the
owner chooses one of three options (§5).

How the box works today is in [`hosts/edge-linux/GUIDE.md`](../hosts/edge-linux/GUIDE.md):
`stashling-collect.timer` → `driver/collect.mjs` → CDP on `127.0.0.1:9222` → the extension page
`ui/collection.html` → `sw.js collect`, in one Chrome on Xtigervnc `:1` (1920×2400), logged in
by hand. Every claim below is marked **measured** (seen, with where), **in the code** (read in
this repository), or **expected** (reasoned, not seen).

---

## 1. What is known before the first install

| Claim | Kind |
|---|---|
| The box stack has **never run end to end on real hardware** | measured — HANDOVER §1 ("never"); the first install is the test |
| The box Chrome always has a debugging port (`--remote-debugging-port=9222`) | in the code — `bootstrap.sh`, `stashling-chrome.service` |
| YouTube Watch Later: 653 rows; Kleinanzeigen Merkliste: 186 rows, read through a **CDP-driven** Chrome | measured 2026-11-04, with `stashling collect` (same driving mechanism as the box: Stashling profile, debugging port, CDP), **not on the box** |
| MakerWorld's Cloudflare challenged that CDP-driven Chrome after a few page opens | measured 2026-11-04, one session |
| The same Stashling profile **without** a debugging port opened the owner's MakerWorld Likes fine | measured 2026-11-04, once (`collect --login` mode, `packages/cli/src/cmd-collect.js:16-18,63`) |
| The owner's ordinary Chrome always passes MakerWorld | owner's report |
| The debugging port / CDP attachment is *the* trigger | **inferred, not isolated** — the CDP run also opened several pages quickly |
| Google may refuse to sign in a remote-controlled browser | in the code (comment, `cmd-collect.js:16-18`); not measured on the box |
| A Cloudflare challenge usually renders **at the requested URL**, so `blockedUrlPatterns` (URL-only, `collect.mjs:72`) would not see it; it would surface as `truncated` or `parsed-short` | expected; how the 2026-11-04 challenge surfaced in the CLI was not recorded |
| No unit has `OnFailure=`; nothing notifies anyone today | in the code — the word appears only in a comment (`collect.mjs:902`) |
| The example config enables `enrich: makerworld` (20 background detail fetches per sweep) even though the MakerWorld target ships disabled | in the code — `stashling.example.json` `enrich` |

## 2. Why not headless

Headless is not the goal, for four reasons:

1. **It is a second deviation from an ordinary browser.** Headless Chrome differs from a headed
   one in ways sites are widely reported to check (user-agent token, absent display and GPU
   characteristics). The box already carries one deviation (CDP) that one site measurably
   challenged; adding a second can only make that worse. *Expected*, not measured here.
2. **The human path needs a screen.** Signing in, 2FA, a challenge, the host-permission grant
   (`chrome.permissions.request()` needs a real user gesture, GUIDE §3) and Developer mode all
   happen in the window over VNC. A headless Chrome has no window to hand over.
3. **The silent-truncation failure is about visibility.** Virtualised lists render rows through
   IntersectionObserver, which does not fire in inactive tabs (`collect.mjs:21-27`). A real
   window on a real (virtual) X display, with the collection tab active, is what the whole
   `minRows` design is calibrated on.
4. **No part of this tries to evade detection.** Headless would buy no capability the box lacks —
   the display costs one Xtigervnc process — and it would remove the owner's way in.

So: **unsupervised = Xtigervnc `:1` + openbox + a normal Chrome window, unwatched.** The same
window the owner opens over VNC at any time.

## 3. Reaching the box over Tailscale

Keep VNC bound to localhost (GUIDE §4c: VncAuth uses only 8 characters, is not rate-limited, and
adding TLS to TigerVNC is what makes it listen everywhere). Tunnel over the tailnet instead:

```bash
ssh -N -L 5901:127.0.0.1:5901 -L 8740:127.0.0.1:8740 you@<box's tailnet name>
```

then a VNC viewer at `localhost:1` and the explorer at `http://localhost:8740`. On a phone, a
VNC app with built-in SSH tunnelling does the same. A one-tap link from a push message (§4,
Stage 2) needs a web VNC — noVNC behind Tailscale's tailnet-only HTTPS (`tailscale serve`) is the
candidate; **verify against current Tailscale and noVNC docs before relying on it** (expected,
not tried). ArchiveBox ships the same noVNC-for-a-human pattern (WORKLOG, prior-art track).

## 4. The stages

Each stage applies **per source**. A source can be in Stage 2 while another is still in Stage 0.
A challenge on any source sends that source back to Stage 0 — never forward by retrying.

### Stage 0 — supervised: the owner at the screen, sources run one by one by hand

**Entry.** Ubuntu Server 24.04 installed, disk encryption chosen (GUIDE §5), `bootstrap.sh` run,
`doctor.sh` green except the expected "timers not enabled" and `minRows: 1` warnings. In
`/etc/stashling/stashling.json`: every target `enabled: false` except the one being tried;
`enrich` emptied (`[]`) until each connector's own sweep is proven.

**Steps.**
1. **Sign in without the debugging port** (Google may refuse a remote-controlled browser; the
   CLI does the same, `cmd-collect.js:16-18`). Over VNC, from a shell on the box:
   ```bash
   sudo systemctl stop stashling-chrome
   sudo -u stashling env DISPLAY=:1 /opt/google/chrome/chrome \
        --user-data-dir=/var/lib/stashling/chrome-profile --password-store=basic --no-first-run
   ```
   `--password-store=basic` **must** match the unit's, or the cookies written now are unreadable
   later (GUIDE §5). Sign in to YouTube and Kleinanzeigen by hand, load the extension
   (GUIDE §3.1), close Chrome normally, `sudo systemctl start stashling-chrome`. Whether a
   sign-in done *with* the port also works is unknown; this route avoids finding out the hard way.
2. **Grant host permissions** by clicking the Stashling button on each list page (GUIDE §3.3).
3. **One source at a time, by hand**: enable one target, run the driver once
   (`sudo -u stashling /usr/local/bin/node /opt/stashling/driver/collect.mjs --config
   /etc/stashling/stashling.json`) **while watching the VNC window**, read the result, set
   `minRows` a little under the rows seen. Then the next source, not in the same minute.
4. Open the explorer through the tunnel; check the source's items look like the laptop's.

**Watch.** The VNC window during each run (does the tab come to front, does the list scroll, any
interstitial); the printed result per target (`rowsSeen`, `items`, `settled`, `reason`);
`/var/lib/stashling/state/last-run.json`; `doctor.sh` after every change.

**Exit (per source).** Three hand-started runs on three different days, each `ok`, `settled`,
`rowsSeen ≥ minRows`, `items ≥ minRows`, no interstitial seen; the nightly export written once by
hand (`--export`); `doctor.sh` without warnings for that source.

**Rollback.** No timer runs yet, so there is nothing to stop: `enabled: false` on the source.
The Chrome profile is never touched by `bootstrap.sh`, so a re-run cannot log the owner out.

### Stage 1 — scheduled, watched daily

**Entry.** At least one source has passed Stage 0. Only Stage-0-passed sources enabled.
Per-connector `enrich` added back one at a time, Kleinanzeigen first (its status checks are paced
at ~1 request/s, ≤ 25 per sweep, `stashling.example.json`).

**Steps.** `sudo systemctl enable --now stashling-collect.timer stashling-export.timer`
(every ~30 min with 0–7 min jitter, nightly export at ~04:17; in the code). The owner checks once
a day.

**What to build first (docs here, code later).** A **per-source health line** written after each
sweep, e.g. `/var/lib/stashling/state/health.json`, and shown by `doctor.sh` and the explorer:

| Field | Source of the value |
|---|---|
| `rowsSeen`, `items` vs `minRows` | the sweep result (in the code, `collect.mjs:478-494`) |
| `settled`, `stoppedBecause` | the sweep result (in the code) |
| `coverage` — share of the source's items that carry its key fields (price for Kleinanzeigen, title+channel for YouTube) compared with the previous good sweep | **to build**; the alarm that catches selector drift which still returns enough rows |
| `needsHuman` + reason | the sweep result (in the code for URL walls and permissions) |
| `challenge` — an in-page challenge marker | **to build**: a page-content check next to the URL check, because a challenge at the same URL is not caught today |
| last ok, consecutive failures | **to build** |

**Watch.** The daily health line; `journalctl -u stashling-collect`; `SUSPICIOUS` lines (a
parser that dropped half a list); `systemctl --failed`.

**Exit (per source).** 7 consecutive days; ≥ 90 % of that source's sweeps `ok`; zero
`SUSPICIOUS`; zero challenges; every `needs-human` explained (a lapsed session, not a mystery);
coverage within 5 points of Stage 0.

**Rollback.** `enabled: false` for one source, or `systemctl disable --now
stashling-collect.timer` for all. A challenge on a source: disable it at once, back to Stage 0.

### Stage 2 — unsupervised, with a human escalation path

**Entry.** Stage 1 passed for the source; the notifier below built and tested end to end (a
deliberately revoked host permission produces a push within one sweep).

**What it adds (to build).**
- **Pause, don't retry.** On `needs-human` or `challenge` for a source, the box writes
  `pausedUntil: "human"` for that source and stops opening its pages — **no second load, no
  waiting it out, no loop**. Other sources keep running. The owner clears the pause by fixing the
  cause over VNC and running that source once by hand (Stage 0 step 3), or with a
  `--resume <source>` the driver would gain.
- **Back off on soft failures.** `truncated`, `not-settled`, `error`, page-load timeouts and
  `rate-limited` enrich runs back off per source: skip 1 sweep, then 2 h, 6 h, 24 h; after four in
  a row, pause for the human. A coverage drop pauses at once (it is drift, and drift merged is
  data lost, `collect.mjs:29-33`).
- **Notify.** A `stashling-notify.service`, started by `OnFailure=` on `stashling-collect.service`
  and by the driver when it sets a pause, reads `health.json` and sends **one** message per new
  pause: source name, reason class (`login`, `challenge`, `coverage`, `permission`, `crashed`),
  how long it has been paused, and the reach-me line (§3). **No item titles, prices or names**:
  the message passes through a third-party server. Rate-limited to one message per source per
  pause; a daily summary if anything is still paused.

  | Channel | What the box needs | Notes |
  |---|---|---|
  | **ntfy** (ntfy.sh or self-hosted) | `curl` POST to a topic; an access token or a long random topic name | zero new dependencies; click-action URL supported; self-hosted on the box would need the phone on the tailnet |
  | **Pushover** | an app token + user key | paid app licence per platform; simple HTTPS API |
  | **Telegram bot** | a bot token + chat id | free; messages via Telegram's servers |
  | **E-mail** | SMTP credentials (e.g. `msmtp`) | a new class of secret on a box that already holds every session cookie |

  Secrets in `/etc/stashling/notify.env`, root-owned, 0600, read via `EnvironmentFile=` — the
  explorer unit already has `/etc/stashling` inaccessible (`bootstrap.sh`, explorer unit).
  **The owner chooses the channel** (decision D3).

**Watch.** That pushes arrive and are rare; time from push to resolved; that a paused source
makes **zero** page loads while paused (journal); a weekly look at `health.json`.

**Exit.** 14 days; every pause resolved by one VNC visit; no source paused twice for the same
unexplained reason; no challenge.

**Rollback.** Back to Stage 1: the timers keep running and the owner resumes the daily look; or
disable the notifier and the timer together.

### Stage 3 — self-healing: what heals itself, what needs an agent, what needs the human

| Failure | Heals itself (safe) | Needs a coding agent | Needs the human |
|---|---|---|---|
| Chrome crashed / DevTools endpoint gone | **in the code**: `Restart=on-failure`, 10 s, ≤ 10 starts/h | — | if it crash-loops past the limit |
| A sweep hung, lock left behind | **in the code**: `TimeoutStartSec=20min`, stale-lock reclaim | — | — |
| Discarded or stale tab | **in the code**: a fresh tab per target per sweep; tab-discard policy | — | — |
| Transient load error, timeout, `not-settled` | re-run after backoff (Stage 2) | — | after four in a row |
| Session lapsed but the profile's cookies are still valid | one reload on the next sweep, **persisted profile only** — no typing | — | if the reload still shows a sign-in: the human signs in |
| Session really expired, password asked, 2FA | — | — | **always the human** |
| Challenge / captcha | — (never retried, never solved) | — | **always the human**, and the source returns to Stage 0 |
| Host permission lost, Developer mode off | — (CDP cannot supply a user gesture) | — | **always the human** |
| Selector drift: `parsed-short`, coverage drop, `SUSPICIOUS` | pause the source; for CDP-tolerant sources, save the page to `/var/lib/stashling/drift/<source>/<date>/` (local only) | **yes**: an agent runs the counts-only probe on the saved page, writes a **synthetic** fixture in the new shape, fixes the connector, runs `npm test`, `npm run sync`, `npm run sync:check` and the leak checks, opens a PR | the owner reviews and **merges**; never auto-merged |
| A merged connector fix | the box installs **only owner-merged commits** (`git pull --ff-only` of the branch, `bootstrap.sh`, reload the unpacked extension — the reload step is **to build** and must be checked against `chrome://extensions`), then one sweep of the paused source; on failure roll back to the previous commit | — | approves which branch the box follows |
| Chrome upgrade broke a sweep | **in the code**: `upgrade-chrome.sh --rollback` | if it is markup drift: as above | decides when to upgrade (Chrome is held on purpose) |
| Terms-sensitive choice (a new source, a new schedule, a restrictive site) | — | — | **always the human** |

**Where the coding agent runs.** On the box (Claude Code over SSH) or on the owner's laptop with
the saved page copied over the tailnet. **A real saved page never goes to a cloud session or a
repository** — a cloud session gets only the counts-only probe output. That is the repository's
standing rule (no real values in tests, fixtures, comments, commits).

"Pick the next connector version" means only the above: connectors are bundled and installed
from a reviewed commit (ADR-0002), never fetched at runtime.

**Exit = the goal.** A month in which every human intervention was one of the "always the human"
rows, and each was one VNC visit.

## 5. Per-source policy

| Source | Under a CDP-driven Chrome | Policy | Box schedule | On a challenge |
|---|---|---|---|---|
| YouTube Watch Later | **tolerated** — 653 rows, measured 2026-11-04 via `stashling collect` (not on the box) | box, Stages 0→3 | yes | pause, notify, human |
| Kleinanzeigen Merkliste | **tolerated** — 186 rows, measured 2026-11-04 via `stashling collect` (not on the box) | box, Stages 0→3 | yes | pause, notify, human |
| Kleinanzeigen saved searches + status checks | expected like the Merkliste (same site, Akamai per GUIDE §3); **not measured** | box, after the Merkliste passes Stage 1 | yes | pause, notify, human |
| MakerWorld Likes | **challenged** after a few page opens, measured 2026-11-04 | **no CDP-driven access**; owner picks (a), (b) or (c) below | **no** until decided | source stays off |
| MakerWorld detail enrich (`detail-fetch`, 20/sweep) | **not measured** anywhere; background fetches from the extension in a Chrome that has a debugging port | **off** (remove from `enrich`) until (a)/(b)/(c) is decided | no | — |
| idealo | **never tried**; expected restrictive | owner click in the owner's own Chrome only ([ADR-0009](./decisions/0009-price-reference-connector.md)) — **never on the box** | never | the owner passes it like any visit |
| openbrowsertabs | no site access (file import) | import over VNC from `/tmp` (GUIDE §4c) | — | — |

**One-strike rule for restrictive sources.** A site that challenges once is not probed again with
other flags, timings or browsers to find a configuration that passes. Passing a check is not
permission; the check exists to stop unattended automated reading, which is what a schedule is.

### The three options for MakerWorld (and the shape of any restrictive source)

**(a) A second Chrome on the box without a debugging port; the extension schedules itself.**
A separate profile (e.g. `/var/lib/stashling/chrome-profile-plain`) on a second display `:2`
(its own Xtigervnc on 5902, so its window is always visible and never occluded by the CDP
Chrome — whether Chrome on X11 tracks occlusion was not checked), started **without**
`--remote-debugging-port`. The extension (already holding `alarms` and `downloads` in its
manifest — in the code) uses `chrome.alarms` to open the Likes page in an active tab, capture,
and close it, a few times a day.

- *What the driver loses:* navigation (the extension takes it over with `chrome.tabs`),
  activation (`chrome.windows.update({focused})`), the health readout and the exit code that
  turns the unit red, `--check-extension` in `doctor.sh`, and `upgrade-chrome.sh`'s "one real
  sweep" check — CDP was the only channel back out of Chrome.
- *The local channel back:* either the extension writes `health.json` and the slim export via
  `chrome.downloads` into a fixed folder (Chrome's `DownloadDirectory` policy can pin it; the
  bootstrap already writes managed policy), which a systemd path unit picks up; or the extension
  POSTs to a new localhost receiver (`127.0.0.1`, a new host permission). The explorer server
  **cannot** be that receiver — it is read-only and sandboxed by design. Downloads need no new
  permission and no new listening port; that is the proposal.
- *Honestly:* this is still unattended, scheduled reading of MakerWorld, from the owner's home
  line, just without CDP. One observation says a no-port Stashling window passed once; that says
  nothing about a scheduled one. Under the one-strike rule, a single challenge ends (a) for
  MakerWorld and falls back to (b). It is also the most code of the three.

**(b) MakerWorld stays owner-initiated in the owner's laptop Chrome, synced to the box.**
The owner clicks the Stashling button on the Likes page when it suits (newest likes are at the
top, so an occasional click is enough); the export travels to the box. Today that is export →
copy to the box's `/tmp` → Import in the VNC Chrome (GUIDE §4c). Better, **to build**: an inbox
folder on the box (`/var/lib/stashling/inbox/`, reached by `scp` over the tailnet) that the next
sweep imports. The same path carries idealo price references (ADR-0009). Least risk, least code,
needs the owner's click.

**(c) The makerworld-suite export.** The owner's existing MakerWorld scraper extension exports;
`stashling migrate` already reads that export (CHANGELOG). Same sync as (b); keeps a second tool
alive for one source. Useful as the bridge while (b)'s inbox is unbuilt.

**Recommendation:** (b), with (c) as the bridge until the inbox exists. Revisit (a) only if the
owner finds the click a burden, and then as one trial under the one-strike rule.

## 6. Decisions for the owner

| # | Decision | Proposal |
|---|---|---|
| D1 | Disk unlock: LUKS passphrase at every boot vs TPM unlock (GUIDE §5) | TPM, so the box survives a power cut unattended |
| D2 | MakerWorld: option (a), (b) or (c) | (b), (c) as bridge |
| D3 | Notification channel: ntfy, Pushover, Telegram or e-mail | ntfy (curl only, no new dependency) |
| D4 | One-tap VNC from the phone: noVNC behind `tailscale serve`, or SSH-tunnel VNC app only | decide after D3; SSH tunnel is the safe default |
| D5 | Stage thresholds: 3 runs / 7 days / 14 days, 90 % ok, 5-point coverage | as written, tighten after Stage 1 |
| D6 | May a coding agent run **on the box** (Claude Code over SSH, with the box's data) or only on the laptop | laptop, with the saved page copied over |
| D7 | Which branch the box follows for owner-merged fixes | the branch the owner merges into, fast-forward only |
| D8 | Backoff ladder (1 sweep, 2 h, 6 h, 24 h, then human) | as written |

*Written by a coding agent on 2026-11-04 from the repository's code and docs and the owner's
2026-11-04 observations. None of this file has run on the Mini PC yet.*
