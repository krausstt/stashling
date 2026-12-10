# How this project iterates

Three numbers decide whether a change is an improvement, and each one has a command:

| Question | Command | Fails when |
|---|---|---|
| Does it still run? | `npm test` | any test fails |
| Does it still keep its promises? | `npm run vision` | a criterion marked proven has no passing test ([VISION.md](./VISION.md)) |
| Is the second brain getting better or worse? | `npm run bench` | a graph quality number drops below `packages/graph/bench/baseline.json` |

`npm run check` runs the first and the third, plus the extension, fixture and sync checks. CI
runs the tests and checks on Node 20, 22, 24 and 26, and the scorecard and benchmark on Node 24,
on every push to `main`, every pull request, by hand, and once a week with no change at all, to
catch the world moving under a pinned repository. A branch pushed without a pull request runs
nothing — open the PR, even as a draft.

## The loop

Every change, however small, goes round the same loop. It is the one [WORKLOG.md](./WORKLOG.md)
describes for connectors, generalised:

1. **Name the promise.** Which criterion in [`vision.json`](./vision.json) does this serve? If
   none, either the change is not needed or the registry is missing a promise — add it first.
2. **Measure before.** Run the scorecard and the bench. Write down the number you expect to move.
3. **Write the failing test**, tagged `[vision:<id>]`. Check that it fails for the right reason
   — mutate the line it guards and watch it go red. A test that cannot fail proves nothing.
4. **Make it pass** in the smallest change that does.
5. **Measure after.** `npm run check`. If a bench number improved, record it in the same commit
   (`npm run bench -- --update`) so the baseline only ever ratchets up.
6. **Update the registry.** Promote the criterion, or write the `gap` if it is only partly done.
7. **Write down what you learned** in WORKLOG.md if it changes what the next person should do.

## When the graph is wrong

A suggestion that makes no sense, or a connection that is obviously missing, is a bug report
with a ready-made test. Open a [graph suggestion wrong](../.github/ISSUE_TEMPLATE/graph-suggestion-wrong.md)
issue, then:

1. **Reproduce it synthetically.** Invent two items with the same shape — never paste the real
   ones; your collection is personal data. Add them to a fixture the bench corpus reads.
2. **Add a golden pair** in `packages/graph/bench/golden.js`: positive if they belong together,
   negative if they must never be suggested. Run the bench: it must now fail.
3. **Fix the cause**, not the pair. The causes so far have each been general — a site's
   boilerplate counted as a topic, an organisation's name counted as one, two items that were
   really one thing not sharing an identity — and each fix made the whole graph better.
4. **Ratchet.** `npm run bench -- --update`, commit the new baseline with the fix.

Weights and thresholds (`DEFAULT_WEIGHTS`, `DEFAULTS` in `packages/graph/src/graph.js`) are
tuned against the bench and nothing else. Changing one because a single example looks better is
how a graph gets worse everywhere you are not looking.

## When a site changes

The characteristic failure of this whole design is silent: a capture reports success having
collected a fraction of a list. Everything below exists to make that loud.

1. The box reports `parsed-short` or `truncated` instead of merging (`edge-completeness-gates`).
2. Save the page locally. **Never commit it.** Measure the coverage with
   `stashling parse <page> --connector <id>`.
3. Reproduce the new markup as a synthetic fixture row, with a comment saying what it encodes.
   `node scripts/fixtures.mjs --update` records the checksum.
4. Fix the selector. The coverage tests assert percentages, so the fixture is the test.

The [connector broken](../.github/ISSUE_TEMPLATE/connector-broken.md) template walks a reporter
through the same steps.

## Branches, reviews and releases

- One concern per pull request. The PR template asks which vision criteria the change touches.
- Every substantive change gets an adversarial review before it is merged: a reviewer, human or
  agent, whose job is to find what is wrong, given the diff and not the author's summary of it.
  Findings that survive are fixed in the same branch or written into WORKLOG.md as known-unfixed.
- **Decisions are the owner's.** Accepting an ADR, renaming, relicensing, pushing, archiving a
  repository and the open contract decisions in WORKLOG.md are never taken on the way past.
- [CHANGELOG.md](../CHANGELOG.md) records what changed for someone running it: what is new on
  the box, what a config file needs, what a reader of the export will see differently.
- Contract changes follow the checklist in [VERSIONS.md](./VERSIONS.md).

## What is deliberately not automated

- **Real pages and the real box.** `field` criteria in the registry say how to check them by
  hand, and `hosts/edge-linux/doctor.sh` checks the box. Nothing real is ever uploaded to make
  a test pass.
- **CAPTCHAs and logins.** The box stops and says `needs-human`. That is the design, not a gap.
