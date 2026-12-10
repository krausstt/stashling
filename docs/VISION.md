# Vision — what each module promises, and how we know it still does

Every module in this repository, and every source repository it absorbs, states its purpose in
one sentence somewhere. This file turns those sentences into **criteria a test can check**, and
`npm run vision` prints the scorecard.

The registry is [`docs/vision.json`](./vision.json). It is data, not prose, so that a script can
hold the project to it.

## The scorecard

```bash
npm run vision                       # runs every test, prints the scorecard, exits 1 if broken
node scripts/vision.mjs --registry   # checks the registry and the tags only; runs nothing
node scripts/vision.mjs --json       # the same, for a machine
```

In CI the `vision and bench` job writes it to the run's summary page.

A test proves a criterion by carrying the criterion's id in its name:

```js
test('a capture is believed only if it settled … [vision:edge-completeness-gates]', () => { … })
```

One test may prove several criteria, and one criterion is usually proven by several tests. The
tag goes in the name, not a comment, because the name is what the test runner reports — a tag
only counts when the test it is on actually ran and passed.

## Statuses

| Status | Meaning | The scorecard fails if… |
|---|---|---|
| `tested` | proven by at least one passing tagged test | no test carries the tag, or one fails |
| `partial` | proven, except for what `gap` says | the same; and `gap` must say what is missing |
| `oracle` | a source repository already has tests for it (`oracle`) — port them | a test already carries the tag (promote it) |
| `open` | checkable offline, no test yet | a test already carries the tag (promote it) |
| `decision` | waits on a decision only the owner can make (`decision`) | a test already carries the tag |
| `field` | only provable on real pages, a real browser or the box (`verify` says how) | a test already carries the tag |

It also fails on a tag that names no criterion: a typo in a tag proves nothing, and would do so
silently.

**`field` is not a lesser status.** Real saved pages are personal data and never enter the
repository, so "100% of rows on the real page" can only ever be checked locally, and "it runs on
the M720q" only on the M720q. Those checks are written down in `verify` so they are repeatable,
not so they can be skipped.

## Where the visions come from

| Module | Vision | Source |
|---|---|---|
| Item contract | One contract that holds a 3D model, a used-goods listing, a saved link and a video. | ITEM-CONTRACT.md |
| YouTube | The rendered DOM is the source of truth, and embedded JSON is an optimisation. | BLOG.md, ADR-0004 |
| MakerWorld | Dedup on `modelId`, never on `title`. | makerworld-suite contracts |
| Kleinanzeigen | "Gone" is a URL-shape assertion, not a status code. | README, ITEM-CONTRACT.md |
| openbrowsertabs | A second brain for the tabs you never close. | openbrowsertabs README |
| Second brain | Einmal gesehen und mit OpenBrowserTabs geteilt heißt für immer im Second Brain gespeichert. | openbrowsertabs design 2026-07-19 |
| Knowledge graph | One graph across sources, derived from the collection and never the truth itself. | ARCHITECTURE.md, ADR-0008 |
| makerworld-suite | Catalogue, explore, and decide what to 3D-print. | makerworld-suite README |
| grosse-kleinanzeigen | Behält Preise auch nach Löschung/Reservierung als Historie. | grosse-kleinanzeigen README |
| actually-watch-later | Keeps your own copy, including the parts YouTube takes away. | actually-watch-later README |
| Extension | It asks for permission on that host at that moment, not at install. | README, ADR-0005 |
| Edge host | The edge is the only acquirer, and it is a complete product on its own. | GUIDE.md, ADR-0007 |
| Explorer | If this app can be built on the export alone, so can yours. | apps/explorer README |

The source repositories' goals are here because absorbing a tool means keeping its promises,
not only its parser. Where a source repository changed its mind, the registry follows the
later decision: grosse-kleinanzeigen replaced weighted-Jaccard grouping with classification
(its DEVLOG, 2026), so the criterion is about classification.

Goals that are out of scope for Stashling are left out deliberately rather than marked open —
for example grosse-kleinanzeigen's fraud-pattern and landlord-screening epics.

## Changing the registry

- **A new promise** (a module, a feature) gets a criterion in the same PR that builds it, with
  status `tested` and a tagged test. A feature without a criterion is a feature nobody can
  tell is broken.
- **Rewording a criterion** to match what the code does is allowed only when the criterion was
  wrong about its source (cite it). When the code is wrong, the criterion stays and the status
  drops to `partial` with a `gap`.
- **Promoting** `open` or `oracle` to `tested` happens with the test that earns it. The scorecard
  insists: a tag on an `open` criterion fails the build until the status says `tested`.
- **Demoting** is honest, not a failure. If a test turns out not to prove what it claimed, move
  the criterion to `partial` and write the `gap`.
