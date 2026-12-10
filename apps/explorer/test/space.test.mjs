/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The Raum view's geometry: grouping, layout, camera, picking, motion. Invented items only. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { classify } from '../public/lib/tabkind.js'
import {
  CARD, ISLAND, lodOf, groupEntries, layout, fitRect, zoomAt, clampCam, toScreen, toWorld, viewOf, camOf,
  interpolateZoom, hitTest, visibleIslands, neighbour, searchIds, islandLinks, islandFacts, isTab, devicesOf,
  freshness, columnsFor,
} from '../public/lib/space.js'

const item = (id, url, title, extra = {}) => ({ id, url, title, source: 'openbrowsertabs', lists: ['tabs:p'], ext: { openOn: [{ device: 'p', label: 'Telefon', position: Number(id.slice(1)) }] }, membership: { state: 'listed' }, ...extra })
const entry = (it) => ({ id: it.id, it, c: classify(it), fresh: null })
const ITEMS = [
  item('t1', 'https://www.mydealz.de/deals/a-1', 'Deal A für 10 €'),
  item('t2', 'https://www.mydealz.de/deals/b-2', 'Deal B für 20 €'),
  item('t3', 'https://www.amazon.de/x/dp/B0DEMO0001', 'Produkt C'),
  item('t4', 'https://github.com/demo/d', 'demo/d'),
  item('t5', 'https://www.youtube.com/watch?v=e', 'Video E'),
  item('t6', 'https://www.mydealz.de/deals/c-3', 'Deal F für 30 €'),
]

test('[vision:exp-raum-lod] a card shows more the larger it is on screen', () => {
  assert.equal(lodOf(0.05), 'dot')
  assert.equal(lodOf(0.3), 'tile')
  assert.equal(lodOf(1), 'card')
  assert.equal(lodOf(2), 'rich')
  assert.ok(lodOf(20 / CARD.w) === 'dot' && lodOf(30 / CARD.w) === 'tile', 'the boundary is in screen pixels')
})

test('tabs are what is open on a device; a closed one is not', () => {
  assert.equal(isTab(ITEMS[0]), true)
  assert.equal(isTab({ lists: ['watch-later'] }), false)
  assert.equal(isTab({ ...ITEMS[0], membership: { state: 'unlisted' } }), false)
  assert.deepEqual(devicesOf({ lists: ['tabs:a', 'saved'], ext: {} }), [{ id: 'a', label: 'a' }])
})

test('freshness ranks tabs by position per device: the last tab opened is the newest', () => {
  const es = ITEMS.map(entry)
  const f = freshness(es)
  assert.equal(f.get('t6'), 1)
  assert.equal(f.get('t1'), 0)
  assert.ok(f.get('t3') > f.get('t2'))
})

test('[vision:exp-raum-lod] grouping by kind keeps the kinds in their fixed order, newest first inside', () => {
  const es = ITEMS.map(entry)
  const fr = freshness(es); for (const e of es) e.fresh = fr.get(e.id)
  const g = groupEntries(es, 'kind')
  assert.deepEqual(g.map((x) => x.key), ['k:deal', 'k:product', 'k:video', 'k:project'])
  assert.deepEqual(g[0].entries.map((e) => e.id), ['t6', 't2', 't1'])
})

test('[vision:exp-raum-lod] grouping by theme uses the graph\'s coherent communities; a theme of one goes back to its kind', () => {
  const es = ITEMS.map(entry)
  const communities = [
    { id: 'c1', label: 'demo thema', coherent: true, members: ['t1', 't3'] },
    { id: 'c2', label: 'allein', coherent: true, members: ['t4', 'zz-not-in-scope'] },
    { id: 'c3', label: 'falsch', coherent: false, members: ['t5', 't6'] },
  ]
  const g = groupEntries(es, 'theme', { communities })
  const keys = g.map((x) => x.key)
  assert.ok(keys.includes('t:c1'))
  assert.ok(!keys.includes('t:c2'), 'one member in scope is not a theme here')
  assert.ok(!keys.includes('t:c3'), 'an incoherent community is not shown as a theme')
  assert.equal(g[0].key, 't:c1', 'themes before the leftovers')
  assert.match(g.find((x) => x.key === 'k:deal').label, /Weitere Deals/)
})

test('[vision:exp-raum-lod] grouping by site gathers rare hosts; by device separates tabs open on several devices', () => {
  const es = ITEMS.map(entry)
  const s = groupEntries(es, 'site')
  assert.equal(s[0].label, 'mydealz.de')
  assert.equal(s.at(-1).label, 'Weitere Seiten')
  const two = entry(item('t9', 'https://example.test/', 'x', { ext: { openOn: [{ device: 'p', label: 'Telefon', position: 9 }, { device: 'q', label: 'Tablet', position: 1 }] } }))
  const d = groupEntries([...es, two], 'device')
  assert.equal(d[0].label, 'Auf mehreren Geräten')
})

test('[vision:exp-raum-lod] layout: every card gets a cell, islands never overlap, bounds hold everything', () => {
  const many = Array.from({ length: 50 }, (_, i) => entry(item(`t${i + 1}`, `https://ex${i % 7}.test/a-${i}`, `T${i}`)))
  const lay = layout(groupEntries(many, 'site'), { aspect: 16 / 9 })
  assert.equal(lay.cards.size, 50)
  for (const a of lay.islands) {
    for (const b of lay.islands) {
      if (a === b) continue
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
      assert.equal(overlap, false, `${a.label} / ${b.label}`)
    }
  }
  for (const c of lay.cards.values()) {
    assert.ok(c.x >= c.island.x + ISLAND.pad - 1e-9 && c.x + c.w <= c.island.x + c.island.w + 1e-9)
    assert.ok(c.y >= c.island.y + ISLAND.head - 1e-9 && c.y + c.h <= c.island.y + c.island.h + 1e-9)
    assert.ok(c.x + c.w <= lay.bounds.w && c.y + c.h <= lay.bounds.h)
  }
  assert.equal(columnsFor(1), 1)
  assert.ok(columnsFor(1160) > 30, 'a big island is wide, not a tower')
})

test('[vision:exp-raum-camera] camera: screen and world are inverse; zoom keeps the point under the cursor; fit shows a rect whole', () => {
  const cam = { x: 100, y: 50, k: 0.5 }
  const [sx, sy] = toScreen(cam, 300, 250)
  assert.deepEqual(toWorld(cam, sx, sy), [300, 250])
  const z = zoomAt(cam, 400, 300, 2)
  assert.deepEqual(toWorld(z, 400, 300), toWorld(cam, 400, 300))
  assert.equal(z.k, 1)
  assert.equal(zoomAt(cam, 0, 0, 1000, { max: 3 }).k, 3, 'clamped')
  const r = { x: 0, y: 0, w: 1000, h: 500 }
  const f = fitRect(r, 800, 600, 0)
  const [x0, y0] = toScreen(f, 0, 0); const [x1, y1] = toScreen(f, 1000, 500)
  assert.ok(x0 >= -1e-9 && y0 >= -1e-9 && x1 <= 800 + 1e-9 && y1 <= 600 + 1e-9)
  const withPanel = fitRect(r, 800, 600, 0, { right: 300 })
  assert.ok(toScreen(withPanel, 1000, 0)[0] <= 500 + 1e-9, 'a side panel is not covered')
  const v = viewOf(cam, 800, 600)
  const back = camOf(v, 800, 600)
  assert.ok(Math.abs(back.x - cam.x) < 1e-9 && Math.abs(back.k - cam.k) < 1e-12)
})

test('[vision:exp-raum-camera] the plane cannot be lost: the camera keeps a sliver of it on screen', () => {
  const b = { x: 0, y: 0, w: 1000, h: 1000 }
  const c = clampCam({ x: 1e6, y: -1e6, k: 1 }, b, 800, 600)
  assert.ok(c.x <= b.w && c.y + 600 >= 0)
})

test('[vision:exp-raum-camera] smooth zoom starts and ends exactly where asked, and a far jump zooms out on the way', () => {
  const a = [0, 0, 1000]; const b = [50000, 0, 1000]
  const i = interpolateZoom(a, b)
  assert.deepEqual(i(0).map((v) => Math.round(v)), a)
  assert.deepEqual(i(1).map((v) => Math.round(v)), b)
  assert.ok(i(0.5)[2] > 1000 * 3, 'mid-way the view is much wider')
  assert.ok(i.duration >= 320 && i.duration <= 1400)
  const same = interpolateZoom([5, 5, 100], [5, 5, 400])
  assert.ok(Math.abs(same(1)[2] - 400) < 1e-6)
})

test('picking: the card under a point, the island around a gap, nothing outside', () => {
  const lay = layout(groupEntries(ITEMS.map(entry), 'kind'))
  const c = lay.cards.get('t3')
  assert.equal(hitTest(lay, c.x + 5, c.y + 5).card.id, 't3')
  const isl = c.island
  const gap = hitTest(lay, isl.x + 2, isl.y + 2)
  assert.equal(gap.card, null)
  assert.equal(gap.island, isl)
  assert.equal(hitTest(lay, -1e5, -1e5), null)
  assert.ok(visibleIslands(lay, { x: isl.x, y: isl.y, k: 1 }, 10, 10).includes(isl))
})

test('[vision:exp-raum-camera] arrow keys walk the grid, then jump to the nearest island in that direction', () => {
  const lay = layout(groupEntries(ITEMS.map(entry), 'kind'))
  const deals = lay.islands[0]
  const first = lay.cards.get(deals.entries[0].id)
  const right = neighbour(lay, first, 'right')
  assert.equal(right.island, deals)
  assert.equal(neighbour(lay, first, 'left'), null, 'nothing to the left of the first island')
  const last = lay.cards.get(deals.entries.at(-1).id)
  const out = neighbour(lay, last, 'right')
  assert.notEqual(out?.island, deals)
})

test('search folds umlauts and needs every word', () => {
  const es = [entry(item('t1', 'https://x.test/', 'Kühlschrank Deal')), entry(item('t2', 'https://y.test/', 'Kuehlbox'))]
  assert.deepEqual([...searchIds(es, 'kuehl')].sort(), ['t1', 't2'])
  assert.deepEqual([...searchIds(es, 'kühlschrank deal')], ['t1'])
  assert.equal(searchIds(es, '  '), null)
})

test('threads between islands count each related pair once', () => {
  const lay = layout(groupEntries(ITEMS.map(entry), 'kind'))
  const related = { t1: [{ id: 't3' }, { id: 't4' }], t3: [{ id: 't1' }], t2: [{ id: 't6' }] }
  const links = islandLinks(lay, related)
  const dp = links.find((l) => [l.a.key, l.b.key].sort().join() === ['k:deal', 'k:product'].sort().join())
  assert.equal(dp.n, 1, 't1↔t3 listed from both sides is one thread')
  assert.ok(!links.some((l) => l.a === l.b), 'same-island relations are not threads')
  const f = islandFacts(lay.islands[0])
  assert.deepEqual(f.prices, [10, 20, 30])
})
