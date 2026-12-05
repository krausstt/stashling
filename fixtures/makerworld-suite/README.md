# makerworld-suite migration fixtures

Input for `packages/connectors/src/migrate/makerworld-suite.js`, the one-time import of the
suite scraper's exports. Every value here is **synthetic**. The real exports are somebody's
library and stay local; only their *structure* was copied: the key set, the types, and the
places where the suite's `num()` wrote 0 for "missing".

Not yet registered in a `MANIFEST.json`, so `npm run fixtures` will warn that this directory is
unverifiable. That is known and intended for now.

## `likes.fixture.json` — catalogue contract v1

A JSON array of five model records, the shape `parseDesign()` in
`makerworld-suite/scraper-extension/parser.js` emits.

| modelId | Encodes |
|---|---|
| `9000001` | Shares id, titles and counters with the connector's `detail.fixture.html`, but its **print-profile numbers and ids are invented** (`7000009xx`): the connector fixture's profile carries one real model's id and print fingerprint, and this file must not be a second copy of it. The parity test therefore does not use this record; it exports the connector fixture's design at test time through a port of the suite's `parseDesign()`. One rated profile, one **unrated** (`rating: null`, `ratingCount: 0`). |
| `9000102` | Only an unrated profile, so `metrics.bestRating` must be **absent**, not 0. `modelFileCount: 0`, the suite's "unknown or zero", which must be dropped. A `/de/` URL and a second list (`collection:…`). A summary with encoded quotes that the connector's stripper decodes. |
| `9000103` | **AMS needed on every profile**, so `printableWithoutAms` is false. On `downloads` only, with `likeOrderIndex: null`, so it gets no `order.likes`. |
| `9000104` | **No print profiles at all**: no print-time, plate or rating metrics, and `printableWithoutAms` false. It shares a `likeOrderIndex` with `9000105`, as real multi-session scans do. |
| `9000105` | `cyberBrick: true`. A `userMeta` with a **note**, a printed mark, a Bambu task id, the additive keys consuming apps write (`buildingBlock`, empty `userTags`/`links`), and a key nothing knows (`futureKey`, with nulls and empty strings inside). All of it must land in the user zone exactly as it is. Scraped in a different month, so its history event files elsewhere. |

## `thumbs.fixture.ndjson` — thumbnail bundle v1, already gunzipped

One JSON object per line, `{modelId, mime, b64}`, base64 with no `data:` prefix.

1. a 1×1 PNG for `9000001`
2. a 1×1 GIF for `9000105`
3. **hostile**: `text/html` carrying a `<script>`, which must be refused while the other two
   still import

The gzip layer is not in the fixture because the mapper never sees it: gunzipping is the host's
job, and keeping it out keeps the mapper pure.
