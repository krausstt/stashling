/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Connections across sources (graph 1.4). Made-up analogues of what the owner flagged on the
 * second round (WORKLOG 2026-11-06): a prop box from a streaming film joined to a documentary of
 * that service by the words in their where-it-comes-from parentheses; one everyday word in two
 * titles in two senses; a word one item only carries inside a compound tag; one product name spelt
 * with and without its accent; and the favourite kind, a small exact pair, which must stay.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildGraph, headTerms, foldTerm, relateTokens, isMeasureTerm, MEDIUM_TERMS } from '../src/index.js'
import { createItem } from '../../core/src/index.js'

const FILLER = ['quartz sundial', 'velvet hammock', 'cobalt kayak', 'saffron risotto', 'granite mortar', 'walnut ukulele',
  'tundra lichen', 'neon axolotl', 'opal teapot', 'maple sled', 'amber lantern', 'birch canoe', 'coral flute', 'denim kite',
  'ember skillet', 'fjord compass', 'gingko easel', 'harbor anvil', 'iris loom', 'jasper chisel']
const filler = () => FILLER.map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: `f${i}`, kind: 'link', title: t, url: `https://f${i}.example/`, lists: [] }))
const model = (id, title, tags = [], summary = '') => createItem({ source: 'makerworld', sourceId: id, kind: 'model', title, tags, summary,
  url: `https://makerworld.com/en/models/${id}`, byline: { id: `d${id}`, name: `d${id}` }, lists: ['likes'] })
const ad = (id, title, summary = '') => createItem({ source: 'kleinanzeigen', sourceId: id, kind: 'listing', title, summary,
  url: `https://www.kleinanzeigen.de/s-anzeige/x/${id}`, lists: ['watchlist'] })
const video = (id, title) => createItem({ source: 'youtube', sourceId: id, kind: 'video', title,
  url: `https://www.youtube.com/watch?v=${id}`, byline: { name: `c${id}` }, lists: ['watch-later'] })
const link = (g, a, b, types = ['similar_to', 'shares_topic']) =>
  g.edges.filter((e) => types.includes(e.type) && ((e.src === a && e.dst === b) || (e.src === b && e.dst === a)))

test('[vision:kg-cross-source-subject] a title head is what the item is, before where it comes from', () => {
  assert.deepEqual([...headTerms('Moonhowl Party Box (Synthflix Film Prop)')], ['moonhowl', 'party', 'box'])
  assert.deepEqual([...headTerms('SIMPLICITY: Official Synthflix Documentary')], ['simplicity'])
  assert.deepEqual([...headTerms('Gizmo Rail Hook - Pegboard | Remix')], ['gizmo', 'rail', 'hook'])
  assert.deepEqual([...headTerms('[4K] Kestrel Tape Deck Restoration')], ['kestrel', 'tape', 'deck', 'restoration'], 'a leading bracket group is skipped')
  assert.deepEqual([...headTerms('(Neu) Zephyr Lampe')], ['zephyr', 'lampe'])
  assert.ok(MEDIUM_TERMS.has('documentary') && MEDIUM_TERMS.has('trailer') && !MEDIUM_TERMS.has('pegboard'))
})

test('[vision:kg-cross-source-subject] words in the where-it-comes-from parentheses and format words connect nothing across sources', () => {
  const set = [model('1', 'Moonhowl Party Box (Synthflix Film Prop)', ['party', 'box']),
    video('vidAAAAAAA1', 'SIMPLICITY: Official Synthflix Documentary (Entire Film)'), ...filler()]
  assert.deepEqual(link(buildGraph(set), 'makerworld:1', 'youtube:vidAAAAAAA1'), [])
  // The same words as the subject of one of them: a connection.
  const ok = [model('1', 'Synthflix Remote Holder', ['remote', 'holder']), video('vidAAAAAAA1', 'Synthflix Remote Teardown'), ...filler()]
  assert.ok(link(buildGraph(ok), 'makerworld:1', 'youtube:vidAAAAAAA1').length > 0)
  // For contrast: without the head rule, the service name alone still joined the first pair.
  // (Graph 1.5: one word across sources must also be specific or corroborated; that rule is off
  // here, isolating the head rule. Graph 1.5.1: a format word is no word's sense either, so
  // senseAcross no longer stands in for it.)
  assert.ok(link(buildGraph(set, { crossSourceHead: false, singleTermSpecific: false }), 'makerworld:1', 'youtube:vidAAAAAAA1').length > 0)
  assert.deepEqual(link(buildGraph(set, { crossSourceHead: false, senseAcross: true }), 'makerworld:1', 'youtube:vidAAAAAAA1'), [],
    '"film" is a format word: it is no context that gives the service name one sense')
})

test('[vision:kg-cross-source-subject] one everyday word that people mostly use in passing connects nothing on its own', () => {
  // Saved links, among twenty others, so "project" is not one source's boilerplate.
  const said = ['Workbench notes', 'Garden hose reel', 'Bird house clip', 'Drawer labels', 'Pencil cup']
    .map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: `p${i}`, kind: 'link', title: t, url: `https://p${i}.example/`,
      summary: `How my latest weekend project went, part ${i + 1}.`, lists: [] }))
  const set = [model('1', 'Project Box for Breadboards', ['enclosure']), video('vidBBBBBBB2', 'Project Nightfall: the Mission'), ...said, ...filler()]
  assert.deepEqual(link(buildGraph(set), 'makerworld:1', 'youtube:vidBBBBBBB2'), [], '"project": in 7 items\' text, naming 2')
  // For contrast: the rule off (and graph 1.5's specificity rule, which drops it too: "project" is
  // a common word whose two items share nothing else).
  assert.ok(link(buildGraph(set, { genericRatio: 0, singleTermSpecific: false }), 'makerworld:1', 'youtube:vidBBBBBBB2').length > 0, 'for contrast: the rule off')
  assert.deepEqual(link(buildGraph(set, { genericRatio: 0 }), 'makerworld:1', 'youtube:vidBBBBBBB2'), [], 'graph 1.5 drops it on its own')
})

test('[vision:kg-cross-source-subject] a word an item carries only inside a compound tag is a category, not its subject', () => {
  const set = [model('1', 'Modern Pawn Set', ['board game', 'strategy game', 'pawn'], 'Weighted pieces with felt pads.'),
    video('vidCCCCCCC3', 'Game Theory Explained With One Strategy'), ...filler()]
  assert.deepEqual(link(buildGraph(set), 'makerworld:1', 'youtube:vidCCCCCCC3', ['shares_topic']), [])
  // A word the model names itself by (a one-word tag or its title) still connects — this rule
  // alone; one common word also needs graph 1.5's specificity (singleTermSpecific), off here.
  const alone = { singleTermSpecific: false }
  const ok = [model('1', 'Pawn Tray', ['pawn', 'tray']), video('vidCCCCCCC3', 'Pawn Storage Ideas'), ...filler()]
  assert.ok(link(buildGraph(ok, alone), 'makerworld:1', 'youtube:vidCCCCCCC3').length > 0)
  assert.ok(link(buildGraph(set, { ...alone, crossSourceNamed: false }), 'makerworld:1', 'youtube:vidCCCCCCC3', ['shares_topic']).length > 0, 'for contrast: the rule off')
})

test('[vision:kg-cross-source-subject] the favourite kind stays: an ad for a thing and a part for that very thing', () => {
  const set = [ad('1', 'Synthrode Mic Mini Funkmikrofon Set', 'Zwei Sender, ein Empfaenger.'),
    model('2', 'Synthrode Mic Mini 2 Magnetic Cover', ['synthrode', 'microphone', 'cover'], 'A snap-on cover for the transmitter.'), ...filler()]
  const edges = link(buildGraph(set), 'kleinanzeigen:1', 'makerworld:2')
  assert.ok(edges.length > 0)
  const words = new Set(edges.flatMap((e) => e.evidence.map((x) => x.split(':')[1])))
  assert.ok(words.has('synthrode') && words.has('mini'), 'on the words both are called by')
})

test('[vision:kg-fold-accents] one name with and without its accent is one word; German letters fold as before', () => {
  assert.equal(foldTerm('skårvik'), 'skarvik')
  assert.equal(foldTerm('café'), 'cafe')
  assert.equal(foldTerm('zubehör'), 'zubehoer', 'German first: ö is oe, not o')
  assert.equal(foldTerm('straße'), 'strasse')
  assert.deepEqual(relateTokens('Skårvik Lochwand'), relateTokens('Skarvik Lochwand'))
  // The model writes the brand as a name in its description, as real ones do: one shared word is
  // enough across sources only when it is such a name (graph 1.5).
  const set = [model('1', 'Skårvik Pegboard Shelf', ['skårvik', 'shelf'], 'Hangs on the Skårvik board. Fits both Skårvik sizes, and the Skårvik hooks too.'),
    ad('2', 'Skarvik Lochwand weiss'), ...filler()]
  assert.ok(link(buildGraph(set), 'makerworld:1', 'kleinanzeigen:2').length > 0)
})

test('[vision:kg-measure-not-subject] a format, a mobile standard or a console name starts with a digit and is still a name', () => {
  for (const t of ['4k', '8k', '5g', '4g', '3ds', '2ds']) assert.ok(!isMeasureTerm(t), t)
  for (const t of ['512gb', '20x30', '12cm']) assert.ok(isMeasureTerm(t), t)
})
