/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A cross-source collection built from every connector's SYNTHETIC fixtures, the way the box
 * builds a real one: YouTube Watch Later, MakerWorld likes (with one model enriched), the
 * Kleinanzeigen Merkliste and a saved search, and an openbrowsertabs export whose links point
 * into all of them.
 *
 * Lives in bench/, not test/: `node --test` treats every file under a test/ directory as a test.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { connectors, canonicalFor, getConnector } from '../../connectors/src/index.js'
import { createItem, mergeItems } from '../../core/src/index.js'
import { judgedItems } from './judged.js'

const fx = (p) => readFileSync(fileURLToPath(new URL(`../../../fixtures/${p}`, import.meta.url)), 'utf8')
export const AT = 1761800000000

function collect(id, file, url, list) {
  const c = getConnector(id)
  return c.parseList(fx(file), { url }).map((raw, i) => {
    const partial = c.normalize(raw, { url, list, lists: [list], capturedAt: AT, index: i })
    if (partial.kind === 'link') partial.canonicalUrl = canonicalFor(partial.url) ?? partial.canonicalUrl
    const intent = c.userIntent?.(raw)
    if (intent) partial.user = intent
    return createItem(partial)
  })
}

/** Items keyed by id, merged the way the store merges them. */
export function corpus() {
  const all = [
    ...collect('youtube', 'youtube/watch-later.fixture.html', 'https://www.youtube.com/playlist?list=WL', 'watch-later'),
    ...collect('makerworld', 'makerworld/listing.fixture.html', 'https://makerworld.com/en/@demo/likes', 'likes'),
    ...collect('kleinanzeigen', 'kleinanzeigen/merkliste-new.fixture.html', 'https://www.kleinanzeigen.de/m-merkliste.html', 'watchlist'),
    ...collect('kleinanzeigen', 'kleinanzeigen/search-new.fixture.html', 'https://www.kleinanzeigen.de/s-10115/synthetik-cap/k0l3331r20', 'search:10115/synthetik-cap/k0l3331r20'),
    ...collect('openbrowsertabs', 'openbrowsertabs/export.fixture.jsonl', undefined, 'saved'),
  ]
  const mw = getConnector('makerworld')
  all.push(createItem(mw.normalize(mw.parseDetail(fx('makerworld/detail.fixture.html')), { capturedAt: AT, lists: ['likes'] })))
  // The shapes the owner judged on the real collection, rebuilt from invented items (judged.js).
  all.push(...judgedItems())
  const byId = new Map()
  for (const it of all) byId.set(it.id, byId.has(it.id) ? mergeItems(byId.get(it.id), it, { writer: 'connector' }) : it)
  return [...byId.values()]
}

/**
 * What the box passes. An item collected FROM a site already carries its connector's identity in
 * canonicalUrl; only a LINK (which points into some site) needs the owning connector to decide.
 */
export const identityOf = (it) => (it.kind === 'link' ? canonicalFor(it.url) ?? it.canonicalUrl : it.canonicalUrl)
export const canonicalOf = (url) => canonicalFor(url)
export { connectors }
