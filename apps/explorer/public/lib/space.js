/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Raum view's geometry: islands of cards on one plane, a camera over it, and what a card may
 * show at the size it is on screen. Pure — no DOM, no canvas — so every number the page draws
 * with is testable (test/space.test.mjs).
 *
 * World units: a card is CARD.w × CARD.h. The camera is `{ x, y, k }`: the world point at the
 * screen's top-left corner, and the scale (screen px per world unit).
 */

import { KINDS, KIND_BY_ID } from './tabkind.js'

export const CARD = Object.freeze({ w: 200, h: 250, gap: 18, bar: 64 })
export const ISLAND = Object.freeze({ pad: 26, head: 92, gap: 140 })

// ── what a card shows at its size on screen ─────────────────────────────────────────────────

/** Card width on screen → level of detail. */
export const LOD = Object.freeze({ tile: 26, card: 130, rich: 300 })
export function lodOf(k) {
  const s = CARD.w * k
  if (s < LOD.tile) return 'dot'
  if (s < LOD.card) return 'tile'
  if (s < LOD.rich) return 'card'
  return 'rich'
}

// ── grouping ────────────────────────────────────────────────────────────────────────────────

export const GROUPINGS = Object.freeze([
  { id: 'kind', label: 'Art' },
  { id: 'theme', label: 'Thema' },
  { id: 'site', label: 'Seite' },
  { id: 'device', label: 'Gerät' },
  { id: 'age', label: 'Alter' },
])

const SOURCE_LABEL = { makerworld: 'MakerWorld', kleinanzeigen: 'Kleinanzeigen', youtube: 'YouTube', openbrowsertabs: 'Links' }

/** Devices an item is open on: `ext.openOn` from `stashling tabs`, else its `tabs:<id>` lists. */
export function devicesOf(it) {
  const on = Array.isArray(it?.ext?.openOn) ? it.ext.openOn : []
  const out = []
  for (const o of on) if (o && typeof o.device === 'string' && !out.some((d) => d.id === o.device)) out.push({ id: o.device, label: String(o.label || o.device) })
  for (const l of Array.isArray(it?.lists) ? it.lists : []) {
    if (typeof l === 'string' && l.startsWith('tabs:') && !out.some((d) => d.id === l.slice(5))) out.push({ id: l.slice(5), label: l.slice(5) })
  }
  return out
}

/** Is this one of the open tabs (rather than something else in the collection)? */
export function isTab(it) {
  if (it?.membership?.state === 'unlisted') return false
  return devicesOf(it).length > 0
}

/**
 * How new a tab is, 0 (oldest) … 1 (newest). Chrome appends a new tab at the end, so a higher
 * position is (roughly) a newer tab; per device, as rank within that device's tabs. Items that
 * are not tabs use when they were first seen. Null when nothing says.
 */
export function freshness(entries) {
  const byDevice = new Map()
  for (const e of entries) {
    const on = Array.isArray(e.it?.ext?.openOn) ? e.it.ext.openOn : []
    for (const o of on) {
      if (!Number.isFinite(o?.position)) continue
      if (!byDevice.has(o.device)) byDevice.set(o.device, [])
      byDevice.get(o.device).push({ e, p: o.position })
    }
  }
  const out = new Map()
  for (const list of byDevice.values()) {
    list.sort((a, b) => a.p - b.p)
    list.forEach((x, i) => {
      const f = list.length > 1 ? i / (list.length - 1) : 1
      out.set(x.e.id, Math.max(out.get(x.e.id) ?? 0, f))
    })
  }
  const seen = entries.filter((e) => !out.has(e.id) && Number.isFinite(e.it?.times?.firstSeenAt)).sort((a, b) => a.it.times.firstSeenAt - b.it.times.firstSeenAt)
  seen.forEach((e, i) => out.set(e.id, seen.length > 1 ? i / (seen.length - 1) : 1))
  return out
}

const AGE_BANDS = [
  { min: 0.8, key: 'a0', label: 'Neueste Tabs' },
  { min: 0.6, key: 'a1', label: 'Neuer' },
  { min: 0.4, key: 'a2', label: 'Mittendrin' },
  { min: 0.2, key: 'a3', label: 'Älter' },
  { min: -1, key: 'a4', label: 'Älteste Tabs' },
]

/**
 * Entries (`{ id, it, c: classify(it), fresh }`) → groups `[{ key, label, entries }]`, in the
 * order the islands are laid out. Inside a group: shopping relevance first when `byScore`, then
 * newest first.
 */
export function groupEntries(entries, mode, { communities = [], byScore = false } = {}) {
  const groups = new Map()
  const add = (key, label, e, order = 0) => {
    if (!groups.has(key)) groups.set(key, { key, label, entries: [], order })
    groups.get(key).entries.push(e)
  }
  if (mode === 'theme') {
    const of = new Map()
    for (const c of communities) {
      if (c?.coherent === false || !Array.isArray(c?.members) || c.members.length < 2) continue
      for (const m of c.members) if (!of.has(m)) of.set(m, c)
    }
    for (const e of entries) {
      const c = of.get(e.id)
      if (c) add(`t:${c.id}`, c.label || (c.terms ?? []).slice(0, 3).join(' · ') || 'Thema', e)
      else add(`k:${e.c.kind}`, `Weitere ${KIND_BY_ID[e.c.kind]?.label ?? 'Seiten'}`, e, 1)
    }
    // A theme of one (in this scope) is not a theme here: back to its kind.
    for (const [key, g] of [...groups]) {
      if (!key.startsWith('t:') || g.entries.length >= 2) continue
      groups.delete(key)
      for (const e of g.entries) add(`k:${e.c.kind}`, `Weitere ${KIND_BY_ID[e.c.kind]?.label ?? 'Seiten'}`, e, 1)
    }
  } else if (mode === 'site') {
    const count = new Map()
    for (const e of entries) count.set(e.c.host || '?', (count.get(e.c.host || '?') ?? 0) + 1)
    for (const e of entries) {
      const h = e.c.host || '?'
      if ((count.get(h) ?? 0) >= 3) add(`s:${h}`, h, e)
      else add('s:~', 'Weitere Seiten', e, 1)
    }
  } else if (mode === 'device') {
    for (const e of entries) {
      const d = devicesOf(e.it)
      if (d.length > 1) add('d:~many', 'Auf mehreren Geräten', e, -1)
      else if (d.length === 1) add(`d:${d[0].id}`, d[0].label, e)
      else add(`src:${e.it.source}`, SOURCE_LABEL[e.it.source] ?? e.it.source, e, 1)
    }
  } else if (mode === 'age') {
    for (const e of entries) {
      const f = e.fresh ?? -1
      const band = AGE_BANDS.find((b) => f >= b.min)
      add(band.key, band.label, e)
    }
  } else {
    for (const e of entries) add(`k:${e.c.kind}`, KIND_BY_ID[e.c.kind]?.label ?? e.c.kind, e)
  }

  const out = [...groups.values()]
  const kindRank = (key) => KINDS.findIndex((k) => `k:${k.id}` === key)
  out.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    if (mode === 'kind') return kindRank(a.key) - kindRank(b.key)
    if (mode === 'age') return a.key.localeCompare(b.key)
    if (mode === 'theme' && a.key.startsWith('k:') && b.key.startsWith('k:')) return kindRank(a.key) - kindRank(b.key)
    return b.entries.length - a.entries.length || a.label.localeCompare(b.label)
  })
  for (const g of out) {
    g.entries.sort((a, b) => (byScore ? b.c.score - a.c.score : 0) || (b.fresh ?? -1) - (a.fresh ?? -1) || a.id.localeCompare(b.id))
  }
  return out
}

// ── layout ──────────────────────────────────────────────────────────────────────────────────

/** Columns for an island of n cards: roughly as wide as tall on screen (cards are 4:5). */
export function columnsFor(n) {
  if (n <= 0) return 1
  return Math.max(1, Math.min(64, Math.round(Math.sqrt(n * 1.35))))
}

/**
 * Islands placed in rows ("shelves") on a plane about as wide as `aspect` times its height, in
 * group order. Every card gets a world rectangle. Returns `{ islands, cards: Map(id → card),
 * bounds }`.
 */
export function layout(groups, { aspect = 16 / 9 } = {}) {
  const cw = CARD.w + CARD.gap
  const ch = CARD.h + CARD.gap
  const sized = groups.map((g) => {
    const cols = columnsFor(g.entries.length)
    const rows = Math.max(1, Math.ceil(g.entries.length / cols))
    return { g, cols, rows, w: ISLAND.pad * 2 + cols * cw - CARD.gap, h: ISLAND.head + ISLAND.pad + rows * ch - CARD.gap }
  })
  const area = sized.reduce((s, x) => s + (x.w + ISLAND.gap) * (x.h + ISLAND.gap), 0)
  const rowW = Math.max(Math.sqrt(area * aspect), ...sized.map((x) => x.w))
  const islands = []
  const cards = new Map()
  let x = 0; let y = 0; let shelfH = 0
  for (const s of sized) {
    if (x > 0 && x + s.w > rowW) { x = 0; y += shelfH + ISLAND.gap; shelfH = 0 }
    const isl = { key: s.g.key, label: s.g.label, x, y, w: s.w, h: s.h, cols: s.cols, rows: s.rows, entries: s.g.entries, index: islands.length }
    islands.push(isl)
    s.g.entries.forEach((e, i) => {
      const col = i % s.cols
      const row = Math.floor(i / s.cols)
      cards.set(e.id, { id: e.id, e, island: isl, i, x: x + ISLAND.pad + col * cw, y: y + ISLAND.head + row * ch, w: CARD.w, h: CARD.h })
    })
    x += s.w + ISLAND.gap
    shelfH = Math.max(shelfH, s.h)
  }
  const bounds = islands.length
    ? { x: 0, y: 0, w: Math.max(...islands.map((i) => i.x + i.w)), h: Math.max(...islands.map((i) => i.y + i.h)) }
    : { x: 0, y: 0, w: CARD.w, h: CARD.h }
  return { islands, cards, bounds }
}

// ── camera ──────────────────────────────────────────────────────────────────────────────────

export const toScreen = (cam, wx, wy) => [(wx - cam.x) * cam.k, (wy - cam.y) * cam.k]
export const toWorld = (cam, sx, sy) => [cam.x + sx / cam.k, cam.y + sy / cam.k]

/** The camera showing `rect` whole, centred, with a margin (fraction of the viewport). */
export function fitRect(rect, vw, vh, margin = 0.06, insets = {}) {
  const top = insets.top ?? 0; const bottom = insets.bottom ?? 0; const left = insets.left ?? 0; const right = insets.right ?? 0
  const aw = Math.max(1, vw - left - right); const ah = Math.max(1, vh - top - bottom)
  const k = Math.min(aw * (1 - 2 * margin) / Math.max(1, rect.w), ah * (1 - 2 * margin) / Math.max(1, rect.h))
  const cx = rect.x + rect.w / 2; const cy = rect.y + rect.h / 2
  return { k, x: cx - (left + aw / 2) / k, y: cy - (top + ah / 2) / k }
}

/** Zoom by `factor` keeping the world point under screen (sx, sy) where it is. */
export function zoomAt(cam, sx, sy, factor, { min = 0.005, max = 8 } = {}) {
  const k = Math.min(max, Math.max(min, cam.k * factor))
  const [wx, wy] = toWorld(cam, sx, sy)
  return { k, x: wx - sx / k, y: wy - sy / k }
}

/** Keep at least a sliver of the world on screen, so the plane can never be lost entirely. */
export function clampCam(cam, bounds, vw, vh, keep = 80) {
  const minX = bounds.x - vw / cam.k + keep / cam.k
  const maxX = bounds.x + bounds.w - keep / cam.k
  const minY = bounds.y - vh / cam.k + keep / cam.k
  const maxY = bounds.y + bounds.h - keep / cam.k
  return { k: cam.k, x: Math.min(maxX, Math.max(minX, cam.x)), y: Math.min(maxY, Math.max(minY, cam.y)) }
}

/** Camera ↔ view `[cx, cy, width]` (world), the form smooth zooming interpolates. */
export const viewOf = (cam, vw, vh) => [cam.x + vw / cam.k / 2, cam.y + vh / cam.k / 2, vw / cam.k]
export const camOf = (view, vw, vh) => { const k = vw / view[2]; return { k, x: view[0] - vw / k / 2, y: view[1] - vh / k / 2 } }

/**
 * Smooth zoom and pan between two views — van Wijk & Nuij, "Smooth and efficient zooming and
 * panning" (2003), as d3-interpolate's interpolateZoom does it: far moves zoom out, travel, and
 * zoom in, so the eye never loses where it is. Returns `t → view` with a `.duration` in ms.
 */
export function interpolateZoom(p0, p1, rho = Math.SQRT2) {
  const [ux0, uy0, w0] = p0
  const [ux1, uy1, w1] = p1
  const dx = ux1 - ux0; const dy = uy1 - uy0; const d2 = dx * dx + dy * dy
  const rho2 = rho * rho; const rho4 = rho2 * rho2
  let i; let S
  if (d2 < 1e-12) {
    S = Math.log(w1 / w0) / rho
    i = (t) => [ux0 + t * dx, uy0 + t * dy, w0 * Math.exp(rho * t * S)]
  } else {
    const d1 = Math.sqrt(d2)
    const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1)
    const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1)
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0)
    const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1)
    S = (r1 - r0) / rho
    i = (t) => {
      const s = t * S
      const coshr0 = Math.cosh(r0)
      const u = w0 / (rho2 * d1) * (coshr0 * Math.tanh(rho * s + r0) - Math.sinh(r0))
      return [ux0 + u * dx, uy0 + u * dy, w0 * coshr0 / Math.cosh(rho * s + r0)]
    }
  }
  i.duration = Math.min(1400, Math.max(320, Math.abs(S) * 1000 * rho / Math.SQRT2))
  return i
}

// ── finding things ──────────────────────────────────────────────────────────────────────────

/** The card under world point (wx, wy), or null. Islands first, then the grid cell. */
export function hitTest(lay, wx, wy) {
  for (const isl of lay.islands) {
    if (wx < isl.x || wy < isl.y || wx > isl.x + isl.w || wy > isl.y + isl.h) continue
    const cw = CARD.w + CARD.gap; const ch = CARD.h + CARD.gap
    const col = Math.floor((wx - isl.x - ISLAND.pad) / cw)
    const row = Math.floor((wy - isl.y - ISLAND.head) / ch)
    if (col < 0 || row < 0 || col >= isl.cols) return { island: isl, card: null }
    const i = row * isl.cols + col
    const e = isl.entries[i]
    if (!e) return { island: isl, card: null }
    const card = lay.cards.get(e.id)
    const inside = wx >= card.x && wx <= card.x + card.w && wy >= card.y && wy <= card.y + card.h
    return { island: isl, card: inside ? card : null }
  }
  return null
}

/** Islands whose rectangle meets the viewport. */
export function visibleIslands(lay, cam, vw, vh, margin = 0) {
  const x0 = cam.x - margin; const y0 = cam.y - margin
  const x1 = cam.x + vw / cam.k + margin; const y1 = cam.y + vh / cam.k + margin
  return lay.islands.filter((i) => i.x < x1 && i.x + i.w > x0 && i.y < y1 && i.y + i.h > y0)
}

/**
 * The card an arrow key moves to from `card`: the grid neighbour inside its island; past an
 * island's edge, the nearest card of the nearest island in that direction.
 */
export function neighbour(lay, card, dir) {
  if (!card) return null
  const isl = card.island
  const col = card.i % isl.cols; const row = Math.floor(card.i / isl.cols)
  const d = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[dir]
  if (!d) return null
  const nc = col + d[0]; const nr = row + d[1]
  if (nc >= 0 && nc < isl.cols && nr >= 0) {
    const e = isl.entries[nr * isl.cols + nc]
    if (e) return lay.cards.get(e.id)
    if (d[1] === 1 && nr < isl.rows) { const last = isl.entries[isl.entries.length - 1]; return lay.cards.get(last.id) }
  }
  const cx = card.x + card.w / 2; const cy = card.y + card.h / 2
  let best = null; let bestD = Infinity
  for (const c of lay.cards.values()) {
    if (c.island === isl) continue
    const ox = c.x + c.w / 2 - cx; const oy = c.y + c.h / 2 - cy
    const along = ox * d[0] + oy * d[1]
    if (along <= 0) continue
    const across = Math.abs(ox * d[1]) + Math.abs(oy * d[0])
    const dist = along + across * 2
    if (dist < bestD) { bestD = dist; best = c }
  }
  return best
}

/** Folded text for search: lower case, umlauts and accents folded, ß → ss. */
export function fold(s) {
  return String(s ?? '').toLowerCase().replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
}

/** Ids of entries matching every word of `q` in title, host, summary or description. */
export function searchIds(entries, q) {
  const words = fold(q).split(/\s+/).filter(Boolean)
  if (!words.length) return null
  const out = new Set()
  for (const e of entries) {
    const hay = fold([e.it.title, e.c.host, e.it.summary, e.it.ext?.page?.description, e.it.ext?.page?.siteName].filter(Boolean).join(' '))
    if (words.every((w) => hay.includes(w) || hay.includes(fold(w).replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u')))) out.add(e.id)
  }
  return out
}

/**
 * Relations between islands, for the far view: how many graph connections run between each pair
 * of islands. `related` is the graph's id → [{ id }] map.
 */
export function islandLinks(lay, related = {}) {
  const pairs = new Map()
  for (const [id, rel] of Object.entries(related)) {
    const a = lay.cards.get(id)
    if (!a || !Array.isArray(rel)) continue
    for (const r of rel) {
      const b = lay.cards.get(r?.id)
      if (!b || a.island === b.island) continue
      const [p, q] = a.island.index < b.island.index ? [a.island, b.island] : [b.island, a.island]
      const key = `${p.index}|${q.index}`
      if (!pairs.has(key)) pairs.set(key, { a: p, b: q, n: 0, seen: new Set() })
      const link = pairs.get(key)
      const pk = id < r.id ? `${id}|${r.id}` : `${r.id}|${id}`
      if (link.seen.has(pk)) continue
      link.seen.add(pk); link.n += 1
    }
  }
  return [...pairs.values()].map(({ a, b, n }) => ({ a, b, n })).sort((x, y) => y.n - x.n)
}

/** Island summary line: counts, live/expired deals, a price range. */
export function islandFacts(isl) {
  const prices = isl.entries.map((e) => e.c.price).filter(Number.isFinite).sort((a, b) => a - b)
  const expired = isl.entries.filter((e) => e.c.expired === true).length
  const shopping = isl.entries.filter((e) => e.c.score >= 0.5).length
  return { n: isl.entries.length, prices, expired, shopping }
}
