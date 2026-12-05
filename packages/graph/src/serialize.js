/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The graph, out of Stashling.
 *
 *   graph sidecar  plain JSON the explorer (or anything) reads: the derived graph plus what it
 *                  was derived FROM (export generation, graph version), so a stale cache is
 *                  recognisable rather than silently trusted.
 *   JSON-LD        schema.org types and a small `stash:` vocabulary for the typed relations, so
 *                  the collection and its connections can go into someone's own stack — a
 *                  triple store, a notebook, a static site — without a Stashling parser.
 *   Markdown       one note per item with [[wikilinks]] to its strongest connections: the
 *                  Obsidian/Logseq shape, the most common "second brain" there is.
 */

/** The sidecar the edge box writes after each sweep. */
export function toSidecar(graph, { comms = [], digest = null, builtAt = 0 } = {}) {
  return {
    type: 'stashling-graph',
    version: graph.version,
    generation: graph.generation,
    builtAt,
    stats: graph.stats,
    nodes: graph.nodes,
    features: graph.features.map(({ members, ...f }) => ({ ...f, members })),
    edges: graph.edges,
    communities: comms,
    digest,
  }
}

/** Load a sidecar back into the shape every reader in this package accepts. */
export function fromSidecar(obj) {
  if (obj?.type !== 'stashling-graph') throw new TypeError('not a stashling graph sidecar')
  return { version: obj.version, generation: obj.generation, nodes: obj.nodes ?? [], features: obj.features ?? [], edges: obj.edges ?? [], stats: obj.stats ?? {} }
}

const SCHEMA_TYPE = { video: 'VideoObject', model: '3DModel', listing: 'Product', link: 'WebPage' }

/**
 * JSON-LD @graph over items and edges. Relations are `stash:<type>` with their evidence kept as
 * `stash:evidence`, because a typed link without its reason is exactly the unexplainable claim
 * this project refuses to make.
 */
export function toJsonLd(items, graph) {
  const nodes = items.map((it) => ({
    '@id': `stash:${it.id}`,
    '@type': SCHEMA_TYPE[it.kind] ?? 'CreativeWork',
    name: it.title,
    url: it.url,
    sameAs: it.canonicalUrl && it.canonicalUrl !== it.url ? it.canonicalUrl : undefined,
    keywords: [...(it.tags ?? []), ...(it.categories ?? [])].join(', ') || undefined,
    description: it.summary || undefined,
    'stash:source': it.source,
  }))
  const rels = graph.edges.map((e) => ({
    '@type': 'stash:Relation',
    'stash:kind': e.type,
    'stash:from': { '@id': `stash:${e.src}` },
    'stash:to': { '@id': `stash:${e.dst}` },
    'stash:weight': e.weight,
    'stash:evidence': e.evidence,
    'stash:assertedBy': e.source,
  }))
  return {
    '@context': { '@vocab': 'https://schema.org/', stash: 'https://github.com/krausstt/stashling/vocab#' },
    '@graph': [...nodes, ...rels],
  }
}

const safeName = (s) => String(s ?? '').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'untitled'

/**
 * Unique note names, compared ignoring case: Windows and macOS file systems would make "a.md" and
 * "A.md" one file, and one note would overwrite the other. A short id is enough almost always; a
 * name it does not settle (same title, ids with a common 8-character prefix) gets the full id,
 * and a name even that does not settle (YouTube ids can differ by case alone) a number, in id order.
 */
function noteNames(items) {
  const name = (it, id) => `${safeName(it.title)} (${it.id.split(':')[0]}-${id})`
  const groups = (names) => {
    const m = new Map()
    names.forEach(([, n], i) => { const key = n.toLowerCase(); if (!m.has(key)) m.set(key, []); m.get(key).push(i) })
    return [...m.values()].filter((g) => g.length > 1)
  }
  const sid = (it) => String(it.sourceId ?? '')
  const names = items.map((it) => [it, name(it, sid(it).slice(0, 8))])
  for (const g of groups(names)) for (const i of g) names[i][1] = name(names[i][0], sid(names[i][0]))
  for (const g of groups(names)) {
    g.sort((x, y) => (names[x][0].id < names[y][0].id ? -1 : 1))
    g.slice(1).forEach((i, n) => { names[i][1] = `${names[i][1]} ${n + 2}` })
  }
  return new Map(names.map(([it, n]) => [it.id, n]))
}

/**
 * One Markdown note per item. Titles collide across a real collection, so every note name ends
 * with an id (see noteNames); links use those exact names, so they always resolve.
 *
 * @returns {{name: string, body: string}[]}
 */
export function toMarkdown(items, graph, { relatedOf, k = 5 } = {}) {
  const nameOf = noteNames(items)
  return items.map((it) => {
    const rel = (relatedOf ? relatedOf(it.id) : []).slice(0, k).filter((r) => nameOf.has(r.id))
    const lines = [
      '---',
      `source: ${it.source}`,
      `url: ${it.url}`,
      ...(it.tags?.length ? [`tags: [${it.tags.map((t) => JSON.stringify(t)).join(', ')}]`] : []),
      '---',
      '',
      `# ${it.title || '(untitled)'}`,
      '',
      ...(it.summary ? [it.summary, ''] : []),
      ...(rel.length ? ['## Verbunden', '', ...rel.map((r) => `- [[${nameOf.get(r.id)}]] — ${r.why ?? r.contributions?.[0]?.type ?? ''}`), ''] : []),
    ]
    return { name: `${nameOf.get(it.id)}.md`, body: lines.join('\n') }
  })
}
