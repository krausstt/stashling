/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The second brain's moments — context on sight, bridges, serendipity, emerging concepts, the
 * digest — and the scale budget.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildGraph, contextOnSight, bridges, serendipity, emergingConcepts, digest, communities, hiddenTagRecovery, toSidecar, fromSidecar } from '../src/index.js'
import { corpus, identityOf, canonicalOf } from '../bench/corpus.js'
import { syntheticCollection } from '../bench/synthetic.js'
import { createItem } from '../../core/src/index.js'

const items = corpus()
const graph = buildGraph(items, { identityOf, canonicalOf })
const idOf = (source, re) => items.find((i) => i.source === source && re.test(i.title)).id
const sourceOf = new Map(items.map((i) => [i.id, i.source]))

test('[vision:obt-context-on-sight] something new arrives and the collection says what it connects to', () => {
  const guide = idOf('openbrowsertabs', /^How to dry filament/)
  const ctx = contextOnSight(graph, guide)
  assert.ok(ctx.length > 0)
  assert.ok(ctx.some((r) => r.id === idOf('youtube', /^Filament Drying, Tested$/)))
  assert.ok(ctx.every((r) => r.contributions.every((c) => c.type !== 'same_domain' && c.type !== 'same_org')), 'precision mode: no weak evidence')
  assert.deepEqual(contextOnSight(graph, idOf('openbrowsertabs', /Schokoladenkuchen/)), [], 'nothing to say beats something wrong')
})

test('[vision:obt-context-on-sight] precision mode is absolute: a tag shared by 60 items is not strong evidence', () => {
  // Each item's only connection is one tag the whole set carries. related() scales by the seed's
  // own strongest edge, so without an absolute floor this weakest edge would count in full.
  const set = Array.from({ length: 60 }, (_, i) => createItem({ source: 'makerworld', sourceId: String(i), kind: 'model',
    title: `zq${i}x unique${i}word`, tags: ['woodwork'], url: `https://makerworld.com/en/models/${i}`, lists: ['likes'] }))
  const g = buildGraph(set)
  assert.ok(g.edges.some((e) => e.type === 'shares_topic'), 'the weak edges exist')
  assert.deepEqual(contextOnSight(g, 'makerworld:0'), [])
  // A tag only two items carry is still strong.
  const pair = buildGraph([...set, ...['a', 'b'].map((s) => createItem({ source: 'makerworld', sourceId: s, kind: 'model',
    title: `solo ${s}`, tags: ['dovetail'], url: `https://makerworld.com/en/models/${s}`, lists: ['likes'] }))])
  assert.deepEqual(contextOnSight(pair, 'makerworld:a').map((r) => r.id), ['makerworld:b'])
})

/**
 * Three corners with one real bridge between two of them and one single-word link between two
 * others: nozzle ads, pegboard models, studio videos. The hotends ad and the hotend rack share
 * the printer and the part; the rack and a studio video share only "organizer". Communities are
 * given, not propagated, so the test is about the bridge rule and not about where label
 * propagation happens to put a pair that is strongly linked to each other.
 */
function corners(extra = [], opts = {}) {
  const ad = (id, title, summary) => createItem({ source: 'kleinanzeigen', sourceId: id, kind: 'listing', title, summary,
    url: `https://www.kleinanzeigen.de/s-anzeige/x/${id}`, lists: ['watchlist'] })
  const model = (id, title, tags) => createItem({ source: 'makerworld', sourceId: id, kind: 'model', title, tags,
    url: `https://makerworld.com/en/models/${id}`, byline: { id: `d${id}`, name: `d${id}` }, lists: ['likes'] })
  const video = (id, title) => createItem({ source: 'youtube', sourceId: id, kind: 'video', title, url: `https://www.youtube.com/watch?v=${id}`, lists: ['watch-later'] })
  const filler = ['quartz sundial', 'velvet hammock', 'cobalt kayak', 'saffron risotto', 'granite mortar', 'walnut ukulele', 'tundra lichen', 'neon axolotl', 'opal teapot', 'maple sled']
  const set = [
    ad('1', 'Synthbot Q2 Hotends mit Duese', 'Zwei Hotends fuer den Synthbot Q2.'), ad('2', 'Duese gehaertet Set', 'Gehaertete Duese.'), ad('3', 'Duese Wolfram Set', 'Duese aus Wolfram.'),
    model('4', 'Synthbot Q2 Hotend Rack', ['pegboard', 'organizer', 'hotend']), model('5', 'Pegboard Bin', ['pegboard', 'organizer', 'bin']), model('6', 'Pegboard Hook', ['pegboard', 'organizer', 'hook']),
    video('v1', 'Organizer Ideas for a Small Studio'), video('v2', 'Studio Lighting on a Budget'), video('v3', 'Studio Acoustics on a Budget'),
    ...filler.map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: `f${i}`, kind: 'link', title: t, url: `https://f${i}.example/`, lists: [] })),
    ...extra,
  ]
  const g = buildGraph(set, opts)
  const corner = (id) => (id.startsWith('kleinanzeigen:') ? 'ads' : id.startsWith('makerworld:') ? 'pegboard' : id.startsWith('youtube:') ? 'studio' : id)
  const byCorner = new Map()
  for (const n of g.nodes) byCorner.set(corner(n.id), [...(byCorner.get(corner(n.id)) ?? []), n.id])
  const comms = [...byCorner].map(([id, members]) => ({ id: `community:${id}`, label: id, members, size: members.length }))
  return { g, comms }
}

test('[vision:kg-bridges] bridges connect different sources AND different corners of the collection', () => {
  // The synthetic corpus has no bridge with two pieces of evidence (all it had were one-word
  // ones), so the property is checked on it and the existence on three built corners.
  for (const [g, comms] of [[graph, communities(graph)], [corners().g, corners().comms]]) {
    const comm = new Map(comms.flatMap((c) => c.members.map((m) => [m, c.id])))
    const src = new Map(g.nodes.map((n) => [n.id, n.source]))
    for (const e of bridges(g, { comms })) {
      assert.notEqual(src.get(e.src), src.get(e.dst))
      assert.notEqual(comm.get(e.src), comm.get(e.dst))
    }
  }
  const { g, comms } = corners()
  assert.ok(bridges(g, { comms }).length > 0)
})

test('a list of bridges is a tour, not a hub: no item appears twice [vision:kg-bridges-need-strong-evidence]', () => {
  const { g, comms } = corners()
  for (const opts of [{ comms }, { comms, k: 50 }]) {
    const seen = new Map()
    for (const e of bridges(g, opts)) for (const id of [e.src, e.dst]) seen.set(id, (seen.get(id) ?? 0) + 1)
    assert.ok([...seen.values()].every((n) => n === 1), JSON.stringify([...seen].filter(([, n]) => n > 1)))
  }
  // Explicitly allowing more is possible, and never fewer bridges than with the cap.
  assert.ok(bridges(g, { comms, perItem: 3 }).length >= bridges(g, { comms }).length)
})

test('[vision:obt-serendipity] relevant and unexpected: every suggestion is reachable, and surprise is rewarded', () => {
  const caddy = idOf('makerworld', /^Hex Bit Caddy$/)
  const s = serendipity(graph, caddy)
  assert.ok(s.length > 0)
  for (const r of s) {
    assert.ok(r.relevance >= 0.15, 'relevance first: nothing below the cut, however surprising')
    assert.ok(r.path.length >= 1 && r.path.length <= 2)
  }
  assert.ok(s.some((r) => r.unexpected > 0), 'at least one suggestion leaves the item\'s own source or corner')
})

test('[vision:kg-emerging-concepts] a concept that gained items since the last graph is reported; a stable one is not', () => {
  const before = buildGraph(items.filter((i) => !/filament/i.test(i.title)), { identityOf, canonicalOf })
  const em = emergingConcepts(before, graph)
  assert.ok(em.some((c) => c.label === 'filament' && c.growth > 0))
  assert.deepEqual(emergingConcepts(graph, graph), [])
})

test('[vision:kg-emerging-concepts] without a previous graph nothing is emerging, and growth is never overstated', () => {
  // A first build calls nothing new — the same rule newConnections follows.
  assert.deepEqual(emergingConcepts(null, graph), [])
  assert.deepEqual(digest(graph).emerging, [])
  // The previous graph lists features of two or more items only, so a missing one had 0 OR 1:
  // the growth reported must be the smaller of the two possibilities.
  const mk = (i, tags) => createItem({ source: 'makerworld', sourceId: String(i), kind: 'model', title: `zq${i}x`, tags,
    url: `https://makerworld.com/en/models/${i}`, lists: ['likes'] })
  const before = buildGraph([mk(1, ['woodwork']), mk(2, ['other']), mk(3, ['other'])])
  assert.ok(!before.features.some((f) => f.id === 'tag:woodwork'), 'degree 1 is not listed')
  const now = buildGraph([mk(1, ['woodwork']), mk(2, ['other']), mk(3, ['other']), mk(4, ['woodwork']), mk(5, ['woodwork']), mk(6, ['woodwork'])])
  const wood = emergingConcepts(before, now).find((c) => c.id === 'tag:woodwork')
  assert.equal(wood.now, 4)
  assert.equal(wood.growth, 3, 'it may have had one item already')
  assert.equal(wood.before, null, 'absent is not zero: the previous count is unknown')
})

test('the digest: what arrived, with context; new cross-source connections; bridges; emerging [vision:obt-context-on-sight]', () => {
  const before = buildGraph(items.filter((i) => i.source !== 'openbrowsertabs'), { identityOf, canonicalOf })
  const d = digest(graph, { previous: before, since: 0 })
  assert.ok(d.arrived.length > 0)
  assert.ok(d.newConnections.length > 0 && d.newConnections.every((e) => e.crossSource))
  assert.ok(Array.isArray(d.bridges) && Array.isArray(d.emerging) && Array.isArray(d.communities))
})

test('[vision:kg-deterministic-roundtrip] communities are deterministic', () => {
  assert.equal(JSON.stringify(communities(buildGraph([...items].reverse(), { identityOf, canonicalOf }))), JSON.stringify(communities(graph)))
})

test('hidden-tag recovery returns a reproducible number', () => {
  const a = hiddenTagRecovery(items, { fraction: 0.5, seed: 7, graphOpts: { identityOf, canonicalOf } })
  const b = hiddenTagRecovery(items, { fraction: 0.5, seed: 7, graphOpts: { identityOf, canonicalOf } })
  assert.deepEqual(a, b)
  assert.ok(a.sampled > 0)
})

test('[vision:kg-golden-pairs] hidden-tag recovery over every tagged item, one at a time, is the bench\'s ratchet', () => {
  // The seeded half-sample was 17 items and 1 hit on the bench corpus: one item moved it by six
  // points. Each tagged item alone is every tagged item, and the same number every run.
  const opts = { each: true, graphOpts: { identityOf, canonicalOf } }
  const a = hiddenTagRecovery(items, opts)
  const tagged = items.filter((i) => (i.tags ?? []).some((t) => t && t !== 'untagged')).length
  assert.equal(a.sampled, tagged)
  assert.deepEqual(hiddenTagRecovery([...items].reverse(), opts), a)
  // The builder can be swapped, so two graph versions are measured on one protocol.
  let calls = 0
  hiddenTagRecovery(items, { ...opts, build: (x, o) => { calls += 1; return buildGraph(x, o) } })
  assert.equal(calls, tagged)
})

// ── scale ───────────────────────────────────────────────────────────────────────────────────

test('[vision:kg-scale-budget] 5,000 items build within budget and stay bounded', () => {
  const big = syntheticCollection(5000)
  const t0 = performance.now()
  const g = buildGraph(big)
  const ms = performance.now() - t0
  // Budget for a slow CI runner; the M720q builds this several times faster. Recorded, not
  // tuned to pass: see bench/README.md for the measured numbers.
  assert.ok(ms < 20000, `buildGraph(5000) took ${Math.round(ms)} ms`)
  assert.ok(g.edges.length <= 8 * 5 * g.nodes.length, `${g.edges.length} edges`)
})

test('[vision:kg-bridges-need-strong-evidence] a bridge never rests on one shared word', () => {
  // Bridges are the most visible thing the graph says. One word in common is enough to be
  // "related", not enough to be announced as a connection across corners of the collection.
  const key = (x, y) => [x, y].sort().join('|')
  const b = bridges(graph, { k: 50 })
  for (const e of b) if (e.type !== 'user' && e.type !== 'same_creator') assert.ok(e.support >= 2, `${e.src} ↔ ${e.dst}: ${e.evidence.join(', ')}`)
  const pairs = new Set(b.map((e) => key(e.src, e.dst)))
  for (const [x, y] of [[idOf('kleinanzeigen', /^Werkzeug Lochplatte/), idOf('youtube', /^Laborchefin zeigt/)],
    [idOf('makerworld', /^Spiral Pendant Shade$/), idOf('youtube', /^Managed Agent Runtimes/)],
    [idOf('kleinanzeigen', /^Actioncam SX-4/), idOf('makerworld', /^Dumper Truck Rear Bed$/)],
    [idOf('makerworld', /^Purge Waste Grinder$/), idOf('youtube', /^Recycle Old Boxes/)]]) {
    assert.ok(!pairs.has(key(x, y)), `${x} ↔ ${y} is not a bridge`)
  }
  // Across built corners: the printer and the part are two words — a bridge, once, with its
  // similar_to and shares_topic edges counted as one discovery; "organizer" alone is not.
  const c = corners()
  const cb = bridges(c.g, { comms: c.comms })
  const cpairs = cb.map((e) => key(e.src, e.dst))
  assert.ok(cpairs.includes(key('kleinanzeigen:1', 'makerworld:4')), JSON.stringify(cb))
  assert.equal(cb.find((e) => key(e.src, e.dst) === key('kleinanzeigen:1', 'makerworld:4')).support, 2)
  assert.ok(!cpairs.some((p) => p.includes('youtube:')), 'one shared word is not a bridge')
  assert.equal(new Set(cpairs).size, cpairs.length, 'one bridge per pair')
  // Lowering the bar shows the single-word links exist — they are related, just not announced
  // (with graph 1.5's specificity rule off: since 1.5 "organizer", a common word whose items share
  // nothing else across sources, is not even a link).
  const loose = corners([], { singleTermSpecific: false })
  assert.ok(bridges(loose.g, { comms: loose.comms, minSupport: 1 }).some((e) => key(e.src, e.dst).includes('youtube:v1')))
  assert.ok(!bridges(c.g, { comms: c.comms, minSupport: 1 }).some((e) => key(e.src, e.dst).includes('youtube:v1')))
})

test('[vision:kg-bridges-need-strong-evidence] a word one item only mentions in passing is no second piece of evidence', () => {
  // similar_to names up to five terms once two are shared. On the real collection the second
  // "piece" of most loose bridges was such a term: in one item's title, in the other's
  // description only (a printer ad and a ball model through "buildplate"). The power-supply ad
  // names the printer; the part is only in its description — related, not a bridge.
  const { g, comms } = corners([createItem({ source: 'kleinanzeigen', sourceId: '7', kind: 'listing', title: 'Synthbot Netzteil',
    summary: 'Ersatzteil, liegt neben dem Hotend.', url: 'https://www.kleinanzeigen.de/s-anzeige/x/7', lists: ['watchlist'] })])
  const key = (x, y) => [x, y].sort().join('|')
  const target = key('kleinanzeigen:7', 'makerworld:4')
  const sim = g.edges.find((e) => e.type === 'similar_to' && key(e.src, e.dst) === target)
  assert.ok(sim && sim.evidence.length >= 2, `the pair is similar on two terms: ${JSON.stringify(sim)}`)
  assert.ok(!bridges(g, { comms }).some((e) => key(e.src, e.dst) === target), 'a passing mention does not make it a bridge')
  assert.ok(bridges(g, { comms }).some((e) => key(e.src, e.dst) === key('kleinanzeigen:1', 'makerworld:4')), 'the real bridge stays')
  // The same graph loaded back from its sidecar counts the same (nodes carry title and concepts).
  assert.deepEqual(bridges(fromSidecar(JSON.parse(JSON.stringify(toSidecar(g)))), { comms }).map((e) => e.support),
    bridges(g, { comms }).map((e) => e.support))
})
