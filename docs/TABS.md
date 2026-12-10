# `stashling tabs` — a phone's open tabs as Stashling items

One command pulls every open tab (URL + title) from Chrome on an Android phone into Stashling,
as often as you like. Each run is a full snapshot, so tabs closed on the phone are marked closed.
An opt-in, polite enrichment adds title, description, picture, price and deal state.

```
stashling tabs --dir <tabsDir> [--device-name "My phone"] [--serial S] [--socket NAME] [--adb PATH]
stashling tabs --dir <tabsDir> --file <saved /json/list | text with URLs> --device-name "Label"
stashling tabs --dir <tabsDir> --no-read            # rebuild from the snapshots, no phone needed
               ... [--accept-drop] [--enrich [--thumbs <dir>]] [--into <store.jsonl>] [--json]
```

`--dir` (or `STASHLING_TABS_DIR`) is required and is refused inside this repository: your tabs
are your reading and shopping history.

## How the tabs are read (read-only)

Chrome on Android serves the DevTools HTTP endpoints on an abstract unix socket
(`@chrome_devtools_remote`) while USB or Wireless debugging is on.

1. **adb** — `--adb`, `STASHLING_ADB`, `adb` on PATH, `ANDROID_HOME`/`ANDROID_SDK_ROOT`,
   `C:\Android\platform-tools\adb.exe`, `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`
   (`~/Library/Android/sdk/…` on macOS, `~/Android/Sdk/…` on Linux). Always `execFile`, never a shell.
2. **Device** — `adb devices -l`. None, `unauthorized` and `offline` each get the sentence that
   fixes them; several need `--serial`. With no device at all, `adb mdns services` is asked for a
   `_adb-tls-connect._tcp` service and `adb connect`ed (a phone paired once with `adb pair`), and
   the report says so.
3. **Socket** — `adb shell cat /proc/net/unix`, names matching `…_devtools_remote(_<n>)`,
   `webview_devtools_remote_*` ignored, `chrome_devtools_remote` preferred, `--socket` overrides;
   the others are listed in the report.
4. **Read** — `adb forward tcp:0 localabstract:<socket>`, then `GET /json/version` and
   `GET /json/list` on 127.0.0.1, then `adb forward --remove` in a `finally`. No websocket is ever
   opened; no tab is activated, attached to or closed.
5. **Keep** — `type: "page"` targets with http(s) URLs, in `/json/list` order as `position`
   (1-based among the kept tabs). An empty title, or one equal to the URL, becomes the URL's words.
6. **Device name** — `--device-name`, else `ro.product.marketname`, else manufacturer + model.
   The device id is its slug (`my-phone`). The adb serial is never stored.

`--file` replaces steps 1–4: a saved `/json/list` array (same filter), or any text with URLs in it
(Chrome's "Share tabs", Safari's "Copy Links"; no titles, so the URL's words stand in).

## On disk (`--dir`)

| Path | What |
|---|---|
| `snapshots/<deviceId>/<YYYY-MM-DDTHH-mm-ssZ>.json` | one read: `{type:"stashling-tabs-snapshot", version:1, capturedAt, complete, device:{id,label,manufacturer,model}, browser:{package,product,socket}\|null, via:"adb"\|"file", tabs:[{position,title,url,favicon}]}` |
| `enrich.json` | `{type:"stashling-tabs-enrich", version:1, pages:{<canonicalUrl>: …}, hosts:{<host>: {blockedAt, why, httpStatus}}}` |
| `tabs-latest.jsonl` | interchange bundle built from ALL devices' snapshots + `enrich.json`; lineage `openbrowsertabs:tabs`, generation = number of snapshots |

**complete** = the read succeeded AND it did not shrink by more than a fifth against the device's
last **complete** snapshot (`suspiciousDrop` from `collect --every`; lists under 20 are always
believed). Against the last complete one, not the last one, so a second partial read cannot pass
for normal. An incomplete snapshot is kept and its tabs count as sightings, but it never closes
anything. `--accept-drop` says you really closed that many.

## The items

Source `openbrowsertabs`, kind `link`, `sourceId = fnv1a64(canonicalizeUrl(url))`, exactly as for
a link saved in the openbrowsertabs app, so a tab and that saved link are **one item**. A link into
a collected site takes that site's identity as `canonicalUrl` (`forHost`), as for any link.

| Field | Value |
|---|---|
| `lists` / `order` | `tabs:<deviceId>` for every device it was seen on / its position there (latest sighting) |
| `title` | the latest sighting's title |
| `times` | `firstSeenAt` = earliest snapshot with it, `lastSeenAt` = `capturedAt` = latest |
| `sightings` | number of snapshots that had it |
| `liveness` | `{state:'unknown'}`: an open tab says nothing about the page |
| `membership` | `listed` (`checkedAt` = last seen), or `unlisted` (`checkedAt` = `closedAt`) when closed |
| `thumb` | YouTube: `https://i.ytimg.com/vi/<id>/mqdefault.jpg`, `derived: true`, never fetched; else `ext.page.image` |
| `raw` | `null`: the snapshot file is the record |
| `ext.openOn` | `[{device, label, position, seenAt}]` from every device's LATEST snapshot (complete or not) |
| `ext.tabsFirstSeenAt` / `ext.tabsLastSeenAt` | earliest / latest snapshot that had it |
| `ext.closedAt` | set when it was open on device D, is absent from a complete snapshot of D taken after its last sighting there, and is open on no device; else `null` |
| `ext.host`, `ext.favicon` | canonical host; Chrome's favicon URL |
| `ext.page` | the enrichment entry (below) or `null` |

`ext` is replaced wholesale on merge, so the bundle always carries the full `ext`.

The connector (`packages/connectors/src/openbrowsertabs.js`) also reads a snapshot or a bare
`/json/list` itself (`parseList` → `{type:'tab', …}` raws), so `stashling parse --connector
openbrowsertabs <snapshot.json>` works; the CLI adds what only many snapshots can say.

`--into <store>` reads `tabs-latest.jsonl` back and merges it with the same code as
`stashling import` (`planImport` / `writeStore` in `cmd-import.js`): the user zone survives,
`firstSeenAt` keeps the earlier time, and the newer `membership` wins (`mergeStamped`: newer
`checkedAt`).

## Enrichment (`--enrich`, off by default)

- **Never fetched:** `makerworld.com` and `idealo.*` (highly restrictive: captured only by an
  owner's click), `kleinanzeigen.de`, `accounts.google.com`, `google.*/search`, YouTube (the
  thumbnail is derived), `consent.*`, login/checkout/cart/account paths (also `warenkorb`, `kasse`,
  `konto`), file links (`.pdf`, `.zip`, …), non-http(s), credentials in the URL, private,
  loopback, link-local and CGNAT addresses (any notation), local names (`localhost`, `*.local`,
  `fritz.box`, single-label hosts, …), and names that **resolve** to a private address.
  Every redirect hop (at most 5) is judged again.
- **Manners:** `User-Agent: Stashling/<version> (+https://github.com/krausstt/stashling)`, no
  cookies, `Accept-Language: de-DE,de;q=0.9,en;q=0.8`, GET, 15 s timeout, `text/html` only, at
  most 1.5 MB read. One request in flight per host, 2–5 s between requests to a host, at most 4
  hosts at once.
- **One strike:** a 403/429/503 or a challenge page (`cf-chl`, "Just a moment", "Nur einen
  Moment", CAPTCHA) stops that host for the rest of the run and for 3 days. Never retried in a
  loop, never worked around.
- **Fresh:** `ok` 7 days (a deal 12 h), `blocked` 3 days, `error` 1 day. A good entry whose
  re-fetch fails keeps what it said (`lastAttempt` records the failure).
- **Read:** og:title/description/image/site_name/type, twitter:image, `<title>`, meta
  description, article:published_time / JSON-LD datePublished, JSON-LD Product/Offer price,
  priceCurrency, availability, `product:price:*`, `<html lang>`. Absent stays `null`.
- **Deals** (mydealz.de, preisjaeger.at, dealabs.com, hotukdeals.com, pepper.*): price and
  `expired` from the deal's own object in the page's embedded state (see below).
- `ext.page = {status:'ok'|'blocked'|'skipped'|'error', fetchedAt, httpStatus, finalUrl, title,
  description (≤600), image, siteName, type, price:{amount,currency}|null, availability,
  publishedAt (ms), expired: bool|null, lang, why}`.
- **Pictures** (`--thumbs <dir>`): og:image, same rules, `image/*` only, ≤ 2 MB, saved as
  `<dir>/openbrowsertabs/<sourceId>.<jpg|png|webp|gif|avif>` — the path rule of
  `hosts/edge-linux/driver/thumbs.mjs` (imported, not copied) and the extensions
  `apps/explorer/server.mjs` serves. Not fetched again while the file exists and the URL is unchanged.

## Known limits and open questions

- **Never run against a real phone yet.** Whether `/json/list` on current Chrome for Android
  lists ALL tabs (including tabs unloaded in the background, tab groups) is unverified until the
  first real run: compare the report's count with Chrome's tab counter. Whether incognito tabs
  appear is unverified too; if they do, they are captured.
- Whether a given phone sets `ro.product.marketname` is unverified; pass `--device-name` to be sure
  (a changed label is a new device id).
- **mydealz markup** was measured on ONE public deal page on 2026-11-23 (HTTP 200, no
  challenge): no og:* tags, no Product JSON-LD, the deal an object keyed `"threadId":"<id>"` with
  `price`, `isExpired`, `isMaybeExpired`, `status`. Only `isExpired:false` was seen;
  `isExpired:true` for an expired deal is inferred from the key's name. The other Pepper sites are
  assumed to share the platform and are unverified. `isMaybeExpired` is not used.
- **Membership is per item, not per list.** A tab closed on the phone marks the item `unlisted`
  even if the same link is still saved in the openbrowsertabs app (`lists: ['saved', 'tabs:…']`);
  whichever source wrote last with the newer `checkedAt` wins. `lists` is a set union, so a closed
  tab still names `tabs:<device>` — read `membership`, not `lists`, for "is it open". A per-list
  membership would be a contract change (docs/VERSIONS.md) and is the owner's decision.
- **`ext` is wholesale.** An openbrowsertabs export (`ext.host`, `ext.obtSchema`) and this bundle
  (`ext.openOn`, …) replace each other's `ext` on the same item; whichever was merged last is what
  `ext` holds.
- A `--file` list is believed complete unless it shrank by more than a fifth: share ALL tabs, or
  the unshared ones will be marked closed.
- The DNS check runs before the request, not inside it; a name that changes its answer between
  the two (DNS rebinding) is not caught.
