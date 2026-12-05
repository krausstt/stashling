#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A demo data directory for the explorer, built from the SYNTHETIC fixtures — never from a real
 * page — so the explorer can be looked at, and screenshotted for a README or a blog post,
 * without anyone's actual watchlist in the picture.
 *
 *   node apps/explorer/demo/make-demo.mjs [outDir]      (default: apps/explorer/demo/data)
 *   node apps/explorer/server.mjs --data apps/explorer/demo/data
 *
 * Unlike the explorer itself this script DOES use the core and the connectors: it plays the
 * part of the box, which is what produces the data the explorer reads.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { connectors, canonicalFor } from '../../../packages/connectors/src/index.js'
import { createItem, toJsonl } from '../../../packages/core/src/index.js'
import * as graphLib from '../../../packages/graph/src/index.js'
import { buildSidecar } from '../../../hosts/edge-linux/driver/graphstep.mjs'
import { demoTabs } from './demo-tabs.mjs'

const ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, 'apps', 'explorer', 'demo', 'data'))
const fx = (p) => readFileSync(path.join(ROOT, 'fixtures', p), 'utf8')
const conn = Object.fromEntries(connectors.map((c) => [c.id, c]))

const DAY = 864e5
const NOW = Date.UTC(2026, 9, 30, 9, 0)
const items = []
const events = []

const collect = (c, html, url, list, at) => c.parseList(html, { url })
  .map((r) => createItem(c.normalize(r, { url, list, lists: [list], capturedAt: at })))

// Kleinanzeigen: the Merkliste, seen 30 days ago and again now.
const merk = collect(conn.kleinanzeigen, fx('kleinanzeigen/merkliste-new.fixture.html'), 'https://www.kleinanzeigen.de/m-merkliste.html', 'watchlist', NOW)
for (const it of merk) it.times.firstSeenAt = NOW - 30 * DAY
items.push(...merk)

// A price history for two of them, and one that left the Merkliste.
events.push(
  { at: NOW - 12 * DAY, id: 'kleinanzeigen:1000000001', kind: 'metric', key: 'priceCents', from: 95000, to: 89000 },
  { at: NOW - 4 * DAY, id: 'kleinanzeigen:1000000001', kind: 'metric', key: 'priceCents', from: 89000, to: 80000 },
  { at: NOW - 2 * DAY, id: 'kleinanzeigen:1000000004', kind: 'sale', from: 'active', to: 'reserved' },
  { at: NOW - 1 * DAY, id: 'kleinanzeigen:1000000003', kind: 'liveness', from: 'live', to: 'gone' },
  { at: NOW - 6 * DAY, id: 'kleinanzeigen:1000000006', kind: 'left', list: 'watchlist' },
)

// A saved search for something to SELL: invented listings at a spread of prices, some ended.
const SEARCH = 'search:10115/synthetik-cap/k0l3331r20'
const search = collect(conn.kleinanzeigen, fx('kleinanzeigen/search-new.fixture.html'), 'https://www.kleinanzeigen.de/s-10115/synthetik-cap/k0l3331r20', SEARCH, NOW)
items.push(...search)
const places = ['Mitte', 'Wedding', 'Pankow', 'Neukölln', 'Kreuzberg', 'Moabit', 'Spandau']
const prices = [1500, 1800, 2000, 2200, 2500, 2500, 2800, 3000, 3500, 4000, 4500, 6000]
prices.forEach((cents, i) => {
  const gone = i % 4 === 1
  items.push(createItem({
    source: 'kleinanzeigen', sourceId: String(3000000100 + i), kind: 'listing',
    url: `https://www.kleinanzeigen.de/s-anzeige/synthetik-cap-${i}/${3000000100 + i}-156-6450`,
    title: `Synthetik Cap Modell ${String.fromCharCode(65 + i)}`, summary: 'Erfundene Anzeige für die Demo.',
    lists: [SEARCH], order: { [SEARCH]: i + 3 }, metrics: { priceCents: cents * 100 / 100 * 1, distanceKm: 2 + i },
    times: { firstSeenAt: NOW - (20 - i) * DAY, lastSeenAt: NOW - (gone ? 3 * DAY : 0), capturedAt: NOW },
    liveness: gone ? { state: 'gone', checkedAt: NOW - DAY, evidence: { kind: 'redirect', to: 'https://www.kleinanzeigen.de/s-x/c1' } } : { state: 'live', checkedAt: NOW },
    ext: { saleState: gone ? 'deleted' : (i === 6 ? 'reserved' : 'active'), negotiable: i % 2 === 0, shipping: i % 3 === 0, place: places[i % places.length], postalCode: '10115' },
  }))
})

// MakerWorld: the likes page, with one model enriched from its detail page.
const likes = collect(conn.makerworld, fx('makerworld/listing.fixture.html'), 'https://makerworld.com/en/@demo/likes', 'likes', NOW)
const detail = conn.makerworld.parseDetail(fx('makerworld/detail.fixture.html'))
const enriched = createItem(conn.makerworld.normalize(detail, { capturedAt: NOW, lists: ['likes'] }))
for (const it of likes) items.push(it.sourceId === enriched.sourceId ? { ...it, ...enriched, lists: it.lists, order: it.order } : it)

// YouTube: Watch Later.
items.push(...collect(conn.youtube, fx('youtube/watch-later.fixture.html'), 'https://www.youtube.com/playlist?list=WL', 'watch-later', NOW))

// openbrowsertabs: links shared from the phone, with the human's "why" — as the import host does it.
for (const raw of conn.openbrowsertabs.parseList(fx('openbrowsertabs/export.fixture.jsonl'))) {
  const p = conn.openbrowsertabs.normalize(raw, { capturedAt: NOW })
  p.canonicalUrl = canonicalFor(p.url) ?? p.canonicalUrl
  const intent = conn.openbrowsertabs.userIntent(raw)
  if (intent) p.user = intent
  items.push(createItem(p))
}

// Open tabs from two invented devices, as `stashling tabs` writes them (demo-tabs.mjs).
items.push(...demoTabs(NOW))

// The knowledge graph, built the way the box builds it after a sweep — against a "previous"
// build without the phone's links, so the discovery view has something new to show.
const previous = buildSidecar({ items: items.filter((i) => i.source !== 'openbrowsertabs'), lib: graphLib, canonicalFor, now: NOW - DAY })
const graph = buildSidecar({ items, lib: graphLib, canonicalFor, previous: JSON.parse(JSON.stringify(previous)), now: NOW, generation: 1 })
mkdirSync(path.join(OUT, 'graph'), { recursive: true })
writeFileSync(path.join(OUT, 'graph', 'graph.json'), JSON.stringify(graph))

mkdirSync(path.join(OUT, 'exports'), { recursive: true })
mkdirSync(path.join(OUT, 'history'), { recursive: true })
writeFileSync(path.join(OUT, 'exports', 'latest.jsonl'), toJsonl({
  items: items.map((i) => ({ ...i, raw: null })),
  attrs: [],
  meta: { generation: 1, exportedAt: NOW, extra: { slim: true, demo: true } },
}))
writeFileSync(path.join(OUT, 'history', 'events-2026-10.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n')
console.log(`demo data: ${items.length} items, ${events.length} events → ${OUT}`)
