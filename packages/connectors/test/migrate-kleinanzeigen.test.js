/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The grosse-kleinanzeigen ("Kleinanzeigen Companion") export migration.
 *
 * Row by row against the synthetic fixture (fixtures/kleinanzeigen-companion/README.md says what
 * each row encodes), then the one property that decides whether a migration helps or hurts: an
 * ad migrated here and the same ad collected later by the connector are ONE item. That is proven
 * by running the connector's own fixture tiles through both paths.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  fromCompanionExport, looksLikeCompanionExport, watchListId, cleanLocation, eventsFileFor,
  WATCHLIST, COMPANION_WATCH_PREFIX,
} from '../src/migrate/kleinanzeigen-companion.js'
import ka, { parseList, normalize, searchListId } from '../src/kleinanzeigen.js'
import { decodeEntities } from '../src/_shared/html.js'
import { createItem, validateItem, mergeItems, toJsonl, fromJsonl } from '../../core/src/index.js'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const exportText = read('../../../fixtures/kleinanzeigen-companion/export.fixture.json')
const NOW = 1762500000000
const run = () => fromCompanionExport(exportText, { now: NOW })
const byId = (items) => Object.fromEntries(items.map((i) => [i.sourceId, i]))
const W1 = `${COMPANION_WATCH_PREFIX}synthetik-kappe`
const W2 = 'search:synthetik-tisch-eiche/k0'

// ── detection ───────────────────────────────────────────────────────────────────────────────

test('detects a companion export, and nothing else', () => {
  assert.equal(looksLikeCompanionExport(exportText), true)
  assert.equal(looksLikeCompanionExport(JSON.parse(exportText)), true)
  assert.equal(looksLikeCompanionExport('﻿' + exportText), true, 'a BOM does not hide it')
  assert.equal(looksLikeCompanionExport('{"ads":[]}'), false, 'an array of ads is some other format')
  assert.equal(looksLikeCompanionExport('{"items":{}}'), false)
  assert.equal(looksLikeCompanionExport('{"type":"meta","schema":1}\n{"type":"item"}'), false, 'Stashling JSONL is not it')
  assert.equal(looksLikeCompanionExport('not json'), false)
  assert.equal(looksLikeCompanionExport(null), false)
  assert.throws(() => fromCompanionExport('{"nope":1}'), /not a Kleinanzeigen Companion export/)
})

// ── the report ──────────────────────────────────────────────────────────────────────────────

test('report: counts, and the one row that is skipped with its reason', () => {
  const { report, items, events, lists } = run()
  assert.equal(report.ads, 9)
  assert.equal(report.watches, 2)
  // 8 admitted ads + 2 watch-only listings; 9000000008 is on both and is ONE item.
  assert.equal(report.items, 10)
  assert.equal(items.length, 10)
  assert.equal(report.events, events.length)
  assert.deepEqual(report.skipped, [{ id: '9000000009', reason: 'id-does-not-match-key' }])
  assert.deepEqual(lists.map((l) => l.id), [WATCHLIST, W1, W2])
  assert.equal(lists[0].label, 'Merkliste')
  assert.deepEqual(report.watchLists.map((w) => [w.watch, w.list, w.exact, w.listings]),
    [['w-synth-1', W1, false, 2], ['w-synth-2', W2, true, 1]])
})

// ── every row ───────────────────────────────────────────────────────────────────────────────

test('row 1: active, 3-step price history, attributes, a detail check', () => {
  // The full description is checked on its own, below the ext snapshot.
  const { ext: { description, ...ext }, ...rest } = byId(run().items)['9000000001']
  const i = { ...rest, ext }
  assert.equal(i.id, 'kleinanzeigen:9000000001')
  assert.equal(i.kind, 'listing')
  assert.equal(i.url, 'https://www.kleinanzeigen.de/s-anzeige/synthetik-drucker-x-pro/9000000001-168-3331')
  assert.equal(i.canonicalUrl, 'https://www.kleinanzeigen.de/s-anzeige/9000000001')
  assert.equal(i.title, 'Synthetik Drucker X Pro mit Zubehör')
  assert.equal(i.summary, 'Verkaufe meinen Testdrucker mit viel Zubehör...')
  assert.deepEqual(i.metrics, { priceCents: 80000 })
  assert.deepEqual(i.lists, [WATCHLIST])
  assert.equal(i.liveness.state, 'live')
  assert.equal(i.liveness.checkedAt, 1762300000000, 'the last detail check')
  assert.deepEqual(i.membership, { state: 'listed', checkedAt: 1762400000000 })
  assert.deepEqual(i.times, { publishedAt: null, firstSeenAt: 1761800000000, lastSeenAt: 1762400000000, capturedAt: 1762400000000 })
  assert.deepEqual(i.ext, {
    saleState: 'active', negotiable: true, giveaway: false, shipping: true,
    locationText: '10115 Mitte', postalCode: '10115', place: 'Mitte',
    attributes: { zustand: 'Sehr Gut', art: '3D-Drucker' }, detailCheckedAt: 1762300000000,
  })
  assert.equal(i.raw.contentType, 'application/json')
  assert.equal(JSON.parse(i.raw.body).id, '9000000001', 'raw is the companion record, verbatim')
  assert.match(i.raw.hash, /^fnv1a64-[0-9a-f]{16}$/)
  assert.equal(i.raw.capturedAt, NOW)
  assert.equal(description, 'Verkaufe meinen Testdrucker mit viel Zubehör. Läuft einwandfrei.', 'the detail check kept more than the snippet')
})

test('row 1: the price history becomes metric events — the first entry is the baseline', () => {
  const ev = run().events.filter((e) => e.id === 'kleinanzeigen:9000000001')
  assert.deepEqual(ev, [
    { at: 1761800000000, id: 'kleinanzeigen:9000000001', kind: 'new' },
    { at: 1762000000000, id: 'kleinanzeigen:9000000001', kind: 'metric', key: 'priceCents', from: 90000, to: 85000 },
    { at: 1762200000000, id: 'kleinanzeigen:9000000001', kind: 'metric', key: 'priceCents', from: 85000, to: 80000 },
  ])
})

test('row 2: price cut — oldPriceCents, and one metric event', () => {
  const { items, events } = run()
  const i = byId(items)['9000000002']
  assert.deepEqual(i.metrics, { priceCents: 47500, oldPriceCents: 49000 })
  assert.deepEqual(events.filter((e) => e.id === i.id && e.kind === 'metric'),
    [{ at: 1762100000000, id: i.id, kind: 'metric', key: 'priceCents', from: 49000, to: 47500 }])
})

test('row 3: deleted after being seen active — gone by the platform\'s statement, dated at endedAt', () => {
  const { items, events } = run()
  const i = byId(items)['9000000003']
  assert.equal(i.liveness.state, 'gone')
  assert.deepEqual(i.liveness.evidence, { kind: 'companion-status', text: 'deleted' })
  assert.equal(i.ext.saleState, 'deleted')
  assert.equal(i.membership.state, 'listed', 'still on the Merkliste — gone and listed are two axes')
  assert.equal(i.metrics.priceCents, 63000, 'the last price survives — it is the sale reference')
  assert.deepEqual(events.filter((e) => e.id === i.id && e.kind !== 'new'), [
    { at: 1762100000000, id: i.id, kind: 'sale', from: 'active', to: 'deleted' },
    { at: 1762100000000, id: i.id, kind: 'liveness', from: 'live', to: 'gone' },
  ])
})

test('row 4: reserved AND unlisted — live, reserved, unlisted; no tombstone from "unlisted"', () => {
  const { items, events } = run()
  const i = byId(items)['9000000004']
  assert.equal(i.liveness.state, 'live')
  assert.equal(i.ext.saleState, 'reserved')
  assert.equal(i.membership.state, 'unlisted')
  assert.deepEqual(i.lists, [WATCHLIST], 'membership is history: the list stays, the state says you removed it')
  assert.deepEqual(events.filter((e) => e.id === i.id && e.kind !== 'new'),
    [{ at: 1762000000000, id: i.id, kind: 'sale', from: 'active', to: 'reserved' }])
  assert.ok(!events.some((e) => e.id === i.id && e.kind === 'liveness'))
})

test('no item is ever tombstoned by "unlisted" alone', () => {
  const data = JSON.parse(exportText)
  for (const ad of Object.values(data.ads)) { ad.status = 'active'; ad.unlisted = true; delete ad.endedAt }
  const { items, events } = fromCompanionExport(data, { now: NOW })
  const fromAds = items.filter((i) => i.lists.includes(WATCHLIST))
  assert.ok(fromAds.length >= 7)
  for (const i of fromAds) {
    assert.equal(i.liveness.state, 'live', i.id)
    assert.equal(i.membership.state, 'unlisted', i.id)
  }
  assert.ok(!events.some((e) => e.kind === 'liveness' || e.kind === 'left'))
})

test('row 5: a giveaway is a real 0, not an absent price', () => {
  const i = byId(run().items)['9000000005']
  assert.equal(i.metrics.priceCents, 0)
  assert.ok('priceCents' in i.metrics)
  assert.equal(i.ext.giveaway, true)
})

test('row 6: no price is NO priceCents key — absent is not zero', () => {
  const { items, events } = run()
  const i = byId(items)['9000000006']
  assert.deepEqual(i.metrics, {})
  assert.equal(i.ext.giveaway, false, '"Zu verschenken" always stored price 0, so no price is not a giveaway — as the connector says')
  assert.equal(i.ext.negotiable, true)
  assert.equal(i.summary, 'Preis: 50 € VB', 'a price in the description stays text')
  assert.ok(!events.some((e) => e.id === i.id && e.kind === 'metric'))
})

test('row 7: first seen already deleted — gone, unlisted, and NO invented transition', () => {
  const { items, events } = run()
  const i = byId(items)['9000000007']
  assert.equal(i.liveness.state, 'gone')
  assert.equal(i.membership.state, 'unlisted')
  assert.deepEqual(events.filter((e) => e.id === i.id).map((e) => e.kind), ['new'])
})

test('a "deleted" only the companion\'s own detail check said is unknown, not gone — that check also said it for a blocked fetch', () => {
  const data = JSON.parse(exportText)
  const ad = data.ads['9000000003']
  // The check wrote lastChecked and lastSeen with one `now`, and no tile sighting came after it.
  ad.lastChecked = ad.lastSeen = ad.endedAt = 1762300000000
  const { items, events, report } = fromCompanionExport(data, { now: NOW })
  const i = byId(items)['9000000003']
  assert.equal(i.liveness.state, 'unknown')
  assert.deepEqual(i.liveness.evidence, { kind: 'companion-detail-check', text: 'deleted' })
  assert.ok(!('saleState' in i.ext), 'not the same claim under another key')
  assert.equal(i.metrics.priceCents, 63000, 'the last price is kept')
  assert.deepEqual(events.filter((e) => e.id === i.id).map((e) => e.kind), ['new'], 'no invented transition')
  assert.equal(report.unconfirmedDeleted, 1)
  // A tile sighting AFTER the check re-read the status from the tile: that one is the platform's.
  ad.lastSeen = 1762400000000
  const again = byId(fromCompanionExport(data, { now: NOW }).items)['9000000003']
  assert.equal(again.liveness.state, 'gone')
  assert.equal(again.ext.saleState, 'deleted')
  assert.equal(run().report.unconfirmedDeleted, 0)
})

test('row 8: entities and zero-width junk in the place are cleaned exactly as the connector cleans them', () => {
  const i = byId(run().items)['9000000008']
  // The connector's `decodeEntities` turns a TERMINATED `&#8203;` into U+200B and leaves the
  // unterminated `&#8203` (the form real exports carry) alone; `normText` collapses whitespace.
  // Nothing strips U+200B. The migrated place is therefore exactly what a sweep would write.
  assert.equal(i.ext.locationText, '10115 Berlin-​Mitte -​ Tiergarten-&#8203Synth')
  assert.equal(i.ext.postalCode, '10115')
  assert.equal(i.ext.place, 'Berlin-​Mitte -​ Tiergarten-&#8203Synth')
  assert.equal(cleanLocation('10115&nbsp; Mitte &amp;#8203;Synth '), '10115 Mitte ​Synth')
  assert.equal(cleanLocation(decodeEntities('10115 A-&#8203;B')), cleanLocation('10115 A-&#8203;B'), 'decoding twice changes nothing')
})

test('row 8 is saved AND in a watch: one item, both lists, the earlier first sighting', () => {
  const { items, events } = run()
  const i = byId(items)['9000000008']
  assert.deepEqual(i.lists, [WATCHLIST, W1])
  assert.equal(i.times.firstSeenAt, 1761995000000, 'the watch saw it before it was saved')
  assert.equal(i.times.lastSeenAt, 1762400000000)
  assert.equal(i.ext.saleState, 'active', 'the Merkliste record is the richer one and wins')
  assert.equal(items.filter((x) => x.sourceId === '9000000008').length, 1)
  assert.deepEqual(events.filter((e) => e.id === i.id), [{ at: 1761995000000, id: i.id, kind: 'new' }])
})

test('watch listing ended without a "reserved" verdict: liveness unknown, never gone', () => {
  const i = byId(run().items)['9000000101']
  assert.deepEqual(i.lists, [W1])
  assert.equal(i.liveness.state, 'unknown', 'the companion also calls a failed fetch "ended"')
  assert.equal(i.liveness.evidence.kind, 'companion-watch-ended')
  assert.equal(i.membership.state, 'listed', 'a 3-page scan is not a complete snapshot')
  assert.deepEqual(i.metrics, { priceCents: 2200 }, 'the ended check\'s price is the last one seen')
  assert.ok(!('saleState' in i.ext))
  assert.ok(!('negotiable' in i.ext), 'never stored for a listing, so never guessed')
})

test('watch listing ended as reserved: live + reserved, on the exact search list', () => {
  const i = byId(run().items)['9000000102']
  assert.deepEqual(i.lists, [W2])
  assert.equal(i.liveness.state, 'live')
  assert.equal(i.ext.saleState, 'reserved')
  assert.equal(i.metrics.priceCents, 14000)
})

// ── saved-search list ids ───────────────────────────────────────────────────────────────────

test('a watch gets the connector\'s search id only when the URL is exact; otherwise its own list', () => {
  const settings = { locationId: '3331', radiusKm: 20 }
  // nationwide only: the URL depends on nothing but the keywords → the connector's own id
  const n = watchListId({ id: 'a', keywords: 'Synthetik Tisch Eiche', local: false, nationwide: true }, settings)
  assert.equal(n.exact, true)
  assert.equal(n.id, searchListId('https://www.kleinanzeigen.de/s-synthetik-tisch-eiche/k0'))
  // local without a learned location degrades to nationwide in the companion, so it is exact too
  assert.equal(watchListId({ id: 'b', keywords: 'Kappe', local: true, nationwide: false }, {}).id, 'search:kappe/k0')
  // umlauts fold the companion's way
  assert.equal(watchListId({ id: 'c', keywords: 'Größe Bücher', nationwide: true }, {}).id, 'search:groesse-buecher/k0')
  // local + nationwide: the hits of two searches are merged — not attributable
  const both = watchListId({ id: 'd', keywords: 'Synthetik Kappe', local: true, nationwide: true }, settings)
  assert.equal(both.exact, false)
  assert.equal(both.id, `${COMPANION_WATCH_PREFIX}synthetik-kappe`, 'named by what it watches')
  assert.deepEqual(both.candidates, ['search:synthetik-kappe/k0l3331r20', 'search:synthetik-kappe/k0'])
  // local only: depends on the radius at scan time, which the export does not keep
  const loc = watchListId({ id: 'e', keywords: 'Synthetik Kappe', local: true, nationwide: false }, settings)
  assert.equal(loc.exact, false)
  assert.equal(loc.id, `${COMPANION_WATCH_PREFIX}synthetik-kappe`)
  assert.equal(watchListId({ id: 'f', keywords: '', local: true }, settings).id, `${COMPANION_WATCH_PREFIX}f`, 'no keywords: the watch id is all there is')
})

// ── zones and the contract ──────────────────────────────────────────────────────────────────

test('every item validates, and the mapper writes no user zone', () => {
  for (const i of run().items) {
    assert.deepEqual(validateItem(i), [], `${i.id}: ${validateItem(i).join('; ')}`)
    assert.deepEqual(i.user, {}, `${i.id} has an empty user zone`)
    for (const v of Object.values(i.metrics)) assert.ok(Number.isInteger(v), `${i.id} metrics are integer cents`)
  }
})

test('a migrated item merged under an existing user zone leaves the human\'s keys alone', () => {
  const [item] = run().items
  const stored = { ...item, user: { note: 'synthetische Notiz', unknownKey: [1] } }
  const merged = mergeItems(stored, item, { writer: 'import' })
  assert.deepEqual(merged.user, stored.user)
})

test('events are in the box\'s change-log format, sorted, and file by month', () => {
  const { events } = run()
  const shapes = { new: ['at', 'id', 'kind'], metric: ['at', 'id', 'kind', 'key', 'from', 'to'], sale: ['at', 'id', 'kind', 'from', 'to'], liveness: ['at', 'id', 'kind', 'from', 'to'] }
  for (const e of events) {
    assert.deepEqual(Object.keys(e), shapes[e.kind], JSON.stringify(e))
    assert.match(e.id, /^kleinanzeigen:\d+$/)
    if (e.kind === 'metric') assert.ok(Number.isInteger(e.from) && Number.isInteger(e.to))
  }
  for (let k = 1; k < events.length; k++) assert.ok(events[k - 1].at <= events[k].at)
  assert.equal(events.filter((e) => e.kind === 'new').length, 10, 'one "new" per item')
  assert.equal(events.filter((e) => e.kind === 'metric').length, 3)
  assert.equal(eventsFileFor(1761800000000), 'events-2025-10.jsonl')
})

test('idempotent: the same export maps to the same output, and survives the interchange round trip', () => {
  const a = run()
  const b = fromCompanionExport(JSON.parse(exportText), { now: NOW })
  assert.deepEqual(a, b)
  assert.deepEqual(fromCompanionExport(exportText, { now: NOW }), a)
  const back = fromJsonl(toJsonl({ items: a.items })).items
  assert.deepEqual(back, a.items)
  for (const i of a.items) assert.deepEqual(mergeItems(i, i, { writer: 'connector', countSighting: false }).lists, i.lists)
})

// ── indistinguishable from the connector ────────────────────────────────────────────────────

const MERK = 'https://www.kleinanzeigen.de/m-merkliste.html'
const AT = 1761800000000

/**
 * What the companion would have stored for a tile — its own `upsertAds` rules, applied to the
 * port's `parseList` row (the port is field-for-field the companion's parser; see
 * kleinanzeigen.test.js). Euros, as the companion keeps them.
 */
function companionRecordFrom(row, at) {
  const rec = {
    id: row.id, url: row.url, title: row.title, locationText: row.locationText,
    descriptionSnippet: row.descriptionSnippet, shipping: row.shipping, negotiable: row.negotiable,
    status: row.status, saved: true, firstSeen: at, lastSeen: at, priceHistory: [],
  }
  if (row.price != null) { rec.price = row.price; rec.priceHistory.push({ ts: at, price: row.price }) }
  if (row.oldPrice != null) rec.oldPrice = row.oldPrice
  if (row.status !== 'active') rec.endedAt = at
  for (const k of ['url', 'title', 'locationText', 'descriptionSnippet']) if (!rec[k]) delete rec[k]
  return rec
}

test('the connector\'s own Merkliste tiles, both paths: same id, canonicalUrl, url, lists, metrics, state, ext', () => {
  const html = read('../../../fixtures/kleinanzeigen/merkliste-new.fixture.html')
  const rows = parseList(html, { url: MERK })
  assert.equal(rows.length, 7)
  const viaConnector = rows.map((r) => createItem(normalize(r, { url: MERK, list: ka.lists[0].instanceId(MERK), capturedAt: AT })))
  const ads = Object.fromEntries(rows.map((r) => [r.id, companionRecordFrom(r, AT)]))
  const viaMigration = byId(fromCompanionExport({ ads }, { now: NOW }).items)

  for (const c of viaConnector) {
    const m = viaMigration[c.sourceId]
    assert.ok(m, `${c.id} migrated`)
    for (const k of ['id', 'source', 'sourceId', 'kind', 'url', 'canonicalUrl', 'title', 'summary', 'lists', 'metrics']) {
      assert.deepEqual(m[k], c[k], `${c.id}.${k}`)
    }
    assert.equal(m.liveness.state, c.liveness.state, `${c.id} liveness`)
    assert.equal(m.membership.state, c.membership.state, `${c.id} membership`)
    // Every ext key the migration writes is one the connector writes, with the same value. The
    // connector's `layout` is a parser fact the companion never stored.
    const { layout, ...cext } = c.ext
    assert.deepEqual(m.ext, cext, `${c.id} ext`)
    // And the connector's canonicalize agrees with the migration for the address the page gave.
    assert.equal(ka.canonicalize(m.url), m.canonicalUrl)
  }
})

test('a later sweep of a migrated ad is a merge, not a second item, and keeps the migrated history', () => {
  const html = read('../../../fixtures/kleinanzeigen/merkliste-new.fixture.html')
  const rows = parseList(html, { url: MERK })
  const ads = Object.fromEntries(rows.map((r) => [r.id, companionRecordFrom(r, AT)]))
  const store = new Map(fromCompanionExport({ ads }, { now: NOW }).items.map((i) => [i.id, i]))
  const sweep = rows.map((r) => createItem(normalize(r, { url: MERK, list: 'watchlist', capturedAt: AT + 86400000 })))
  for (const s of sweep) store.set(s.id, mergeItems(store.get(s.id), s, { writer: 'connector' }))
  assert.equal(store.size, rows.length, 'no duplicates')
  for (const i of store.values()) {
    assert.equal(i.times.firstSeenAt, AT, 'the migrated first sighting survives')
    assert.deepEqual(i.lists, ['watchlist'])
  }
})

test('a search tile through a nationwide watch: same id, canonicalUrl and list as the connector', () => {
  const SEARCH = 'https://www.kleinanzeigen.de/s-synthetik-cap/k0'
  const html = read('../../../fixtures/kleinanzeigen/search-new.fixture.html')
  const [row] = parseList(html, { url: SEARCH })
  const list = ka.lists.find((l) => l.match(SEARCH)).instanceId(SEARCH)
  const c = createItem(normalize(row, { url: SEARCH, list, capturedAt: AT }))
  const watch = {
    id: 'w', name: 'Synthetik Cap', keywords: 'Synthetik Cap', local: false, nationwide: true, lastScanAt: AT,
    listings: { [row.id]: { id: row.id, title: row.title, url: row.url, price: row.price, shipping: row.shipping, status: 'active', firstSeenAt: AT, lastSeenAt: AT } },
  }
  const [m] = fromCompanionExport({ ads: {}, watches: { w: watch } }, { now: NOW }).items
  for (const k of ['id', 'url', 'canonicalUrl', 'title', 'lists']) assert.deepEqual(m[k], c[k], k)
  // The listing kept no place, so only the price can agree; the distance arrives with the sweep.
  assert.equal(m.metrics.priceCents, c.metrics.priceCents)
  assert.equal(m.ext.shipping, c.ext.shipping)
  assert.equal(m.ext.saleState, c.ext.saleState)
})

test('the full description is kept in ext.description when it says more than the snippet [vision:gk-spec-description-kept]', () => {
  const ad = (o) => ({ id: '9000000099', title: 'Beispiel Rechner 14', status: 'active', saved: true, price: 500, lastSeen: AT, ...o })
  const one = (o) => fromCompanionExport({ ads: { 9000000099: ad(o) } }, { now: NOW }).items[0]
  const full = 'Beispiel Rechner 14 Zoll.\nTechnische Daten:\n- 16 GB RAM\n-   512 GB SSD'
  const i = one({ description: full, descriptionSnippet: 'Beispiel Rechner 14 Zoll. Technische...' })
  assert.equal(i.summary, 'Beispiel Rechner 14 Zoll. Technische...', 'summary stays the snippet a tile sweep writes')
  assert.equal(i.ext.description, 'Beispiel Rechner 14 Zoll.\nTechnische Daten:\n- 16 GB RAM\n- 512 GB SSD', 'line breaks kept, spaces collapsed')
  assert.ok(!('description' in one({ descriptionSnippet: 'Kurz' }).ext), 'no description, no key')
  assert.ok(!('description' in one({ description: 'Kurz', descriptionSnippet: 'Kurz' }).ext), 'not longer than the snippet: nothing new to keep')
  assert.equal(one({ description: full }).summary, normalized(full), 'with no snippet the description still stands in for the summary')
})

const normalized = (s) => s.replace(/\s+/g, ' ').trim()