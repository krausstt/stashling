# 0008 — The knowledge graph is a derived layer, rebuilt from the collection, never stored as truth

**Status:** proposed, 2026-10-30. Built on branch `second-brain` so it can be judged by running
it, not by reading it; nothing in it changes the Item contract. Four questions at the end are the
owner's to answer before this is accepted.

## Context

The goal: a *consumption second brain*. Everything found, liked and collected — a liked 3D model,
a watched-later video, a saved Kleinanzeigen ad, a shared link — connected across sources, so
that what arrives today is shown with what it relates to, and why.

Two of the source repositories had already designed most of this. openbrowsertabs specified
typed edges, provenance, a gazetteer, clustering, a triage stack, relevance decay and MMR
(`docs/design/2026-07-19-second-brain-architektur.md`, `2026-08-09-graph-schema.md`) and built
the text half of it with tests; its `GraphStore` tables exist but nothing writes them.
makerworld-suite has human-asserted relations in `userMeta.related` and `userMeta.links`.
Stashling's own contract already said where a graph would come from — "one graph across sources,
via `canonicalUrl`" (ARCHITECTURE.md) — and what it may not do: plugins never read `ext`, and no
score is persisted on an item.

The question this ADR answers is where the graph *lives*.

## Decision

**The graph is a projection.** `packages/graph` is a pure function from Items to a graph:
nodes, typed edges with evidence, shared features, communities. It imports nothing, reads only
identity, facets and the user zone, never `ext` or `raw`, and never names a source. Delete its
output and the next build writes it again, identical for identical input.

**Identity is the connector's to declare.** A connector may export `canonicalize(url)`; the
registry's `canonicalFor(url)` asks each in turn, falling back to the URL normaliser. That is
what makes a YouTube video saved in Watch Later and the same video shared through
openbrowsertabs one node with two sightings (`same_as`), and a MakerWorld model one node whether
it came from Likes or a shared link.

**Edges are typed and never summed into one opaque number.** `same_as`, `user`, `similar_to`
(TF-IDF cosine over title, summary and tags), `shares_topic`, `same_creator`, `same_org`,
`same_domain`. `related()` fuses them at read time with per-type weights and returns each type's
contribution, so every suggestion can say why in one sentence. Each item nominates its top K
edges per derived type and an edge survives if either end nominates it, so a type holds at most
K·N edges (a popular item can have more than K neighbours); every shared feature has a degree
cap. The graph grows linearly.

**Empty beats fabricated.** Below threshold, nothing. Boilerplate a source repeats across its
items and words that only name the organisation or the site are not topics. A thing with nothing
related shows nothing.

**On the box, the graph is a sidecar.** After every sweep the edge host writes
`graph/graph.json`: related items per node (precomputed, explained), the digest against the
previous sidecar (what arrived, new cross-source connections, bridges, emerging concepts), the
stack of seven and the communities. The explorer reads it if present and works without it.

**Quality is measured, and the measurement ratchets.** `packages/graph/bench` scores the graph
against hand-labelled golden pairs, hidden-tag recovery, coverage and build time;
`baseline.json` is the floor and CI fails below it. A wrong suggestion is fixed by adding a
golden pair first.

## Why not the alternatives

- **Persist edges in the store as truth.** Every edge would need invalidation when an item, a
  weight or the tokenizer changes; a stale edge is a fabricated connection with a timestamp. The
  contract already forbids persisted scores for the same reason. Only what a *human* asserts is
  data; everything derived is recomputed.
- **A graph database or a vector store.** A dependency and a process for a few thousand nodes
  that a pure function builds in seconds (5,000 synthetic items: about 6 s on a laptop, inside a
  20 s test budget). ADR-0006 stands.
- **Embeddings first.** They need a model, a version stamp on every vector and a story for model
  changes, and they are unexplainable by construction. The lexical, typed graph is the baseline
  embeddings must beat on the bench before they earn a place.

## Consequences

- No contract version bump. The interchange gains no new record type; the sidecar is its own
  format (`stashling-graph`, `GRAPH_VERSION`) and the explorer validates it before use.
- Two identity bugs surfaced the moment items were joined across sources, and both were fixed
  with tests: `mergeItems` recomputed `canonicalUrl` and discarded a connector's identity on the
  second sighting, and MakerWorld cards took the Likes page as their URL.
- The graph is only as good as the facets connectors fill. A connector that adds a facet improves
  every connection that facet can support, without touching the graph.

## Open questions — the owner's to answer

1. **Confirm and reject.** Should the human be able to confirm or reject a suggested connection,
   so a rejected one never returns? That is the first *persisted* graph data. Where does it live
   — the user zone (`user.related`, already round-tripped) or attr rows with source `user` — and
   how is a rejection stored?
2. **Concept and cluster identity.** Communities and concepts are recomputed, so their ids are
   not stable across builds. Anything the human attaches to a cluster (a name, a note) needs a
   stable id. This is open decision 5 (cohort-scoped annotations) in a new form.
3. **An embeddings sidecar.** If and when: which model, stamped how, and does it run on the box?
   (makerworld-suite and openbrowsertabs both want one.)
4. **`canonicalize` as a connector member.** It is optional and validated today. Making it part
   of the connector contract is a CONNECTOR-GUIDE change and a version note.
