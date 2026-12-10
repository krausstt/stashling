# Kleinanzeigen fixtures

Synthetic pages for `packages/connectors/src/kleinanzeigen.js`. Read
[`docs/FIXTURES.md`](../../docs/FIXTURES.md) first; the rules there apply here unchanged.

## Where these came from

The three list fixtures are **byte-for-byte copies** of
`grosse-kleinanzeigen/tests/fixtures/` at v0.6.0. That repository is where the parser was
written and verified, and its owner is this repository's owner. They are synthetic: every id,
title, price and place is invented, and the tokens on the `<astro-island>` read
`SYNTHETIC-CSRF-TOKEN-0000` / `SYNTHETIC-TMX-0000`. If one of them must change, change it there
first and copy it here unchanged, so the two test suites keep agreeing about what the page is.

One exception: in `merkliste-legacy.fixture.html` the first entry's title, URL slug and snippet
were replaced here with a generic synthetic text, because the original's spec sequence was close
to a real ad title. The markup is unchanged, so the structure both suites test is the same; only
that entry's expected title differs from the original suite's.

`detail.fixture.html` is new here — the original has no ad-page fixture.

## The real pages

Your own watchlist and searches are shopping history, and the Merkliste embeds a CSRF token and
a session id in the page. They never enter this repository, private or not. Put them in
`_local/` (gitignored) to measure coverage locally.

How the port was proven on 2026-10-30: grosse-kleinanzeigen's original `parse.js` was run in
jsdom, through its own test helpers, side by side with the port, over the three synthetic pages
here and three real saved pages. **334 rows, every one in the same position, 0 differences
across the 11 fields the original produces.** The counts are in `MANIFEST.json`.

What that does *not* cover: the detail-page parser was never run against a real ad page, live
or deleted, because none was saved. Its rules are the original's — plus one deliberate change,
explained at `parseDetail` — and its tests are synthetic. Save a real deleted ad's page before
trusting the status check on a sale you care about.
