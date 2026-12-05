/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How good is "related"? Measured offline, so a change to the graph can be judged by a number
 * before anyone sees it — and a regression fails CI instead of quietly making the suggestions
 * worse.
 *
 * The textbook protocol (hide 10 % of list memberships, predict them back; Lü & Zhou 2011) does
 * not fit a personal collection: here a "list" is your whole Merkliste or your whole Likes, so
 * everything co-occurs with everything. Two measures that do fit:
 *
 *   golden pairs   hand-labelled "these belong together" / "these do not", across sources, on
 *                  synthetic fixtures. Hit rate of the positives in the top k; false-positive
 *                  rate of the negatives in the top k. The negatives are the point: a related
 *                  list that finds everything is useless.
 *   hidden tags    hide the tags of a seeded sample of items, rebuild, and check whether the
 *                  item's top-k neighbours carry one of the hidden tags. It asks whether the
 *                  graph recovers the structure a human put there, from everything else.
 *
 * Deterministic: a seeded PRNG, never Math.random — the same corpus must give the same number.
 */

import { buildGraph, related } from './graph.js'
import { bridges } from './discover.js'

/**
 * Score a graph against the owner's own verdicts: a `stashling-judgments` v1 document (the
 * explorer's "Für dich" export), passed in at runtime and never part of this repo. For every
 * BRIDGE verdict: does the pair still have a connection, and where does it rank among the bridges
 * (digest protocol: the graph's communities as corners)? An UP bridge is kept when the pair is
 * still connected; a DOWN bridge is gone when it is no longer among the top `k` bridges. Other
 * verdict kinds (price drops, deals, creators, fresh items) are counted, not scored: the graph
 * does not make them. Graph 1.5: the owner's verdicts are the gate a rule must pass — a rule that
 * drops a pair they called good is wrong for them, whatever a verifier said.
 *
 * @param {object} graph
 * @param {{type: string, version: number, judgments: {kind: string, verdict: string, ids: string[], key?: string}[]}} doc
 * @param {{comms?: object[], k?: number}} [opts]
 */
export function judgmentScore(graph, doc, { comms = null, k = 15 } = {}) {
  if (!doc || doc.type !== 'stashling-judgments' || !Array.isArray(doc.judgments)) throw new Error('not a stashling-judgments document')
  const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`)
  const list = bridges(graph, { k: Infinity, comms: comms ?? undefined })
  const rank = new Map(list.map((b, i) => [key(b.src, b.dst), i + 1]))
  const linked = new Set(graph.edges.filter((e) => ['similar_to', 'shares_topic', 'same_creator', 'user'].includes(e.type)).map((e) => key(e.src, e.dst)))
  const rows = []
  const other = {}
  for (const j of doc.judgments) {
    if (j.kind !== 'bridge' || !Array.isArray(j.ids) || j.ids.length !== 2) {
      other[`${j.kind}:${j.verdict}`] = (other[`${j.kind}:${j.verdict}`] ?? 0) + 1
      continue
    }
    const pair = key(j.ids[0], j.ids[1])
    const r = rank.get(pair) ?? null
    const connected = linked.has(pair)
    const ok = j.verdict === 'up' ? connected : r === null || r > k
    rows.push({ key: j.key ?? pair, verdict: j.verdict, connected, rank: r, ok })
  }
  const up = rows.filter((r) => r.verdict === 'up')
  const down = rows.filter((r) => r.verdict === 'down')
  return {
    k,
    bridgeVerdicts: rows.length,
    upKept: up.filter((r) => r.ok).length,
    upInTop: up.filter((r) => r.rank !== null && r.rank <= k).length,
    up: up.length,
    downGone: down.filter((r) => r.ok).length,
    down: down.length,
    passed: rows.every((r) => r.ok),
    rows,
    other,
  }
}

/** mulberry32: a tiny seeded PRNG. Deterministic across Node and browsers. */
export function prng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * @param {object} graph
 * @param {{a: string, b: string, related: boolean}[]} pairs
 */
export function goldenScore(graph, pairs, { k = 5 } = {}) {
  const pos = pairs.filter((p) => p.related)
  const neg = pairs.filter((p) => !p.related)
  const inTop = (p) => related(graph, p.a, { k }).some((r) => r.id === p.b) || related(graph, p.b, { k }).some((r) => r.id === p.a)
  const misses = pos.filter((p) => !inTop(p))
  const falsePositives = neg.filter(inTop)
  return {
    k,
    hitRate: pos.length ? round((pos.length - misses.length) / pos.length) : null,
    falsePositiveRate: neg.length ? round(falsePositives.length / neg.length) : null,
    misses: misses.map((p) => `${p.a} ↔ ${p.b}`),
    falsePositives: falsePositives.map((p) => `${p.a} ↔ ${p.b}`),
  }
}

/**
 * @param {object[]} items
 * @param {{fraction?: number, seed?: number, k?: number, graphOpts?: object, each?: boolean, build?: Function}} [opts]
 *   each: hide every tagged item's tags, one item at a time (leave-one-out) instead of a seeded
 *   sample. On the bench corpus a sample of half the tagged items was 17 items and 1 hit: one item
 *   more or less moved the rate by six points, so it ratcheted nothing (graph 1.5). Each item alone
 *   is also the honest question — "would the rest of the collection tag this one?" — where hiding
 *   half the tags at once also hides the neighbours that would answer it.
 *   build: the graph builder (default buildGraph), so two graph versions can be compared.
 */
export function hiddenTagRecovery(items, { fraction = 0.2, seed = 42, k = 5, graphOpts = {}, each = false, build = buildGraph } = {}) {
  const tagged = items.filter((i) => (i.tags ?? []).filter((t) => t && t !== 'untagged').length > 0)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  if (each) {
    let hits = 0
    let reciprocal = 0
    for (const it of tagged) {
      const tags = new Set(it.tags)
      const masked = items.map((x) => (x.id === it.id ? { ...x, tags: [] } : x))
      const byId = new Map(masked.map((i) => [i.id, i]))
      const rank = related(build(masked, graphOpts), it.id, { k }).findIndex((r) => (byId.get(r.id)?.tags ?? []).some((t) => tags.has(t)))
      if (rank >= 0) { hits += 1; reciprocal += 1 / (rank + 1) }
    }
    return tagged.length ? { k, sampled: tagged.length, hitRate: round(hits / tagged.length), mrr: round(reciprocal / tagged.length) } : { k, sampled: 0, hitRate: null }
  }
  const rand = prng(seed)
  const hidden = new Map()
  for (const it of tagged) if (rand() < fraction) hidden.set(it.id, new Set(it.tags))
  if (!hidden.size) return { k, sampled: 0, hitRate: null }
  const masked = items.map((it) => (hidden.has(it.id) ? { ...it, tags: [] } : it))
  const graph = build(masked, graphOpts)
  const byId = new Map(masked.map((i) => [i.id, i]))
  let hits = 0
  let reciprocal = 0
  for (const [id, tags] of hidden) {
    const rel = related(graph, id, { k })
    const rank = rel.findIndex((r) => (byId.get(r.id)?.tags ?? []).some((t) => tags.has(t)))
    if (rank >= 0) { hits += 1; reciprocal += 1 / (rank + 1) }
  }
  return { k, sampled: hidden.size, hitRate: round(hits / hidden.size), mrr: round(reciprocal / hidden.size) }
}

/** Beyond accuracy: how much of the collection is ever suggested, and how much of it across sources. */
export function coverage(graph, { k = 5 } = {}) {
  const src = new Map(graph.nodes.map((n) => [n.id, n.source]))
  const reached = new Set()
  let pairs = 0
  let cross = 0
  for (const n of graph.nodes) {
    for (const r of related(graph, n.id, { k })) {
      reached.add(r.id)
      pairs += 1
      if (src.get(r.id) !== n.source) cross += 1
    }
  }
  return {
    k,
    catalogCoverage: graph.nodes.length ? round(reached.size / graph.nodes.length) : 0,
    crossSourceShare: pairs ? round(cross / pairs) : 0,
    withAnyRelated: graph.nodes.filter((n) => related(graph, n.id, { k: 1 }).length > 0).length,
  }
}

const round = (x) => Math.round(x * 1e4) / 1e4
