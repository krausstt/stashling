/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The knowledge graph against the vision criteria in docs/VISION.md (module "knowledge graph").
 * The corpus is every connector's synthetic fixture, merged the way the store merges it.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  buildGraph, related, explain, featuresOf, orgOf, adjacency, newConnections, goldenScore, coverage,
  toSidecar, fromSidecar, toJsonLd, toMarkdown, GRAPH_VERSION,
} from '../src/index.js'
import { corpus, identityOf, canonicalOf } from '../bench/corpus.js'
import { resolveGolden } from '../bench/golden.js'
import { syntheticCollection } from '../bench/synthetic.js'
import { createItem } from '../../core/src/index.js'

const items = corpus()
const graph = buildGraph(items, { identityOf, canonicalOf, generation: 7 })
const byTitle = (source, re) => items.find((i) => i.source === source && re.test(i.title)).id

test('[vision:kg-pure-domain-blind] the graph imports nothing, never reads ext, never branches on a source', () => {
  const dir = fileURLToPath(new URL('../src/', import.meta.url))
  for (const f of readdirSync(dir)) {
    const src = readFileSync(dir + f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    for (const m of src.matchAll(/from\s+'([^']+)'/g)) assert.match(m[1], /^\.\//, `${f} imports ${m[1]}`)
    assert.doesNotMatch(src, /\.ext\b/, `${f} reads ext`)
    assert.doesNotMatch(src, /source\s*===\s*'/, `${f} branches on a source name`)
    assert.doesNotMatch(src, /Math\.random|Date\.now/, `${f} is not deterministic`)
  }
})

test('[vision:kg-same-as] the same thing from two sources is linked exactly once, and nothing else is', () => {
  const sameAs = graph.edges.filter((e) => e.type === 'same_as')
  const pairs = sameAs.map((e) => [e.src, e.dst].sort().join(' '))
  assert.equal(new Set(pairs).size, pairs.length, 'no duplicate same_as')
  assert.deepEqual(sameAs.map((e) => [e.src.split(':')[0], e.dst.split(':')[0]].sort().join('+')).sort(), [
    'kleinanzeigen+openbrowsertabs', 'makerworld+openbrowsertabs', 'openbrowsertabs+youtube', 'openbrowsertabs+youtube',
  ])
  // The regression: MakerWorld cards once all carried the Likes page as their url, and five
  // different models came out "the same thing".
  assert.equal(sameAs.filter((e) => e.src.startsWith('makerworld:') && e.dst.startsWith('makerworld:')).length, 0)
})

test('[vision:kg-edge-provenance] every edge says what it is, who asserted it, and why', () => {
  const seen = new Set()
  for (const e of graph.edges) {
    assert.ok(e.type && typeof e.weight === 'number' && typeof e.directed === 'boolean', JSON.stringify(e))
    assert.ok(['rules', 'user'].includes(e.source))
    assert.ok(Array.isArray(e.evidence) && e.evidence.length > 0, `${e.type} ${e.src}→${e.dst} has no evidence`)
    if (!e.directed) assert.ok(e.src < e.dst, 'undirected edges are canonical (src < dst)')
    const key = `${e.src}|${e.dst}|${e.type}|${e.source}`
    assert.ok(!seen.has(key), `duplicate ${key}`)
    seen.add(key)
  }
  assert.equal(graph.version, GRAPH_VERSION)
  assert.equal(graph.generation, 7, 'stamped with the export generation it was derived from')
})

test('[vision:kg-typed-not-scalar] organisation, site, topic and text stay separate edge types', () => {
  const klipper = byTitle('openbrowsertabs', /^synthorg\/klipper/)
  const voron = byTitle('openbrowsertabs', /^synthorg\/voron/)
  const types = graph.edges.filter((e) => [e.src, e.dst].includes(klipper) && [e.src, e.dst].includes(voron)).map((e) => e.type).sort()
  assert.deepEqual(types, ['same_domain', 'same_org', 'shares_topic', 'similar_to'])
})

test('[vision:obt-typed-edges-not-one-score] two repos of one company that share nothing else are only weakly related', () => {
  // openbrowsertabs' confirmed false positive: an agent framework and a speech model linked only
  // because both were Microsoft's.
  const mk = (slug, title, summary) => createItem({ source: 'openbrowsertabs', sourceId: slug, kind: 'link', title, summary,
    url: `https://github.com/bigco/${slug}`, lists: ['saved'] })
  const g = buildGraph([
    mk('agents', 'bigco/agents: multi-agent orchestration framework', 'Orchestrate LLM agents with tools and memory.'),
    mk('speech', 'bigco/speech: automatic speech recognition', 'Transcribe audio to text in real time.'),
  ])
  assert.deepEqual(g.edges.map((e) => e.type).sort(), ['same_domain', 'same_org'])
  const [r] = related(g, 'openbrowsertabs:agents')
  assert.ok(r.score <= 0.35, `org + site alone stays weak (${r.score})`)
})

test('[vision:kg-empty-beats-fabricated] unrelated things get no similarity at all', () => {
  const cake = byTitle('openbrowsertabs', /Schokoladenkuchen/)
  assert.deepEqual(related(graph, cake), [])
  const unrelated = ['quantum chromodynamics lattice gauge', 'sourdough starter hydration', 'medieval falconry hoods', 'tidal power turbines estuary']
    .map((t, i) => createItem({ source: 'openbrowsertabs', sourceId: String(i), kind: 'link', title: t, url: `https://x${i}.example/`, lists: [] }))
  assert.equal(buildGraph(unrelated).edges.length, 0)
})

test('[vision:kg-bounded-growth] each item nominates its top K edges per type; an edge survives if either end nominates it, so each type has at most K·N edges', () => {
  const k = 8
  // The corpus is too small for any item to have more than K candidates, so a synthetic
  // collection with topics of ~25 items is checked as well — there the rule actually bites.
  const synth = buildGraph(syntheticCollection(1500))
  for (const g of [graph, synth]) {
    for (const type of ['similar_to', 'shares_topic', 'same_creator', 'same_org', 'same_domain']) {
      const list = g.edges.filter((e) => e.type === type)
      assert.ok(list.length <= k * g.nodes.length, `${type}: ${list.length} > K·N`)
      // The surviving edges around a node include its own K nominations, and those outrank
      // anything the node did not nominate — so each edge must be in the top K of one end here.
      const byNode = new Map()
      for (const e of list) for (const n of [e.src, e.dst]) byNode.set(n, [...(byNode.get(n) ?? []), e])
      const topK = new Map([...byNode].map(([n, es]) => [n, new Set(es
        .sort((a, b) => b.weight - a.weight || (a.src + a.dst < b.src + b.dst ? -1 : 1)).slice(0, k))]))
      for (const e of list) assert.ok(topK.get(e.src).has(e) || topK.get(e.dst).has(e), `${type} ${e.src}–${e.dst} nominated by neither end`)
    }
  }
  // Not a per-node cap: an edge the other end nominated is kept, so a degree can exceed K.
  const degree = new Map()
  for (const e of synth.edges.filter((x) => x.type === 'similar_to')) for (const n of [e.src, e.dst]) degree.set(n, (degree.get(n) ?? 0) + 1)
  assert.ok(Math.max(...degree.values()) > k, 'the synthetic collection exercises the either-end rule')
})

test('[vision:kg-deterministic-roundtrip] same input, same graph — in any order, and through the sidecar', () => {
  const again = buildGraph([...items].reverse(), { identityOf, canonicalOf, generation: 7 })
  assert.equal(JSON.stringify(again), JSON.stringify(graph))
  const back = fromSidecar(JSON.parse(JSON.stringify(toSidecar(graph))))
  assert.deepEqual(back.edges, graph.edges)
  assert.deepEqual(related(back, byTitle('makerworld', /^Filament Clip$/)), related(graph, byTitle('makerworld', /^Filament Clip$/)))
})

test('[vision:kg-tombstones-stay] gone and unlisted items remain nodes, with their state visible', () => {
  const gone = graph.nodes.filter((n) => n.liveness === 'gone')
  assert.ok(gone.length >= 2, 'deleted videos and the deleted ad are still in the graph')
  const g = buildGraph([...items.slice(0, 5), { ...items[5], membership: { state: 'unlisted', checkedAt: 1 } }])
  assert.equal(g.nodes.find((n) => n.id === items[5].id).membership, 'unlisted')
})

test('[vision:kg-new-learnings-defined] new connections are the edges the previous graph did not have, cross-source flagged', () => {
  const without = items.filter((i) => !/^How to dry filament/.test(i.title))
  const before = buildGraph(without, { identityOf, canonicalOf })
  const fresh = newConnections(before, graph)
  assert.ok(fresh.length > 0)
  assert.ok(fresh.every((e) => !before.edges.some((b) => b.type === e.type && b.src === e.src && b.dst === e.dst)))
  assert.ok(fresh.some((e) => e.crossSource), 'the new guide connects to another source')
  assert.deepEqual(newConnections(graph, graph), [], 'nothing is new twice')
})

test('[vision:kg-golden-pairs] hand-labelled pairs: every positive found, no negative suggested', () => {
  const score = goldenScore(graph, resolveGolden(items), { k: 5 })
  assert.equal(score.hitRate, 1, `misses: ${score.misses.join('; ')}`)
  assert.equal(score.falsePositiveRate, 0, `false positives: ${score.falsePositives.join('; ')}`)
})

test('related() explains itself: the contributions add up to the score, each one readable', () => {
  const caddy = byTitle('makerworld', /^Hex Bit Caddy$/)
  const [top] = related(graph, caddy)
  const sum = top.contributions.reduce((s, c) => s + c.part, 0)
  assert.ok(Math.abs(sum - top.score) < 1e-3)
  for (const c of top.contributions) assert.ok(explain(c).length > 5, explain(c))
  assert.match(explain({ type: 'similar_to', evidence: ['term:filament', 'term:drying'] }), /filament, drying/)
  assert.equal(explain({ type: 'same_as', evidence: ['identity:x'] }), 'Dasselbe, aus zwei Quellen')
})

test('[vision:mw-user-related-as-edges] the human\'s own connections are edges that outrank everything', () => {
  const a = items.find((i) => i.id === 'makerworld:9000001')
  const withUser = items.map((i) => (i.id === a.id
    ? { ...i, user: { related: [{ modelId: '9000004', relation: 'goes-with', note: 'same drawer' }], links: [{ url: 'https://youtu.be/vidCCCCCCCC', kind: 'video' }] } }
    : i))
  const g = buildGraph(withUser, { identityOf, canonicalOf })
  const user = g.edges.filter((e) => e.type === 'user')
  assert.deepEqual(user.map((e) => [e.src, e.dst, e.directed, e.source]), [
    ['makerworld:9000001', 'makerworld:9000004', true, 'user'],
    ['makerworld:9000001', 'youtube:vidCCCCCCCC', true, 'user'],
  ])
  assert.ok(user[0].evidence.includes('relation:goes-with'))
  const top = related(g, 'makerworld:9000001')[0]
  assert.ok(top.contributions.some((c) => c.type === 'user'), 'a human link is the strongest evidence there is')
})

test('[vision:obt-url-path-entities] organisations come from URL paths, no NLP', () => {
  assert.equal(orgOf('https://github.com/SynthOrg/klipper-macros'), 'github:synthorg')
  assert.equal(orgOf('https://huggingface.co/synthlab/whisper-tiny-de'), 'hf:synthlab')
  assert.equal(orgOf('https://huggingface.co/datasets/x'), null)
  assert.equal(orgOf('https://github.com/only-org'), null)
  const f = featuresOf({ source: 'youtube', kind: 'video', url: 'https://youtube.com/watch?v=x', tags: [], categories: [] })
  assert.equal(f.filter((x) => x.kind === 'domain').length, 0, 'an item collected FROM a site has no domain feature')
})

test('coverage reports how much of the collection is ever suggested, and how much across sources', () => {
  const c = coverage(graph)
  assert.ok(c.catalogCoverage > 0.3, JSON.stringify(c))
  assert.ok(c.crossSourceShare > 0.1, JSON.stringify(c))
})

test('portable out of Stashling: JSON-LD with typed, evidenced relations; Markdown with wikilinks [vision:kg-portable-export]', () => {
  const ld = toJsonLd(items, graph)
  assert.equal(ld['@context']['@vocab'], 'https://schema.org/')
  const rel = ld['@graph'].filter((n) => n['@type'] === 'stash:Relation')
  assert.equal(rel.length, graph.edges.length)
  assert.ok(rel.every((r) => Array.isArray(r['stash:evidence']) && r['stash:evidence'].length))
  assert.ok(ld['@graph'].some((n) => n['@type'] === '3DModel'))
  const md = toMarkdown(items, graph, { relatedOf: (id) => related(graph, id).map((r) => ({ ...r, why: explain(r.contributions[0]) })) })
  const names = new Set(md.map((m) => m.name.replace(/\.md$/, '')))
  assert.equal(names.size, items.length, 'note names are unique')
  for (const m of md) for (const [, target] of m.body.matchAll(/\[\[([^\]]+)\]\]/g)) assert.ok(names.has(target), `dangling link ${target}`)
})

test('adjacency is never serialised', () => {
  adjacency(graph)
  assert.ok(!('_adj' in JSON.parse(JSON.stringify(graph))))
})

// ── review findings ─────────────────────────────────────────────────────────────────────────

test('[vision:kg-empty-beats-fabricated] a shared footer is boilerplate whatever whitespace surrounds it', () => {
  const footer = 'Free newsletter for fifty euros, subscribe to the newsletter today'
  const mk = (id, title, summary) => createItem({ source: 'openbrowsertabs', sourceId: id, kind: 'link', title, summary,
    url: `https://${id}.example/`, lists: [] })
  for (const [sa, sb] of [[`${footer}\n`, `${footer}\n`], [` ${footer}`, `${footer}  `]]) {
    const g = buildGraph([mk('a', 'quantum chromodynamics lattice', sa), mk('b', 'sourdough starter hydration', sb)])
    assert.deepEqual(g.edges.filter((e) => ['similar_to', 'shares_topic'].includes(e.type)), [], JSON.stringify(sa))
  }
})

test('[vision:obt-url-path-entities] a site section is not an organisation', () => {
  for (const url of ['https://github.com/topics/llm', 'https://github.com/marketplace/actions/checkout', 'https://github.com/orgs/synthorg/repositories',
    'https://github.com/sponsors/synthdev', 'https://github.com/collections/machine-learning', 'https://github.com/Features/actions',
    'https://huggingface.co/collections/synthlab/x', 'https://huggingface.co/organizations/synthlab/share', 'https://huggingface.co/posts/synthdev/123',
    'https://huggingface.co/learn/nlp-course', 'https://huggingface.co/tasks/text-classification']) {
    assert.equal(orgOf(url), null, url)
  }
  assert.equal(orgOf('https://github.com/synthorg/klipper-macros'), 'github:synthorg', 'real organisations still are')
  const mk = (id, url, title) => createItem({ source: 'openbrowsertabs', sourceId: id, kind: 'link', title, url, lists: [] })
  const g = buildGraph([mk('a', 'https://github.com/topics/llm', 'llm topic'), mk('b', 'https://github.com/topics/rust', 'rust topic')])
  assert.equal(g.edges.filter((e) => e.type === 'same_org').length, 0)
})

test('[vision:kg-edge-provenance] a similar_to edge names only the terms its score was made of', () => {
  // "printer" is on 4 of 10 items: above maxDf, so it does not count — and must not be named.
  const mk = (i, title) => createItem({ source: 'openbrowsertabs', sourceId: `p${i}`, kind: 'link', title, url: `https://p${i}.example/`, lists: [] })
  const g = buildGraph([
    mk(1, 'printer printer gizmo'), mk(2, 'printer printer gizmo'), mk(3, 'printer alpha'), mk(4, 'printer bravo'),
    mk(5, 'charlie delta'), mk(6, 'echo foxtrot'), mk(7, 'golf hotel'), mk(8, 'india juliet'), mk(9, 'kilo lima'), mk(10, 'mike november'),
  ])
  const e = g.edges.find((x) => x.type === 'similar_to' && x.src === 'openbrowsertabs:p1' && x.dst === 'openbrowsertabs:p2')
  assert.ok(e, 'the pair is similar through "gizmo"')
  assert.deepEqual(e.evidence, ['term:gizmo'])
})

test('[vision:kg-portable-export] note names stay unique when titles match and ids share a long prefix', () => {
  const mk = (sourceId) => createItem({ source: 'kleinanzeigen', sourceId, kind: 'listing', title: 'Synthetik Regal',
    url: `https://www.kleinanzeigen.de/s-anzeige/synthetik-regal/${sourceId}`, lists: ['watchlist'] })
  const two = [mk('2912345678'), mk('2912345679')]
  const md = toMarkdown(two, buildGraph(two), { relatedOf: (id) => [{ id: id === two[0].id ? two[1].id : two[0].id, why: 'x' }] })
  assert.notEqual(md[0].name, md[1].name)
  // Each note links to the OTHER one, by the name that note was written under.
  assert.ok(md[0].body.includes(`[[${md[1].name.replace(/\.md$/, '')}]]`))
  assert.ok(md[1].body.includes(`[[${md[0].name.replace(/\.md$/, '')}]]`))
  // Case-insensitive file systems (Windows, macOS) would make these one file.
  const cased = ['abcdEFGH1', 'ABCDefgh2'].map((sourceId) => createItem({ source: 'youtube', sourceId, kind: 'video', title: 'Same', url: `https://youtube.com/watch?v=${sourceId}`, lists: [] }))
  const names = toMarkdown(cased, buildGraph(cased)).map((m) => m.name.toLowerCase())
  assert.equal(new Set(names).size, 2, names.join(' | '))
})

test('[vision:mw-user-related-as-edges] one human connection is one edge, however often it is said', () => {
  const mk = (id, user) => ({ ...createItem({ source: 'makerworld', sourceId: id, kind: 'model', title: `Synthetik Teil ${id}`,
    url: `https://makerworld.com/en/models/${id}`, lists: ['likes'] }), user })
  const one = mk('1', { related: [{ modelId: '2', relation: 'goes-with' }] })
  const g = buildGraph([
    one,
    mk('2', { related: [{ modelId: '1', relation: 'goes-with' }] }),
    mk('3', { related: [{ modelId: '1' }], links: [{ url: one.canonicalUrl, kind: 'model' }] }),
  ])
  const user = g.edges.filter((e) => e.type === 'user')
  assert.equal(user.length, 2, JSON.stringify(user))
  const r = related(g, 'makerworld:1')
  for (const x of r) {
    assert.equal(x.contributions.filter((c) => c.type === 'user').length, 1, x.id)
    assert.ok(x.score <= 1, `${x.id}: a mutual or repeated assertion still counts once (${x.score})`)
  }
  const mutual = user.find((e) => [e.src, e.dst].sort().join() === 'makerworld:1,makerworld:2')
  assert.equal(mutual.directed, false, 'both ends said so: the edge has no direction')
  const both = user.find((e) => e.src === 'makerworld:3')
  assert.deepEqual(both.evidence, ['relation:related', 'link:model'], 'what each assertion said is kept')
})

test('a golden pair must use the real shape, or it silently scores as a negative', () => {
  const ok = { a: ['youtube', /^Bench Vise From Scratch$/], b: ['openbrowsertabs', /^Bench Vise From Scratch$/], related: true, why: 'x' }
  assert.equal(resolveGolden(items, [ok]).length, 1)
  assert.throws(() => resolveGolden(items, [{ ...ok, related: undefined, expect: 'related' }]), /related/)
  assert.throws(() => resolveGolden(items, [{ ...ok, related: 'true' }]), /related/)
  assert.throws(() => resolveGolden(items, [{ ...ok, a: /^Bench Vise From Scratch$/ }]), /\[source, RegExp\]/)
  assert.throws(() => resolveGolden(items, [{ ...ok, b: ['openbrowsertabs', '^Bench Vise From Scratch$'] }]), /\[source, RegExp\]/)
})

// ── what the owner judged on the real collection (bench/judged.js) ─────────────────────────────

const textEdges = (g, a, b) => g.edges.filter((e) => ['similar_to', 'shares_topic'].includes(e.type) &&
  ((e.src === a && e.dst === b) || (e.src === b && e.dst === a)))

test('[vision:kg-single-term-is-weak] one incidental word in common is not a text connection', () => {
  // A verb in passing (German and English) and a noun used in two senses, each sitting in one
  // item's description only: no similar_to, no shared concept.
  for (const [a, b] of [
    [byTitle('kleinanzeigen', /^Werkzeug Lochplatte/), byTitle('youtube', /^Laborchefin zeigt/)],
    [byTitle('makerworld', /^Spiral Pendant Shade$/), byTitle('youtube', /^Managed Agent Runtimes/)],
    [byTitle('kleinanzeigen', /^Actioncam SX-4/), byTitle('makerworld', /^Dumper Truck Rear Bed$/)],
  ]) assert.deepEqual(textEdges(graph, a, b), [], `${a} ↔ ${b}`)
})

test('[vision:kg-single-term-is-weak] one term both items are ABOUT connects them when it names one thing', () => {
  // An ad for a microphone and a cover for that very microphone (a name and a model word); an
  // action camera and a guard for that model (one model number, judged.js (18)).
  for (const [a, b] of [[byTitle('kleinanzeigen', /^Synthrode Mic Mini Funkmikrofon/), byTitle('makerworld', /^Synthrode Mic Mini 2 Magnetic Cover$/)],
    [byTitle('kleinanzeigen', /^Vexo K90 Actioncam/), byTitle('makerworld', /^K90 Lens Guard$/)]]) assert.ok(textEdges(graph, a, b).length > 0, `${a} ↔ ${b}`)
  // The grinder is tagged with what it is for; the video says it in its title. Graph 1.3 and 1.4
  // joined them on that one common word; graph 1.5 gives such a pair up (bench GIVEN_UP), because
  // one common word both items name is as often two senses as one subject. With the specificity
  // rule off, they are joined again.
  const grinder = byTitle('makerworld', /^Purge Waste Grinder$/)
  const video = byTitle('youtube', /^Recycle Old Boxes/)
  assert.deepEqual(textEdges(graph, grinder, video), [])
  const e = textEdges(buildGraph(items, { identityOf, canonicalOf, singleTermSpecific: false }), grinder, video)
  assert.ok(e.length > 0 && e.every((x) => x.evidence.some((ev) => /recycle/.test(ev))), JSON.stringify(e))
})

test('[vision:kg-single-term-is-weak] everyday verbs and function words never become concepts', () => {
  const mk = (id, title) => createItem({ source: 'youtube', sourceId: id, kind: 'video', title, url: `https://youtube.com/watch?v=${id}`, lists: [] })
  const g = buildGraph([mk('a', 'Opa zeigt seinen Garten'), mk('b', 'Laborchefin zeigt Sprachmodelle'),
    mk('c', 'She finally managed it'), mk('d', 'Managed made simple this month')])
  assert.deepEqual(g.edges.filter((e) => ['similar_to', 'shares_topic'].includes(e.type)), [])
})

test('[vision:kg-creator-boilerplate] a designer\'s repeated footer is not a topic between their models', () => {
  // same_creator already says these share an author; their licence footer must not say it again
  // as "similar text" or a shared concept.
  const vase = byTitle('makerworld', /^Twisted Ribbon Vase$/)
  for (const other of [byTitle('makerworld', /^Desk Tray With Pen Slot$/), byTitle('makerworld', /^Wall Hook Trio$/), byTitle('makerworld', /^Cable Clip Mini$/)]) {
    assert.deepEqual(textEdges(graph, vase, other), [], other)
  }
  assert.ok(graph.edges.some((e) => e.type === 'same_creator' && [e.src, e.dst].includes(vase)), 'the shared author is still said')
})

test('[vision:kg-creator-boilerplate] a term in a creator\'s titles stays: only the repeated description is boilerplate', () => {
  // A designer who makes only lamps has "lamp" in every title; that is what the models are, and
  // it must still relate them to another designer's lamp.
  const mk = (id, by, title, summary) => createItem({ source: 'makerworld', sourceId: id, kind: 'model', title, summary,
    url: `https://makerworld.com/en/models/${id}`, byline: { id: by, name: by }, lists: ['likes'] })
  const foot = 'Lamp kits and commercial licence on my shop page.'
  const g = buildGraph([mk('1', 'lumo', 'Lamp Shade Wave', `Wavy shade. ${foot}`), mk('2', 'lumo', 'Lamp Base Round', `Heavy base. ${foot}`),
    mk('3', 'lumo', 'Lamp Arm Joint', `Arm joint. ${foot}`), mk('4', 'other', 'Desk Lamp Hinge', 'A hinge for an arm.'),
    // Unrelated models, so "lamp" on 4 items is neither above maxDf nor MakerWorld's boilerplate.
    ...['quartz sundial', 'velvet hammock', 'cobalt kayak', 'saffron grater', 'granite mortar', 'walnut ukulele', 'tundra lichen',
      'neon axolotl', 'opal teapot', 'maple sled'].map((t, i) => mk(`f${i}`, `f${i}`, t, ''))], { singleTermSpecific: false })
  // (The creator rule alone: graph 1.5's specificity rule, off here, asks more of one common word.)
  assert.ok(textEdges(g, 'makerworld:1', 'makerworld:4').length > 0, 'lamp still relates two designers\' lamps')
  assert.ok(textEdges(g, 'makerworld:1', 'makerworld:2').every((e) => e.evidence.every((ev) => !/commercial|licence|shop/.test(ev))))
})
