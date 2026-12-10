/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  parseInterchange, parseEvents, indexEvents, signalsOf, baselineOf, priceSeries, deriveFacets, filterItems,
  sortItems, marketStats, quantile, histogram, chartRange, formatMetric, labelOf, valueLabel, listLabel, listsOf, safeHref, fold, parseGraph, fitGraph, themesOf, parseMarket, fitMarket,
} from '../public/lib/model.js'

const DAY = 864e5
const NOW = 1761800000000

const ad = (id, cents, extra = {}) => ({
  type: 'item', id: `kleinanzeigen:${id}`, source: 'kleinanzeigen', sourceId: id, kind: 'listing',
  title: `Ad ${id}`, lists: ['watchlist'], metrics: cents == null ? {} : { priceCents: cents },
  liveness: { state: 'live' }, membership: { state: 'listed' }, ext: { saleState: 'active' },
  times: { firstSeenAt: NOW - 30 * DAY, lastSeenAt: NOW, capturedAt: NOW }, ...extra,
})

test('reads interchange: items and meta, unknown types ignored, malformed lines counted [vision:exp-reads-interchange]', () => {
  const text = [
    JSON.stringify({ type: 'meta', exportedAt: NOW, extra: { slim: true } }),
    JSON.stringify(ad('1', 100)),
    JSON.stringify({ type: 'attr', itemId: 'x' }),
    '{not json',
    '',
  ].join('\n')
  const { items, meta, malformed } = parseInterchange(text)
  assert.equal(items.length, 1)
  assert.equal(meta.exportedAt, NOW)
  assert.equal(malformed, 1)
})

test('events: a torn last line from a crash mid-append is skipped, order is by time [vision:exp-reads-interchange]', () => {
  const ev = parseEvents('{"at":2,"id":"a","kind":"new"}\n{"at":1,"id":"b","kind":"new"}\n{"at":3,"id":"a","ki')
  assert.deepEqual(ev.map((e) => e.at), [1, 2])
})

test('a price drop is a signal with its percentage; a rise is not [vision:exp-badges-backed-by-observation]', () => {
  const evs = [
    { at: NOW - 3 * DAY, id: 'kleinanzeigen:1', kind: 'metric', key: 'priceCents', from: 52000, to: 45000 },
  ]
  assert.deepEqual(signalsOf(ad('1', 45000), evs, NOW).priceDrop, { from: 52000, to: 45000, pct: 13, at: NOW - 3 * DAY })
  const up = [{ at: NOW, id: 'kleinanzeigen:1', kind: 'metric', key: 'priceCents', from: 400, to: 500 }]
  assert.equal(signalsOf(ad('1', 500), up, NOW).priceDrop, undefined)
})

test('the platform\'s own struck-through price counts as a drop before the log has seen one [vision:exp-badges-backed-by-observation]', () => {
  const s = signalsOf(ad('2', 47500, { metrics: { priceCents: 47500, oldPriceCents: 49000 } }), [], NOW)
  assert.equal(s.priceDrop.pct, 3)
  assert.equal(s.priceDrop.shown, true)
})

test('gone, reserved, left, and back again [vision:exp-badges-backed-by-observation]', () => {
  assert.ok(signalsOf(ad('3', 1, { liveness: { state: 'gone', evidence: { kind: 'redirect' } } }), [], NOW).gone)
  assert.ok(signalsOf(ad('4', 1, { ext: { saleState: 'reserved' } }), [], NOW).reserved)
  const left = [{ at: NOW - DAY, id: 'x', kind: 'left', list: 'watchlist' }]
  assert.deepEqual(signalsOf(ad('5', 1), left, NOW).left, { list: 'watchlist', at: NOW - DAY })
  const back = [...left, { at: NOW, id: 'x', kind: 'joined', list: 'watchlist' }]
  assert.equal(signalsOf(ad('5', 1), back, NOW).left, undefined, 'back on the list: no longer "left"')
})

test('"new" means arrived after the first capture — not everything on a fresh box [vision:exp-badges-backed-by-observation]', () => {
  const first = ad('1', 1, { times: { firstSeenAt: NOW - 2 * DAY } })
  const later = ad('2', 1, { times: { firstSeenAt: NOW - DAY / 2 } })
  const baselineAt = baselineOf([first, later])
  assert.equal(baselineAt, NOW - 2 * DAY + DAY)
  assert.equal(signalsOf(first, [], NOW, { baselineAt }).isNew, undefined, 'part of the initial capture')
  assert.ok(signalsOf(later, [], NOW, { baselineAt }).isNew)
  assert.equal(signalsOf(ad('3', 1, { times: { firstSeenAt: NOW - 9 * DAY } }), [], NOW).isNew, undefined, 'older than a week')
})

test('price series starts at the first change\'s from and ends at the current value [vision:gk-price-history-survives]', () => {
  const evs = [
    { at: 10, kind: 'metric', key: 'priceCents', from: 600, to: 550 },
    { at: 20, kind: 'metric', key: 'priceCents', from: 550, to: 500 },
  ]
  const s = priceSeries(ad('6', 500, { times: { capturedAt: 30 } }), evs)
  assert.deepEqual(s.map((p) => p.cents), [600, 550, 500])
})

test('facets are derived from data: ranges, booleans, terms — no connector knowledge needed [vision:exp-generic-facets]', () => {
  const items = [
    ad('1', 100, { ext: { saleState: 'active', shipping: true, place: 'Mitte' } }),
    ad('2', 900, { ext: { saleState: 'reserved', shipping: false, place: 'Mitte' } }),
    ad('3', 500, { ext: { saleState: 'active', shipping: true, place: 'Giesing' } }),
  ]
  const f = deriveFacets(items)
  assert.deepEqual(f.ranges.map((r) => [r.key, r.min, r.max]), [['metrics.priceCents', 100, 900]])
  assert.deepEqual(f.bools.map((b) => [b.key, b.yes, b.no]), [['ext.shipping', 2, 1]])
  const sale = f.terms.find((t) => t.key === 'ext.saleState')
  assert.deepEqual(sale.values, [{ value: 'active', n: 2 }, { value: 'reserved', n: 1 }])
})

test('filter: text folds umlauts; a range EXCLUDES items without the metric (absent is not zero) [vision:exp-generic-facets]', () => {
  const items = [ad('1', 100, { title: 'Drucker mit Zubehör' }), ad('2', undefined, { title: 'Zubehoer-Kiste' }), ad('3', 90000)]
  assert.deepEqual(filterItems(items, { text: 'zubehoer' }).map((i) => i.sourceId), ['1', '2'])
  assert.deepEqual(filterItems(items, { text: 'Zubehör' }).map((i) => i.sourceId), ['1', '2'])
  assert.deepEqual(filterItems(items, { ranges: { 'metrics.priceCents': [null, 50000] } }).map((i) => i.sourceId), ['1'],
    'the item with no price is not "free"')
})

test('filter by term, bool, list, source and signal', () => {
  const items = [
    ad('1', 1, { ext: { saleState: 'reserved', shipping: true }, lists: ['watchlist'] }),
    ad('2', 1, { ext: { saleState: 'active', shipping: false }, lists: ['search:x'] }),
  ]
  assert.deepEqual(filterItems(items, { terms: { 'ext.saleState': new Set(['reserved']) } }).map((i) => i.sourceId), ['1'])
  assert.deepEqual(filterItems(items, { bools: { 'ext.shipping': false } }).map((i) => i.sourceId), ['2'])
  assert.deepEqual(filterItems(items, { list: 'search:x' }).map((i) => i.sourceId), ['2'])
  assert.deepEqual(filterItems(items, { source: 'makerworld' }), [])
  const sig = new Map([['kleinanzeigen:1', { reserved: true }]])
  assert.deepEqual(filterItems(items, { signal: 'reserved' }, sig).map((i) => i.sourceId), ['1'])
})

test('sorting by a metric puts items without it last, in both directions [vision:exp-generic-facets]', () => {
  const items = [ad('a', undefined), ad('b', 300), ad('c', 100)]
  assert.deepEqual(sortItems(items, 'priceAsc').map((i) => i.sourceId), ['c', 'b', 'a'])
  assert.deepEqual(sortItems(items, 'priceDesc').map((i) => i.sourceId), ['b', 'c', 'a'])
})

test('market: asking vs ended, giveaways excluded, a band only with enough evidence [vision:gk-sell-side-reference]', () => {
  const items = [
    ...[2000, 2500, 3000, 3500, 9000].map((c, i) => ad(`a${i}`, c)),
    ad('g', 0),                                                  // a giveaway says nothing about worth
    ad('e1', 1800, { liveness: { state: 'gone' } }),
    ad('e2', 2200, { liveness: { state: 'gone' } }),
    ad('r1', 2400, { ext: { saleState: 'reserved' } }),          // reserved: someone agreed to ~this
  ]
  const m = marketStats(items)
  assert.equal(m.asking.n, 5)
  assert.equal(m.asking.median, 3000)
  assert.equal(m.ended.n, 3)
  assert.equal(m.ended.median, 2200)
  assert.deepEqual(m.band, { lo: 2000, hi: 2200, basis: 'ended' })
  assert.equal(marketStats([ad('x', 100)]).band, null, 'one listing is not a market')
})

test('quantile and histogram', () => {
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5)
  assert.equal(quantile([], 0.5), null)
  const bins = histogram([0, 5, 10], 0, 10, 2)
  assert.deepEqual(bins.map((b) => b.n), [1, 2])
})

test('units follow the contract\'s key convention', () => {
  assert.equal(formatMetric('metrics.priceCents', 129950), '1.300 €')
  assert.equal(formatMetric('minPrintTimeHours', 2.25), '2,3 h')
  assert.equal(formatMetric('durationSec', 1938), '32 min')
  assert.equal(formatMetric('likes', undefined), '–')
  assert.equal(labelOf('metrics.minPrintTimeHours'), 'Druckzeit (min.)')
  assert.equal(labelOf('ext.saleState'), 'Status')
  assert.equal(labelOf('metrics.someNewThingHours'), 'Some new thing', 'an unknown key still gets a readable label')
  assert.equal(valueLabel('ext.saleState', 'reserved'), 'reserviert')
  assert.equal(valueLabel('ext.place', 'Mitte'), 'Mitte')
})

test('the chart axis stops at the far-out fence, not at the one absurd listing', () => {
  const r = chartRange([1500, 1800, 2000, 2200, 2500, 2800, 3000, 3500, 4000, 25000])
  assert.ok(r.hi < 25000 && r.hi >= 4000, `hi = ${r.hi}`)
  assert.equal(r.clipped, 1)
  assert.deepEqual(chartRange([100, 200, 300]), { lo: 100, hi: 300, clipped: 0 })
  assert.equal(chartRange([]), null)
})

test('list labels', () => {
  assert.equal(listLabel('watchlist'), 'Merkliste')
  assert.equal(listLabel('search:10115/retro-kappe/k0l3331r20'), 'Suche: retro kappe')
  assert.equal(listLabel('companion-watch:retro-kappe'), 'Suchauftrag: retro kappe')
  assert.equal(listLabel('collection:10129261'), 'Collection 10129261')
  const lists = listsOf([ad('1', 1), ad('2', 1, { lists: ['watchlist', 'search:x'] })])
  assert.deepEqual(lists.map((l) => [l.id, l.n]), [['watchlist', 2], ['search:x', 1]])
})

test('only absolute http(s) URLs become links', () => {
  assert.equal(safeHref('https://www.kleinanzeigen.de/s-anzeige/x/1'), 'https://www.kleinanzeigen.de/s-anzeige/x/1')
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//evil.example/x', '/relative', '', null]) {
    assert.equal(safeHref(bad), null, String(bad))
  }
})

test('a graph sidecar is read only when it says what it is [vision:exp-graph-sidecar-optional]', () => {
  assert.equal(parseGraph('not json'), null)
  assert.equal(parseGraph('{"type":"something-else","edges":[]}'), null)
  const g = parseGraph(JSON.stringify({ type: 'stashling-graph', version: '1.0.0', edges: [], related: { a: [{ id: 'b', why: ['x'] }] }, stack: ['a'] }))
  assert.deepEqual(g.related.a[0].why, ['x'])
  assert.deepEqual(g.stack, ['a'])
})

test('a graph older than the export is kept but marked stale, and never points at what is gone [vision:exp-graph-fits-export]', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]   // 'gone' left the export since the graph was built
  const raw = parseGraph(JSON.stringify({
    type: 'stashling-graph', generation: 1, edges: [],
    related: { a: [{ id: 'b', why: ['x'] }, { id: 'gone', why: ['y'] }], gone: [{ id: 'a', why: ['z'] }], c: [{ id: 'gone' }] },
    stack: ['gone', 'c'],
    communities: [{ label: 't', size: 3, members: ['a', 'b', 'gone'] }, { label: 'only-gone', size: 1, members: ['gone'] }, { label: 'broken' }],
    digest: { bridges: [{ src: 'a', dst: 'gone' }, { src: 'a', dst: 'c' }], newConnections: [{ src: 'gone', dst: 'b' }] },
  }))
  const g = fitGraph(raw, items, { generation: 2 })
  assert.equal(g.stale, true, 'generation 1 graph next to a generation 2 export')
  assert.deepEqual(Object.keys(g.related), ['a'], 'no entry for a gone item, none that would be empty')
  assert.deepEqual(g.related.a.map((r) => r.id), ['b'])
  assert.deepEqual(g.stack, ['c'])
  assert.deepEqual(g.communities.map((c) => [c.label, c.size, c.members]), [['t', 2, ['a', 'b']]], 'recounted; empty and malformed dropped')
  assert.deepEqual(g.digest.bridges, [{ src: 'a', dst: 'c' }])
  assert.deepEqual(g.digest.newConnections, [])
  // Same generation: current. Unstamped on either side: not accused.
  assert.equal(fitGraph(raw, items, { generation: 1 }).stale, false)
  assert.equal(fitGraph(raw, items, null).stale, false)
  assert.equal(fitGraph(null, items, { generation: 1 }), null)
})

test('Themen lists coherent themes with the members that carry them; an older graph shows its first members [vision:kg-theme-members]', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 's' }]
  const raw = parseGraph(JSON.stringify({
    type: 'stashling-graph', generation: 1, edges: [],
    communities: [
      { label: 'gizmo rail', terms: ['gizmo', 'rail'], coherent: true, size: 4, members: ['a', 'b', 'gone', 's'], shown: ['b', 'gone', 'a'] },
      { label: 'A stray video title', terms: [], coherent: false, size: 2, members: ['c', 's'], shown: ['c', 's'] },
      { label: 'old · style', size: 2, members: ['s', 'c'] },
    ],
  }))
  const g = fitGraph(raw, items, { generation: 1 })
  assert.deepEqual(g.communities[0].shown, ['b', 'a'], 'shown is fitted to the export like members')
  const themes = themesOf(g)
  assert.deepEqual(themes.map((t) => t.label), ['gizmo rail', 'old · style'], 'an incoherent community is not a theme')
  assert.deepEqual(themes[0].show, ['b', 'a'], 'the stray s is a member but not shown')
  assert.deepEqual(themes[1].show, ['s', 'c'], 'a graph before 1.3 has no `shown`: its first members, as before')
  assert.deepEqual(themesOf(null), [])
})

test('fold', () => {
  assert.equal(fold('Größe ÄÖÜ'), 'groesse aeoeue')
})

test('index events by id', () => {
  const m = indexEvents([{ at: 1, id: 'a' }, { at: 2, id: 'a' }, { at: 3, kind: 'suspicious-capture' }])
  assert.equal(m.get('a').length, 2)
  assert.equal(m.size, 1, 'events without an id (run-level) are not attached to items')
})

test('the market sidecar is read only when it says what it is, and fitted to the export [vision:exp-graph-fits-export]', () => {
  assert.equal(parseMarket('nope'), null)
  assert.equal(parseMarket('{"type":"stashling-market","version":2,"byItem":{}}'), null, 'an unknown version is not guessed at')
  const raw = parseMarket(JSON.stringify({
    type: 'stashling-market', version: 1, generation: 3,
    groups: [{ id: 'g1', label: 'Synthetik Konsole', members: ['a', 'gone'], accessoryMembers: ['gone'] }, { id: 'g2', members: ['gone'] }],
    categories: [{ cat: 'gaming', groups: ['g1', 'g2'] }, { cat: 'other', groups: ['g2'] }],
    byItem: { a: { group: 'g1', score: { total: 52 } }, gone: { group: 'g2' } },
    alerts: [{ id: 'a', fromCents: 10000, toCents: 9000 }, { id: 'gone' }],
  }))
  const m = fitMarket(raw, [{ id: 'a' }], { generation: 4 })
  assert.deepEqual(m.groups.map((g) => [g.id, g.members, g.accessoryMembers]), [['g1', ['a'], []]])
  assert.deepEqual(m.categories.map((c) => [c.cat, c.groups]), [['gaming', ['g1']]], 'an emptied category disappears')
  assert.deepEqual(Object.keys(m.byItem), ['a'])
  assert.deepEqual(m.alerts.map((a) => a.id), ['a'])
  assert.equal(m.groupById.g1.label, 'Synthetik Konsole')
  assert.equal(m.stale, true)
  assert.equal(fitMarket(null, [], null), null)
})