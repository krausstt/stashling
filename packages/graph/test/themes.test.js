/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Themes: what a community is called and which members show it. Made-up analogues of what the
 * owner flagged on the first real collection (WORKLOG 2026-11-04): a stray ad shown in a theme it
 * does not belong to, a label made of two words of two different sub-groups, a brand phrase split
 * and reordered, a size as a theme word.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildGraph, communities, themeOf, isMeasureTerm, relateTokens, digest, toSidecar, fromSidecar } from '../src/index.js'
import { createItem } from '../../core/src/index.js'

const nodes = (list) => new Map(list.map(([id, title, concepts]) => [id, { id, title, concepts }]))
const ids = (m) => [...m.keys()]

const FILLER = ['quartz sundial', 'velvet hammock', 'cobalt kayak', 'saffron risotto', 'granite mortar', 'walnut ukulele',
  'tundra lichen', 'neon axolotl', 'opal teapot', 'maple sled', 'amber lantern', 'birch canoe', 'coral flute', 'denim kite',
  'ember skillet', 'fjord compass', 'gingko easel', 'harbor anvil', 'iris loom', 'jasper chisel']
const filler = () => FILLER.map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: `f${i}`, kind: 'link', title: t, url: `https://f${i}.example/`, lists: [] }))
const model = (id, title, tags = []) => createItem({ source: 'makerworld', sourceId: id, kind: 'model', title, tags,
  url: `https://makerworld.com/en/models/${id}`, byline: { id: `d${id}`, name: `d${id}` }, lists: ['likes'] })
const ad = (id, title) => createItem({ source: 'kleinanzeigen', sourceId: id, kind: 'listing', title,
  url: `https://www.kleinanzeigen.de/s-anzeige/x/${id}`, lists: ['watchlist'] })

test('[vision:kg-measure-not-subject] a size or model number is never a concept, a theme word or a connection on its own', () => {
  for (const t of ['512gb', '20x30', '12cm', '1tb', '5nm']) assert.ok(isMeasureTerm(t), t)
  for (const t of ['mp3', 'e27', 'usb4', 'gizmo2', 'gizmo', '3dprinting']) assert.ok(!isMeasureTerm(t), t)
  // Two unrelated things of one size: their only shared title word is the size.
  const set = [ad('1', 'Zephyr Laufwerk 512GB'), ad('2', 'Quokka Telefon 512GB'), ad('3', 'Nimbus Kamera 512GB'), ...filler()]
  const g = buildGraph(set)
  const between = g.edges.filter((e) => [e.src, e.dst].every((x) => x.startsWith('kleinanzeigen:')))
  assert.deepEqual(between, [], 'no similar_to and no shares_topic through "512gb"')
  assert.ok(g.nodes.every((n) => !n.concepts.some(isMeasureTerm)))
})

test('[vision:kg-single-term-is-weak] how an ad says the state of a thing (OVP, mit Etikett, kaum benutzt) connects nothing', () => {
  assert.deepEqual(relateTokens('Booster OVP sealed, neu mit Etikett, kaum benutzt'), ['booster'])
  const set = [ad('1', 'Zephyr Lampe OVP mit Etikett'), ad('2', 'Quokka Booster OVP mit Etikett'), ...filler()]
  assert.deepEqual(buildGraph(set).edges.filter((e) => e.type !== 'same_domain'), [])
})

test('[vision:kg-theme-labels] a theme word must be carried by a real share of the members, together with the other word', () => {
  // Twelve items in four pairs, each pair with its own word: the old label was "the two most
  // frequent concepts" — two words of two different pairs — though no word is in a quarter.
  const pairs = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']
  const m = nodes(pairs.flatMap((w, i) => [[`x:${i}a`, `${w} one`, [w]], [`x:${i}b`, `${w} two`, [w]]]))
  const t = themeOf(ids(m), m)
  assert.equal(t.coherent, false)
  assert.deepEqual(t.terms, [])
  assert.ok(!t.label.includes('·'), 'a modest label, not a bag of words')
  // A word on most members, and a second word on only a few of THOSE: the label is the first alone.
  const m2 = nodes([
    ['y:1', 'Gizmo rail hook', ['gizmo', 'rail', 'hook']], ['y:2', 'Gizmo rail bin', ['gizmo', 'rail', 'bin']],
    ['y:3', 'Gizmo shelf', ['gizmo', 'shelf']], ['y:4', 'Gizmo clip', ['gizmo', 'clip']],
    ['y:5', 'Gizmo tray', ['gizmo', 'tray']], ['y:6', 'Gizmo nut', ['gizmo', 'nut']],
    ['y:7', 'Gizmo cup', ['gizmo', 'cup']], ['y:8', 'Gizmo lid', ['gizmo', 'lid']],
    ['y:9', 'Gizmo peg', ['gizmo', 'peg']], ['y:10', 'Gizmo pin', ['gizmo', 'pin']],
    ['y:11', 'Rail cart', ['rail', 'cart']], ['y:12', 'Rail stop', ['rail', 'stop']]])
  const t2 = themeOf(ids(m2), m2)
  assert.deepEqual(t2.terms, ['gizmo'], '"rail" is on 4 of 12, but together with "gizmo" on only 2')
  assert.equal(t2.label, 'gizmo')
})

test('[vision:kg-theme-labels] a label keeps a title phrase whole and in the titles\' order', () => {
  // The brand of three words, its middle word too common to be a concept.
  const brand = nodes(['red', 'blue', 'green', 'black', 'khaki'].map((c, i) =>
    [`k:${i}`, `Acme Pro Widgets Cap ${c}`, ['acme', 'widget', 'cap', c]]))
  assert.equal(themeOf(ids(brand), brand).label, 'acme pro widgets · cap')
  // The more frequent word comes second in the titles: the phrase grows left.
  const pair = nodes([['j:1', 'Zorvan Moxi red tote', ['moxi', 'zorvan', 'tote']], ['j:2', 'Zorvan Moxi blue tote', ['moxi', 'zorvan', 'tote']],
    ['j:3', 'Zorvan Moxi bag', ['moxi', 'zorvan', 'bag']], ['j:4', 'Zorvan Moxis green tote', ['moxi', 'zorvan', 'tote']],
    ['j:5', 'Moxi lunch box', ['moxi', 'lunch']]])
  assert.equal(themeOf(ids(pair), pair).label, 'zorvan moxi · tote')
  // Both words reach one phrase: it is said once, whole ("zorvan moxi tote", never "· moxi tote").
  const joined = nodes([['p:1', 'Zorvan Moxi tote', ['moxi', 'zorvan', 'tote']], ['p:2', 'Zorvan Moxi tote neu', ['moxi', 'zorvan', 'tote']],
    ['p:3', 'Zorvan Moxi bag', ['moxi', 'zorvan', 'bag']], ['p:4', 'Zorvan Moxis tote', ['moxi', 'zorvan', 'tote']],
    ['p:5', 'Moxi lunch box', ['moxi', 'lunch']]])
  assert.equal(themeOf(ids(joined), joined).label, 'zorvan moxi tote')
  // Two words that are not one phrase keep the order the titles give them,
  // even when the second is the more frequent.
  const order = nodes([['q:1', 'Quill big Station', ['quill', 'station']], ['q:2', 'Quill red Station', ['quill', 'station']],
    ['q:3', 'Quill Station mini', ['quill', 'station']], ['q:4', 'Station mount', ['station', 'mount']], ['q:5', 'Station clip', ['station', 'clip']]])
  assert.equal(themeOf(ids(order), order).label, 'quill · station')
})

test('[vision:kg-theme-members] a theme shows the members that carry its words, never a stray one weak link pulled in', () => {
  // A rail system of six models, one of them a nut of the brand "Kestrel"; and a tape deck ad
  // of that brand, linked to the nut and to nothing else. Label propagation puts the ad in the
  // rail community — it has no other — and it sorted first, so it was what the theme looked like.
  const set = [
    model('1', 'Gizmo Rail Holder', ['gizmo rail']), model('2', 'Gizmo Rail Clip', ['gizmo rail']), model('3', 'Gizmo Rail Hook', ['gizmo rail']),
    model('4', 'Gizmo Rail Shelf', ['gizmo rail']), model('5', 'Gizmo Rail Bin', ['gizmo rail']), model('6', 'Kestrel Gizmo Rail Nut', ['gizmo rail']),
    ad('7', 'Kestrel KX Kassettendeck'),
    // Other models, so the rail words are not the source's boilerplate (sourceBoilerplateTerms).
    ...['Otter Planter', 'Badger Lamp', 'Heron Vase', 'Lynx Coaster', 'Bison Bookend', 'Moose Keychain', 'Crane Whistle', 'Finch Feeder']
      .map((t, i) => model(`o${i}`, t)),
    ...filler()]
  // Since graph 1.5 the brand word alone — a common word to the graph, with no evidence it is a
  // name and nothing else in common — no longer joins the ad to the nut at all. The display rule
  // is seen alone with that rule off.
  assert.deepEqual(buildGraph(set).edges.filter((e) => [e.src, e.dst].includes('kleinanzeigen:7') && e.type !== 'same_domain'), [])
  const alone = { singleTermSpecific: false }
  const comms = communities(buildGraph(set, alone))
  const c = comms.find((x) => x.members.includes('kleinanzeigen:7'))
  // Held by one link and by nothing outside, it stays a member (release needs most of its hold
  // to be elsewhere; see the membership tests below) — but it is never what the theme looks like.
  assert.ok(c.members.includes('makerworld:1'), 'the stray is a member: nothing else claims it')
  assert.ok(c.coherent)
  assert.equal(c.label, 'gizmo rail', 'one phrase, said once')
  assert.ok(!c.shown.includes('kleinanzeigen:7'), 'but it is never shown as the theme')
  assert.deepEqual(new Set(c.shown), new Set(['1', '2', '3', '4', '5', '6'].map((i) => `makerworld:${i}`)))
  // The sidecar carries it, and the digest lists only coherent themes.
  const g = buildGraph(set, alone)
  const side = toSidecar(g, { comms: communities(g) })
  assert.deepEqual(side.communities.find((x) => x.id === c.id).shown, c.shown)
  assert.ok(digest(fromSidecar(side)).communities.every((x) => Array.isArray(x.terms)))
})

// ── Membership (graph 1.4): hand-built graphs, so each rule is seen alone ──────────────────────
// What the owner flagged on the second round (WORKLOG 2026-11-06): strays that were members of a
// theme, a channel's unrelated videos held together by authorship alone, one product family split
// into two themes with one label, and themes made of chains of weak hub words.

const hg = (nodes, edges) => ({
  nodes: nodes.map(([id, title, concepts]) => ({ id, source: id.split(':')[0], title, concepts })),
  edges: edges.map(([src, dst, type, weight]) => ({ src, dst, type, weight, directed: false, source: 'rules', evidence: [] })),
})
const clique = (list, type, w) => list.flatMap((a, i) => list.slice(i + 1).map((b) => [a, b, type, w]))
const rail = (n, p = 'a') => Array.from({ length: n }, (_, i) => [`m:${p}${i}`, `Gizmo Rail part ${p}${i}`, ['gizmo', 'rail']])
const home = (comms, id) => comms.find((c) => c.members.includes(id))

test('[vision:kg-honest-membership] a pair whose links are weak does not vote: one hub word never makes a member', () => {
  const nodes = [...rail(4), ['k:x', 'Lumo lamp', ['lumo', 'lamp']]]
  const edges = [...clique(nodes.slice(0, 4).map((n) => n[0]), 'similar_to', 0.5), ['k:x', 'm:a0', 'shares_topic', 0.1]]
  assert.equal(home(communities(hg(nodes, edges)), 'k:x').size, 1, 'below CLUSTER.minPairWeight: alone')
  assert.equal(home(communities(hg(nodes, edges), { minPairWeight: 0 }), 'k:x').size, 5, 'the 1.3 behaviour, for contrast')
})

test('[vision:kg-honest-membership] authorship alone holds no one in a theme; with a shared word it still counts', () => {
  const vids = [['y:v1', 'Orbit lab tour one', ['orbit', 'lab']], ['y:v2', 'Orbit lab tour two', ['orbit', 'lab']],
    ['y:v3', 'Orbit lab tour three', ['orbit', 'lab']], ['y:v4', 'Nebula soup recipe', ['nebula', 'soup']]]
  const ids4 = vids.map((v) => v[0])
  const edges = [...clique(ids4.slice(0, 3), 'similar_to', 0.2), ...clique(ids4, 'same_creator', 0.25)]
  const comms = communities(hg(vids, edges))
  assert.equal(home(comms, 'y:v4').size, 1, 'one channel, no word in common: not a member')
  assert.equal(home(comms, 'y:v1').size, 3)
  assert.equal(home(communities(hg(vids, edges), { creatorNeedsWord: false }), 'y:v4').size, 4, 'the 1.3 behaviour, for contrast')
})

test('[vision:kg-honest-membership] a member that carries no theme word and is held mostly from outside is released', () => {
  // s and s2 each have one good link into the rail theme and many weak ones elsewhere; s carries
  // none of the theme's words, s2 does.
  const nodes = [...rail(5), ['k:s', 'Nimbus tablet', ['nimbus', 'tablet']], ['k:s2', 'Gizmo tablet', ['gizmo', 'tablet']]]
  const edges = [...clique(rail(5).map((n) => n[0]), 'similar_to', 0.5), ['k:s', 'm:a0', 'shares_topic', 0.5], ['k:s2', 'm:a1', 'shares_topic', 0.5]]
  for (const who of ['s', 's2']) {
    for (let i = 0; i < 6; i += 1) {
      nodes.push([`o:${who}${i}`, `Other ${who} ${i}`, [`other${who}${i}`]])
      edges.push([`k:${who}`, `o:${who}${i}`, 'shares_topic', 0.12])
    }
  }
  const comms = communities(hg(nodes, edges))
  assert.equal(home(comms, 'k:s').size, 1, 'released: 0.5 of 1.22 is inside, and no theme word')
  assert.ok(home(comms, 'k:s2').members.includes('m:a0'), 'a member that carries the theme stays')
  assert.equal(home(comms, 'm:a0').size, 6)
  assert.ok(home(communities(hg(nodes, edges), { releaseBelow: 0 }), 'k:s').size > 1, 'the 1.3 behaviour, for contrast')
})

test('[vision:kg-honest-membership] two halves of one theme with a link between them are one theme, one label', () => {
  const half = (p) => Array.from({ length: 4 }, (_, i) => [`k:${p}${i}`, `Zorvan Tote ${p}${i}`, ['zorvan', 'tote']])
  const nodes = [...half('g'), ...half('h'), ...half('q')]
  const edges = [...clique(half('g').map((n) => n[0]), 'similar_to', 0.6), ...clique(half('h').map((n) => n[0]), 'similar_to', 0.6),
    ...clique(half('q').map((n) => n[0]), 'similar_to', 0.6), ['k:g0', 'k:h0', 'similar_to', 0.3]]
  const split = communities(hg(nodes, edges), { mergeSameTheme: false })
  assert.equal(split.filter((c) => c.size === 4).length, 3, 'propagation alone keeps the halves apart')
  const comms = communities(hg(nodes, edges))
  assert.equal(home(comms, 'k:g0').size, 8)
  assert.ok(home(comms, 'k:g0').members.includes('k:h3'))
  assert.equal(home(comms, 'k:q0').size, 4, 'the same words without a link between them stay apart')
})