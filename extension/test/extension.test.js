/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The extension, exercised end to end without a browser.
 *
 * Everything below runs the SHIPPED files — `extension/sw.js` and `extension/store.js` against
 * `extension/vendor/`, which is the vendored copy the browser actually loads. Testing the
 * packages instead would have missed the whole class of bug this file exists for: a call site
 * in the extension that no unit test reaches.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The harness lives OUTSIDE test/ on purpose: `node --test` treats every .js under a directory
// named `test` as a test file, so a helper there is counted as a passing test that asserts
// nothing — quietly inflating the suite by one and making the reported count a small lie. It is
// NOT `_testing/` either: Chrome refuses a top-level entry whose name starts with "_" (reserved),
// and `npm run package:extension` leaves `testing/` and `test/` out of what ships.
import { installIndexedDB, installBrowser, send } from '../testing/harness.js'

const FIXTURE = fileURLToPath(new URL('../../fixtures/youtube/watch-later.fixture.html', import.meta.url))
const html = readFileSync(FIXTURE, 'utf8')
const WL = 'https://www.youtube.com/playlist?list=WL'
const YT_ORIGIN = 'https://*.youtube.com/*'

const FULL_PAGE = Object.freeze({
  html, url: WL, title: 'Watch later', rowsSeen: 12,
  settled: true, stoppedBecause: 'settled', scrolledMs: 10,
})
// What the next capture returns. Tests that need a different page set it and restore it.
let page = FULL_PAGE

const idb = installIndexedDB()
installBrowser({
  tabUrl: WL,
  grantedOrigins: [YT_ORIGIN],
  executeScript: async () => ({ ...page }),
})

/** The fixture with its first `n` rows removed, as a page that settled on fewer rows. */
function pageWithoutFirst(n, over = {}) {
  let h = html
  for (let i = 0; i < n; i += 1) {
    const start = h.indexOf('<ytd-playlist-video-renderer')
    const end = h.indexOf('</ytd-playlist-video-renderer>', start) + '</ytd-playlist-video-renderer>'.length
    h = h.slice(0, start) + h.slice(end)
  }
  return { ...FULL_PAGE, html: h, rowsSeen: 12 - n, ...over }
}

// sw.js registers its message listener at import time, so the globals must exist first.
const store = await import('../store.js')
await import('../sw.js')

async function fresh() {
  await globalThis.browser.storage.local.clear()
  try { await store.clearAll() } catch { /* first run: no database yet */ }
  store.closeDb?.()
  idb.reset()
}

// ── the store ─────────────────────────────────────────────────────────────────

test('upsertItems stores, merges, and splits the raw blob out of the item [vision:ext-store-zones-and-raw]', async () => {
  await fresh()
  const { mergeItems, createItem } = await import('../vendor/core/index.js')

  const item = createItem({
    source: 'youtube', sourceId: 'vidAAAAAAAA', kind: 'video', title: 'First',
    raw: { body: '<div>row</div>', contentType: 'text/html', capturedAt: 1 },
  })

  const first = await store.upsertItems([item], { mergeItems })
  assert.equal(first.added, 1)
  assert.equal(first.merged, 0)
  assert.equal(first.rawsStored, 1)

  // §7: the item row must not carry the blob; it lives in `raws`.
  const stored = await store.readItem('youtube:vidAAAAAAAA')
  assert.equal(stored.raw, null)
  const raw = await store.readRaw('youtube:vidAAAAAAAA')
  assert.equal(raw.body, '<div>row</div>')
  assert.match(raw.hash, /^sha256-/)

  const again = await store.upsertItems([{ ...item, title: 'Second' }], { mergeItems })
  assert.equal(again.added, 0)
  assert.equal(again.merged, 1)
  assert.equal((await store.readItem('youtube:vidAAAAAAAA')).title, 'Second')
})

test('a re-scrape cannot clobber the user zone through the store [vision:ext-store-zones-and-raw]', async () => {
  await fresh()
  const { mergeItems, createItem } = await import('../vendor/core/index.js')
  const base = { source: 'youtube', sourceId: 'vidBBBBBBBB', kind: 'video', title: 'v' }

  await store.upsertItems([createItem({ ...base, user: { notes: 'mine', tags: ['keep'] } })], { mergeItems })
  await store.upsertItems([createItem({ ...base, title: 'v updated' })], { mergeItems })

  const stored = await store.readItem('youtube:vidBBBBBBBB')
  assert.deepEqual(stored.user, { notes: 'mine', tags: ['keep'] })
  assert.equal(stored.title, 'v updated')
})

test('an oversize raw is dropped and recorded, never truncated [vision:ext-store-zones-and-raw]', async () => {
  await fresh()
  const { mergeItems, createItem } = await import('../vendor/core/index.js')
  const big = 'x'.repeat(store.MAX_RAW_BYTES + 1)

  const result = await store.upsertItems([createItem({
    source: 'youtube', sourceId: 'vidCCCCCCCC', kind: 'video', title: 'big',
    raw: { body: big, contentType: 'text/html' },
  })], { mergeItems })

  assert.equal(result.rawsOmitted, 1)
  assert.equal(result.rawsStored, 0)
  const raw = await store.readRaw('youtube:vidCCCCCCCC')
  assert.equal(raw.omitted, 'oversize')
  assert.equal(raw.body, undefined, 'a half-blob would be re-shredded as if it were whole')
})

test('AN OVERSIZE CAPTURE NEVER DESTROYS A GOOD BODY ALREADY STORED [vision:ext-store-zones-and-raw]', async () => {
  // `putMany` is a blind put on `id`. Writing the bare "omitted" marker overwrote a lossless
  // copy that was already safely stored, so a page that grew past the cap deleted the last good
  // capture of itself — in the store whose docstring calls the raw the source of truth.
  await fresh()
  const { mergeItems, createItem } = await import('../vendor/core/index.js')
  const mk = (body) => createItem({
    source: 'youtube', sourceId: 'vidFFFFFFFF', kind: 'video', title: 't',
    raw: { body, contentType: 'text/html', capturedAt: 1 },
  })

  await store.upsertItems([mk('<p>the good body</p>')], { mergeItems })
  await store.upsertItems([mk('y'.repeat(store.MAX_RAW_BYTES + 1))], { mergeItems })

  const raw = await store.readRaw('youtube:vidFFFFFFFF')
  assert.equal(raw.body, '<p>the good body</p>', 'the lossless copy survived the oversize capture')
  assert.equal(raw.lastOmitted.bytes, store.MAX_RAW_BYTES + 1, 'and the skipped capture is recorded')

  // With nothing stored yet there is nothing to lose, so the marker stands alone.
  await store.upsertItems([createItem({
    source: 'youtube', sourceId: 'vidGGGGGGGG', kind: 'video', title: 't',
    raw: { body: 'z'.repeat(store.MAX_RAW_BYTES + 1), contentType: 'text/html' },
  })], { mergeItems })
  assert.equal((await store.readRaw('youtube:vidGGGGGGGG')).omitted, 'oversize')
})

test('an import preserves the raw history a scrape accumulated', async () => {
  // `putItems` did not read the existing raws, so an interchange import reset supersededHashes
  // to [] for every item in the file — history `upsertItems` maintains.
  await fresh()
  const { mergeItems, createItem, toJsonl } = await import('../vendor/core/index.js')
  const mk = (body) => createItem({
    source: 'youtube', sourceId: 'vidHHHHHHHH', kind: 'video', title: 't',
    raw: { body, contentType: 'text/html', capturedAt: 1 },
  })

  for (const body of ['<p>v1</p>', '<p>v2</p>', '<p>v3</p>']) {
    await store.upsertItems([mk(body)], { mergeItems })
  }
  const beforeImport = await store.readRaw('youtube:vidHHHHHHHH')
  assert.equal(beforeImport.supersededHashes.length, 2)

  const result = await send('importFile', {
    text: toJsonl({ items: [mk('<p>v4</p>')], meta: { generation: 99, lineage: 'elsewhere' } }),
    name: 'shared.jsonl',
  })
  assert.equal(result.ok, true)

  const afterImport = await store.readRaw('youtube:vidHHHHHHHH')
  assert.equal(afterImport.supersededHashes.length, 3, 'the import added to the history, not wiped it')
  assert.ok(afterImport.supersededHashes.includes(beforeImport.hash))
})

test('the two write paths agree about what a raw record looks like', async () => {
  // upsertItems and putItems each had their own copy of the history rule and disagreed. One
  // shared `reconcileRaw` is the fix; this asserts they stay in step.
  const prior = { id: 'x', body: 'old', hash: 'sha256-old', supersededHashes: ['sha256-older'] }
  const incoming = { id: 'x', body: 'new', hash: 'sha256-new', supersededHashes: [] }
  const reconciled = store.reconcileRaw(prior, incoming)
  assert.deepEqual(reconciled.supersededHashes, ['sha256-old', 'sha256-older'])
  assert.equal(reconciled.body, 'new')

  // An unchanged body does not grow the history.
  assert.deepEqual(store.reconcileRaw(prior, { ...incoming, hash: 'sha256-old' }).supersededHashes,
    ['sha256-older'])
})

test('the generation survives a wipe, so a stale file cannot overwrite a fresh collection [vision:ext-roundtrip-and-guards]', async () => {
  await fresh()
  await store.bumpGeneration()
  await store.bumpGeneration()
  assert.equal(await store.readGeneration(), 2)
  await store.clearAll()
  assert.equal(await store.readGeneration(), 2)
})

// ── the message hub ───────────────────────────────────────────────────────────

test('describeTab reports the connector, the list and the permission state [vision:ext-permission-at-use]', async () => {
  await fresh()
  const described = await send('describeTab', { url: WL })
  assert.equal(described.connector.id, 'youtube')
  assert.equal(described.list.id, 'watch-later')
  assert.equal(described.strategy, 'dom-active-tab')
  assert.equal(described.hasPermission, true)
  assert.deepEqual(described.origins, [YT_ORIGIN])
})

test('an unknown message type is answered, not dropped', async () => {
  const reply = await send('nonsense')
  assert.match(reply.error, /unknown message type/)
})

// ── THE REGRESSION THIS HARNESS WAS BUILT FOR ────────────────────────────────

test('COLLECT actually stores what it parsed', async () => {
  // This is the whole product. Before this test existed, `collect` threw
  // `TypeError: upsertItems: opts.mergeItems is required` on every single run — the call site
  // passed `{ merge: … }` and the function destructures `{ mergeItems }`. Nothing caught it,
  // because no test ever called it and the throw was swallowed into a status field.
  await fresh()

  const result = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })

  assert.equal(result.ok, true, `collect failed: ${result.error ?? result.reason}`)
  assert.equal(result.parsed, 12)
  assert.equal(result.added, 12)
  assert.equal(result.merged, 0)

  const stored = await store.readItems()
  assert.equal(stored.length, 12, 'items must be in the store, not merely parsed')
  assert.ok(stored.every((i) => i.source === 'youtube'))
  assert.ok(stored.some((i) => i.liveness.state === 'gone'), 'the two placeholder rows')

  const status = await store.readStatus()
  assert.equal(status.running, false)
  assert.equal(status.phase, 'done')
  assert.equal(status.lastError, null)
})

test('collecting twice merges rather than duplicating', async () => {
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  const second = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })

  assert.equal(second.ok, true)
  assert.equal(second.added, 0)
  assert.equal(second.merged, 12)
  assert.equal((await store.readItems()).length, 12)
})

test('collect refuses without the host permission, and reads nothing [vision:ext-permission-at-use]', async () => {
  await fresh()
  await globalThis.browser.permissions.remove({ origins: [YT_ORIGIN] })

  const result = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'needs-permission')
  assert.equal((await store.readItems()).length, 0)

  await globalThis.browser.permissions.request({ origins: [YT_ORIGIN] })
})

// ── import / export ───────────────────────────────────────────────────────────

test('EXPORT then IMPORT round-trips through the extension [vision:ext-roundtrip-and-guards]', async () => {
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })

  const exported = await send('exportAll')
  assert.equal(exported.ok, true)
  assert.equal(exported.count, 12)

  await fresh()
  const imported = await send('importFile', { text: exported.text, name: 'backup.jsonl' })
  assert.equal(imported.ok, true, `import failed: ${imported.reason ?? imported.error}`)
  assert.equal(imported.kind, 'interchange')
  assert.equal((await store.readItems()).length, 12)
})

test('IMPORTING A SAVED PAGE stores it', async () => {
  // The second call site of the same TypeError.
  await fresh()
  const result = await send('importFile', {
    text: html, name: 'watch-later.html', connectorId: 'youtube', url: WL,
  })

  assert.equal(result.ok, true, `import failed: ${result.reason ?? result.error}`)
  assert.equal(result.kind, 'saved-page')
  assert.equal(result.connector, 'youtube')
  assert.equal((await store.readItems()).length, 12)
})

test('a saved page that does not identify itself is refused, actionably', async () => {
  // Real saved pages usually say what they are — the measured Watch Later capture carries
  // <link rel="canonical">. This fixture does not, which is the case the UI has to handle: the
  // worker CAN be told which connector to use, but the collection page does not yet ask.
  await fresh()
  const result = await send('importFile', { text: html, name: 'anonymous.html' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'no-connector')
  assert.equal((await store.readItems()).length, 0)
})

test('import is not destructive: items absent from the file survive [vision:ext-roundtrip-and-guards]', async () => {
  await fresh()
  const { createItem } = await import('../vendor/core/index.js')
  const { mergeItems } = await import('../vendor/core/index.js')

  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  await store.upsertItems([createItem({
    source: 'makerworld', sourceId: '9000001', kind: 'model', title: 'Hex Bit Caddy',
  })], { mergeItems })
  assert.equal((await store.readItems()).length, 13)

  const partial = await send('exportAll', { source: 'youtube' })
  assert.equal(partial.count, 12)

  const imported = await send('importFile', { text: partial.text, name: 'partial.jsonl', force: true })
  assert.equal(imported.ok, true)
  assert.equal((await store.readItems()).length, 13, 'the MakerWorld item was not in the file')
})

test('an imported item keeps its raw OUT of the items store [vision:ext-store-zones-and-raw]', async () => {
  // The interchange format carries `raw` inline. Writing those records straight into `items`
  // put verbatim page bodies in the hot path of every read and skipped MAX_RAW_BYTES entirely.
  await fresh()
  const { createItem, toJsonl } = await import('../vendor/core/index.js')

  const withRaw = createItem({
    source: 'youtube', sourceId: 'vidDDDDDDDD', kind: 'video', title: 'has a raw',
    raw: { body: '<div>a body</div>', contentType: 'text/html', capturedAt: 5 },
  })
  const oversize = createItem({
    source: 'youtube', sourceId: 'vidEEEEEEEE', kind: 'video', title: 'too big',
    raw: { body: 'y'.repeat(store.MAX_RAW_BYTES + 1), contentType: 'text/html' },
  })

  const result = await send('importFile', {
    text: toJsonl({ items: [withRaw, oversize], meta: { generation: 99, lineage: 'elsewhere' } }),
    name: 'shared.jsonl',
  })
  assert.equal(result.ok, true, `import failed: ${result.reason ?? result.error}`)

  for (const item of await store.readItems()) {
    assert.equal(item.raw, null, `${item.id} carried its raw into the items store`)
  }
  assert.equal((await store.readRaw('youtube:vidDDDDDDDD')).body, '<div>a body</div>')
  assert.equal((await store.readRaw('youtube:vidEEEEEEEE')).omitted, 'oversize')
})

test('a stale snapshot of this same store is refused [vision:ext-roundtrip-and-guards]', async () => {
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  const snapshot = await send('exportAll')

  // exportAll stamps the store's own lineage, so re-importing it at an older generation is
  // exactly the rollback the counter exists to stop.
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })

  const refused = await send('importFile', { text: snapshot.text, name: 'old.jsonl' })
  assert.equal(refused.ok, false)
  assert.equal(refused.reason, 'stale')

  const forced = await send('importFile', { text: snapshot.text, name: 'old.jsonl', force: true })
  assert.equal(forced.ok, true, 'the user must be able to override, or a wipe is unrecoverable')
})

test('stats counts what the collection page shows', async () => {
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })

  const s = await send('stats')
  assert.equal(s.items, 12)
  assert.equal(s.gone, 2)
  assert.equal(s.bySource.youtube, 12)
  assert.ok(s.generation >= 1)
})

// ── the disappearance sweep (folded in from actually-watch-later) ─────────────

test('two COMPLETE re-collects that miss a row mark it unlisted, and keep it', async () => {
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  page = pageWithoutFirst(1)
  try {
    const first = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
    assert.equal(first.sweep.complete, true)
    assert.equal(first.sweep.unlisted, 0, 'one settled run is not enough evidence')
    assert.equal(first.sweep.suspects, 1)
    assert.equal((await store.readItems()).filter((i) => i.membership.state === 'unlisted').length, 0)

    const r = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
    assert.equal(r.ok, true)
    assert.equal(r.sweep.complete, true)
    assert.equal(r.sweep.unlisted, 1)

    const stored = await store.readItems()
    assert.equal(stored.length, 12, 'nothing is deleted: the row becomes a dated record')
    const gone = stored.filter((i) => i.membership.state === 'unlisted')
    assert.equal(gone.length, 1)
    assert.equal(gone[0].sourceId, 'vidAAAAAAAA')
    assert.ok(gone[0].membership.checkedAt > 0, 'with the time it was first observed missing')
  } finally { page = FULL_PAGE }
})

test('a row that comes back is re-listed and counted as returned', async () => {
  await fresh()
  page = FULL_PAGE
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  page = pageWithoutFirst(1)
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  page = FULL_PAGE
  const r = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  assert.equal(r.sweep.returned, 1)
  assert.equal((await store.readItems()).filter((i) => i.membership.state === 'unlisted').length, 0)
})

test('a row the connector cannot read makes the run incomplete, not a tombstone', async () => {
  // Review finding on PR #4: a null `normalize` was dropped without a problem, the run judged
  // complete, and the stored item for that row was marked unlisted.
  await fresh()
  page = FULL_PAGE
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  const start = html.indexOf('<ytd-playlist-video-renderer')
  const end = html.indexOf('</ytd-playlist-video-renderer>', start)
  const row = html.slice(start, end)
  const id = /v=([A-Za-z0-9_-]{11})/.exec(row)[1]
  page = { ...FULL_PAGE, html: html.slice(0, start) + row.split(id).join('') + html.slice(end) }
  try {
    for (let i = 0; i < 2; i += 1) {
      const r = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
      assert.equal(r.sweep.complete, false)
      assert.equal(r.sweep.incompleteBecause, 'parse-problems')
      assert.ok(r.problems.some((p) => /normalize returned nothing/.test(p.message)))
    }
    assert.equal((await store.readItems()).filter((i) => i.membership.state === 'unlisted').length, 0)
  } finally { page = FULL_PAGE }
})

test('a complete collect of one source never unlists another source\'s items in a same-named list', async () => {
  // Review finding on PR #4: YouTube and another connector both call a list `likes`.
  await fresh()
  const { createItem, mergeItems } = await import('../vendor/core/index.js')
  const other = Array.from({ length: 5 }, (_, i) => createItem({
    source: 'othersite', sourceId: String(1000 + i), kind: 'thing', url: `https://other.example/${1000 + i}`,
    lists: ['likes'], membership: { state: 'listed', checkedAt: 1 },
  }))
  await store.upsertItems(other, { mergeItems })
  const LL = 'https://www.youtube.com/playlist?list=LL'
  page = { ...FULL_PAGE, url: LL }
  try {
    for (let i = 0; i < 2; i += 1) {
      const r = await send('collect', { tabId: 1, url: LL, connectorId: 'youtube' })
      assert.equal(r.sweep.complete, true)
      assert.equal(r.sweep.unlisted, 0)
      assert.equal(r.sweep.unseen, 0, 'the other source is not even counted')
    }
    const theirs = (await store.readItems()).filter((i) => i.source === 'othersite')
    assert.ok(theirs.every((i) => i.membership.state === 'listed'))
  } finally { page = FULL_PAGE }
})

test('a run that hit its scroll DEADLINE accuses nothing', async () => {
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  page = pageWithoutFirst(3, { settled: false, stoppedBecause: 'deadline' })
  try {
    const r = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
    assert.equal(r.sweep.complete, false)
    assert.equal(r.sweep.incompleteBecause, 'not-settled')
    assert.equal(r.sweep.skipped, 'incomplete')
    assert.equal(r.sweep.unseen, 3)
    assert.equal((await store.readItems()).filter((i) => i.membership.state === 'unlisted').length, 0)
  } finally { page = FULL_PAGE }
})

test('a settled run below the operator\'s minRows accuses nothing (the background-tab case)', async () => {
  // A background tab settles at a fraction of the list and reports success. The edge driver
  // passes minRows for exactly this; the sweep must honour it, not only the driver's report.
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  page = pageWithoutFirst(2)
  try {
    const r = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube', minRows: 12 })
    assert.equal(r.sweep.incompleteBecause, 'below-min-rows')
    assert.equal(r.sweep.unlisted, 0)
  } finally { page = FULL_PAGE }
})

test('importing an old saved page never unlists and never re-lists', async () => {
  await fresh()
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  page = pageWithoutFirst(1)
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  page = FULL_PAGE
  // The old full page, imported today, still contains the row that has since left the list.
  await send('importFile', { text: html, name: 'old.html', connectorId: 'youtube', url: WL })
  const gone = (await store.readItems()).filter((i) => i.membership.state === 'unlisted')
  assert.equal(gone.length, 1, 'an import is not an observation made today')
})

test('every collect reports coverage, and a field that collapsed is named', async () => {
  await fresh()
  const first = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
  assert.equal(first.coverage.total, 12)
  assert.equal(first.coverage.baseline, false, 'a first run has nothing to compare with')
  assert.deepEqual(first.coverage.drops, [])

  // A "redesign": the view-count line changes to a wording no parser knows, so `metrics.views`
  // stops parsing. (Not "Aufrufe": a German YouTube writes that, and it is read since 2026-11.)
  page = { ...FULL_PAGE, html: html.replace(/ views\b/g, ' Wiedergaben') }
  try {
    const r = await send('collect', { tabId: 1, url: WL, connectorId: 'youtube' })
    assert.equal(r.coverage.baseline, true)
    const views = r.coverage.drops.find((d) => d.field === 'metrics.views')
    assert.ok(views, `expected a metrics.views drop, got ${JSON.stringify(r.coverage.drops)}`)
    assert.ok(views.after < views.before)
  } finally { page = FULL_PAGE }
})
