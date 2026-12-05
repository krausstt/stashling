/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The second brain's three moments, as openbrowsertabs' design names them
 * (docs/design/2026-07-19-second-brain-architektur.md):
 *
 *   CONTEXT ON SIGHT   something new arrives, and the collection says at once "this connects to X,
 *                      Y, Z you already have" — and why. Precision mode: strong evidence only,
 *                      no surprise boost. A wrong "related to" costs more trust than a missing one.
 *   DIGEST             what arrived, what it connects to, and what is new in the shape of the
 *                      collection — condensing instead of only growing.
 *   SERENDIPITY        relevance × unexpectedness: things that genuinely connect but that you
 *                      would not have put together — across sources, across corners of the
 *                      collection. MMR only AFTER a relevance cut, never instead of one.
 *
 * "New learnings" are defined, not hoped for, so they can be tested:
 *   - new connections   edges present now and not in the previous graph, cross-source flagged
 *   - bridges           strong edges between items in different communities AND different sources,
 *                       resting on two independent pieces of evidence (or the human's word)
 *   - emerging concepts concepts whose number of items grew most since the previous graph
 */

import { adjacency, related, DEFAULT_WEIGHTS } from './graph.js'
import { communities, communityIndex } from './cluster.js'
import { relateTokens, isMeasureTerm, TIER_TERMS } from './text.js'

const edgeKey = (e) => `${e.type}|${e.src}|${e.dst}`

/** Strong evidence only — for the moment something new arrives. */
const SIGHT_TYPES = ['same_as', 'user', 'similar_to', 'shares_topic', 'same_creator']

/**
 * Absolute floors on the raw edge weight. related() scores relative to the seed's own strongest
 * edge, so without these a seed whose only link is a tag on 60 items would show it in full.
 * shares_topic and same_creator are Resource Allocation sums (Σ 1/degree): 0.1 is one feature on
 * ten items, or several rarer ones. similar_to is a cosine; its emission floor is similarMin 0.12.
 */
const SIGHT_MIN_EDGE = Object.freeze({ similar_to: 0.2, shares_topic: 0.1, same_creator: 0.1 })

export function contextOnSight(graph, id, { k = 5, minScore = 0.3 } = {}) {
  return related(graph, id, { k, types: SIGHT_TYPES, minScore, minEdge: SIGHT_MIN_EDGE })
}

/**
 * Edges in `graph` that `previous` did not have. A connection that existed before is not news,
 * however strong.
 */
export function newConnections(previous, graph) {
  const before = new Set((previous?.edges ?? []).map(edgeKey))
  const src = new Map(graph.nodes.map((n) => [n.id, n.source]))
  return graph.edges
    .filter((e) => !before.has(edgeKey(e)) && e.type !== 'same_domain')
    .map((e) => ({ ...e, crossSource: src.get(e.src) !== src.get(e.dst) }))
}

/**
 * The connections you would not have made yourself: strong, between different sources, between
 * different corners (communities) of the collection. Ranked by weight × how much of a bridge it
 * is — a pair whose communities are both large is a bigger surprise than a pair of strays.
 *
 * sizeCap (graph 1.5): past `sizeCap` members a corner is simply a corner, and size stops
 * outranking strength. Uncapped, a weak pair between two big themes beat the owner's favourite
 * kind — an ad for a thing and a cover for that very thing, strong but between small corners (on
 * the owner's collection: favourites #1/#2/#4 → #1/#2/#3; caps 6–12 gave the same order).
 * Infinity turns it off.
 */
export function bridges(graph, { k = 20, minWeight = 0.15, minSupport = 2, perItem = 1, perWord = 1, sizeCap = 8, comms = null } = {}) {
  const list = comms ?? communities(graph)
  const comm = communityIndex(list)
  const size = new Map(list.map((c) => [c.id, c.size]))
  const src = new Map(graph.nodes.map((n) => [n.id, n.source]))
  const support = supportOf(graph)
  const pair = (e) => (e.src < e.dst ? `${e.src}|${e.dst}` : `${e.dst}|${e.src}`)
  const best = new Map()
  for (const e of graph.edges) {
    if (!['similar_to', 'shares_topic', 'same_creator', 'user'].includes(e.type)) continue
    if (e.weight < minWeight && e.type !== 'user') continue
    if (src.get(e.src) === src.get(e.dst) || comm.get(e.src) === comm.get(e.dst)) continue
    // Only the human's word or the same author stand alone; text and topics need two
    // independent pieces of evidence. On the real collection all ten bridges rested on one word.
    const sup = support.get(pair(e)) ?? 0
    if (e.type !== 'user' && e.type !== 'same_creator' && sup < minSupport) continue
    const b = { ...e, support: sup, surprise: Math.round(e.weight * Math.log2(1 + Math.min(size.get(comm.get(e.src)), size.get(comm.get(e.dst)), sizeCap)) * 1e4) / 1e4 }
    // One pair is one bridge: its similar_to and shares_topic edges are the same discovery.
    const cur = best.get(pair(e))
    if (!cur || b.surprise > cur.surprise || (b.surprise === cur.surprise && edgeKey(b) < edgeKey(cur))) best.set(pair(e), b)
  }
  // At most `perItem` bridges per item: on the real collection three of the ten pointed at one
  // controller stand and two at one camera nut — a list of bridges is a tour, not a hub.
  // And at most `perWord` bridges per evidence word (graph 1.5): with the one-word coincidences
  // gone, the owner's top 15 held five pairs of one console's controllers and three of one action
  // camera — one discovery, listed five times. 0 turns it off.
  const used = new Map()
  const usedWord = new Map()
  const wordsOf = (b) => [...new Set((b.evidence ?? []).filter((e) => !e.startsWith('category:'))
    .flatMap((e) => relateTokens(e.slice(e.indexOf(':') + 1))).filter((w) => !isMeasureTerm(w) && !TIER_TERMS.has(w)))]
  const out = []
  for (const b of [...best.values()].sort((a, c) => c.surprise - a.surprise || (edgeKey(a) < edgeKey(c) ? -1 : 1))) {
    if ((used.get(b.src) ?? 0) >= perItem || (used.get(b.dst) ?? 0) >= perItem) continue
    const words = b.type === 'user' || b.type === 'same_creator' ? [] : wordsOf(b)
    if (perWord > 0 && words.some((w) => (usedWord.get(w) ?? 0) >= perWord)) continue
    for (const w of words) usedWord.set(w, (usedWord.get(w) ?? 0) + 1)
    used.set(b.src, (used.get(b.src) ?? 0) + 1)
    used.set(b.dst, (used.get(b.dst) ?? 0) + 1)
    out.push(b)
    if (out.length >= k) break
  }
  return out
}

/**
 * How many INDEPENDENT pieces of evidence each pair's text and topic edges rest on, from the
 * evidence alone (so a sidecar loaded back counts the same). A word is one piece however many
 * edges name it: "term:hotend", "concept:hotend" and the tag "hotend" are one fact, and the tag
 * "flower pot" with the concepts "flower" and "pot" is two words, not three. A shared category
 * is one piece.
 *
 * A similar_to term counts only when BOTH items name themselves by it (title or concepts, which
 * come from title and tags). similar_to may carry up to five terms once two are shared, and on
 * the real collection the second "piece" of most loose bridges was a word one item only mentions
 * in its description: a submarine video and a sub-250 g drone through "gps", a printer ad and a
 * basketball model through "buildplate", a cable clamp and a data-engineering video through
 * "apple". Tags and concepts are shared by construction, so they count as they are.
 */
function supportOf(graph) {
  const salient = new Map(graph.nodes.map((n) => [n.id, new Set([...relateTokens(n.title ?? ''),
    ...(n.concepts ?? []).flatMap((c) => relateTokens(c))])]))
  const named = (id, w) => salient.get(id)?.has(w) ?? false
  const units = new Map()
  for (const e of graph.edges) {
    if (e.type !== 'similar_to' && e.type !== 'shares_topic') continue
    const key = e.src < e.dst ? `${e.src}|${e.dst}` : `${e.dst}|${e.src}`
    if (!units.has(key)) units.set(key, new Set())
    const set = units.get(key)
    for (const ev of e.evidence ?? []) {
      const i = ev.indexOf(':')
      const kind = ev.slice(0, i)
      const label = ev.slice(i + 1)
      if (kind === 'category') set.add(`category:${label.toLowerCase()}`)
      else {
        for (const w of relateTokens(label)) {
          // A shared size or model number is not a piece of evidence (isMeasureTerm).
          if (isMeasureTerm(w)) continue
          if (kind === 'term' && !(named(e.src, w) && named(e.dst, w))) continue
          set.add(`word:${w}`)
        }
      }
    }
  }
  return new Map([...units].map(([key, set]) => [key, set.size]))
}

/**
 * Maximal Marginal Relevance (Carbonell & Goldstein 1998): pick, one by one, the candidate with
 * the best λ·relevance − (1−λ)·max similarity to what is already picked. λ=1 is plain relevance
 * order; lower λ trades a near-duplicate for something different.
 *
 * @param {{id, score}[]} candidates   relevance already computed
 * @param {(a: string, b: string) => number} simOf  similarity between two candidates, 0..1
 */
export function mmr(candidates, simOf, { lambda = 0.7, k = 10 } = {}) {
  const pool = [...candidates]
  const picked = []
  const max = Math.max(...pool.map((c) => c.score), 1e-9)
  while (picked.length < k && pool.length) {
    let best = -1
    let bestV = -Infinity
    pool.forEach((c, i) => {
      const redundancy = picked.length ? Math.max(...picked.map((p) => simOf(c.id, p.id))) : 0
      const v = lambda * (c.score / max) - (1 - lambda) * redundancy
      if (v > bestV + 1e-12 || (Math.abs(v - bestV) <= 1e-12 && c.id < pool[best].id)) { best = i; bestV = v }
    })
    picked.push(pool.splice(best, 1)[0])
  }
  return picked
}

/** Similarity between two items in [0,1], from their direct edges (for MMR). */
export function edgeSimilarity(graph) {
  const adj = adjacency(graph)
  return (a, b) => {
    let s = 0
    for (const e of adj.get(a) ?? []) if (e.other === b) s = Math.max(s, e.type === 'same_as' ? 1 : Math.min(1, e.weight))
    return s
  }
}

/**
 * Relevance × unexpectedness around one item. Candidates are its related items and THEIR related
 * items (two hops, damped), cut by relevance first; then an item from another source or another
 * community earns the surprise bonus, and MMR keeps the list from being five versions of one
 * thing.
 */
export function serendipity(graph, id, { k = 5, lambda = 0.6, minScore = 0.15, comms = null } = {}) {
  const comm = communityIndex(comms ?? communities(graph))
  const src = new Map(graph.nodes.map((n) => [n.id, n.source]))
  const scores = new Map()
  const why = new Map()
  for (const r1 of related(graph, id, { k: 15 })) {
    scores.set(r1.id, Math.max(scores.get(r1.id) ?? 0, r1.score))
    why.set(r1.id, [r1])
    for (const r2 of related(graph, r1.id, { k: 8 })) {
      if (r2.id === id) continue
      const s = 0.5 * r1.score * r2.score
      if (s > (scores.get(r2.id) ?? 0)) { scores.set(r2.id, s); why.set(r2.id, [r1, r2]) }
    }
  }
  const candidates = [...scores]
    .filter(([, s]) => s >= minScore)
    .map(([cid, s]) => {
      const unexpected = (src.get(cid) !== src.get(id) ? 0.5 : 0) + (comm.get(cid) !== comm.get(id) ? 0.5 : 0)
      return { id: cid, score: Math.round(s * (1 + unexpected) * 1e4) / 1e4, relevance: s, unexpected, path: why.get(cid).map((r) => r.id) }
    })
  return mmr(candidates, edgeSimilarity(graph), { lambda, k })
}

/**
 * Concepts that gained the most items since `previous` — what the collection is starting to be
 * about. Needs at least `minItems` now, so one new item is not a trend.
 *
 * Without a previous graph nothing is emerging: a first build calls nothing new, as
 * newConnections does. A feature the previous graph does not list had 0 or 1 items (only degree
 * ≥ 2 is listed), so `before` is null — unknown — and growth assumes 1: never overstate growth.
 */
export function emergingConcepts(previous, graph, { k = 10, minItems = 3 } = {}) {
  if (!Array.isArray(previous?.features)) return []
  const before = new Map(previous.features.filter((f) => f.kind === 'concept' || f.kind === 'tag').map((f) => [f.id, f.degree]))
  return graph.features
    .filter((f) => (f.kind === 'concept' || f.kind === 'tag') && f.degree >= minItems)
    .map((f) => ({ id: f.id, label: f.label, kind: f.kind, now: f.degree, before: before.get(f.id) ?? null, growth: f.degree - (before.get(f.id) ?? 1) }))
    .filter((f) => f.growth > 0)
    .sort((a, b) => b.growth - a.growth || b.now - a.now || (a.id < b.id ? -1 : 1))
    // A word that is both a tag and a concept is one subject to a reader, not two.
    .filter((f, i, all) => all.findIndex((x) => x.label.toLowerCase() === f.label.toLowerCase()) === i)
    .slice(0, k)
}

/**
 * The digest: items that arrived since `since`, each with its context on sight; the new
 * cross-source connections; the bridges; the emerging concepts.
 */
export function digest(graph, { previous = null, since = 0, k = 10, bridgesK = 15 } = {}) {
  const comms = communities(graph)
  const arrived = graph.nodes
    .filter((n) => n.firstSeenAt > since)
    .sort((a, b) => b.firstSeenAt - a.firstSeenAt || (a.id < b.id ? -1 : 1))
    .slice(0, k)
    .map((n) => ({ id: n.id, title: n.title, source: n.source, context: contextOnSight(graph, n.id, { k: 3 }) }))
  return {
    arrived,
    newConnections: previous ? newConnections(previous, graph).filter((e) => e.crossSource).slice(0, k) : [],
    // Bridges get a longer list than the rest: on the owner's collection the three bridges they
    // named as favourites ranked 3, 4 and 12 before graph 1.3 — surprise grows with community size, and a small,
    // exact pair (an ad and a cover for that very microphone) sits between two small corners.
    bridges: bridges(graph, { k: bridgesK, comms }),
    emerging: emergingConcepts(previous, graph, { k }),
    communities: comms.filter((c) => c.size >= 3 && c.coherent !== false).slice(0, k)
      .map((c) => ({ id: c.id, label: c.label, size: c.size, terms: c.terms ?? [] })),
  }
}

export { DEFAULT_WEIGHTS }
