/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One shared word (graph 1.5). Made-up analogues of what an independent check of graph 1.4 found
 * on the owner's collection (WORKLOG 2026-11-06): more than half of a random sample of
 * cross-source pairs were wrong, almost all on ONE common word both items name, in two senses
 * (a drone's flying kit and a fishing fly, a game badge and a sun); a radio standard and a
 * fine-tuning method that tokenize to one word; and videos with nothing but a headline gathered
 * into themes around one headline verb. The right single-word pairs were names: a model number,
 * a brand.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildGraph, communities, bridges, nameEvidence, camelForms, isModelTerm, judgmentScore, joinSplitNames, titleBigrams, TIER_TERMS } from '../src/index.js'
import { createItem } from '../../core/src/index.js'

const FILLER = ['quartz sundial', 'velvet hammock', 'cobalt kayak', 'saffron risotto', 'granite mortar', 'walnut ukulele',
  'tundra lichen', 'neon axolotl', 'opal teapot', 'maple sled', 'amber lantern', 'birch canoe', 'coral flute', 'denim kite',
  'ember skillet', 'fjord compass', 'gingko easel', 'harbor anvil', 'iris loom', 'jasper chisel']
const filler = () => FILLER.map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: `f${i}`, kind: 'link', title: t, url: `https://f${i}.example/`, lists: [] }))
const model = (id, title, tags = [], summary = '') => createItem({ source: 'makerworld', sourceId: id, kind: 'model', title, tags, summary,
  url: `https://makerworld.com/en/models/${id}`, byline: { id: `d${id}`, name: `d${id}` }, lists: ['likes'] })
const ad = (id, title, summary = '') => createItem({ source: 'kleinanzeigen', sourceId: id, kind: 'listing', title, summary,
  url: `https://www.kleinanzeigen.de/s-anzeige/x/${id}`, lists: ['watchlist'] })
const video = (id, title, channel = `c${id}`) => createItem({ source: 'youtube', sourceId: id, kind: 'video', title,
  url: `https://www.youtube.com/watch?v=${id}`, byline: { name: channel }, lists: ['watch-later'] })
const link = (g, a, b) => g.edges.filter((e) => ['similar_to', 'shares_topic'].includes(e.type) && ((e.src === a && e.dst === b) || (e.src === b && e.dst === a)))
const OFF = { singleTermSpecific: false }

test('[vision:kg-specific-single-word] one common word both items name, in two senses, connects nothing', () => {
  const cases = [
    [ad('1', 'Nimbus Kleindrohne Fly Bundle', 'Mit drei Akkus und Tasche.'), model('2', 'Trout Fly Wallet', ['fishing', 'fly', 'wallet'], 'A slim wallet for flies.')],
    [model('1', 'Pixel Star Badge', ['badge', 'pixel', 'star'], 'A badge from an old platform game.'), video('vidSTAR0001', 'How a Star Collapses')],
    [model('1', 'Sensor Case Slim', ['sensor', 'case'], 'A slim case for a sensor board.'), video('vidCASE0001', 'Plywood PC Case Build')],
  ]
  for (const [a, b] of cases) {
    const set = [a, b, ...filler()]
    assert.deepEqual(link(buildGraph(set), a.id, b.id), [], `${a.title} ↔ ${b.title}`)
    assert.ok(link(buildGraph(set, OFF), a.id, b.id).length > 0, `for contrast, graph 1.4 joined ${a.title} ↔ ${b.title}`)
  }
})

test('[vision:kg-specific-single-word] one model number, or one brand written as a name, is enough', () => {
  assert.ok(isModelTerm('k90') && isModelTerm('z50') && isModelTerm('v8x'))
  assert.ok(!isModelTerm('512gb') && !isModelTerm('2nd') && !isModelTerm('gizmo'))
  const cam = [ad('1', 'Vexo K90 Actioncam mit Zubehoer'), model('2', 'K90 Lens Guard', ['lens', 'guard'], 'A guard for the lens.'), ...filler()]
  assert.ok(link(buildGraph(cam), 'kleinanzeigen:1', 'makerworld:2').length > 0, 'a model number')
  // A brand: the model's description writes it as a name, mid-sentence, three times.
  const prose = 'Holds a Quillo bike computer on the stem. Every Quillo unit clicks in, and the Quillo strap still fits.'
  const brand = [ad('1', 'Quillo Fahrradcomputer mit Halter'), model('2', 'Quillo Handlebar Mount', ['bike', 'mount'], prose), ...filler()]
  assert.ok(link(buildGraph(brand), 'kleinanzeigen:1', 'makerworld:2').length > 0, 'a brand written as a name')
  // The same word with no such evidence is an ordinary word: titles are Title Case and say nothing.
  const bare = [ad('1', 'Quillo Fahrradcomputer mit Halter'), model('2', 'Quillo Handlebar Mount', ['bike', 'mount'], 'Holds a bike computer on the stem.'), ...filler()]
  assert.deepEqual(link(buildGraph(bare), 'kleinanzeigen:1', 'makerworld:2'), [])
})

test('[vision:kg-specific-single-word] what counts as a name: capitals where capitals carry information', () => {
  const ev = nameEvidence([
    { title: 'Bike Mount Pro', summary: 'Holds a Quillo computer on the stem. A sturdy mount for any bike.' },
    { title: 'x', summary: 'Works with the Quillo unit and a normal mount. Built for the DIY crowd and USB power.' },
    // German capitalises every noun: its capitals say nothing, but lower case still says "not a name".
    { title: 'x', summary: 'Die Farbe ist grau und die Tasche ist neu.' },
    { title: 'x', summary: 'A charger for the Grau toothbrush on the wall.' },
  ])
  assert.deepEqual(ev.get('quillo'), { cap: 2, low: 0 })
  assert.equal(ev.get('mount').low, 2, 'an ordinary word, lower case mid-sentence')
  assert.equal(ev.get('diy'), undefined, 'ALL CAPS is an acronym by convention: no evidence either way')
  assert.equal(ev.get('bike')?.cap ?? 0, 0, 'Title Case says nothing')
  assert.deepEqual(ev.get('grau'), { cap: 1, low: 1 }, 'a colour in German, a brand in English')
})

test('[vision:kg-specific-single-word] "MiRa" and "MiRA" are two words, though they tokenize to one', () => {
  assert.deepEqual([...camelForms({ title: 'MiRa Node Shell', summary: 'For MiRas and a MiRaWAN gateway.' }).get('mira')], ['MiRa'])
  const prose = 'A shell for a MiRa radio node. Every MiRa board fits, and the MiRa antenna too.'
  const set = [model('1', 'MiRa Node Shell', ['mira', 'node'], prose), video('vidMIRA0001', 'Train a MiRA on Your Sketches'), ...filler()]
  assert.deepEqual(link(buildGraph(set), 'makerworld:1', 'youtube:vidMIRA0001'), [])
  // Spelt the same way, the radio and a radio video share their word (and it is written as a name).
  const same = [model('1', 'MiRa Node Shell', ['mira', 'node'], prose), video('vidMIRA0001', 'My MiRa Range Test'), ...filler()]
  assert.ok(link(buildGraph(same), 'makerworld:1', 'youtube:vidMIRA0001').length > 0)
})

test('[vision:kg-sense-is-the-pairs] across sources a word\'s one main sense does not vouch for a pair: the pair needs its own evidence', () => {
  // Every other pair that names "planter" across sources also names "drip": the word's main sense
  // is clear. But that says nothing about THIS pair — on the owner's collection a word's main sense
  // carried its minority senses along (a computer and a rapper of one name, a car's CD player and
  // a music player). Across sources one common word needs a name, a model or a second word.
  const set = [ad('1', 'Planter Terrakotta gross'), model('2', 'Ribbed Planter', ['planter', 'ribbed']),
    model('3', 'Drip Planter Insert', ['planter', 'drip']), model('4', 'Hex Drip Planter', ['planter', 'drip', 'hex']),
    model('5', 'Drip Planter Tray', ['planter', 'drip', 'tray']), video('vidPLAN0001', 'Planter Drip Hacks'), video('vidPLAN0002', 'Drip Planter Tricks'),
    ...filler()]
  assert.deepEqual(link(buildGraph(set), 'kleinanzeigen:1', 'makerworld:2'), [])
  assert.ok(link(buildGraph(set, { senseAcross: true }), 'kleinanzeigen:1', 'makerworld:2').length > 0, 'for contrast: the word\'s sense across sources (1.5 draft)')
  // A second word in the pair itself still connects it.
  const two = [ad('1', 'Drip Planter Terrakotta gross'), ...set.slice(1)]
  assert.ok(link(buildGraph(two), 'kleinanzeigen:1', 'makerworld:3').length > 0)
})

test('[vision:kg-specific-single-word] a tier word (Pro, Max, Mini, Air) never connects on its own', () => {
  for (const t of ['pro', 'max', 'mini', 'plus', 'ultra', 'lite', 'air']) assert.ok(TIER_TERMS.has(t), t)
  const set = [ad('1', 'Zephyr Laptop Max'), video('vidTIER0001', 'Quokka Phone Max Unboxing'), ...filler()]
  assert.deepEqual(link(buildGraph(set), 'kleinanzeigen:1', 'youtube:vidTIER0001'), [])
})

test('[vision:kg-specific-single-word] within one source the same creator corroborates one common word', () => {
  const set = [video('vidCREA0001', 'Kestrel Battle Recap', 'Synth Plays'), video('vidCREA0002', 'Kestrel Battle Tactics', 'Synth Plays'),
    video('vidCREA0003', 'The Battle for Rain Data', 'Synth Weather'), video('vidCREA0004', 'Battle of the Moon Clocks', 'Synth Mysteries'), ...filler()]
  const g = buildGraph(set)
  // Two words in common corroborate each other; one common word between strangers does not.
  assert.ok(link(g, 'youtube:vidCREA0001', 'youtube:vidCREA0002').length > 0)
  assert.deepEqual(link(g, 'youtube:vidCREA0003', 'youtube:vidCREA0004'), [])
})

test('[vision:kg-headline-not-theme] videos that share only a headline verb are no theme', () => {
  const titles = ['Synthcorp Solved Its Memory Leak', 'I Solved My Cable Mess', 'Gamecorp Solved Cloth Physics',
    'This Startup Solved Rain Forecasts', 'Who Solved the Moon Clock']
  // Other videos too, so the verb is not the source's boilerplate (sourceBoilerplateTerms).
  const others = ['Otter Documentary Notes', 'Badger Lamp Teardown', 'Heron Flight Footage', 'Lynx Coaster Timelapse', 'Bison Herd Sounds', 'Moose Call Practice']
    .map((t, i) => video(`vidOTHR000${i}`, t, `Other ${i}`))
  const set = [...titles.map((t, i) => video(`vidHEAD000${i}`, t, `Channel ${i}`)), ...others, ...filler()]
  const themeOn = (g) => communities(g).filter((c) => c.coherent !== false && c.size >= 2 && c.terms.includes('solved'))
  assert.deepEqual(themeOn(buildGraph(set)), [])
  assert.equal(themeOn(buildGraph(set, OFF)).length, 1, 'for contrast: graph 1.4 made it a theme')
  // Videos that share a name are still one.
  const named = [...['Zentrix9 Setup Guide', 'Zentrix9 Automations', 'Zentrix9 Webhooks Explained'].map((t, i) => video(`vidNAME000${i}`, t, `Channel ${i}`)), ...filler()]
  assert.equal(communities(buildGraph(named)).filter((c) => c.coherent !== false && c.terms.includes('zentrix9')).length, 1)
})

test('[vision:kg-bridges-one-per-discovery] one discovery is one bridge, however many pairs make it', () => {
  // Three ads for one console's controllers and three printable parts for them: nine pairs that
  // all say "controller for the console" — a list of bridges is a tour, not five times one thing.
  const ads = ['Gamma Z50 Controller schwarz', 'Gamma Z50 Controller weiss', 'Gamma Z50 Controller rot'].map((t, i) => ad(`${i + 1}`, t))
  const parts = ['Z50 Controller Stand', 'Z50 Controller Shell', 'Z50 Controller Wall Mount'].map((t, i) => model(`${i + 4}`, t, ['controller', 'z50']))
  const other = [ad('7', 'Vexo K90 Actioncam'), model('8', 'K90 Lens Guard', ['lens', 'k90'])]
  const g = buildGraph([...ads, ...parts, ...other, ...filler()])
  const comms = g.nodes.map((n) => ({ id: `community:${n.id}`, members: [n.id], size: 4 }))
  const b = bridges(g, { comms, minSupport: 1 })
  assert.equal(b.filter((e) => e.evidence.some((x) => /z50/.test(x))).length, 1)
  assert.ok(b.some((e) => e.evidence.some((x) => /k90/.test(x))), 'the next discovery gets its place')
  assert.ok(bridges(g, { comms, minSupport: 1, perWord: 0 }).filter((e) => e.evidence.some((x) => /z50/.test(x))).length > 1, 'for contrast: off')
})

test('[vision:kg-specific-single-word] within a source the rule asks only of bare headlines: tagged, described items keep their one-word links', () => {
  // Two planters from two designers share one common word. They are tagged and described, so the
  // word is what each IS (graph 1.4 and 1.5 alike); only two items with nothing but a title, a
  // headline each, need more (bare mode). 'all' was measured and rejected: bench catalog coverage
  // fell 0.85 -> 0.57, and these links are mostly right.
  const set = [model('1', 'Hex Planter', ['planter', 'hex'], 'A hexagonal planter with a drain hole.'),
    model('2', 'Ribbed Planter', ['planter', 'ribbed'], 'A ribbed planter for small succulents.'), ...filler()]
  const text = (g) => link(g, 'makerworld:1', 'makerworld:2').filter((e) => !e.evidence.some((x) => x.startsWith('tag:')))
  assert.ok(text(buildGraph(set)).length > 0)
  assert.deepEqual(text(buildGraph(set, { singleTermSpecific: 'all' })), [], 'for contrast: all (only the shared tag is left)')
})

test('[vision:kg-owner-verdicts] two everyday words both items name corroborate each other, even when one is said in passing everywhere', () => {
  // The owner's verdicts (WORKLOG 2026-11-06): bridges on two common words that both items name
  // were good. Here "garden" is generic (said in passing by seven pages), "solar" alone has no
  // second sense to check against; together, named by both, they are one subject.
  const passing = ['Bird Feeder Notes', 'Compost Basics', 'Rain Barrel Tips', 'Leaf Raking Basics', 'Mulch Guide', 'Seed Swap Diary', 'Pond Liner FAQ']
    .map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: `p${i}`, kind: 'link', title: t, summary: `Notes from the garden, week ${i + 1}.`,
      url: `https://p${i}.example/`, lists: [] }))
  const more = FILLER.map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: `m${i}`, kind: 'link', title: `${t} two`, url: `https://m${i}.example/`, lists: [] }))
  const set = [ad('1', 'Solar Garden Lampe 4 Stueck'), model('2', 'Solar Garden Stake', ['stake', 'solar']), ...passing, ...filler(), ...more]
  assert.ok(link(buildGraph(set), 'kleinanzeigen:1', 'makerworld:2').length > 0)
  // Without the second word only "solar" is left: one common word with nothing to corroborate it.
  const one = [ad('1', 'Solar Lampe 4 Stueck'), model('2', 'Solar Stake', ['stake', 'solar']), ...passing, ...filler(), ...more]
  assert.deepEqual(link(buildGraph(one), 'kleinanzeigen:1', 'makerworld:2'), [])
})

test('[vision:kg-bridges-strength-over-size] past eight members a corner is a corner: size stops outranking strength', () => {
  const set = [ad('1', 'Vexo K90 Actioncam'), model('2', 'K90 Lens Guard', ['lens', 'k90']), ...filler()]
  const g = buildGraph(set)
  const comms = g.nodes.map((n) => ({ id: `community:${n.id}`, members: [n.id], size: 100 }))
  const [b] = bridges(g, { comms, minSupport: 1 })
  const w = b.weight
  assert.equal(b.surprise, Math.round(w * Math.log2(9) * 1e4) / 1e4)
  assert.equal(bridges(g, { comms, minSupport: 1, sizeCap: Infinity })[0].surprise, Math.round(w * Math.log2(101) * 1e4) / 1e4, 'for contrast: uncapped')
})

test('[vision:kg-owner-verdicts] the owner\'s exported verdicts score a graph: UP bridges kept, DOWN bridges gone', () => {
  const set = [ad('1', 'Vexo K90 Actioncam'), model('2', 'K90 Lens Guard', ['lens', 'k90']), model('3', 'Trout Fly Wallet', ['fly', 'wallet']), ...filler()]
  const g = buildGraph(set)
  const doc = { type: 'stashling-judgments', version: 1, judgments: [
    { key: 'a', kind: 'bridge', verdict: 'up', ids: ['kleinanzeigen:1', 'makerworld:2'] },
    { key: 'b', kind: 'bridge', verdict: 'up', ids: ['kleinanzeigen:1', 'makerworld:3'] },
    { key: 'c', kind: 'bridge', verdict: 'down', ids: ['makerworld:3', 'openbrowsertabs:f0'] },
    { key: 'd', kind: 'drop', verdict: 'up', ids: ['kleinanzeigen:1'] },
  ] }
  const comms = g.nodes.map((n) => ({ id: `community:${n.id}`, members: [n.id], size: 4 }))
  const s = judgmentScore(g, doc, { comms })
  assert.deepEqual([s.up, s.upKept, s.down, s.downGone, s.passed], [2, 1, 1, 1, false])
  assert.deepEqual(s.rows.map((r) => [r.key, r.connected, r.ok]), [['a', true, true], ['b', false, false], ['c', false, true]])
  assert.deepEqual(s.other, { 'drop:up': 1 })
  assert.throws(() => judgmentScore(g, { type: 'something-else', judgments: [] }))
})
test('[vision:kg-specific-single-word] a tier word counts as part of a name both titles write: "QMS Lite" (graph 1.5.1)', () => {
  // An acronym nobody writes as a name, and a tier word: neither connects alone. On the owner's
  // collection every pair between ads for a printer's "Lite" feeder unit and models made for it was
  // lost that way in 1.5.0.
  const stand = model('2', 'QMS Lite Spool Stand', ['qms', 'lite', 'spool'], 'Raises the feeder so the spools unwind straight.')
  const set = [ad('1', 'Synthbot Q1 mit QMS Lite'), stand, ...filler()]
  assert.ok(link(buildGraph(set), 'kleinanzeigen:1', 'makerworld:2').length > 0, 'the phrase both titles write')
  // The same two words, not side by side in one title: no phrase, and one acronym is not enough.
  const apart = [ad('1', 'Synthbot Q1 Lite mit QMS'), stand, ...filler()]
  assert.deepEqual(link(buildGraph(apart), 'kleinanzeigen:1', 'makerworld:2'), [])
  // Two tier words side by side are no name either.
  const tiers = [ad('1', 'Zephyr Laptop Pro Max'), video('vidTIER0002', 'Quokka Phone Pro Max Unboxing'), ...filler()]
  assert.deepEqual(link(buildGraph(tiers), 'kleinanzeigen:1', 'youtube:vidTIER0002'), [])
})

test('[vision:kg-specific-single-word] a name a title writes split is the one word the collection writes elsewhere (graph 1.5.1)', () => {
  assert.deepEqual(joinSplitNames([{ id: 'a', title: 'Vexa 360 X4 Kamera' }, { id: 'b', title: 'Adapter for vexa360' }]).map((i) => i.title),
    ['Vexa360 Vexa X4 Kamera', 'Adapter for vexa360'])
  const sub = [{ id: 'a', title: 'Sub 250 Drone' }, { id: 'b', title: 'Sub Hull' }]
  assert.equal(joinSplitNames(sub)[0], sub[0], 'nothing in the collection is called "sub250": unchanged, the same object')
  assert.deepEqual([...titleBigrams('QMS Lite Spool')], ['qms lite', 'lite spool'])
  const set = [ad('1', 'Vexa 360 X4 Kamera', 'Mit Ladegeraet und Schutzhuelle.'),
    model('2', 'Tripod Adapter for vexa360 Cams', ['tripod', 'adapter'], 'A reinforced adapter for every vexa360 body.'), ...filler()]
  const g = buildGraph(set)
  assert.ok(link(g, 'kleinanzeigen:1', 'makerworld:2').length > 0)
  assert.equal(g.nodes.find((n) => n.id === 'kleinanzeigen:1').title, 'Vexa 360 X4 Kamera', 'the node keeps its title as written')
  assert.deepEqual(link(buildGraph(set, { joinSplitNames: false }), 'kleinanzeigen:1', 'makerworld:2'), [], 'for contrast: off')
})

test('[vision:kg-specific-single-word] a joined spelling only a TAG uses does not join a title (graph 1.5.2)', () => {
  // A holder tagged with next year's phone models taught the collection "zephone18"; a film
  // "Shot on Zephone 18" then read as that product. Uploaders spam future models in tags.
  const items = [{ id: 'a', title: 'Shot on Zephone 18 - a short film' }, { id: 'b', title: 'Seat holder', tags: ['zephone18', 'zephone19'] }]
  assert.equal(joinSplitNames(items)[0], items[0], 'unchanged: the joined spelling exists only in a tag')
  const titled = [{ id: 'a', title: 'Shot on Zephone 18' }, { id: 'b', title: 'Zephone18 seat holder' }]
  assert.equal(joinSplitNames(titled)[0].title, 'Shot on Zephone18 Zephone', 'a title that writes it joined still counts')
})

/** Saved pages whose prose writes everyday words in lower case, as prose does (nameEvidence). */
const prose = () => ['Not a billion dollar idea, just a coin bank that a beginner can print in one go.',
  'A small print that changes everything about a messy drawer, and a good first print for a beginner.',
  'The hunt for a good hook ended here, and the hook holds a heavy bag.']
  .map((s, i) => createItem({ source: 'openbrowsertabs', sourceId: `pr${i}`, kind: 'link', title: `prose page ${FILLER[i]}`, summary: s, url: `https://pr${i}.example/`, lists: [] }))

test('[vision:kg-headline-not-theme] two headlines that share a cliché of everyday words are no theme and no connection (graph 1.5.1)', () => {
  const cliches = [['A Billion Dollar Bet on Tiny Batteries', 'Why a Billion Dollar Bridge Sank', 'A Billion Dollar Mistake in Chess Engines'],
    ['This Tiny Kelp Farm Changes Everything', 'Why Cheap Paint Changes Everything'],
    ['Synthdot Engine Beginner Tutorial', 'Synthcad Beginner Tutorial, Part One', 'Synthpaint Beginner Tutorial for Tablets']]
  const others = ['Otter Documentary Notes', 'Badger Lamp Teardown', 'Heron Flight Footage', 'Lynx Coaster Timelapse', 'Bison Herd Sounds', 'Moose Call Practice']
    .map((t, i) => video(`vidOTHR000${i}`, t, `Other ${i}`))
  for (const [k, titles] of cliches.entries()) {
    const vids = titles.map((t, i) => video(`vidCLI${k}000${i}`, t, `Channel ${k}${i}`))
    const set = [...vids, ...others, ...prose(), ...filler()]
    const themed = (g) => communities(g).filter((c) => c.coherent !== false && c.size >= 2 && c.members.some((m) => m === vids[0].id))
    assert.deepEqual(link(buildGraph(set), vids[0].id, vids[1].id), [], titles[0])
    assert.deepEqual(themed(buildGraph(set)), [], titles[0])
    assert.ok(link(buildGraph(set, { headlinePhrase: false }), vids[0].id, vids[1].id).length > 0, `for contrast: 1.5.0 joined ${titles[0]}`)
  }
  // A phrase no prose writes as everyday words is a technique's or a person's name: still a theme.
  const named = ['Voxel Splatting Explained', 'Voxel Splatting at Scale', 'Voxel Splatting for Drones'].map((t, i) => video(`vidVOXL000${i}`, t, `Channel ${i}`))
  const g = buildGraph([...named, ...others, ...prose(), ...filler()])
  const voxel = communities(g).filter((c) => c.coherent !== false && c.members.includes(named[0].id))
  assert.equal(voxel.length, 1)
  assert.equal(voxel[0].label, 'voxel splatting')
})

test('[vision:kg-headline-not-theme] one channel\'s headline habit is no subject, its subject still is (graph 1.5.1)', () => {
  const set = [video('vidHUNT0001', 'The Hunt for the Lost Clock', 'Synth Mysteries'), video('vidHUNT0002', 'The Hunt for the Silver Kite', 'Synth Mysteries'),
    video('vidCREA0001', 'Kestrel Battle Recap', 'Synth Plays'), video('vidCREA0002', 'Kestrel Battle Tactics', 'Synth Plays'), ...prose(), ...filler()]
  const g = buildGraph(set)
  assert.deepEqual(link(g, 'youtube:vidHUNT0001', 'youtube:vidHUNT0002'), [], '"hunt": an everyday word, the channel\'s habit')
  assert.ok(link(g, 'youtube:vidCREA0001', 'youtube:vidCREA0002').length > 0, '"kestrel": the channel\'s subject')
  assert.ok(link(buildGraph(set, { headlinePhrase: false }), 'youtube:vidHUNT0001', 'youtube:vidHUNT0002').length > 0, 'for contrast: 1.5.0')
})

test('[vision:kg-golden-pairs] the bench reports the pairs it gave up on, and fails when more are given up or fewer found', async () => {
  const { compareGivenUp } = await import('../bench/run.mjs')
  assert.deepEqual(compareGivenUp({ pairs: 2, found: 0 }, { pairs: 2, found: 0 }), [])
  assert.deepEqual(compareGivenUp({ pairs: 2, found: 1 }, { pairs: 2, found: 2 }), [], 'finding one again is progress')
  assert.equal(compareGivenUp({ pairs: 2, found: 0 }, { pairs: 3, found: 0 }).length, 1, 'a third pair given up')
  assert.equal(compareGivenUp({ pairs: 2, found: 1 }, { pairs: 2, found: 0 }).length, 1, 'one found before, lost now')
  assert.deepEqual(compareGivenUp(undefined, { pairs: 2, found: 0 }), [], 'a baseline before 1.5.1 has no record')
  const { GIVEN_UP, NOT_THEMES, themeScore } = await import('../bench/golden.js')
  assert.ok(GIVEN_UP.length >= 2)
  assert.ok(NOT_THEMES.length >= 4, 'headline clichés, not one verb')
  const theme = (terms) => ({ coherent: true, size: 3, terms })
  assert.deepEqual(themeScore([theme(['billion'])]).themes, ['billion dollar'])
  assert.deepEqual(themeScore([theme(['change', 'everything'])]).themes, ['change everything'])
  assert.deepEqual(themeScore([theme(['beginner', 'synthdot'])]).themes, [], 'a cliché beside a name is a subject')
})

test('[vision:kg-golden-pairs] the bench knows its corpus: a changed corpus is not compared with an old baseline', async () => {
  const { corpusKey } = await import('../bench/run.mjs')
  const a = [model('1', 'Hex Planter', ['planter']), model('2', 'Ribbed Planter', ['planter'])]
  assert.equal(corpusKey(a), corpusKey([...a].reverse()), 'order does not matter')
  const edited = [{ ...a[0], summary: 'Now with a drain hole.' }, a[1]]
  assert.notEqual(corpusKey(edited), corpusKey(a), 'what an item says does')
  assert.match(corpusKey(a), /^2:[0-9a-f]{8}$/)
})
test('[vision:kg-headline-not-theme] "Black Friday", "Deal", "Angebot" sell a page, they are no subject (graph 1.5.3)', () => {
  // Open tabs in a shopping week: a camera deal, a filament bundle and a rucksack all wrote
  // "Black Friday" in their titles and became one theme (demo data, 2026-11-23).
  const tab = (id, title) => createItem({ source: 'openbrowsertabs', sourceId: id, kind: 'link', title, url: `https://shop${id}.example/p/${id}`, lists: ['tabs:p'] })
  const sales = [tab('s1', 'Nordwind Kamera Bundle für 299 € – Black Friday Deal'), tab('s2', 'Filament Paket vier Rollen Black Friday Angebot'),
    tab('s3', 'Wanderrucksack 30 L Black Friday Bestpreis statt 89 €'), tab('s4', 'Kaffeemühle elektrisch Cyber Monday Deal Rabatt')]
  const same = [tab('n1', 'Nordwind Kamera Zwei im Test'), tab('n2', 'Nordwind Kamera Zwei Black Friday Deal')]
  const g = buildGraph([...sales, ...same, ...prose(), ...filler()])
  for (const [i, a] of sales.entries()) for (const b of sales.slice(i + 1)) assert.deepEqual(link(g, a.id, b.id), [], `${a.title} / ${b.title}`)
  const themed = communities(g).filter((c) => c.coherent !== false && c.size >= 2 && sales.filter((s) => c.members.includes(s.id)).length >= 2)
  assert.deepEqual(themed.map((c) => c.label), [])
  assert.ok(link(g, same[0].id, same[1].id).length, 'the same product, named in both, still connects')
})
