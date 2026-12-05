/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Kleinanzeigen — classified ads. The third domain, and the one that needs the contract's
 * second "gone" axis.
 *
 * A PORT, NOT A REWRITE. This is `grosse-kleinanzeigen/src/lib/parse.js` (v0.6.0), whose new-
 * layout path was checked field by field against 161 real watchlist entries and the page's own
 * server-rendered data. Every rule below is that parser's rule: the strict full-match price
 * grammar, "old price = the struck-through leaf", "status only from a STRUCTURAL prefix span or
 * the overlay icon, never from the seller's title text", the strict watchlist filter, and
 * "a redirect away from /s-anzeige/ means the ad is gone". It runs on `_shared/dom.js` instead
 * of a browser DOM so the tree questions it asks stay the same questions. The owner's own
 * direction, recorded in that repo's AGENTS.md: the PARSER moves here, so a markup fix happens
 * in one place. That note also kept ranking and taxonomy there; the owner has since asked for
 * them here too, and they live beside this file as `plugins/kleinanzeigen-market.js`.
 *
 * Proven against the original by running both over the same pages — the three synthetic
 * fixtures in CI, and locally over real saved pages that never enter this repository. See
 * `docs/connectors/kleinanzeigen.md` for the measured result.
 *
 * TWO MARKUP GENERATIONS, DISPATCHED PER TILE. Kleinanzeigen rolls layouts out per page type
 * and per user. Legacy `.aditem` tiles and new Astro/Tailwind tiles can appear on the same
 * site on the same day, so the choice is made for every tile, not once per page — a partial
 * rollout parses completely instead of half-failing. The new path uses NO class names to find
 * things: Tailwind utility classes churn on every deploy. Only structure (a heading holding an
 * ad link), `svg[data-title]` icon markers, a strict price grammar and leaf text.
 *
 * NEVER STORE WHAT THE PAGE EMBEDS. The new Merkliste carries its data in `<astro-island
 * props>`, including a `csrfToken` and a `tmxSessionId`. The original uses it only as test
 * ground truth, and so does this. `raw` keeps each tile's own source and is scrubbed and checked
 * before it is kept; a tile that still mentions a token after scrubbing is stored WITHOUT raw
 * rather than with one. See `scrubTile`.
 */

import { defineConnector, ACQUISITION_STRATEGIES } from '../../core/src/connector.js'
import { parseHtml } from './_shared/dom.js'
import { fnv1a64 } from './_shared/hash.js'

const ID = 'kleinanzeigen'
const KIND = 'listing'
const VERSION = '1.0.0'

const ORIGIN = 'https://www.kleinanzeigen.de'

// ── legacy selector table (".aditem"), verbatim from the original's SEL ─────────────────────

const SEL = {
  itemTitle: ['h2 a', '.aditem-main--middle h2', 'h2', 'a.ellipsis'],
  // Search uses --price-shipping--price, the Merkliste --price (both verified against real
  // pages 2026-07-05/06). The generic fallback is last because it could also hit --old-price.
  itemPrice: ['.aditem-main--middle--price-shipping--price', '.aditem-main--middle--price', 'p[class*="price"]'],
  itemDisabled: ['.aditem-main--middle--disabled'],
  itemDesc: ['.aditem-main--middle--description'],
  itemShipping: ['.aditem-main--middle--price-shipping--shipping', '[class*="shipping"]'],
  itemLocation: ['.aditem-main--top--left', '[class*="top--left"]'],
  itemTags: '.simpletag',
  detailTitle: ['#viewad-title', 'h1[id*="title"]', 'h1'],
  detailPrice: ['#viewad-price', 'h2[id*="price"]'],
  detailDesc: ['#viewad-description-text'],
  detailAttr: '.addetailslist--detail',
  detailAttrValue: '.addetailslist--detail--value',
}

/** Text that marks a deleted or expired ad page (lowercase). Verbatim from the original. */
const GONE_MARKERS = [
  'nicht mehr verfügbar', 'nicht mehr verfuegbar', 'wurde gelöscht',
  'wurde geloescht', 'anzeige ist beendet', 'nicht mehr online',
  'leider nicht mehr aktuell', 'anzeige nicht gefunden',
]

// ── the new layout's grammar ────────────────────────────────────────────────────────────────

/**
 * A leaf's ENTIRE text must be a price: "475 € VB", "1.299 €", "Zu verschenken". Full match
 * rather than "contains" keeps descriptions ("Preis: 50 € VB") and shipping lines ("Versand ab
 * 2,49 €") out of the price search — the fixture has a row whose ONLY price-looking text is in
 * its description, and that row must come out with no price at all.
 */
const PRICE_LEAF = /^(?:(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?\s*€(?:\s*(?:VB|VHB))?|(?:zu\s+)?verschenken|VB|VHB)$/i
/** The span that prefixes a title link: "Gelöscht • ", "Reserviert • ". */
const STATUS_WORD = /^(gel(?:ö|oe)scht|reserviert)\s*[•·]?$/i
const SHIPPING_LEAF = /^(?:direkt kaufen|versand möglich)$/i

const normText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

function q(root, candidates) {
  for (const sel of candidates) {
    const el = root.querySelector(sel)
    if (el) return el
  }
  return null
}

function qText(root, candidates) {
  const el = q(root, candidates)
  return el ? normText(el.textContent) : ''
}

// ── prices ──────────────────────────────────────────────────────────────────────────────────

/**
 * "1.299,50 € VB" → { cents: 129950, negotiable: true, giveaway: false }.
 *
 * In CENTS, because §3 of the contract wants the unit in the key and a float of euros is how
 * "1.299,50" becomes 1299.4999999. The original returns rounded whole euros; `euros` below is
 * that value, kept so the parity check can compare like with like.
 */
export function parsePrice(text) {
  const s = String(text ?? '').trim()
  if (!s) return { cents: null, euros: null, negotiable: false, giveaway: false }
  if (/verschenken/i.test(s)) return { cents: 0, euros: 0, negotiable: false, giveaway: true }
  const m = s.replace(/\./g, '').replace(',', '.').match(/(\d+(?:\.\d+)?)/)
  const value = m ? Number.parseFloat(m[1]) : null
  return {
    cents: value === null ? null : Math.round(value * 100),
    euros: value === null ? null : Math.round(value),
    negotiable: /\bvb\b|\bvhb\b/i.test(s),
    giveaway: false,
  }
}

/**
 * Is this node, or an ancestor up to `root`, drawn struck-through?
 *
 * Class, tag and inline-style based. The original also consults computed style when a real
 * layout exists (the content script); there is no layout here, and the class/tag checks are the
 * ones that decide on every page measured — Tailwind's `line-through` is a class.
 */
function isStruck(node, root) {
  for (let n = node; n; n = n.parentElement) {
    if (/(^|[\s:])line-through(\s|$)/.test(n.getAttribute('class') ?? '')) return true
    if (/^(S|DEL|STRIKE)$/.test(n.tagName)) return true
    if (/line-through/i.test(n.getAttribute('style') ?? '')) return true
    if (n === root) break
  }
  return false
}

function priceLeaves(el) {
  const out = []
  for (const n of el.querySelectorAll('span, p, div, s, del, strong, b')) {
    if (n.children.length) continue
    const t = normText(n.textContent)
    if (t && t.length <= 24 && PRICE_LEAF.test(t)) out.push({ node: n, text: t, struck: isStruck(n, el) })
  }
  return out
}

/** Current price = first non-struck leaf that is not a bare "VB"; old price = the struck one. */
function newPrice(el) {
  const leaves = priceLeaves(el)
  const current = leaves.filter((l) => !l.struck)
  const first = current.find((l) => !/^(vb|vhb)$/i.test(l.text)) ?? null
  const old = leaves.find((l) => l.struck && /\d/.test(l.text)) ?? null
  const parsed = parsePrice(first ? first.text : '')
  return {
    ...parsed,
    negotiable: parsed.negotiable || current.some((l) => /\b(vb|vhb)\b/i.test(l.text)),
    old: old ? parsePrice(old.text) : null,
    nodes: leaves.map((l) => l.node),
  }
}

// ── the new layout ──────────────────────────────────────────────────────────────────────────

function readLdJson(el) {
  const s = el.querySelector('script[type="application/ld+json"]')
  if (!s) return null
  try {
    const data = JSON.parse(s.textContent)
    const obj = Array.isArray(data) ? data.find((d) => d.title || d.name) : data
    return obj ? { title: obj.title || obj.name || null, description: obj.description || null } : null
  } catch {
    return null
  }
}

function newHeading(el) {
  for (const h of el.querySelectorAll('h2, h3')) {
    if (h.querySelector('a[href*="/s-anzeige/"]')) return h
  }
  return el.querySelector('h2, h3')
}

/**
 * Title and status from two independent signals — the span that prefixes the title link and
 * the overlay icon on the photo. Only a STRUCTURAL prefix counts, so a seller's own title like
 * "Reserviert für Anna" is never read as a status.
 */
function newTitleAndStatus(el, heading) {
  let status = null
  let title = ''
  if (heading) {
    const link = heading.querySelector('a') ?? heading
    const lead = link.firstElementChild
    let skip = null
    if (lead && lead.tagName === 'SPAN') {
      const m = normText(lead.textContent).match(STATUS_WORD)
      if (m) {
        skip = lead
        status = /reserviert/i.test(m[1]) ? 'reserved' : 'deleted'
      }
    }
    // childNodes, not the link's textContent: skips the status span, and the framework comment
    // markers (<!--$-->) that would otherwise leak into the title.
    title = normText(link.childNodes
      .filter((n) => n !== skip && (n.nodeType === 1 || n.nodeType === 3))
      .map((n) => n.textContent).join(''))
  }
  if (!title) {
    const labelled = el.querySelector('a[href*="/s-anzeige/"][aria-label]')
    title = normText((labelled?.getAttribute('aria-label') ?? '').replace(/^Anzeige\s+/i, ''))
  }
  if (!title) title = normText(el.querySelector('img[alt]')?.getAttribute('alt') ?? '')
  if (el.querySelector('svg[data-title="adDisabled"]')) status = 'deleted'
  else if (!status && el.querySelector('svg[data-title="reservedOutline"]')) status = 'reserved'
  return { title, status: status ?? 'active' }
}

/** Text of a subtree with one element (and everything under it) left out. */
function textWithout(node, skip) {
  if (!node) return ''
  if (node === skip) return ''
  if (node.nodeType === 3) return node.data
  if (node.nodeType !== 1) return ''
  return node.childNodes.map((c) => textWithout(c, skip)).join('')
}

/** Text of a subtree with every <svg> left out — the original clones and removes them. */
function textWithoutSvg(node) {
  if (node.nodeType === 3) return node.data
  if (node.nodeType !== 1 || node.tagName === 'SVG') return ''
  return node.childNodes.map(textWithoutSvg).join('')
}

function newLocation(el) {
  const holder = el.querySelector('svg[data-title="locationOutline"]')?.parentElement
  return holder ? normText(textWithoutSvg(holder)) : ''
}

function newShipping(el) {
  if (el.querySelector('[data-dhl-promotion], svg[data-title="packageOutline"]')) return true
  if (/versand möglich/i.test(normText(el.textContent))) return true
  for (const n of el.querySelectorAll('span, div, p')) {
    if (!n.children.length && SHIPPING_LEAF.test(normText(n.textContent))) return true
  }
  return false
}

/** First <p> after the heading that is not the price and not inside a button or link. */
function newDescription(el, heading, priceNodes) {
  if (!heading) return null
  for (const p of el.querySelectorAll('p')) {
    if (!(heading.compareDocumentPosition(p) & 4)) continue
    if (heading.contains(p) || p.closest('button, a')) continue
    if (priceNodes.some((n) => n === p || p.contains(n))) continue
    const t = normText(p.textContent)
    if (t) return t.slice(0, 300)
  }
  return null
}

function absolute(href, baseUrl) {
  if (!href) return null
  try { return new URL(href, baseUrl || ORIGIN).href } catch { return null }
}

/** ".../s-anzeige/<slug>/2145678901-228-6811" → "2145678901". */
export function adIdFromUrl(url) {
  const m = String(url ?? '').match(/\/(\d{6,})(?:-\d+-\d+)?(?:[/?#]|$)/)
  return m ? m[1] : null
}

function parseItemNew(el, baseUrl) {
  const link = el.querySelector('a[href*="/s-anzeige/"]')
  const href = el.getAttribute('data-href') || link?.getAttribute('href') || ''
  const id = el.getAttribute('data-adid') || adIdFromUrl(href)
  if (!id) return null
  const ld = readLdJson(el) ?? {}
  const heading = newHeading(el)
  const hs = newTitleAndStatus(el, heading)
  const title = ld.title || hs.title
  if (!title) return null
  const price = newPrice(el)
  return {
    id: String(id),
    url: absolute(href, baseUrl),
    title,
    price: price.euros,
    priceCents: price.cents,
    oldPrice: price.old?.euros ?? null,
    oldPriceCents: price.old?.cents ?? null,
    negotiable: price.negotiable,
    giveaway: price.giveaway,
    shipping: newShipping(el),
    locationText: newLocation(el),
    descriptionSnippet: ld.description
      ? ld.description.replace(/\s+/g, ' ').trim().slice(0, 300)
      : newDescription(el, heading, price.nodes),
    status: hs.status,
    layout: 'new',
  }
}

// ── the legacy layout (".aditem") ───────────────────────────────────────────────────────────

function isLegacyLayout(el) {
  return el.classList.contains('aditem') || Boolean(el.querySelector('.aditem, [class*="aditem-main"]'))
}

function parseItemOld(el, baseUrl) {
  const linkEl = el.querySelector('a[href*="/s-anzeige/"]')
  const href = el.getAttribute('data-href') || linkEl?.getAttribute('href') || ''
  // The Merkliste carries data-adid on the surrounding <li>, search pages on the <article>
  // itself (verified 2026-07-06).
  const holder = el.closest('[data-adid]')
  const id = el.getAttribute('data-adid') || holder?.getAttribute('data-adid') || adIdFromUrl(href)
  if (!id) return null
  const title = qText(el, SEL.itemTitle)
  if (!title) return null
  const price = parsePrice(qText(el, SEL.itemPrice))
  const tags = el.querySelectorAll(SEL.itemTags).map((t) => t.textContent.trim().toLowerCase())
  // Shipping is a ".simpletag" badge ("Versand möglich") since 2026-07; the Merkliste shows no
  // shipping badge at all, but "Direkt kaufen" requires shipping.
  const shipping = tags.some((t) => t.includes('versand m') || t.includes('direkt kaufen'))
    || qText(el, SEL.itemShipping).toLowerCase().includes('versand m')
  const disabled = qText(el, SEL.itemDisabled).toLowerCase()
  let status = 'active'
  if (disabled.includes('reserviert') || tags.some((t) => t.includes('reserviert'))
      || /^\s*reserviert\b/i.test(title)) status = 'reserved'
  if (/gel(ö|oe)scht/.test(disabled) || tags.some((t) => /gel(ö|oe)scht/.test(t))) status = 'deleted'
  return {
    id: String(id),
    url: absolute(href, baseUrl),
    title: title.replace(/^\s*(reserviert|gel(ö|oe)scht)\s*[•·:\-]?\s*/i, ''),
    price: price.euros,
    priceCents: price.cents,
    oldPrice: null,
    oldPriceCents: null,
    negotiable: price.negotiable,
    giveaway: price.giveaway,
    shipping,
    locationText: qText(el, SEL.itemLocation),
    descriptionSnippet: qText(el, SEL.itemDesc) || null,
    status,
    layout: 'legacy',
  }
}

/**
 * The tile's photo. `src` first, then the first `srcset` candidate (lazy-loaded tiles carry a
 * placeholder `src` and the real image in `srcset` or `data-src`). Only http(s) — a `data:`
 * placeholder is not a thumbnail.
 */
function tileImage(el, baseUrl) {
  for (const img of el.querySelectorAll('img')) {
    const candidates = [
      img.getAttribute('src'),
      img.getAttribute('data-src'),
      (img.getAttribute('srcset') ?? '').split(',')[0]?.trim().split(/\s+/)[0],
    ]
    for (const c of candidates) {
      const abs = c ? absolute(c, baseUrl) : null
      if (abs && /^https?:/i.test(abs)) return abs
    }
  }
  return null
}

/**
 * A real Merkliste entry carries a remove control — legacy `.watchlist-remove`, new a trash
 * icon or an "Entfernen" button. Recommendation carousels do not.
 */
function isWatchlistItem(el) {
  if (el.querySelector('.watchlist-remove, svg[data-title="trashOutline"]')) return true
  return el.querySelectorAll('button').some((b) => /entfernen/i.test(b.textContent))
}

// ── raw, and the tokens it must never carry ─────────────────────────────────────────────────

/** Strings that must never reach storage or an export. Checked AFTER scrubbing. */
const SECRET_MARKERS = /csrfToken|tmxSessionId|sessionId|accessToken|authToken/i

/**
 * A tile's verbatim source, minus anything the page embedded for its own JavaScript.
 *
 * `props="…"` is where Astro islands carry their state; it is removed whole. Then the result is
 * CHECKED, and if anything that looks like a token survived, `null` is returned — the item is
 * kept without its raw rather than with a secret in it. Losing a raw is recoverable on the next
 * scrape; a session token in an export file that gets copied around is not.
 */
export function scrubTile(html) {
  const scrubbed = String(html ?? '')
    .replace(/\s(?:props|ssr-props|data-props)\s*=\s*"[^"]*"/gi, '')
    .replace(/\s(?:props|ssr-props|data-props)\s*=\s*'[^']*'/gi, '')
  return SECRET_MARKERS.test(scrubbed) ? null : scrubbed
}

// ── pages ───────────────────────────────────────────────────────────────────────────────────

/** 'watchlist' | 'detail' | 'search' | 'other' — the original's `detectPageType`. */
export function pageType(url) {
  let u
  try { u = new URL(url) } catch { return 'other' }
  if (u.pathname.includes('m-merkliste')) return 'watchlist'
  if (u.pathname.includes('/s-anzeige/')) return 'detail'
  if (/^\/s-/.test(u.pathname)) return 'search'
  return 'other'
}

/**
 * A saved search's list id: the path, without paging. `/s-10115/cap/seite:2/k0l3331r20` and
 * page 1 of the same search are ONE list, so a scan that reads three pages files every hit
 * under the same name.
 */
export function searchListId(url) {
  let u
  try { u = new URL(url) } catch { return null }
  const path = u.pathname
    .replace(/\/seite:\d+/i, '')
    .replace(/\/+$/, '')
    .replace(/^\/s-/, '')
    .toLowerCase()
  return path ? `search:${path}` : null
}

/**
 * A listing page → one raw tile per ad, deduplicated, in the page's own order.
 *
 * On the WATCHLIST the filter is strict, and that is a scar rather than a preference: an
 * earlier "no tile has a remove control, so take everything" fallback turned an empty or
 * still-loading Merkliste plus one recommendation card into "the whole Merkliste is that one
 * card", and the full-snapshot capture then flagged every real entry as removed. If the control
 * changes, this now returns zero rows — visible, and harmless — instead of a confident lie.
 *
 * @param {string} html
 * @param {{url?: string}} [ctx]
 */
export function parseList(html, ctx = {}) {
  const doc = parseHtml(html)
  const baseUrl = ctx.url || ORIGIN
  const strict = pageType(baseUrl) === 'watchlist'
  const byId = new Map()
  const onWatchlist = new Set()

  for (const el of doc.querySelectorAll('article.aditem, [data-adid], article')) {
    const rec = isLegacyLayout(el) ? parseItemOld(el, baseUrl) : parseItemNew(el, baseUrl)
    if (!rec?.id) continue
    // The thumbnail is the one field here the original does not extract. Kept outside the
    // ported functions so the parity check compares exactly what the original produces.
    if (!byId.has(rec.id)) byId.set(rec.id, { ...rec, thumbUrl: tileImage(el, baseUrl), tile: el.outerHTML })
    if (isWatchlistItem(el)) onWatchlist.add(rec.id)
  }

  const rows = [...byId.values()].filter((r) => !strict || onWatchlist.has(r.id))
  return rows.map((r, i) => ({ type: 'tile', index: i + 1, ...r }))
}

/**
 * An ad page → the ad, or the fact that it is gone.
 *
 * Deleted ads do NOT answer 404. Kleinanzeigen redirects to a category page (verified
 * 2026-07-05), so a final URL without "/s-anzeige/" is the reliable signal — and the reason a
 * status-code-only liveness probe would report every deleted ad as alive. The host must pass
 * the URL AFTER redirects as `ctx.finalUrl`.
 *
 * @param {string} html
 * @param {{url: string, finalUrl?: string}} ctx
 */
export function parseDetail(html, ctx = {}) {
  const url = ctx.url
  const id = adIdFromUrl(url)
  if (!id) {
    const err = new Error(`NOT_AN_AD_URL: no ad id in ${url}`)
    err.code = 'NOT_AN_AD_URL'
    throw err
  }

  if (ctx.finalUrl && !String(ctx.finalUrl).includes('/s-anzeige/')) {
    return {
      type: 'detail', id, url, title: null, price: null, priceCents: null,
      negotiable: false, giveaway: false, status: 'deleted',
      evidence: { kind: 'redirect', to: String(ctx.finalUrl) },
    }
  }

  const doc = parseHtml(html)
  // THE ONE DELIBERATE DEVIATION FROM THE ORIGINAL. It searches the whole body for a gone
  // phrase, which includes the seller's own description — and "Farbe Rot ist nicht mehr
  // verfügbar" is an ordinary sentence for a seller to write. That would tombstone a live ad. A
  // real gone page states it in a banner, never only inside the description, so leaving the
  // description out cannot cost a real tombstone; it can only prevent a false one.
  const descEl = q(doc, SEL.detailDesc)
  const bodyText = normText(textWithout(doc.body, descEl)).toLowerCase()
  const rawTitle = qText(doc, SEL.detailTitle)
  const price = parsePrice(qText(doc, SEL.detailPrice))
  let status = 'active'
  let evidence = null
  const marker = GONE_MARKERS.find((m) => bodyText.includes(m))
  if (marker) {
    status = 'deleted'
    evidence = { kind: 'marker', text: marker }
  } else if (/^reserviert\b/i.test(rawTitle)) {
    status = 'reserved'
  }

  // Structured attributes, e.g. "Zustand: Gut" (verified 2026-07-06).
  const attributes = {}
  for (const el of doc.querySelectorAll(SEL.detailAttr)) {
    const valEl = el.querySelector(SEL.detailAttrValue)
    if (!valEl) continue
    const value = normText(valEl.textContent)
    const label = normText(el.textContent.replace(valEl.textContent, '')).toLowerCase()
    if (label) attributes[label] = value
  }

  return {
    type: 'detail',
    id,
    url,
    title: rawTitle.replace(/^reserviert\s*[•·:\-]?\s*/i, '') || null,
    price: price.euros,
    priceCents: price.cents,
    negotiable: price.negotiable,
    giveaway: price.giveaway,
    description: qText(doc, SEL.detailDesc) || null,
    attributes: Object.keys(attributes).length ? attributes : null,
    status,
    evidence,
  }
}

// ── normalize ───────────────────────────────────────────────────────────────────────────────

/** "10178 Lichtenberg (11 km)" → { postalCode: '10178', place: 'Lichtenberg', km: 11 } */
export function splitLocation(text) {
  const s = normText(text)
  const km = /\((\d+(?:[.,]\d+)?)\s*km\)/i.exec(s)
  const rest = s.replace(/\(\s*\d+(?:[.,]\d+)?\s*km\s*\)/i, '').trim()
  const pc = /^(\d{5})\s+(.*)$/.exec(rest)
  return {
    postalCode: pc ? pc[1] : null,
    place: pc ? pc[2] || null : rest || null,
    km: km ? Number.parseFloat(km[1].replace(',', '.')) : undefined,
  }
}

function defined(obj) {
  const out = {}
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null) out[k] = v
  return out
}

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/**
 * Liveness from what the page itself asserts.
 *
 * `reserved` is NOT a liveness state: the ad is up, someone has dibs. It stays `live` here and
 * travels as `ext.saleState` with a term facet. Whether reserved should become a first-class
 * liveness state is open decision 4 in docs/WORKLOG.md, and this is deliberately the choice
 * that changes no contract.
 */
function livenessFor(status, at, evidence) {
  if (status === 'deleted') {
    return { state: 'gone', checkedAt: at, evidence: evidence ?? { kind: 'tile-status', text: 'gelöscht' } }
  }
  return { state: 'live', checkedAt: at, evidence: null }
}

function passThroughUser(ctx) {
  const u = ctx.user
  return u && typeof u === 'object' && !Array.isArray(u) ? { user: u } : {}
}

function timesFrom(ctx) {
  const at = finite(ctx.capturedAt) ?? 0
  return { publishedAt: null, firstSeenAt: at, lastSeenAt: at, capturedAt: at }
}

function normalizeTile(t, ctx) {
  const at = finite(ctx.capturedAt) ?? 0
  const list = ctx.list ?? null
  const loc = splitLocation(t.locationText)
  const body = scrubTile(t.tile)
  return {
    source: ID,
    sourceId: t.id,
    kind: KIND,
    url: t.url ?? `${ORIGIN}/s-anzeige/${t.id}`,
    // A dedup KEY, not asserted to be fetchable — the slug and the trailing category/location
    // numbers vary for one ad, the id does not. `url` stays the address the page gave.
    canonicalUrl: `${ORIGIN}/s-anzeige/${t.id}`,

    title: t.title ?? '',
    summary: t.descriptionSnippet ?? '',
    thumb: t.thumbUrl ? { url: t.thumbUrl, derived: false } : null,

    lists: list ? [list] : [],
    order: list && Number.isFinite(t.index) ? { [list]: t.index } : {},
    tags: [],
    categories: [],

    // Absent is not zero. "VB" with no amount has no price; "Zu verschenken" has a price of 0.
    metrics: defined({
      priceCents: finite(t.priceCents),
      oldPriceCents: finite(t.oldPriceCents),
      distanceKm: loc.km,
    }),

    times: timesFrom(ctx),
    liveness: livenessFor(t.status, at, null),
    membership: { state: 'listed', checkedAt: at },

    ext: defined({
      saleState: t.status,
      negotiable: Boolean(t.negotiable),
      giveaway: Boolean(t.giveaway),
      shipping: Boolean(t.shipping),
      locationText: t.locationText || null,
      postalCode: loc.postalCode,
      place: loc.place,
      layout: t.layout,
    }),

    raw: body === null
      ? null
      : {
          body,
          contentType: 'text/html',
          hash: `fnv1a64-${fnv1a64(body)}`,
          capturedAt: at,
          connectorVersion: VERSION,
        },

    ...passThroughUser(ctx),
  }
}

/**
 * A detail fetch → a partial Item that ENRICHES what a list already created.
 *
 * It carries no `lists`: a detail page is not a list, and an ad page you happened to open does
 * not join your collection by being read. Admission — "only a list may create, a detail page
 * may only enrich" — is open decision 1 in docs/WORKLOG.md; until it is decided the HOST is what
 * enforces it, by only ever running detail fetches for items that already exist.
 */
function normalizeDetail(d, ctx) {
  const at = finite(ctx.capturedAt) ?? 0
  const gone = d.status === 'deleted'
  return {
    source: ID,
    sourceId: d.id,
    kind: KIND,
    url: d.url,
    canonicalUrl: `${ORIGIN}/s-anzeige/${d.id}`,
    // A gone page has no title; an empty title must not overwrite the one the list captured,
    // and mergeItems keeps the existing value when the incoming one is empty.
    title: d.title ?? '',
    summary: d.description ?? '',
    lists: [],
    // A gone page has no price, and the LAST price seen is exactly what the sell-side research
    // wants to keep — so nothing is written and `mergeItems` keeps the stored one.
    metrics: gone ? {} : defined({ priceCents: finite(d.priceCents) }),
    // Not a sighting. `lastSeenAt` takes the later value and a changed one counts as a new
    // sighting, so stamping it here would make a status check look like "seen on your list
    // again" — and every "check what has NOT been seen lately" rule would skip it forever.
    times: { publishedAt: null, firstSeenAt: 0, lastSeenAt: 0, capturedAt: finite(ctx.capturedAt) ?? 0 },
    liveness: livenessFor(d.status, at, d.evidence),
    // No `membership`. Reading an ad page says nothing about whether it is on your list, and a
    // fresh `checkedAt` here would out-rank a real "unlisted" and flip it back to listed.
    //
    // `ext` IS written, and a later list sweep will replace it for any ad still on a list —
    // `mergeItems` replaces `ext` wholesale. That loses `attributes` for listed ads, which is
    // tolerable because the tile carries fresher sale state anyway; it is recorded in
    // docs/WORKLOG.md as the concrete case for open decision 2 (two acquisition paths writing
    // one connector-owned zone).
    ext: gone
      ? defined({ saleState: 'deleted', detailCheckedAt: at })
      : defined({
          saleState: d.status,
          negotiable: Boolean(d.negotiable),
          giveaway: Boolean(d.giveaway),
          attributes: d.attributes ?? undefined,
          detailCheckedAt: at,
        }),
    ...passThroughUser(ctx),
  }
}

export function normalize(raw, ctx = {}) {
  if (!raw || typeof raw !== 'object') throw new TypeError('normalize: expected a raw record')
  if (raw.type === 'tile') return normalizeTile(raw, ctx)
  if (raw.type === 'detail') return normalizeDetail(raw, ctx)
  throw new TypeError(`normalize: unknown raw type ${JSON.stringify(raw.type)}`)
}

// ── the connector ───────────────────────────────────────────────────────────────────────────

export default defineConnector({
  id: ID,
  kind: KIND,
  version: VERSION,

  match: (url) => /^https?:\/\/(www\.)?kleinanzeigen\.de\//i.test(String(url ?? '')),

  hosts: ['https://www.kleinanzeigen.de/*'],

  /** Any link to an ad, whatever its slug and trailing numbers, as `…/s-anzeige/<id>`. */
  canonicalize: (url) => {
    if (!/^https?:\/\/(www\.)?kleinanzeigen\.de\/s-anzeige\//i.test(String(url ?? ''))) return null
    const id = adIdFromUrl(url)
    return id ? `${ORIGIN}/s-anzeige/${id}` : null
  },

  lists: [
    {
      // The only list that is YOURS. Captured as a full snapshot.
      id: 'watchlist',
      label: 'Merkliste',
      match: (url) => pageType(url) === 'watchlist',
      instanceId: () => 'watchlist',
    },
    {
      // A saved search you asked to track — market data for something you might buy or sell,
      // not things you saved. Filed per search so the two never mix, and so "what did this sell
      // for" is answerable per search.
      id: 'search',
      label: 'Suche',
      match: (url) => pageType(url) === 'search',
      instanceId: (url) => searchListId(url),
    },
  ],

  acquisition: {
    strategy: ACQUISITION_STRATEGIES.DOM_ACTIVE_TAB,
    // Counts rows for the scroll loop. Recommendation cards are <article>s too, so on the
    // watchlist this slightly over-counts what will be kept; it only steers when to stop.
    scope: 'article',
    // Both page types are server-rendered in full; the scroll exists to let lazy islands
    // hydrate, so its budget is short.
    autoScroll: { until: 'stable', maxMs: 30000, settleMs: 1200, stableRounds: 2 },
    throttleMs: [600, 1400],

    /**
     * Status checks for ads you already hold: is it still up, still at that price, reserved?
     *
     * Budget and pace are the original's, which it arrived at deliberately: about one request a
     * second, at most 25 checks per run. It accesses the site only from the user's own browser
     * with the user's own session, because that is both what the site's terms allow a person to
     * do and the only thing its Akamai bot protection lets through — datacenter IPs are blocked.
     *
     * `followRedirects` is load-bearing: the redirect target IS the deletion signal.
     */
    detail: {
      strategy: ACQUISITION_STRATEGIES.DETAIL_FETCH,
      throttleMs: [1000, 2000],
      budgetPerRun: 25,
      // An ad still on the Merkliste needs no status check: its tile already says active,
      // reserved or gelöscht, and its price. The ones worth a request are the ones that DROPPED
      // OFF a list — off your watchlist, or out of a saved search, where "gone" most likely
      // means sold and the last price becomes the sell-side reference.
      skipIfSeenWithinHours: 6,
      recheckAfterHours: 24,
      credentials: 'include',
      followRedirects: true,
      retry: { retryOn: [429, 503], maxRetries: 2, backoff: 'exponential', networkBackoff: 'linear' },
    },
  },

  parseList,
  parseDetail,
  normalize,

  liveness: {
    // A tile that says "Gelöscht" is the platform's own statement. Absence from a list is NOT —
    // that is membership, and only a complete snapshot may say it.
    atScrape: (raw) => (raw?.status === 'deleted' ? 'gone' : 'live'),
    probe: (item) => ({
      method: 'GET',
      url: item?.url ?? null,
      credentials: 'include',
      accept: 'text/html',
      followRedirects: true,
      cost: 'full-page-fetch',
      interpret: [
        { when: { finalUrlLacks: '/s-anzeige/' }, state: 'gone', outcome: 'terminal' },
        { when: { status: 404 }, state: 'gone', outcome: 'terminal' },
        { when: { status: 410 }, state: 'gone', outcome: 'terminal' },
        { when: { status: 429 }, state: 'unknown', outcome: 'retryable' },
        // Akamai answers a bot suspicion with 403. That is a verdict about US, not the ad.
        { when: { status: 403 }, state: 'unknown', outcome: 'retryable' },
        { when: { statusRange: [500, 599] }, state: 'unknown', outcome: 'retryable' },
        { when: { status: 200 }, state: 'live', outcome: 'success' },
      ],
    }),
  },

  facets: [
    { key: 'metrics.priceCents', label: 'Preis', type: 'range', unit: '€', scale: 100, log: true },
    { key: 'metrics.distanceKm', label: 'Entfernung', type: 'range', unit: 'km', cap: 100, capOpen: true },
    { key: 'ext.saleState', label: 'Status', type: 'term' },
    { key: 'ext.place', label: 'Ort', type: 'term' },
    { key: 'ext.shipping', label: 'Versand', type: 'bool' },
    { key: 'ext.negotiable', label: 'VB', type: 'bool' },
  ],
})
