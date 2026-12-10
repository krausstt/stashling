/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The makerworld-suite migration.
 *
 * The test that matters most is the parity one: a model migrated from the suite export and the
 * same model collected by the connector must be the SAME item, or the box's first real sweep
 * puts every model in the library twice. Everything else here is a place where the suite's
 * `num()` said 0 and Stashling must say "absent", or where the human's zone must come through
 * untouched.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { looksLikeSuiteExport, fromSuiteExport, parseThumbBundle, parseThumbBundleReport, userOf }
  from '../src/migrate/makerworld-suite.js'
import mw, { parseDetail, normalize } from '../src/makerworld.js'
import { createItem, validateItem, mergeItems, toJsonl, fromJsonl } from '../../core/src/index.js'

const fx = (p) => readFileSync(fileURLToPath(new URL(`../../../fixtures/${p}`, import.meta.url)), 'utf8')
const likesText = fx('makerworld-suite/likes.fixture.json')
const thumbsText = fx('makerworld-suite/thumbs.fixture.ndjson')

const NOW = 1761480000000
const ascii = (bytes) => String.fromCharCode(...bytes)
const result = fromSuiteExport(likesText, { now: NOW })
const byId = new Map(result.items.map((i) => [i.sourceId, i]))

// The connector's own item for 9000001, built exactly as makerworld.test.js builds it.
const CTX = { capturedAt: 1756900000000 }
const detail = parseDetail(fx('makerworld/detail.fixture.html'))
const connectorItem = createItem(normalize(detail, { ...CTX, lists: ['likes'], order: { likes: 0 } }))

/**
 * The suite's `parseDesign()` (makerworld-suite/scraper-extension/parser.js), ported for the
 * parity test only: the PRODUCER of the export, so the connector's fixture design can be
 * exported at test time exactly as the suite would have exported it.
 *
 * Why not a hand-written record in the fixture file: the connector's detail fixture carries one
 * real model's print-profile numbers, and copying them into a second file would be a second copy
 * of somebody's library. Deriving the record here keeps the suite fixture wholly synthetic and
 * makes the parity check independent of anyone transcribing numbers by hand. Its `num()` is the
 * suite's, miss → 0, on purpose; its `stripHtml` is the suite's, tags → space, on purpose.
 */
function suiteRecordOf(design, meta = {}) {
  const num = (v) => { const n = typeof v === 'string' ? Number.parseFloat(v) : v; return Number.isFinite(n) ? n : 0 }
  const round2 = (n) => Math.round(n * 100) / 100
  const stripHtml = (h) => (h ? h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim() : '')
  const a1 = (i) => { const mi = i?.extention?.modelInfo; if (!mi) return false
    return mi.compatibility?.devProductName === 'A1 mini'
      || (Array.isArray(mi.otherCompatibility) ? mi.otherCompatibility : []).some((d) => d?.devProductName === 'A1 mini') }
  const instances = Array.isArray(design.instances) ? design.instances : []
  const printProfiles = instances.map((inst) => {
    const filamentsUsed = (inst.instanceFilaments || []).map((f) => ({ type: f.type ?? '', color: f.color ?? '', grams: num(f.usedG), meters: num(f.usedM) }))
    const ratingCount = num(inst.ratingCount)
    return {
      profileId: String(inst.profileId ?? inst.id ?? ''), title: inst.title ?? '',
      rating: ratingCount > 0 ? round2(num(inst.ratingScoreTotal) / ratingCount) : null, ratingCount,
      printTimeHours: round2(num(inst.prediction) / 3600),
      plates: Array.isArray(inst?.extention?.modelInfo?.plates) ? inst.extention.modelInfo.plates.length : null,
      amsRequired: Boolean(inst.needAms), downloads: num(inst.downloadCount), prints: num(inst.printCount),
      filamentsUsed, totalWeightGrams: round2(filamentsUsed.reduce((s, f) => s + f.grams, 0)),
    }
  })
  return {
    modelId: String(design.id ?? ''),
    url: meta.url || `https://makerworld.com/en/models/${design.id}-${design.slug ?? ''}`,
    title: design.title ?? '', slug: design.slug ?? '',
    author: { uid: String(design.designCreator?.uid ?? ''), name: design.designCreator?.name ?? '', handle: design.designCreator?.handle ?? '' },
    likeOrderIndex: meta.likeOrderIndex ?? null, lists: meta.lists ?? [], scrapedAt: meta.scrapedAt ?? null,
    userMeta: { printed: false, printedAt: null, printSource: null, bambuTaskIds: [], notes: '' },
    summary: stripHtml(design.summary), coverUrl: design.coverUrl ?? '', createTime: design.createTime ?? '', updateTime: design.updateTime ?? '',
    counts: { likes: num(design.likeCount), downloads: num(design.downloadCount), prints: num(design.printCount),
      collections: num(design.collectionCount), boosts: num(design.boostInfo?.total), comments: num(design.commentCount) },
    license: design.license ?? '', tags: Array.isArray(design.tags) ? design.tags : [],
    categories: (design.categories || []).map((c) => (typeof c === 'string' ? c : c?.name ?? '')),
    a1miniCompatible: instances.some(a1),
    printableWithoutAms: printProfiles.length > 0 && printProfiles.some((p) => !p.amsRequired),
    cyberBrick: Boolean(design.cyberBrickNeeded),
    modelFileCount: Array.isArray(design?.designExtension?.model_files) ? design.designExtension.model_files.length : 0,
    printProfiles,
    recommendedFilaments: (design?.designExtension?.boms_of_filaments_v2 || []).map((b) => {
      const c = (b.productProperyList || []).find((p) => p.key === 'Color')
      return { spuName: b.spuName ?? '', handle: b.handle ?? '', sku: b.sku ?? '', colors: c ? (c.values || []).map((v) => v.value).filter(Boolean) : [] }
    }),
  }
}
const exported = suiteRecordOf(detail.design,
  { likeOrderIndex: 0, lists: ['likes'], scrapedAt: new Date(CTX.capturedAt).toISOString() })

// ── sniffing ──────────────────────────────────────────────────────────────────

test('looksLikeSuiteExport: by content, not by name', () => {
  assert.equal(looksLikeSuiteExport(likesText), true)
  assert.equal(looksLikeSuiteExport('[]'), false, 'an empty array says nothing')
  assert.equal(looksLikeSuiteExport('{"modelId":"1"}'), false)
  assert.equal(looksLikeSuiteExport('[{"modelId":"1","title":"x"}]'), false, 'no counts, no profiles')
  assert.equal(looksLikeSuiteExport('{"type":"meta","schema":1}\n{"type":"item"}'), false, 'a Stashling bundle')
  assert.equal(looksLikeSuiteExport('[{"adId":"1","price":"5 €"}]'), false, 'a listing export')
  assert.equal(looksLikeSuiteExport('not json'), false)
  assert.equal(looksLikeSuiteExport(null), false)
})

// ── the result shape ──────────────────────────────────────────────────────────

test('the result names its writer, and every item is a valid Item', () => {
  assert.equal(result.writer, 'import')
  assert.equal(result.report.models, 5)
  assert.equal(result.report.items, 5)
  assert.deepEqual(result.report.skipped, [])
  for (const it of result.items) assert.deepEqual(validateItem(it), [], it.id)
})

test('idempotent: the same export twice is the same items, byte for byte', () => {
  assert.deepEqual(fromSuiteExport(likesText, { now: NOW }), result)
  // ...and merging a migration onto itself changes nothing a human would notice.
  for (const it of result.items) {
    const again = mergeItems(it, structuredClone(it), { writer: 'import' })
    assert.deepEqual(again, it, it.id)
  }
})

test('the items survive the interchange round trip, user zone included', () => {
  const back = fromJsonl(toJsonl({ items: result.items }))
  assert.deepEqual(back.items, result.items)
})

// ── parity with the connector ─────────────────────────────────────────────────

test('PARITY: the connector\'s 9000001, exported by the suite and migrated, IS the connector\'s 9000001', () => {
  const [migrated] = fromSuiteExport([exported]).items
  assert.equal(migrated.id, connectorItem.id)
  assert.equal(migrated.canonicalUrl, connectorItem.canonicalUrl)
  assert.equal(migrated.canonicalUrl, mw.canonicalize('https://makerworld.com/de/models/9000001'))

  // Everything except the places that MUST differ: raw (a suite record, not a design),
  // ext.foundVia (there was no page), user (the connector never writes it) — and summary, below.
  const strip = ({ raw: _r, user: _u, summary: _s, ...rest }) => ({ ...rest, ext: { ...rest.ext, foundVia: null } })
  assert.deepEqual(strip(migrated), strip(connectorItem))
  assert.deepEqual(Object.keys(migrated.ext), Object.keys(connectorItem.ext), 'same ext keys, same order')
  assert.equal(migrated.ext.foundVia, 'suite-export')

  // The ONE known divergence, pinned so nobody mistakes it for parity. The suite's `stripHtml`
  // turned EVERY tag into a space, inline ones too, so an inline tag before punctuation left a
  // floating space ("hex bits ."). The tag boundaries are gone from the export, so the mapper
  // cannot tell that space from one the author typed, and guessing would rewrite real text.
  // A detail re-fetch writes the connector's summary over it.
  assert.equal(connectorItem.summary, 'A caddy for hex bits.')
  assert.equal(migrated.summary, 'A caddy for hex bits .')
})

test('PARITY: a later sweep merges ONTO the migrated item, and keeps the human\'s notes', () => {
  const migrated = byId.get('9000105')
  const swept = createItem(normalize(
    { type: 'card', modelId: '9000105', slug: 'synthetik-greifer', list: 'likes', index: 0, title: 'Synthetik Greifer' },
    { capturedAt: NOW }))
  assert.equal(swept.id, migrated.id)
  assert.equal(swept.canonicalUrl, migrated.canonicalUrl)
  const merged = mergeItems(migrated, swept, { writer: 'connector' })
  assert.deepEqual(merged.user, migrated.user, 'a sweep cannot clobber what was imported')
  assert.equal(merged.ext.detailFetched, true, 'an empty card ext does not undo the enrichment')
  assert.equal(merged.metrics.likes, 88, 'metrics a card does not carry are not zeroed')
})

// ── units, and absent vs zero ─────────────────────────────────────────────────

test('print time stays in HOURS, the connector\'s unit, under the connector\'s key', () => {
  const it = byId.get('9000001')
  assert.equal(it.metrics.minPrintTimeHours, 2.75, 'the fast draft, not the 11.5 h showpiece')
  assert.equal(it.ext.printProfiles[0].printTimeHours, 11.5)
  assert.deepEqual(it.ext.printProfiles.map((p) => p.profileId), ['700000901', '700000902'], 'ids verbatim')
  assert.equal('printTimeSec' in it.metrics, false)
})

test('an unrated profile is rating null, never 0 — and an all-unrated model has NO bestRating', () => {
  assert.equal(byId.get('9000001').ext.printProfiles[1].rating, null)
  assert.equal(byId.get('9000001').metrics.bestRating, 5)
  const unrated = byId.get('9000102')
  assert.equal(unrated.ext.printProfiles[0].rating, null)
  assert.equal('bestRating' in unrated.metrics, false)
})

test('a rating with zero raters is not believed', () => {
  const rec = JSON.parse(likesText)[1]
  rec.printProfiles[0].rating = 0
  const [it] = fromSuiteExport([rec]).items
  assert.equal(it.ext.printProfiles[0].rating, null)
  assert.equal('bestRating' in it.metrics, false)
})

test('modelFileCount 0 is the suite\'s "unknown": absent, not zero', () => {
  assert.equal('modelFileCount' in byId.get('9000102').metrics, false)
  assert.equal(byId.get('9000001').metrics.modelFileCount, 3)
  assert.equal(result.report.adjusted.modelFileCountZeroDropped, 1)
})

test('printTimeHours 0 is the suite\'s "no prediction": not the fastest print in the library', () => {
  const rec = JSON.parse(likesText)[4]
  rec.printProfiles[0].printTimeHours = 0
  const { items: [it], report } = fromSuiteExport([rec])
  assert.equal('minPrintTimeHours' in it.metrics, false)
  assert.equal(it.ext.printProfiles[0].printTimeHours, 0, 'the profile keeps what the export said')
  assert.equal(report.adjusted.printTimeZeroDropped, 1)
})

test('zero counters that the export did state stay zero', () => {
  const it = byId.get('9000104')
  assert.equal(it.metrics.prints, 0)
  assert.equal(it.metrics.collections, 0)
})

test('no profiles: no print metrics, and not printable without AMS', () => {
  const it = byId.get('9000104')
  assert.deepEqual(it.ext.printProfiles, [])
  for (const k of ['minPrintTimeHours', 'maxPlates', 'bestRating']) assert.equal(k in it.metrics, false, k)
  assert.equal(it.ext.printableWithoutAms, false)
})

test('AMS needed everywhere: printableWithoutAms false; recomputed, not copied', () => {
  assert.equal(byId.get('9000103').ext.printableWithoutAms, false)
  const rec = JSON.parse(likesText)[2]
  rec.printableWithoutAms = true
  const { items: [it], report } = fromSuiteExport([rec])
  assert.equal(it.ext.printableWithoutAms, false, 'the profiles decide, as in the connector')
  assert.equal(report.adjusted.printableWithoutAmsMismatch, 1)
})

test('the three MakerWorld booleans', () => {
  assert.equal(byId.get('9000105').ext.cyberBrick, true)
  assert.equal(byId.get('9000001').ext.cyberBrick, false)
  assert.equal(byId.get('9000103').ext.a1miniCompatible, false)
  assert.equal(byId.get('9000102').ext.a1miniCompatible, true)
})

test('migrated items count as detail-enriched', () => {
  for (const it of result.items) assert.equal(it.ext.detailFetched, true, it.id)
})

// ── lists and order ───────────────────────────────────────────────────────────

test('likeOrderIndex becomes order.likes — only for a model that IS a like', () => {
  assert.deepEqual(byId.get('9000001').order, { likes: 0 })
  assert.deepEqual(byId.get('9000102').lists, ['likes', 'collection:10000001'])
  assert.deepEqual(byId.get('9000103').order, {}, 'downloads-only, index null')
  assert.deepEqual(byId.get('9000103').lists, ['downloads'])
  // Repeated indices are what multi-session scans produce; both are kept as they are.
  assert.equal(byId.get('9000104').order.likes, 3)
  assert.equal(byId.get('9000105').order.likes, 3)
})

test('an index without the likes list invents no membership', () => {
  const rec = JSON.parse(likesText)[2]
  rec.likeOrderIndex = 7
  const { items: [it], report } = fromSuiteExport([rec])
  assert.deepEqual(it.order, {})
  assert.deepEqual(it.lists, ['downloads'])
  assert.equal(report.adjusted.orderWithoutLikes, 1)
})

// ── the user zone ─────────────────────────────────────────────────────────────

test('THE SCAR: userMeta lands in the user zone verbatim, unknown keys included [vision:mws-usermeta-pass-through]', () => {
  const rec = JSON.parse(likesText)[4]
  const kept = Object.fromEntries(Object.entries(rec.userMeta).filter(([k]) => k in byId.get('9000105').user))
  assert.deepEqual(Object.keys(byId.get('9000105').user), Object.keys(kept), 'key order too')
  assert.equal(byId.get('9000105').user.notes, 'Synthetik Notiz: mit 0.4er Duese drucken')
  assert.deepEqual(byId.get('9000105').user.futureKey, { nested: [1, null, ''], emptyString: '' },
    'an unknown key is kept exactly, empty values and all')
})

test('the suite\'s untouched seeded defaults are not the human\'s word, and cannot reset it [vision:mws-downloads-printed-proxy]', () => {
  // Every real record carried printed:false, printedAt:null, printSource:null, notes:'',
  // bambuTaskIds:[]. Imported, that would claim "not printed" — and, merged as an import,
  // overwrite a printed:true set later in Stashling.
  assert.deepEqual(byId.get('9000001').user, {})
  assert.deepEqual(userOf({ printed: false, printedAt: null, printSource: null, notes: '', bambuTaskIds: [] }), {})
  assert.deepEqual(userOf({ printed: true, notes: '', bambuTaskIds: ['t1'], extra: false }), { printed: true, bambuTaskIds: ['t1'], extra: false },
    'a set value is kept; only an UNTOUCHED seeded key is dropped, and only seeded keys')
  const local = createItem({ ...byId.get('9000001'), user: { printed: true, printedAt: 1756900000000 } })
  const again = mergeItems(local, byId.get('9000001'), { writer: result.writer })
  assert.equal(again.user.printed, true, 're-importing the export does not un-print anything')
})

test('as an import writer, userMeta merges onto local keys without deleting any', () => {
  const local = createItem({ ...byId.get('9000105'), user: { mine: 'keep', notes: 'older' } })
  const merged = mergeItems(local, byId.get('9000105'), { writer: result.writer })
  assert.equal(merged.user.mine, 'keep')
  assert.equal(merged.user.notes, 'Synthetik Notiz: mit 0.4er Duese drucken')
})

// ── identity and provenance ───────────────────────────────────────────────────

test('url is the model\'s own address; a foreign url is rebuilt, never trusted', () => {
  assert.equal(byId.get('9000102').url, 'https://makerworld.com/de/models/9000102-synthetik-kabelclip')
  assert.equal(byId.get('9000102').canonicalUrl, 'https://makerworld.com/models/9000102')
  const rec = JSON.parse(likesText)[1]
  rec.url = 'https://makerworld.com/en/@synthetik_werkstatt/likes'
  const { items: [it], report } = fromSuiteExport([rec])
  assert.equal(it.url, 'https://makerworld.com/en/models/9000102-synthetik-kabelclip')
  assert.equal(report.adjusted.urlRebuilt, 1)
})

test('times come from the scrape, not from the import', () => {
  const it = byId.get('9000105')
  const at = Date.parse('2025-08-30T20:15:00.000Z')
  assert.deepEqual(it.times, { publishedAt: '2025-06-15T12:00:00Z', firstSeenAt: at, lastSeenAt: at, capturedAt: at })
  assert.equal(it.liveness.state, 'unknown', 'an export cannot say a model is alive')
})

test('raw is the suite record verbatim, labelled so nothing mistakes it for a design', () => {
  const it = byId.get('9000001')
  assert.deepEqual(JSON.parse(it.raw.body), JSON.parse(likesText)[0])
  assert.match(it.raw.contentType, /profile=makerworld-suite-catalogue-v1/)
  assert.match(it.raw.hash, /^fnv1a64-[0-9a-f]{16}$/)
})

test('summary decodes what the suite left encoded, as a fresh fetch would', () => {
  assert.match(byId.get('9000102').summary, /"f/)
  assert.equal(byId.get('9000104').summary, '')
})

// ── skipping ──────────────────────────────────────────────────────────────────

test('a record without identity, or a second copy, is skipped and reported — never half-imported', () => {
  const recs = JSON.parse(likesText)
  const input = [recs[0], { ...recs[1], modelId: '' }, { ...recs[2], modelId: '../9' }, 42, recs[0]]
  const { items, report } = fromSuiteExport(input)
  assert.equal(items.length, 1)
  assert.deepEqual(report.skipped, [
    { id: '#1', reason: 'no-numeric-modelId' },
    { id: '../9', reason: 'no-numeric-modelId' },
    { id: '#3', reason: 'not-an-object' },
    { id: '9000001', reason: 'duplicate-modelId' },
  ])
  assert.throws(() => fromSuiteExport('{"not":"an array"}'), TypeError)
})

// ── history events ────────────────────────────────────────────────────────────

test('events: one "new" per item, at the scrape time, in history.mjs\'s shape', () => {
  assert.equal(result.events.length, 5)
  for (const e of result.events) {
    assert.deepEqual(Object.keys(e), ['at', 'id', 'kind'])
    assert.equal(e.kind, 'new')
    assert.equal(e.at, result.items.find((i) => i.id === e.id).times.capturedAt)
  }
  const months = new Set(result.events.map((e) => new Date(e.at).toISOString().slice(0, 7)))
  assert.deepEqual([...months].sort(), ['2025-08', '2025-09'])
  // No scrape time: `now` stamps the event, and the item's own times stay unknown.
  const rec = { ...JSON.parse(likesText)[0], scrapedAt: null }
  const r = fromSuiteExport([rec], { now: NOW })
  assert.equal(r.items[0].times.firstSeenAt, 0)
  assert.equal(r.events[0].at, NOW)
  assert.equal(fromSuiteExport([rec]).events.length, 0, 'no time at all: no event rather than 1970')
})

// ── thumbnails ────────────────────────────────────────────────────────────────

test('thumbs: two images decode, the text/html line is refused', () => {
  const { thumbs, refused } = parseThumbBundleReport(thumbsText)
  assert.deepEqual(thumbs.map((t) => [t.modelId, t.mime, t.ext]),
    [['9000001', 'image/png', 'png'], ['9000105', 'image/gif', 'gif']])
  assert.ok(thumbs.every((t) => t.bytes instanceof Uint8Array))
  assert.deepEqual([...thumbs[0].bytes.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  // Byte-for-byte what the platform decoder makes of the same lines.
  const lines = thumbsText.trim().split('\n').map((l) => JSON.parse(l))
  for (const [i, t] of thumbs.entries()) assert.deepEqual([...t.bytes], [...Buffer.from(lines[i].b64, 'base64')])
  assert.equal(ascii(thumbs[1].bytes.slice(0, 6)), 'GIF89a')
  assert.deepEqual(refused, [{ line: 3, modelId: '9000103', reason: 'mime-not-allowed:text/html' }])
  assert.deepEqual(parseThumbBundle(thumbsText), thumbs)
})

test('thumbs: a real image under the wrong image label is relabelled by its bytes, not lost', () => {
  // The real bundle carries full-size PNG originals labelled image/webp.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const { thumbs, refused, relabeled } = parseThumbBundleReport(JSON.stringify({ modelId: '9000001', mime: 'image/webp', b64: png }))
  assert.deepEqual(refused, [])
  assert.deepEqual(thumbs.map((t) => [t.mime, t.ext]), [['image/png', 'png']])
  assert.deepEqual(relabeled, [{ line: 1, modelId: '9000001', from: 'image/webp', to: 'image/png' }])
})

test('thumbs: every way a line can lie is refused', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const html = 'PGh0bWw+PC9odG1sPg=='
  const line = (o) => JSON.stringify(o)
  const text = [
    line({ modelId: '1', mime: 'image/png', b64: `data:image/png;base64,${png}` }),
    line({ modelId: '2', mime: 'image/png', b64: html }),
    line({ modelId: '3', mime: 'image/svg+xml', b64: html }),
    line({ modelId: '../4', mime: 'image/png', b64: png }),
    line({ modelId: '5', mime: 'image/png', b64: `${png.slice(0, 10)} ${png.slice(10)}` }),
    line({ modelId: '6', mime: 'image/png', b64: '' }),
    '{oops',
    line({ modelId: '7', mime: 'image/png', b64: png }),
    line({ modelId: '7', mime: 'image/png', b64: png }),
  ].join('\r\n')
  const { thumbs, refused } = parseThumbBundleReport(text)
  assert.deepEqual(thumbs.map((t) => t.modelId), ['7'])
  assert.deepEqual(refused.map((r) => r.reason), [
    'data-uri-prefix', 'magic-mismatch', 'mime-not-allowed:image/svg+xml', 'no-numeric-modelId',
    'bad-base64', 'bad-base64', 'not-json', 'duplicate-modelId',
  ])
})

test('thumbs: the decoder agrees with the platform on every padding length', () => {
  for (const n of [1, 2, 3, 4, 5, 255]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 0x89) & 0xff)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a].slice(0, n))
    const b64 = Buffer.from(bytes).toString('base64')
    const { thumbs, refused } = parseThumbBundleReport(JSON.stringify({ modelId: '1', mime: 'image/png', b64 }))
    if (n >= 6) assert.deepEqual([...thumbs[0].bytes], [...bytes], `n=${n}`)
    else assert.equal(refused[0].reason, 'magic-mismatch', `n=${n} decodes, then fails the magic check`)
  }
})
