/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * makerworld-suite → Stashling. A one-time migration, not a connector.
 *
 * The suite's scraper-extension exported its catalogue as `makerworld-likes-*.json` (catalogue
 * contract v1: an array of model records) and its cover cache as
 * `makerworld-thumbnails-*.ndjson.gz` (thumbnail-bundle v1). Those files are the owner's whole
 * library up to the day Stashling takes over; after that, the box collects the same models
 * through `../makerworld.js`.
 *
 * WHICH IS THE WHOLE DESIGN CONSTRAINT: a migrated item must be indistinguishable from the
 * item that connector produces when it later collects the same model — same `id`, same
 * `canonicalUrl`, same `lists`, the same `metrics` keys in the same units, the same `ext` keys.
 * If it were not, the first real sweep would not merge onto the migrated item, it would sit
 * next to it, and every model would exist twice. So identity is not re-derived here: it is
 * asked of the connector (`makerworld.canonicalize`), and the test file holds a migrated item
 * against the connector's own fixture-derived item field by field.
 *
 * That parity is cheap because the suite's `parseDesign()` and this repo's `normalizeDesign()`
 * are the same parser: `mapPrintProfile`, the A1-mini walk, the BOM misspelling and the
 * `prediction / 3600` conversion are byte-for-byte ports. The print profiles therefore copy
 * across as they are. What does NOT copy across is everywhere the suite's `num()` turned a miss
 * into 0, because Stashling's `metrics` says "absent" instead — see `printMetrics` below.
 *
 * Pure by the layer rule: strings and objects in, plain objects out. Reading the file and
 * gunzipping the thumbnail bundle are the host's job, so this runs unchanged in the CLI, on the
 * box and in an extension page.
 */

import { createItem } from '../../../core/src/index.js'
import makerworld from '../makerworld.js'
import { fnv1a64 } from '../_shared/hash.js'
import { stripTags } from '../_shared/html.js'

const VERSION = '1.0.0'
const GENERATOR = `migrate/makerworld-suite@${VERSION}`

/**
 * The raw blob is the suite record itself — §7, never reconstruct from parsed columns — and it
 * is NOT a MakerWorld design object. Both are JSON, so the media type carries a profile:
 * anything that re-shreds `raw` must be able to tell a design payload the connector can parse
 * again apart from a suite record only this file understands, without guessing from the keys.
 */
const RAW_CONTENT_TYPE = 'application/json; profile=makerworld-suite-catalogue-v1'

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** What makerworld-suite wrote into every record's userMeta before anyone touched it. */
const SUITE_USER_DEFAULTS = Object.freeze({ printed: false, printedAt: null, printSource: null, notes: '', bambuTaskIds: [] })
const isSuiteDefault = (k, v) => Object.hasOwn(SUITE_USER_DEFAULTS, k)
  && JSON.stringify(v) === JSON.stringify(SUITE_USER_DEFAULTS[k])

/** The human's keys of a suite userMeta: everything except untouched seeded defaults. */
export function userOf(meta) {
  if (!isPlainObject(meta)) return {}
  return Object.fromEntries(Object.entries(meta).filter(([k, v]) => !isSuiteDefault(k, v)))
}

/** A finite number or `undefined` — the connector's `finite()`, which `metrics` is built on. */
function finite(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return undefined
  const n = typeof v === 'string' ? Number.parseFloat(v) : Number(v)
  return Number.isFinite(n) ? n : undefined
}

function defined(obj) {
  const out = {}
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v
  return out
}

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const strings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s) : [])
const MODEL_ID_RE = /^\d+$/

/** The connector's own fetchable address shape, for a record whose `url` cannot be trusted. */
const modelUrl = (modelId, slug) =>
  `https://makerworld.com/en/models/${modelId}${slug ? `-${slug}` : ''}`

// ── sniffing ──────────────────────────────────────────────────────────────────

/**
 * Is this text a suite catalogue export?
 *
 * By content, never by filename — the suite's own contract says the filename is informational.
 * The discriminator is three keys no other export in this corpus carries together: a `modelId`,
 * a `counts` object and a `printProfiles` array. A Kleinanzeigen export, a Stashling JSONL
 * bundle and a YouTube page all fail it, and so does an empty array, which says nothing.
 */
export function looksLikeSuiteExport(text) {
  const head = String(text ?? '').trimStart()
  if (!head.startsWith('[')) return false
  let data
  try { data = JSON.parse(head) } catch { return false }
  if (!Array.isArray(data) || data.length === 0) return false
  return data.slice(0, 5).every((r) => isPlainObject(r)
    && (typeof r.modelId === 'string' || typeof r.modelId === 'number')
    && isPlainObject(r.counts)
    && Array.isArray(r.printProfiles))
}

// ── one record ────────────────────────────────────────────────────────────────

/**
 * A suite profile → the connector's profile, key for key and in the connector's key order.
 *
 * The values are already in the connector's units, because both came out of the same
 * `mapPrintProfile`: `printTimeHours` is HOURS (`prediction` seconds / 3600, rounded to two
 * places), `rating` is null for an unrated profile and never 0, `plates` is null when the page
 * did not say. Rebuilt rather than spread so a stray key in a hand-edited export cannot ride
 * into `ext` and become something the connector never writes.
 */
function mapProfile(p) {
  const filamentsUsed = (Array.isArray(p?.filamentsUsed) ? p.filamentsUsed : []).map((f) => ({
    type: str(f?.type),
    color: str(f?.color),
    grams: finite(f?.grams) ?? 0,
    meters: finite(f?.meters) ?? 0,
  }))
  const ratingCount = finite(p?.ratingCount) ?? 0
  return {
    profileId: str(p?.profileId),
    title: str(p?.title),
    // `ratingCount > 0` is the connector's own condition. An export claiming a rating with no
    // raters is not believed: "nobody rated it" must never read as a score.
    rating: ratingCount > 0 ? (finite(p?.rating) ?? null) : null,
    ratingCount,
    printTimeHours: finite(p?.printTimeHours) ?? 0,
    plates: finite(p?.plates) ?? null,
    amsRequired: Boolean(p?.amsRequired),
    downloads: finite(p?.downloads) ?? 0,
    prints: finite(p?.prints) ?? 0,
    filamentsUsed,
    totalWeightGrams: finite(p?.totalWeightGrams)
      ?? Math.round(filamentsUsed.reduce((s, f) => s + f.grams, 0) * 100) / 100,
  }
}

function mapFilament(b) {
  return {
    spuName: str(b?.spuName),
    handle: str(b?.handle),
    sku: str(b?.sku),
    colors: strings(b?.colors),
  }
}

/**
 * The four derived metrics, from profiles that already went through the suite's `num()`.
 *
 * Where the connector reads `prediction` and skips a profile that has none, the suite wrote
 * `printTimeHours: 0`. A zero-second print does not exist, so 0 here IS the suite's "missing",
 * and counting it would make every such model the fastest print in the library.
 */
function printMetrics(profiles, note) {
  const printTimes = profiles.map((p) => p.printTimeHours).filter((h) => h > 0)
  if (printTimes.length < profiles.length) note('printTimeZeroDropped', profiles.length - printTimes.length)
  const plates = profiles.map((p) => p.plates).filter((v) => v !== null)
  const ratings = profiles.map((p) => p.rating).filter((v) => v !== null)
  return {
    minPrintTimeHours: printTimes.length ? Math.min(...printTimes) : undefined,
    maxPlates: plates.length ? Math.max(...plates) : undefined,
    bestRating: ratings.length ? Math.max(...ratings) : undefined,
  }
}

/**
 * Milliseconds since epoch, or 0 for "not known".
 *
 * 0 and not `now`: the item was seen when the suite scraped it, not when someone ran the
 * import, and `mergeItems` already reads a 0 `firstSeenAt` as unknown rather than as 1970.
 */
function msOf(iso) {
  const t = typeof iso === 'string' ? Date.parse(iso) : Number.NaN
  return Number.isFinite(t) ? t : 0
}

/**
 * One suite record → one partial Item, zone by zone. Mirrors `normalizeDesign()` in
 * `../makerworld.js`; where it departs, the comment says why.
 */
function mapRecord(rec, note) {
  const modelId = String(rec.modelId)
  const slug = str(rec.slug)
  const at = msOf(rec.scrapedAt)
  if (!at) note('scrapedAtMissing')

  // `url` is provenance. The suite wrote the card's own address, which is exactly what the
  // connector's detail path receives as `ctx.url`. Anything that does not point at THIS model
  // is rebuilt, because a wrong `url` once made the knowledge graph fuse five models into one.
  const given = str(rec.url)
  const urlOk = /^https:\/\/(?:www\.)?makerworld\.com\//i.test(given)
    && makerworld.canonicalize(given) === makerworld.canonicalize(modelUrl(modelId, ''))
  if (!urlOk) note('urlRebuilt')
  const url = urlOk ? given : modelUrl(modelId, slug)

  const lists = [...new Set(strings(rec.lists))]
  // `likeOrderIndex` is the card's trackid index from the Likes grid — the very number the
  // connector's `parseList` puts in `order.likes`. It is per-scan, so a library scanned over
  // several sessions repeats indices; that is kept as it is, because the next sweep rewrites
  // `order.likes` from the live grid anyway. It only means "likes" when the model IS a like:
  // a collection-only record carries null, and an index without the list would invent one.
  const order = {}
  if (Number.isInteger(rec.likeOrderIndex) && rec.likeOrderIndex >= 0) {
    if (lists.includes('likes')) order.likes = rec.likeOrderIndex
    else note('orderWithoutLikes')
  }

  const profiles = (Array.isArray(rec.printProfiles) ? rec.printProfiles : []).map(mapProfile)
  // Recomputed, not copied, because the connector recomputes it and the two must agree. The
  // suite's own invariant says it is the same rule; a disagreement means a hand-edited export.
  const printableWithoutAms = profiles.length > 0 && profiles.some((p) => !p.amsRequired)
  if (typeof rec.printableWithoutAms === 'boolean' && rec.printableWithoutAms !== printableWithoutAms) {
    note('printableWithoutAmsMismatch')
  }

  // The suite's exporter wrote `modelFileCount: 0` both for "no model files" and for "the page
  // had no designExtension at all", and nothing in the export tells them apart. The connector
  // writes nothing for the second. A false zero would make "models with no files" a filter that
  // is wrong on a third of a real library, so a zero is dropped; the first detail fetch of a
  // model that genuinely has none writes the 0 back.
  const files = finite(rec.modelFileCount)
  if (files === 0) note('modelFileCountZeroDropped')

  const counts = isPlainObject(rec.counts) ? rec.counts : {}
  const author = isPlainObject(rec.author) ? rec.author : {}
  const handle = str(author.handle)
  const body = JSON.stringify(rec)

  return {
    source: makerworld.id,
    sourceId: modelId,
    kind: makerworld.kind,
    url,
    canonicalUrl: makerworld.canonicalize(modelUrl(modelId, '')),

    title: str(rec.title),
    // Already stripped by the suite; run through the connector's stripper anyway so the entities
    // the suite left encoded (`&quot;`, `&#39;`) decode the way a fresh fetch would decode them.
    // NOT byte-equal to a fresh fetch, and not fixable here: the suite's `stripHtml` turned
    // inline tags into spaces too ("hex bits ."), and with the tags gone that space cannot be
    // told from one the author typed. The first detail re-fetch writes the connector's text.
    summary: stripTags(rec.summary),
    byline: {
      name: str(author.name) || null,
      handle: handle || null,
      url: handle ? `https://makerworld.com/en/@${handle}` : null,
      id: str(author.uid) || null,
    },
    thumb: str(rec.coverUrl) ? { url: str(rec.coverUrl), derived: false } : null,

    lists,
    order,
    tags: strings(rec.tags),
    categories: (Array.isArray(rec.categories) ? rec.categories : [])
      .map((c) => (typeof c === 'string' ? c : str(c?.name))),

    metrics: defined({
      likes: finite(counts.likes),
      downloads: finite(counts.downloads),
      prints: finite(counts.prints),
      collections: finite(counts.collections),
      boosts: finite(counts.boosts),
      comments: finite(counts.comments),
      ...printMetrics(profiles, note),
      modelFileCount: files === 0 ? undefined : files,
    }),

    times: {
      publishedAt: str(rec.createTime) || null,
      firstSeenAt: at,
      lastSeenAt: at,
      capturedAt: at,
    },

    // The connector's honest state, for the connector's reason: nothing in a listing or an
    // export can say a model is gone. A migrated "live" would be a claim no one observed.
    liveness: { state: 'unknown' },
    membership: { state: 'listed', checkedAt: at },

    ext: {
      slug,
      license: str(rec.license),
      updateTime: str(rec.updateTime),
      a1miniCompatible: Boolean(rec.a1miniCompatible),
      printableWithoutAms,
      cyberBrick: Boolean(rec.cyberBrick),
      printProfiles: profiles,
      recommendedFilaments: (Array.isArray(rec.recommendedFilaments) ? rec.recommendedFilaments : [])
        .map(mapFilament),
      // TRUE, deliberately. The suite enriched every record it exported from the model's own
      // detail page — profiles, BOM, A1-mini walk — so this IS detail-enriched data, merely
      // older. `false` would send the enricher back over the whole library (733 models was an
      // 8–18 minute, rate-limit-shaped run) to learn what the export already says, and the
      // explorer would show "Details folgen" on every model. Staleness is what `times.capturedAt`
      // records; this flag answers only "has anyone read the detail page".
      detailFetched: true,
      // The connector's `known-path | deep-walk` says how a design was found in a page. There
      // was no page here, and borrowing either word would forge the re-template warning.
      foundVia: 'suite-export',
    },

    // The human's zone: every key the human or a consuming app set, verbatim — EXCEPT the five
    // the suite seeded on every record with its own untouched defaults. Those are not something
    // anyone said: importing `printed: false` would claim "not printed", and because an import
    // merges onto the local user zone, re-importing this file would RESET a `printed: true` set
    // later in Stashling. A seeded key with any other value is the human's and is kept.
    user: userOf(rec.userMeta),

    raw: {
      body,
      contentType: RAW_CONTENT_TYPE,
      hash: `fnv1a64-${fnv1a64(body)}`,
      capturedAt: at,
      connectorVersion: GENERATOR,
    },
  }
}

// ── the export ────────────────────────────────────────────────────────────────

/**
 * A suite catalogue export → Stashling Items, a report, and the change-log seed.
 *
 * `writer: 'import'` is part of the result rather than a convention, because it is the one
 * thing the store must not get wrong: merged as `connector`, the user zone would be dropped on
 * the floor; merged as `import`, the export's userMeta lands on top of whatever the human has
 * already written in Stashling (per key; unknown keys survive both ways).
 *
 * `events` are what the box's `history.mjs` would have logged had it been running on the day
 * the suite scraped: one `new` per item, stamped with the scrape time so they file into that
 * month's `events-YYYY-MM.jsonl`. Nothing else: one snapshot cannot hold a change, and the
 * first complete capture of a list is a baseline, not a stream of `joined`. A host that appends
 * these must also seed the history state from the same items, or the box's first sweep logs
 * every model as `new` a second time.
 *
 * A record that cannot become an Item is SKIPPED and reported, never half-imported: no modelId
 * means no identity, and a duplicate modelId means two user zones the mapper has no right to
 * choose between. The first occurrence is kept; the report names the rest.
 *
 * @param {string|object[]} text  the export's JSON text (or the parsed array)
 * @param {{now?: number}} [opts] `now` stamps an event whose record has no `scrapedAt`
 */
export function fromSuiteExport(text, { now } = {}) {
  const data = typeof text === 'string' ? JSON.parse(text) : text
  if (!Array.isArray(data)) throw new TypeError('fromSuiteExport: expected a JSON array of suite model records')

  const items = []
  const events = []
  const skipped = []
  const adjusted = {}
  const note = (k, n = 1) => { adjusted[k] = (adjusted[k] ?? 0) + n }
  const seen = new Set()

  data.forEach((rec, i) => {
    if (!isPlainObject(rec)) { skipped.push({ id: `#${i}`, reason: 'not-an-object' }); return }
    const modelId = rec.modelId == null ? '' : String(rec.modelId).trim()
    if (!MODEL_ID_RE.test(modelId)) { skipped.push({ id: modelId || `#${i}`, reason: 'no-numeric-modelId' }); return }
    if (seen.has(modelId)) { skipped.push({ id: modelId, reason: 'duplicate-modelId' }); return }
    seen.add(modelId)

    const item = createItem(mapRecord({ ...rec, modelId }, note))
    items.push(item)
    const at = item.times.capturedAt || finite(now)
    if (at) events.push({ at, id: item.id, kind: 'new' })
    else note('eventWithoutTime')
  })

  return {
    items,
    events,
    report: { models: data.length, items: items.length, events: events.length, skipped, adjusted },
    writer: 'import',
  }
}

// ── the thumbnail bundle ──────────────────────────────────────────────────────

/**
 * Raster formats only, each with its magic bytes. SVG is refused although it is `image/*`: it
 * is a document that can carry script, and these bytes are written to disk and served back.
 */
const IMAGE_TYPES = Object.freeze({
  'image/webp': { ext: 'webp', magic: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP' },
  'image/png': { ext: 'png', magic: (b) => b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a },
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/gif': { ext: 'gif', magic: (b) => ascii(b, 0, 4) === 'GIF8' },
  'image/avif': { ext: 'avif', magic: (b) => ascii(b, 4, 4) === 'ftyp' && /^avi[fs]$/.test(ascii(b, 8, 4)) },
})

function ascii(bytes, start, len) {
  let s = ''
  for (let i = start; i < start + len && i < bytes.length; i += 1) s += String.fromCharCode(bytes[i])
  return s
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_INDEX = Object.fromEntries([...B64].map((c, i) => [c, i]))
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/**
 * Strict standard base64 → bytes, by hand. `atob` is a page global the connector layer may
 * not reach for, and `Buffer` exists only in Node; the same decoder has to run in all three
 * hosts. Strict on purpose: whitespace, url-safe characters or a missing pad mean the line was
 * not written by the suite's exporter, and a lenient decoder would hand back plausible garbage.
 */
function decodeBase64(s) {
  if (!B64_RE.test(s)) return null
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0
  const out = new Uint8Array((s.length / 4) * 3 - pad)
  let o = 0
  for (let i = 0; i < s.length; i += 4) {
    const n = (B64_INDEX[s[i]] << 18) | (B64_INDEX[s[i + 1]] << 12)
      | ((B64_INDEX[s[i + 2]] ?? 0) << 6) | (B64_INDEX[s[i + 3]] ?? 0)
    if (o < out.length) out[o++] = (n >> 16) & 0xff
    if (o < out.length) out[o++] = (n >> 8) & 0xff
    if (o < out.length) out[o++] = n & 0xff
  }
  return out
}

/**
 * Thumbnail-bundle v1 NDJSON (already gunzipped by the host) → images, plus every line refused
 * or relabelled, and why.
 *
 * Every line is untrusted: the bundle is a file someone downloaded, and the host turns
 * `modelId` into a filename and `bytes` into something a browser renders. So a line is
 * accepted only when its modelId is all digits (no path in a filename), its mime is a raster
 * type from the table above, its b64 is strict base64 WITHOUT a `data:` prefix (the contract
 * forbids one, so its presence means some other producer), and the decoded bytes actually
 * start with the magic of an allowed raster format — the suite's own validator checked the
 * same, and a `text/html` payload labelled `image/png` is exactly what that check exists for.
 * One bad line refuses one line; the rest of the library still imports.
 */
export function parseThumbBundleReport(ndjsonText) {
  const thumbs = []
  const refused = []
  const relabeled = []
  const seen = new Set()
  const lines = String(ndjsonText ?? '').split(/\r?\n/)
  lines.forEach((line, i) => {
    if (!line.trim()) return
    const refuse = (reason, modelId = null) => refused.push({ line: i + 1, modelId, reason })
    let rec
    try { rec = JSON.parse(line) } catch { refuse('not-json'); return }
    if (!isPlainObject(rec)) { refuse('not-an-object'); return }
    const modelId = rec.modelId == null ? '' : String(rec.modelId)
    if (!MODEL_ID_RE.test(modelId)) { refuse('no-numeric-modelId'); return }
    const mime = typeof rec.mime === 'string' ? rec.mime.trim().toLowerCase() : ''
    const type = Object.hasOwn(IMAGE_TYPES, mime) ? IMAGE_TYPES[mime] : null
    if (!type) { refuse(`mime-not-allowed:${mime || 'none'}`, modelId); return }
    const b64 = typeof rec.b64 === 'string' ? rec.b64 : ''
    if (/^\s*data:/i.test(b64)) { refuse('data-uri-prefix', modelId); return }
    const bytes = decodeBase64(b64)
    if (!bytes || bytes.length === 0) { refuse('bad-base64', modelId); return }
    // The bytes decide, not the label. A line whose bytes are some OTHER raster format is
    // relabelled rather than refused: the real bundle carries full-size PNG originals labelled
    // `image/webp` — covers the CDN served without the resize transform, while the producer
    // wrote the mime it had asked for — and refusing them would lose real covers over a wrong
    // label. Serving them under the sniffed type is also the safe direction. Bytes that are no
    // raster at all are still refused.
    let actual = mime
    if (!type.magic(bytes)) {
      actual = Object.keys(IMAGE_TYPES).find((m) => IMAGE_TYPES[m].magic(bytes)) ?? null
      if (!actual) { refuse('magic-mismatch', modelId); return }
    }
    if (seen.has(modelId)) { refuse('duplicate-modelId', modelId); return }
    seen.add(modelId)
    if (actual !== mime) relabeled.push({ line: i + 1, modelId, from: mime, to: actual })
    thumbs.push({ modelId, mime: actual, bytes, ext: IMAGE_TYPES[actual].ext })
  })
  return { thumbs, refused, relabeled }
}

/** The images alone, for a caller that only wants what is safe to write. */
export function parseThumbBundle(ndjsonText) {
  return parseThumbBundleReport(ndjsonText).thumbs
}
