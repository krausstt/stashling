# Kleinanzeigen Companion export fixture

A synthetic export from grosse-kleinanzeigen ("Kleinanzeigen Companion"), for the one-time
migration in `packages/connectors/src/migrate/kleinanzeigen-companion.js`. Tested by
`packages/connectors/test/migrate-kleinanzeigen.test.js`. Read
[`docs/FIXTURES.md`](../../docs/FIXTURES.md) first; its rules apply here unchanged.

**Every value is invented.** Only the STRUCTURE follows a real export: the `{ads, settings,
watches}` top level, the per-ad keys, `priceHistory: [{price, ts}]`, the watch `listings` map.
Ids are `90000000xx` (ads) and `90000001xx` (watch-only listings), the place is 10115 Berlin
Mitte, titles start with "Synthetik", timestamps sit around 2025-10-30. Prices are whole EUROS,
as the companion stores them; the mapper writes integer cents.

The owner's real export is shopping history and never enters this repository. It is measured
locally, outside the repo; only counts and coverage are reported.

## What each row encodes

| Row | Encodes | Expected mapping |
|---|---|---|
| `9000000001` | active, `attributes`, `lastChecked`, 3-step `priceHistory` 900 → 850 → 800 | `priceCents` 80000; 2 `metric` events (first entry is the baseline); `ext.attributes` + `ext.detailCheckedAt`; liveness checked at `lastChecked` |
| `9000000002` | price cut: `price` 475, `oldPrice` 490, history 490 → 475 | `oldPriceCents` 49000; 1 `metric` event |
| `9000000003` | `deleted`, `endedAt` after `firstSeen` | `liveness: gone` + `saleState: deleted`; `sale` and `liveness` events at `endedAt`; still `listed` |
| `9000000004` | `reserved` AND `unlisted` | `live` + `saleState: reserved`, `membership: unlisted`, list kept; one `sale` event; no tombstone |
| `9000000005` | giveaway, `price: 0` | `priceCents: 0` present; `giveaway: true` |
| `9000000006` | no `price` key (bare VB), price only in the description | NO `priceCents`; `giveaway: false`; no metric event |
| `9000000007` | `deleted` + `unlisted`, `endedAt == firstSeen` (first seen already deleted) | gone, unlisted, and only a `new` event — no invented transition |
| `9000000008` | `locationText` with a terminated `&#8203;`, a literal U+200B, an UNterminated `&#8203` (the form real exports carry) and doubled/trailing spaces; ALSO in watch `w-synth-1` | cleaned exactly as the connector cleans page text: `&#8203;` → U+200B, `&#8203` and U+200B kept, whitespace collapsed; one item on `watchlist` + `companion-watch:w-synth-1`, earliest first sighting |
| `9000000009` | record whose `id` does not match its key | skipped: `id-does-not-match-key` |
| watch `w-synth-1` | `local` + `nationwide`; 2 listings | own list `companion-watch:w-synth-1` — the companion merges the hits of both searches, so neither `search:` id is exact |
| `9000000101` | watch-only listing, `ended` / `endedHow: deleted`, `endedPrice` 22 | `liveness: unknown` (the companion also calls a failed fetch "ended"), `priceCents` 2200, still `listed` |
| watch `w-synth-2` | `nationwide` only | the connector's own id `search:synthetik-tisch-eiche/k0` |
| `9000000102` | watch-only listing, `ended` / `endedHow: reserved`, `endedPrice` 140 | `live` + `saleState: reserved`, `priceCents` 14000 |

The test also rewrites row `9000000003` in memory so that `lastChecked == lastSeen` (the
companion's own detail check was the last word, and that check writes `deleted` for a blocked
fetch too): it must come out `liveness: unknown`, no `saleState`, and no transition events.

`settings` carries `locationId`, `radiusKm` and a DIFFERENT `lastSeenRadius`, as real exports do
— the reason a local search's URL cannot be rebuilt with confidence.

Not registered in a `MANIFEST.json` yet; see the migration's report.
