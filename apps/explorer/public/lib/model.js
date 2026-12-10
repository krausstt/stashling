/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The explorer's model: everything it knows, as pure functions over interchange data.
 *
 * APART FROM THE CORE, ON PURPOSE. This file imports nothing from `packages/`. It reads the
 * interchange format (docs/ITEM-CONTRACT.md §8) and the box's change log, and nothing else —
 * so it is exactly what anyone else's app could be. If the explorer needs to know something the
 * format does not say, that is a finding about the format, not a reason to reach into the core.
 *
 * What it relies on from the contract, and nothing more: the zones, `metrics` being a flat
 * string→number map whose keys carry their unit (§3: `priceCents`, `printTimeHours`, `distanceKm`,
 * `durationSec`), `liveness` and `membership` as two axes (§6), and `lists`/`order` as scraped
 * facts. Facets are DERIVED from the data rather than read from a connector manifest, so a source
 * this file has never heard of still gets filters.
 *
 * "Smart" here means computed signals, not a model: a price that dropped, an ad that went gone
 * with its last price kept, what a saved search's listings ask versus what vanished. No LLM —
 * docs/ITEM-CONTRACT.md §9 explains why the cheap version is the right first version.
 */

// ── reading ─────────────────────────────────────────────────────────────────────────────────

/** Interchange JSONL → items and meta. Unknown record types are ignored, as the contract says. */
export function parseInterchange(text) {
  const items = []
  let meta = null
  let malformed = 0
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue
    let rec
    try { rec = JSON.parse(line) } catch { malformed += 1; continue }
    if (rec?.type === 'item' && rec.id) items.push(rec)
    else if (rec?.type === 'meta') meta = rec
  }
  return { items, meta, malformed }
}

/**
 * The knowledge-graph sidecar the box writes (hosts/edge-linux/driver/graphstep.mjs). Returns
 * null for anything that is not one, so a foreign file shows no connections rather than wrong
 * ones. Whether it belongs to the export on screen is `fitGraph`'s question.
 */
export function parseGraph(text) {
  let g
  try { g = JSON.parse(text) } catch { return null }
  if (g?.type !== 'stashling-graph' || !Array.isArray(g.edges)) return null
  return {
    version: g.version, generation: g.generation, builtAt: g.builtAt, stats: g.stats ?? {},
    related: g.related && typeof g.related === 'object' ? g.related : {},
    communities: Array.isArray(g.communities) ? g.communities : [],
    digest: g.digest ?? {}, stack: Array.isArray(g.stack) ? g.stack : [],
  }
}

/**
 * The graph as far as it fits THIS export.
 *
 * The box writes the export first and the graph after it, in a separate step that may fail on
 * its own — so the graph on disk can be a sweep (or several) older than the items on screen.
 * Its connections were true when it was built, so they are kept, but marked `stale`; anything
 * that points at an item no longer in the export is dropped rather than shown as a bare id.
 * Malformed entries (no `why`, no `members`) are dropped or emptied, never thrown on.
 */
/**
 * The themes the Entdecken page lists, each with the members it shows. A graph from 1.3 on says
 * which communities are coherent and which members carry the theme; an older one shows its first
 * members, as it always did. A community with nothing to show is not listed.
 */
export function themesOf(graph, { n = 12, per = 6 } = {}) {
  return (graph?.communities ?? [])
    .filter((c) => c.size >= 2 && c.coherent !== false)
    .map((c) => ({ ...c, show: (Array.isArray(c.shown) ? c.shown : c.members ?? []).slice(0, per) }))
    .filter((c) => c.show.length)
    .slice(0, n)
}

export function fitGraph(graph, items, meta) {
  if (!graph) return null
  const has = new Set((items ?? []).map((i) => i.id))
  const bothKnown = (e) => has.has(e?.src) && has.has(e?.dst)
  const edges = (list) => (Array.isArray(list) ? list.filter(bothKnown) : [])
  const related = {}
  for (const [id, rel] of Object.entries(graph.related ?? {})) {
    if (!has.has(id) || !Array.isArray(rel)) continue
    const kept = rel.filter((r) => has.has(r?.id)).map((r) => ({ ...r, why: Array.isArray(r.why) ? r.why : [] }))
    if (kept.length) related[id] = kept
  }
  const communities = (graph.communities ?? [])
    .map((c) => {
      const members = (Array.isArray(c?.members) ? c.members : []).filter((m) => has.has(m))
      // graph >= 1.3: `shown` are the members that carry the theme's words, best first.
      const out = { ...c, members, size: members.length }
      if (Array.isArray(c?.shown)) out.shown = c.shown.filter((m) => has.has(m))
      return out
    })
    .filter((c) => c.members.length)
  const d = graph.digest ?? {}
  const gen = Number(graph.generation)
  const exported = Number(meta?.generation)
  return {
    ...graph,
    related,
    communities,
    digest: { ...d, bridges: edges(d.bridges), newConnections: edges(d.newConnections), emerging: Array.isArray(d.emerging) ? d.emerging : [] },
    stack: (graph.stack ?? []).filter((id) => has.has(id)),
    // Only when both sides say which generation they are; an unstamped file is not accused.
    stale: gen > 0 && exported > 0 && gen !== exported,
  }
}

/**
 * The Kleinanzeigen market sidecar (hosts/edge-linux/driver/marketstep.mjs): product groups,
 * accessory flags, scores, price ratings, alerts. Null for anything that is not one.
 */
export function parseMarket(text) {
  let m
  try { m = JSON.parse(text) } catch { return null }
  if (m?.type !== 'stashling-market' || m.version !== 1 || !m.byItem || typeof m.byItem !== 'object') return null
  return m
}

/**
 * The market as far as it fits the export on screen — the same rule as fitGraph: a group or an
 * alert that points at an item the export no longer has loses that member rather than showing a
 * bare id, an emptied group disappears, and a sidecar from another generation is marked stale.
 */
export function fitMarket(market, items, meta) {
  if (!market) return null
  const has = new Set((items ?? []).map((i) => i.id))
  const groups = (Array.isArray(market.groups) ? market.groups : [])
    .map((g) => ({ ...g, members: (g.members ?? []).filter((id) => has.has(id)), accessoryMembers: (g.accessoryMembers ?? []).filter((id) => has.has(id)) }))
    .filter((g) => g.members.length)
  const live = new Set(groups.map((g) => g.id))
  const categories = (Array.isArray(market.categories) ? market.categories : [])
    .map((c) => ({ ...c, groups: (c.groups ?? []).map((g) => (typeof g === 'string' ? g : g?.id)).filter((id) => live.has(id)) }))
    .filter((c) => c.groups.length)
  const byItem = Object.fromEntries(Object.entries(market.byItem).filter(([id]) => has.has(id)))
  const gen = Number(market.generation)
  const exported = Number(meta?.generation)
  return {
    ...market,
    groups,
    groupById: Object.fromEntries(groups.map((g) => [g.id, g])),
    categories,
    byItem,
    alerts: (Array.isArray(market.alerts) ? market.alerts : []).filter((a) => has.has(a?.id)),
    stale: gen > 0 && exported > 0 && gen !== exported,
  }
}

/** How a price rating reads, and whether it is good news for a buyer. */
export const RATING_TONE = Object.freeze({ 'very-low': 'down', low: 'down', typical: '', high: 'warn', 'very-high': 'warn' })

export function parseEvents(text) {
  const out = []
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line)
      if (e && Number.isFinite(e.at)) out.push(e)
    } catch { /* a torn last line from a crash mid-append; skip it */ }
  }
  return out.sort((a, b) => a.at - b.at)
}

export function indexEvents(events) {
  const byId = new Map()
  for (const e of events) {
    if (!e.id) continue
    if (!byId.has(e.id)) byId.set(e.id, [])
    byId.get(e.id).push(e)
  }
  return byId
}

// ── units, by the contract's naming convention ──────────────────────────────────────────────

const UNITS = [
  { re: /Cents$/, scale: 100, unit: '€', digits: 0 },
  { re: /Hours$/, scale: 1, unit: 'h', digits: 1 },
  { re: /Km$/, scale: 1, unit: 'km', digits: 0 },
  { re: /Sec$/, scale: 60, unit: 'min', digits: 0 },
]

export function unitOf(key) {
  const k = String(key).split('.').pop()
  return UNITS.find((u) => u.re.test(k)) ?? { scale: 1, unit: '', digits: 0 }
}

/**
 * Display names for the keys the bundled connectors write. Anything not here still gets a label
 * derived from its name — a source this app has never heard of is readable, just in English.
 */
const LABELS = {
  priceCents: 'Preis', oldPriceCents: 'Alter Preis', distanceKm: 'Entfernung',
  durationSec: 'Länge', views: 'Aufrufe', likes: 'Likes', downloads: 'Downloads', prints: 'Drucke',
  collections: 'Sammlungen', boosts: 'Boosts', comments: 'Kommentare', minPrintTimeHours: 'Druckzeit (min.)',
  maxPlates: 'Druckplatten', bestRating: 'Bewertung', modelFileCount: 'Dateien',
  negotiable: 'VB', giveaway: 'Zu verschenken', shipping: 'Versand', saleState: 'Status', place: 'Ort',
  a1miniCompatible: 'A1 mini', printableWithoutAms: 'Ohne AMS druckbar', detailFetched: 'Details geladen',
  cyberBrick: 'CyberBrick', license: 'Lizenz', name: 'Von', tags: 'Tags', categories: 'Kategorien',
  postalCode: 'PLZ', locationText: 'Ort (Anzeige)', layout: 'Layout',
}

const VALUE_LABELS = {
  'ext.saleState': { active: 'aktiv', reserved: 'reserviert', deleted: 'gelöscht' },
}

export function valueLabel(key, value) {
  return VALUE_LABELS[key]?.[value] ?? value
}

/** "priceCents" → "Preis"; an unknown "fooBarHours" → "Foo bar". */
export function labelOf(key) {
  const last = String(key).split('.').pop()
  if (LABELS[last]) return LABELS[last]
  const k = last.replace(/(Cents|Hours|Km|Sec)$/, '')
  const words = k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function formatMetric(key, value, locale = 'de-DE') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '–'
  const u = unitOf(key)
  const v = value / u.scale
  const n = v.toLocaleString(locale, { maximumFractionDigits: Math.abs(v) < 10 ? Math.max(u.digits, 1) : u.digits })
  return u.unit ? `${n} ${u.unit}` : n
}

// ── lists ───────────────────────────────────────────────────────────────────────────────────

const LIST_LABELS = { watchlist: 'Merkliste', likes: 'Likes', downloads: 'Downloads', 'watch-later': 'Watch Later', saved: 'Gespeichert' }

export function listLabel(id) {
  if (LIST_LABELS[id]) return LIST_LABELS[id]
  if (id.startsWith('search:')) {
    // "search:10115/retro-kappe/k0l3331r20" → "Suche: retro kappe"
    const parts = id.slice(7).split('/').filter((p) => !/^k0/.test(p) && !/^\d+$/.test(p))
    return `Suche: ${(parts.pop() ?? id.slice(7)).replace(/-/g, ' ')}`
  }
  if (id.startsWith('collection:')) return `Collection ${id.slice(11)}`
  // A saved search from grosse-kleinanzeigen that could not be matched to a search URL the box
  // will sweep (migrate/kleinanzeigen-companion.js); named by its keywords.
  if (id.startsWith('companion-watch:')) return `Suchauftrag: ${id.slice(16).replace(/-/g, ' ')}`
  return id
}

export function listsOf(items) {
  const counts = new Map()
  for (const it of items) for (const l of it.lists ?? []) counts.set(l, (counts.get(l) ?? 0) + 1)
  return [...counts].map(([id, n]) => ({ id, n, label: listLabel(id), source: sourceOfList(items, id) }))
    .sort((a, b) => a.source.localeCompare(b.source) || b.n - a.n)
}

function sourceOfList(items, id) {
  return items.find((i) => (i.lists ?? []).includes(id))?.source ?? ''
}

// ── signals ─────────────────────────────────────────────────────────────────────────────────

const DAY = 864e5

/**
 * Price over time for one item, oldest first, from the change log plus the current value.
 * The log only records CHANGES, so the series starts at the first change's `from`.
 */
export function priceSeries(item, events = []) {
  const changes = events.filter((e) => e.kind === 'metric' && e.key === 'priceCents')
  const points = []
  if (changes.length) points.push({ at: changes[0].at - 1, cents: changes[0].from })
  for (const c of changes) points.push({ at: c.at, cents: c.to })
  const now = item?.metrics?.priceCents
  if (typeof now === 'number' && (!points.length || points[points.length - 1].cents !== now)) {
    points.push({ at: item.times?.capturedAt || Date.now(), cents: now })
  }
  return points
}

/**
 * The computed facts that make a list worth looking at. Every one is backed by an observation
 * in the item or the change log — never inferred from absence alone.
 */
export function signalsOf(item, events = [], now = Date.now(), { baselineAt = 0 } = {}) {
  const s = {}
  const drops = events.filter((e) => e.kind === 'metric' && e.key === 'priceCents' && e.to < e.from)
  const lastDrop = drops[drops.length - 1]
  if (lastDrop) {
    s.priceDrop = { from: lastDrop.from, to: lastDrop.to, pct: Math.round((1 - lastDrop.to / lastDrop.from) * 100), at: lastDrop.at }
  }
  if (typeof item.metrics?.oldPriceCents === 'number' && typeof item.metrics?.priceCents === 'number'
      && item.metrics.priceCents < item.metrics.oldPriceCents && !s.priceDrop) {
    // The platform's own struck-through price: a cut it shows, even before our log saw one.
    s.priceDrop = {
      from: item.metrics.oldPriceCents, to: item.metrics.priceCents,
      pct: Math.round((1 - item.metrics.priceCents / item.metrics.oldPriceCents) * 100), at: null, shown: true,
    }
  }
  if (item.liveness?.state === 'gone') s.gone = { evidence: item.liveness.evidence ?? null, at: item.liveness.checkedAt ?? null }
  if (item.ext?.saleState === 'reserved') s.reserved = true
  // Left a list, and not back on it since. Only ever from a COMPLETE capture — the box records
  // "left" under two gates (hosts/edge-linux/driver/history.mjs), so this is an observation.
  const lastLeft = events.filter((e) => e.kind === 'left').pop()
  if (lastLeft && !events.some((e) => e.kind === 'joined' && e.list === lastLeft.list && e.at > lastLeft.at)) {
    s.left = { list: lastLeft.list, at: lastLeft.at }
  }
  // New = arrived AFTER the collection's first capture. On a freshly set-up box every item was
  // first seen this week, and a badge that is on for everything says nothing.
  const first = Number(item.times?.firstSeenAt) || 0
  if (first && now - first < 7 * DAY && first > baselineAt) s.isNew = { at: first }
  return s
}

/** The end of the first day of collecting: anything first seen before it is the baseline. */
export function baselineOf(items) {
  let min = Infinity
  for (const it of items) {
    const f = Number(it.times?.firstSeenAt) || 0
    if (f && f < min) min = f
  }
  return Number.isFinite(min) ? min + DAY : 0
}

// ── facets, derived from the data ───────────────────────────────────────────────────────────

const TERM_PATHS = ['ext.saleState', 'ext.place', 'byline.name', 'tags', 'categories', 'ext.license']
const MAX_TERMS = 40

export function get(obj, path) {
  return String(path).split('.').reduce((v, k) => (v == null ? undefined : v[k]), obj)
}

/**
 * Ranges for every numeric metric, toggles for every boolean in `ext`, term lists for the
 * fields where a short vocabulary is likely. Derived per item set, so a source the explorer has
 * never heard of still gets filters — the contract's flat `metrics` map is what makes that work.
 */
export function deriveFacets(items) {
  const ranges = new Map()
  const bools = new Map()
  const terms = new Map()
  for (const it of items) {
    for (const [k, v] of Object.entries(it.metrics ?? {})) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue
      const key = `metrics.${k}`
      const r = ranges.get(key) ?? { key, min: v, max: v, n: 0 }
      r.min = Math.min(r.min, v); r.max = Math.max(r.max, v); r.n += 1
      ranges.set(key, r)
    }
    for (const [k, v] of Object.entries(it.ext ?? {})) {
      if (typeof v !== 'boolean') continue
      const key = `ext.${k}`
      const b = bools.get(key) ?? { key, yes: 0, no: 0 }
      if (v) b.yes += 1; else b.no += 1
      bools.set(key, b)
    }
    for (const path of TERM_PATHS) {
      const v = get(it, path)
      for (const t of Array.isArray(v) ? v : [v]) {
        if (typeof t !== 'string' || !t) continue
        if (!terms.has(path)) terms.set(path, new Map())
        const m = terms.get(path)
        m.set(t, (m.get(t) ?? 0) + 1)
      }
    }
  }
  return {
    ranges: [...ranges.values()].filter((r) => r.n >= 2 && r.max > r.min),
    bools: [...bools.values()].filter((b) => b.yes > 0 && b.no > 0),
    terms: [...terms].map(([key, m]) => ({
      key,
      values: [...m].sort((a, b) => b[1] - a[1]).slice(0, MAX_TERMS).map(([value, n]) => ({ value, n })),
    })).filter((t) => t.values.length >= 2),
  }
}

// ── filter and sort ─────────────────────────────────────────────────────────────────────────

/** Lowercase, umlauts folded, so "Zubehör" matches "zubehoer" and the other way round. */
export function fold(s) {
  return String(s ?? '').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
}

function haystack(it) {
  return fold([it.title, it.summary, it.byline?.name, it.ext?.place, it.ext?.locationText,
    ...(it.tags ?? []), ...(it.categories ?? [])].filter(Boolean).join(' '))
}

const hayCache = new WeakMap()

/**
 * @param {object} q  `{ text, source, list, ranges: {key:[lo,hi]}, terms: {key:Set}, bools: {key:bool}, signal }`
 */
export function filterItems(items, q = {}, signalsById = new Map()) {
  const words = fold(q.text).split(/\s+/).filter(Boolean)
  return items.filter((it) => {
    if (q.source && it.source !== q.source) return false
    if (q.list && !(it.lists ?? []).includes(q.list)) return false
    if (words.length) {
      let h = hayCache.get(it)
      if (h === undefined) { h = haystack(it); hayCache.set(it, h) }
      if (!words.every((w) => h.includes(w))) return false
    }
    for (const [key, [lo, hi]] of Object.entries(q.ranges ?? {})) {
      const v = get(it, key)
      // Absent is not zero (contract §3): an item with no value does not pass a range filter.
      if (typeof v !== 'number') return false
      if (lo != null && v < lo) return false
      if (hi != null && v > hi) return false
    }
    for (const [key, set] of Object.entries(q.terms ?? {})) {
      if (!set?.size) continue
      const v = get(it, key)
      const vals = Array.isArray(v) ? v : [v]
      if (!vals.some((x) => set.has(x))) return false
    }
    for (const [key, want] of Object.entries(q.bools ?? {})) {
      if (want == null) continue
      if (get(it, key) !== want) return false
    }
    if (q.signal) {
      const s = signalsById.get(it.id) ?? {}
      if (!s[q.signal]) return false
    }
    return true
  })
}

export const SORTS = {
  recent: { label: 'Zuletzt gesehen', fn: (a, b) => (b.times?.lastSeenAt || 0) - (a.times?.lastSeenAt || 0) },
  order: { label: 'Reihenfolge der Liste', fn: (a, b) => firstOrder(a) - firstOrder(b) },
  priceAsc: { label: 'Preis aufsteigend', fn: byMetric('priceCents', 1) },
  priceDesc: { label: 'Preis absteigend', fn: byMetric('priceCents', -1) },
  drop: { label: 'Größte Preissenkung', fn: null },
  likes: { label: 'Likes', fn: byMetric('likes', -1) },
  printTime: { label: 'Druckzeit', fn: byMetric('minPrintTimeHours', 1) },
  title: { label: 'Titel', fn: (a, b) => String(a.title).localeCompare(String(b.title), 'de') },
}

function firstOrder(it) {
  const v = Object.values(it.order ?? {}).filter(Number.isFinite)
  return v.length ? Math.min(...v) : Number.MAX_SAFE_INTEGER
}

function byMetric(k, dir) {
  // Items without the metric always sort last, in either direction.
  return (a, b) => {
    const x = a.metrics?.[k]
    const y = b.metrics?.[k]
    if (typeof x !== 'number') return typeof y !== 'number' ? 0 : 1
    if (typeof y !== 'number') return -1
    return (x - y) * dir
  }
}

export function sortItems(items, key, signalsById = new Map()) {
  const out = items.slice()
  if (key === 'drop') {
    const pct = (it) => signalsById.get(it.id)?.priceDrop?.pct ?? -1
    return out.sort((a, b) => pct(b) - pct(a))
  }
  const s = SORTS[key] ?? SORTS.recent
  return out.sort(s.fn)
}

// ── the market: what a saved search says about a price ──────────────────────────────────────

export function quantile(sorted, q) {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Price levels across one saved search — the sell-side research.
 *
 * `asking` are the listings still up. `ended` are the ones the box saw go gone, at their LAST
 * price — grosse-kleinanzeigen's "Kleinanzeigen equivalent of eBay's sold listings", and the
 * same caveat applies, stated in the UI: Kleinanzeigen publishes no sale prices, ads end for
 * other reasons too, and a last asking price is not a sale price. Giveaways (0 €) are left out
 * of both — they say nothing about what the thing is worth.
 */
export function marketStats(items) {
  const asking = []
  const ended = []
  for (const it of items) {
    const p = it.metrics?.priceCents
    if (typeof p !== 'number' || p <= 0) continue
    if (it.liveness?.state === 'gone') ended.push(p)
    else if (it.ext?.saleState === 'reserved') ended.push(p)   // reserved: someone agreed to roughly this
    else asking.push(p)
  }
  asking.sort((a, b) => a - b)
  ended.sort((a, b) => a - b)
  const summary = (arr) => (arr.length
    ? { n: arr.length, min: arr[0], p25: quantile(arr, 0.25), median: quantile(arr, 0.5), p75: quantile(arr, 0.75), max: arr[arr.length - 1] }
    : { n: 0 })
  const a = summary(asking)
  const e = summary(ended)
  // A band, not a number. Below the asking median sells faster; the ended median, when there
  // is enough of it, is the better anchor than what people merely ask.
  let band = null
  if (e.n >= 3) band = { lo: e.p25, hi: e.median, basis: 'ended' }
  else if (a.n >= 3) band = { lo: a.p25, hi: a.median, basis: 'asking' }
  return { asking: a, ended: e, band, values: { asking, ended } }
}

/**
 * The chart's upper edge: Tukey's far-out fence (Q3 + 3·IQR), not the maximum. Every real search
 * has the one listing at ten times the going rate, and an axis stretched to reach it puts the
 * whole market in its first two bars. Values beyond the fence are counted in the last bin, which
 * the chart labels as open ("≥ …").
 */
export function chartRange(values) {
  const v = values.slice().sort((a, b) => a - b)
  if (!v.length) return null
  const q1 = quantile(v, 0.25)
  const q3 = quantile(v, 0.75)
  const fence = q3 + 3 * (q3 - q1)
  const hi = q3 > q1 && fence < v[v.length - 1] ? fence : v[v.length - 1]
  return { lo: v[0], hi, clipped: v.filter((x) => x > hi).length }
}

/** Equal-width histogram bins over [lo, hi], for the market chart. Out-of-range values clamp. */
export function histogram(values, lo, hi, bins = 12) {
  const out = Array.from({ length: bins }, (_, i) => ({ lo: lo + ((hi - lo) * i) / bins, hi: lo + ((hi - lo) * (i + 1)) / bins, n: 0 }))
  if (!(hi > lo)) return out
  for (const v of values) {
    const i = Math.min(bins - 1, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * bins)))
    out[i].n += 1
  }
  return out
}

// ── safety ──────────────────────────────────────────────────────────────────────────────────

/**
 * Only absolute http(s) URLs become links. The data is scraped or imported and therefore
 * hostile until proven otherwise: `javascript:`, `data:` and protocol-relative `//evil.example`
 * all fail here. (The same rule as the extension's render-safety.js, re-stated rather than
 * imported, because this app does not import the core.)
 */
export function safeHref(url) {
  const raw = String(url ?? '').trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}
