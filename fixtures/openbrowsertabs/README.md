# openbrowsertabs fixtures

Synthetic inputs for `packages/connectors/src/openbrowsertabs.js`. Read
[`docs/FIXTURES.md`](../../docs/FIXTURES.md) first.

openbrowsertabs has no backend; what leaves the phone is its interchange export
(`Exporter.writeInterchange`, schema 7) or a shared `.txt` of links. Both are reproduced here
with invented URLs and words. A real export is your reading history — every link you kept, with
the reason you gave — and never enters a repository.

`export.fixture.jsonl` deliberately points INTO the other connectors' fixtures, in the shapes a
phone actually produces: `youtu.be/<id>?si=…`, `/shorts/<id>`, `makerworld.com/de/models/…`, and a
Kleinanzeigen ad under a different slug with tracking parameters. They are how the tests prove
that a link shared from the phone and the same thing collected from the site become ONE node in
the knowledge graph.

`stashling tabs` (see [`docs/TABS.md`](../../docs/TABS.md)) has its own synthetic inputs here: a
DevTools `/json/list` and a `/proc/net/unix` excerpt as a phone would answer them, and the pages
`--enrich` reads (`page-*.fixture.html`). The deal pages copy only the SHAPE measured on one public
mydealz deal; every value in them is invented. Your real tabs are your reading and shopping
history and never enter a repository.
