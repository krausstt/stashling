/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Condensing the collection instead of letting it only grow — openbrowsertabs' second goal.
 *
 * Two methods, for two jobs:
 *
 *   byTag        openbrowsertabs' Clustering.byTag, ported for parity: every item in exactly one
 *                group, under its RAREST tag (the rarer tag says more), groups under 3 folded into
 *                "Verschiedenes", groups over 50 split (NotebookLM loses citation quality well
 *                below 100 sources). Deterministic, explainable, cheap.
 *   communities  label propagation over the graph's item–item edges, so a group can form across
 *                sources from what items share, not only from tags someone typed. Deterministic:
 *                nodes in sorted order, ties to the smallest label — plain LPA breaks ties at
 *                random and returns a different partition on every run (Raghavan et al.).
 */

import { adjacency } from './graph.js'
import { STOPWORDS, relateTokens, termKey, isWeakTerm, isMeasureTerm } from './text.js'

export const MISC = 'Verschiedenes'
const MIN_MEMBERS = 3

/**
 * @param {{id, tags: string[], category?: string}[]} items
 * @param {{maxMembers?: number, labelFor?: (key: string) => string}} [opts]
 * @returns {{label: string, members: any[]}[]}
 */
export function byTag(items, { maxMembers = 50, labelFor = (k) => k } = {}) {
  if (!items.length) return []
  const freq = new Map()
  for (const it of items) {
    for (const t of new Set(it.tags ?? [])) if (t !== 'untagged') freq.set(t, (freq.get(t) ?? 0) + 1)
  }
  const groups = new Map()
  for (const it of items) {
    let key = null
    let best = Infinity
    for (const t of it.tags ?? []) {
      if (t === 'untagged') continue
      const f = freq.get(t)
      if (f < best) { best = f; key = t }
    }
    if (key === null) key = it.category && String(it.category).trim() ? it.category : MISC
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(it.id)
  }
  const kept = []
  const misc = []
  for (const [key, members] of groups) {
    if (members.length < MIN_MEMBERS) misc.push(...members)
    else kept.push([key, members])
  }
  kept.sort((a, b) => b[1].length - a[1].length)
  const out = []
  const chunk = (label, members) => {
    if (members.length <= maxMembers) { out.push({ label, members }); return }
    for (let i = 0; i * maxMembers < members.length; i += 1) {
      out.push({ label: `${label} (${i + 1})`, members: members.slice(i * maxMembers, (i + 1) * maxMembers) })
    }
  }
  for (const [key, members] of kept) chunk(labelFor(key), members)
  if (misc.length) chunk(MISC, [...misc].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
  return out
}

export const CLUSTER = Object.freeze({ minPairWeight: 0.15, creatorNeedsWord: true, releaseBelow: 0.5, mergeSameTheme: true })

/**
 * Deterministic weighted label propagation over item–item edges, with membership that is honest
 * about what holds each member (graph 1.4). On the
 * owner's collection a quarter of all theme members carried none of the theme's words: label
 * propagation adopts whatever label a node's neighbours carry most, and a node with one weak
 * link has nothing else to adopt. So, in this order:
 *
 *   minPairWeight     a pair whose summed edge weight is below this does not vote: chains of weak
 *                     links over hub words built the three biggest themes (154/139/132 members) and
 *                     swallowed a good cross-source bridge between two of their members
 *   creatorNeedsWord  same_creator votes only for a pair that also shares a word (similar_to,
 *                     shares_topic) or is the same thing: four of the five incoherent multi-member
 *                     communities were one channel's unrelated videos, held by authorship alone
 *   releaseBelow      after propagation, a member of a coherent theme that carries none of its
 *                     words and has less than this share of its weight inside is released (a
 *                     singleton): it was there because nothing else claimed it
 *   mergeSameTheme    two coherent communities with the same theme words and an edge between them
 *                     are one: propagation split one product family into two or three (two
 *                     themes with one label on screen)
 *
 * @returns {{id: string, label: string, members: string[], size: number}[]} largest first; each
 *   item in exactly one community, a singleton when nothing connects it.
 */
export function communities(graph, { types = ['same_as', 'user', 'similar_to', 'shares_topic', 'same_creator'], maxRounds = 30, ...opts } = {}) {
  const o = { ...CLUSTER, ...opts }
  const adj = adjacency(graph)
  const ids = graph.nodes.map((n) => n.id).sort()
  const label = new Map(ids.map((id) => [id, id]))
  const allowed = new Set(types)
  // One vote per neighbour: the pair's weight summed over the allowed types.
  const WORD = new Set(['similar_to', 'shares_topic', 'same_as', 'user'])
  const nb = new Map()
  // Every pair a node has, weak ones too: what release weighs a member's hold against.
  const raw = new Map()
  for (const id of ids) {
    const sum = new Map()
    const worded = new Set()
    for (const e of adj.get(id) ?? []) {
      if (!allowed.has(e.type)) continue
      sum.set(e.other, (sum.get(e.other) ?? 0) + e.weight)
      if (WORD.has(e.type)) worded.add(e.other)
    }
    if (o.creatorNeedsWord) {
      for (const e of adj.get(id) ?? []) {
        if (e.type === 'same_creator' && allowed.has(e.type) && !worded.has(e.other)) sum.set(e.other, sum.get(e.other) - e.weight)
      }
    }
    const pairs = [...sum].filter(([, w]) => w > 1e-9).sort((a, b) => (a[0] < b[0] ? -1 : 1))
    raw.set(id, pairs)
    nb.set(id, pairs.filter(([, w]) => w >= o.minPairWeight))
  }
  for (let round = 0; round < maxRounds; round += 1) {
    let changed = false
    for (const id of ids) {
      const tally = new Map()
      for (const [other, w] of nb.get(id)) {
        const l = label.get(other)
        tally.set(l, (tally.get(l) ?? 0) + w)
      }
      if (!tally.size) continue
      let best = label.get(id)
      let bestW = tally.get(best) ?? -1
      for (const [l, w] of [...tally].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        if (w > bestW) { best = l; bestW = w }
      }
      if (best !== label.get(id)) { label.set(id, best); changed = true }
    }
    if (!changed) break
  }
  const groups = new Map()
  for (const id of ids) {
    const l = label.get(id)
    if (!groups.has(l)) groups.set(l, [])
    groups.get(l).push(id)
  }
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))
  const total = new Map(ids.map((id) => [id, raw.get(id).reduce((s, [, w]) => s + w, 0)]))
  const heldBy = (m, members) => { const inside = new Set(members); return raw.get(m).reduce((s, [x, w]) => s + (inside.has(x) ? w : 0), 0) }
  // How strongly each member is held by the rest of its community: its vote weight inside it.
  const strengthIn = (members) => {
    const inside = new Set(members)
    return new Map(members.map((m) => [m, nb.get(m).reduce((s, [x, w]) => s + (inside.has(x) ? w : 0), 0)]))
  }
  const theme = (members) => {
    const strength = strengthIn(members)
    return { members, strength, ...themeOf(members, nodeById, strength) }
  }
  let list = [...groups.values()].map(theme)

  if (o.releaseBelow > 0) {
    const out = []
    for (const c of list) {
      if (!c.coherent || c.members.length < 3) { out.push(c); continue }
      const carries = (m) => { const own = ownTerms(nodeById.get(m)); return c.terms.some((t) => own.has(t)) }
      const loose = c.members.filter((m) => !carries(m) && heldBy(m, c.members) < o.releaseBelow * (total.get(m) || 1))
      if (!loose.length) { out.push(c); continue }
      const gone = new Set(loose)
      out.push(theme(c.members.filter((m) => !gone.has(m))))
      for (const m of loose) out.push(theme([m]))
    }
    list = out
  }

  if (o.mergeSameTheme) {
    // Union of coherent communities that share their theme words and are linked by a vote.
    const keyOf = (c) => (c.coherent && c.terms.length ? [...c.terms].sort().join('\u0000') : null)
    const owner = new Map()
    list.forEach((c, i) => { for (const m of c.members) owner.set(m, i) })
    const parent = list.map((_, i) => i)
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])))
    for (let i = 0; i < list.length; i += 1) {
      const k = keyOf(list[i])
      if (!k) continue
      for (const m of list[i].members) {
        for (const [x] of nb.get(m)) {
          const j = owner.get(x)
          if (j === i || keyOf(list[j]) !== k) continue
          const [ri, rj] = [find(i), find(j)]
          if (ri !== rj) parent[Math.max(ri, rj)] = Math.min(ri, rj)
        }
      }
    }
    const merged = new Map()
    list.forEach((c, i) => { const r = find(i); if (!merged.has(r)) merged.set(r, []); merged.get(r).push(...c.members) })
    list = [...merged].map(([r, members]) => (members.length === list[r].members.length ? list[r] : theme(members.sort())))
  }

  return list
    .map(({ members, strength, ...t }) => ({ id: `community:${members[0]}`, ...t, members, size: members.length }))
    .sort((a, b) => b.size - a.size || (a.id < b.id ? -1 : 1))
}

/** The terms a node may carry a theme by: its title's relate terms and its concepts (as themeOf). */
function ownTerms(n) {
  return new Set([...relateTokens(n?.title ?? ''), ...(n?.concepts ?? [])])
}

/**
 * What a theme is called and which of its members show it. Tuned on the owner's collection
 * (WORKLOG 2026-11-04), where label propagation is right about most members and wrong about the
 * strays it pulls in on one weak link — and the explorer showed the first six members by id, so
 * the strays (marketplace ids sort first) were what a theme looked like.
 *
 *   share        a theme word must be carried by at least this share of the members (and by two);
 *                the old label was the two most frequent concepts, and in a theme of 44 AI videos
 *                those were two words of two different groups of eight
 *   phraseShare  a neighbouring title word joins a theme word when it stands next to it in at
 *                least this share of the titles that carry it: a two- or three-word brand
 *   phraseMax    words in one phrase
 *   shownMax     members listed as `shown`
 */
export const THEME = Object.freeze({ share: 0.25, phraseShare: 0.6, phraseMax: 3, shownMax: 12 })

/** Title words in order, lowercased, with their relate key; one-letter shards (the "s" of "Acme's") dropped. */
function titleWords(title) {
  return String(title ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2).map((w) => ({ form: w, key: termKey(w) }))
}

/** A word that may stand inside a phrase: a name or a noun, not a filler, a number or a size. */
const phraseWord = (w) => !STOPWORDS.has(w.form) && !isWeakTerm(w.key) && !isMeasureTerm(w.key) && !/^\p{N}+$/u.test(w.form)

/**
 * The phrase a theme word stands in, in the order the titles use: grown one neighbour at a time,
 * left then right, while the same neighbour stands there in `phraseShare` of the carriers' titles;
 * never into a word of `exclude`.
 */
function phraseOf(term, titles, opts, exclude = []) {
  let alive = titles.map((ws) => ({ ws, at: ws.findIndex((w) => w.key === term) })).filter((s) => s.at >= 0)
  const n0 = alive.length
  if (!n0) return { keys: [term], words: [term] }
  let from = 0
  let to = 0   // phrase = ws[at+from .. at+to]
  const grow = (side) => {
    const tally = new Map()
    for (const s of alive) {
      const w = s.ws[s.at + (side < 0 ? from - 1 : to + 1)]
      if (w && phraseWord(w) && !exclude.includes(w.key)) tally.set(w.key, (tally.get(w.key) ?? 0) + 1)
    }
    const best = [...tally].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]
    if (!best || best[1] < opts.phraseShare * n0) return false
    const keys = new Set(alive[0].ws.slice(alive[0].at + from, alive[0].at + to + 1).map((w) => w.key))
    if (keys.has(best[0])) return false
    alive = alive.filter((s) => s.ws[s.at + (side < 0 ? from - 1 : to + 1)]?.key === best[0])
    if (side < 0) from -= 1; else to += 1
    return true
  }
  while (to - from + 1 < opts.phraseMax && grow(-1));
  while (to - from + 1 < opts.phraseMax && grow(1));
  // Each slot in its most common spelling: "shops", not the relate key "shop".
  const words = []
  const keys = []
  for (let i = from; i <= to; i += 1) {
    const forms = new Map()
    for (const s of alive) { const w = s.ws[s.at + i]; forms.set(w.form, (forms.get(w.form) ?? 0) + 1) }
    words.push([...forms].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0])
    keys.push(alive[0].ws[alive[0].at + i].key)
  }
  return { keys, words }
}

/** Where a phrase starts in a title, or Infinity. */
function startOf(unit, ws) {
  for (let i = 0; i < ws.length; i += 1) if (unit.keys.every((k, j) => ws[i + j]?.key === k)) return i
  const i = ws.findIndex((w) => unit.keys.includes(w.key))
  return i < 0 ? Infinity : i
}

/**
 * A theme: the words its members share, its label, the members that show it.
 *
 * The first theme word is the concept the most members carry (in title, tags or concepts), and it
 * must be carried by `share` of them; the second is the concept carried together with it by the
 * most members, under the same bar — two words of two disjoint sub-groups never make one label.
 * Each word is read in its phrase (phraseOf) and the label keeps the titles' order, so it never
 * splits or reorders a brand ("acme pro widgets"). A community with no such word is not coherent: it keeps a
 * modest label (its best-held member's title) and an explorer does not present it as a theme.
 *
 * `shown` are the members that carry a theme word — those with both first, then the best held —
 * so a member that only a weak link put here is never what the theme looks like.
 *
 * @param {Map<string, number>} [strength]  member → weight of its edges inside the community
 * @returns {{label: string, terms: string[], shown: string[], coherent: boolean}}
 */
export function themeOf(members, nodeById, strength = new Map(), opts = THEME) {
  const o = { ...THEME, ...opts }
  const byStrength = (a, b) => (strength.get(b) ?? 0) - (strength.get(a) ?? 0) || (a < b ? -1 : a > b ? 1 : 0)
  const vocab = new Set()
  for (const m of members) for (const c of nodeById.get(m)?.concepts ?? []) if (!isMeasureTerm(c) && !isWeakTerm(c)) vocab.add(c)
  const own = new Map(members.map((m) => {
    const n = nodeById.get(m)
    return [m, new Set([...relateTokens(n?.title ?? ''), ...(n?.concepts ?? [])].filter((t) => vocab.has(t)))]
  }))
  const carry = new Map()
  for (const [m, terms] of own) for (const t of terms) { if (!carry.has(t)) carry.set(t, []); carry.get(t).push(m) }
  const need = Math.max(2, Math.ceil(o.share * members.length))
  const byCount = (a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)
  const first = [...carry].filter(([, c]) => c.length >= need).sort(byCount)[0]
  if (!first) {
    const best = [...members].sort(byStrength)[0]
    return { label: nodeById.get(best)?.title || best, terms: [], shown: [...members].sort(byStrength).slice(0, o.shownMax), coherent: false }
  }
  const [t1, c1] = first
  const titles = (ids) => ids.map((m) => titleWords(nodeById.get(m)?.title))
  const unit1 = phraseOf(t1, titles(c1), o)
  const c1set = new Set(c1)
  const second = [...carry]
    .filter(([t]) => !unit1.keys.includes(t))
    .map(([t, c]) => [t, c.filter((m) => c1set.has(m))])
    .filter(([, joint]) => joint.length >= need)
    .sort(byCount)[0]
  let units = [unit1]
  const terms = [t1]
  if (second) {
    const [t2, joint] = second
    // Never grown into the first phrase's words: "acme pro widgets · cap", not "· pro widgets cap".
    const unit2 = phraseOf(t2, titles(joint), o, unit1.keys.filter((k) => k !== t1))
    terms.push(t2)
    if (unit2.keys.includes(t1)) {
      // One phrase reached from both words ("zorvan" grows into "zorvan moxi"): join them on the
      // first word, each side from the phrase that reaches further.
      const i1 = unit1.keys.indexOf(t1)
      const i2 = unit2.keys.indexOf(t1)
      const left = i1 >= i2 ? [unit1, i1] : [unit2, i2]
      const right = unit1.keys.length - i1 >= unit2.keys.length - i2 ? [unit1, i1] : [unit2, i2]
      const part = (side, a, b) => ({ keys: side[0].keys.slice(a, b), words: side[0].words.slice(a, b) })
      const l = part(left, 0, left[1])
      const r = part(right, right[1], undefined)
      units = [{ keys: [...l.keys, ...r.keys], words: [...l.words, ...r.words] }]
    }
    else {
      // The titles' order: whichever phrase comes first in most titles that carry both.
      let before = 0
      for (const ws of titles(joint)) if (startOf(unit1, ws) <= startOf(unit2, ws)) before += 1
      units = before * 2 >= joint.length ? [unit1, unit2] : [unit2, unit1]
    }
  }
  const hits = (m) => terms.filter((t) => own.get(m).has(t)).length
  const shown = members.filter((m) => hits(m) > 0).sort((a, b) => hits(b) - hits(a) || byStrength(a, b)).slice(0, o.shownMax)
  return { label: units.map((u) => u.words.join(' ')).join(' · '), terms, shown, coherent: true }
}

/** item id → community id, for "is this in a different corner of the collection?" */
export function communityIndex(list) {
  const m = new Map()
  for (const c of list) for (const id of c.members) m.set(id, c.id)
  return m
}
