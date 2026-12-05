# Second-brain recon, 2026-10-30 (condensed)

This is the evidence behind phase 7 (branch `second-brain`) and
[ADR-0008](../decisions/0008-knowledge-graph-is-a-derived-layer.md). On 2026-10-30 six read-only
recon tracks ran: openbrowsertabs' graph design, its algorithms, its acquisition and UX, every
module's vision, the fit with Stashling, and prior art for personal knowledge graphs. An
adversarial pass then re-opened the recon's citations and reported what was wrong, missed or
overstated. Its corrections are folded in below and marked **[check]**.

The raw outputs were working files of one session and were not kept. This file is what survives
of them, so a later session can work without re-running the recon.

**How to use it.** The backlog lives in [vision.json](../vision.json) (`npm run vision` prints the
scorecard). Every open item below names the criterion id that tracks it. This file says why a
criterion exists and what it rests on. Where the two disagree, vision.json and the code win; this
file is a snapshot.

**Conventions.**
- `obt/` is [openbrowsertabs](https://github.com/krausstt/openbrowsertabs) at `df3d8ba` (public).
  `<app>` is `obt/app/src/main/kotlin/io/github/krausstt/openbrowsertabs/`, and `<core>` is
  `obt/core/src/main/kotlin/io/github/krausstt/openbrowsertabs/core/`. Design docs are cited by
  date: `07-19` is `obt/docs/design/2026-07-19-second-brain-architektur.md`, and `graph-schema` is
  `obt/docs/design/2026-08-09-graph-schema.md`.
- Unprefixed paths are in this repository. The recon started at `aa7cf0a`, but `packages/graph`,
  the openbrowsertabs connector and the URL parity fix all came later, so line numbers here were
  re-checked against `aebbd94` (branch `second-brain`) and may have moved since.
- grosse-kleinanzeigen, makerworld-suite and actually-watch-later are private. They appear here
  only by name and through their vision.json criteria.
- A claim marked "(recon claim, unverified)" comes from a recon track and was not re-checked,
  either by the adversarial pass or against the code.

## 1. openbrowsertabs' graph design

openbrowsertabs designed a typed property graph in SQLite in which every attribute and every
edge records who asserted it (`07-19`, `graph-schema`, DDL in `<app>data/GraphSchema.kt`). The
tables exist since migration v6. Almost nothing writes them.

### 1.1 Nodes and tables

| Node / table | Where defined | Built? |
|---|---|---|
| `link` entity: `entities(id, kind, canonical_key, label, link_id, created_at, updated_at)`, `UNIQUE(kind, canonical_key)` | `GraphSchema.kt:30-41` | The only kind ever created, and only by the one-time v6 backfill (`GraphSchema.kt:173-198`) |
| Model (HF repo path), Repo (GitHub org/repo), Series (model family) | `07-19:92-95` | Specified only |
| Organisation (`org:nvidia`) | `07-19:93-94`, `graph-schema:35-36` | Only in the web demo, as a node field (`obt/web/build_demo_data.py:318-321`) |
| Standard/topic (`standard:mcp`) | `07-19:94-95` | Only as `vocab` rows, never as entities (`GraphSchema.kt:136-153`) |
| Open kinds: person, place, ingredient... | `graph-schema:28-37`; `kind TEXT NOT NULL` | No creator. Rationale: new kinds are data, not a migration |
| `entity_attrs(entity_id, key, value_text, value_num, value_time, source, confidence DEFAULT 1.0, observed_at)`, `UNIQUE(entity_id, key, source)` | `GraphSchema.kt:47-64` | Written only by the backfill (`saved_at`, `host`) |
| `edges(src_id, dst_id, type, weight DEFAULT 1.0, directed DEFAULT 0, evidence, source NOT NULL, confidence, created_at)`, `UNIQUE(src_id, dst_id, type, source)` | `GraphSchema.kt:66-85` | Never written by app code |
| `vocab(kind, term, canonical, source, hits, added_at)`, `UNIQUE(kind, term)`; 37 seed terms (17 standard, 10 form, 10 topic) | `GraphSchema.kt:87-102, 135-165` | Seeded, never read or matched |
| `clusters(id, label, method, run_id, size)`, `cluster_members(cluster_id, entity_id, score)` | `GraphSchema.kt:104-125` | Written by export only (`method='local_tags'`, `<app>LinksViewModel.kt:445-454`); never read |

### 1.2 Edge types

| Type | Dir. | Weight | Creator | Status |
|---|---|---|---|---|
| `similar_to` | no | cosine | App: TF-IDF top-3, ≥0.08, written to `links.related_ids`, not to `edges` (`<core>TextSimilarity.kt:41-46`, `<app>enrich/EnrichmentWorker.kt:163-166`). Cloud batch: MiniLM top-6, ≥0.35 (`obt/batch/enrich_batch.py:31-33, 160-186`). Demo: TF-IDF top-4, ≥0.08 | App: live, but outside the graph tables. Cloud: no importer |
| `supersedes` | yes | 1.0 (demo) | Specified from HF `new_version` / `base_model_relation` (`07-19:118-124`); a weaker heuristic outside HF, flagged as a suggestion | Demo only, from a hard-coded list (`build_demo_data.py:269-272, 363-367`) |
| `discusses_same_standard` | no | strong: `min(1, 0.45 + 0.2·shared)` | Specified as an Aho-Corasick gazetteer over 100-300 terms (`07-19:125-128`) | Demo only, as a plain substring test (`build_demo_data.py:324-326`) |
| `same_organization` | no | weak: 0.2 | URL path of huggingface.co / github.com (`07-19:116-117`) | Demo only (`build_demo_data.py:377-381`) |
| `cites` | yes | - | A saved link's URL found in another item's cached text (`07-19:129-130`) | Not built |
| `same_series`, `authored_by`, `same_cluster` | `same_series` no; others not stated | - | Listed in `graph-schema:47`; `same_series` is undirected in `07-19:103`. `graph-schema` gives no direction for any of the three | No creator |

**[check]** Only `build_demo_data.py` produces `supersedes`. The live in-browser path
(`obt/web/app.js:66-88`) produces only `similar_to`, `discusses_same_standard` and
`same_organization`. The demo's `obt/web/data.json` has 70 nodes and 208 edges: 148 `similar_to`,
49 standard, 8 org and 3 `supersedes`.

### 1.3 Provenance model

- Sources coexist and never overwrite each other: `UNIQUE(entity_id, key, source)`. On read the
  order is `user > cloud_batch > local_llm > local_rules` (`graph-schema:62-84`,
  `GraphSchema.kt:21`). This has four effects: a cloud run cannot destroy hand curation, runs are
  idempotent, "how does the app know?" has an answer, and a bad source can be deleted on its own.
- There are three typed value columns, so "published before 2024" stays a SQL comparison
  (`graph-schema:58-60`).
- The local↔cloud interchange is JSONL. The app accepts exactly `meta/attr/edge/cluster/vocab`
  and ignores everything else. The cloud sees only ids, never device identifiers
  (`graph-schema:102-129`). **[check]** The recon first read this as "accept only meta and node";
  the cited lines say the opposite.
- The local path must work without the cloud. The cloud improves results but replaces nothing
  (`graph-schema:146-147`).

### 1.4 Design decisions, and how settled they are

**[check]** `07-19` describes its own status as "research done, architecture recommendation,
build not yet approved" (`07-19:3`). Its §6 leaves four questions open: ordering, gazetteer
ownership, the NotebookLM trigger and the digest target (`07-19:225-232`). Items 3-6 below are
recommendations, not decisions.

1. Organisation and topic are separate edge types with different weights. A real-data check
   found one company's agent framework and speech model linked only by the company
   (`07-19:30-43`; `obt/README.md:82-87`). *Adopted* as ADR-0008's typed edges.
2. Empty beats fabricated: below threshold, show nothing (`obt/README.md:95-96`). *Adopted.*
3. No collaborative filtering, because there is one user. Sequential recommenders contribute
   only the idea that an event triggers retrieval (`07-19:52-61`).
4. Serendipity = relevance × unexpectedness. MMR runs only after a relevance cut, plus
   Seren2vec-style walks for "structurally close, other cluster" (`07-19:63-72`).
5. Two modes: Context-on-Sight (precision, no diversity boost) and a weekly digest or
   brainstorm (MMR plus sampling beyond one hop) (`07-19:74-80`).
6. Extraction is rule-based first: URL parsing, HF metadata, gazetteer, then `cites`.
   GLiNER and small LLMs come later (`07-19:108-135`). SQLite with recursive CTEs; KùzuDB
   rejected as archived (`07-19:137-148`; the archival itself is a recon claim, unverified).
7. The gazetteer lives in a table, not in code. It is seeded from code, grown by the cloud and
   by user tags, and `hits` allows pruning (`graph-schema:86-100`).
8. Cloud batch: GitHub Actions in a private data repo, with embeddings computed on the runner,
   so no inference provider sees the data (`obt/docs/design/2026-08-14-cloud-batch.md:6-44`).
   Multilingual MiniLM, because the corpus is half German (`enrich_batch.py:30-31`). HDBSCAN,
   with agglomerative clustering as fallback (`enrich_batch.py:103-125`).
9. Top-k pairs are canonicalised rather than dropped when `src > dst`, because top-k is
   asymmetric and the old code lost real edges (`enrich_batch.py:160-168`). *Adopted* as
   `topKPerNode` in `packages/graph/src/graph.js`.
10. Hand-written note and summary outrank scraped text in the embedding input, and the note is
    repeated (`enrich_batch.py:65-85`). Clusters are capped at 50 members because, in obt's
    words, NotebookLM loses citation quality well below 100 sources (`<core>Clustering.kt:14-15`;
    the claim about NotebookLM is a recon claim, unverified).
11. Target end state (2026-08-21): on-device embeddings (granite-278m, ONNX). Sync then goes
    away and the cloud only serves a BYOK digest
    (`obt/docs/design/2026-08-21-sync-betrieb.md:110-130`).

### 1.5 Built versus dead

- `GraphStore` has 14 methods. Only `entityIdForLink` and `replaceClusters` have callers
  (`<app>LinksViewModel.kt:446-451`). The other 12 have none: `upsertEntity`, `putAttr`, `attrs`,
  `putEdge`, `edgesOf`, `edgeCount`, `vocabTerms`, `learnTerm`, `countVocabHit`, `vocabSize`,
  `clusters()` and `clusterLinkIds` (`<app>data/GraphStore.kt:26-193`).
- No entity is created for a link saved after v6. On a fresh install the backfill runs against
  an empty `links` table (`<app>data/LinkStore.kt:72-98, 121-125`), so `entityIdForLink` returns
  null and every export empties `clusters`.
- The backfill's KDoc says TF-IDF associations become `similar_to` edges. The body inserts none
  (`GraphSchema.kt:167-171` against `:173-198`).
- `related_ids` was planned to be replaced by `edges` (`07-19:140-141`). It was not, and it is
  still the live association store.
- There is no parser for `enrich.jsonl`, so cloud output never reaches the phone
  (`cloud-batch.md:112-114`). The batch emits no `attr` records although the format specifies
  them, and its meta line has no generation counter (`enrich_batch.py:218-248`). **[check]** Edge
  records carry no per-record `source` or `directed`. The source is on the meta line only, so an
  importer must carry it down.
- **[check]** The graph layer has no tests. Unit tests exist only in `obt/core`. CI runs
  `:core:test :app:assembleDebug` (`obt/.github/workflows/android.yml:28`). The batch's "tested
  with synthetic embeddings" (`cloud-batch.md:89-93`) is not committed.
- **[check]** Deletes do not cascade (`LinkStore.kt:641-643`; there are no foreign keys), and
  export takes only `status='open'` links (`LinksViewModel.kt:438`). Archived links never reach
  the export, which contradicts the "stored forever" vision (`07-19:15-17`).
- **[check]** There are three gazetteers and they diverge. The Android seed
  (`GraphSchema.kt:138-142`) and the demo list (`build_demo_data.py:276-280` =
  `obt/web/core.js:178-180`) share only 11 of 17 "standard" terms. Both demos match with plain
  substrings, so "rag" and "asr" also match inside unrelated words. The batch hard-codes vocab
  kind `topic` (`enrich_batch.py:237`), so it can never grow the `standard` vocabulary.
- The README is stale in both directions (`obt/README.md:70-72, 182-184`). The two Stashling
  documents that already describe these tables as dead code are accurate:
  `docs/ITEM-CONTRACT.md` §5 and `docs/decisions/0003-source-precedence.md:51-61`.

**Consequence for Stashling:** there was a design to build and no data to migrate.

### 1.6 Mismatches with Stashling

| Point | openbrowsertabs | Stashling | Tracked by |
|---|---|---|---|
| Source names | `user, cloud_batch, local_llm, local_rules` | `user, connector, import, cloud, local-model, rules` (`packages/core/src/precedence.js:29-36`). The relative order of the four shared sources is the same | `kg-provenance-mapping` (decision) |
| Unmapped `cloud_batch` | - | An unknown source ranks last (`precedence.js:42-45`) | same |
| Tie-break | Row order of the cursor (`GraphStore.kt:74`) | `observedAt` DESC, then `confidence` DESC (`precedence.js:94-103`) | - |
| Subject of attrs | any `entity_id`: org, standard, person | `itemId` only. `exportAll` drops attrs about non-items (`extension/sw.js:316-317`) | ADR-0008 avoids it: the graph is a projection |
| Value columns | several may be set at once | exactly one (`precedence.js:47-77`) | - |
| Edge, vocab and cluster records | first-class | none. Interchange is `meta/item/attr/signal` (`packages/core/src/interchange.js:89-95`). **[check]** Unknown lines are collected and counted (`interchange.js:94`, `packages/cli/src/cmd-import.js:83-86`), not silently dropped | `core-unknown-record-types-forward-compat` |
| Time stamp on edges | `created_at` | `observedAt` | `kg-provenance-mapping` |
| Generation counter | planned, not built | in `meta` | - |
| Imported `user` rows | - | **[check]** The recon claimed imports are restamped `import`. They are not: `interchange.js:170` keeps the row's source, so an imported `user` row competes with the local human on `observedAt`. The CLI help text promises the opposite | `core-import-cannot-outrank-local-user` (decision; WORKLOG open decision 8) |

## 2. openbrowsertabs' algorithms and their port status

The authoritative spec is `<core>`: Kotlin, pure apart from `PageFetcher`, `RedirectResolver`'s
default fetcher and `Enrichment`, with tests in `obt/core/src/test`. **Do not port from
`obt/web/core.js`.** It calls itself a demo-only third implementation and has at least 25 drifts:
WHATWG URL parsing, `encodeURIComponent` (space becomes `%20`, not `+`), no travel category, an
ASCII-only tokenizer, a 50-word stoplist and a hard-coded unseen-term IDF of `ln 71 + 1`
(`obt/web/core.js:142-160`). The drift count is the recon's; the three items named here were
re-checked.

| obt algorithm | Parameters | Stashling |
|---|---|---|
| `UrlNormalizer.normalize` (`<core>Urls.kt:136-151`) | Tracking params `utm_*`, `gad_*` plus 18 exact names; AMP host and leftovers; YouTube keeps only `v`; trailing `.amp`, `/amp` and `/` stripped; https forced; fragment dropped | **Ported** as `canonicalizeUrl` in `packages/core/src/url.js`. All 14 `UrlNormalizerTest` vectors pass verbatim (`packages/core/test/url.parity.test.js`; `core-url-parity-table`). The global `.amp` strip was fixed (now `/g`, `url.js:187`). Deliberate divergence: up to 3 nested unwraps (`url.js:27`). Remaining drifts, re-probed with Node against `url.js` at `aebbd94` and unchanged by the parity fix (Python values from the recon's probes; Kotlin inferred from code reading, never run): `''` gives `''`, not `https:///`; `%-1` is not decoded (a query `a=%-1x` becomes `a=%25-1x`), which matches Python's `unquote`; Kotlin's `toIntOrNull(16)` accepts the sign, so Kotlin is the outlier; `~*` give `%7E*` where Python `quote_plus` gives `~%2A`; a tab inside the host is kept, where Python strips it |
| `LinkParser.extractUrls/parse` (`<core>LinkParser.kt:15-35`) | `https?://\S+`, trailing `.,;` trimmed, first occurrence wins | **Ported** as `extractUrls` in `packages/connectors/src/openbrowsertabs.js` (`obt-dedup-after-normalization`) |
| `RedirectResolver` + `resolveIfShortened` (`<core>RedirectResolver.kt:17-80`) | 18 shortener hosts, `maxHops=5`, 4 s timeouts, injectable fetcher | **Not ported.** Untracked: no criterion |
| `Categorizer.categorize/topics` (`<core>Categorizer.kt:62-118`) | 12 categories, first match wins on raw netloc; 9 topic regexes, substring-based ("rag" in "storage", "git" in "digital") | **Not ported.** Untracked, although WORKLOG phase 7 calls it an `open` criterion; vision.json has none. Imported items keep obt's own `category` |
| `TextSimilarity.topRelated` (`<core>TextSimilarity.kt:17-79`) | tokens `[^\p{L}\p{N}]+`, ≥3 chars; 75 DE+EN stopwords (76 literals, `was` twice; `text.js`'s "88-word" comment is wrong); `idf = ln((n+1)/(df+1)) + 1`; L2 norm; `k=3`, `minScore=0.08` | **Ported** as `topRelated`, `tokenize`, `tfidf` and `cosine` in `packages/graph/src/text.js` (`obt-relate-empty-beats-fabricated`). Additions: umlauts folded to `ae/oe/ue/ss`, all-digit tokens dropped. `buildGraph` uses its own `similarMin 0.12`, `perNodeK 8` and document-frequency caps (`maxDfFraction 0.3`, `maxTermDegree 150`; `graph.js:50-59`) |
| Site boilerplate (`obt/README.md:124`; `<app>data/LinkStore.kt:265-292`) | description excluded from the similarity corpus; a description shared by ≥2 rows counts as boilerplate | **Built**: `boilerplateOf` (trimmed summaries of ≥20 chars that appear verbatim on 2+ items) and `sourceBoilerplateTerms` (>50 % of one source, ≥5 items) in `text.js` (`obt-boilerplate-excluded`) |
| Cloud `top_edges` (`enrich_batch.py:160-186`) | MiniLM-L12 multilingual, normalised, top-6, ≥0.35, canonical pair with max weight | **Not ported**: `obt-semantic-embeddings` (decision, ADR-0008 Q3). The pair canonicalisation was taken over |
| `Clustering.byTag` (`<core>Clustering.kt:11-71`) | rarest tag; fallback category, then `Verschiedenes`; <3 folded; >50 split as `label (i)` | **Ported** as `byTag` and `MISC` in `packages/graph/src/cluster.js` (`obt-cluster-rarest-tag`) |
| Cloud HDBSCAN / agglomerative (`enrich_batch.py:103-132`) | `min_cluster_size=max(3, n//60)`, leaf; fallback average-linkage agglomerative at cosine distance 0.45 (similarity > 0.55) | **Replaced, not ported**: deterministic weighted label propagation, `communities` in `cluster.js` (`kg-deterministic-roundtrip`) |
| `InboxBatch.pick/score` (`<core>InboxBatch.kt:29-90`) | size 7, 2 per host then a fill pass; +100 reacted-untagged, +20+min(s,5) for sightings, +40/(1+age/14 d). **[check]** The decay term is at `:88`, not `:79` | **Ported** as `pickStack`, `stackScore` and `stackItemOf` in `packages/graph/src/triage.js` (`obt-triage-stack-of-seven`). `now` must be passed explicitly |
| `Reactions.sanitize/normalizeNote` (`<core>Reactions.kt:28-53`) | ids idea, understand, build, reference, now; note trimmed, whitespace collapsed, ≤280 | **Ported** as `REACTIONS` and `userIntent` in `openbrowsertabs.js` (`obt-reaction-and-note`). Parity risk: JS `\s` also matches NBSP, Java's default `\s` does not |
| Relevance decay (`obt/docs/ARCHITECTURE.md:81-88`, never built in obt) | `base(category)·exp(−age/halflife) + boost`; news 14 d, deal 7 d, release 30 d, article 90 d, reference ∞; never auto-delete | **Built** as `relevance` and `HALF_LIFE_DAYS` in `triage.js` (`obt-relevance-decay`). It uses a true half-life `exp(−ln2·age/half)`. obt's `exp(−age/halflife)` treats its "Halbwertszeit" as an e-folding time, so obt's news item would halve at about 9.7 d, not 14 d. Neither `triage.js` nor the criterion (whose formula and `ref` attribute ln2 to obt) marks this as a divergence. It also drops `base(category)`, adds keys obt does not list (shopping 7, listing 30, video 120, model_or_dataset 180, paper and model ∞) and a 60 d default, and boosts reaction +0.3, note +0.2, +0.05 per extra sighting (capped at 0.2). All are Stashling's choices, unsourced |
| MMR (`07-19:63-80`, never built in obt) | - | **Built** as `mmr` in `packages/graph/src/discover.js`, default λ=0.7 (`obt-mmr-digest`) |
| Seren2vec walks | - | **Replaced** by two-hop damped `related` (second hop scored `0.5·r1·r2`), a relevance cut (`minScore 0.15`), then the score multiplied by `1 + unexpected`, where `unexpected` adds 0.5 for another source and 0.5 for another community, then MMR with λ=0.6: `serendipity` in `discover.js` (`obt-serendipity`) |
| Context-on-Sight (`07-19:74-80`) | precision mode | **Built** as `contextOnSight`, `minScore 0.3`, strong types only (`obt-context-on-sight`) |
| `org_of` (`build_demo_data.py:318-321`) | first path segment on github.com and huggingface.co | **Ported** as `orgOf` in `graph.js`: `same_org` with weight 0.25, and the organisation and host words removed from the text (`structuralTerms`) (`obt-url-path-entities`, partial) |
| Gazetteer / Aho-Corasick → `discusses_same_standard` | 100-300 terms | **Not ported**: `obt-gazetteer-standards` (open); `obt-typed-edges-not-one-score` is partial for this reason |
| `cites` | URL string match in cached text | **Not built**: gap of `obt-url-path-entities` |
| Model radar → `supersedes` | HF `new_version`, `base_model_relation` | **Not built**: `obt-model-radar-supersedes` (open) |
| NotebookLM bundle (`<app>export/Exporter.kt:38-63`) | one `.txt` per cluster plus README | **Not built**: `obt-notebooklm-bundle` (open) |
| GraphML / JSON for Gephi and Obsidian (`obt/docs/ARCHITECTURE.md:79`) | - | JSON-LD and Markdown **built** (`toJsonLd`, `toMarkdown` in `packages/graph/src/serialize.js`); GraphML **not**: `kg-portable-export` (partial) |
| `Headline`, `Snippets` (lead, isPromotional, isConsentWall, readingMinutes), `Monogram`, `ArticleExtractor`, `PageFetcher`, `Enrichment` (`<core>`) | e.g. consent wall: one strong phrase, or ≥3 distinct weak hits under 200 words; extractor text capped at 100,000 chars | **Not ported.** Untracked. These belong to detail-fetch or the UI, not the graph. Exception: `lead()` in `openbrowsertabs.js` is a port of `Snippets.lead` (`<core>Snippets.kt:10-29`: whole sentences while they fit, else a word-boundary cut with " …"), with a 600-char default instead of 200 and `''` instead of null for blank input |
| Embedding input recipe (`enrich_batch.py:56-85`) | note twice, reaction spelled out, summary over scraped text | **Not used.** `textOf` (`text.js:59-66`) counts the title twice and excludes the user zone from text by design: the user's words are assertions, not text |

Golden values worth keeping: obt's Kotlin tests are executable oracles. They assert only set
membership for `TextSimilarity` (no exact scores), and `enrich_batch.py` output is not
deterministic across library versions, so it can serve as a shape fixture only.

## 3. Acquisition and UX

### 3.1 How links enter openbrowsertabs

| Path | What it does | For Stashling |
|---|---|---|
| A1 share, one link | `ACTION_SEND text/plain` (`obt/app/src/main/AndroidManifest.xml:53-67`). Stored first, then the save sheet asks "why are you keeping this?" (`<app>ShareReceiverActivity.kt:28-33`, `<app>ui/SaveSheet.kt:117-151`). Shorteners are resolved; the short URL is kept as `originalUrl` | Stays openbrowsertabs' job (`obt-share-target-live`, field) |
| A2 share, several links or a `.txt` | no sheet, only a toast; capped at 5,000,000 chars; no `SEND_MULTIPLE` | same |
| A3 in-app paste | same parser; URLs hard-wrapped by a PDF get torn apart | the URL-list path of the connector |
| A4 PDF tab exports | offline only, through `obt/pipeline/tabs_pipeline.py` → `dataset.json` (snapshots, first/last seen, still_open, reopened). No path into the app | **Not imported.** Untracked |
| A5 `PROCESS_TEXT` | attaches selected text as `user_summary` to an existing link | arrives as `summary` |
| A7 background enrichment | WorkManager, batches of 15, 2-4.5 s jitter; outcomes done, unfetchable or transient; consent walls stored without text (`EnrichmentWorker.kt:50-108`) | detail-fetch semantics. "Unfetchable" is not a liveness tombstone |

Not present in openbrowsertabs: YouTube Watch Later scraping (dropped for account risk,
`obt/README.md:104-108`), passive capture and any API connector. The README rejection sits next
to Stashling's YouTube connector. Different method, same list; worth one sentence of
reconciliation in the docs.

### 3.2 Export format (schema 7)

`Exporter.writeInterchange` (`Exporter.kt:180-215`), the only machine-readable export.

- Line 1: `{"type":"meta","schema":7,"exported_at":<epoch ms>,"count":n}`. The design doc shows
  schema 6 and seconds; the code writes 7 and milliseconds. There is no generation counter.
- One `node` line per **open** link, with these keys:
  `type`, `id` (a local SQLite autoincrement, not stable), `kind` (`link`), `key` (canonical URL),
  `label`, `host`, `category`, `tags` (auto and user tags merged, so provenance is lost),
  `saved_at` (ms), and the optional `summary`, `reaction`, `note`, `description` and `text`
  (≤8000 chars). Null keys are omitted.
- Not exported: `originalUrl`, the split between topics and user tags, `status`, `nSightings`,
  `lastSeenAt`, `siteName`, `publishedAt`, `relatedIds`, `imageUrl`, `wordCount`, `contextAt`,
  and the per-node `attrs` array from the spec.
- The cloud batch returns `meta` (`run_id`, `source`, `model`, `nodes`), `edge` (`src<dst`,
  `etype`, `weight`, `evidence`), `cluster` (≤50 members) and `vocab`, all keyed by the local ids
  (`enrich_batch.py:213-248`).

### 3.3 What Stashling imports

`packages/connectors/src/openbrowsertabs.js`:
- Each `node` line becomes a link Item. `sourceId = fnv1a64(canonical)` (`:157`), so identity is
  the URL and never the phone's row id. The connector recognises an obt export by a first-line
  `meta` whose `generator` is not Stashling's, followed by `node` lines or `schema ≥ 6`
  (`looksLikeObtExport`), so it is not misread as Stashling interchange.
- `meta/attr/edge/cluster/vocab` are skipped (`obt-ignore-unknown-lines`). A plain URL list is
  the second input format.
- `normalize()` writes no user zone. `userIntent()` hands `reaction`, `note` and `summary` to the
  host, which merges them as an import (`obt-reaction-and-note`).
- **Not imported:** `enrich.jsonl`, `dataset.json`, and `related_ids` (which the export lacks).
- Cross-source identity: a shared YouTube link and the Watch Later item meet as one identity and
  are linked by `same_as` (`core-cross-source-same-node`, `kg-same-as`).

### 3.4 Intent signals and UX promises worth keeping

- **Stances.** `reaction` is a stance, not a topic. It is asked for once, after the save; bulk
  shares are never asked. `context_at` records when the human last gave context.
- **Sightings.** Sharing an already-known URL again is interest given without asking: +20 in the
  stack. Stashling's `stackItemOf` reads `item.sightings`, which is an Item contract field
  (`item.schema.json`, integer ≥ 1). The obt export carries no `nSightings`, so the phone's
  re-share count is lost and an imported link starts at 1. It rises only when the extension's
  store merges the same link again with a new `lastSeenAt` (`extension/store.js:338`,
  `packages/core/src/merge.js:146-149`), so it counts re-imports, not re-shares on the phone.
- **Triage.** The stack of seven never refills by itself. The backlog count is a grey fact, not
  a demand. There are no streaks or badges, and the cleanup session's reward is the real number
  of new connections (`<app>ui/StackScreen.kt:28-46`, `LinksViewModel.kt:372-400`).
- **Hand-made data.** Enrichment and the cloud never overwrite it (`LinkStore.kt:560-582`). The
  same rule appears in Stashling as the user zone and precedence.
- **Implicit closing.** A tab that disappears between snapshots is a strong relevance signal:
  734 of 1,385 links aged out (`obt/docs/ARCHITECTURE.md:33-34`). Unused in Stashling.

### 3.5 Sync and cloud-batch privacy

- Decided 2026-08-21, not built: no backend database. The pipe is a private GitHub repo with
  release assets and a fine-grained PAT (90 days, scoped to one repo); end state is on-device
  embeddings (`obt/docs/design/2026-08-14-sync-entscheidung.md:29-63`, `sync-betrieb.md:48-140`).
- Threat model: sensitivity comes from aggregation. `search_query` labels are literally the
  user's questions. The proposed `search_query` filter and per-item "do not sync" flag are not
  in `Exporter`.
- **Risks in the code.** The workflow template runs pipeline code `curl`'d from the public
  repo's unpinned `main` with write access to the private data repo
  (`obt/batch/workflow-template.yml:38-56`). It also commits `enrich.jsonl` to git history,
  against the release-asset decision.
- **Edge host.** openbrowsertabs' "Stufe 2" is a Docker batch on the owner's Linux server
  (`sync-betrieb.md:100-106`), and a web UI is one of its own triggers for more than a blob pipe
  (`sync-entscheidung.md:42-44`). Stashling's `hosts/edge-linux` and `apps/explorer` are that.
- External policy and pricing claims in these docs (GitHub's training statement, Supabase
  pause, R2) are recon claims, unverified.

## 4. Prior art for personal knowledge graphs

### 4.1 Findings that shaped ADR-0008 and the bench

| Finding | Source | Where it landed |
|---|---|---|
| Resource Allocation `Σ 1/k_z` over shared feature nodes is highest or tied among the local link-prediction indices on all 6 networks of the paper's Table 1 (e.g. USAir AUC 0.955 vs CN 0.937; recon claim, unverified) | Lü & Zhou 2011, [arXiv:1010.0725](https://arxiv.org/abs/1010.0725) §3.1 | `buildGraph` feature edges (`graph.js:280-306`), plus `maxFeatureDegree 60` |
| Label propagation is O(m) per iteration, but random tie-breaking gives different partitions per run | Raghavan, Albert & Kumara 2007, [arXiv:0709.2938](https://arxiv.org/abs/0709.2938) | `communities`: nodes visited in sorted id order; a node keeps its label on a tie, otherwise the smallest tied label wins (`cluster.js`). The quality of this deterministic variant is not validated |
| Louvain can give badly connected or disconnected communities (up to 25 % badly connected and 16 % disconnected in the authors' experiments; recon claim, unverified); Leiden guarantees connected communities | Traag, Waltman & van Eck 2019, [arXiv:1810.08473](https://arxiv.org/abs/1810.08473) | Louvain avoided; Leiden held in reserve |
| Fusion of typed edges, keeping the per-type contribution vector as the explanation | design proposal; no primary source found | `related()` and `explain()` (`graph.js:365-408`) |
| Explanation aims: transparency and scrutability (the user can say "wrong") | Tintarev & Masthoff 2007/2012 | transparency built; scrutability is `kg-user-confirm-reject` (decision) |
| Serendipity = relevance and unexpectedness, with no consensus definition | Kotkov et al. 2016; Ge et al., RecSys 2010, [DOI](https://doi.org/10.1145/1864708.1864761) | `serendipity`, `bridges`, `kg-new-learnings-defined` |
| Hold-out link prediction (hide 10 %, 10 partitions, AUC and Precision@L) | Lü & Zhou 2011 §2 | **Rejected** for a personal collection: one list (all Likes, all Watch Later) makes everything co-occur. Replaced by golden pairs and hidden-tag recovery (`packages/graph/src/evaluate.js:5-24`) |
| Track coverage, novelty and diversity next to accuracy | Kaminskas & Bridge, ACM TiiS 7(1) | `coverage`, `crossSourceShare` in `packages/graph/bench/baseline.json` |
| Per-source document-frequency stoplist | recon design suggestion (unsourced cutoff) | `sourceBoilerplateTerms`, fraction 0.5 |
| JSONL stays canonical; JSON-LD 1.1 as an export view; schema.org `3DModel` exists | [W3C JSON-LD 1.1](https://www.w3.org/TR/json-ld11/), [schema.org/3DModel](https://schema.org/3DModel) | `toJsonLd` with a `stash:` vocabulary for typed relations |
| Obsidian / Logseq Markdown with wikilinks is the common second-brain shape | Logseq export docs | `toMarkdown` |
| Embeddings only in sidecars with model identity; edges from vectors carry the model id | `docs/ITEM-CONTRACT.md` §9 ("No embeddings in the contract") | ADR-0008 Q3 |

The bench floor at the time of writing (`packages/graph/bench/baseline.json`): golden hit rate 1,
golden false-positive-free 1, hidden-tag hit rate 0.1667, catalogue coverage 0.6579,
cross-source share 0.3768, and 5,000 synthetic items built in 6,231 ms.

### 4.2 Ideas not yet used: candidates

| Candidate | Why it might earn a place |
|---|---|
| Adamic-Adar `Σ 1/log k_z` | a gentler hub penalty than RA; a cheap A/B on the bench |
| BM25 term weights (k1=1.2, b=0.75 as starting points; [Robertson & Zaragoza 2009](https://nowpublishers.com/article/Details/INR-019)) | length normalisation for long summaries next to short titles. Thresholds must be re-calibrated |
| Local Path index `A² + εA³` (ε=10⁻³) | breaks ties among neighbours that share exactly one feature, deterministically |
| Personalised PageRank / random walk with restart (restart 0.1, power iteration); Pixie multi-seed boost `(Σ√V)²` ([arXiv:1711.07601](https://arxiv.org/abs/1711.07601)) | "more like these N items" and paths of three or more hops, which the two-hop `serendipity` cannot reach |
| HeatS+ProbS hybrid, λ optimum 0.23-0.66 by dataset (recon claim, unverified; [arXiv:0808.2670](https://arxiv.org/abs/0808.2670)) | one explainable "obvious ↔ surprising" slider for the explorer |
| Co-session edges (items captured within Δ of each other; [arXiv:1803.09587](https://arxiv.org/abs/1803.09587)) | research bursts across sources. Weak evidence, and Δ is unsourced |
| NPMI tag/concept co-occurrence graph, then LPA | topics spanning sources that no single item names. The formula is cited second-hand (Bouma 2009) |
| Leiden | only if the bench shows poor LPA communities |
| Snowball German stemming, or light plural stripping | "Halterung" vs "Halterungen" match. Choose on the bench |
| Umlaut folding to base vowels (Snowball's postlude) instead of `ae/oe/ue` | `ae/oe/ue` matches the ASCII spelling "schoen" to "schön"; base vowels match "schon" to "schön" instead, a false conflation the Snowball page itself admits. For umlauts `foldTerm` does the opposite of the recon's recommendation (`ß→ss` agrees); a deliberate choice, not yet compared |
| RAKE or YAKE keyphrases | multi-word concepts from long bodies. Titles alone do not need them |
| "Not related" veto and "hide this term" | scrutability, which is `kg-user-confirm-reject` |
| Tagsplanations-style ranking of shared terms (Vig, Sen & Riedl, IUI 2009) | better "why" sentences. `explain` already lists shared terms |
| Novelty `log₂(u/k)` and intra-list diversity | bench dimensions beside coverage |
| JSON Canvas 1.0, Netscape Bookmarks HTML | a subgraph into Obsidian canvas; lowest-common-denominator export to browsers, Raindrop and Karakeep |

Not to be cited until read: the exact Ge et al. serendipity formula, the Vargas & Castells
EPC/EILD formulas, YAKE's canonical formula, and the claim that a ratings histogram was the most
persuasive explanation in Herlocker et al. (CSCW 2000). The recon could not extract or verify any
of these.

## 5. Fit with Stashling

### 5.1 Extension points

| Point | Used? |
|---|---|
| Identity: `canonicalUrl`, plus the optional connector `canonicalize` via the registry's `canonicalFor` | **used**: `same_as` |
| User zone (open map, human-only, round-tripped) | **used** read-only: `user.related` and `user.links` become `user` edges (`graph.js:162-186`) |
| Edge host after each sweep, following the change-log consumer pattern (`hosts/edge-linux/driver/history.mjs`) | **used**: `hosts/edge-linux/driver/graphstep.mjs` writes `graph/graph.json` (`edge-graph-after-sweep`) |
| Explorer reads the export alone | **used**: `/data/graph`, optional (`apps/explorer/server.mjs:14`; `exp-graph-sidecar-optional`) |
| Attrs and precedence (ADR-0003) | not used. It would be attrs' first production writer (`docs/VERSIONS.md:14`) |
| New interchange record types (`edge`, `node`); `meta.extra` | not used. ADR-0008 adds none |
| `signal` record (kept, opened) | not used. It exists only in the format: no store, not exported by the extension |
| IndexedDB stores (`DB_VERSION` 1 → 2) | not used. The test fake cannot run a 1 → 2 upgrade and has no `index()` |

### 5.2 Contract impact

- **What ADR-0008 does: none.** The sidecar is its own format (`stashling-graph`,
  `GRAPH_VERSION`).
- **Additive changes:**
  - a new interchange record type. Old readers ignore it, but `docs/VERSIONS.md` has no rule for
    record types, and `meta.schema` is shared with the Item;
  - new IndexedDB stores. Every consumer must change in the same commit: `clearAll`, `stats`,
    export and import;
  - attrs written with the existing sources `rules` and `local-model`.
- **Unclear:** adding a source name to `SOURCE_PRECEDENCE`. Appending one changes nothing;
  inserting one in the middle reorders resolution, which is MAJOR.
- **Breaking changes:**
  - a new top-level Item key (`item.schema.json` has `additionalProperties: false`, and
    `mergeItems` rebuilds from a fixed key list);
  - attrs keyed by non-item ids, or multi-valued keys;
  - persisted similarity scores, which break "no score persistence";
  - any LLM in core.

### 5.3 Collisions with WORKLOG open decisions

| Decision | Collision |
|---|---|
| 5, cohort-scoped annotations | concept and community ids are recomputed, so anything a human attaches to a cluster needs a stable id. This is ADR-0008 Q2 |
| 8, imported `user` rows | decides how confirm/reject edges travel between collections (ADR-0008 Q1) |
| 1, admission | "related new items" found by the graph must be suggestions, not Items. `mergeItems` cannot refuse a creation |
| 6, raw semantics | text for relating, and incremental recompute on `raw.hash`. The box sees only the slim export, without `raw` |
| 2, multi-strategy | `ext` is clobbered between acquisition paths, one more reason the graph reads facets only |
| 3 `stateSince`, 4 reserved, 7 entry URLs | weaker: temporal edges, sale state (which is in `ext`, off-limits), and discovering items at the source |

### 5.4 Constraints the graph obeys

- Zero dependencies and no build step (ADR-0006). `packages/graph` imports nothing.
- Static imports only in the MV3 service worker (ADR-0002).
- Plugins are domain-blind: no `item.source` branching for meaning, no `ext`, no `raw`
  (`core-no-plugin-reads-ext`, `kg-pure-domain-blind`).
- The user zone is the human's: the graph reads it and never writes it.
- Empty beats fabricated. The scar: a bare "watch" rule once tagged every video as fitness
  (`docs/CONNECTOR-GUIDE.md`).
- Every feature degrades to edge-only. The hub is optional (ADR-0007).
- Fixtures are synthetic. Tests assert rates, not spot values.
- The owner accepts ADRs and decides contract questions (`CLAUDE.md`).

## 6. Open unknowns that still matter

Deduplicated across the tracks. Items the work since then has answered are listed at the end.

| # | Unknown | How to resolve |
|---|---|---|
| 1 | **ADR number clash.** ADR-0007 defers the hub's build, storage engine and connector-registry shipping to "ADR-0008" (`docs/decisions/0007-edge-collectors-optional-hub.md:154`) and asks for a second prior-art sweep "before ADR-0008" (`:164`). ADR-0008 is now the knowledge graph | Renumber the reference in 0007 to 0009 when ADR-0008 is accepted |
| 2 | Kotlin behaviour on the URL drift probes (nested unwrap, `%-1`, empty input, lone surrogate, count of U+FFFD) is inferred from reading, not run | Add the probes to obt's `UrlNormalizerTest` and run `:core:test`; copy results into `url.parity.test.js` |
| 3 | Which oracle owns `~` and `*` encoding: Java `URLEncoder` (matches Stashling) or Python `quote_plus` (the pipeline). Which Python version generated the Kotlin vectors is not recorded | Owner decision; write it in `url.js` |
| 4 | Thresholds and weights are unsourced for personal collections of 10²-10⁴ items: `similarMin`, `DEFAULT_WEIGHTS`, `contextOnSight minScore`, MMR λ, half-lives and boosts | Calibrate on the bench; add golden pairs before changing a number |
| 5 | Quality of deterministic LPA versus Leiden | A community metric on the bench (stability under ±5 % churn, Jaccard between partitions) |
| 6 | Stemming and umlaut-folding choice (see §4.2) | Bench, on synthetic German listing titles |
| 7 | Total collection size across sources, and build time in an MV3 worker (30 s idle kill). 5,000 items take about 6.2 s in Node | Measure on the box; keep graph building box-side until measured |
| 8 | Did openbrowsertabs' private data repo and cloud batch ever run? If not, an `enrich.jsonl` importer has nothing to read | Ask the owner before building `kg-provenance-mapping` |
| 9 | Should openbrowsertabs keep its own SQLite graph or become a thin share target feeding Stashling? Its own end state (on-device embeddings, no sync) competes with a central graph | Owner decision. It shapes `obt-semantic-embeddings` |
| 10 | An exporter change on the obt side (schema 8: user tags separate from topics, status and archived links, sightings, `last_seen`, `original_url`, `related_ids` as edges, a generation counter) is a proposal in neither repo | Open an issue in openbrowsertabs. Without it, imported links have no sightings and lose tag provenance |
| 11 | Shape of Chrome's "share all tabs" payload (one text, a file, or `SEND_MULTIPLE`), and whether YouTube shares carry a title in `EXTRA_SUBJECT` | Test on a device (openbrowsertabs' side) |
| 12 | How human-asserted relation arrays merge across devices. `mergeUser` is shallow per key, so an imported `user.related` replaces the local one rather than uniting with it | Decide with ADR-0008 Q1 |
| 13 | Is the `signal` action vocabulary open or closed? Only `kept` exists | Decide before consumption signals (opened, watched) feed the graph |
| 14 | Does adding a record type need a version note? `docs/VERSIONS.md` covers fields and invariants only | Write the rule in VERSIONS.md before the first new type |
| 15 | No JS DOM extractor is chosen for openbrowsertabs' `ArticleExtractor` semantics (DOMParser in the extension vs. a parser on the box) | Decide only if link detail-fetch is built |
| 16 | External claims not re-verified: KùzuDB archival, NotebookLM Drive auto-sync, GitHub Actions quotas and privacy statement, HF `new_version` fields, Pixie's restart value | Verify when the dependent criterion is picked up |

Answered since the recon:
- The URL parity table now exists (`core-url-parity-table`), and the `.amp` strip is global.
- The obt `sourceId` is a hash of the canonical URL.
- "New learnings" are defined (`kg-new-learnings-defined`).
- Where the graph runs: a box sidecar, under ADR-0008.
- The plugin-reads-`ext` question is settled by the rule in `core-no-plugin-reads-ext`.
- The import-precedence drift is filed as open decision 8.
