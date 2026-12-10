/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * openbrowsertabs — saved links. The fourth domain, and the first whose items are not a site's
 * own things but pointers to ANY site.
 *
 * openbrowsertabs (github.com/krausstt/openbrowsertabs) is an Android share target: you share a
 * link, it asks "why are you keeping this?", and it enriches the link in the background. It has
 * no backend. What leaves the phone is its interchange export, and that is what this reads:
 *
 *   1. The export (Exporter.writeInterchange, schema 7): one `meta` line, then one `node` line
 *      per OPEN link — key (its canonical URL), label, host, category, tags, saved_at, and the
 *      human's own answers: reaction, note, summary. Other record types (the cloud batch's
 *      attr/edge/cluster/vocab) are skipped, as openbrowsertabs itself skips unknown types.
 *   2. A plain list of URLs — a .txt share, a paste, an old tab dump. openbrowsertabs' LinkParser
 *      rule: every `https?://\S+`, trailing `.,;` trimmed, first occurrence wins.
 *   3. The open tabs of a phone's Chrome: a `stashling-tabs-snapshot` JSON written by
 *      `stashling tabs`, or a bare DevTools `/json/list` array. Each open http(s) page becomes a
 *      `tab` raw on the list `tabs:<deviceId>`, in the browser's own order. The CLI reads the
 *      phone; this file only turns what it read into Items, like the other two inputs.
 *
 * IDENTITY IS THE URL, NOT THE PHONE'S ROW NUMBER. The export's `id` is a local SQLite
 * autoincrement, meaningless on another device or after a reinstall. `sourceId` is a hash of the
 * canonical URL, so re-importing an export from the same or another phone lands on the same Item.
 * And because canonicalUrl comes from the same normaliser as every other source — and from the
 * owning connector's own `canonicalize` when the link points INTO a collected site — a YouTube
 * video shared from the phone and the same video on Watch Later meet as one thing in the graph.
 *
 * THE HUMAN'S ANSWERS ARE NOT THIS CONNECTOR'S TO WRITE. `normalize()` writes no `user` zone; the
 * contract forbids a connector to. `userIntent()` hands the reaction, note and summary to the
 * HOST, which merges them as an import (writer 'import') — the human typed them, in their own
 * other tool, and an import is exactly how a person's own data moves between their tools.
 */

import { defineConnector, ACQUISITION_STRATEGIES } from '../../core/src/connector.js'
import { canonicalizeUrl, urlsplit } from '../../core/src/url.js'
import { fnv1a64 } from './_shared/hash.js'

const ID = 'openbrowsertabs'
const KIND = 'link'
const VERSION = '1.0.0'
const LIST = 'saved'

/** openbrowsertabs' five stances (Reactions.kt). Ids are persisted there; keep them verbatim. */
export const REACTIONS = Object.freeze(['idea', 'understand', 'build', 'reference', 'now'])
const MAX_NOTE = 280
const SUMMARY_CHARS = 600

// ── recognising the input ───────────────────────────────────────────────────────────────────

/**
 * Is this an openbrowsertabs export? Its first line is `{"type":"meta",…}` like Stashling's own
 * interchange, so a host that only checks the first line's type would read it as interchange,
 * ignore every `node` line as an unknown type, and report a successful import of nothing. The
 * tell: Stashling's meta names its generator; openbrowsertabs' does not, and its records are
 * `node` lines.
 */
export function looksLikeObtExport(text) {
  const lines = String(text ?? '').split(/\r?\n/).filter((l) => l.trim()).slice(0, 3)
  if (!lines.length) return false
  let meta
  try { meta = JSON.parse(lines[0]) } catch { return false }
  if (meta?.type !== 'meta' || String(meta.generator ?? '').startsWith('stashling')) return false
  return lines.slice(1).some((l) => /^\s*\{\s*"type"\s*:\s*"node"/.test(l)) || Number(meta.schema) >= 6
}

/** openbrowsertabs' LinkParser.extractUrls: `https?://\S+`, trailing `.` `,` `;` trimmed. */
export function extractUrls(text) {
  const out = []
  for (const m of String(text ?? '').matchAll(/https?:\/\/\S+/g)) {
    const u = m[0].replace(/[.,;]+$/, '')
    if (u.length > 'https://'.length) out.push(u)
  }
  return out
}

// ── open tabs (a phone's Chrome, read over DevTools by `stashling tabs`) ────────────────────

export const TABS_SNAPSHOT_TYPE = 'stashling-tabs-snapshot'
export const TABS_LIST_PREFIX = 'tabs:'

/** The list an open tab of one device is on. One list per device: a tab is open SOMEWHERE. */
export const tabsListId = (deviceId) => `${TABS_LIST_PREFIX}${deviceId}`

const isHttp = (u) => typeof u === 'string' && /^https?:\/\/[^/\s]/i.test(u)

/**
 * DevTools `/json/list` targets → open tabs, in the browser's order. Only `page` targets with an
 * http(s) URL are tabs worth keeping: service workers, iframes and `chrome://`, `about:`,
 * `file:`, `content:` and `data:` pages are not. `position` counts the KEPT tabs, 1-based.
 * A title that is empty or merely repeats the URL is no title; the URL's own words stand in.
 */
export function tabsFromTargets(targets) {
  const out = []
  for (const t of Array.isArray(targets) ? targets : []) {
    if (!t || typeof t !== 'object' || t.type !== 'page' || !isHttp(t.url)) continue
    const title = typeof t.title === 'string' ? t.title.replace(/\s+/g, ' ').trim() : ''
    out.push({
      position: out.length + 1,
      title: title && title !== t.url ? title : titleFromUrl(t.url),
      url: t.url,
      favicon: isHttp(t.faviconUrl) ? t.faviconUrl : null,
    })
  }
  return out
}

/**
 * Is this text a tabs snapshot or a bare `/json/list` array? Returns `{ snapshot }` or
 * `{ targets }`, or null for anything else (the other two formats are tried next).
 * A /json/list array is recognised by its DevTools fields, so a JSON array of something else
 * is not silently read as zero tabs.
 */
export function readTabsInput(text) {
  const s = String(text ?? '').trim()
  if (!s.startsWith('{') && !s.startsWith('[')) return null
  let v
  try { v = JSON.parse(s) } catch { return null }
  if (v && !Array.isArray(v) && v.type === TABS_SNAPSHOT_TYPE && Array.isArray(v.tabs)) return { snapshot: v }
  if (Array.isArray(v) && v.length && v.every((t) => t && typeof t === 'object'
    && typeof t.url === 'string' && typeof t.type === 'string'
    && ('webSocketDebuggerUrl' in t || 'devtoolsFrontendUrl' in t || 'id' in t))) return { targets: v }
  return null
}

const DEFAULT_DEVICE = Object.freeze({ id: 'unknown-device', label: 'unknown device' })

function tabRaws(input, ctx) {
  const snap = input.snapshot ?? null
  const device = snap?.device?.id
    ? { id: String(snap.device.id), label: String(snap.device.label ?? snap.device.id) }
    : (ctx.device?.id ? { id: String(ctx.device.id), label: String(ctx.device.label ?? ctx.device.id) } : DEFAULT_DEVICE)
  const capturedAt = finite(snap?.capturedAt) ?? finite(ctx.capturedAt) ?? 0
  const tabs = snap ? snap.tabs : tabsFromTargets(input.targets)
  return tabs.filter((t) => t && isHttp(t.url)).map((t, i) => ({
    type: 'tab',
    url: t.url,
    title: typeof t.title === 'string' ? t.title : '',
    device,
    position: finite(t.position) ?? i + 1,
    favicon: isHttp(t.favicon) ? t.favicon : null,
    capturedAt,
  }))
}

// ── parse ───────────────────────────────────────────────────────────────────────────────────

function parseExport(text) {
  const out = []
  let meta = null
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec?.type === 'meta') { meta = rec; continue }
    // Skipped, not failed: the cloud batch's attr/edge/cluster/vocab lines and anything newer.
    if (rec?.type !== 'node' || rec.kind !== 'link' || typeof rec.key !== 'string') continue
    out.push({ type: 'node', schema: Number(meta?.schema) || null, node: rec, line })
  }
  return out
}

/**
 * Raw records, deduplicated by canonical URL, first occurrence wins (as LinkParser does).
 * Two export lines whose keys differ only by tracking parameters, `www.` or a trailing slash are
 * one link.
 */
export function parseList(text, ctx = {}) {
  // Tabs first: a snapshot is JSON whose URLs (favicons included) a plain URL scan would misread.
  const tabs = readTabsInput(text)
  const raws = tabs
    ? tabRaws(tabs, ctx ?? {})
    : looksLikeObtExport(text)
      ? parseExport(text)
      : extractUrls(text).map((url) => ({ type: 'url', url }))
  const seen = new Set()
  const out = []
  for (const r of raws) {
    const key = canonicalizeUrl(r.type === 'node' ? r.node.key : r.url)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({ ...r, canonical: key, index: out.length + 1 })
  }
  return out
}

// ── normalize ───────────────────────────────────────────────────────────────────────────────

/** A readable title from a URL with none: the last path segment, de-slugged, or the host. */
export function titleFromUrl(url) {
  const s = urlsplit(url)
  const host = s.netloc.replace(/^www\./i, '')
  const seg = s.path.split('/').filter(Boolean).pop() ?? ''
  let decoded = seg.replace(/\.[a-z0-9]{2,5}$/i, '')
  try { decoded = decodeURIComponent(decoded) } catch { /* a malformed %xx in a shared link: keep it raw */ }
  const words = decoded.split(/[-_+]+/).filter((w) => w && !/^\d+$/.test(w))
  return words.length ? words.join(' ').slice(0, 120) : host
}

/** First sentences up to `max` characters, never mid-word — openbrowsertabs' Snippets.lead. */
export function lead(text, max = SUMMARY_CHARS) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return ''
  if (t.length <= max) return t
  let out = ''
  for (const s of t.split(/(?<=[.!?])\s+/)) {
    if (out.length + s.length + 1 > max) break
    out = out ? `${out} ${s}` : s
  }
  if (out) return out
  const cut = t.slice(0, max)
  const sp = cut.lastIndexOf(' ')
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()} …`
}

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

const hostOfUrl = (url) => {
  try { return urlsplit(url).netloc.replace(/^www\./i, '').toLowerCase() || null } catch { return null }
}

// ── a page saved with one click ─────────────────────────────────────────────────────────────

/** JSON-LD blocks → flat list of objects (arrays and `@graph` unrolled); broken blocks skipped. */
function ldObjects(texts) {
  const out = []
  const walk = (v) => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return }
    if (!v || typeof v !== 'object') return
    out.push(v)
    if (Array.isArray(v['@graph'])) walk(v['@graph'])
  }
  for (const t of Array.isArray(texts) ? texts : []) {
    try { walk(JSON.parse(String(t))) } catch { /* a page's broken JSON-LD is the page's problem */ }
  }
  return out
}
const ldType = (o) => (Array.isArray(o?.['@type']) ? o['@type'].join(' ') : String(o?.['@type'] ?? ''))
const ldImage = (o) => {
  const i = o?.image ?? o?.thumbnailUrl
  if (typeof i === 'string') return i
  if (Array.isArray(i)) return typeof i[0] === 'string' ? i[0] : i[0]?.url ?? null
  return i?.url ?? null
}

/**
 * What a page's head says about itself → a `page` raw for `normalize`. `head` is what the
 * extension's injected reader collects and nothing more: `{ url, title, lang, metas: [{ key,
 * content }], ldjson: [text] }` — og/twitter/description meta tags and JSON-LD, never the page's
 * text. Absent stays null; nothing is guessed. Pure.
 */
export function pageFromHead(head, { note = '', capturedAt } = {}) {
  const url = String(head?.url ?? '')
  const meta = new Map()
  for (const m of Array.isArray(head?.metas) ? head.metas : []) {
    const k = String(m?.key ?? '').toLowerCase().trim()
    const c = String(m?.content ?? '').trim()
    if (k && c && !meta.has(k)) meta.set(k, c)
  }
  const pick = (...keys) => keys.map((k) => meta.get(k)).find(Boolean) ?? null
  const ld = ldObjects(head?.ldjson)
  const main = ld.find((o) => /Product|VideoObject|Movie|Episode|Article|BlogPosting|Recipe|Event|Book|Course|Offer/i.test(ldType(o))) ?? null
  const absolute = (u) => {
    if (!u) return null
    try { const x = new URL(u, url); return /^https?:$/.test(x.protocol) ? x.href : null } catch { return null }
  }
  const offer = Array.isArray(main?.offers) ? main.offers[0] : main?.offers
  const amount = Number(String(pick('product:price:amount', 'og:price:amount') ?? offer?.price ?? offer?.lowPrice ?? '').replace(',', '.'))
  const when = Date.parse(pick('article:published_time', 'og:video:release_date', 'video:release_date', 'date') ?? main?.datePublished ?? main?.uploadDate ?? '')
  return {
    type: 'page',
    url,
    title: pick('og:title', 'twitter:title') ?? (typeof main?.name === 'string' ? main.name : null) ?? String(head?.title ?? ''),
    description: pick('og:description', 'description', 'twitter:description') ?? (typeof main?.description === 'string' ? main.description : null),
    image: absolute(pick('og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src') ?? ldImage(main)),
    siteName: pick('og:site_name', 'application-name'),
    ogType: pick('og:type') ?? (main ? ldType(main) : null),
    lang: typeof head?.lang === 'string' && head.lang ? head.lang : null,
    publishedAt: Number.isFinite(when) ? when : null,
    price: Number.isFinite(amount) && amount > 0
      ? { amount, currency: pick('product:price:currency', 'og:price:currency') ?? offer?.priceCurrency ?? null }
      : null,
    note: String(note ?? ''),
    capturedAt,
  }
}

export function normalize(raw, ctx = {}) {
  if (!raw || typeof raw !== 'object') throw new TypeError('normalize: expected a raw record')
  const list = ctx.list || LIST
  const at = finite(ctx.capturedAt) ?? 0
  const canonical = raw.canonical ?? canonicalizeUrl(raw.type === 'node' ? raw.node?.key : raw.url)
  if (!canonical) throw new TypeError('normalize: no usable URL')

  if (raw.type === 'node') {
    const n = raw.node
    const savedAt = finite(n.saved_at) ?? at
    const tags = Array.isArray(n.tags) ? n.tags.filter((t) => typeof t === 'string' && t && t !== 'untagged') : []
    const body = raw.line ?? JSON.stringify(n)
    return {
      source: ID,
      sourceId: fnv1a64(canonical),
      kind: KIND,
      url: n.key,
      canonicalUrl: canonical,
      title: n.label || titleFromUrl(canonical),
      summary: lead(n.description || n.text || ''),
      lists: [list],
      order: Number.isFinite(raw.index) ? { [list]: raw.index } : {},
      // openbrowsertabs merges its automatic topics and the human's tags into one list, and the
      // export cannot tell them apart. They stay facets; claiming them as the human's would be
      // a provenance the data does not support.
      tags,
      categories: typeof n.category === 'string' && n.category ? [n.category] : [],
      metrics: {},
      times: { publishedAt: null, firstSeenAt: savedAt, lastSeenAt: at || savedAt, capturedAt: at || savedAt },
      // A saved link says nothing about whether the page still exists.
      liveness: { state: 'unknown' },
      membership: { state: 'listed', checkedAt: at },
      ext: { host: typeof n.host === 'string' ? n.host : null, obtSchema: raw.schema },
      raw: { body, contentType: 'application/json', hash: `fnv1a64-${fnv1a64(body)}`, capturedAt: at, connectorVersion: VERSION },
    }
  }

  if (raw.type === 'tab') {
    // An open tab says the human has it open on that device, at that moment — nothing about
    // whether the page still exists, so liveness stays unknown. Its identity is the URL hash,
    // exactly like a saved link, so a tab and the same link kept in openbrowsertabs are ONE item.
    const deviceId = String(raw.device?.id || DEFAULT_DEVICE.id)
    const label = String(raw.device?.label || deviceId)
    const list = tabsListId(deviceId)
    const seen = finite(raw.capturedAt) || at
    const position = finite(raw.position) ?? (Number.isFinite(raw.index) ? raw.index : undefined)
    const title = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim() : ''
    return {
      source: ID,
      sourceId: fnv1a64(canonical),
      kind: KIND,
      url: raw.url,
      canonicalUrl: canonical,
      title: title && title !== raw.url ? title : titleFromUrl(canonical),
      summary: '',
      lists: [list],
      order: position !== undefined ? { [list]: position } : {},
      tags: [],
      categories: [],
      metrics: {},
      times: { publishedAt: null, firstSeenAt: seen, lastSeenAt: seen, capturedAt: seen },
      liveness: { state: 'unknown' },
      membership: { state: 'listed', checkedAt: seen },
      // One sighting's worth. `stashling tabs` rebuilds the whole ext from every snapshot.
      ext: { openOn: [{ device: deviceId, label, position: position ?? null, seenAt: seen }] },
    }
  }

  if (raw.type === 'page') {
    // A page the human saved with one click in the extension ("Diese Seite merken"): what the
    // page said about itself in its head, read in their own browser at that moment. Same
    // identity as a tab or a shared link, so all three meet as one item.
    const seen = finite(raw.capturedAt) || at
    const title = typeof raw.title === 'string' ? raw.title.replace(/\s+/g, ' ').trim() : ''
    const description = typeof raw.description === 'string' ? raw.description.replace(/\s+/g, ' ').trim() : ''
    const image = typeof raw.image === 'string' && /^https?:\/\//i.test(raw.image) ? raw.image : null
    const published = finite(raw.publishedAt) ?? null
    return {
      source: ID,
      sourceId: fnv1a64(canonical),
      kind: KIND,
      url: raw.url,
      canonicalUrl: canonical,
      title: title && title !== raw.url ? title.slice(0, 300) : titleFromUrl(canonical),
      summary: lead(description),
      ...(image ? { thumb: { url: image, derived: false } } : {}),
      lists: [LIST],
      order: {},
      tags: [],
      categories: [],
      metrics: {},
      times: { publishedAt: published, firstSeenAt: seen, lastSeenAt: seen, capturedAt: seen },
      liveness: { state: 'unknown' },
      membership: { state: 'listed', checkedAt: seen },
      // The shape `stashling tabs --enrich` writes, so every reader of `ext.page` reads both.
      ext: {
        host: hostOfUrl(raw.url),
        page: {
          status: 'ok', via: 'extension', fetchedAt: seen, httpStatus: null, finalUrl: raw.url,
          title: title || null, description: description ? description.slice(0, 600) : null, image,
          siteName: typeof raw.siteName === 'string' && raw.siteName ? raw.siteName : null,
          type: typeof raw.ogType === 'string' && raw.ogType ? raw.ogType : null,
          price: raw.price && finite(raw.price.amount) !== undefined ? { amount: raw.price.amount, currency: raw.price.currency ?? null } : null,
          availability: null, publishedAt: published, expired: null,
          lang: typeof raw.lang === 'string' && raw.lang ? raw.lang : null,
          why: 'beim Merken im Browser gelesen',
        },
      },
    }
  }

  if (raw.type === 'url') {
    return {
      source: ID,
      sourceId: fnv1a64(canonical),
      kind: KIND,
      url: raw.url,
      canonicalUrl: canonical,
      title: titleFromUrl(canonical),
      summary: '',
      lists: [list],
      order: Number.isFinite(raw.index) ? { [list]: raw.index } : {},
      tags: [],
      categories: [],
      metrics: {},
      times: { publishedAt: null, firstSeenAt: at, lastSeenAt: at, capturedAt: at },
      liveness: { state: 'unknown' },
      membership: { state: 'listed', checkedAt: at },
      ext: {},
    }
  }

  throw new TypeError(`normalize: unknown raw type ${JSON.stringify(raw.type)}`)
}

/**
 * The human's own answers on the phone, for the HOST to merge as an import. Never written by
 * `normalize`. Unknown reactions are dropped (openbrowsertabs' `sanitize`); a note is
 * whitespace-collapsed and capped at 280 (`normalizeNote`). Returns null when there is nothing.
 */
export function userIntent(raw) {
  if (raw?.type === 'page') {
    // "Warum?" typed in the popup at the moment of saving: the human's own words.
    const note = typeof raw.note === 'string' ? raw.note.replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE) : ''
    return note ? { note } : null
  }
  const n = raw?.type === 'node' ? raw.node : null
  if (!n) return null
  const out = {}
  if (REACTIONS.includes(n.reaction)) out.reaction = n.reaction
  const note = typeof n.note === 'string' ? n.note.replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE) : ''
  if (note) out.note = note
  if (typeof n.summary === 'string' && n.summary.trim()) out.summary = n.summary.trim()
  return Object.keys(out).length ? out : null
}

export default defineConnector({
  id: ID,
  kind: KIND,
  version: VERSION,

  // Not a site this connector collects FROM — openbrowsertabs' links point anywhere. It never
  // claims a live tab; it is chosen explicitly for a file.
  match: () => false,

  lists: [
    { id: LIST, label: 'Gespeichert (openbrowsertabs)', match: () => false, instanceId: () => LIST },
  ],

  acquisition: {
    // The export file. Its share-sheet half (one link, with "why?") is openbrowsertabs' own job
    // on the phone; what crosses to Stashling is the file. Open tabs arrive as a file too: the
    // snapshot `stashling tabs` wrote after reading the phone's Chrome over adb.
    strategy: ACQUISITION_STRATEGIES.FILE_IMPORT,
  },

  parseList,
  normalize,
  userIntent,

  liveness: { atScrape: null, probe: null },

  facets: [
    { key: 'categories', label: 'Art', type: 'term' },
    { key: 'tags', label: 'Themen', type: 'term' },
  ],
})
