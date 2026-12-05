/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * openbrowsertabs' plugin layer, ported — each against the literal vectors of its Kotlin tests
 * (core/src/test/kotlin/.../{TextSimilarity,Clustering,InboxBatch,Reactions}Test.kt at df3d8ba).
 * If one of these fails, the port has drifted from the algorithm it claims to be.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { topRelated, byTag, pickStack, stackScore, stackItemOf, relevance, boilerplateOf, buildGraph, mmr, MISC } from '../src/index.js'
import { REACTIONS } from '../../connectors/src/openbrowsertabs.js'
import { createItem } from '../../core/src/index.js'

// ── TextSimilarityTest.kt ───────────────────────────────────────────────────────────────────

const DOCS = [
  { id: 1, text: 'NVIDIA Parakeet ASR speech recognition model transcription automatic speech english audio' },
  { id: 2, text: 'NVIDIA Canary multilingual speech recognition ASR model transcription translation audio' },
  { id: 3, text: 'Nemotron Voice speech to speech model NVIDIA audio conversation real time ASR' },
  { id: 4, text: 'Schokoladenkuchen Rezept backen Ofen Zucker Mehl Butter Eier vanille' },
  { id: 5, text: 'ESP32 microcontroller sensor zigbee smart home automation firmware arduino' },
]

test('[vision:obt-relate-empty-beats-fabricated] TextSimilarity parity: related speech models, never the cake', () => {
  const ids = topRelated(DOCS, 3, { k: 3 }).map((r) => r.id)
  assert.ok(ids.includes(1) && ids.includes(2))
  assert.ok(!ids.includes(4))
  assert.deepEqual(topRelated(DOCS, 4, { k: 3 }), [], 'an unrelated doc yields no fake associations')
  assert.deepEqual(topRelated(DOCS.slice(0, 1), 1), [], 'a single-doc corpus relates nothing')
  assert.deepEqual(topRelated(DOCS, 99), [], 'a missing target relates nothing')
})

test('[vision:obt-boilerplate-excluded] a description repeated across items never relates them', () => {
  const footer = 'Subscribe to our newsletter for weekly deals and updates from the shop.'
  const mk = (id, title) => createItem({ source: 'openbrowsertabs', sourceId: id, kind: 'link', title, summary: footer, url: `https://shop.example/${id}`, lists: [] })
  const items = [mk('a', 'Garden hose reel'), mk('b', 'Espresso tamper'), mk('c', 'Bicycle chain lube')]
  assert.ok(boilerplateOf(items).has(footer))
  assert.equal(buildGraph(items).edges.filter((e) => e.type === 'similar_to').length, 0)
})

// ── ClusteringTest.kt ───────────────────────────────────────────────────────────────────────

const it = (id, tags, category = '') => ({ id, tags, category })

test('[vision:obt-cluster-rarest-tag] Clustering parity: rarest tag, misc fold, split at 50, category fallback', () => {
  // items 1-3 [llm_agents, audio_music], 4-8 [llm_agents] → 'audio_music' holds 1,2,3
  const a = byTag([1, 2, 3].map((i) => it(i, ['llm_agents', 'audio_music'])).concat([4, 5, 6, 7, 8].map((i) => it(i, ['llm_agents']))))
  assert.deepEqual(a.find((c) => c.label === 'audio_music').members, [1, 2, 3])
  // 1[a] 2[b] 3[c] 4-6[big] → 2 clusters, misc sorted [1,2,3]
  const b = byTag([it(1, ['a']), it(2, ['b']), it(3, ['c']), it(4, ['big']), it(5, ['big']), it(6, ['big'])])
  assert.equal(b.length, 2)
  assert.deepEqual(b.find((c) => c.label === MISC).members, [1, 2, 3])
  // 120 × llm_agents → three chunks ≤ 50
  const c = byTag(Array.from({ length: 120 }, (_, i) => it(i, ['llm_agents'])))
  assert.deepEqual(c.map((x) => x.label), ['llm_agents (1)', 'llm_agents (2)', 'llm_agents (3)'])
  assert.ok(c.every((x) => x.members.length <= 50))
  assert.equal(c.reduce((s, x) => s + x.members.length, 0), 120)
  // untagged, category shopping → 'shopping'
  assert.deepEqual(byTag([1, 2, 3].map((i) => it(i, ['untagged'], 'shopping'))).map((x) => x.label), ['shopping'])
  // every item in exactly one cluster
  const d = byTag(Array.from({ length: 200 }, (_, i) => it(i, [['a', 'b', 'c', 'untagged'][i % 4]])))
  const all = d.flatMap((x) => x.members)
  assert.equal(all.length, 200)
  assert.equal(new Set(all).size, 200)
  assert.deepEqual(byTag([]), [])
  assert.deepEqual(byTag([1, 2, 3].map((i) => it(i, ['llm_agents'])), { labelFor: () => 'KI/LLM' }).map((x) => x.label), ['KI/LLM'])
})

// ── InboxBatchTest.kt ───────────────────────────────────────────────────────────────────────

const NOW = 1_760_000_000_000
const DAY = 86_400_000
const inbox = (id, o = {}) => ({ id, host: o.host ?? 'example.com', savedAt: NOW - (o.age ?? 0) * DAY, sightings: o.sightings ?? 1, hasContext: o.ctx ?? false, hasTags: o.tags ?? false })

test('[vision:obt-triage-stack-of-seven] InboxBatch parity: seven, two per site, curated items out', () => {
  assert.equal(pickStack(Array.from({ length: 500 }, (_, i) => inbox(i, { host: `h${i}.com`, age: i })), { now: NOW }).length, 7)
  assert.deepEqual(pickStack([inbox(1, { host: 'a.com' }), inbox(2, { host: 'b.com', age: 40, ctx: true })], { size: 2, now: NOW }).map((x) => x.id), [2, 1])
  assert.deepEqual(pickStack([inbox(1, { ctx: true, tags: true }), inbox(2, { host: 'b.com' })], { now: NOW }).map((x) => x.id), [2])
  const yt = Array.from({ length: 20 }, (_, i) => inbox(`y${i}`, { host: 'youtube.com', age: i + 1 }))
  const others = Array.from({ length: 10 }, (_, i) => inbox(`o${i}`, { host: `h${21 + i}.com`, age: 71 + i }))
  const mixed = pickStack([...yt, ...others], { now: NOW })
  assert.equal(mixed.length, 7)
  assert.equal(mixed.filter((x) => x.host === 'youtube.com').length, 2)
  assert.equal(pickStack(Array.from({ length: 5 }, (_, i) => inbox(i, { host: 'youtube.com' })), { now: NOW }).length, 5, 'second pass fills')
  assert.deepEqual(pickStack([inbox(1, { host: 'a.com', age: 300 }), inbox(2, { host: 'b.com', age: 1 })], { size: 2, now: NOW }).map((x) => x.id), [2, 1])
  assert.deepEqual(pickStack([inbox(1, { host: 'a.com', age: 5 }), inbox(2, { host: 'b.com', age: 6, sightings: 4 })], { size: 2, now: NOW }).map((x) => x.id), [2, 1])
  assert.deepEqual(pickStack([], { now: NOW }), [])
  assert.deepEqual(pickStack([inbox(1)], { size: 0, now: NOW }), [])
  const ids = pickStack(Array.from({ length: 4 }, (_, i) => inbox(i, { host: 'one.com' })), { now: NOW }).map((x) => x.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.throws(() => pickStack([inbox(1)]), /pass `now`/, 'no hidden clock')
})

test('a Stashling item becomes a stack item: context is what the human said', () => {
  const s = stackItemOf({ id: 'x', source: 'openbrowsertabs', kind: 'link', url: 'https://www.blog.example/a', times: { firstSeenAt: 5 }, sightings: 2, user: { reaction: 'build' } })
  assert.deepEqual(s, { id: 'x', host: 'blog.example', savedAt: 5, sightings: 2, hasContext: true, hasTags: false })
})

test('an unknown save time is unknown, not 1970: it does not sink to the bottom of the stack', () => {
  // firstSeenAt 0 is the codebase's own "unknown" (a detail page before its list sighting).
  for (const times of [{}, { firstSeenAt: 0 }, undefined]) {
    const s = stackItemOf({ id: 'x', source: 'kleinanzeigen', kind: 'listing', url: 'https://www.kleinanzeigen.de/s-anzeige/x/1', times })
    assert.equal(s.savedAt, undefined, JSON.stringify(times))
    assert.equal(stackScore(s, NOW), 40, 'scored as fresh, the way stackScore reads a missing savedAt')
  }
  // In a tie, unknown sorts as "now" too, not as the oldest thing there is.
  const fresh = { id: 'f', host: 'a.com', savedAt: NOW }
  const unknown = { id: 'u', host: 'b.com' }
  assert.deepEqual(pickStack([fresh, unknown], { size: 2, now: NOW }).map((x) => x.id), ['f', 'u'])
  assert.deepEqual(pickStack([unknown, fresh], { size: 2, now: NOW }).map((x) => x.id), ['u', 'f'])
})

// ── relevance decay (ARCHITECTURE.md) ───────────────────────────────────────────────────────

test('[vision:obt-relevance-decay] news fades in weeks, a reference never; fading is never deletion', () => {
  const at = (categories, ageDays, user) => ({ categories, kind: 'link', times: { lastSeenAt: NOW - ageDays * DAY }, user })
  assert.equal(relevance(at(['news'], 14), { now: NOW }).score, 0.5, 'one half-life → half')
  assert.ok(relevance(at(['news'], 60), { now: NOW }).fading)
  assert.equal(relevance(at(['repo'], 3650), { now: NOW }).score, 1, 'a reference does not decay')
  for (const c of ['release', 'announcement']) assert.equal(relevance(at([c], 30), { now: NOW }).score, 0.5, `${c}: 30 days`)
  assert.ok(relevance(at(['news'], 60, { reaction: 'build' }), { now: NOW }).score > relevance(at(['news'], 60), { now: NOW }).score, 'engagement lifts it')
  assert.throws(() => relevance(at(['news'], 1)), /pass `now`/)
})

// ── MMR (second-brain design) ───────────────────────────────────────────────────────────────

test('[vision:obt-mmr-digest] λ=1 is pure relevance; λ<1 trades a near-duplicate for something different', () => {
  const cands = [{ id: 'a', score: 1 }, { id: 'a2', score: 0.95 }, { id: 'b', score: 0.9 }]
  const sim = (x, y) => ([x, y].sort().join() === 'a,a2' ? 0.98 : 0)
  assert.deepEqual(mmr(cands, sim, { lambda: 1, k: 3 }).map((c) => c.id), ['a', 'a2', 'b'])
  assert.deepEqual(mmr(cands, sim, { lambda: 0.6, k: 2 }).map((c) => c.id), ['a', 'b'])
})

// ── ReactionsTest.kt ────────────────────────────────────────────────────────────────────────

test('Reactions parity: the five stances, in order [vision:obt-reaction-and-note]', () => {
  assert.deepEqual(REACTIONS, ['idea', 'understand', 'build', 'reference', 'now'])
})
