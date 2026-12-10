# 0009 — A new-price reference from idealo, captured by the owner's click, one page at a time

**Status:** proposed, 2026-11-04 (revised the same day). No code is written: there is no real
idealo page in hand, and a parser written against an imagined DOM would be fabricated. The
research behind this record, with sources, is
[`docs/research/2026-11-idealo-price-reference.md`](../research/2026-11-idealo-price-reference.md).
The questions at the end are the owner's to answer before this is accepted.

**What the revision changed.** The first draft read the owner's idealo *Merkzettel* with
`stashling collect` and an idealo account. The owner has **no idealo account and no list**, and
asked for idealo to be treated as a **highly restrictive source, like MakerWorld**. So: no
Merkzettel, no account, no sign-in, no stored credentials, no CDP, no box schedule. What remains
is the most manual variant that still saves typing: Stashling builds the search, the owner looks,
the owner clicks.

## Context

The Kleinanzeigen market plugin (`packages/connectors/src/plugins/kleinanzeigen-market.js`) rates
an ad against its group's used-price median, or against the owner's hand-entered anchor
(`marketAnchorsFile`, `scoreAd` at `kleinanzeigen-market.js:537`). It has no idea what the thing
costs **new**, which is the first question anyone asks of a used price.

A new price is only useful for the **right** product, and on the used market the right product
is decided by details that are often buried in the ad text or only visible in the photos: the
same laptop model line spans several chip variants and RAM sizes whose new prices differ by
multiples. A reference for the wrong variant is worse than none. So this record depends on the
spec extraction another agent is building (working name `kleinanzeigen-specs`), and only on two
of its outputs: a **`productKey`** (a normalised identity string for the product variant) and a
**completeness verdict** (are the variant-deciding fields known?). It assumes nothing else about
that work, and nothing here is built before it exists.

What "highly restrictive" means, from what was **measured on 2026-11-04** (MakerWorld, the only
restrictive site tried so far):

| Browser | Result |
|---|---|
| Stashling's Chrome profile **driven over CDP** (`stashling collect`, `--remote-debugging-port=0`, `cmd-collect.js:63`) | Cloudflare challenge after a few page opens |
| The same profile started **without** a debugging port (`collect --login` mode) | the owner's Likes page opened fine |
| The owner's ordinary Chrome | always works |

What that does **not** show: which signal triggered the challenge. The CDP run differed from the
plain window in two ways at once — a debugging port with an attached client, *and* several page
opens in quick succession — so "CDP is the trigger" is the leading explanation, not an isolated
cause. idealo has **not** been tried at all; that it behaves like MakerWorld is an
**expectation** (a search snippet, unverified, reports idealo.de behind Akamai bot management).

## Decision

**1. The flow — five steps, three of them the owner's.**

```
 ad in the collection ──► spec extraction (kleinanzeigen-specs): productKey + completeness
                                │ complete enough?
                     no ◄───────┴───────► yes
   explorer: "Spezifikation              explorer: link "idealo-Preis nachsehen"
   unvollständig: <field> fehlt"          (a plain search URL built from the spec)
                                                 │  OWNER clicks — opens in the owner's own browser
                                                 ▼
                                    OWNER picks the right product page on idealo
                                                 │  OWNER clicks the Stashling button
                                                 ▼
                             extension (dom-active-tab) reads the visible values of THAT page,
                             OWNER confirms the productKey it maps to  ──►  price reference
```

- **Step 1 — the gate.** The explorer offers the link only when the spec extraction says the
  ad's variant-deciding fields are known. Otherwise it says which field is missing — the owner
  can read the photos and add it by hand (how a hand-added spec counts is the spec work's
  decision, Q7). No link for an incomplete spec, because a search for "the model line" returns
  every variant and invites the wrong pick.
- **Step 2 — the link is a link.** A plain `<a href target="_blank" rel="noopener noreferrer">`
  to idealo's search with a query built from the spec's fields only (brand, model, variant
  fields such as chip, RAM, storage) — never ad text, seller, place or price. The explorer does
  not fetch it, prefetch it, or check it; the owner's click opens it in the owner's browser.
  `noreferrer` keeps the explorer's local address out of idealo's logs. **The search-URL format
  is not known here** (idealo.de could not be read); it is copied once from the owner's address
  bar after a search by hand, exactly as saved-search URLs are in GUIDE §4a — not guessed.
- **Step 3 — the owner decides identity.** The owner picks the product page. Stashling never
  picks the "first result", never follows a result list, never opens a second page.
- **Step 4 — one click, one page.** On the product page the owner clicks the Stashling button.
  The bundled `idealo` connector (ADR-0002) declares `dom-active-tab` for idealo **product
  pages only** and reads what the page visibly shows (§3). The host permission for idealo is
  requested at that click (a user gesture, ADR-0005), once.
- **Step 5 — the owner confirms the mapping.** After the capture the extension shows the
  `productKey` the spec extraction derives from the captured product name and spec line, next to
  the keys of the owner's ads, and asks which one this reference is for. The owner's choice is
  written to the reference item's **user zone** (`user.priceRefFor: [productKey]`) — owner data,
  never written by the connector (ITEM-CONTRACT §1). A key match proposes; only the owner maps.

**2. Where it runs: the owner's own normal Chrome, and nowhere else.** Not the Stashling CLI
profile under CDP, not the box, not a scheduled job, not a headless or second browser. The
extension must be installed in the owner's everyday Chrome for this (it is unpacked today; Q2).
A plain Stashling Chrome window **without** a debugging port is the fallback if the owner does
not want the extension in the everyday browser — it passed MakerWorld on 2026-11-04, which is
one observation, not a guarantee.

**3. What is stored: five visible values, nothing computed.** One Item per captured product page:

| Zone | Content |
|---|---|
| identity | `source: "idealo"`, `sourceId` = idealo's product id as it appears in the product URL (format read from the first real capture, not assumed), `kind: "product"`, `url`, `canonicalUrl` via the connector's `canonicalize` |
| facets | `title` = the product name as shown; `metrics.priceCents` = the current lowest price as shown; `times.observedAt` = the capture time |
| ext | `specLine` = the spec line as shown (verbatim text); `priceInclShipping` only if the page states it next to the price |
| user | `priceRefFor` — written by the owner in step 5, never by the connector |
| raw | the captured markup, local store only — real pages never enter a repository |

Not stored in v1: a thumbnail (so the box's picture cache, `driver/thumbs.mjs`, has nothing to
fetch from idealo), the price-history chart, offer lists, shop names, ratings, "historical low" —
a chart is not a visible value, and anything beyond the five is scope the owner did not ask for.
A missing value is omitted, never zero (ITEM-CONTRACT §3).

**4. Age is part of the fact.** Each capture is one observation with its date. There is **no
scheduled refresh** and no background re-check — a newer value exists only when the owner looks
again. The explorer always shows the age: "Neupreis (idealo, vor 23 Tagen): X €", the ad's price
as a share of it, and the link to look again. Beyond a cutoff (Q4) the line is shown greyed as
*veraltet*, not hidden: an old new-price is still information when it is labelled. If the
reference item reaches the box's store, the existing change log records a price change between
two captures as a `metric` event (`hosts/edge-linux/driver/history.mjs:76`) — expected from the
code, not tested for an item that arrives by import.

**5. Into the market plugin: beside the rating, not inside it.** `buildMarket` gains an optional
input of price references keyed by `productKey`; a group or ad whose `productKey` an owner
mapping names gets `newPriceRef: { priceCents, at, url, title, specLine }` from the **latest**
mapped capture. It is **not** fed into `rateAd`'s bands or `scoreAd`'s anchor in v1 — a new
price is not a used market price, and mixing them would change every rating silently (Q3). An
unmapped key shows nothing. Never a fuzzy title match.

**6. A challenge is the owner's to pass, and nothing is retried.** Because the owner is at the
page, a challenge is simply in front of the owner, in the owner's browser, like on any visit.
The extension's capture refuses a page that shows no product (zero product name and zero price
found) instead of storing an empty reference — that is how a challenge page or a consent wall
is told apart from a product, without knowing its markup in advance.

**7. What it must never do.** Fetch any idealo URL itself (no `detail-fetch`, no background
`fetch`, no prefetch of the search link); crawl search results, categories or listings; follow
click-outs or shop links; open more than the one page the owner is on; run on the box or on a
timer; run under CDP or headless; use an idealo account, a password or stored credentials (there
is no account); read e-mail (the Preiswecker needs an account anyway); solve, outsource or wait
out a challenge; rotate IPs or proxies.

**8. The first step needs the owner.** (a) The search-URL format, copied from the address bar
after one search by hand. (b) One saved product page (Save as, local only, in
`stashling-local/`), and a counts-only structural probe in `stashling-local/scratch/`: how many
candidate nodes for a product name, a price-like string, a spec line, a product id in the URL;
whether a challenge or consent marker is present. No titles, ids or prices leave that run.
(c) Only then a synthetic fixture modelled on the measured structure, the parser, its tests, and
a real-page coverage check kept local — the path the Kleinanzeigen connector took.

## Why not the alternatives

- **The Merkzettel (first draft).** Needs an idealo account the owner does not have and does not
  want, and a CDP-driven read the 2026-11-04 MakerWorld evidence argues against.
- **Stashling runs the search and picks the result.** That is a search crawl, and it moves the
  identity decision from the owner to a heuristic — the exact error this record exists to avoid.
- **Scheduled refresh of captured product pages (laptop or box).** Unattended automated reading,
  the clearest breach of the terms as last seen, and the access pattern most likely to be
  challenged. Age labelling covers the need honestly.
- **A scraping service or a third-party "idealo API".** Off-machine crawling — everything
  ADR-0007 rules out. No sanctioned consumer price API exists (research §2.3).
- **Geizhals instead.** Its `robots.txt` disallows the price-history parameter for all agents;
  its terms were not found. No better footing; the same owner-click flow would apply.
- **Only the owner's anchors.** Zero risk and already supported. Kept: the idealo line sits
  beside the anchor, never replaces it.

## Consequences

- One new bundled connector (`dom-active-tab`, product pages only), one optional host
  permission, one owner-written user-zone key, one optional market-plugin input. No Item-contract
  version bump (`metrics`, `ext` and `user` keys are open by design).
- A small piece of extension UI: the post-capture "für welches Produkt?" confirmation.
- A dependency on the spec extraction's `productKey` and completeness verdict; if that work
  changes the key's shape, mappings already in the user zone must be migrated with it.
- **The laptop-to-box gap.** The capture happens in the owner's laptop Chrome; the explorer and
  market run on the box (or on the laptop over `stashling-local/box`). Getting the reference item
  to the box is the same unsolved sync MakerWorld has once it leaves the box
  ([`docs/ROLLOUT-MINIPC.md`](../ROLLOUT-MINIPC.md), option (b)); today it is export → Import in
  the box's VNC Chrome (GUIDE §4c).
- **Terms risk is reduced, not removed.** idealo's terms as last seen (2020, second-hand) forbid
  automated reading without consent. A capture the owner triggers on the page the owner is
  viewing is the least automated variant there is — arguably saving what one looks at — but
  whether it is "automated reading" under that clause is **unclear**, and the 2025 terms were not
  read. With no account, there is no account to lose; the realistic consequence is unknown.
  Asking idealo for consent remains the only route that removes the question (Q1).

## Open questions — the owner's to answer

1. **Terms.** Is the owner-click capture acceptable to you given the unclear terms position, or
   do you want idealo's current terms (`idealo.de/legal/agb`) read in your browser first, or
   consent asked, or hand-entered anchors only?
2. **Which browser.** Install the Stashling extension in your everyday Chrome for this, or use a
   plain Stashling Chrome window without a debugging port?
3. **Rating.** Show the reference beside the used-price rating only (default), or let it become
   an anchor later, e.g. "used ≈ N % of new" per group — and who sets N?
4. **Age.** After how many days is a reference *veraltet* (proposal: 30, since nothing refreshes
   it automatically)?
5. **Explorer.** Should idealo items appear in "Alle" with their own source chip, or stay a
   reference layer only?
6. **One reference, several ads.** A mapping is per `productKey`, so every ad with that key
   shares it. Is that what you want, or should a mapping be per ad?
7. **Hand-added specs.** When a variant detail is only in the photos and you type it in, should
   that make the spec "complete enough" for the link? (A question shared with the spec work.)
