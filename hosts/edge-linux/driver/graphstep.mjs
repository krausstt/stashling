/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * After each sweep: the knowledge graph, as a sidecar the explorer reads.
 *
 * The box is the right place for it (ADR-0007: the plugin layer is hub/box-side, and a Node
 * process can import code the extension cannot). The explorer imports nothing from the core, so
 * everything it shows is PRECOMPUTED here: each item's related items with the sentence that
 * explains each one, the digest against the previous graph, the communities, today's stack.
 *
 * The sidecar is derived and disposable — stamped with the export generation and the graph
 * version, rebuilt every sweep, never a source of truth. Delete it and the next sweep writes it
 * again; the collection loses nothing.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { writeAtomic } from './history.mjs'

const RELATED_K = 8

/**
 * @param {object} p
 * @param {object[]} p.items           the slim export's items
 * @param {object} p.lib               @stashling/graph (injected: the repo copy in tests, the
 *                                     installed copy on the box)
 * @param {(url: string) => string} [p.canonicalFor]  the connector registry's identity rule
 * @param {string} [p.previousFile]    last sweep's sidecar, for "what is new"
 * @param {number} p.now
 * @param {number} [p.generation]
 */
export function buildSidecar({ items, lib, canonicalFor = null, previous = null, now, generation = 0 }) {
  if (!Number.isFinite(now)) throw new TypeError('buildSidecar: pass `now`')
  const identityOf = (it) => (it.kind === 'link' && canonicalFor ? canonicalFor(it.url) ?? it.canonicalUrl : it.canonicalUrl)
  const graph = lib.buildGraph(items, { identityOf, canonicalOf: canonicalFor ?? ((u) => u), generation })
  const comms = lib.communities(graph)
  const related = {}
  for (const n of graph.nodes) {
    const r = lib.related(graph, n.id, { k: RELATED_K })
    if (!r.length) continue
    related[n.id] = r.map((x) => ({
      id: x.id,
      score: x.score,
      types: x.contributions.map((c) => c.type),
      why: x.contributions.map((c) => lib.explain(c)),
    }))
  }
  const prevGraph = previous ? lib.fromSidecar(previous) : null
  // "Since" is the previous build: what arrived between two sweeps. A first build has no
  // previous, and calls nothing new — on a fresh box everything arrived "just now".
  const digest = lib.digest(graph, { previous: prevGraph, since: previous?.builtAt ?? now })
  // Edges reach the explorer with their sentence attached; it does not re-implement `explain`.
  for (const list of [digest.newConnections, digest.bridges]) {
    for (const e of list) e.why = lib.explain(e)
  }
  const stack = lib.pickStack(items.filter((i) => i.membership?.state !== 'unlisted' && i.liveness?.state !== 'gone').map(lib.stackItemOf), { now })
    .map((s) => s.id)
  const side = lib.toSidecar(graph, { comms: comms.map(({ members, ...c }) => ({ ...c, members })), digest, builtAt: now })
  // Features without their member lists: the next build only needs degrees.
  side.features = graph.features.map(({ members, ...f }) => f)
  side.related = related
  side.stack = stack
  return side
}

export function readPrevious(file) {
  try {
    const obj = JSON.parse(readFileSync(file, 'utf8'))
    return obj?.type === 'stashling-graph' ? obj : null
  } catch {
    return null   // first run, or a torn file: "nothing new" is the safe reading
  }
}

/**
 * What the explorer reads: everything precomputed and explained, without the edges, nodes and
 * features the box keeps only to diff the next sweep against. On the owner's 2,317 items that
 * was 7.6 MB of which the page used 2.6, and the page parses all of it before the first card.
 */
export function viewOf(side) {
  const { nodes, edges, features, ...view } = side
  return { ...view, edges: [], view: true }
}

/** The full sidecar for the next sweep's diff, and the slim view beside it for the explorer. */
export function writeSidecar(file, side) {
  writeAtomic(file, JSON.stringify(side))
  writeAtomic(path.join(path.dirname(file), 'view.json'), JSON.stringify(viewOf(side)))
}
