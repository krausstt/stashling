# Kleinanzeigen market fixture

Synthetic Stashling items for the market plugin in
`packages/connectors/src/plugins/kleinanzeigen-market.js` (product groups, accessory detection,
the deal score, price rating, price-drop alerts, "search similar" links, the sell-side reference).
Tested by `packages/connectors/test/kleinanzeigen-market.test.js`. Read
[`docs/FIXTURES.md`](../../docs/FIXTURES.md) first; its rules apply here unchanged.

**Every value is invented.** Only the SHAPE follows the box's slim export: one `type: "item"`
object per Item as the kleinanzeigen connector writes it (`metrics.priceCents`, `ext.saleState`,
`liveness`, `membership`, `lists`), plus change-log events as `hosts/edge-linux/driver/history.mjs`
writes them. Ids are `10000000xx`, the place is 10115 Berlin Mitte, every title starts with
"Synthetik", timestamps sit around 2025-10-30. Prices are integer cents.

The titles are generic on purpose. The plugin's real taxonomy is tuned on its owner's watchlist
and is never committed; these items are classified by the plugin's built-in generic example
rules (`EXAMPLE_RULES`).

## What the rows encode

| Ids | Encodes |
|---|---|
| `…01`–`…06` | the laptop family: different specs, one group. `01` has a struck-through old price, shipping, VB, condition and extras in the summary; `02` a distance and a structured `zustand` plus a cut in the change log; `03` reserved; `04` a giveaway (0) with risk words; `05` deleted with a cut in the log; `06` unlisted with an old price |
| `…11`–`…14` | printers at 190 and 180 € and two printer plates at 9 and 10 € (accessories via the printer-brand gate); `13` has an old price, `14` a cut in the log |
| `…21`–`…24` | one product in three package variants (2 batteries + remote, combo, bare); `23` was cut and then raised again; `24` has liveness `unknown` |
| `…31`–`…33` | three one-offs no rule knows, all category `other`: they fold into one "Weitere Artikel" group |
| `…34` | a lone one-off in `cameras`: keeps its own name |
| `…35` | "Smartphone": a phone, not smart home; last seen 10 days before the others |
| `…41`–`…49` | one saved search (`search:10115/synthetik-tisch/k0l3331r12`, location id 3331): three asking prices, three ended (two deleted, one reserved), a deleted giveaway, an `unknown`, an accessory; `43` has an old price but is not on the watchlist |
| `youtube:synthetik01` | another source: ignored |

`now` is one day after the items' last sighting; `since` (the previous build) is 90 minutes
before it, so only the cut on `…02` is new.
