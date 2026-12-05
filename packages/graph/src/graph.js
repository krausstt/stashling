/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The knowledge graph: every item in the collection, the features it is made of, and typed,
 * explained connections between items of ANY source.
 *
 * DERIVED, NOT STORED. `buildGraph` is a pure function of the items. Its output is a projection —
 * the contract's rule that scores are computed on read, never persisted as truth, because they
 * depend on the cohort — and a host may cache it as a sidecar stamped with the export generation
 * and GRAPH_VERSION, so a stale cache is recognisable. The only connections that are TRUTH are
 * the ones the human asserted (`user` edges), and those come from the human-owned user zone.
 *
 * TYPED, NOT ONE SCORE. openbrowsertabs' real-data check found two items linked only because both
 * were from one company — one an agent framework, one a speech model. So "same organisation",
 * "same site", "same creator", "same topic", "similar text", "the same thing" and "you said so"
 * are separate edge types with separate weights, and every edge carries the evidence that made
 * it: the shared terms, the shared tags, the creator, the identity. `related()` fuses them on
 * read and returns the contributions — the explanation IS the score, decomposed.
 *
 * EMPTY BEATS FABRICATED. Below threshold there is no edge. A collection of unrelated things has
 * no similarity edges at all, and the UI shows nothing rather than a weak "related".
 *
 * DOMAIN-BLIND. Nothing here branches on `item.source` or reads `ext`. The graph reads facets
 * (title, summary, tags, categories, byline, lists, url) — the zone every connector fills the
 * same way — and the user zone, for what the human asserted. A fifth connector gets a graph for
 * free.
 *
 * BOUNDED. Each item nominates its top K edges per derived type and an edge survives if either
 * end nominates it, so a type holds at most K·N edges (one node's degree can exceed K). Features
 * carried by more than `maxFeatureDegree` items are not used: a tag on 400 items connects
 * everything and therefore says nothing.
 */

import { tfidf, textOf, boilerplateOf, sourceBoilerplateTerms, creatorBoilerplateTerms, sharedTerms, topTerms, foldTerm,
  relateTokens, termKey, isMeasureTerm, isModelTerm, nameEvidence, camelForms, joinSplitNames, titleBigrams, MEDIUM_TERMS, TIER_TERMS } from './text.js'

// 1.1.0: one user edge per pair (undirected when both ends assert it), similar_to evidence
// names only scored terms, emerging[].before is null when unknown.
// 1.2.0: terms are related singular (termKey) and without WEAK_TERMS; concepts come only from
// an item's title and tags; a creator's repeated description terms are not text; a similar_to
// edge on one term needs that term in both titles/tags. Edges and evidence change, so a cached
// 1.1.0 sidecar is stale.
// 1.3.0: measures ("512gb", "20x30") are never concepts and never relate on their own; listing
// condition words ("ovp", "etikett") are weak; communities carry `terms` (what the theme's
// members share), a phrase-true `label`, `shown` (the members that carry the terms, best first)
// and `coherent`. Concepts, edges and communities change, so a 1.2.0 sidecar is stale.
// 1.4.0: accents fold (å→a); 4k/5g/3ds are names, not measures; a CROSS-SOURCE text or concept
// connection needs a shared word that is the subject of one of the two items (its title head),
// is not a format word (MEDIUM_TERMS) and, alone, not a word mostly used in passing (genericness);
// communities ignore weak pairs, count a creator only with a shared word, release members that
// neither carry the theme nor are held by it, and merge two halves of one theme. The sidecar's
// shape is unchanged; edges and communities change, so a 1.3.0 sidecar is stale.
// 1.5.0: ONE shared subject word connects across sources (and between two bare headlines) only
// when it is specific — a model name (letters and digits) or a name written as one — or has one
// sense in the collection, or a second word corroborates it; two words both items name always do.
// "MiRa"/"MiRA" spelt differently are two words; tier words (Pro, Max, Mini) never stand alone.
// Bridges: one per discovery word, and corner size counts up to 8 members. Edges, communities
// and bridges change, so a 1.4.0 sidecar is stale.
// 1.5.1: a tier word counts in a phrase both titles write ("Feeder Lite"); a name a title writes
// split ("Vexa 360") is joined where the collection writes it as one word; two bare headlines need
// more than an everyday phrase ("billion dollar", "changes everything"): a name or model, the
// same creator, or a phrase with one sense; format and tier words never count as a word's sense.
// Edges and communities change, so a 1.5.0 sidecar is stale.
export const GRAPH_VERSION = '1.5.3'

/** Fusion weights for `related()`. Per-type, because the types do not mean the same thing. */
export const DEFAULT_WEIGHTS = Object.freeze({
  user: 1.0,          // the human said so
  same_as: 1.0,       // the same thing, reached from two sources
  similar_to: 0.6,    // the text says much the same
  shares_topic: 0.5,  // rare tags, categories or concepts in common
  same_creator: 0.4,  // same channel, designer, seller
  same_org: 0.25,     // same GitHub/Hugging Face organisation — weak, by openbrowsertabs' evidence
  same_domain: 0.1,   // same website — weakest
})

export const DEFAULTS = Object.freeze({
  similarMin: 0.12,
  perNodeK: 8,
  conceptsPerItem: 5,
  maxDfFraction: 0.3,
  // Absolute cap as well: pairs per term grow with df², so one term on 1,500 items is a million
  // pair updates — and a term that common relates nothing anyway.
  maxTermDegree: 150,
  maxFeatureDegree: 60,
  // A word is GENERIC when it is in this many times more items' text than items name themselves
  // by it (title or tags): "project", "guide", "edge" are said in passing far more often than
  // anything is called that. One generic word never connects two items on its own; across sources
  // a concept connection made only of generic words is dropped. Owner's collection (graph 1.4):
  // bad single words sat at 2.5–12, good ones at 1.0–1.7. 0 turns the rule off.
  genericRatio: 2.5,
  // A cross-source text or concept connection needs a shared word in the title HEAD of one of the
  // two items (headTerms): what the item is, not where it comes from. false turns it off.
  crossSourceHead: true,
  // A cross-source connection made only of concepts needs one of them NAMED by both items: in the
  // title or as a one-word tag. A word an item carries only inside a compound tag ("board game",
  // "strategy game") is a category it belongs to, not its subject; on the owner's collection that
  // joined a chess set to a game-theory video. false turns it off.
  crossSourceNamed: true,
  // Where a connection that rests on ONE subject word needs that word to be SPECIFIC — a model
  // name (letters and digits: k90, z50) or a name (written capitalised where capitals carry
  // information: nameEvidence) — or a second shared word to corroborate it. 'bare' (graph 1.5):
  // across sources, and within a source between items that carry nothing but a title (videos:
  // headline words such as "solved" or "impossible" joined unrelated videos into themes); 'all'
  // within a source everywhere (measured and rejected: on the bench corpus it cut catalog
  // coverage 0.85 → 0.57, one-word links between described, tagged models are mostly right);
  // 'cross' only across sources; false off. Owner's collection (graph 1.5): a seeded sample of 30
  // cross-source pairs was 17 wrong in 1.4, almost all on one common noun in two senses.
  singleTermSpecific: 'bare',
  // A name (nameEvidence): written capitalised at least `nameMin` times, in at least `nameShare` of
  // its informative occurrences, and named more than mentioned (genericness below `nameGeneric`:
  // "USB", "Bluetooth", "Introducing" are capitalised and said in passing).
  nameMin: 3,
  nameShare: 0.75,
  nameGeneric: 1.5,
  // One common word may still connect two items when it has one sense in the collection: the
  // items that name it name another word in common this often (sense coherence). 0 turns it off.
  senseCoherence: 0.3,
  // Whether sense coherence also lets one word connect ACROSS sources. It is a property of the
  // word, not of the pair: a word's main sense carries its minority senses along (on the owner's
  // collection: a computer and a rapper of the same name, a flower model and a video on flower
  // pots, a car's CD player and a music player). false (graph 1.5): across sources one word must
  // be a name or a model, or be corroborated by a second word in the pair itself; within a source
  // (two bare headlines) sense coherence still counts.
  senseAcross: false,
  // Or when a second shared word corroborates it that ONE of the two names (title or tags) and the
  // other at least says, and that is neither generic nor a format, tier or measure word: a
  // recycling video and a shredder model that says "recycle" in its tags and the video's other
  // word in its description. false: only words both name corroborate.
  corroborateNamedOnce: true,
  // Two bare headlines (one source, nothing but a title each) that share a phrase of everyday words
  // ("billion dollar", "changes everything", "operating system") share a headline habit, not a
  // subject (graph 1.5.1: on the owner's collection such phrases still gathered five or six video
  // themes). Then the phrase needs a name or a model among its words, the same creator, or one
  // sense: the headlines that name one of its words share another word besides the phrase.
  // false: two words both name always corroborate, as in 1.5.0.
  headlinePhrase: true,
  // A name a title writes split ("Vexa 360") is related as the one word the collection writes
  // elsewhere ("Vexa360"): joinSplitNames. false turns it off.
  joinSplitNames: true,
})

/** Category values that classify nothing. */
const EMPTY_CATEGORIES = new Set(['other', 'untagged', 'verschiedenes', 'misc', 'unknown', ''])

const norm = (s) => foldTerm(String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' '))

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./i, '').toLowerCase() } catch { return null }
}

/**
 * First path segments that are the site's own sections, not an account. github.com/topics/llm is
 * not an organisation called "topics", and two topic links sharing it would get a false
 * "same organisation" — so these are never one. A missed organisation costs an edge; a fake one
 * costs a false explanation.
 */
const GITHUB_SECTIONS = new Set(['topics', 'marketplace', 'orgs', 'sponsors', 'collections', 'features', 'apps', 'settings',
  'explore', 'trending', 'enterprise', 'about', 'pricing', 'login', 'search', 'notifications', 'issues', 'pulls',
  'organizations', 'users', 'site', 'security', 'customer-stories', 'readme', 'events'])
const HF_SECTIONS = new Set(['datasets', 'spaces', 'docs', 'blog', 'models', 'papers', 'collections', 'organizations',
  'settings', 'learn', 'tasks', 'join', 'login', 'pricing', 'search', 'posts'])

/** openbrowsertabs' url-path entities: github.com/<org>/<repo> and huggingface.co/<org>/<model>. */
export function orgOf(url) {
  let u
  try { u = new URL(url) } catch { return null }
  const host = u.hostname.replace(/^www\./i, '').toLowerCase()
  const [org, name] = u.pathname.split('/').filter(Boolean)
  if (!org || !name) return null
  const k = org.toLowerCase()
  if (host === 'github.com' && !GITHUB_SECTIONS.has(k)) return `github:${k}`
  if (host === 'huggingface.co' && !HF_SECTIONS.has(k)) return `hf:${k}`
  return null
}

/** The creator an item's same_creator feature is keyed by, or null. */
function creatorKey(item) {
  const by = item.byline ?? {}
  if (by.id) return `${item.source}:${by.id}`
  if (by.name) return `${item.source}:~${norm(by.name)}`
  return null
}

/**
 * The terms an item says it IS: those in its title and tags. On the real collection every wrong
 * bridge the owner flagged shared a word that sat in passing in one item's description ("Das
 * Foto zeigt...", "I managed to...", "Pickup in..."), while every right one carried the shared
 * term where the item names itself. A rare word in a long description is the most likely kind of
 * term to be a top TF-IDF weight and the least likely to be the subject.
 */
function salientTerms(item) {
  return new Set(relateTokens([item.title ?? '', ...(item.tags ?? [])].join(' ')))
}

/**
 * The words of a title's HEAD: what comes before the first separator (" - ", " | ", ":", "(",
 * "[", " / "), a leading bracket group ("[4K]", "(Neu)") skipped. Titles say what a thing is first
 * and where it comes from, who made it or what format it is in after the separator: "Party Game
 * Box (from the Streaming Film)", "DOCUMENTARY TITLE: Official Service Documentary". On the owner's
 * collection the wrong film bridge shared two words, both after the separator in both titles.
 * A title with no words before its separator counts whole.
 */
export function headTerms(title) {
  const t = String(title ?? '').replace(/^\s*[[(][^\])]*[\])]\s*/, '')
  const m = /\s[-–—|]\s|[:([|]|\s\/\s/.exec(t)
  const head = relateTokens(m ? t.slice(0, m.index) : t)
  return new Set(head.length ? head : relateTokens(t))
}

/**
 * The feature nodes an item is made of. Each is `{ id, kind, label }`.
 *
 * Domain is a feature only for LINKS. Every YouTube item lives on youtube.com and every ad on
 * kleinanzeigen.de, so for an item collected from a site its domain is its source, which says
 * nothing; for a saved link, the site it points to is real information.
 */
export function featuresOf(item, concepts = []) {
  const out = new Map()
  const add = (id, kind, label) => { if (!out.has(id)) out.set(id, { id, kind, label }) }
  for (const t of item.tags ?? []) {
    const k = norm(t)
    if (k && k !== 'untagged') add(`tag:${k}`, 'tag', t)
  }
  for (const c of item.categories ?? []) {
    const k = norm(c)
    if (!EMPTY_CATEGORIES.has(k)) add(`category:${k}`, 'category', c)
  }
  for (const c of concepts) add(`concept:${c}`, 'concept', c)
  const by = item.byline ?? {}
  const ck = creatorKey(item)
  if (ck) add(`creator:${ck}`, 'creator', by.id ? (by.name || by.handle || by.id) : by.name)
  const url = item.canonicalUrl || item.url
  const org = orgOf(url)
  if (org) add(`org:${org}`, 'org', org.split(':')[1])
  if (item.kind === 'link') {
    const h = hostOf(url)
    if (h) add(`domain:${h}`, 'domain', h)
  }
  return [...out.values()]
}

/**
 * Words an item's own address puts into its text: the organisation and the host. "bigco/agents"
 * and "bigco/speech" share the word "bigco", and as TEXT that became a shared topic — the very
 * false positive openbrowsertabs documented (an agent framework and a speech model linked
 * because both were one company's). Organisation and site are their own weak edge types; they
 * must not be counted a second time as content.
 */
function structuralTerms(item) {
  const url = item.canonicalUrl || item.url
  const words = []
  const org = orgOf(url)
  if (org) words.push(org.split(':')[1])
  const h = hostOf(url)
  if (h) words.push(...h.split('.'))
  return relateTokens(words.join(' '))
}

const FEATURE_EDGE = { tag: 'shares_topic', category: 'shares_topic', concept: 'shares_topic', creator: 'same_creator', org: 'same_org', domain: 'same_domain' }

const pairKey = (a, b) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`)
const r4 = (x) => Math.round(x * 1e4) / 1e4

/**
 * Keep an undirected edge if it is in the top `k` of EITHER endpoint. Bounded growth (≤ k·n per
 * type) without the asymmetry of plain top-k, which silently drops real edges: the cloud batch in
 * openbrowsertabs had exactly that bug and fixed it the same way.
 */
function topKPerNode(edges, k) {
  const byNode = new Map()
  for (const e of edges) {
    for (const n of [e.src, e.dst]) {
      if (!byNode.has(n)) byNode.set(n, [])
      byNode.get(n).push(e)
    }
  }
  const keep = new Set()
  for (const list of byNode.values()) {
    list.sort((a, b) => b.weight - a.weight || (a.src + a.dst < b.src + b.dst ? -1 : 1))
    for (const e of list.slice(0, k)) keep.add(e)
  }
  return edges.filter((e) => keep.has(e))
}

/**
 * The human's own connections, from the user zone: MakerWorld's `related` vocabulary
 * ({modelId|id, relation, note}) and `links` ({url, kind, label}). These are assertions, not
 * scores — weight 1, source 'user', directed, and they outrank everything in `related()`.
 *
 * One pair, one edge: a connection said twice (both items list each other, or one item names the
 * other in `related` AND `links`) is still one connection, so `related()` must not count it twice.
 * What each assertion said is kept as evidence; when both ends said it, it has no direction.
 */
function userEdges(items, byId, byIdentity, canonicalOf) {
  const byPair = new Map()
  const add = (e) => {
    const key = pairKey(e.src, e.dst)
    const cur = byPair.get(key)
    if (!cur) { byPair.set(key, e); return }
    for (const ev of e.evidence) if (!cur.evidence.includes(ev)) cur.evidence.push(ev)
    if (cur.directed && cur.src !== e.src) {
      // Undirected edges are canonical (src < dst), like every derived edge.
      const [src, dst] = key.split('\u0000')
      Object.assign(cur, { directed: false, src, dst })
    }
  }
  for (const it of items) {
    const u = it.user ?? {}
    for (const r of Array.isArray(u.related) ? u.related : []) {
      const raw = r?.id ?? r?.modelId
      if (raw === undefined || raw === null || raw === '') continue
      const target = String(raw).includes(':') ? String(raw) : `${it.source}:${raw}`
      if (!byId.has(target) || target === it.id) continue
      add({ src: it.id, dst: target, type: 'user', weight: 1, directed: true, source: 'user',
        evidence: [r.relation ? `relation:${r.relation}` : 'relation:related', ...(r.note ? [`note:${String(r.note).slice(0, 80)}`] : [])] })
    }
    for (const l of Array.isArray(u.links) ? u.links : []) {
      if (!l?.url) continue
      const key = canonicalOf(l.url)
      const targets = byIdentity.get(key) ?? []
      for (const target of targets) {
        if (target === it.id) continue
        add({ src: it.id, dst: target, type: 'user', weight: 1, directed: true, source: 'user',
          evidence: [`link:${l.kind ?? 'other'}`, ...(l.label ? [`label:${String(l.label).slice(0, 80)}`] : [])] })
      }
    }
  }
  return [...byPair.values()]
}

/**
 * Build the graph.
 *
 * @param {object[]} items  Items (interchange records), any sources
 * @param {object} [opts]
 * @param {(item) => string} [opts.identityOf]  what makes two items the SAME thing; defaults to
 *   canonicalUrl. A host with the connector registry passes `canonicalFor(item.url)` so links into
 *   collected sites resolve to the owning connector's identity.
 * @param {(url: string) => string} [opts.canonicalOf]  the same, for a bare URL (user links)
 * @param {number} [opts.generation]  the export generation this graph was derived from
 * @returns {{version, generation, nodes, features, edges, stats}}
 */
export function buildGraph(items, opts = {}) {
  const o = { ...DEFAULTS, ...opts }
  const identityOf = o.identityOf ?? ((it) => it.canonicalUrl || it.url || it.id)
  const canonicalOf = o.canonicalOf ?? ((url) => url)
  const sorted = [...items].filter((i) => i?.id).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const byId = new Map(sorted.map((i) => [i.id, i]))
  const n = sorted.length

  // ── identity ──────────────────────────────────────────────────────────────────────────────
  const byIdentity = new Map()
  for (const it of sorted) {
    const k = identityOf(it)
    if (!k) continue
    if (!byIdentity.has(k)) byIdentity.set(k, [])
    byIdentity.get(k).push(it.id)
  }
  const sameAs = []
  const samePair = new Set()
  for (const [key, ids] of byIdentity) {
    if (ids.length < 2) continue
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        samePair.add(pairKey(ids[i], ids[j]))
        sameAs.push({ src: ids[i], dst: ids[j], type: 'same_as', weight: 1, directed: false, source: 'rules', evidence: [`identity:${key}`] })
      }
    }
  }

  // ── text ──────────────────────────────────────────────────────────────────────────────────
  // The items as text sees them: a name written split in a title joined (joinSplitNames). Nodes
  // keep the titles as written.
  const texts = o.joinSplitNames ? joinSplitNames(sorted) : sorted
  const boilerplate = boilerplateOf(texts)
  const sourceTerms = new Map([...sourceBoilerplateTerms(texts)].map(([s, terms]) => [s, [...terms].map(termKey)]))
  const creatorTerms = creatorBoilerplateTerms(texts, creatorKey)
  const salient = new Map(texts.map((it) => [it.id, salientTerms(it)]))
  const { vectors, df } = tfidf(texts.map((it) => {
    const own = salient.get(it.id)
    return {
      id: it.id,
      text: textOf(it, { boilerplate }),
      ignore: new Set([...(sourceTerms.get(it.source) ?? []), ...structuralTerms(it),
        // A creator's footer word is dropped from this item unless the item names itself by it.
        ...[...(creatorTerms.get(creatorKey(it)) ?? [])].filter((t) => !own.has(t))]),
    }
  }), { tokenizer: relateTokens })
  const maxDf = Math.max(2, Math.min(Math.floor(o.maxDfFraction * n), o.maxTermDegree))
  const usable = (t) => { const d = df.get(t); return d >= 2 && d <= maxDf }
  // Genericness (DEFAULTS.genericRatio): items whose text has the word, over items named by it.
  const sdf = new Map()
  for (const s of salient.values()) for (const t of s) sdf.set(t, (sdf.get(t) ?? 0) + 1)
  const generic = (t) => o.genericRatio > 0 && ((df.get(t) ?? 0) + 1) / ((sdf.get(t) ?? 0) + 1) >= o.genericRatio
  const sourceOf = new Map(sorted.map((it) => [it.id, it.source]))
  const heads = new Map(texts.map((it) => [it.id, headTerms(it.title)]))
  const named = new Map(texts.map((it) => [it.id, new Set([...relateTokens(it.title ?? ''),
    ...(it.tags ?? []).map((t) => relateTokens(t)).filter((w) => w.length === 1).flat()])]))
  /**
   * May these shared words connect two items of DIFFERENT sources? Format words do not count
   * (MEDIUM_TERMS), and one of the rest must be the subject of either item (its title head).
   * Within one source the old rules stand: a channel's or a seller's own words are its context.
   */
  const crossOk = (a, b, words) => {
    if (sourceOf.get(a) === sourceOf.get(b)) return true
    const subj = words.filter((t) => !MEDIUM_TERMS.has(t))
    if (!subj.length) return false
    return !o.crossSourceHead || subj.some((t) => heads.get(a).has(t) || heads.get(b).has(t))
  }
  /**
   * When ONE shared term may connect two items on its own: both name themselves by it (title or
   * tags). "gizmo" in two titles is a subject; "pickup" in two descriptions (collection vs. truck)
   * is a coincidence. Requiring a tag on one side as well was measured and rejected: it removed
   * "life" in two headlines, but also a golden positive (a filament clip and a filament-drying
   * guide, one shared title word) and 4.5 points of real items with any connection.
   */
  const oneTermOk = (t, a, b) => !isMeasureTerm(t) && !generic(t) && salient.get(a).has(t) && salient.get(b).has(t)
  // Specificity (DEFAULTS.singleTermSpecific). A name is written as one (nameEvidence) and named
  // more than mentioned; a model name carries digits.
  const names = nameEvidence(texts)
  const ratio = (t) => ((df.get(t) ?? 0) + 1) / ((sdf.get(t) ?? 0) + 1)
  const isName = (t) => {
    const e = names.get(t)
    return !!e && e.cap >= o.nameMin && e.cap >= o.nameShare * (e.cap + e.low) && ratio(t) < o.nameGeneric
  }
  const specific = (t) => isModelTerm(t) || isName(t)
  // An everyday word: written lower case mid-sentence where capitals carry information, at least
  // as often as capitalised ("billion", "beginner", "system"). A word no prose in the collection
  // uses either way is a headline's own word, a term or a name ("splatting", a person's surname).
  const everyday = (t) => { const e = names.get(t); return !!e && e.low > 0 && e.low >= e.cap }
  // "MiRa" and "MiRA": both items spell the term camelCase, differently — not one word (camelForms).
  const camel = new Map(texts.map((it) => [it.id, camelForms(it)]))
  // A tier word counts in a phrase both titles write the same way ("Feeder Lite"): TIER_TERMS.
  const bigrams = new Map(texts.map((it) => [it.id, titleBigrams(it.title)]))
  const tierPhrase = (a, b, t, words) => words.some((w) => w !== t && !TIER_TERMS.has(w)
    && [`${w} ${t}`, `${t} ${w}`].some((p) => bigrams.get(a).has(p) && bigrams.get(b).has(p)))
  const conflict = (a, b, t) => {
    const x = camel.get(a).get(t)
    const y = camel.get(b).get(t)
    return !!x && !!y && ![...x].some((f) => y.has(f))
  }
  const creatorOf = new Map(sorted.map((it) => [it.id, creatorKey(it)]))
  // An item that carries nothing but a title (no tags, no description): a headline.
  const bare = new Set(sorted.filter((it) => !(it.tags ?? []).some((t) => t && t !== 'untagged')
    && !(typeof it.summary === 'string' && it.summary.trim())).map((it) => it.id))
  const singleApplies = (a, b) => {
    const m = o.singleTermSpecific
    if (!m) return false
    if (m === 'all' || sourceOf.get(a) !== sourceOf.get(b)) return true
    return m === 'bare' && bare.has(a) && bare.has(b)
  }
  const bothName = (a, b, t) => salient.get(a).has(t) && salient.get(b).has(t)
  /**
   * Sense coherence (DEFAULTS.senseCoherence): of the pairs of items that both NAME a word (title
   * or tags), the share that name another word in common, too — across sources for a
   * cross-source link, within one for the rest. Where a word has one sense its items share their
   * context (planters: pot, drip, tray; robotic arms: servo, gripper); where it has two they do
   * not (fishing flies and a drone's flying kit; a star in a game and in the sky). On the owner's collection
   * (graph 1.5) the right common nouns sat at 0.31–0.46 across sources, the wrong ones at 0.00–0.16.
   * Within a source it is that source's pairs: "phone" has one sense among phone holders and none
   * among headlines. Across sources it no longer counts by default (DEFAULTS.senseAcross): a
   * word's main sense vouched for pairs in its minority senses.
   */
  const carriers = new Map()
  for (const it of sorted) for (const t of salient.get(it.id)) { if (!carriers.has(t)) carriers.set(t, []); carriers.get(t).push(it.id) }
  const senseMemo = new Map()
  /**
   * A format or tier word is no shared context (graph 1.5.1): three beginner tutorials on three
   * unrelated tools all say "tutorial". `besides`: words that do not count either (the phrase the
   * word is checked in), so a phrase's own two words never vouch for each other.
   * @param {string|null} within  a source: that source's pairs; null: pairs across sources
   */
  const sense = (t, within, besides = []) => {
    const key = `${within ?? ''}\u0000${t}\u0000${[...besides].sort().join(' ')}`
    if (senseMemo.has(key)) return senseMemo.get(key)
    const ids = (carriers.get(t) ?? []).filter((id) => within === null || sourceOf.get(id) === within)
    let pairs = 0
    let agree = 0
    for (let i = 0; i < ids.length; i += 1) {
      const si = salient.get(ids[i])
      for (let j = i + 1; j < ids.length; j += 1) {
        if (within === null && sourceOf.get(ids[i]) === sourceOf.get(ids[j])) continue
        pairs += 1
        const sj = salient.get(ids[j])
        for (const w of si) {
          if (w === t || !sj.has(w) || besides.includes(w) || isMeasureTerm(w) || generic(w) || MEDIUM_TERMS.has(w) || TIER_TERMS.has(w)) continue
          agree += 1
          break
        }
      }
    }
    const v = pairs ? agree / pairs : 0
    senseMemo.set(key, v)
    return v
  }
  /**
   * May these shared subject words connect a and b? Only the words both NAME (title or tags) and
   * that are not generic count. Two of them corroborate each other; ONE must be specific — a model
   * name or a name (isName) — or have one sense (sense coherence), or, within a source, come from
   * the same creator. A common noun in two titles is as often two senses as one subject.
   */
  const enough = (a, b, words) => {
    const cross = sourceOf.get(a) !== sourceOf.get(b)
    const headlines = !cross && bare.has(a) && bare.has(b)
    const sameCreator = !cross && creatorOf.get(a) !== null && creatorOf.get(a) === creatorOf.get(b)
    // A tier word only inside a phrase both titles write (tierPhrase).
    const named = words.filter((t) => !isMeasureTerm(t) && !MEDIUM_TERMS.has(t) && bothName(a, b, t)
      && (!TIER_TERMS.has(t) || tierPhrase(a, b, t, words)))
    // Two words both items NAME corroborate each other even when one of them alone is an everyday
    // word said in passing everywhere: a phrase on both sides is one subject. The owner judged
    // exactly such bridges right (WORKLOG 2026-11-06, the owner's verdicts). Between two bare
    // headlines an everyday phrase is a headline habit (DEFAULTS.headlinePhrase).
    if (named.length >= 2 && named.some((t) => !generic(t))) {
      if (!headlines || !o.headlinePhrase) return true
      // The same channel is no help here: "The Hunt for ...", "... Solved ..." are a channel's habit.
      return named.some((t) => specific(t) || !everyday(t))
        || (o.senseCoherence > 0 && named.some((t) => !generic(t) && sense(t, sourceOf.get(a), named) >= o.senseCoherence))
    }
    const units = named.filter((t) => !generic(t))
    if (!units.length) return false
    const t = units[0]
    return specific(t) || (o.senseCoherence > 0 && (!cross || o.senseAcross) && sense(t, cross ? null : sourceOf.get(a)) >= o.senseCoherence)
      // One channel's headlines share its subject ("Kestrel"), and its habits ("solved") too.
      || (sameCreator && !(headlines && o.headlinePhrase && everyday(t)))
      || (o.corroborateNamedOnce && sharedTerms(vectors.get(a), vectors.get(b), 10, usable).some((x) => x !== t
        && !isMeasureTerm(x) && !generic(x) && !TIER_TERMS.has(x) && !MEDIUM_TERMS.has(x) && !conflict(a, b, x)
        && (salient.get(a).has(x) || salient.get(b).has(x))))
  }

  /** Whether a connection on `count` shared words asks enough() at all (where singleApplies). */
  const asks = (a, b, count) => sourceOf.get(a) !== sourceOf.get(b) || count === 1
    || (o.headlinePhrase && bare.has(a) && bare.has(b))

  // Postings over discriminating terms only: a term in 30 % of the collection relates everything.
  const postings = new Map()
  for (const it of sorted) {
    for (const [t, w] of vectors.get(it.id)) {
      if (!usable(t)) continue
      if (!postings.has(t)) postings.set(t, [])
      postings.get(t).push([it.id, w])
    }
  }
  const sim = new Map()
  for (const list of postings.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const key = pairKey(list[i][0], list[j][0])
        sim.set(key, (sim.get(key) ?? 0) + list[i][1] * list[j][1])
      }
    }
  }
  let similar = []
  for (const [key, s] of sim) {
    if (s < o.similarMin || samePair.has(key)) continue
    const [a, b] = key.split('\u0000')
    const terms = sharedTerms(vectors.get(a), vectors.get(b), 5, usable).filter((t) => !conflict(a, b, t))
    // Two or more shared terms are corroboration enough wherever they sit; one is not (oneTermOk).
    // A measure is no corroboration: "512gb" beside one description word is still one word.
    const subjects = terms.filter((t) => !isMeasureTerm(t))
    if (subjects.length < 2 && !subjects.some((t) => oneTermOk(t, a, b))) continue
    const cross = sourceOf.get(a) !== sourceOf.get(b)
    // Across sources the corroboration rule is asked again without format words.
    const subj = cross ? subjects.filter((t) => !MEDIUM_TERMS.has(t)) : subjects
    if (cross) {
      if (subj.length < 2 && !subj.some((t) => oneTermOk(t, a, b))) continue
      if (!crossOk(a, b, subj)) continue
    }
    // Across sources every connection asks enough(); within one, a connection on one word, and
    // every connection between two bare headlines (DEFAULTS.headlinePhrase).
    if (singleApplies(a, b) && asks(a, b, subj.length) && !enough(a, b, subj)) continue
    similar.push({ src: a, dst: b, type: 'similar_to', weight: r4(s), directed: false, source: 'rules',
      evidence: terms.map((t) => `term:${t}`) })
  }
  similar = topKPerNode(similar, o.perNodeK)

  // ── features ──────────────────────────────────────────────────────────────────────────────
  const conceptsById = new Map()
  for (const it of sorted) {
    // Concepts are what an item is about, so only its title and tag terms qualify (salientTerms).
    // A concept on two items is an RA weight of 0.5 — as strong as a tag only they carry — and
    // every wrong bridge on the real collection was exactly that, from a description word.
    const own = salient.get(it.id)
    // A measure says how big, not what (isMeasureTerm).
    conceptsById.set(it.id, topTerms(new Map([...vectors.get(it.id)].filter(([t]) => usable(t) && own.has(t) && !isMeasureTerm(t))), o.conceptsPerItem))
  }
  const featureMembers = new Map()
  const featureMeta = new Map()
  for (const it of sorted) {
    for (const f of featuresOf(it, conceptsById.get(it.id))) {
      if (!featureMembers.has(f.id)) { featureMembers.set(f.id, []); featureMeta.set(f.id, f) }
      featureMembers.get(f.id).push(it.id)
    }
  }

  // Resource Allocation (Lü & Zhou 2011): a shared feature contributes 1/degree. Two items that
  // share a tag only they carry are far more related than two that share one on 50 items.
  const ra = new Map()
  for (const [fid, members] of featureMembers) {
    const k = members.length
    if (k < 2 || k > o.maxFeatureDegree) continue
    const meta = featureMeta.get(fid)
    const type = FEATURE_EDGE[meta.kind]
    for (let i = 0; i < k; i += 1) {
      for (let j = i + 1; j < k; j += 1) {
        const key = `${type}\u0001${pairKey(members[i], members[j])}`
        if (samePair.has(pairKey(members[i], members[j]))) continue
        const cur = ra.get(key) ?? { w: 0, ev: [] }
        cur.w += 1 / k
        cur.ev.push(`${meta.kind}:${meta.label}`)
        ra.set(key, cur)
      }
    }
  }
  const byType = new Map()
  for (const [key, { w, ev }] of ra) {
    const [type, pair] = key.split('\u0001')
    const [a, b] = pair.split('\u0000')
    if (type === 'shares_topic' && sourceOf.get(a) !== sourceOf.get(b) && ev.every((x) => x.startsWith('concept:'))) {
      // Concepts are derived, tags and categories are what someone typed: across sources a
      // connection made only of concepts must pass the same bar as text (crossOk), and if every
      // concept is a generic word, it is a coincidence of wording.
      const words = [...new Set(ev.map((x) => x.slice(8)))]
      if (words.every(generic) || !crossOk(a, b, words)) continue
      if (o.crossSourceNamed && !words.some((t) => !MEDIUM_TERMS.has(t) && named.get(a).has(t) && named.get(b).has(t))) continue
    }
    if (type === 'shares_topic' && ev.every((x) => x.startsWith('concept:'))) {
      // One concept alone: specific, or corroborated (oneWordOk); a concept spelt two ways is none.
      const cross = sourceOf.get(a) !== sourceOf.get(b)
      const units = [...new Set(ev.map((x) => x.slice(8)))].filter((t) => !conflict(a, b, t) && !(cross && MEDIUM_TERMS.has(t)))
      if (!units.length) continue
      if (singleApplies(a, b) && asks(a, b, units.length) && !enough(a, b, units)) continue
    }
    if (!byType.has(type)) byType.set(type, [])
    byType.get(type).push({ src: a, dst: b, type, weight: r4(w), directed: false, source: 'rules', evidence: [...new Set(ev)].sort() })
  }
  const featureEdges = [...byType.values()].flatMap((list) => topKPerNode(list, o.perNodeK))

  const edges = [...sameAs, ...similar, ...featureEdges, ...userEdges(sorted, byId, byIdentity, canonicalOf)]
    .sort((x, y) => (x.type < y.type ? -1 : x.type > y.type ? 1 : x.src < y.src ? -1 : x.src > y.src ? 1 : x.dst < y.dst ? -1 : x.dst > y.dst ? 1 : 0))

  const features = [...featureMembers]
    .filter(([, m]) => m.length >= 2)
    .map(([fid, m]) => ({ ...featureMeta.get(fid), degree: m.length, members: m }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))

  // Tombstones stay: a gone ad or an unlisted video is still a node, with its state visible.
  const nodes = sorted.map((it) => ({
    id: it.id, source: it.source, kind: it.kind, title: it.title ?? '',
    lists: it.lists ?? [], liveness: it.liveness?.state ?? 'unknown', membership: it.membership?.state ?? 'listed',
    firstSeenAt: it.times?.firstSeenAt ?? 0, concepts: conceptsById.get(it.id),
  }))

  const countBy = (k) => edges.reduce((m, e) => ({ ...m, [e[k]]: (m[e[k]] ?? 0) + 1 }), {})
  return {
    version: GRAPH_VERSION,
    generation: Number(o.generation) || 0,
    nodes,
    features,
    edges,
    stats: {
      items: n,
      edges: edges.length,
      byType: countBy('type'),
      crossSource: edges.filter((e) => byId.get(e.src)?.source !== byId.get(e.dst)?.source).length,
      features: features.length,
    },
  }
}

// ── reading ─────────────────────────────────────────────────────────────────────────────────

/** Adjacency for a built (or loaded) graph. Cached on the object, never serialised. */
export function adjacency(graph) {
  if (graph._adj) return graph._adj
  const adj = new Map()
  for (const e of graph.edges) {
    for (const [from, to] of [[e.src, e.dst], [e.dst, e.src]]) {
      if (!adj.has(from)) adj.set(from, [])
      adj.get(from).push({ ...e, other: to })
    }
  }
  Object.defineProperty(graph, '_adj', { value: adj, enumerable: false })
  return adj
}

/**
 * Items related to `id`, best first, each with the contributions that make up its score.
 *
 * Fusion: Σ_type weight_type × (edge weight ÷ the strongest edge of that type around this seed).
 * Normalising per type and per seed is what lets a raw RA sum and a cosine be added at all; the
 * per-type weights say how much each kind of evidence should count.
 *
 * Because of that normalisation the seed's strongest edge of a type always counts in full, however
 * weak it is in absolute terms. `minEdge` ({type: raw weight}) drops edges below an absolute floor
 * before anything is normalised — for callers that want strong evidence only.
 *
 * @returns {{id, score, contributions: {type, weight, evidence}[]}[]}
 */
export function related(graph, id, { k = 10, weights = DEFAULT_WEIGHTS, types = null, minScore = 0, minEdge = null } = {}) {
  const around = (adjacency(graph).get(id) ?? []).filter((e) => !minEdge || e.weight >= (minEdge[e.type] ?? 0))
  const maxOf = new Map()
  for (const e of around) maxOf.set(e.type, Math.max(maxOf.get(e.type) ?? 0, e.weight))
  const agg = new Map()
  for (const e of around) {
    if (types && !types.includes(e.type)) continue
    const w = weights[e.type] ?? 0
    if (!w) continue
    const part = w * (e.weight / (maxOf.get(e.type) || 1))
    const cur = agg.get(e.other) ?? { id: e.other, score: 0, contributions: [] }
    cur.score += part
    cur.contributions.push({ type: e.type, weight: e.weight, part: r4(part), evidence: e.evidence })
    agg.set(e.other, cur)
  }
  return [...agg.values()]
    .map((r) => ({ ...r, score: r4(r.score), contributions: r.contributions.sort((a, b) => b.part - a.part) }))
    .filter((r) => r.score >= minScore)
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, k)
}

/**
 * One sentence per contribution, from the evidence alone — the "why" a person reads. Nothing is
 * said that an edge does not carry.
 */
export function explain(contribution) {
  const ev = contribution.evidence ?? []
  const pick = (prefix) => ev.filter((e) => e.startsWith(prefix)).map((e) => e.slice(prefix.length))
  switch (contribution.type) {
    case 'same_as': return 'Dasselbe, aus zwei Quellen'
    case 'user': {
      const rel = pick('relation:')[0] ?? pick('link:')[0]
      return rel ? `Von dir verknüpft (${rel})` : 'Von dir verknüpft'
    }
    case 'similar_to': return `Ähnlicher Text: ${pick('term:').slice(0, 4).join(', ')}`
    // A word that is both a tag and a concept is said once.
    case 'shares_topic': return `Gemeinsame Themen: ${[...new Set(ev.map((e) => e.split(':').slice(1).join(':').toLowerCase()))].slice(0, 4).join(', ')}`
    case 'same_creator': return `Gleiche:r Urheber:in: ${pick('creator:')[0] ?? ''}`.trim()
    case 'same_org': return `Gleiche Organisation: ${pick('org:')[0] ?? ''}`.trim()
    case 'same_domain': return `Gleiche Website: ${pick('domain:')[0] ?? ''}`.trim()
    default: return contribution.type
  }
}
