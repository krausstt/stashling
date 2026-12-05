/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A connector's identity survives a merge.
 *
 * `createItem` keeps a connector's own canonicalUrl; `mergeItems` used to recompute it from `url`
 * with the generic normaliser, so the second sighting of any Kleinanzeigen ad or MakerWorld model
 * silently replaced its identity with a slug- or locale-bearing one. No test covered it.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { createItem, mergeItems } from '../src/index.js'

const ad = (url, canonicalUrl) => createItem({
  source: 'kleinanzeigen', sourceId: '1000000001', kind: 'listing', title: 'x', lists: ['watchlist'],
  url, canonicalUrl,
})

test('[vision:core-cross-source-same-node] a connector canonicalUrl survives a second sighting', () => {
  const first = ad('https://www.kleinanzeigen.de/s-anzeige/old-slug/1000000001-1-2', 'https://www.kleinanzeigen.de/s-anzeige/1000000001')
  const second = ad('https://www.kleinanzeigen.de/s-anzeige/new-slug/1000000001-3-4', 'https://www.kleinanzeigen.de/s-anzeige/1000000001')
  const merged = mergeItems(first, second, { writer: 'connector' })
  assert.equal(merged.canonicalUrl, 'https://www.kleinanzeigen.de/s-anzeige/1000000001')
  assert.equal(merged.url, 'https://www.kleinanzeigen.de/s-anzeige/new-slug/1000000001-3-4', 'url is provenance and follows the latest')
})

test('without a connector identity, the generic normaliser still decides', () => {
  const a = createItem({ source: 'openbrowsertabs', sourceId: 'h', kind: 'link', title: 'x', lists: [], url: 'https://www.Example.com/a/?utm_source=x' })
  const merged = mergeItems(a, { ...a, canonicalUrl: '' }, { writer: 'connector' })
  assert.equal(merged.canonicalUrl, 'https://example.com/a')
})
