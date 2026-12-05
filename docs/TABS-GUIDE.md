# Your phone's open tabs, as a place you can walk through

The step-by-step version. How it works inside: [`TABS.md`](TABS.md). The view itself:
[`apps/explorer/README.md`](../apps/explorer/README.md#raum).

```
 phone (Chrome)  ──USB or Wi-Fi debugging──►  stashling tabs  ──►  your store  ──►  Raum (browser)
 every open tab:                              reads the list,      merged with        islands, zoom,
 address + title                              never opens a tab    everything else    Black Week lens
```

## Once: let the laptop see the phone (about 5 minutes)

Android, with Chrome as the browser. The menu names below are Android's; a phone maker may
word them slightly differently.

1. **Developer options.** Settings → About phone → tap **Build number** seven times (on some
   phones it sits one level deeper, under *Software info*) → enter your PIN. Android says you are
   now a developer.
2. **USB debugging.** Settings → System → Developer options → **USB debugging** on.
3. **Connect** the phone to the laptop with a USB cable. The phone asks *Allow USB debugging?* →
   tick *Always allow from this computer* → **Allow**.
4. **Check** on the laptop:
   ```
   adb devices
   ```
   The phone is listed with the word `device`. `unauthorized` means step 3's prompt is still
   waiting on the phone. (`adb` comes with Android's *platform-tools*; `stashling tabs` also finds
   it in the usual install folders.)

**Without a cable, later:** Developer options → **Wireless debugging** → *Pair device with
pairing code*, then on the laptop `adb pair <ip>:<port>` and type the code. After that, with
Wireless debugging on and both on the same Wi-Fi, `stashling tabs` reconnects by itself.

**What this allows.** While USB debugging is on and this laptop is allowed, the laptop could
control the phone. `stashling tabs` only *reads the list of tabs*: it never opens, loads, closes
or changes one. Switch USB debugging off when you do not need it. Whether Chrome lists incognito
tabs there is not verified; if it does, they are read like any other tab.

## Every time: bring the tabs over (1 minute)

1. Open **Chrome** on the phone once (the list is only there while Chrome runs).
2. On the laptop, from the repository folder (`stashling` is `node packages/cli/bin/stashling.js`):
   ```
   stashling tabs --dir <data>/tabs --device-name "My phone" --into <data>/store.jsonl --enrich --thumbs <data>/box/thumbs
   ```
   - `--dir` (required, never inside the repository) keeps every snapshot, so a later run knows
     which tabs you have **closed** since.
   - `--device-name` is what the Raum calls this phone.
   - `--into` merges the tabs into your collection (nothing in it is deleted).
   - `--enrich` reads each page once for its picture, description and price — politely: a few
     seconds between pages of one site, no cookies, an honest name. MakerWorld, idealo,
     Kleinanzeigen and YouTube pages are **never** fetched; a site that refuses is left alone for
     three days. `--thumbs` (only with `--enrich`) saves the pictures where the explorer serves them.
   - The first run of a device closes nothing; from the second run on, a tab missing from the
     list counts as closed — unless the list shrank by more than a fifth, which is believed only
     with `--accept-drop`.
   - `--no-read` redoes the merge or the enrichment from the stored snapshots, without the phone.
3. Rebuild what the Raum reads (the graph and the export): the box does it after every sweep;
   elsewhere, with the step you use to build the explorer's data directory.
4. Open the Raum: `http://localhost:<port>/raum.html` — or the **Raum ↗** button in the explorer.

Close tabs on the phone, run step 2 again, and they leave the Raum.

## Black Week in five minutes

| Do | What happens |
|---|---|
| **B** (or the *Black Week* button) | only deals, products, tests and comparisons, and anything with a price |
| **G** until *Thema* | one island per product: its deal, its shops, its tests, side by side |
| pinch / **Ctrl + wheel** / **+ −** | far out: colours and island names; closer: pictures; closer: cards; right up close: the page's own words, the price, *abgelaufen*, and *why* it sits here |
| tap a card | details on the right (on a phone: from below); **Öffnen ↗** opens the page |
| **S** | ★ remember it — the ★ button lists all of them, with prices, to copy as text |
| **X** | ✓ done — hidden, and the next card is selected; *Erledigte kopieren* gives you the addresses to close on the phone |
| **/** | search; **Enter** jumps from hit to hit |
| **?** | every gesture and key |

Colours: orange-red deal · amber product · violet test · pink video · blue article · indigo
project · green place or event. Far out, **brighter = newer tab**; a red stroke = the deal has
expired; lines between islands = things that belong together.

## On the iPad, the phone, the projector

The Raum is one page for every screen: touch, trackpad and mouse all work.

- **iPad / phone:** serve it where they can reach it, e.g. over Tailscale:
  `node apps/explorer/server.mjs --data <data>/box --host <tailscale-ip> --allow-host <tailscale-ip>`,
  then open `http://<tailscale-ip>:<port>/raum.html`. Anyone who can reach that address can read
  your collection.
- **Projector:** `raum.html?beamer` — dark, large type, the controls fade when you stop moving;
  **P** tours the islands, the space bar moves on.

## The other devices

- **A second Android phone:** the same steps, another `--device-name`.
- **iPad (Safari tab groups):** long-press a tab group → **Copy Links** → paste into a note and
  save it as a `.txt` → `stashling tabs --file links.txt --device-name "iPad" --dir … --into …`.
  The list has addresses only; `--enrich` fills in titles and pictures. A list file is taken as
  *everything open* on that device: share all tabs of a group, not a few, or the rest count as
  closed on the next run.
- **Chrome's "Select tabs → Share tabs"** on a phone gives the same kind of list, if a cable is
  not at hand.

## When something is off

| You see | It means |
|---|---|
| `no device` | cable, or step 2–3 of *Once* |
| `unauthorized` | the *Allow USB debugging?* prompt is waiting on the phone |
| Chrome not found on the phone | open Chrome on the phone, then run again |
| far fewer tabs than usual | the run does not believe it either: nothing is marked closed from it |
| a card with a letter instead of a picture | the page was not read (yet), or it refused; the card still links |
| *Noch keine Tabs importiert* in the Raum | it shows the whole collection until the first `stashling tabs --into` |
