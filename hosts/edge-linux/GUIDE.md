# Edge collector on Linux — the guide

An always-on box that keeps your lists collected while you are not looking: one Chrome, logged
in **by hand**, driven on a timer. This is the operating model ADR-0007 settles on — the edge is
the only acquirer, and it is a complete product on its own.

```
Xtigervnc :1 (virtual screen, no monitor needed)
  ├── openbox                 so window geometry actually applies
  └── Google Chrome           one profile, logged in by you, over VNC
        └── DevTools 127.0.0.1 ── driver/collect.mjs ── stashling-collect.timer (every ~30 min)
```

> **Status — read before you rely on it.** The driver's decisions are unit-tested (`node --test`)
> and the shell scripts are linted in CI. **The whole stack has not yet been run end to end on
> real hardware.** Your first install is that test. Run `doctor.sh` after every step below and
> believe it over this document.

> **Rolling it out in stages.** [`docs/ROLLOUT-MINIPC.md`](../../docs/ROLLOUT-MINIPC.md) is the
> staged plan from a watched VNC session to an unwatched box (Stage 0 supervised → 1 scheduled,
> watched → 2 unsupervised with a push to your phone → 3 self-healing), with a per-source policy.
> Two points from it matter before §3: **sign in without the debugging port** (stop
> `stashling-chrome`, start Chrome by hand without `--remote-debugging-port`, same
> `--user-data-dir` and `--password-store=basic`), and **leave MakerWorld off the timer** — on
> 2026-11-04 its Cloudflare challenged a CDP-driven Chrome; the options are in that file, §5.
> Also remove `makerworld` from `enrich` until then.

---

## 1. The machine

Written with a **Lenovo ThinkCentre M720q Tiny** in mind; anything x86-64 that runs Ubuntu
Server 24.04 LTS behaves the same.

- **Architecture.** The M720q is x86-64, so `amd64` Google Chrome. No GPU is involved: Xtigervnc
  is a virtual framebuffer, so the box needs no monitor attached.
- **Memory.** The Chrome unit sets `MemoryHigh=5G`. Fine on 8 GB and above. On a 4 GB machine
  lower it in `bootstrap.sh` before installing, or the browser will be throttled constantly.
- **Power.** In the firmware setup, set the behaviour *after power loss* to **power on**. An
  always-on collector that stays off after a power cut is the quietest failure there is. (On
  ThinkCentre models this lives under *Power*; check the exact wording on yours.)
- **Network.** Wired is better. The Chrome unit waits for `network-online.target`.
- **Disk encryption — decide before you install.** See §5. It is the one choice that is
  expensive to change later.

Install Ubuntu Server 24.04 LTS **without** a desktop. `bootstrap.sh` installs only the minimal
X stack it needs.

## 2. Install

On the box, as your normal admin user:

```bash
sudo apt-get install -y git
git clone https://github.com/krausstt/stashling.git
cd stashling
sudo ./hosts/edge-linux/bootstrap.sh
```

**Clone with git; do not copy the folder over a Windows share or OneDrive.** Those deliver CRLF
line endings, and bash reports that as `bad interpreter: /usr/bin/env bash^M` — an error about
the shebang, not the line endings, which sends you looking in the wrong place.

The script is idempotent and never touches the Chrome profile, so running it again cannot log
you out. It asks once for a VNC password (§4 says what that password is worth).

What it does: installs Chrome (held, see §6), Node from the official checksummed tarball (Ubuntu's
own `nodejs` is Node 18 and cannot speak CDP), creates the `stashling` system user with its home
under `/var/lib` (which is what lets the unit use `ProtectHome=yes`), installs the extension and
driver read-only under `/opt/stashling`, writes Chrome policy and the systemd units, and starts the
display and Chrome. **It does not enable the timers** — they would fire against a browser that is
logged in to nothing.

## 3. The things only a human can do

These cannot be automated, and the reasons are permanent rather than temporary.

**Open the screen from your PC.** VNC listens on localhost only, so tunnel to it:

```bash
ssh -N -L 5901:127.0.0.1:5901 you@the-box
```

then point any VNC viewer at `localhost:1`.

**In that Chrome window:**

1. `chrome://extensions` → **Developer mode on** → **Load unpacked** → `/opt/stashling/extension`.
   *Leave Developer mode on.* An unpacked extension is enabled only while that switch is on;
   turning it off — or dismissing the "disable developer mode extensions" bubble — disables the
   collector silently. Branded Chrome no longer accepts `--load-extension`, so there is no
   scripted alternative.
2. **Log in** to Kleinanzeigen, MakerWorld, YouTube — whatever you collect from. By hand, in
   this window. The design depends on these being your real sessions: a server cannot hold them,
   and bot protection that fingerprints browser and TLS is exactly what this avoids. Kleinanzeigen
   in particular sits behind Akamai, which blocks datacenter traffic outright; your own browser on
   your own line is the only way in, and the only one its terms allow a person.
3. **Open each list page, click the Stashling button, and grant the host permission.** This is
   *the one thing a human must do* that people expect to script. `chrome.permissions.request()`
   resolves only inside a real user gesture, and DevTools cannot supply one — its
   `userGesture: true` flag confers no activation at all. So the grant is yours to give, once per
   site.

## 4. First run, `minRows`, then the timer

```bash
sudo ./hosts/edge-linux/doctor.sh
sudo -u stashling /usr/local/bin/node /opt/stashling/driver/collect.mjs \
     --config /etc/stashling/stashling.json
```

The sweep prints, per target, how many rows it saw. Put a number a little **under** that into
`minRows` for each target in `/etc/stashling/stashling.json`.

`minRows` is the most important setting here and the only one you cannot guess. The
characteristic failure of this whole design is silent: if the collection tab is not the visible,
active tab, a virtualised list renders only its first screenful, the row count stops growing,
and the capture reports `settled: true` having collected a fraction of your list. Nothing errors.
`minRows` is the floor below which that is treated as truncated instead of merged. The example
ships `minRows: 1`, which asserts nothing — `doctor.sh` warns until you change it. Re-check it as
your lists grow.

Then:

```bash
sudo systemctl enable --now stashling-collect.timer stashling-export.timer
```

Collection runs roughly every 30 minutes with real per-firing jitter, and an export lands in
`/var/lib/stashling/exports/` every night. **The export is the point of the project** — it is the
copy you own.

## 4a. Your first test run: the Merkliste, a sell-side search, MakerWorld likes

Out of the box the config runs **one** target — your Kleinanzeigen Merkliste — and has two more
ready but switched off until you fill in your own details. Edit `/etc/stashling/stashling.json`.

**Kleinanzeigen Merkliste — the watchdog** (`kleinanzeigen-merkliste`, on by default).
Over VNC: log in, open <https://www.kleinanzeigen.de/m-merkliste.html>, click the Stashling
button, grant access. From then on every sweep re-reads the whole list: each ad's price, a price
cut (the struck-through old price), *reserviert*, *gelöscht*. It is the one target marked
`fullSnapshot: true`, because the Merkliste shows every entry on one page — which is what lets
the box also notice an ad that **left** your list. That is recorded only from a sweep that passed
every completeness check, and a sweep in which more than half your list "left" at once is not
believed at all: it is flagged and nothing is recorded. An ad that drops off gets a status check
within a day — about one request a second, at most 25 per sweep, and only for ads no list has
shown in six hours. Ads still on your Merkliste cost no extra requests: their tile already says
what their page would.

**A saved search, to price something you might sell** (`kleinanzeigen-verkaufen-beispiel`, off).
Over VNC, search Kleinanzeigen the way you would by hand — with your location and radius — and
copy the URL from the address bar (it looks like `/s-10115/retro-kappe/k0l3331r20`). Put
it in the target's `url`, give the target a name, set `"enabled": true`. One target per thing you
might sell; page 2 of the same search is another target with `/seite:2/` in the path, and it files
into the same list. Each sweep records what is on offer; ads that vanish get a status check, and
the ones that turn out ended keep their **last price** — the closest thing Kleinanzeigen has to
eBay's sold listings. The explorer turns that into a price band (§4b). It is a heuristic, and the
explorer says so on screen: ads end for other reasons than a sale.

> **Hold this one (2026-11-04).** MakerWorld's Cloudflare challenged a CDP-driven Stashling Chrome
> after a few page opens, while a window without a debugging port passed. Until you pick an option
> in [`docs/ROLLOUT-MINIPC.md`](../../docs/ROLLOUT-MINIPC.md) §5, keep this target disabled and
> `makerworld` out of `enrich`. What follows describes the target as built, not a recommendation.

**MakerWorld likes** (`makerworld-likes`, off). Replace `YOUR-HANDLE` with your own handle and
enable it. Log in over VNC, open your Likes page, click Stashling, grant access — the request asks
for both `makerworld.com` and `*.bblmw.com` (the image CDN); grant both. Then:

- **The one-time backfill is by hand.** A sweep deliberately does not scroll your Likes page: it
  is an infinite scroll, and an unattended scroll through hundreds of models is the traffic
  pattern that gets a session rate-limited. So once, over VNC, scroll the Likes page all the way
  down and click the Stashling button. Everything rendered is collected.
- **After that, each sweep reads what the page shows unscrolled** — on this box's 2400-pixel-tall
  screen, your newest few dozen likes. New likes appear at the top, so that is exactly what an
  interval needs. Set `minRows` from that number.
- **Details arrive in the background, 20 models per sweep**: print profiles, print time, plate
  count, the A1-mini flag and whether it prints without an AMS. Each model is fetched once and
  never again. A 700-model backfill takes about a day of sweeps; the explorer shows the progress.

**CAPTCHAs and challenges.** The box never solves one, and nothing in it should ever be extended
to. When a site challenges a sweep, the run stops for that target, says `needs-human`, and the
unit goes red. Connect over VNC — it is the same live tab, the same session — deal with it
yourself, and the next sweep carries on. The same holds for anything you want to do *with* a
model, such as downloading its files: do that yourself in the VNC Chrome. This kit collects your
lists; it does not act on your accounts.

## 4b. Looking at it — the explorer

`stashling-explorer` is a small read-only web page on the box, on `127.0.0.1:8740`. Tunnel to it
together with VNC:

```bash
ssh -N -L 8740:127.0.0.1:8740 -L 5901:127.0.0.1:5901 you@the-box
```

then open <http://localhost:8740>. It shows:

- **Merkliste · Wächter** — price drops, reservations, ended and removed ads, and a feed of every
  change, newest first. Click an ad for its price history.
- **Suche · Preisniveau** — for each saved search: what the listings ask (median, middle half),
  what ended ads last asked, a histogram, and a realistic band to sell at.
- **MakerWorld · Katalog** — your likes with filters for *A1 mini*, *ohne AMS*, print time,
  likes, and how far the detail backfill has got.

Search, filters and sorting work across everything. It is built on the export alone and imports
nothing from Stashling's core — see [`apps/explorer/README.md`](../../apps/explorer/README.md).
The price history starts with your first sweep; before then there is only the present.

## 4c. The second brain — connections, and your openbrowsertabs links

After every sweep the box also rebuilds `graph/graph.json`: which of your things are related to
which, across sources, and why. It is derived from the export and nothing else, so it costs no
request to any site, and deleting it loses nothing — the next sweep writes it again.

In the explorer:

- **✦ Entdecken** — the *Stapel der Sieben* (seven things worth a second look, at most two per
  site while other sites still have something to offer; with only two or three sources one site
  can fill more), *Brücken* (connections between corners of your collection that are otherwise apart),
  *Neue Verbindungen* since the last sweep, *Was wächst*, and *Themen*.
- **Verbindungen**, in every item's detail — each related item with one line saying why, for
  example *Dasselbe, aus zwei Quellen* or *Gemeinsame Themen: filament, trocknen*. An item with
  nothing related says so; the graph would rather show nothing than something made up.

**Your openbrowsertabs links** join the same graph. On the phone, export from openbrowsertabs
(`export-….jsonl`), copy the file to the box's `/tmp` (`scp export-*.jsonl you@the-box:/tmp/`), and in the VNC
Chrome open the Stashling collection page, use **Import** and pick the file from `/tmp`. Not your
home directory: that Chrome runs as the stashling user with `ProtectHome=yes`, so it cannot see
`/home` at all, while `/tmp` is shared with it. The file is recognised by its
shape; your reaction, note and summary arrive as your own, never overwritten by a sweep. A link
to a YouTube video or a MakerWorld model you already have stays its own entry but is joined to
the collected one as *Dasselbe, aus zwei Quellen*, so the link's context and the item's details
sit side by side. The links appear in the graph after the next sweep, which exports them along
with everything else.

When a connection is plainly wrong, or one is plainly missing, that is a bug with a ready-made
test: see [docs/SDLC.md](../../docs/SDLC.md#when-the-graph-is-wrong). `doctor.sh` reports whether
the graph is fresh.

**About the VNC password:** VncAuth uses only the **first 8 characters**, is not rate-limited, and
is an obfuscated shared secret rather than real authentication. It is a speed bump in front of the
SSH tunnel, not a lock, which is why the server binds to localhost. Never add a TLS security type
to "harden" it: with TigerVNC that is what makes it listen on every interface.

## 5. What this box protects, and what protects it

The Chrome profile in `/var/lib/stashling/chrome-profile` is a **credential store**: live cookies
for every platform you logged into.

**The cookies are effectively stored in plain text.** The unit pins `--password-store=basic`, on
purpose and forever: Chrome picks a cookie-encryption backend at startup, and if it picks a keyring
on one boot and not the next, every cookie written under the old key becomes undecryptable and you
are logged out of everything with no error — weeks later, after a reboot. Pinning removes that
whole class of failure. The cost is that `basic` uses a fixed key, so **the disk is the only
protection** the cookies have.

So encrypt the disk, and choose how it unlocks:

| Option | Unattended reboot? | Protects against |
|---|---|---|
| LUKS with a passphrase | **No** — someone types it at every boot | a stolen box, powered off |
| LUKS unlocked by the TPM (`systemd-cryptenroll --tpm2-device=auto`) | yes | a stolen *disk*; much less so a stolen box |
| No encryption | yes | nothing |

For an always-on collector, TPM unlock is usually the honest middle. Ubuntu 24.04's systemd
supports it; verify the steps against your install rather than trusting a summary here.

**The DevTools port has no authentication at all.** It is bound to loopback, but loopback is not
access control: any process on the box running as any user can attach to it and read every
cookie. The same holds for the X display. Keep this box single-purpose, with no other users and
no untrusted software.

## 6. Upgrading Chrome

Chrome is **held** (`apt-mark hold`) and excluded from unattended upgrades, deliberately. An
unattended upgrade replaces the binary under a running browser that nothing restarts; later a newly
spawned child runs the *new* binary against the *old* browser, and whatever breaks looks like a
site change. But never upgrading is worse: Chrome is the internet-facing part of a machine holding
your sessions.

So upgrade on purpose, often:

```bash
sudo ./hosts/edge-linux/upgrade-chrome.sh             # upgrade, restart cleanly, run one real sweep
sudo ./hosts/edge-linux/upgrade-chrome.sh --rollback  # if that sweep failed
```

It caches the outgoing `.deb` before upgrading, because the apt index only ever advertises one
version. If the cache is gone, old versions are still in Google's pool:

```
https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_<VERSION>_amd64.deb
```

A sweep that fails after an upgrade is a useful signal: a new major version changing rendered
markup is exactly what connector maintainers need to hear about.

### Upgrading Node

Node is pinned by `NODE_VERSION` at the top of `bootstrap.sh` (26.x, the Active LTS line,
supported to 2029-04-30). When the pin moves, or a Node security release appears at
<https://nodejs.org/en/blog/vulnerability>, re-run bootstrap. It is idempotent, but it is not
Node-only: it also replaces `/opt/stashling/extension` and `/opt/stashling/driver` with this
checkout's copies, underneath the running Chrome:

```bash
git pull                                              # picks up a bumped pin, or:
sudo NODE_VERSION=26.x.y ./hosts/edge-linux/bootstrap.sh
sudo ./hosts/edge-linux/doctor.sh                     # WARNs if node is behind the pin
```

The sweep is a oneshot per timer tick, so the next tick runs the new Node with no restart. The
extension is different: Chrome keeps running the code it loaded, and a service worker that wakes
later can pick up new files next to old ones. If the `git pull` changed anything under
`extension/`, reload it once in `chrome://extensions` over VNC (or
`sudo systemctl restart stashling-chrome`).

The previous Node stays in `/opt/node-<old>`. To roll back, and to make the rollback survive the
next bootstrap run (which otherwise reinstalls the pin, because the rolled-back Node is older than
it):

```bash
sudo ln -sfn /opt/node-<old> /opt/node
# and from then on, until the problem is fixed:
sudo NODE_VERSION=<old> ./hosts/edge-linux/bootstrap.sh
```

Bootstrap never downgrades: if the box already runs a Node newer than the pin, it says so and
leaves it.

## 7. When something is wrong

Every check in `doctor.sh` exists because the thing it checks fails **silently** — the box's whole
failure mode is looking healthy. The common ones:

| Symptom | Likely cause |
|---|---|
| `truncated: saw N rows, expected at least M` | the tab was not the active, visible tab, or the session is half logged out |
| `needs-human: redirected to …accounts.google…` | the session lapsed — log in again over VNC |
| `needs-human: redirected to …einloggen…` | your Kleinanzeigen session lapsed — log in again over VNC. (The login path is a best guess; if a lapsed session shows up as `parsed-short` instead, that is this) |
| `parsed-short: the page rendered N rows but the parser kept 0` | the site changed its markup — or served a login page. Save the page and see the connector's `fixtures/*/README.md` |
| `SUSPICIOUS: X of Y items "left" … in one sweep` | almost certainly parser drift, not you emptying your list. Nothing was recorded. Save the page before the next sweeps |
| `enrich …: stopped: rate-limited` | the site pushed back on detail fetches; the box backs off by itself. If it persists, lower `budgetPerRun` |
| `FAIL enrich makerworld: needs-permission` | grant both `makerworld.com` and `*.bblmw.com` (§4a) |
| `needs-human: host permission not granted` | §3, step 3 |
| `the Stashling extension is not loaded as …` | Developer mode was switched off, or the extension was loaded from another path — or set `extensionId` in the config to the id `chrome://extensions` shows |
| no DevTools endpoint | Chrome is down, or was started with the default profile, where branded Chrome silently ignores `--remote-debugging-port` |
| last sweep more than 48 h old, unit green | look at `journalctl -u stashling-collect`; the driver now reclaims a lock left by a killed sweep, so a recurring warning means a sweep keeps hanging |

Logs: `journalctl -u stashling-chrome`, `-u stashling-collect`, `-u stashling-export`,
`-u stashling-explorer`. The last sweep's full result is in
`/var/lib/stashling/state/last-run.json`; what changed over time is in
`/var/lib/stashling/history/events-*.jsonl`, one JSON object per line.

## 8. What it deliberately never does

It never logs in anywhere, never solves a CAPTCHA (a challenge stops the run and asks for you),
never passes `--no-sandbox`, and never adds the systemd hardening options that break Chrome's own
sandbox (`RestrictNamespaces=`, `SystemCallFilter=`, `MemoryDenyWriteExecute=`, `PrivateUsers=`).
`systemd-analyze security` will recommend exactly those; it has no concept of a process that
builds its own sandbox.
