/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * grosse-kleinanzeigen ("Kleinanzeigen Companion") export → Stashling Items + change-log events.
 *
 * A ONE-TIME BRIDGE, not an acquisition path. The companion extension kept months of Merkliste
 * history in `chrome.storage.local` — first/last seen, every price it saw, when an ad stopped
 * being active, which ads dropped off the Merkliste. Stashling's collector only starts
 * remembering on its first sweep. This mapper carries that history over once, so the first
 * real sweep finds the ads it already knows instead of meeting them as strangers.
 *
 * THE ONE RULE: a migrated item must be INDISTINGUISHABLE, in every key that identity and
 * dedup read, from what `../kleinanzeigen.js` produces when it later collects the same ad from a
 * list page — same `id` (`kleinanzeigen:<adId>`), same `canonicalUrl` (`…/s-anzeige/<adId>`),
 * same metric keys (`priceCents`, `oldPriceCents`, `distanceKm`), same `ext` keys, same list
 * ids. Anything else and the first sweep creates a second record for every ad you already had.
 * The test proves it by running the connector's own fixture tile through both paths.
 *
 * What it writes, and why each choice:
 *
 *  - PRICES ARE EUROS IN THE EXPORT, CENTS HERE. The companion stores `parsePrice(...).euros`,
 *    which is ROUNDED to whole euros, so "1.299,50 €" arrived as 1300. The cents written here are
 *    therefore whole-euro cents; a later sweep that reads the tile exactly will log one honest
 *    metric change for any ad with a sub-euro price. That is the export's loss, not this mapper's.
 *  - ABSENT IS NOT ZERO. An ad with no `price` key (a bare "VB") gets NO `priceCents`; a price of
 *    0 is kept as 0. The companion does not store the "Zu verschenken" flag, so `giveaway` is
 *    inferred from price 0 — the only way the companion ever produced 0 from a Merkliste tile.
 *  - STATUS EXACTLY AS THE CONNECTOR READS A TILE. `deleted` is the platform's own statement →
 *    `liveness: gone`, `ext.saleState: 'deleted'`. `reserved` is live with dibs → `live` +
 *    `ext.saleState: 'reserved'`. `active` → `live`. The one exception: a `deleted` that only
 *    the companion's own detail check said, with no tile sighting after it, is `unknown` — that
 *    check also wrote `deleted` for a blocked fetch (see `deletedByCheckOnly`).
 *  - `unlisted` IS MEMBERSHIP, NEVER LIVENESS. The companion sets it when an ad saved earlier is
 *    missing from a full Merkliste sync — the human removed it. That is `membership: unlisted` on
 *    the `watchlist` list, the list stays in `lists` (membership is history, not a filter), and
 *    liveness is untouched. Turning "unlisted" into a tombstone is the exact false-gone the
 *    contract's two axes exist to prevent.
 *  - THE USER ZONE IS NOT WRITTEN. Nothing in the export is human curation the contract
 *    recognises (no notes, no tags), and the user zone arrives only through an import writer.
 *    Items come out with `user: {}`, which `mergeItems` treats as "nothing to say".
 *  - RAW IS THE COMPANION RECORD, verbatim, as JSON. The contract's rule is "never reconstruct
 *    from parsed columns"; the export IS the source here, so it is what is kept. It carries no
 *    tokens — the companion never stored the page's `<astro-island props>`.
 *
 * Saved searches ("watches") are the one place identity could not be made exact. See
 * `watchListId` below.
 *
 * Pure: a string (or an already-parsed object) in, plain objects out. No fs, no fetch, no clock —
 * `now` is passed in, and is only used where the export has no time of its own.
 */

import { createItem } from '../../../core/src/index.js'
import { decodeEntities } from '../_shared/html.js'
import { fnv1a64 } from '../_shared/hash.js'
import { splitLocation, searchListId } from '../kleinanzeigen.js'

const SOURCE = 'kleinanzeigen'
const KIND = 'listing'
const ORIGIN = 'https://www.kleinanzeigen.de'
const MIGRATOR = 'kleinanzeigen-companion-migrate/1.0.0'

/** The connector's Merkliste list id (`lists[0].instanceId` in kleinanzeigen.js). */
export const WATCHLIST = 'watchlist'
/** Prefix for a saved search whose exact search URL cannot be reconstructed. See `watchListId`. */
export const COMPANION_WATCH_PREFIX = 'companion-watch:'

const STATUSES = new Set(['active', 'reserved', 'deleted'])
const AD_ID = /^\d{6,}$/

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
/** Euros → integer cents. `Math.round` because 19.99 * 100 is 1998.9999999999998. */
const cents = (euros) => (finite(euros) === undefined ? undefined : Math.round(euros * 100))
const normText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

function defined(obj) {
  const out = {}
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null) out[k] = v
  return out
}

/**
 * The connector's cleaning, no more and no less: its DOM decodes entities in text (the shared
 * `decodeEntities`, chained, so a double-escaped `&amp;#8203;` ends as U+200B too), then
 * `normText` collapses whitespace.
 *
 * Measured on a real export: the zero-width space arrives in two forms, a literal U+200B and a
 * literal `&#8203` WITHOUT a semicolon (the page double-escaped it, the browser decoded once).
 * `decodeEntities` only decodes the terminated form, so the connector leaves both exactly as the
 * companion stored them — which is what the port's 0-difference parity run over real pages
 * implies. This does the same. NEITHER form is stripped: `ext.place` is a term facet, and a
 * migrated item cleaned differently from a swept one would split one place into two terms. If
 * the junk should go, it goes in the connector's `splitLocation`/`normText`, and this follows.
 */
export function cleanLocation(text) {
  return normText(decodeEntities(text))
}

function parseInput(input) {
  if (isPlainObject(input)) return input
  if (typeof input !== 'string') return null
  try {
    const v = JSON.parse(input.charCodeAt(0) === 0xfeff ? input.slice(1) : input)
    return isPlainObject(v) ? v : null
  } catch {
    return null
  }
}

/**
 * Is this a companion export? Cheap and never throws — it decides which importer a dropped file
 * goes to, so a false "yes" must be unlikely: an `ads` MAP (not an array) whose records carry a
 * Kleinanzeigen ad URL or a numeric id under their own key, and nothing that contradicts it.
 */
export function looksLikeCompanionExport(input) {
  const data = parseInput(input)
  if (!data || !isPlainObject(data.ads)) return false
  if (data.watches !== undefined && !isPlainObject(data.watches)) return false
  if (data.settings !== undefined && !isPlainObject(data.settings)) return false
  const ads = Object.entries(data.ads)
  if (!ads.length) return isPlainObject(data.watches) || isPlainObject(data.settings)
  return ads.slice(0, 20).some(([k, a]) => isPlainObject(a) && String(a.id) === k
    && (/kleinanzeigen\.de\/s-anzeige\//i.test(String(a.url ?? '')) || AD_ID.test(k)))
}

// ── saved searches ──────────────────────────────────────────────────────────────────────────

/** grosse-kleinanzeigen `KAC.slugify`, verbatim: lowercase, fold umlauts, non-alnum → "-". */
function slugify(words) {
  return (Array.isArray(words) ? words.join(' ') : String(words)).toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** grosse-kleinanzeigen `KAC.buildSearchUrl`, verbatim. */
function buildSearchUrl(keywords, { locationId, radius } = {}) {
  let tail = 'k0'
  if (locationId) {
    tail += `l${locationId}`
    if (radius) tail += `r${radius}`
  }
  return `${ORIGIN}/s-${slugify(keywords)}/${tail}`
}

/**
 * A watch's list id — the connector's own `search:…` id ONLY when it can be made exact.
 *
 * The companion's `scanWatch` runs UP TO TWO searches per watch — a local one
 * (`k0l<locationId>r<radiusKm>`) when `local` is set and a location was learned, and a
 * nationwide one (`k0`) when `nationwide` is set or the local one could not be built — and merges
 * the hits of both into ONE `listings` map. Which search a listing came from is not recorded. So:
 *
 *  - exactly one search, and it is the nationwide one → `searchListId(buildSearchUrl(kw))`, the
 *    id the connector gives that very URL. The URL depends on nothing but the keywords.
 *  - anything else → `companion-watch:<watchId>`, a list of its own. Filing a merged result set
 *    under one of the two search ids would make every hit from the OTHER search look like it
 *    "left" that list on the first real sweep — a false `left` is a false tombstone with a
 *    different name. A local-only watch is also kept separate: its URL depends on the radius at
 *    scan time, and the export holds only the CURRENT setting (`radiusKm`, next to a differing
 *    `lastSeenRadius` in real exports), so the id could not be made identical with confidence.
 *
 * `candidates` lists the search ids the watch may correspond to, for a later, human-confirmed
 * re-filing; nothing here files an item under them.
 */
export function watchListId(watch, settings = {}) {
  const kw = String(watch?.keywords ?? '').split(/\s+/).filter(Boolean)
  const locationId = settings?.locationId || null
  const local = Boolean(watch?.local) && Boolean(locationId)
  const nationwide = Boolean(watch?.nationwide) || !local
  const candidates = []
  if (kw.length && local) candidates.push(searchListId(buildSearchUrl(kw, { locationId, radius: settings.radiusKm })))
  if (kw.length && nationwide) candidates.push(searchListId(buildSearchUrl(kw)))
  if (kw.length && !local && nationwide) {
    return { id: candidates[0], exact: true, candidates, reason: 'nationwide search only' }
  }
  return {
    // Named by its keywords, so the list says what it watches ("companion-watch:retro-kappe");
    // the watch's random id is only the fallback for a watch that has none. Two watches with the
    // same keywords become one list, which is what they are.
    id: `${COMPANION_WATCH_PREFIX}${kw.length ? slugify(kw) : watch?.id}`,
    exact: false,
    candidates,
    reason: !kw.length ? 'watch has no keywords'
      : local && nationwide ? 'local and nationwide hits are merged in one listings map'
        : 'local search URL depends on the radius at scan time, which the export does not keep',
  }
}

// ── mapping ─────────────────────────────────────────────────────────────────────────────────

function rawOf(record, now) {
  const body = JSON.stringify(record)
  return { body, contentType: 'application/json', hash: `fnv1a64-${fnv1a64(body)}`, capturedAt: now, connectorVersion: MIGRATOR }
}

/** `deleted` is the platform's statement; `reserved` and `active` are live. As `livenessFor`. */
function livenessFor(status, checkedAt) {
  if (status === 'deleted') {
    return { state: 'gone', checkedAt, evidence: { kind: 'companion-status', text: 'deleted' } }
  }
  return { state: 'live', checkedAt, evidence: null }
}

/**
 * Was this `deleted` said ONLY by one of the companion's own detail checks?
 *
 * The companion's status check (`checkStatuses`) writes `deleted` for ANY non-OK answer — its
 * `fetchDoc` returns no document for a 403 from Akamai, a 429 or a 5xx exactly as for a 404 — and
 * a detail page the user merely opened is judged by gone phrases anywhere in the body, the
 * seller's description included (the false-gone the connector's `parseDetail` deliberately
 * fixed). Both write `lastChecked` and `lastSeen` with the same `now`. A later tile sighting
 * re-reads the status from the tile, which IS the platform's statement, and moves `lastSeen` on.
 * So `lastChecked === lastSeen` on a deleted ad means nothing after the check confirmed it, and
 * the honest state is `unknown` — the collector's probe settles it. A false tombstone costs the
 * sale reference; this costs one probe.
 */
function deletedByCheckOnly(ad) {
  return ad.status === 'deleted' && finite(ad.lastChecked) !== undefined && ad.lastChecked === ad.lastSeen
}

/** The description when it says more than the snippet; spaces collapsed, line breaks kept. */
function fullDescription(ad) {
  const d = String(ad.description ?? '').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\r?\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return d && normText(d).length > normText(ad.descriptionSnippet).replace(/(?:\.\.\.|…)$/, '').length ? d : undefined
}

/** A Merkliste record → an Item partial, keyed exactly as `normalizeTile` keys a tile. */
function fromAd(ad, now) {
  const id = String(ad.id)
  const firstSeen = finite(ad.firstSeen) ?? finite(ad.lastSeen) ?? now
  const lastSeen = finite(ad.lastSeen) ?? firstSeen
  const status = STATUSES.has(ad.status) ? ad.status : 'active'
  const unconfirmed = deletedByCheckOnly(ad)
  const locationText = cleanLocation(ad.locationText)
  const loc = splitLocation(locationText)
  const priceCents = cents(ad.price)
  const lists = ad.saved === true ? [WATCHLIST] : []
  return {
    source: SOURCE,
    sourceId: id,
    kind: KIND,
    url: typeof ad.url === 'string' && ad.url ? ad.url : `${ORIGIN}/s-anzeige/${id}`,
    canonicalUrl: `${ORIGIN}/s-anzeige/${id}`,
    title: normText(ad.title),
    // The tile's summary is the snippet; the full description only stands in when there is none.
    summary: normText(ad.descriptionSnippet) || normText(ad.description) || '',
    thumb: null,
    lists,
    order: {},
    tags: [],
    categories: [],
    metrics: defined({
      priceCents,
      oldPriceCents: cents(ad.oldPrice),
      distanceKm: loc.km,
    }),
    times: { publishedAt: null, firstSeenAt: firstSeen, lastSeenAt: lastSeen, capturedAt: lastSeen },
    liveness: unconfirmed
      ? { state: 'unknown', checkedAt: ad.lastChecked, evidence: { kind: 'companion-detail-check', text: 'deleted' } }
      : livenessFor(status, finite(ad.lastChecked) ?? lastSeen),
    // `checkedAt` is the last time the companion saw the ad — a LOWER bound for when membership
    // was last checked, so any real sweep after the migration outranks it in `mergeItems`.
    membership: { state: ad.unlisted === true ? 'unlisted' : 'listed', checkedAt: lastSeen },
    ext: defined({
      // An unconfirmed `deleted` is not written as a sale state either: it would be the same
      // claim under another key, and the `sale` facet would count it as gone.
      saleState: unconfirmed ? undefined : status,
      negotiable: typeof ad.negotiable === 'boolean' ? ad.negotiable : undefined,
      // A giveaway always carried price 0 in the companion, so no price is a known `false`.
      giveaway: priceCents === 0,
      shipping: typeof ad.shipping === 'boolean' ? ad.shipping : undefined,
      locationText: locationText || null,
      postalCode: loc.postalCode,
      place: loc.place,
      // The two keys the connector writes from a DETAIL fetch. The companion's `lastChecked` is
      // exactly that: the last detail fetch.
      attributes: isPlainObject(ad.attributes) && Object.keys(ad.attributes).length ? { ...ad.attributes } : undefined,
      detailCheckedAt: finite(ad.lastChecked),
      // The FULL description, where the companion's detail check kept one longer than the
      // snippet. `summary` stays the snippet a tile sweep would write, and `raw` (which also has
      // it) is not in the box's slim export — so this is the only copy the market's spec
      // extraction can read there. Line breaks are kept: they separate a description's specs.
      description: fullDescription(ad),
    }),
    raw: rawOf(ad, now),
  }
}

/**
 * A watch listing that is NOT on the Merkliste → an Item partial from the little the companion
 * kept: id, title, url, price, shipping, and whether a later check found it "ended".
 *
 * "ended" is NOT the platform's statement here. The companion sets it when the detail page said
 * not-active, OR answered 404, OR could not be fetched at all — and a failed fetch from a
 * datacenter is Akamai's verdict on the fetcher, not on the ad. So an ended listing whose check
 * said `reserved` is live + reserved; every other ended listing is `liveness: unknown`, which the
 * collector's detail probe will settle properly. A missed tombstone costs one probe; a false one
 * costs the sale reference.
 */
function fromListing(l, now, listId, lastScanAt) {
  const id = String(l.id)
  const firstSeen = finite(l.firstSeenAt) ?? finite(l.lastSeenAt) ?? now
  const lastSeen = finite(l.lastSeenAt) ?? firstSeen
  const ended = l.status === 'ended'
  const endedReserved = ended && l.endedHow === 'reserved'
  const liveness = !ended
    ? { state: 'live', checkedAt: lastSeen, evidence: null }
    : endedReserved
      ? { state: 'live', checkedAt: finite(l.endedAt) ?? lastSeen, evidence: null }
      : { state: 'unknown', checkedAt: finite(l.endedAt) ?? lastSeen, evidence: { kind: 'companion-watch-ended', text: String(l.endedHow ?? 'ended') } }
  // The last price is the sell-side reference; the ended check's own price is the fresher one.
  const priceCents = cents(ended ? (finite(l.endedPrice) ?? l.price) : l.price)
  return {
    source: SOURCE,
    sourceId: id,
    kind: KIND,
    url: typeof l.url === 'string' && l.url ? l.url : `${ORIGIN}/s-anzeige/${id}`,
    canonicalUrl: `${ORIGIN}/s-anzeige/${id}`,
    title: normText(l.title),
    summary: '',
    thumb: null,
    lists: [listId],
    order: {},
    tags: [],
    categories: [],
    metrics: defined({ priceCents }),
    times: { publishedAt: null, firstSeenAt: firstSeen, lastSeenAt: lastSeen, capturedAt: finite(lastScanAt) ?? lastSeen },
    liveness,
    // A watch scan reads at most three pages per search, so "not in the last scan" is not a
    // complete snapshot and may not say unlisted.
    membership: { state: 'listed', checkedAt: lastSeen },
    ext: defined({
      // Only what was observed. A search tile has no "reserved" the companion kept, and the
      // companion never stored `negotiable` for a listing — so neither is guessed.
      saleState: !ended ? 'active' : endedReserved ? 'reserved' : undefined,
      shipping: typeof l.shipping === 'boolean' ? l.shipping : undefined,
      giveaway: priceCents === 0,
    }),
    raw: rawOf(l, now),
  }
}

/**
 * The change log the companion's history implies, in the box's own format
 * (hosts/edge-linux/driver/history.mjs).
 *
 *  - `new` at the item's first sighting (emitted by the caller, after a Merkliste record and a
 *    watch listing of the same ad have been merged).
 *  - `metric priceCents` for every step of `priceHistory`. The FIRST entry is the baseline, not a
 *    change — exactly as `diffObservations` treats a metric appearing for the first time. A step
 *    to the same price (the companion's import merge can produce one) is not a change either.
 *  - the status transition, at `endedAt`, ONLY when the companion saw the ad active first
 *    (`endedAt > firstSeen`). An ad first seen already deleted has no observed transition, and
 *    none is invented. `endedAt` is when the companion first saw the ad NOT active; an ad that was
 *    reserved and then deleted keeps the reserved moment, so for a deleted ad this dates the end
 *    of "active", which may precede the deletion. The state itself is the platform's statement.
 *
 * Watch-only listings get only `new`: the companion never kept their price steps, and their
 * "ended" is not evidence enough for a `liveness` event (see `fromListing`).
 */
function eventsForAd(itemId, ad) {
  const out = []
  const firstSeen = finite(ad.firstSeen)
  const steps = (Array.isArray(ad.priceHistory) ? ad.priceHistory : [])
    .filter((h) => isPlainObject(h) && finite(h.ts) !== undefined && finite(h.price) !== undefined)
    .slice()
    .sort((a, b) => a.ts - b.ts)
  for (let i = 1; i < steps.length; i++) {
    const from = cents(steps[i - 1].price)
    const to = cents(steps[i].price)
    if (from !== to) out.push({ at: steps[i].ts, id: itemId, kind: 'metric', key: 'priceCents', from, to })
  }
  const endedAt = finite(ad.endedAt)
  // No transition for a `deleted` only the companion's own check said (see `deletedByCheckOnly`).
  if (endedAt !== undefined && firstSeen !== undefined && endedAt > firstSeen && !deletedByCheckOnly(ad)) {
    if (ad.status === 'reserved') out.push({ at: endedAt, id: itemId, kind: 'sale', from: 'active', to: 'reserved' })
    if (ad.status === 'deleted') {
      out.push({ at: endedAt, id: itemId, kind: 'liveness', from: 'live', to: 'gone' })
      out.push({ at: endedAt, id: itemId, kind: 'sale', from: 'active', to: 'deleted' })
    }
  }
  return out
}

/** Two observations of one ad (Merkliste record + watch listing) → one item. */
function mergeSameAd(a, b) {
  return {
    ...a,
    lists: [...a.lists, ...b.lists.filter((l) => !a.lists.includes(l))],
    times: {
      ...a.times,
      firstSeenAt: Math.min(a.times.firstSeenAt, b.times.firstSeenAt),
      lastSeenAt: Math.max(a.times.lastSeenAt, b.times.lastSeenAt),
    },
  }
}

/**
 * @param {string|object} input  the export file's text, or the parsed object
 * @param {{now?: number}} [opts] `now` — the migration's own time, stamped only on `raw.capturedAt`
 *   and used where a record has no timestamp at all. Defaults to 0 so the output is deterministic.
 * @returns {{items: object[], events: object[], lists: {id: string, label: string}[],
 *   report: {ads: number, items: number, events: number, watches: number, unconfirmedDeleted: number,
 *   skipped: {id: string, reason: string}[], watchLists: object[]}}}
 */
export function fromCompanionExport(input, { now = 0 } = {}) {
  const data = parseInput(input)
  if (!data || !isPlainObject(data.ads)) throw new TypeError('fromCompanionExport: not a Kleinanzeigen Companion export (no "ads" map)')
  const settings = isPlainObject(data.settings) ? data.settings : {}
  const watches = isPlainObject(data.watches) ? data.watches : {}
  const at = finite(now) ?? 0

  const skipped = []
  const byId = new Map()
  const events = []

  // Admission, as the connector's: an ad id is digits, a record must carry a title (the parser
  // never creates a titleless tile), and only a list may create an item.
  const admit = (key, rec) => {
    if (!isPlainObject(rec)) return 'not-an-object'
    if (String(rec.id) !== String(key)) return 'id-does-not-match-key'
    if (!AD_ID.test(String(rec.id))) return 'not-an-ad-id'
    if (!normText(rec.title)) return 'no-title'
    return null
  }

  for (const [key, ad] of Object.entries(data.ads)) {
    const reason = admit(key, ad)
    if (reason) { skipped.push({ id: String(key), reason }); continue }
    const partial = fromAd(ad, at)
    if (!partial.lists.length && !Object.values(watches).some((w) => isPlainObject(w?.listings?.[key]))) {
      skipped.push({ id: String(key), reason: 'not-on-any-list' })
      continue
    }
    byId.set(partial.sourceId, partial)
    events.push(...eventsForAd(`${SOURCE}:${partial.sourceId}`, ad))
  }

  const lists = []
  if ([...byId.values()].some((p) => p.lists.includes(WATCHLIST))) lists.push({ id: WATCHLIST, label: 'Merkliste' })
  const watchLists = []
  for (const [wKey, w] of Object.entries(watches).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!isPlainObject(w)) { skipped.push({ id: `watch:${wKey}`, reason: 'not-an-object' }); continue }
    const wl = watchListId({ ...w, id: w.id ?? wKey }, settings)
    if (!lists.some((l) => l.id === wl.id)) lists.push({ id: wl.id, label: normText(w.name) || normText(w.keywords) || wl.id })
    watchLists.push({ watch: String(wKey), list: wl.id, exact: wl.exact, reason: wl.reason, listings: 0 })
    for (const [lKey, l] of Object.entries(isPlainObject(w.listings) ? w.listings : {})) {
      const reason = admit(lKey, l)
      if (reason) { skipped.push({ id: String(lKey), reason: `watch-listing-${reason}` }); continue }
      watchLists[watchLists.length - 1].listings++
      const partial = fromListing(l, at, wl.id, w.lastScanAt)
      const have = byId.get(partial.sourceId)
      if (have) {
        byId.set(partial.sourceId, mergeSameAd(have, partial))
      } else {
        byId.set(partial.sourceId, partial)
      }
    }
  }

  // Deterministic order, so a re-run is byte-identical and diffs stay readable.
  const items = [...byId.values()]
    .sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0))
    .map((p) => createItem(p))
  // `new` from the MERGED first sighting, so an ad that a watch found before it was saved starts
  // its history when it was first seen anywhere, and the log never disagrees with the item.
  for (const item of items) {
    if (item.times.firstSeenAt > 0) events.push({ at: item.times.firstSeenAt, id: item.id, kind: 'new' })
  }
  const kindRank = { new: 0, metric: 1, sale: 2, liveness: 3 }
  events.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || kindRank[a.kind] - kindRank[b.kind])

  return {
    items,
    events,
    lists,
    report: {
      ads: Object.keys(data.ads).length,
      items: items.length,
      events: events.length,
      watches: Object.keys(watches).length,
      // Ads the companion called deleted on its own detail check alone → `liveness: unknown`.
      unconfirmedDeleted: Object.entries(data.ads).filter(([k, a]) => byId.has(String(k)) && deletedByCheckOnly(a)).length,
      skipped,
      watchLists,
    },
  }
}

/** history.mjs files events by the month of `at`: `events-YYYY-MM.jsonl`. */
export function eventsFileFor(at) {
  return `events-${new Date(at).toISOString().slice(0, 7)}.jsonl`
}
