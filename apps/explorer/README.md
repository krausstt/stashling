# Stashling Explorer

Browse, filter and read what your collector box has gathered — a Kleinanzeigen watchdog, a
sell-side price check, and a MakerWorld catalogue, in one page.

It is deliberately **not part of the core**. It imports nothing from `packages/`; it reads the
interchange format ([`docs/ITEM-CONTRACT.md`](../../docs/ITEM-CONTRACT.md) §8) and the box's
change log, and nothing else. That makes it the proof of the project's claim that your data is
pipeable into your own tools: if this app can be built on the export alone, so can yours.

## What it shows

| View | When | What |
|---|---|---|
| **Merkliste · Wächter** | the Merkliste list, or the Kleinanzeigen tab | counts of price drops, reservations, ended and removed ads, and a feed of every change, newest first |
| **Suche · Preisniveau** | any saved search | asking prices (median, middle half), ads that ended at their last price, a histogram, and a realistic band to sell at |
| **MakerWorld · Katalog** | the MakerWorld tab | A1-mini and no-AMS counts, and how far detail enrichment has got |
| **Detail** | click a card | price history as a sparkline, every metric and field, the change timeline, a link out — and, with a graph, *Verbindungen*: related items across sources, each with the reason |
| **✦ Entdecken** | when the box has written a graph | the stack of seven, bridges between corners of the collection, new connections since the last sweep, what is growing, themes |
| **Raum** (`/raum.html`) | always; open tabs first (`stashling tabs`) | the collection as one zoomable plane: islands by kind, theme, site, device or age; far out colour, size and threads between islands; closer thumbnails, then cards like a browser's tab grid, then what the page said and why it sits where it does. A *Black Week* lens keeps deals, products, tests and anything with a price |

### Raum

One canvas, every device: drag or two-finger scroll to move; pinch, Ctrl + wheel, a mouse wheel
or `+`/`−` to zoom; tap a card for its details (a side panel, a bottom sheet on a phone); double
tap to fly right up to it. `?` lists every key. Far out a card is its colour (the kind) and its
brightness (newer tabs are brighter); the lines between islands are the graph's connections. The
detail of a card grows with its size on screen — `lib/space.js` `lodOf` — so nothing is hidden
behind a click that zooming would show.

- **Islands** (`G` cycles): *Art* (deal, product, test, video, article, project, inspiration,
  place, social, search), *Thema* (the graph's coherent communities — with the Black Week lens on,
  this is one island per product: its deal, its shops, its tests), *Seite*, *Gerät*, *Alter*.
- **Kinds are rules, not a model** (`lib/tabkind.js`): a deal portal, a shop's product address, a
  price comparison, a page that says it is a product or states a price, a test site or a
  test/vergleich title. Every card says *why* it is what it is.
- **Marks** (`S` merken ★, `X` erledigt ✓) stay in this browser only. *Erledigt* hides the card
  and steps to the next one; the ★ list copies as text, the ✓ list as the addresses to close.
- **Projector**: `raum.html?beamer` — dark, large type, chrome that fades when idle; `P` tours the
  islands (space for the next one).

The canvas is not readable by a screen reader; the list (`/`) is the accessible view of the same
data, and the keyboard reaches everything in the Raum.

The graph (`graph/graph.json`, from `packages/graph` on the box) is optional: without it the
explorer shows everything else. A graph older than the export is shown with a note saying so,
and nothing in it may point at an item the export no longer has.

Everywhere: full-text search (umlauts folded — `zubehoer` finds `Zubehör`), filters derived from
the data itself (ranges for every metric, toggles for every yes/no field, term lists), signal
filters (*Preis gesunken, Reserviert, Beendet, Von Liste entfernt, Neu*), sort, and the state in
the URL so a view can be bookmarked.

"Smart" means computed, not guessed: every badge is backed by an observation in the item or the
change log. "Beendet" is the platform's own statement or a redirect the box saw; "Von Liste
entfernt" is recorded only from a capture the box knew was complete. The sell-side band carries
its caveat on screen: Kleinanzeigen publishes no sale prices, and a last asking price is not one.

## Run it

On the box it runs as `stashling-explorer.service` (see `hosts/edge-linux/GUIDE.md`), bound to
`127.0.0.1:8740`. From your PC, through the same SSH tunnel as VNC:

```bash
ssh -N -L 8740:127.0.0.1:8740 you@m720q
```

then open <http://localhost:8740>.

Anywhere else, against any data directory laid out like the box's
(`exports/latest.jsonl`, `history/events-*.jsonl`, `thumbs/`, and optionally `graph/graph.json`):

```bash
node apps/explorer/server.mjs --data /path/to/data
```

Or with no server at all: open the page, and pick an exported `.jsonl` file. It is read in the
browser and sent nowhere. (Without the change log there is no price history — just the
collection.)

## Look at it without your own data

```bash
node apps/explorer/demo/make-demo.mjs
node apps/explorer/server.mjs --data apps/explorer/demo/data
```

The demo is built from the **synthetic** fixtures, plus a few invented price changes, so it can
be screenshotted for a README or a post without anyone's real watchlist in the picture.

## Security

The server runs on a machine that holds every session cookie you have, next to a Chrome that
visits whatever your lists link to. So it is read-only (GET/HEAD), bound to localhost, checks the
`Host` header (a page in that Chrome could otherwise DNS-rebind its own domain to 127.0.0.1 and
read your collection), serves nothing outside `public/`, its data routes (`/data/items`,
`/data/events`, `/data/graph`, `/data/market`, and `/data/thumbs-index` — picture counts per
cached source, never a file name) and the picture cache (`/thumbs/`), and sends a strict
Content-Security-Policy. In the page, every value from the data reaches the DOM as text, never as
HTML, and only absolute http(s) URLs become links. `test/server.test.mjs` checks each of these.

To reach it over Tailscale instead of a tunnel, start it with `--host <tailscale-ip>
--allow-host <tailscale-ip>`. Anyone who can reach that address can then read your collection.
