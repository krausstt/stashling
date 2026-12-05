/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Raum — your open tabs as a place. One canvas: far out, islands of colour with their names and
 * the threads between them; closer, thumbnails; closer still, cards like a browser's tab grid;
 * right up close, what the page said, its price, why it is on which island. Every number this
 * draws with comes from lib/space.js and lib/tabkind.js, which are pure and tested; this file is
 * the glue: canvas, pointer, keys, and the few DOM panels.
 *
 * Every value from the data reaches the DOM as text, never as HTML; only absolute http(s) URLs
 * become links (safeHref), and links open with noopener/noreferrer.
 */

import { parseInterchange, parseGraph, fitGraph, safeHref } from './lib/model.js'
import { parseThumbIndex } from './lib/thumbs.js'
import { KINDS, KIND_BY_ID, classify, formatEuro, SHOPPING_MIN } from './lib/tabkind.js'
import {
  CARD, ISLAND, lodOf, GROUPINGS, groupEntries, layout, fitRect, zoomAt, clampCam, viewOf, camOf,
  interpolateZoom, hitTest, visibleIslands, neighbour, searchIds, islandLinks, islandFacts, isTab,
  devicesOf, freshness, toScreen, toWorld,
} from './lib/space.js'

const $ = (id) => document.getElementById(id)
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    // CSSOM, not a style attribute: the server's CSP (style-src 'self') blocks the latter.
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  el.append(...kidsOf(kids))
  return el
}
const kidsOf = (kids) => kids.flat(Infinity).filter((k) => k != null && k !== false)
  .map((k) => (k instanceof Node ? k : document.createTextNode(String(k))))
/** replaceChildren that skips null/false and flattens, like h(). */
const fill = (el, ...kids) => el.replaceChildren(...kidsOf(kids))

export const KIND_COLOR = Object.freeze({
  deal: '#e8603c', product: '#eea33a', review: '#9b74d6', video: '#d8577f', article: '#4b93cf',
  project: '#5b74d8', inspiration: '#cc6dc0', place: '#4fa86b', social: '#3eb2a6', search: '#8f979e', other: '#8a877f',
})
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
const STORE_KEY = 'stashling-raum-v1'

// ── state ───────────────────────────────────────────────────────────────────────────────────

const S = {
  entries: [], byId: new Map(), meta: null, graph: null, thumbIndex: null, fromServer: false,
  scope: 'tabs', lens: false, grouping: 'kind', hidden: new Set(), showDone: false,
  q: '', hits: null, hitOrder: [], hitAt: -1,
  lay: null, links: [], cam: { x: 0, y: 0, k: 1 }, vw: 0, vh: 0, dpr: 1,
  focus: null, hover: null, hoverIsland: null,
  marks: {}, wheel: 'auto', coachSeen: false,
  anim: null, inertia: null, move: null, tour: null,
  beamer: false, phone: false,
}
const canvas = $('world')
const ctx = canvas.getContext('2d')
const mini = $('minimap')
const mctx = mini.getContext('2d')

// ── persistence (per viewer, best effort) ───────────────────────────────────────────────────

function loadPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}')
    if (v && typeof v === 'object') {
      if (v.marks && typeof v.marks === 'object') S.marks = v.marks
      if (['auto', 'zoom', 'pan'].includes(v.wheel)) S.wheel = v.wheel
      S.coachSeen = Boolean(v.coachSeen)
    }
  } catch { /* private window or blocked storage: start fresh */ }
}
function savePrefs() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ marks: S.marks, wheel: S.wheel, coachSeen: S.coachSeen })) } catch { /* ignore */ }
}

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1))
  if (GROUPINGS.some((g) => g.id === p.get('g'))) S.grouping = p.get('g')
  if (p.get('l') === '1') S.lens = true
  if (['tabs', 'all'].includes(p.get('s'))) S.scope = p.get('s')
  if (p.get('q')) S.q = p.get('q')
  if (p.has('beamer') || new URLSearchParams(location.search).has('beamer')) S.beamer = true
  return p.get('f')
}
function writeHash() {
  const p = new URLSearchParams()
  if (S.grouping !== 'kind') p.set('g', S.grouping)
  if (S.lens) p.set('l', '1')
  if (S.scope !== 'tabs') p.set('s', S.scope)
  if (S.q) p.set('q', S.q)
  if (S.focus) p.set('f', S.focus)
  if (S.beamer) p.set('beamer', '')
  const s = p.toString()
  history.replaceState(null, '', s ? `#${s}` : location.pathname + location.search)
}

// ── theme ───────────────────────────────────────────────────────────────────────────────────

let T = {}
function theme() {
  const cs = getComputedStyle(document.body)
  const v = (n) => cs.getPropertyValue(n).trim()
  T = {
    bg: v('--bg'), island: v('--island'), islandLine: v('--island-line'), card: v('--card'), cardLine: v('--card-line'),
    ink: v('--ink'), muted: v('--muted'), accent: v('--accent'), hit: v('--hit'), star: v('--star'), gone: v('--gone'),
    link: v('--link'), labelBg: v('--label-bg'), line: v('--line'),
  }
  wrapCache.clear()
  request()
}

// ── data ────────────────────────────────────────────────────────────────────────────────────

async function fetchText(url) {
  const r = await fetch(url, { cache: 'no-store' })
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  return r.text()
}

function ingest(items, meta, graph) {
  S.meta = meta
  S.entries = items.map((it) => ({ id: it.id, it, c: classify(it), fresh: null }))
  const fr = freshness(S.entries)
  for (const e of S.entries) e.fresh = fr.get(e.id) ?? null
  S.byId = new Map(S.entries.map((e) => [e.id, e]))
  S.graph = graph ? fitGraph(graph, items, meta) : null
  // A shared website alone is no relation worth a thread: every deal on one portal shares it.
  S.related = {}
  for (const [id, rel] of Object.entries(S.graph?.related ?? {})) {
    const kept = rel.filter((r) => !(Array.isArray(r.types) && r.types.length && r.types.every((t) => t === 'same_domain')))
    if (kept.length) S.related[id] = kept
  }
  const tabs = S.entries.filter((e) => isTab(e.it)).length
  if (!tabs && S.scope === 'tabs') {
    S.scope = 'all'
    toast(S.entries.length ? 'Noch keine Tabs importiert — der Raum zeigt die ganze Sammlung.' : '')
  }
}

async function load() {
  try {
    const [itemsText, graphText, thumbsText] = await Promise.all([
      fetchText('data/items'),
      fetchText('data/graph').catch(() => null),
      fetchText('data/thumbs-index').catch(() => null),
    ])
    S.fromServer = true
    const { items, meta } = parseInterchange(itemsText)
    S.thumbIndex = thumbsText ? parseThumbIndex(thumbsText) : null
    ingest(items, meta, graphText ? parseGraph(graphText) : null)
    return items.length > 0
  } catch (err) {
    $('empty-why').textContent = `Keine Daten vom Server (${err.message}).`
    return false
  }
}

// ── what is on the plane ────────────────────────────────────────────────────────────────────

function scoped() {
  const base = S.entries.filter((e) => e.it.membership?.state !== 'unlisted')
  return S.scope === 'tabs' ? base.filter((e) => isTab(e.it)) : base
}

function shown() {
  return scoped().filter((e) => {
    if (S.hidden.has(e.c.kind)) return false
    if (S.lens && e.c.score < SHOPPING_MIN) return false
    if (!S.showDone && S.marks[e.id] === 'done') return false
    return true
  })
}

function relayout({ animate = true, fit = true } = {}) {
  const before = new Map()
  if (animate && S.lay) for (const [id, c] of S.lay.cards) before.set(id, { x: c.x, y: c.y })
  const entries = shown()
  const groups = groupEntries(entries, S.grouping, { communities: S.graph?.communities ?? [], byScore: S.lens })
  const aspect = Math.max(0.6, Math.min(2.4, (S.vw - insets().right) / Math.max(1, S.vh - insets().top)))
  S.lay = layout(groups, { aspect })
  S.links = islandLinks(S.lay, S.related ?? {})
  if (S.focus && !S.lay.cards.has(S.focus)) setFocus(null)
  S.move = animate && before.size ? { from: before, t0: performance.now(), dur: 650 } : null
  updateHits()
  renderLegend()
  renderStatus()
  if (fit) flyTo(fitRect(S.lay.bounds, S.vw, S.vh, 0.04, insets()), { instant: !animate })
  request()
}

function insets() {
  const top = $('bar').getBoundingClientRect().height + ($('legend').hidden ? 0 : $('legend').getBoundingClientRect().height)
  const detailOpen = !$('detail').hidden || !$('shortlist').hidden
  const right = detailOpen && !S.phone ? Math.min(424, S.vw * 0.45) : 0
  const bottom = detailOpen && S.phone ? S.vh * 0.62 : 0
  return { top, right, bottom, left: 0 }
}

// ── camera motion ───────────────────────────────────────────────────────────────────────────

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const zoomLimits = () => {
  const fit = S.lay ? fitRect(S.lay.bounds, S.vw, S.vh, 0.04).k : 0.1
  return { min: Math.min(fit * 0.5, 0.05), max: Math.max(4, (S.vw * 0.9) / CARD.w) }
}

function setCam(cam) {
  const { min, max } = zoomLimits()
  const k = Math.min(max, Math.max(min, cam.k))
  S.cam = S.lay ? clampCam({ ...cam, k }, S.lay.bounds, S.vw, S.vh) : { ...cam, k }
  renderStatusSoon()
  request()
}

function flyTo(target, { instant = false } = {}) {
  S.inertia = null
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  if (instant || reduce || !S.vw) { setCam(target); return }
  const i = interpolateZoom(viewOf(S.cam, S.vw, S.vh), viewOf(target, S.vw, S.vh))
  S.anim = { i, t0: performance.now(), dur: i.duration }
  request()
}

function flyToCard(card, { close = true } = {}) {
  if (!card) return
  const pad = 40
  const r = { x: card.x - pad, y: card.y - pad, w: card.w + 2 * pad, h: card.h + 2 * pad }
  const ins = insets()
  const t = fitRect(r, S.vw, S.vh, 0.06, ins)
  if (!close) {
    // Near enough to read the card, not all the way in: keep the neighbours in view.
    const k = Math.min(t.k, Math.max(S.cam.k, 0.75))
    const cx = card.x + card.w / 2; const cy = card.y + card.h / 2
    const aw = S.vw - ins.left - ins.right; const ah = S.vh - ins.top - ins.bottom
    flyTo({ k, x: cx - (ins.left + aw / 2) / k, y: cy - (ins.top + ah / 2) / k })
    return
  }
  flyTo(t)
}

function flyToIsland(isl) {
  if (!isl) return
  flyTo(fitRect({ x: isl.x, y: isl.y, w: isl.w, h: isl.h }, S.vw, S.vh, 0.04, insets()))
}

function fitAll() { if (S.lay) flyTo(fitRect(S.lay.bounds, S.vw, S.vh, 0.04, insets())) }

/** Bring a card into the free part of the screen without changing the zoom unless needed. */
function ensureVisible(card) {
  const ins = insets()
  const [sx, sy] = toScreen(S.cam, card.x, card.y)
  const sw = card.w * S.cam.k; const sh = card.h * S.cam.k
  const free = { x0: ins.left + 20, y0: ins.top + 20, x1: S.vw - ins.right - 20, y1: S.vh - ins.bottom - 20 }
  if (sw > free.x1 - free.x0 || sh > free.y1 - free.y0 || S.cam.k * CARD.w < 110) return flyToCard(card, { close: false })
  if (sx >= free.x0 && sy >= free.y0 && sx + sw <= free.x1 && sy + sh <= free.y1) return
  let dx = 0; let dy = 0
  if (sx < free.x0) dx = sx - free.x0; else if (sx + sw > free.x1) dx = sx + sw - free.x1
  if (sy < free.y0) dy = sy - free.y0; else if (sy + sh > free.y1) dy = sy + sh - free.y1
  flyTo({ k: S.cam.k, x: S.cam.x + dx / S.cam.k, y: S.cam.y + dy / S.cam.k })
}

// ── frame loop ──────────────────────────────────────────────────────────────────────────────

let raf = 0
function request() { if (!raf) raf = requestAnimationFrame(frame) }
let lastFrame = 0
function frame(now) {
  raf = 0
  const dt = Math.min(64, now - (lastFrame || now)); lastFrame = now
  let more = false
  if (S.anim) {
    const t = Math.min(1, (now - S.anim.t0) / S.anim.dur)
    const c = camOf(S.anim.i(ease(t)), S.vw, S.vh)
    S.cam = c
    if (t < 1) more = true
    else { S.anim = null; setCam(S.cam) }
  }
  if (S.inertia) {
    const v = S.inertia
    const next = { ...S.cam, x: S.cam.x - (v.vx * dt) / S.cam.k, y: S.cam.y - (v.vy * dt) / S.cam.k }
    S.cam = S.lay ? clampCam(next, S.lay.bounds, S.vw, S.vh) : next
    const f = Math.pow(0.92, dt / 16)
    v.vx *= f; v.vy *= f
    if (Math.hypot(v.vx, v.vy) < 0.02) { S.inertia = null; setCam(S.cam) } else more = true
  }
  if (S.move && now - S.move.t0 >= S.move.dur) S.move = null
  if (S.move) more = true
  const t0 = performance.now()
  wrapLeft = WRAP_BUDGET; wrapOwed = false
  draw(now)
  drawMinimap()
  // The cost of one frame, readable from outside for a quick check (devtools, tests).
  canvas.dataset.drawMs = (performance.now() - t0).toFixed(1)
  if (more || pendingImages > 0 || wrapOwed) request()
  else lastFrame = 0
}

// ── text ────────────────────────────────────────────────────────────────────────────────────

const wrapCache = new Map()
// Measuring text is the expensive part of a frame: zooming into "Details" over a full screen of
// cards once cost ~90 ms in one frame. So each frame measures at most WRAP_BUDGET new texts;
// the rest get a quick estimate now and are measured over the next frames.
const WRAP_BUDGET = 36
let wrapLeft = WRAP_BUDGET
let wrapOwed = false
function wrap(key, text, font, width, maxLines) {
  const k = `${key}|${font}|${width}|${maxLines}`
  const hit = wrapCache.get(k)
  if (hit) return hit
  if (wrapLeft <= 0) {
    wrapOwed = true
    const px = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1]) || 14
    const per = Math.max(4, Math.floor(width / (px * 0.56)))
    const t = String(text ?? '').replace(/\s+/g, ' ').trim()
    const out = []
    for (let i = 0; i < maxLines && i * per < t.length; i++) out.push(t.slice(i * per, (i + 1) * per))
    if (t.length > per * maxLines && out.length) out[out.length - 1] = `${out[out.length - 1].slice(0, -1)}…`
    return out
  }
  wrapLeft--
  ctx.font = font
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  const lines = []
  let line = ''
  let i = 0
  for (; i < words.length && lines.length < maxLines; i++) {
    let w = words[i]
    const test = line ? `${line} ${w}` : w
    if (ctx.measureText(test).width <= width) { line = test; continue }
    if (line) { lines.push(line); line = ''; if (lines.length >= maxLines) break }
    // A single word wider than the line (a long URL slug): cut it.
    while (ctx.measureText(w).width > width && w.length > 1 && lines.length < maxLines) {
      let cut = w.length - 1
      while (cut > 1 && ctx.measureText(w.slice(0, cut)).width > width) cut--
      lines.push(w.slice(0, cut)); w = w.slice(cut)
    }
    if (lines.length >= maxLines) break
    line = w
  }
  const truncated = i < words.length || (line !== '' && lines.length >= maxLines)
  if (line && lines.length < maxLines) lines.push(line)
  if (truncated && lines.length) {
    let last = lines[lines.length - 1]
    while (last.length > 1 && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1)
    lines[lines.length - 1] = `${last.replace(/\s+$/, '')}…`
  }
  if (wrapCache.size > 6000) wrapCache.clear()
  wrapCache.set(k, lines)
  return lines
}

// ── pictures ────────────────────────────────────────────────────────────────────────────────

const IMG = new Map() // id → { bmp, ok, used }
let pendingImages = 0
const MAX_LOADING = 8
const MAX_KEPT = 520

function pictureSources(it) {
  const remote = safeHref(it.thumb?.url) ?? safeHref(it.ext?.page?.image)
  const out = []
  if (S.fromServer && S.thumbIndex && S.thumbIndex[it.source] > 0 && (remote || it.source === 'openbrowsertabs')) {
    out.push(`thumbs/${encodeURIComponent(it.source)}/${encodeURIComponent(it.sourceId)}`)
  }
  if (remote) out.push(remote)
  return out
}

function picture(e, now) {
  let r = IMG.get(e.id)
  if (r) { r.used = now; return r.ok ? r.bmp : null }
  if (pendingImages >= MAX_LOADING) return null
  const srcs = pictureSources(e.it)
  r = { ok: srcs.length ? null : false, bmp: null, used: now }
  IMG.set(e.id, r)
  if (!srcs.length) return null
  const tryNext = (i) => {
    if (i >= srcs.length) { r.ok = false; pendingImages--; request(); return }
    const img = new Image()
    img.decoding = 'async'
    img.referrerPolicy = 'no-referrer'
    img.onload = () => {
      // Kept small: a few hundred full-size social images would cost gigabytes decoded.
      const w = 360; const scale = Math.min(1, w / (img.naturalWidth || w))
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round((img.naturalWidth || w) * scale))
      c.height = Math.max(1, Math.round((img.naturalHeight || w) * scale))
      try { c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); r.bmp = c } catch { r.bmp = img }
      r.ok = true; pendingImages--; evict(); request()
    }
    img.onerror = () => tryNext(i + 1)
    img.src = srcs[i]
  }
  pendingImages++
  tryNext(0)
  return null
}

function evict() {
  if (IMG.size <= MAX_KEPT) return
  const loaded = [...IMG.entries()].filter(([, r]) => r.ok === true).sort((a, b) => a[1].used - b[1].used)
  for (const [id] of loaded.slice(0, IMG.size - MAX_KEPT)) IMG.delete(id)
}

function drawCover(img, x, y, w, h) {
  const iw = img.width; const ih = img.height
  if (!iw || !ih) return
  const s = Math.max(w / iw, h / ih)
  const sw = w / s; const sh = h / s
  ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h)
}

// ── drawing ─────────────────────────────────────────────────────────────────────────────────

function roundRect(x, y, w, h, r) {
  ctx.beginPath()
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r)
  else ctx.rect(x, y, w, h)
}

function cardPos(card, now) {
  if (!S.move) return { x: card.x, y: card.y, a: 1 }
  const from = S.move.from.get(card.id)
  const t = ease(Math.min(1, (now - S.move.t0) / S.move.dur))
  if (!from) return { x: card.x, y: card.y, a: t }
  return { x: from.x + (card.x - from.x) * t, y: from.y + (card.y - from.y) * t, a: 1 }
}

const initial = (host) => (String(host || '?').replace(/^[^a-z0-9]+/i, '')[0] ?? '?').toUpperCase()

function draw(now) {
  const { cam, vw, vh, dpr } = S
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = T.bg
  ctx.fillRect(0, 0, vw, vh)
  if (!S.lay) return
  const lod = lodOf(cam.k)
  const vis = visibleIslands(S.lay, cam, vw, vh, 60 / cam.k)
  const x0 = cam.x - 20 / cam.k; const y0 = cam.y - 20 / cam.k
  const x1 = cam.x + (vw + 20) / cam.k; const y1 = cam.y + (vh + 20) / cam.k

  ctx.setTransform(dpr * cam.k, 0, 0, dpr * cam.k, -cam.x * cam.k * dpr, -cam.y * cam.k * dpr)

  // Islands.
  const headReadable = 34 * cam.k >= 13
  for (const isl of vis) {
    roundRect(isl.x, isl.y, isl.w, isl.h, 28)
    ctx.fillStyle = T.island; ctx.fill()
    ctx.lineWidth = 1 / cam.k; ctx.strokeStyle = S.hoverIsland === isl ? T.accent : T.islandLine; ctx.stroke()
    if (headReadable) drawIslandHead(isl)
  }

  // Threads between islands, far out: where the collection connects.
  if (lod === 'dot' || lod === 'tile') drawIslandLinks()

  const dimSearch = S.hits != null
  const related = focusRelated()
  for (const isl of vis) {
    for (const e of isl.entries) {
      const card = S.lay.cards.get(e.id)
      const p = cardPos(card, now)
      if (p.x > x1 || p.y > y1 || p.x + card.w < x0 || p.y + card.h < y0) continue
      let alpha = p.a
      if (dimSearch && !S.hits.has(e.id)) alpha *= 0.16
      if (S.focus && related && S.focus !== e.id && !related.has(e.id) && lod !== 'dot') alpha *= 0.55
      if (S.marks[e.id] === 'done') alpha *= 0.35
      ctx.globalAlpha = alpha
      if (lod === 'dot') drawDot(e, p, card)
      else if (lod === 'tile') drawTile(e, p, card, now)
      else drawCard(e, p, card, lod, now)
      ctx.globalAlpha = 1
      if (dimSearch && S.hits.has(e.id)) outline(p, card, T.hit, 3)
      if (S.focus === e.id) outline(p, card, T.accent, 3.5)
      else if (related?.has(e.id)) outline(p, card, T.accent, 1.5)
      else if (S.hover === e.id && lod !== 'dot') outline(p, card, T.accent, 1.5)
    }
  }
  if (S.focus) drawFocusThreads(lod)

  // Island names on screen, far out, where the head is too small to read.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (!headReadable) drawIslandLabels(vis)
}

function outline(p, card, color, px) {
  roundRect(p.x - 3 / S.cam.k, p.y - 3 / S.cam.k, card.w + 6 / S.cam.k, card.h + 6 / S.cam.k, 16)
  ctx.lineWidth = px / S.cam.k; ctx.strokeStyle = color; ctx.stroke()
}

function drawIslandHead(isl) {
  const f = islandFacts(isl)
  ctx.fillStyle = T.ink
  ctx.font = `700 34px ${FONT}`
  ctx.textBaseline = 'alphabetic'
  const label = wrap(`isl:${isl.key}`, isl.label, ctx.font, isl.w - ISLAND.pad * 2, 1)[0] ?? ''
  ctx.fillText(label, isl.x + ISLAND.pad, isl.y + 46)
  ctx.font = `500 17px ${FONT}`
  ctx.fillStyle = T.muted
  ctx.fillText(factsLine(f), isl.x + ISLAND.pad, isl.y + 72)
}

function factsLine(f) {
  const parts = [`${f.n} ${f.n === 1 ? 'Eintrag' : 'Einträge'}`]
  if (f.shopping && !S.lens) parts.push(`${f.shopping} zum Kaufen`)
  if (f.prices.length) parts.push(f.prices.length > 1 ? `${formatEuro(f.prices[0])} – ${formatEuro(f.prices[f.prices.length - 1])}` : formatEuro(f.prices[0]))
  if (f.expired) parts.push(`${f.expired} abgelaufen`)
  return parts.join(' · ')
}

function drawIslandLabels(vis) {
  const placed = []
  const sorted = [...vis].sort((a, b) => b.entries.length - a.entries.length)
  const scale = S.beamer ? 1.45 : 1
  for (const isl of sorted) {
    const [sx, sy] = toScreen(S.cam, isl.x, isl.y)
    const sw = isl.w * S.cam.k; const sh = isl.h * S.cam.k
    const size = Math.max(12, Math.min(38, sw * 0.09)) * scale
    ctx.font = `700 ${size}px ${FONT}`
    const text = isl.label.length > 40 ? `${isl.label.slice(0, 38)}…` : isl.label
    const tw = ctx.measureText(text).width
    const sub = `${isl.entries.length}`
    ctx.font = `600 ${size * 0.62}px ${FONT}`
    const subw = ctx.measureText(sub).width
    const w = tw + subw + size * 1.2; const hgt = size * 1.55
    const cx = sx + sw / 2; const cy = sy + Math.min(sh / 2, Math.max(hgt, sh * 0.18))
    const r = { x: cx - w / 2, y: cy - hgt / 2, w, h: hgt }
    if (placed.some((q) => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y)) continue
    if (r.x + r.w < 0 || r.x > S.vw || r.y + r.h < 0 || r.y > S.vh) continue
    placed.push(r)
    ctx.fillStyle = T.labelBg
    roundRect(r.x, r.y, r.w, r.h, hgt / 2); ctx.fill()
    if (S.hoverIsland === isl) { ctx.lineWidth = 2; ctx.strokeStyle = T.accent; ctx.stroke() }
    ctx.textBaseline = 'middle'
    ctx.fillStyle = T.ink
    ctx.font = `700 ${size}px ${FONT}`
    ctx.fillText(text, r.x + size * 0.5, cy + 1)
    ctx.fillStyle = T.muted
    ctx.font = `600 ${size * 0.62}px ${FONT}`
    ctx.fillText(sub, r.x + size * 0.5 + tw + size * 0.25, cy + 1)
    ctx.textBaseline = 'alphabetic'
  }
}

function drawIslandLinks() {
  const max = S.links[0]?.n ?? 0
  if (!max) return
  for (const l of S.links.slice(0, 60)) {
    const ax = l.a.x + l.a.w / 2; const ay = l.a.y + l.a.h / 2
    const bx = l.b.x + l.b.w / 2; const by = l.b.y + l.b.h / 2
    const mx = (ax + bx) / 2; const my = (ay + by) / 2
    const nx = -(by - ay) * 0.12; const ny = (bx - ax) * 0.12
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(mx + nx, my + ny, bx, by)
    const active = S.hoverIsland && (l.a === S.hoverIsland || l.b === S.hoverIsland)
    ctx.lineWidth = (1 + 4 * Math.sqrt(l.n / max)) / S.cam.k
    ctx.strokeStyle = active ? T.accent : T.link
    ctx.globalAlpha = active ? 0.95 : 0.55
    ctx.stroke()
    ctx.globalAlpha = 1
  }
}

function focusRelated() {
  if (!S.focus) return null
  const rel = S.related?.[S.focus] ?? []
  return new Set(rel.map((r) => r.id).filter((id) => S.lay.cards.has(id)))
}

function drawFocusThreads(lod) {
  const a = S.lay.cards.get(S.focus)
  if (!a) return
  const rel = (S.related?.[S.focus] ?? []).filter((r) => S.lay.cards.has(r.id)).slice(0, 12)
  for (const r of rel) {
    const b = S.lay.cards.get(r.id)
    const ax = a.x + a.w / 2; const ay = a.y + a.h / 2; const bx = b.x + b.w / 2; const by = b.y + b.h / 2
    ctx.beginPath(); ctx.moveTo(ax, ay)
    ctx.quadraticCurveTo((ax + bx) / 2 - (by - ay) * 0.15, (ay + by) / 2 + (bx - ax) * 0.15, bx, by)
    ctx.lineWidth = 2.5 / S.cam.k; ctx.strokeStyle = T.accent; ctx.globalAlpha = 0.8; ctx.stroke(); ctx.globalAlpha = 1
    if (lod === 'card' || lod === 'rich') {
      // The graph's first reason, without its "Gemeinsame Themen:" prefix: the shared words.
      const words = String((r.why ?? [])[0] ?? '').replace(/^[^:]{2,40}:\s*/, '').slice(0, 48)
      if (!words) continue
      const mx = (ax + bx) / 2 - (by - ay) * 0.075; const my = (ay + by) / 2 + (bx - ax) * 0.075
      ctx.font = `600 ${13 / Math.max(0.6, S.cam.k)}px ${FONT}`
      const tw = ctx.measureText(words).width
      const pad = 5 / Math.max(0.6, S.cam.k)
      ctx.fillStyle = T.labelBg
      roundRect(mx - tw / 2 - pad, my - 10 / Math.max(0.6, S.cam.k), tw + 2 * pad, 20 / Math.max(0.6, S.cam.k), 8 / Math.max(0.6, S.cam.k)); ctx.fill()
      ctx.fillStyle = T.ink; ctx.textBaseline = 'middle'; ctx.fillText(words, mx - tw / 2, my); ctx.textBaseline = 'alphabetic'
    }
  }
}

function markBadge(e, p, card, size) {
  const m = S.marks[e.id]
  if (m === 'star') {
    ctx.fillStyle = T.star
    ctx.beginPath(); ctx.arc(p.x + card.w - size * 0.9, p.y + size * 0.9, size * 0.62, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = '#1d1d1b'; ctx.font = `800 ${size * 0.85}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText('★', p.x + card.w - size * 0.9, p.y + size * 0.95); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  } else if (m === 'done') {
    ctx.fillStyle = T.muted
    ctx.beginPath(); ctx.arc(p.x + card.w - size * 0.9, p.y + size * 0.9, size * 0.62, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = T.card; ctx.font = `800 ${size * 0.8}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText('✓', p.x + card.w - size * 0.9, p.y + size * 0.95); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  }
}

function drawDot(e, p, card) {
  // Far out a card is its colour; fresher tabs are brighter, so age reads as a gradient.
  const base = ctx.globalAlpha
  ctx.globalAlpha = base * (0.45 + 0.55 * (e.fresh ?? 0.6))
  ctx.fillStyle = KIND_COLOR[e.c.kind] ?? KIND_COLOR.other
  ctx.fillRect(p.x, p.y, card.w, card.h)
  ctx.globalAlpha = base
  if (e.c.expired === true) {
    ctx.strokeStyle = T.gone; ctx.lineWidth = 18
    ctx.beginPath(); ctx.moveTo(p.x, p.y + card.h); ctx.lineTo(p.x + card.w, p.y); ctx.stroke()
  }
  if (S.marks[e.id] === 'star') { ctx.lineWidth = 3 / S.cam.k; ctx.strokeStyle = T.star; ctx.strokeRect(p.x, p.y, card.w, card.h) }
}

function drawPlaceholder(e, x, y, w, hgt, big) {
  const col = KIND_COLOR[e.c.kind] ?? KIND_COLOR.other
  const g = ctx.createLinearGradient(x, y, x + w, y + hgt)
  g.addColorStop(0, col); g.addColorStop(1, shade(col, -0.28))
  ctx.fillStyle = g
  ctx.fillRect(x, y, w, hgt)
  ctx.fillStyle = 'rgba(255,255,255,.88)'
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.font = `800 ${big}px ${FONT}`
  ctx.fillText(initial(e.c.host), x + w / 2, y + hgt / 2 - big * 0.12)
  if (hgt > 90) {
    ctx.font = `600 ${Math.max(11, big * 0.2)}px ${FONT}`
    ctx.fillStyle = 'rgba(255,255,255,.8)'
    const hostLine = wrap(`h:${e.c.host}`, e.c.host || '', ctx.font, w - 16, 1)[0] ?? ''
    ctx.fillText(hostLine, x + w / 2, y + hgt / 2 + big * 0.52)
  }
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16)
  const f = (c) => Math.max(0, Math.min(255, Math.round(c + c * amt)))
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`
}

function drawTile(e, p, card, now) {
  ctx.save()
  roundRect(p.x, p.y, card.w, card.h, 16); ctx.clip()
  const pic = picture(e, now)
  if (pic) drawCover(pic, p.x, p.y, card.w, card.h)
  else drawPlaceholder(e, p.x, p.y, card.w, card.h, 92)
  // Big enough to read a few words: the title over a shade, as a photo caption.
  const titled = CARD.w * S.cam.k >= 72
  if (titled) {
    const g = ctx.createLinearGradient(0, p.y + card.h * 0.42, 0, p.y + card.h)
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.78)')
    ctx.fillStyle = g; ctx.fillRect(p.x, p.y + card.h * 0.42, card.w, card.h * 0.58)
    const font = `700 24px ${FONT}`
    const lines = wrap(`tt:${e.id}`, e.it.title || e.c.host, font, card.w - 24, 3)
    ctx.font = font; ctx.fillStyle = '#fff'
    lines.forEach((l, i) => ctx.fillText(l, p.x + 12, p.y + card.h - 22 - (lines.length - 1 - i) * 27))
  }
  ctx.fillStyle = KIND_COLOR[e.c.kind] ?? KIND_COLOR.other
  ctx.fillRect(p.x, p.y + card.h - 10, card.w, 10)
  if (e.c.expired === true) { ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(p.x, p.y, card.w, card.h) }
  ctx.restore()
  if (Number.isFinite(e.c.price) && S.cam.k * 30 >= 8) pricePill(e, p.x + 10, titled ? p.y + 52 : p.y + card.h - 22, 30)
  markBadge(e, p, card, 30)
}

function pricePill(e, x, yBottom, size) {
  const text = formatEuro(e.c.price)
  ctx.font = `800 ${size}px ${FONT}`
  const tw = ctx.measureText(text).width
  const ph = size * 1.35; const pw = tw + size * 0.8
  roundRect(x, yBottom - ph, pw, ph, ph / 2)
  ctx.fillStyle = e.c.expired === true ? T.gone : '#111'; ctx.globalAlpha *= 0.85; ctx.fill(); ctx.globalAlpha = Math.min(1, ctx.globalAlpha / 0.85)
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'
  ctx.fillText(text, x + size * 0.4, yBottom - ph / 2 + 1)
  ctx.textBaseline = 'alphabetic'
  if (e.c.expired === true) {
    ctx.strokeStyle = '#fff'; ctx.lineWidth = size * 0.08
    ctx.beginPath(); ctx.moveTo(x + size * 0.35, yBottom - ph / 2); ctx.lineTo(x + size * 0.4 + tw, yBottom - ph / 2); ctx.stroke()
  }
}

function drawCard(e, p, card, lod, now) {
  const rich = lod === 'rich'
  const { x, y } = p
  const w = card.w; const hgt = card.h
  // Body.
  roundRect(x, y, w, hgt, 16)
  ctx.fillStyle = T.card; ctx.fill()
  ctx.lineWidth = 1 / S.cam.k; ctx.strokeStyle = T.cardLine; ctx.stroke()
  // Bar: site icon and title, as a browser's tab grid has it.
  const col = KIND_COLOR[e.c.kind] ?? KIND_COLOR.other
  ctx.fillStyle = col
  ctx.beginPath(); ctx.arc(x + 22, y + 22, 12, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = '#fff'; ctx.font = `800 13px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText(initial(e.c.host), x + 22, y + 23); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
  const tFont = `650 ${rich ? 13.5 : 15}px ${FONT}`
  const titleLines = wrap(`t:${e.id}`, e.it.title || e.c.host, tFont, w - 50, rich ? 3 : 3)
  ctx.font = tFont; ctx.fillStyle = T.ink
  const lh = rich ? 16 : 17.5
  titleLines.forEach((l, i) => ctx.fillText(l, x + 42, y + 18 + i * lh))
  const barH = CARD.bar
  // Picture.
  const picH = rich ? 92 : hgt - barH - 6
  ctx.save()
  roundRect(x + 6, y + barH, w - 12, picH, 11); ctx.clip()
  const pic = picture(e, now)
  if (pic) drawCover(pic, x + 6, y + barH, w - 12, picH)
  else drawPlaceholder(e, x + 6, y + barH, w - 12, picH, rich ? 40 : 64)
  if (e.c.expired === true) { ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(x + 6, y + barH, w - 12, picH) }
  ctx.restore()
  // Chips over the picture: kind, price.
  ctx.font = `700 11px ${FONT}`
  const kl = KIND_BY_ID[e.c.kind]?.one ?? ''
  const kw = ctx.measureText(kl).width + 14
  roundRect(x + 12, y + barH + 8, kw, 19, 9.5); ctx.fillStyle = col; ctx.fill()
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(kl, x + 19, y + barH + 18); ctx.textBaseline = 'alphabetic'
  if (e.c.expired === true) {
    ctx.font = `800 11px ${FONT}`
    const t = 'abgelaufen'; const tw = ctx.measureText(t).width + 14
    roundRect(x + 16 + kw, y + barH + 8, tw, 19, 9.5); ctx.fillStyle = T.gone; ctx.fill()
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(t, x + 23 + kw, y + barH + 18); ctx.textBaseline = 'alphabetic'
  }
  if (Number.isFinite(e.c.price)) pricePill(e, x + 12, y + barH + picH - 8, rich ? 13 : 17)
  markBadge(e, p, card, 18)
  if (!rich) return

  // Right up close: what the page says, where it is open, and why it sits here.
  let ty = y + barH + picH + 14
  ctx.font = `600 8.5px ${FONT}`; ctx.fillStyle = T.muted
  const devs = devicesOf(e.it)
  const where = [e.c.host, ...devs.map((d) => d.label)].filter(Boolean).join(' · ')
  ctx.fillText(wrap(`w:${e.id}`, where, ctx.font, w - 20, 1)[0] ?? '', x + 10, ty)
  ty += 12
  const desc = e.it.ext?.page?.description || e.it.summary || ''
  const dFont = `400 9px ${FONT}`
  ctx.font = dFont; ctx.fillStyle = T.ink
  const dl = desc ? wrap(`d:${e.id}`, desc, dFont, w - 20, 4) : []
  dl.forEach((l, i) => ctx.fillText(l, x + 10, ty + i * 11.2))
  ty += Math.max(1, dl.length) * 11.2 + 3
  const why = e.c.why.join(' · ')
  if (why && ty < y + hgt - 6) {
    ctx.font = `500 7.5px ${FONT}`; ctx.fillStyle = T.muted
    const wl = wrap(`y:${e.id}`, `warum: ${why}`, ctx.font, w - 20, Math.max(1, Math.floor((y + hgt - 4 - ty) / 9.5)))
    wl.forEach((l, i) => ctx.fillText(l, x + 10, ty + i * 9.5))
  }
}

function drawMinimap() {
  // A fixed element has no offsetParent; a hidden one has no size.
  const W = mini.clientWidth; const H = mini.clientHeight
  if (!S.lay || mini.hidden || !W || !H) return
  if (mini.width !== W * S.dpr) { mini.width = W * S.dpr; mini.height = H * S.dpr }
  mctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0)
  mctx.clearRect(0, 0, W, H)
  const b = S.lay.bounds
  const s = Math.min((W - 12) / b.w, (H - 12) / b.h)
  const ox = (W - b.w * s) / 2; const oy = (H - b.h * s) / 2
  mini._map = { s, ox, oy }
  for (const isl of S.lay.islands) {
    // Each island as the mix of its kinds: a thin bar per kind share.
    const counts = new Map()
    for (const e of isl.entries) counts.set(e.c.kind, (counts.get(e.c.kind) ?? 0) + 1)
    let xx = ox + isl.x * s
    const ww = isl.w * s
    for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1])) {
      const part = ww * (n / isl.entries.length)
      mctx.fillStyle = KIND_COLOR[k] ?? KIND_COLOR.other
      mctx.globalAlpha = 0.8
      mctx.fillRect(xx, oy + isl.y * s, part, Math.max(2, isl.h * s))
      xx += part
    }
    mctx.globalAlpha = 1
  }
  const vx = ox + S.cam.x * s; const vy = oy + S.cam.y * s
  mctx.strokeStyle = T.ink; mctx.lineWidth = 1.5
  mctx.strokeRect(vx, vy, (S.vw / S.cam.k) * s, (S.vh / S.cam.k) * s)
}

// ── panels ──────────────────────────────────────────────────────────────────────────────────

function kindChip(kind) {
  return h('span', { class: 'kchip', style: { background: KIND_COLOR[kind] ?? KIND_COLOR.other } }, KIND_BY_ID[kind]?.one ?? kind)
}

function fmtDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return new Date(ms).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })
}

function setFocus(id, { fly = false, panel = true } = {}) {
  S.focus = id && S.byId.has(id) ? id : null
  if (!S.focus) { $('detail').hidden = true; request(); writeHash(); return }
  if (panel) renderDetail()
  const card = S.lay?.cards.get(S.focus)
  if (card && fly) flyToCard(card)
  else if (card && panel) ensureVisibleSoon(card)
  writeHash()
  request()
}

function ensureVisibleSoon(card) { requestAnimationFrame(() => ensureVisible(card)) }

function renderDetail() {
  const e = S.byId.get(S.focus)
  const d = $('detail')
  $('shortlist').hidden = true
  if (!e) { d.hidden = true; return }
  const it = e.it
  const href = safeHref(it.url)
  const page = it.ext?.page ?? {}
  const pic = pictureSources(it)[0]
  const devs = devicesOf(it)
  const openOn = Array.isArray(it.ext?.openOn) ? it.ext.openOn : []
  const rel = (S.related?.[e.id] ?? []).filter((r) => S.byId.has(r.id)).slice(0, 8)
  const mark = S.marks[e.id]
  fill(d,
    h('div', { class: 'top' }, kindChip(e.c.kind), h('span', { class: 'host' }, e.c.host || it.source),
      h('button', { class: 'close', type: 'button', 'aria-label': 'Schließen', onclick: () => setFocus(null) }, '×')),
    h('h2', { id: 'd-title' }, href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, it.title || href) : (it.title || '')),
    pic ? h('img', {
      class: 'pic', src: pic, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy',
      onerror: (ev) => { const alt = pictureSources(it).find((s) => s !== ev.target.getAttribute('src') && !ev.target.dataset.tried); if (alt) { ev.target.dataset.tried = '1'; ev.target.src = alt } else ev.target.remove() },
    }) : null,
    Number.isFinite(e.c.price) ? h('div', { class: 'price' }, formatEuro(e.c.price), e.c.expired === true ? h('span', { class: 'gone' }, 'abgelaufen') : null) : null,
    (page.description || it.summary) ? h('p', { class: 'desc' }, page.description || it.summary) : null,
    h('div', { class: 'actions' },
      href ? h('a', { class: 'primary', href, target: '_blank', rel: 'noopener noreferrer' }, 'Öffnen ↗') : null,
      h('button', { type: 'button', 'aria-pressed': String(mark === 'star'), onclick: () => toggleMark(e.id, 'star') }, mark === 'star' ? '★ Gemerkt' : '☆ Merken'),
      h('button', { type: 'button', 'aria-pressed': String(mark === 'done'), onclick: () => toggleMark(e.id, 'done') }, mark === 'done' ? '✓ Erledigt' : 'Erledigt'),
    ),
    h('dl', {},
      devs.length ? [h('dt', {}, 'Offen auf'), h('dd', {}, (openOn.length ? openOn : devs).map((o) => `${o.label ?? o.device ?? o.id}${Number.isFinite(o.position) ? ` (Tab ${o.position})` : ''}`).join(', '))] : null,
      Number.isFinite(it.times?.firstSeenAt) && it.times.firstSeenAt > 0 ? [h('dt', {}, 'Zuerst gesehen'), h('dd', {}, fmtDate(it.times.firstSeenAt))] : null,
      page.publishedAt ? [h('dt', {}, 'Veröffentlicht'), h('dd', {}, fmtDate(Date.parse(page.publishedAt)) || String(page.publishedAt))] : null,
      page.availability ? [h('dt', {}, 'Verfügbarkeit'), h('dd', {}, String(page.availability).replace(/^https?:\/\/schema\.org\//, ''))] : null,
      page.status && page.status !== 'ok' ? [h('dt', {}, 'Seite gelesen'), h('dd', {}, page.status === 'blocked' ? 'nein — die Seite hat abgelehnt' : page.status === 'skipped' ? 'nein — bewusst nicht abgerufen' : 'nein')] : null,
      it.source !== 'openbrowsertabs' ? [h('dt', {}, 'Quelle'), h('dd', {}, it.source)] : null,
    ),
    e.c.why.length ? h('p', { class: 'why' }, `Warum hier: ${e.c.why.join(' · ')}`) : null,
    rel.length ? h('div', { class: 'rel' }, h('h3', {}, `Verbunden (${rel.length})`),
      rel.map((r) => {
        const o = S.byId.get(r.id)
        return h('button', { type: 'button', onclick: () => { setFocus(r.id, { fly: true }) } },
          h('span', { class: 't' }, o.it.title || o.c.host), h('span', { class: 'w' }, [(KIND_BY_ID[o.c.kind]?.one ?? ''), o.c.host, (r.why ?? []).slice(0, 2).join(' · ')].filter(Boolean).join(' — ')))
      })) : null,
  )
  d.hidden = false
}

function toggleMark(id, m) {
  if (S.marks[id] === m) delete S.marks[id]
  else S.marks[id] = m
  savePrefs()
  updateStarCount()
  toast(S.marks[id] === 'star' ? '★ gemerkt' : S.marks[id] === 'done' ? '✓ erledigt — ausgeblendet' : 'Markierung entfernt')
  if (m === 'done' && S.marks[id] === 'done' && !S.showDone) {
    // Move on to the next card before it disappears, as the stack of tabs would.
    const card = S.lay.cards.get(id)
    const next = neighbour(S.lay, card, 'right') ?? neighbour(S.lay, card, 'down') ?? neighbour(S.lay, card, 'left')
    relayout({ animate: true, fit: false })
    if (next && S.lay.cards.has(next.id)) setFocus(next.id)
    else setFocus(null)
  } else {
    if (S.focus === id) renderDetail()
    if (!$('shortlist').hidden) renderShortlist()
    renderLegend()
    request()
  }
}

function updateStarCount() {
  $('star-count').textContent = String(Object.values(S.marks).filter((m) => m === 'star').length)
}

function renderShortlist() {
  const el = $('shortlist')
  $('detail').hidden = true
  const stars = S.entries.filter((e) => S.marks[e.id] === 'star')
  const done = S.entries.filter((e) => S.marks[e.id] === 'done')
  const byKind = KINDS.map((k) => ({ k, list: stars.filter((e) => e.c.kind === k.id) })).filter((g) => g.list.length)
  const asText = () => stars.map((e) => `- ${e.it.title || e.c.host}${Number.isFinite(e.c.price) ? ` — ${formatEuro(e.c.price)}` : ''}\n  ${e.it.url}`).join('\n')
  fill(el,
    h('div', { class: 'top' }, h('strong', {}, `★ Gemerkt (${stars.length})`),
      h('button', { class: 'close', type: 'button', 'aria-label': 'Schließen', onclick: () => { el.hidden = true; request() } }, '×')),
    stars.length ? null : h('p', { class: 'muted' }, 'Noch nichts gemerkt. Karte antippen → „Merken“, oder S drücken.'),
    byKind.map((g) => [h('h3', { class: 'muted small' }, g.k.label),
      h('ol', {}, g.list.map((e) => h('li', {},
        h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); setFocus(e.id, { fly: true }) } }, e.it.title || e.c.host),
        h('span', { class: 'm' }, [e.c.host, Number.isFinite(e.c.price) ? formatEuro(e.c.price) : '', e.c.expired === true ? 'abgelaufen' : ''].filter(Boolean).join(' · ')))))]),
    h('div', { class: 'actions' },
      stars.length ? h('button', { type: 'button', onclick: () => copy(asText(), 'Liste kopiert') }, 'Als Text kopieren') : null,
      done.length ? h('button', { type: 'button', onclick: () => copy(done.map((e) => e.it.url).join('\n'), `${done.length} erledigte Adressen kopiert`) }, `Erledigte kopieren (${done.length})`) : null,
      done.length ? h('button', { type: 'button', onclick: () => { S.showDone = !S.showDone; relayout({ animate: true, fit: false }); renderShortlist() } }, S.showDone ? 'Erledigte ausblenden' : 'Erledigte zeigen') : null,
      (stars.length || done.length) ? h('button', { type: 'button', onclick: exportMarks }, 'Datei speichern') : null,
    ),
    h('p', { class: 'muted small' }, 'Gemerkt und erledigt bleibt nur in diesem Browser gespeichert.'),
  )
  el.hidden = false
  request()
}

async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); return } catch { /* not a secure context (http over Tailscale): the old way */ }
  const ta = h('textarea', { readonly: true, 'aria-hidden': 'true' })
  ta.value = text
  Object.assign(ta.style, { position: 'fixed', left: '-9999px', top: '0' })
  document.body.append(ta)
  ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  ta.remove()
  toast(ok ? msg : 'Kopieren nicht erlaubt')
}

function exportMarks() {
  const rows = S.entries.filter((e) => S.marks[e.id]).map((e) => ({ id: e.id, mark: S.marks[e.id], url: e.it.url, title: e.it.title, price: e.c.price, kind: e.c.kind }))
  const blob = new Blob([JSON.stringify({ type: 'stashling-raum-marks', version: 1, exportedAt: Date.now(), marks: rows }, null, 1)], { type: 'application/json' })
  const a = h('a', { href: URL.createObjectURL(blob), download: `stashling-raum-${new Date().toISOString().slice(0, 10)}.json` })
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}

let toastTimer = 0
function toast(msg) {
  const t = $('toast')
  if (!msg) { t.hidden = true; return }
  t.textContent = msg; t.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { t.hidden = true }, 2400)
}

// ── controls ────────────────────────────────────────────────────────────────────────────────

function renderControls() {
  const scope = $('scope')
  const tabsN = S.entries.filter((e) => isTab(e.it)).length
  fill(scope,
    h('button', { type: 'button', 'aria-pressed': String(S.scope === 'tabs'), disabled: tabsN ? null : true, title: tabsN ? 'Nur offene Tabs' : 'Noch keine Tabs importiert', onclick: () => { S.scope = 'tabs'; renderControls(); relayout() } }, `Tabs${tabsN ? ` ${tabsN}` : ''}`),
    h('button', { type: 'button', 'aria-pressed': String(S.scope === 'all'), title: 'Die ganze Sammlung', onclick: () => { S.scope = 'all'; renderControls(); relayout() } }, 'Alles'),
  )
  fill($('grouping'), ...GROUPINGS.map((g) => h('button', {
    type: 'button', 'aria-pressed': String(S.grouping === g.id), title: `Inseln nach ${g.label} (G wechselt)`,
    onclick: () => { S.grouping = g.id; renderControls(); relayout(); writeHash() },
  }, g.label)))
  $('lens').setAttribute('aria-pressed', String(S.lens))
  updateStarCount()
}

function renderLegend() {
  const counts = new Map()
  for (const e of scoped()) {
    if (S.lens && e.c.score < SHOPPING_MIN) continue
    if (!S.showDone && S.marks[e.id] === 'done') continue
    counts.set(e.c.kind, (counts.get(e.c.kind) ?? 0) + 1)
  }
  const done = scoped().filter((e) => S.marks[e.id] === 'done').length
  fill($('legend'),
    ...KINDS.filter((k) => counts.get(k.id)).map((k) => h('button', {
      type: 'button', 'aria-pressed': String(!S.hidden.has(k.id)),
      title: `${k.label} ein/aus — Doppelklick: nur diese`,
      onclick: () => { if (S.hidden.has(k.id)) S.hidden.delete(k.id); else S.hidden.add(k.id); relayout({ fit: true }) },
      ondblclick: () => { S.hidden = new Set(KINDS.map((x) => x.id).filter((x) => x !== k.id)); relayout({ fit: true }) },
    }, h('span', { class: 'dot', style: { background: KIND_COLOR[k.id] } }), k.label, h('span', { class: 'n' }, String(counts.get(k.id))))),
    done ? h('button', { type: 'button', 'aria-pressed': String(S.showDone), onclick: () => { S.showDone = !S.showDone; relayout({ fit: false }) } }, `✓ ${done} erledigt`) : null,
  )
  document.documentElement.style.setProperty('--top', `${$('bar').getBoundingClientRect().height + 8}px`)
  $('legend').style.top = `${$('bar').getBoundingClientRect().height}px`
}

function renderStatus() {
  const n = S.lay ? S.lay.cards.size : 0
  const all = scoped().length
  const devs = new Map()
  for (const e of scoped()) for (const d of devicesOf(e.it)) devs.set(d.id, d.label)
  const parts = [`${n}${n !== all ? ` von ${all}` : ''} ${S.scope === 'tabs' ? 'Tabs' : 'Einträge'}`]
  if (S.scope === 'tabs' && devs.size) parts.push([...devs.values()].join(', '))
  if (S.lay) parts.push(`${S.lay.islands.length} Inseln`)
  const at = Number(S.meta?.exportedAt)
  if (at > 0) parts.push(`Stand ${new Date(at).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}`)
  const lod = { dot: 'Übersicht', tile: 'Bilder', card: 'Karten', rich: 'Details' }[lodOf(S.cam.k)]
  parts.push(`Zoom: ${lod}`)
  $('status').textContent = parts.join(' · ')
}

function updateHits() {
  const ids = searchIds(shown(), S.q)
  S.hits = ids
  S.hitOrder = ids && S.lay ? [...S.lay.cards.values()].filter((c) => ids.has(c.id)).map((c) => c.id) : []
  S.hitAt = -1
  $('hits').textContent = ids ? `${ids.size}` : ''
}

function nextHit(dir = 1) {
  if (!S.hitOrder.length) return
  S.hitAt = (S.hitAt + dir + S.hitOrder.length) % S.hitOrder.length
  setFocus(S.hitOrder[S.hitAt], { fly: true })
}

// ── input: pointer ──────────────────────────────────────────────────────────────────────────

const P = new Map()
let drag = null
let pinch = null
let lastTap = null

function stopMotion() { S.anim = null; S.inertia = null; stopTour() }

canvas.addEventListener('pointerdown', (ev) => {
  canvas.focus({ preventScroll: true })
  canvas.setPointerCapture(ev.pointerId)
  stopMotion()
  P.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
  if (P.size === 1) drag = { x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, t: performance.now(), moved: false, samples: [] }
  if (P.size === 2) {
    const [a, b] = [...P.values()]
    const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2
    pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, k0: S.cam.k, w: toWorld(S.cam, cx, cy) }
    drag = null
  }
})

canvas.addEventListener('pointermove', (ev) => {
  if (!P.has(ev.pointerId)) {
    if (ev.pointerType === 'mouse') hoverAt(ev.clientX, ev.clientY)
    return
  }
  P.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
  if (pinch && P.size >= 2) {
    const [a, b] = [...P.values()]
    const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2
    const k = pinch.k0 * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0)
    const { min, max } = zoomLimits()
    const kk = Math.min(max, Math.max(min, k))
    S.cam = { k: kk, x: pinch.w[0] - cx / kk, y: pinch.w[1] - cy / kk }
    renderStatusSoon()
    request()
    return
  }
  if (drag) {
    const dx = ev.clientX - drag.x; const dy = ev.clientY - drag.y
    if (!drag.moved && Math.hypot(ev.clientX - drag.x0, ev.clientY - drag.y0) > 6) { drag.moved = true; canvas.classList.add('dragging') }
    if (drag.moved) {
      S.cam = { ...S.cam, x: S.cam.x - dx / S.cam.k, y: S.cam.y - dy / S.cam.k }
      const now = performance.now()
      drag.samples.push({ t: now, dx, dy })
      while (drag.samples.length && now - drag.samples[0].t > 90) drag.samples.shift()
      request()
    }
    drag.x = ev.clientX; drag.y = ev.clientY
  }
})

function endPointer(ev) {
  if (!P.has(ev.pointerId)) return
  P.delete(ev.pointerId)
  canvas.classList.remove('dragging')
  if (pinch) {
    if (P.size < 2) { pinch = null; drag = null; setCam(S.cam) }
    return
  }
  if (!drag) return
  const d = drag; drag = null
  if (d.moved) {
    const span = d.samples.length ? (d.samples[d.samples.length - 1].t - d.samples[0].t) || 16 : 16
    const sx = d.samples.reduce((s, v) => s + v.dx, 0); const sy = d.samples.reduce((s, v) => s + v.dy, 0)
    if (ev.type === 'pointerup' && d.samples.length > 1) S.inertia = { vx: sx / span, vy: sy / span }
    setCam(S.cam)
    return
  }
  if (ev.type !== 'pointerup') return
  const now = performance.now()
  const dbl = lastTap && now - lastTap.t < 320 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) < 30
  lastTap = dbl ? null : { t: now, x: ev.clientX, y: ev.clientY }
  if (dbl) doubleTapAt(ev.clientX, ev.clientY)
  else tapAt(ev.clientX, ev.clientY)
}
canvas.addEventListener('pointerup', endPointer)
canvas.addEventListener('pointercancel', endPointer)

function pick(sx, sy) {
  if (!S.lay) return null
  const [wx, wy] = toWorld(S.cam, sx, sy)
  return hitTest(S.lay, wx, wy)
}

function tapAt(sx, sy) {
  const hit = pick(sx, sy)
  const lod = lodOf(S.cam.k)
  if (!hit) { setFocus(null); return }
  if (lod === 'dot' || !hit.card) {
    // Far out a card is a pixel: a tap means "that island".
    const [, wy] = toWorld(S.cam, sx, sy)
    if (lod === 'dot' || wy < hit.island.y + ISLAND.head) { setFocus(null); flyToIsland(hit.island); return }
    setFocus(null)
    return
  }
  setFocus(hit.card.id)
}

function doubleTapAt(sx, sy) {
  const hit = pick(sx, sy)
  if (hit?.card) { setFocus(hit.card.id, { fly: true }); return }
  if (hit?.island && lodOf(S.cam.k) === 'dot') { flyToIsland(hit.island); return }
  flyTo(zoomAt(S.cam, sx, sy, 2, zoomLimits()))
}

function hoverAt(sx, sy) {
  const hit = pick(sx, sy)
  const id = hit?.card?.id ?? null
  const isl = hit?.island ?? null
  if (id !== S.hover || isl !== S.hoverIsland) {
    S.hover = id; S.hoverIsland = isl
    canvas.classList.toggle('pointing', Boolean(id || (isl && lodOf(S.cam.k) === 'dot')))
    canvas.title = id ? (S.byId.get(id)?.it.title ?? '') : (isl ? isl.label : '')
    request()
  }
}

// ── input: wheel ────────────────────────────────────────────────────────────────────────────

let trackpadUntil = 0
canvas.addEventListener('wheel', (ev) => {
  ev.preventDefault()
  stopMotion()
  const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? S.vh : 1
  const dx = ev.deltaX * unit; const dy = ev.deltaY * unit
  const now = performance.now()
  // A trackpad sends fractional or sideways deltas in streams; a mouse wheel sends whole notches.
  if (dx !== 0 || !Number.isInteger(ev.deltaY)) trackpadUntil = now + 600
  const notch = dx === 0 && Number.isInteger(ev.deltaY) && Math.abs(ev.deltaY) >= 40 && now > trackpadUntil
  const zoom = ev.ctrlKey || ev.metaKey || (S.wheel === 'zoom') || (S.wheel === 'auto' && notch)
  if (zoom) {
    const f = Math.exp(-dy * (ev.ctrlKey && !notch ? 0.012 : 0.0022))
    setCam(zoomAt(S.cam, ev.clientX, ev.clientY, f, zoomLimits()))
  } else {
    setCam({ ...S.cam, x: S.cam.x + (ev.shiftKey ? dy : dx) / S.cam.k, y: S.cam.y + (ev.shiftKey ? 0 : dy) / S.cam.k })
  }
  hoverAt(ev.clientX, ev.clientY)
  renderStatusSoon()
}, { passive: false })

// Safari's own pinch on a Mac trackpad.
canvas.addEventListener('gesturestart', (ev) => { ev.preventDefault(); canvas._g = S.cam.k })
canvas.addEventListener('gesturechange', (ev) => {
  ev.preventDefault()
  if (P.size >= 2) return // a touch pinch: the pointer handler already zooms (iPad sends both)
  const { min, max } = zoomLimits()
  const k = Math.min(max, Math.max(min, (canvas._g ?? S.cam.k) * ev.scale))
  setCam(zoomAt(S.cam, ev.clientX, ev.clientY, k / S.cam.k, zoomLimits()))
})

let statusTimer = 0
function renderStatusSoon() { clearTimeout(statusTimer); statusTimer = setTimeout(renderStatus, 120) }

// ── input: keys ─────────────────────────────────────────────────────────────────────────────

document.addEventListener('keydown', (ev) => {
  const typing = ev.target instanceof HTMLInputElement
  if (typing) {
    if (ev.key === 'Escape') { ev.target.value = ''; S.q = ''; updateHits(); ev.target.blur(); request(); writeHash() }
    if (ev.key === 'Enter') { nextHit(ev.shiftKey ? -1 : 1); ev.preventDefault() }
    return
  }
  if (!$('help').hidden) { if (ev.key === 'Escape' || ev.key === '?') $('help').hidden = true; return }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return
  const card = S.focus ? S.lay?.cards.get(S.focus) : null
  const c = { x: S.vw / 2, y: S.vh / 2 }
  const dirs = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }
  if (S.tour && (ev.key === ' ' || ev.key === 'ArrowRight' || ev.key === 'PageDown')) { ev.preventDefault(); tourStep(1); return }
  if (S.tour && (ev.key === 'ArrowLeft' || ev.key === 'PageUp')) { ev.preventDefault(); tourStep(-1); return }
  switch (ev.key) {
    case '/': ev.preventDefault(); $('q').focus(); return
    case '?': openHelp(); return
    case '+': case '=': setCam(zoomAt(S.cam, c.x, c.y, 1.5, zoomLimits())); renderStatusSoon(); return
    case '-': case '_': setCam(zoomAt(S.cam, c.x, c.y, 1 / 1.5, zoomLimits())); renderStatusSoon(); return
    case '0': case 'Home': fitAll(); return
    case 'b': case 'B': toggleLens(); return
    case 'g': case 'G': { const i = GROUPINGS.findIndex((g) => g.id === S.grouping); S.grouping = GROUPINGS[(i + (ev.shiftKey ? GROUPINGS.length - 1 : 1)) % GROUPINGS.length].id; renderControls(); relayout(); writeHash(); toast(`Inseln nach ${GROUPINGS.find((g) => g.id === S.grouping).label}`); return }
    case 'n': nextHit(1); return
    case 'N': nextHit(-1); return
    case 'p': case 'P': toggleTour(); return
    case 'Escape':
      if (!$('shortlist').hidden) { $('shortlist').hidden = true; request(); return }
      if (S.focus) { setFocus(null); return }
      if (S.hits) { S.q = ''; $('q').value = ''; updateHits(); request(); writeHash(); return }
      fitAll(); return
    case 'Enter': if (card) { const href = safeHref(S.byId.get(card.id)?.it.url); if (href) window.open(href, '_blank', 'noopener,noreferrer') } return
    case 's': case 'S': if (card) toggleMark(card.id, 'star'); return
    case 'x': case 'X': if (card) toggleMark(card.id, 'done'); return
    case 'f': case 'F': if (card) flyToCard(card); else if (S.hoverIsland) flyToIsland(S.hoverIsland); return
    case 'm': case 'M': mini.hidden = !mini.hidden; request(); return
    default:
  }
  if (/^[1-9]$/.test(ev.key) && S.lay?.islands[Number(ev.key) - 1]) { flyToIsland(S.lay.islands[Number(ev.key) - 1]); return }
  if (dirs[ev.key]) {
    ev.preventDefault()
    if (card) {
      const next = neighbour(S.lay, card, dirs[ev.key])
      if (next) { setFocus(next.id, { panel: true }); ensureVisible(next) }
      return
    }
    if (lodOf(S.cam.k) !== 'dot' && ['card', 'rich'].includes(lodOf(S.cam.k))) {
      // Nothing focused yet: start with the card nearest the middle of the screen.
      const [wx, wy] = toWorld(S.cam, c.x, c.y)
      let best = null; let bd = Infinity
      for (const cc of S.lay.cards.values()) { const d = Math.hypot(cc.x + cc.w / 2 - wx, cc.y + cc.h / 2 - wy); if (d < bd) { bd = d; best = cc } }
      if (best) setFocus(best.id)
      return
    }
    const step = 0.2
    const d = { left: [-step * S.vw, 0], right: [step * S.vw, 0], up: [0, -step * S.vh], down: [0, step * S.vh] }[dirs[ev.key]]
    flyTo({ k: S.cam.k, x: S.cam.x + d[0] / S.cam.k, y: S.cam.y + d[1] / S.cam.k })
  }
})

function toggleLens() {
  S.lens = !S.lens
  renderControls()
  relayout()
  writeHash()
  toast(S.lens ? 'Black Week: nur Deals, Produkte, Tests und alles mit Preis' : 'Alle Arten')
}

// ── tour (projector) ────────────────────────────────────────────────────────────────────────

function toggleTour() { if (S.tour) stopTour(); else startTour() }
function startTour() {
  if (!S.lay?.islands.length) return
  S.tour = { i: -1, timer: 0 }
  document.body.classList.add('touring')
  toast('Rundgang: Leertaste weiter, Esc beendet')
  tourStep(1)
}
function tourStep(dir) {
  if (!S.tour) return
  clearTimeout(S.tour.timer)
  const n = S.lay.islands.length
  S.tour.i = (S.tour.i + dir + n) % n
  const isl = S.lay.islands[S.tour.i]
  setFocus(null)
  const t = fitRect({ x: isl.x, y: isl.y, w: isl.w, h: isl.h }, S.vw, S.vh, 0.05, insets())
  S.anim = null
  const i = interpolateZoom(viewOf(S.cam, S.vw, S.vh), viewOf(t, S.vw, S.vh))
  S.anim = { i, t0: performance.now(), dur: Math.max(900, i.duration * 1.3) }
  request()
  S.tour.timer = setTimeout(() => tourStep(1), 9000)
}
function stopTour() {
  if (!S.tour) return
  clearTimeout(S.tour.timer)
  S.tour = null
  document.body.classList.remove('touring')
}

// ── help and coach ──────────────────────────────────────────────────────────────────────────

function openHelp() {
  const rows = [
    ['Zoomen', 'Zwei Finger spreizen · Strg + Mausrad · Trackpad-Pinch · Mausrad (Maus) · + und −'],
    ['Bewegen', 'Ziehen · mit zwei Fingern scrollen · Pfeiltasten'],
    ['Antippen', 'Karte: Details rechts (Telefon: unten) · weit draußen: Insel heranholen'],
    ['Doppelt tippen', 'Karte ganz nah heranholen'],
    ['Alles zeigen', '0 oder ⤢'],
    ['Inseln', 'G wechselt: Art · Thema · Seite · Gerät · Alter · 1–9 springt zur Insel'],
    ['Black Week', 'B: nur Deals, Produkte, Tests und alles mit Preis'],
    ['Suchen', '/ tippen · Enter springt zum nächsten Treffer · Esc löscht'],
    ['Karte gewählt', 'Pfeile: Nachbarkarte · Enter: öffnen · S: merken ★ · X: erledigt ✓'],
    ['Beamer', 'P: Rundgang durch alle Inseln (Leertaste weiter) · Adresse mit ?beamer: große Schrift'],
    ['Was man weit draußen sieht', 'Farbe = Art · hell = neuere Tabs · Linien = Verbindungen zwischen Inseln · roter Strich = Deal abgelaufen'],
  ]
  const wheel = h('div', { class: 'row' }, h('span', {}, 'Mausrad:'),
    ...[['auto', 'automatisch'], ['zoom', 'zoomt'], ['pan', 'scrollt']].map(([v, l]) => h('button', {
      class: 'pill', type: 'button', 'aria-pressed': String(S.wheel === v), style: S.wheel === v ? { borderColor: 'var(--accent)', fontWeight: '700' } : null,
      onclick: () => { S.wheel = v; savePrefs(); openHelp() },
    }, l)))
  fill($('help'), h('div', { class: 'box' },
    h('h2', {}, 'So bewegst du dich im Raum'),
    h('table', {}, h('tbody', {}, rows.map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b))))),
    wheel,
    h('div', { class: 'row' }, h('button', { class: 'pill', type: 'button', onclick: () => { $('help').hidden = true } }, 'Schließen (Esc)')),
  ))
  $('help').hidden = false
}
$('help').addEventListener('click', (ev) => { if (ev.target === $('help')) $('help').hidden = true })

function showCoach() {
  if (S.coachSeen) return
  const touch = matchMedia('(pointer: coarse)').matches
  fill($('coach'),
    h('span', {}, h('b', {}, 'Zoomen: '), touch ? 'zwei Finger spreizen' : 'Pinch, Strg+Rad oder + −'),
    h('span', {}, h('b', {}, 'Bewegen: '), touch ? 'ziehen' : 'ziehen oder scrollen'),
    h('span', {}, h('b', {}, 'Antippen: '), 'Details'),
    h('button', { type: 'button', onclick: () => { S.coachSeen = true; savePrefs(); $('coach').hidden = true } }, 'Verstanden'),
  )
  $('coach').hidden = false
}

// ── wiring ──────────────────────────────────────────────────────────────────────────────────

function resize() {
  const prev = S.vw ? viewOf(S.cam, S.vw, S.vh) : null
  S.dpr = Math.min(2.5, window.devicePixelRatio || 1)
  S.vw = window.innerWidth; S.vh = window.innerHeight
  S.phone = matchMedia('(max-width: 680px)').matches
  canvas.width = Math.round(S.vw * S.dpr); canvas.height = Math.round(S.vh * S.dpr)
  if (prev) S.cam = camOf([prev[0], prev[1], prev[2]], S.vw, S.vh)
  renderLegend()
  // Turned the phone, or a window went from wide to tall: lay the islands out for the new shape.
  const shape = S.vw >= S.vh * 1.1 ? 'wide' : S.vw * 1.1 <= S.vh ? 'tall' : 'square'
  if (S.lay && S.shape && shape !== S.shape) relayout({ animate: true, fit: true })
  S.shape = shape
  request()
}
window.addEventListener('resize', resize)
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', theme)

$('lens').addEventListener('click', toggleLens)
$('q').addEventListener('input', (ev) => { S.q = ev.target.value; updateHits(); request(); writeHash() })
$('help-btn').addEventListener('click', openHelp)
$('shortlist-btn').addEventListener('click', () => { if ($('shortlist').hidden) renderShortlist(); else { $('shortlist').hidden = true; request() } })
$('zoom').addEventListener('click', (ev) => {
  const z = ev.target.closest('button')?.dataset.z
  const c = { x: (S.vw - insets().right) / 2, y: S.vh / 2 }
  if (z === 'in') flyTo(zoomAt(S.cam, c.x, c.y, 1.8, zoomLimits()))
  if (z === 'out') flyTo(zoomAt(S.cam, c.x, c.y, 1 / 1.8, zoomLimits()))
  if (z === 'fit') fitAll()
  renderStatusSoon()
})

function minimapTo(ev) {
  const m = mini._map
  if (!m || !S.lay) return
  const r = mini.getBoundingClientRect()
  const wx = (ev.clientX - r.left - m.ox) / m.s; const wy = (ev.clientY - r.top - m.oy) / m.s
  stopMotion()
  setCam({ k: S.cam.k, x: wx - S.vw / S.cam.k / 2, y: wy - S.vh / S.cam.k / 2 })
}
mini.addEventListener('pointerdown', (ev) => { mini.setPointerCapture(ev.pointerId); minimapTo(ev) })
mini.addEventListener('pointermove', (ev) => { if (ev.buttons) minimapTo(ev) })

// The projector hides its chrome after a few quiet seconds.
let idleTimer = 0
function wake() {
  document.body.classList.remove('idle')
  clearTimeout(idleTimer)
  if (S.beamer) idleTimer = setTimeout(() => document.body.classList.add('idle'), 3500)
}
for (const t of ['pointermove', 'keydown', 'pointerdown']) document.addEventListener(t, wake, { passive: true })

$('file').addEventListener('change', async (ev) => {
  const f = ev.target.files?.[0]
  if (!f) return
  const { items, meta } = parseInterchange(await f.text())
  if (!items.length) { $('empty-why').textContent = 'Die Datei enthält keine Einträge.'; return }
  ingest(items, meta, null)
  $('empty').hidden = true
  start(null)
})

function start(focusId) {
  theme()
  renderControls()
  resize()
  relayout({ animate: false, fit: true })
  if (focusId && S.lay.cards.has(focusId)) setFocus(focusId, { fly: true })
  if (S.q) { $('q').value = S.q; updateHits() }
  if (S.beamer) { document.body.classList.add('beamer'); theme(); wake() }
  showCoach()
}

loadPrefs()
const focusId = readHash()
if (S.beamer) document.body.classList.add('beamer')
theme()
resize()
if (await load()) start(focusId)
else $('empty').hidden = false
