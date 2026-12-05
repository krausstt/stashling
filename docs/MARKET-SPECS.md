# Kleinanzeigen product specs

A price is only comparable with the price of the same product. A MacBook Pro with an M1 Pro and
16 GB is not one with an M1 Max and 32 GB, and the difference is often only in the description,
the site's attribute table or a photo. `packages/connectors/src/plugins/kleinanzeigen-specs.js`
reads what an ad states about its product; the market plugin attaches it to every ad and, on the
box, splits price groups by it. Tests: `packages/connectors/test/kleinanzeigen-specs.test.js`
against the invented ads in `fixtures/kleinanzeigen-specs/`.

## What text there is

| Source | Where it comes from | How often it is there |
|---|---|---|
| title | every tile | always; capped at 65 characters, so at the cap the last word can be cut |
| description (snippet) | the tile's `summary` | most watched ads; about 100 characters, ending "…" |
| description (full) | a detail fetch (`summary` without "…"), or `ext.description` from the migration | rare: a later tile sweep overwrites `summary` with the snippet again and replaces `ext` |
| attributes | `ext.attributes` from a detail fetch ("Zustand", "Art") | rare, same reason |
| images | only the tile thumbnail URL | never read |

So today the title carries almost everything. The migration keeps the companion's full
description as `ext.description` (it was only in `raw`, which the box's slim export leaves out),
and the extractor also reads it from a migrated `raw` record when it has one. Keeping detail-only
fields across a later tile sweep is WORKLOG open decision 2, not something this module can fix.

## The model

Each field is `{ value, source, confidence, match, sources?, inferred?, … }`. `source` is
`title`, `description`, `attributes` or (reserved) `image`; `match` is the text it came from.

| Category | Detected by | Fields |
|---|---|---|
| `mac` | a Mac line in the title | brand, line (macbook-air / -pro, mac-mini, mac-studio, imac, mac-pro), screenInch, chip (M1–M5 + tier base/Pro/Max/Ultra), cpu (Intel/AMD), cpuCores, gpuCores, ramGb, storageGb, year, purchaseYear, colour, keyboardLayout, batteryCycles, batteryHealthPct, condition, damage, modelNumber (A-number), partNumber |
| `laptop` | a laptop word in the title | the same without line and chip |
| `computer` | a mini PC, NAS, desktop or single-board word, or a stated RAM size on anything that is not a phone, tablet, console or graphics card; a GPU name (RTX, GTX, Radeon) counts as the computer's part only next to both a computer word and a RAM size | brand, model (the first model-like token within three after the brand, a split series prefix joined: "TS 0815" = "ts-0815"; inferred), cpu, ramGb, storageGb, condition, damage |
| `other` | everything else | brand, ramGb and storageGb (labelled only), sizeInch, condition, damage |
| `accessory` | the market's accessory verdict | brand, condition |

`productKey` is built only from fields that were found, e.g.
`apple-macbook-pro-14-m1pro-16gb-512gb`, or `apple-macbook-pro-15-intel-i7-2017-16gb-512gb` for
an Intel Mac. `completeness` says which fields a price lookup still needs (a Mac mini needs no
screen). A listing of several devices gets no key: two Mac lines, "2x", or a Mac next to an iPad,
iPhone, Apple Watch or AirPods that is for sale too (not one named after "für" or "wie"). A
`computer` key is `<brand>-<model>-<cpu>-<ram>-<storage>` from what was found.

## Rules

1. **Empty beats fabricated.** The one inference: an "M1" with no tier word is the base chip,
   marked `inferred` and replaced by any stated tier. A RAM size Apple never sold with that chip
   raises a `ram-not-offered` warning; it changes nothing.
2. **Conflicts are reported.** Different values from different places leave the field absent and
   list every value in `conflicts`. Only the line is kept from the title, because descriptions
   name other devices. "MacBook" vs "MacBook Pro", inferred vs stated tier, "englisch" vs "US"
   refine each other and are not conflicts.
3. **Wrong phrase, not the item's.** Ignored: values after compatibility and comparison words
   ("für", "passend", "kompatibel", "statt", "als", "vs", "gegen", "früher"), extras ("inkl.", "+",
   "dazu", "zusätzlich", "Lieferumfang"), ranges and bounds ("bis zu", "8–16 GB", "erweiterbar
   auf", "max." — but not the chip's "Max"), negations ("ohne SSD", "frei von Dellen"; a negation
   reaches its noun and no further, so "ohne SSD 8GB RAM" keeps the RAM), counts ("2x 4TB" are drives), storage
   that is not the machine's ("64GB USB", "externe SSD", "SD-Karte"), rated battery cycles
   ("auf 1000 Zyklen ausgelegt"), purchase dates ("gekauft im März 2023" → purchaseYear), the M.2
   slot ("M2 NVMe"). Purchase years also after a month ("aus Mai 2026") or a quarter ("Kauf ca. im
   3. Quartal 2024"); a year run into the next word ("2023Akku") is split first.
4. **Unlabelled numbers count only in the title.** "16/512" and "32GB 1TB" are read there (TB is
   storage; above 128 GB is storage; up to 96 GB is memory; 128 is left alone). A description
   needs the label ("32 GB RAM", "SSD: 1 TB").
5. **Cut once, and only where something was cut.** A title is cut only when it is AT the site's
   65-character limit; a snippet is cut where its "…" stands, between words. The last word stays.
   A match touching that end is dropped only when the last token is a stub of one or two letters
   ("1TB S") or the value could still grow: an untiered chip ("M3" → "M3 Max") or a bare "Neu"
   ("Neuwertig"). A whole last word ("Displayschaden", "40-Core GPU", "Silber") counts.
6. **The stronger phrase wins its span.** "sehr gutem Zustand", "Zustand ist sehr gut" and "very
   good condition" are very-good, never also good; "Neu" alone in a title is new, "Akku neu",
   "neu gekauft" and "wie neu" are not.

## The market sidecar

`market.json` gains, without changing anything that was there:

- `byItem[id].spec`: `{ v, category, multiItem?, fields, conflicts?, warnings?, productKey,
  completeness?: { score, missing }, text: { title, description: full|snippet|none, attributes,
  images } }`.
- With `splitBySpec` (the box's default; the plugin's default is off for parity with
  grosse-kleinanzeigen): in a family whose watched ads show at least two different COMPLETE specs
  (Mac: line, chip and RAM all known), a spec with at least `minEvidence` (3) asking prices of its
  own becomes a group `<family>~<spec>`, e.g. `macbook-pro~macbook-pro-m2max-96gb`, with
  `family`, `specKey`, `spec` and its own median, score context and rating, unless that would
  leave one of its ads in a bundle variant too thin to rate. Everything else stays in a group
  under the family id: thin specs, partial keys (RAM or chip unknown), ads with no spec and
  accessories. That group is rated against the WHOLE family, as without the split: its
  `comparison` is `{ scope: 'family', note: 'Vergleich über ähnliche Konfigurationen', n, stats }`
  and its ads' `priceRating` has `basis: 'family-median'` and the same note, while `byItem[id].spec`
  still shows the ad's own spec. So a split adds ratings and never removes one.
  `byItem[id].family` names the family. An anchor applies to the id it was set for: a family
  anchor prices only the family group, never a split-off spec.

  Why: the first version split every spec, and on the owner's watchlist that turned 62 groups
  into 82, 15 of 24 split groups were single ads, unknown-RAM keys formed groups of their own and
  rated ads fell from 29 to 26. With the rule above the same data keeps 62 groups and 29 rated
  ads: no spec there has three asking prices yet (most watched Macs have ended).
- `settings.splitBySpec`; `stats.specs`: `{ byCategory, withProductKey, completeForPrice,
  withConflicts, splitFamilies, splitGroups }`.

## Images (designed, not built)

When a price field is missing and the ad has photos, the answer is often in one of them: an
"Über diesen Mac" screenshot, a box label, a sticker. A later **box plugin**, never the
extension and never a dependency of this module, could read them:

- **Opt-in per owner**, off by default, with a per-sweep budget (e.g. at most 20 images, only
  for watched ads whose `completeness.missing` is not empty, only images not read before; the
  image hash is the cache key).
- **Two engines, cheapest first**: local OCR (Tesseract on the box, no network, seconds per
  image, free) for text screenshots and labels; a vision model only if the owner configures one,
  with a hard monthly cost cap and the image sent nowhere else. Expected cost for a vision model:
  one image ≈ one short request; at 20 a sweep the cap, not the model, bounds the bill.
- **Provenance**: every value it adds is `source: "image"`, with `match: "image #n"` (the photo's
  position in the ad) and the OCR'd text line.
- **Never overriding text silently**: an image value that differs from a text value is a
  conflict like any other and leaves the field absent; it only fills a field no text stated.
- **Same images, same answer**: results are stored by image hash, so a re-sweep does not pay
  twice and a changed photo is read again.
- The ad's photos are fetched only in the owner's own session and at the detail-fetch pace; no
  captcha or bot check is ever bypassed.
