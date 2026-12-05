/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every `dom-active-tab` scope must count rows in its own connector's page.
 *
 * The host counts rows with `getElementsByTagName(scope)` and then `querySelectorAll(scope)`, and
 * that count is what the scroll loop settles on and what an unattended sweep's `minRows` gate
 * checks. MakerWorld's scope was the bare word `js-design-card` — a class on the card, read here
 * as a TAG — so it counted zero on every page, and every unattended MakerWorld sweep would have
 * failed as "truncated". Nothing in the connector's own tests could see it, because the connector
 * splits cards with its own constant and never reads its scope. This test reads it the way the
 * host does.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { connectors } from '../src/index.js'
import { parseHtml } from '../src/_shared/dom.js'

const PAGES = {
  youtube: ['youtube/watch-later.fixture.html', 'https://www.youtube.com/playlist?list=WL'],
  makerworld: ['makerworld/listing.fixture.html', 'https://makerworld.com/en/@someone/likes'],
  kleinanzeigen: ['kleinanzeigen/merkliste-new.fixture.html', 'https://www.kleinanzeigen.de/m-merkliste.html'],
}

for (const c of connectors.filter((x) => x.acquisition?.strategy === 'dom-active-tab')) {
  test(`${c.id}: the capture scope counts at least as many rows as the parser yields [vision:yt-scope-then-extract]`, () => {
    const page = PAGES[c.id]
    assert.ok(page, `add a fixture for ${c.id} to this table`)
    const html = readFileSync(fileURLToPath(new URL(`../../../fixtures/${page[0]}`, import.meta.url)), 'utf8')
    const counted = parseHtml(html).querySelectorAll(c.acquisition.scope).length
    const parsed = c.parseList(html, { url: page[1] }).length
    assert.ok(parsed > 0, 'the fixture yields rows at all')
    // ≥, not =: the scope may also count rows the parser rightly drops (skeleton cards,
    // recommendation tiles). It must never count fewer — then the scroll loop and the row gate
    // are measuring something other than the list.
    assert.ok(counted >= parsed, `${c.acquisition.scope} counted ${counted}, the parser yields ${parsed}`)
  })
}
