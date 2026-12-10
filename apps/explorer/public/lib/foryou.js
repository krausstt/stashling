/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Für dich" — the Entdecken feed. Pure: data in, an ordered list of cards out; no DOM, no
 * clock, no Math.random. The page renders what this returns and nothing else.
 *
 * One card is one idea about one to three items: a cross-source connection, a theme, a price
 * moment, a creator, something from the stack, something new, something saved long ago. Each
 * candidate gets an interestingness score from its own evidence, plus a small jitter seeded by
 * the day — so a feed is the same all day and different tomorrow. The feed is then picked
 * greedily: best first, a kind (drop and deal count as one, "price") at most once in any four
 * cards while another is left, never an item twice. The owner's verdicts (👍/👎) hide a card for good, nudge its kind up or down, and
 * export as bench data (type stashling-judgments).
 *
 * Every hook sentence is built from observed fields only. Where the data cannot say something
 * (why two things connect beyond their shared words), the card shows the words and lets the
 * owner judge, rather than claiming more.
 */

const DAY = 864e5
/** How much each card already shown of a kind lowers the next one of that kind. */
const DECAY = 0.05
/** Rediscovery candidates a day offers; the rest are spare (shown only when voted 👍). */
const AGAIN_PER_DAY = 40

/** Card kinds, in the order the legend lists them. */
export const KINDS = Object.freeze(['bridge', 'theme', 'drop', 'deal', 'stack', 'creator', 'fresh', 'moment', 'again'])

export const KIND_LABEL = Object.freeze({
  bridge: 'Verbindung', theme: 'Thema', drop: 'Preis gesunken', deal: 'Günstig', stack: 'Entscheiden',
  creator: 'Creator', fresh: 'Neu', moment: 'Status', again: 'Wiederentdeckt',
})

const NOUN = {
  kleinanzeigen: ['Deine', 'Kleinanzeigen-Anzeige'],
  makerworld: ['Dein', 'MakerWorld-Modell'],
  youtube: ['Dein', 'YouTube-Video'],
  openbrowsertabs: ['Dein', 'gespeicherter Link'],
}
/** "Deine Kleinanzeigen-Anzeige": the item's source, the one fact every item records. */
const nounOf = (it) => (NOUN[it?.source] ?? ['Dein', 'Eintrag']).join(' ')
/** "eine Kleinanzeigen-Anzeige". */
const aNounOf = (it) => { const [art, noun] = NOUN[it?.source] ?? ['Dein', 'Eintrag']; return `${art === 'Deine' ? 'eine' : 'ein'} ${noun}` }
/** "ein ähnliches YouTube-Video", for what arrived beside an old item. */
const SIMILAR_ART = { kleinanzeigen: 'eine ähnliche', makerworld: 'ein ähnliches', youtube: 'ein ähnliches', openbrowsertabs: 'ein ähnlicher' }
const similarOf = (it) => (SIMILAR_ART[it?.source] && NOUN[it.source] ? `${SIMILAR_ART[it.source]} ${NOUN[it.source][1]}` : 'Ähnliches')
/** The first variant, then the others that differ from it and from each other; empty ones dropped. */
const variants = (...list) => [...new Set(list.filter((s) => typeof s === 'string' && s))]

// ── determinism ─────────────────────────────────────────────────────────────────────────────

/** FNV-1a, 32 bit. Stable across engines; enough to spread keys. */
export function hash32(str) {
  let h = 0x811c9dc5
  const s = String(str)
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** A number in [0, 1) that depends only on the seed and the key. */
export function unit(seed, key) {
  // One extra avalanche round: FNV alone leaves neighbouring keys close together.
  let x = hash32(`${seed}|${key}`)
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d) >>> 0
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b) >>> 0
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}

/** The local calendar day, YYYY-MM-DD: the feed's seed. */
export function dayKey(at) {
  const d = new Date(at)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// ── wording ─────────────────────────────────────────────────────────────────────────────────

/** "vor 3 Tagen", "vor 5 Wochen", "vor 11 Monaten", "vor über einem Jahr". */
export function ago(ms) {
  const d = Math.max(0, Math.round(ms / DAY))
  if (d <= 0) return 'heute'
  if (d === 1) return 'gestern'
  if (d < 14) return `vor ${d} Tagen`
  if (d < 60) return `vor ${Math.round(d / 7)} Wochen`
  if (d < 365) return `vor ${Math.round(d / 30)} Monaten`
  return 'vor über einem Jahr'
}

/** A duration after "seit": "3 Tagen", "einem Monat", "5 Wochen", "über einem Jahr". */
export function since(ms) {
  const d = Math.max(1, Math.round(ms / DAY))
  if (d === 1) return 'einem Tag'
  if (d < 14) return `${d} Tagen`
  if (d < 60) return `${Math.round(d / 7)} Wochen`
  if (d < 365) return Math.round(d / 30) === 1 ? 'einem Monat' : `${Math.round(d / 30)} Monaten`
  return 'über einem Jahr'
}

const euro = (cents) => `${(cents / 100).toLocaleString('de-DE', { maximumFractionDigits: cents % 100 ? 2 : 0 })} €`

/** The shared words behind an edge: from `term:` evidence, else from its "…: a, b" reasons. */
export function termsOf(edge) {
  const out = []
  const add = (t) => { const v = String(t).trim(); if (v && !out.includes(v)) out.push(v) }
  for (const e of Array.isArray(edge?.evidence) ? edge.evidence : []) {
    const m = /^(?:term|topic|tag):(.+)$/.exec(String(e))
    if (m) add(m[1])
  }
  if (!out.length) {
    const why = Array.isArray(edge?.why) ? edge.why : edge?.why ? [edge.why] : []
    for (const w of why) {
      const i = String(w).indexOf(':')
      if (i > 0) for (const t of String(w).slice(i + 1).split(',')) add(t)
    }
  }
  return out.slice(0, 5)
}

/** The aha line: what the two share, in their own words, when the edge names them. */
function pairHook(a, b, terms) {
  const [artA, nounA] = NOUN[a.source] ?? ['Dein', 'Eintrag']
  const [artB, nounB] = NOUN[b.source] ?? ['Dein', 'Eintrag']
  const both = `${artA} ${nounA} und ${artB.toLowerCase()} ${nounB}`
  return terms.length ? `${both}: beide „${terms.slice(0, 3).join(' · ')}“` : `${both} haben etwas gemeinsam`
}

// ── candidates ──────────────────────────────────────────────────────────────────────────────

const hasPic = (it) => typeof it?.thumb?.url === 'string' && it.thumb.url.length > 0
/**
 * The platform's own "deleted" status prefix ("Gelöscht • …") left in a stored title. The
 * Kleinanzeigen connector strips that structural span and records `saleState: 'deleted'`; a title
 * that still starts with it (word + bullet) came through a path that kept the span as text, and
 * says the same thing. A seller's own wording has no bullet after the word.
 */
const DELETED_PREFIX = /^\s*gel(?:ö|oe)scht\s*[•·]/i
/** Gone: the liveness says so, or the title carries the platform's deleted prefix. */
export const isGone = (it) => it?.liveness?.state === 'gone'
  || (it?.source === 'kleinanzeigen' && DELETED_PREFIX.test(String(it?.title ?? '')))
/**
 * Doubtful: the liveness says live but the last sale state recorded says deleted. The two
 * disagree, so the feed claims neither: no price moment, no rediscovery, no "nicht mehr online".
 */
const isDoubtful = (it) => !isGone(it) && it?.ext?.saleState === 'deleted'
const clamp01 = (x) => Math.max(0, Math.min(1, x))

/** A deal must save at least this much against a median of at least DEAL_MIN_REF: 3 € off a 12 € median is no news. */
export const DEAL_MIN_SAVING = 1500
export const DEAL_MIN_REF = 3000
/**
 * A price cut the seller states (not one Stashling watched) earns a card only when it is a real
 * cut: at least this share AND this much money. −3 % off 180 € is a rounding, not news.
 */
export const STATED_DROP_MIN_PCT = 10
export const STATED_DROP_MIN_CENTS = 1000

/** What the stack asks, in the source's own verb. */
const STACK_ASK = {
  youtube: 'Ansehen — oder loslassen?',
  makerworld: 'Drucken — oder loslassen?',
  kleinanzeigen: 'Kaufen — oder verwerfen?',
  openbrowsertabs: 'Lesen — oder loslassen?',
}

/**
 * What deciding on a stack item costs, from the one field that records it: a video's length, a
 * model's shortest print. '' when neither is recorded. Without a capture time (videos captured
 * before Stashling recorded one) this is what tells two stack cards apart.
 */
export function stackSize(it) {
  const sec = Number(it?.metrics?.durationSec)
  if (it?.source === 'youtube' && Number.isFinite(sec) && sec > 0) {
    const min = Math.round(sec / 60)
    return min < 1 ? 'Ein Video unter einer Minute' : min === 1 ? 'Ein Video von einer Minute' : min < 120 ? `${min} Minuten Video` : `${Math.round(min / 60)} Stunden Video`
  }
  const h = Number(it?.metrics?.minPrintTimeHours)
  if (it?.source === 'makerworld' && Number.isFinite(h) && h > 0) {
    return h < 1 ? 'Unter einer Stunde Druckzeit' : `Ab ${Math.round(h)} ${Math.round(h) === 1 ? 'Stunde' : 'Stunden'} Druckzeit`
  }
  return ''
}

/**
 * Every card the data can back, unranked.
 *
 * ctx: { items, graph (fitGraph's result or null), market (fitMarket's or null),
 *        signals: Map id → signalsOf(...), now, seed }
 * Each candidate: { key, kind, ids, pool?, need?, base, hook, sub, terms, about, primary }
 *   ids   — the items it is about, fixed (pairs, single items)
 *   pool  — for mosaics: members to choose up to three unused ones from, best first
 */
export function candidates(ctx) {
  const items = ctx.items ?? []
  const byId = new Map(items.map((i) => [i.id, i]))
  const g = ctx.graph ?? null
  const M = ctx.market ?? null
  const sig = ctx.signals ?? new Map()
  const now = Number(ctx.now) || 0
  const seed = ctx.seed ?? dayKey(now)
  const out = []

  // ── bridges: the graph's own digest first, then any strong cross-source neighbour ──
  const pairs = new Set()
  const pairKey = (x, y) => [x, y].sort().join('⟷')
  const addPair = (a, b, edge, base, digest, strong) => {
    if (!a || !b || a.id === b.id || a.source === b.source) return
    const k = pairKey(a.id, b.id)
    if (pairs.has(k)) return
    pairs.add(k)
    const terms = termsOf(edge)
    const pics = Number(hasPic(a)) + Number(hasPic(b))
    // A connection to a listing that is gone, or without pictures, is a weaker moment.
    const gone = Number(isGone(a)) + Number(isGone(b))
    const why = Array.isArray(edge.why) ? edge.why.join(' · ') : edge.why ?? ''
    // One shared word is usually a coincidence; two or more, or a strong edge, is a connection.
    const words = terms.length >= 2 ? 0.08 : terms.length === 1 && !strong ? -0.15 : 0
    out.push({
      key: `bridge:${k}`, kind: 'bridge', ids: [a.id, b.id], primary: a.id,
      base: base + 0.04 * pics - 0.06 * (2 - pics) - 0.12 * gone + words,
      hook: pairHook(a, b, terms),
      // The hook names up to three shared words; the sub carries only what it could not.
      sub: terms.length > 3 ? `und ${terms.slice(3).join(' · ')}` : terms.length ? '' : why,
      terms,
      about: {
        edge: { src: a.id, dst: b.id, type: edge.type ?? (Array.isArray(edge.types) ? edge.types.join('+') : null), why: edge.why ?? null, terms },
        digest: Boolean(digest),
      },
    })
  }
  for (const e of g?.digest?.bridges ?? []) {
    const s = Number(e?.surprise)
    addPair(byId.get(e?.src), byId.get(e?.dst), e, 0.62 + 0.15 * clamp01((Number.isFinite(s) ? s : 1) / 2) + 0.05 * clamp01(Number(e?.weight) || 0), true, Number(e?.weight) >= 0.8)
  }
  for (const e of g?.digest?.newConnections ?? []) {
    addPair(byId.get(e?.src), byId.get(e?.dst), e, 0.66, true, Number(e?.weight) >= 0.8)
  }
  for (const [id, rel] of Object.entries(g?.related ?? {})) {
    const a = byId.get(id)
    if (!a || !Array.isArray(rel)) continue
    for (const r of rel) {
      const b = byId.get(r?.id)
      const score = Number(r?.score)
      // Below about half the top score a cross-source neighbour is mostly one shared word.
      if (!b || !(score >= 0.5)) continue
      addPair(a, b, r, 0.3 + 0.25 * clamp01(score / 1.5), false, score >= 1.2)
    }
  }

  // ── themes: coherent communities, as a mosaic ──
  const emerging = new Map((g?.digest?.emerging ?? []).map((c) => [c?.id, Number(c?.growth) || 0]))
  const baselineAt = baseline(items)
  // New means new NOW: a collection that stopped growing a fortnight ago has nothing new today.
  const recentlyNew = (it) => {
    const f = Number(it?.times?.firstSeenAt) || 0
    return f > baselineAt && now - f < 7 * DAY && now >= f
  }
  /** Added within the last month, after the first day of collecting. */
  const recentlyAdded = (it) => {
    const f = Number(it?.times?.firstSeenAt) || 0
    return f > baselineAt && now - f < 30 * DAY && now >= f
  }
  /** id → the label of the first coherent theme it belongs to: a recorded fact a card may name. */
  const themeOf = new Map()
  for (const c of g?.communities ?? []) {
    if (!c || c.coherent === false || !Array.isArray(c.members) || c.members.length < 4) continue
    const label = String(c.label ?? '').trim()
    if (label) for (const m of c.members) if (!themeOf.has(m)) themeOf.set(m, label)
  }
  for (const c of g?.communities ?? []) {
    if (!c || c.coherent === false) continue
    const members = (Array.isArray(c.members) ? c.members : []).filter((m) => byId.has(m))
    if (members.length < 4) continue
    const shown = (Array.isArray(c.shown) ? c.shown : []).filter((m) => byId.has(m))
    const pool = orderPool([...new Set([...shown, ...members])].map((m) => byId.get(m)))
    const sources = new Set(members.map((m) => byId.get(m).source))
    const fresh = members.filter((m) => recentlyNew(byId.get(m))).length
    const growth = Math.max(emerging.get(c.id) ?? 0, fresh)
    const label = String(c.label ?? '').trim() || (Array.isArray(c.terms) ? c.terms.join(' · ') : '')
    if (!label) continue
    out.push({
      key: `theme:${c.id}`, kind: 'theme', ids: [], pool, need: 3, primary: null,
      // Growth counts by its share: three new in a theme of eight is news, three in 150 is not.
      base: 0.32 + 0.12 * clamp01(Math.log(members.length) / Math.log(150)) + (sources.size > 1 ? 0.1 : 0)
        + 0.18 * clamp01((growth / members.length) * 3),
      hook: `Du sammelst „${label}“: ${members.length} Einträge${growth ? `, ${growth} neu` : ''}`,
      sub: sources.size > 1 ? `Quer durch ${sources.size} Quellen` : '',
      terms: Array.isArray(c.terms) ? c.terms.slice(0, 5) : [],
      about: { theme: { id: c.id, label, terms: Array.isArray(c.terms) ? c.terms : [] } },
    })
  }

  // ── creators: the same person, again and again ──
  const creators = new Map()
  for (const it of items) {
    const name = it.byline?.name
    if (typeof name !== 'string' || !name.trim()) continue
    const k = `${it.source}:${name.trim()}`
    if (!creators.has(k)) creators.set(k, [])
    creators.get(k).push(it)
  }
  for (const [k, list] of creators) {
    if (list.length < 4) continue
    const it0 = list[0]
    const verb = it0.source === 'makerworld' ? `Modelle von ${it0.byline.name.trim()} geliked`
      : it0.source === 'youtube' ? `Videos von ${it0.byline.name.trim()} gespeichert`
        : `Einträge von ${it0.byline.name.trim()} gesammelt`
    // That the owner collects one creator a lot is something they know (the owner's verdict on such
    // a card was 👎). Only something new from that creator lately makes it news.
    const recent = list.filter(recentlyAdded)
    out.push({
      key: `creator:${k}`, kind: 'creator', ids: [], pool: orderPool([...recent, ...list.filter((it) => !recent.includes(it))]), need: 3, primary: null,
      base: 0.14 + 0.08 * clamp01((list.length - 4) / 12) + (recent.length ? 0.24 + 0.1 * clamp01(recent.length / 3) : 0),
      hook: `Du hast ${list.length} ${verb}`,
      sub: recent.length ? `${recent.length} davon neu in den letzten 30 Tagen` : '',
      terms: [],
      about: { creator: { source: it0.source, name: it0.byline.name.trim() } },
    })
  }

  // ── single items: price moments, deals, the stack, new things, old things ──
  const stack = new Set(g?.stack ?? [])
  const agePool = []
  for (const it of items) {
    const s = sig.get(it.id) ?? {}
    const m = M?.byItem?.[it.id]
    // `hook` may be a list: the sentence, then variants that each add a recorded fact. buildFeed
    // takes the first one no nearby card already says (HOOK_WINDOW).
    const single = (kind, base, hook, sub, about = {}, tier = 0) => out.push({
      key: `${kind}:${it.id}`, kind, ids: [it.id], primary: it.id, base: base + (hasPic(it) ? 0.04 : -0.1),
      hook: Array.isArray(hook) ? hook[0] : hook, ...(Array.isArray(hook) && hook.length > 1 ? { hooks: hook } : {}),
      sub, terms: [], tier, about: { signal: kind, ...about },
    })
    const theme = themeOf.get(it.id) ?? ''
    const price = it.metrics?.priceCents
    const r = m?.priceRating
    const saving = r && Number.isFinite(r.refCents) && typeof price === 'number' ? r.refCents - price : 0
    const first = Number(it.times?.firstSeenAt) || 0
    // How long it has been collected, from the one field that records it; "mindestens" when it was
    // captured on the first day of collecting and may have been saved long before.
    const held = first > 0 && now > first ? `${first <= baselineAt ? 'mindestens ' : ''}${since(now - first)}` : ''
    // The stack card says what is recorded about THIS item, so three of them do not read alike.
    const stackFacts = [themeOf.has(it.id) ? `Thema „${themeOf.get(it.id)}“` : '', typeof price === 'number' && !isDoubtful(it) ? euro(price) : ''].filter(Boolean)
    const ask = `Aus dem Stapel der Sieben${stackFacts.length ? ` · ${stackFacts.join(' · ')}` : ''}. ${STACK_ASK[it.source] ?? 'Behalten — oder loslassen?'}`
    // Two stack items captured the same week wait equally long: the variants add what else is
    // recorded (the source, what deciding costs, the price, the theme) so they do not read alike.
    const size = stackSize(it)
    const priceText = typeof price === 'number' && !isDoubtful(it) ? euro(price) : ''
    const stackHook = held
      ? variants(`Wartet seit ${held} auf deine Entscheidung`, `${nounOf(it)} wartet seit ${held} auf deine Entscheidung`,
        size && `${size} — wartet seit ${held} auf deine Entscheidung`, priceText && `${priceText} — wartet seit ${held} auf deine Entscheidung`,
        theme && `Aus „${theme}“: wartet seit ${held} auf deine Entscheidung`)
      : variants(size ? `${size} — wartet auf deine Entscheidung` : 'Wartet auf deine Entscheidung', `${nounOf(it)} wartet auf deine Entscheidung`,
        priceText && `${priceText} — wartet auf deine Entscheidung`, theme && `Aus „${theme}“: wartet auf deine Entscheidung`)
    if (isDoubtful(it)) {
      if (stack.has(it.id)) single('stack', 0.55, stackHook, ask)
      continue
    }
    const p = s.priceDrop
    const observedDrop = Boolean(p && p.at && !p.shown)
    const meaningful = p && (observedDrop || (Number(p.pct) >= STATED_DROP_MIN_PCT && Number(p.from) - Number(p.to) >= STATED_DROP_MIN_CENTS))
    const statedDrop = () => {
      single('drop', 0.3 + 0.1 * clamp01(p.pct / 40),
        variants(`Laut Anzeige reduziert: −${p.pct} %`, `Laut Anzeige reduziert: −${p.pct} %, ${euro(p.from - p.to)} weniger`, theme && `Laut Anzeige reduziert: −${p.pct} % in „${theme}“`),
        `Der Verkäufer nennt ${euro(p.from)} als alten Preis`,
        { pct: p.pct, price: { from: p.from, to: p.to, observed: false } })
      // A claim, not an observation: a few are worth showing, a feed full of them is not (CAPS).
      out[out.length - 1].cap = 'drop:stated'
    }
    // A stated cut below the bar is no moment: its card is spare (shown only when voted 👍), and
    // the item falls through to what else it is (a deal, the stack…).
    if (p && !meaningful && !isGone(it)) { statedDrop(); out[out.length - 1].spare = true }
    if (meaningful && !isGone(it)) {
      // A drop Stashling watched happen (an event with a time) is news; a struck-through price the
      // seller states is a claim. Both say where they come from, and the observed ones rank first
      // (tier) whatever the day's jitter. `about.price` is the one old price the card shows.
      if (observedDrop) {
        const recent = now - p.at < 14 * DAY
        single('drop', 0.5 + 0.2 * clamp01(p.pct / 40) + (recent ? 0.1 : 0),
          variants(`Preis gesunken: −${p.pct} %`, `Preis gesunken: −${p.pct} %, ${euro(p.from - p.to)} weniger`, theme && `Preis gesunken: −${p.pct} % in „${theme}“`),
          `Beobachtet ${ago(now - p.at)}: ${euro(p.from)} → ${euro(p.to)}`,
          { pct: p.pct, price: { from: p.from, to: p.to, observed: true } }, 1)
      } else {
        statedDrop()
      }
    } else if (r && !m.accessory?.is && !isGone(it) && (r.label === 'very-low' || r.label === 'low')
        && Number(r.vsMedianPct) < 0 && r.refCents >= DEAL_MIN_REF && saving >= DEAL_MIN_SAVING) {
      const pct = Math.abs(Number(r.vsMedianPct))
      single('deal', (r.label === 'very-low' ? 0.5 : 0.42) + 0.1 * clamp01(pct / 50) + 0.08 * clamp01(saving / 20000),
        variants(`Günstig: ${euro(saving)} unter dem Median`, `Günstig: ${euro(saving)} unter dem Median (−${pct} %)`),
        `Median ${euro(r.refCents)} aus ${Number(r.n) || 'mehreren'} ähnlichen Anzeigen (−${pct} %)`,
        { rating: r.label, savingCents: saving })
    } else if (stack.has(it.id)) {
      single('stack', 0.55, stackHook, ask)
    } else if (s.reserved && !isGone(it)) {
      // "Noch online" only with the time it was checked; otherwise only when it was last seen so.
      const checked = Number(it.liveness?.checkedAt) || 0
      const seen = Number(it.times?.lastSeenAt) || 0
      // A check older than a week says how it WAS, not that it still is (on the owner's box the
      // checks behind these cards were up to three months old).
      const fresh = now - checked <= 7 * DAY
      const when = it.liveness?.state === 'live' && checked > 0 && checked <= now
        ? fresh ? `Noch online, geprüft ${ago(now - checked)} — aber reserviert. Vielleicht fällt es zurück.`
          : `Bei der Prüfung ${ago(now - checked)} noch online, schon reserviert.`
        : seen > 0 && seen <= now ? `Zuletzt gesehen ${ago(now - seen)}, da schon reserviert.` : ''
      // Without a time it says only that it was recorded so: weaker than one with a time.
      single('moment', when ? 0.5 : 0.38,
        variants('Reserviert — jemand war schneller?', priceText && `Reserviert bei ${priceText} — jemand war schneller?`,
          theme && `Reserviert, aus „${theme}“ — jemand war schneller?`),
        when || 'Als reserviert erfasst.', {}, when ? 1 : 0)
      // The same question for every reserved ad: two a day (CAPS).
      out[out.length - 1].cap = 'moment:reserved'
    } else if (recentlyNew(it)) {
      single('fresh', 0.42 + 0.15 * clamp01(1 - (now - it.times.firstSeenAt) / (7 * DAY)),
        variants('Neu in deiner Sammlung', `Neu in deiner Sammlung: ${aNounOf(it)}`,
          theme && `Neu in deinem Thema „${theme}“`),
        `zuerst gesehen ${ago(now - it.times.firstSeenAt)}`)
    } else if (isGone(it) && it.source === 'kleinanzeigen' && typeof price === 'number') {
      single('moment', 0.28, variants('Nicht mehr online', theme && `Nicht mehr online, aus „${theme}“`), `Zuletzt verlangt: ${euro(price)}`)
      // One sentence for every ended ad: with the other kinds capped they filled a quarter of the feed.
      out[out.length - 1].cap = 'moment:gone'
    } else if (hasPic(it) && !isGone(it) && Number(it.times?.firstSeenAt) > 0 && now - it.times.firstSeenAt > 30 * DAY) {
      agePool.push(it)
    }
  }
  // Rediscovery: an old item earns a card only with something recorded to say about it now — a
  // related item that arrived since, a price that moved since its first capture, or the theme it
  // belongs to. Its age alone is the same sentence on every card. A handful per day, so it rotates.
  const events = ctx.events instanceof Map ? ctx.events : new Map()
  const withFact = []
  for (const it of agePool) {
    const f = againFact(it)
    if (f) withFact.push([it, f])
  }
  withFact.sort(([a], [b]) => unit(seed, `again:${a.id}`) - unit(seed, `again:${b.id}`) || (a.id < b.id ? -1 : 1))
  // Beyond the day's handful a card is `spare`: buildFeed shows it only when the owner voted it 👍
  // (an up-voted card stays eligible every day, not only on days the rotation picks it).
  for (const [n, [it, f]] of withFact.entries()) {
    // firstSeenAt is when Stashling first captured it, not when it was saved or liked (no field
    // records that). Captured on the first day of collecting, it may have been saved long before:
    // "mindestens".
    const age = now - it.times.firstSeenAt
    const held = `${it.times.firstSeenAt <= baselineAt ? 'mindestens ' : ''}${since(age)}`
    const checked = Number(it.liveness?.checkedAt) || 0
    const online = it.liveness?.state === 'live' && checked > 0 && checked <= now ? `noch online, geprüft ${ago(now - checked)}` : ''
    const card = {
      key: `again:${it.id}`, kind: 'again', ids: [it.id], primary: it.id,
      base: 0.2 + 0.15 * clamp01(age / (365 * DAY)) + (f.related ? 0.12 : f.price ? 0.08 : 0),
      terms: [], about: { signal: 'again', fact: f.related ? 'related' : f.price ? 'price' : 'theme' },
      ...(n >= AGAIN_PER_DAY ? { spare: true } : {}),
    }
    // The variants add a recorded fact each (the sources, the shared words, the theme), so four
    // rediscoveries of the same age do not read alike.
    let hooks
    if (f.related) {
      // Shown side by side: the old one and what just arrived that resembles it.
      card.ids = [it.id, f.related.id]
      const words = f.terms.slice(0, 2).join(' · ')
      hooks = variants(`Seit ${held} in deiner Sammlung — jetzt kam Ähnliches dazu`,
        `${nounOf(it)} seit ${held} — jetzt kam ${similarOf(f.related)} dazu`,
        words && `Seit ${held} in deiner Sammlung — jetzt kam mehr zu „${words}“ dazu`,
        themeOf.has(it.id) && `Seit ${held} in „${themeOf.get(it.id)}“ — jetzt kam Ähnliches dazu`)
      card.sub = [`Neu ${ago(now - f.related.times.firstSeenAt)}`, f.terms.length ? `beide „${f.terms.slice(0, 3).join(' · ')}“` : ''].filter(Boolean).join(' · ')
      card.about.related = f.related.id
    } else if (f.price) {
      const up = f.price.to > f.price.from
      const pct = Math.round(Math.abs(f.price.to / f.price.from - 1) * 100)
      hooks = variants(`Preis ${up ? 'gestiegen' : 'gesunken'}, seit es in deiner Sammlung ist`,
        `Preis ${up ? 'gestiegen' : 'gesunken'} um ${pct} %, seit es in deiner Sammlung ist`)
      card.sub = [`${euro(f.price.from)} → ${euro(f.price.to)}`, `seit ${held}`, online].filter(Boolean).join(' · ')
      card.about.price = { ...f.price, observed: true }
    } else {
      hooks = variants(`Aus deinem Thema „${f.theme}“`, `${nounOf(it)} aus deinem Thema „${f.theme}“`,
        `Aus deinem Thema „${f.theme}“, seit ${held} gesammelt`)
      card.sub = [`Seit ${held} in deiner Sammlung`, online].filter(Boolean).join(' · ')
    }
    card.hook = hooks[0]
    if (hooks.length > 1) card.hooks = hooks
    out.push(card)
  }
  return out

  /** What is recorded about an old item that is worth saying today, strongest first; null for nothing. */
  function againFact(it) {
    const f0 = Number(it.times?.firstSeenAt) || 0
    for (const r of Array.isArray(g?.related?.[it.id]) ? g.related[it.id] : []) {
      const b = byId.get(r?.id)
      if (!b || !(Number(r?.score) >= 0.5) || isGone(b) || !recentlyAdded(b)) continue
      if (Number(b.times.firstSeenAt) > f0 + DAY) return { related: b, terms: termsOf(r) }
    }
    const ch = (events.get(it.id) ?? []).filter((e) => e?.kind === 'metric' && e.key === 'priceCents' && Number.isFinite(e.from) && Number.isFinite(e.to))
    const price = it.metrics?.priceCents
    if (ch.length && typeof price === 'number' && ch[0].from !== price) return { price: { from: ch[0].from, to: price } }
    if (themeOf.has(it.id)) return { theme: themeOf.get(it.id) }
    return null
  }
}

/** The same baseline rule as model.js baselineOf: the first day of collecting is not "new". */
function baseline(items) {
  let min = Infinity
  for (const it of items) {
    const f = Number(it.times?.firstSeenAt) || 0
    if (f && f < min) min = f
  }
  return Number.isFinite(min) ? min + DAY : 0
}

/** Mosaic members: with a picture first, then alternating sources, order otherwise kept. */
function orderPool(list) {
  const withPic = list.filter(hasPic)
  const rest = list.filter((it) => !hasPic(it))
  const bySrc = new Map()
  for (const it of withPic) {
    if (!bySrc.has(it.source)) bySrc.set(it.source, [])
    bySrc.get(it.source).push(it)
  }
  const lanes = [...bySrc.values()]
  const mixed = []
  for (let i = 0; mixed.length < withPic.length; i++) for (const l of lanes) if (l[i]) mixed.push(l[i])
  return [...mixed, ...rest].map((it) => it.id)
}

// ── the feed ────────────────────────────────────────────────────────────────────────────────

/**
 * Rank and pick. opts:
 *   seed       — the day (dayKey); same seed, same feed
 *   judgments  — the owner's verdicts so far (latest per key wins)
 *   seenBefore — Set of card keys shown on an EARLIER day: pushed down, so tomorrow is fresh
 *   limit      — how many cards at most
 */
export function buildFeed(cands, { seed = '', judgments = [], seenBefore = new Set(), limit = 120, caps = CAPS } = {}) {
  const verdict = latestVerdicts(judgments)
  const affinity = {}
  for (const j of verdict.values()) affinity[j.kind] = (affinity[j.kind] ?? 0) + (j.verdict === 'up' ? 0.05 : -0.05)
  const scored = []
  // 👍 keeps a card eligible: no cap stops it and it does not use up a cap's places; it is still
  // shown at most once (seenKeys), never with an item already shown, never beside the same hook.
  const isUp = (c) => verdict.get(c.key)?.verdict === 'up'
  const seenKeys = new Set()
  for (const c of cands) {
    if (verdict.get(c.key)?.verdict === 'down') continue
    if (c.spare && !isUp(c)) continue
    if (seenKeys.has(c.key)) continue
    seenKeys.add(c.key)
    const aff = Math.max(-0.15, Math.min(0.15, affinity[c.kind] ?? 0))
    const score = c.base + aff + 0.3 * unit(seed, c.key) - (seenBefore.has(c.key) ? 0.15 : 0)
    scored.push({ ...c, score: Math.round(score * 1e6) / 1e6 })
  }
  scored.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

  const used = new Set()
  const feed = []
  const picked = {}
  let last = ''
  const capped = {}
  const capOf = (c) => c.cap ?? c.kind
  const fit = (c) => {
    // A capped group never reopens (counts only grow), so a skipped card never fits again.
    if (!isUp(c) && Number.isFinite(caps?.[capOf(c)]) && (capped[capOf(c)] ?? 0) >= caps[capOf(c)]) return null
    if (c.pool) {
      const pick = []
      for (const id of c.pool) {
        if (!used.has(id)) pick.push(id)
        if (pick.length === 3) break
      }
      return pick.length >= (c.need ?? 3) ? pick : null
    }
    return c.ids.every((id) => !used.has(id)) ? c.ids : null
  }
  // Each card of a kind already in the feed costs the next one of that kind a little, so two
  // strong kinds cannot simply take turns for the whole feed.
  // Within a kind the order never changes (the decay is the same for all of it), so the best card
  // is always the head of some kind's lane: compare at most one card per kind per pick. A card
  // that no longer fits never fits again (items only get used), so a lane head only moves forward.
  const eff = (c) => c.score - DECAY * (picked[c.kind] ?? 0)
  const rank = new Map(scored.map((c, i) => [c, i]))
  const lanes = new Map()
  for (const c of scored) {
    if (!lanes.has(c.kind)) lanes.set(c.kind, { list: [], at: 0 })
    lanes.get(c.kind).list.push(c)
  }
  // A higher tier goes first within its kind, whatever the jitter (observed drops before stated ones).
  for (const lane of lanes.values()) {
    const at = new Map(lane.list.map((c, i) => [c, i]))
    lane.list.sort((a, b) => (b.tier ?? 0) - (a.tier ?? 0) || at.get(a) - at.get(b))
  }
  const head = (lane) => {
    while (lane.at < lane.list.length) {
      const ids = fit(lane.list[lane.at])
      if (ids) return [lane.list[lane.at], ids]
      lane.at += 1
    }
    return null
  }
  const better = (a, b) => eff(a) > eff(b) || (eff(a) === eff(b) && rank.get(a) < rank.get(b))
  // Diversity over a window: a family may come back only after WINDOW - 1 other cards, while
  // another family is left; failing that, at least never twice in a row; failing that, anything.
  const recent = []
  // The same sentence twice on one screen reads as a glitch: a card says the first of its hooks
  // (the sentence, then variants that each add a recorded fact) not yet said in this feed, else the
  // first not said in the last HOOK_WINDOW - 1 cards; with none left it waits (hookOf null).
  const saidEver = new Set()
  const saidNear = []
  const hookOf = (c) => {
    const list = (Array.isArray(c.hooks) && c.hooks.length ? c.hooks : [c.hook]).filter((h) => typeof h === 'string' && h)
    if (!list.length) return c.hook ?? ''   // nothing said, nothing to repeat
    return list.find((h) => !saidEver.has(h)) ?? list.find((h) => !saidNear.includes(h)) ?? null
  }
  while (feed.length < limit) {
    const best = [null, null, null]   // [window-clean, not-last, any]
    const waiting = []
    for (const [kind, lane] of lanes) {
      const hd = head(lane)
      if (!hd) continue
      const hook = hookOf(hd[0])
      if (hook == null) { waiting.push(lane); continue }
      const fam = FAMILY[kind] ?? kind
      const tier = !recent.includes(fam) ? 0 : fam !== last ? 1 : 2
      if (!best[tier] || better(hd[0], best[tier].hd[0])) best[tier] = { hd, lane, hook }
    }
    const pick = best[0] ?? best[1] ?? best[2]
    if (!pick) {
      // Only cards that would repeat a nearby sentence are left: they are dropped, not crowded in.
      if (!waiting.length) break
      for (const lane of waiting) lane.at += 1
      continue
    }
    const [c, ids] = pick.hd
    pick.lane.at += 1
    for (const id of ids) used.add(id)
    feed.push({ ...c, ...(pick.hook ? { hook: pick.hook } : {}), ids, primary: c.primary ?? ids[0] })
    if (pick.hook) saidEver.add(pick.hook)
    saidNear.push(pick.hook || '')
    if (saidNear.length > HOOK_WINDOW - 1) saidNear.shift()
    picked[c.kind] = (picked[c.kind] ?? 0) + 1
    if (!isUp(c)) capped[capOf(c)] = (capped[capOf(c)] ?? 0) + 1
    last = FAMILY[c.kind] ?? c.kind
    recent.push(last)
    if (recent.length > WINDOW - 1) recent.shift()
  }
  return feed
}

/**
 * No two cards within this many share a hook sentence: two screens of cards on a phone, more than
 * one on a desktop (a card is 300–450 px tall).
 */
export const HOOK_WINDOW = 8

/** Kinds that read as the same thing to the eye: a price drop and a cheap listing are both "price". */
const FAMILY = { drop: 'price', deal: 'price' }
/** In any WINDOW consecutive cards a family appears at most once, while the rest of the feed allows it. */
export const WINDOW = 4
/**
 * At most this many cards of a group in one feed (a card's group is its `cap`, else its kind).
 * Each is a kind that repeats one shape of sentence: rediscovery, the stack, a creator the owner
 * already knows they like, price cuts a seller states but Stashling did not watch happen, ads
 * that ended ("Nicht mehr online" says the same of each) and reserved ads (the same question of
 * each). A card the owner voted 👍 is exempt (buildFeed).
 */
export const CAPS = Object.freeze({ again: 4, stack: 3, creator: 2, 'drop:stated': 4, 'moment:gone': 6, 'moment:reserved': 2 })

/**
 * Which cards were actually looked at: a card counts as seen once it stayed in view for `minMs`
 * (not merely rendered below the fold). Pure: the page feeds it times; it keeps no clock.
 *   enter(key, at) — the card came into view
 *   leave(key, at) — it left; true when this visit was long enough
 *   due(at)        — keys in view for minMs by now, each reported once
 */
export function dwellTracker(minMs = 1000) {
  const since = new Map()
  const done = new Set()
  return {
    enter(key, at) { if (!done.has(key) && !since.has(key)) since.set(key, Number(at) || 0) },
    leave(key, at) {
      const t = since.get(key)
      since.delete(key)
      if (t == null || done.has(key) || (Number(at) || 0) - t < minMs) return false
      done.add(key)
      return true
    },
    due(at) {
      const out = []
      for (const [k, t] of since) if ((Number(at) || 0) - t >= minMs) { since.delete(k); done.add(k); out.push(k) }
      return out
    },
  }
}

/**
 * Where j/k goes: the index of the card to bring to the top, or -1 for nowhere. Pure: the page
 * passes each card's top and bottom relative to the viewport.
 *   focus   — the focused card's index, or -1. It counts only while some of it is on screen: a
 *             focus left behind by a click, a closed dialog or an earlier step, with the reader
 *             wheeled twenty cards on, is not where the reader is (it threw them back to the top).
 *   pending — the target of a step still scrolling there, or -1: a held key moves on from where
 *             the last step is GOING, not from wherever the animation happens to be.
 *   inset   — the height of the sticky header; height — the viewport's.
 * The reading line is where a step parks a card: STEP_PARK px under the header (the page scrolls
 * to exactly that). The card being read is the last one that starts at or above it; it is
 * "parked" when its start sits between the header and the line. j never returns that card or an
 * earlier one, k never that card (when parked) or a later one — whatever the focus says.
 */
export function stepTarget(rects, { dir, focus = -1, pending = -1, inset = 0, height = Infinity } = {}) {
  const n = Array.isArray(rects) ? rects.length : 0
  if (!n || (dir !== 1 && dir !== -1)) return -1
  const clampI = (i) => Math.max(0, Math.min(n - 1, i))
  if (pending >= 0 && pending < n) return clampI(pending + dir)
  const line = inset + STEP_PARK
  // Sub-pixel scroll positions and zoom put a parked card a pixel or two off the line.
  let cur = -1
  for (let i = 0; i < n; i++) if (rects[i].top <= line + STEP_SLACK) cur = i
  const parked = cur >= 0 && rects[cur].top >= inset - STEP_SLACK
  const fwd = cur + 1                        // the first index j may go to
  const back = parked ? cur - 1 : cur        // the last index k may go to
  if (dir > 0) {
    // A focused card further down the screen (clicked) is where the reader is; one above the
    // reading line or off screen is not.
    const r = rects[focus]
    const i = r && r.bottom > inset && r.top < height ? Math.max(focus + 1, fwd) : fwd
    return i < n ? i : -1
  }
  // Back is always from the reading line: the start of the card being read, else the one before.
  return back >= 0 ? Math.min(back, n - 1) : -1
}

/** Where a step parks a card: this many px under the sticky header (app.js scrolls to exactly it). */
export const STEP_PARK = 12
const STEP_SLACK = 4

/** How many cards of each kind a feed holds. */
export function countKinds(feed) {
  const n = {}
  for (const c of feed) n[c.kind] = (n[c.kind] ?? 0) + 1
  return n
}

// ── judgments ───────────────────────────────────────────────────────────────────────────────

/** One verdict, in the shape the export carries. */
export function judgment(card, verdict, at) {
  if (verdict !== 'up' && verdict !== 'down') throw new Error(`unknown verdict ${verdict}`)
  return { key: card.key, kind: card.kind, verdict, ids: [...card.ids], about: card.about ?? {}, at: Number(at) || 0 }
}

/** The latest verdict per card key; a later one replaces an earlier one, 'none' withdraws it. */
export function latestVerdicts(judgments) {
  const by = new Map()
  for (const j of Array.isArray(judgments) ? judgments : []) {
    if (!j?.key) continue
    const prev = by.get(j.key)
    if (!prev || (Number(j.at) || 0) >= (Number(prev.at) || 0)) by.set(j.key, j)
  }
  for (const [k, j] of by) if (j.verdict !== 'up' && j.verdict !== 'down') by.delete(k)
  return by
}

/** Read what localStorage held; anything malformed is dropped, never thrown on. */
export function parseJudgments(text) {
  let v
  try { v = JSON.parse(text) } catch { return [] }
  const list = Array.isArray(v) ? v : Array.isArray(v?.judgments) ? v.judgments : []
  return list.filter((j) => j && typeof j.key === 'string' && typeof j.kind === 'string' && Array.isArray(j.ids))
}

/** The downloadable file: what the owner flagged, so it can become bench data. */
export function exportJudgments(judgments, { at = 0, generation = null } = {}) {
  return {
    type: 'stashling-judgments',
    version: 1,
    exportedAt: Number(at) || 0,
    generation,
    judgments: [...latestVerdicts(judgments).values()].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1)),
  }
}
