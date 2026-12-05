/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The detail-fetch host, against the two real connectors that declare it and a scripted fetch.
 *
 * Every test here is one row of the decision table in strategies/detail-fetch.js, and most of
 * them are a failure that would otherwise be silent: a tombstone written for a page we merely
 * failed to parse, an item retried forever or never, a status check counted as a sighting.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { interpretResponse, selectForDetail, runDetailFetch, nextQueue } from '../strategies/detail-fetch.js'
import makerworld, * as mw from '../../packages/connectors/src/makerworld.js'
import kleinanzeigen, * as ka from '../../packages/connectors/src/kleinanzeigen.js'
import { createItem, mergeItems } from '../../packages/core/src/index.js'

const fx = (p) => readFileSync(fileURLToPath(new URL(`../../fixtures/${p}`, import.meta.url)), 'utf8')
const MW_DETAIL = fx('makerworld/detail.fixture.html')
const MW_LISTING = fx('makerworld/listing.fixture.html')
const KA_MERK = fx('kleinanzeigen/merkliste-new.fixture.html')
const KA_DETAIL = fx('kleinanzeigen/detail.fixture.html')

const H = 3600e3
const T0 = 1761800000000

/** A scripted fetch: each URL maps to a list of responses, consumed in order. */
function scriptedFetch(script) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    const queue = script[url]
    if (!queue?.length) throw new Error(`unscripted fetch: ${url}`)
    const r = queue.shift()
    if (r instanceof Error) throw r
    return { status: r.status, url: r.url ?? url, text: async () => r.body ?? '' }
  }
  return { fetchImpl, calls }
}

/** A clock that only moves when the code under test sleeps. */
function fakeEnv(extra = {}) {
  let t = T0
  const sleeps = []
  return {
    now: () => t,
    sleep: async (ms) => { sleeps.push(ms); t += ms },
    random: () => 0.5,
    sleeps,
    advance: (ms) => { t += ms },
    ...extra,
  }
}

const mwCards = () => mw.parseList(MW_LISTING).map((c) =>
  createItem(mw.normalize(c, { capturedAt: T0 - 10 * H })))

const kaWatchlist = (at = T0) => ka.parseList(KA_MERK, { url: 'https://www.kleinanzeigen.de/m-merkliste.html' })
  .map((t) => createItem(ka.normalize(t, { list: 'watchlist', capturedAt: at })))

// ── interpret ───────────────────────────────────────────────────────────────────────────────

test('interpret: first matching rule wins, every condition must hold', () => {
  const rules = kleinanzeigen.liveness.probe({ url: 'x' }).interpret
  assert.equal(interpretResponse(rules, { status: 200, finalUrl: 'https://www.kleinanzeigen.de/s-x/c1' }).state, 'gone',
    'a redirect away from /s-anzeige/ outranks the 200')
  assert.equal(interpretResponse(rules, { status: 200, finalUrl: 'https://www.kleinanzeigen.de/s-anzeige/x/1' }).outcome, 'success')
  assert.equal(interpretResponse(rules, { status: 403, finalUrl: 'https://www.kleinanzeigen.de/s-anzeige/x/1' }).outcome, 'retryable',
    'Akamai 403 is a verdict about us, not the ad')
  assert.equal(interpretResponse(rules, { status: 503, finalUrl: 'https://www.kleinanzeigen.de/s-anzeige/x/1' }).outcome, 'retryable')

  const mwRules = makerworld.liveness.probe({ url: 'x' }).interpret
  assert.equal(interpretResponse(mwRules, { status: 200, body: '<html>no payload</html>' }).state, 'unknown',
    'a 200 with no __NEXT_DATA__ is NOT live and NOT gone')
  assert.equal(interpretResponse([], { status: 200 }), null)
})

// ── select ──────────────────────────────────────────────────────────────────────────────────

test('select: MakerWorld enriches each model once, in Likes order, within budget', () => {
  const items = mwCards()
  const detail = makerworld.acquisition.detail
  const first = selectForDetail(items, {}, detail, T0, 3)
  assert.equal(first.length, 3)
  const orders = first.map((i) => Math.min(...Object.values(i.order)))
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b), 'never-tried items go in list order')

  const done = Object.fromEntries(items.map((i) => [i.id, { at: T0, outcome: 'success' }]))
  assert.equal(selectForDetail(items, done, detail, T0 + 999 * 24 * H).length, 0, 'success is never repeated')
})

test('select: retryable waits for its backoff; terminal waits a week; gone is left alone', () => {
  const [a, b, c] = mwCards()
  const detail = makerworld.acquisition.detail
  const queue = {
    [a.id]: { at: T0, outcome: 'retryable', retryAfter: T0 + H },
    [b.id]: { at: T0, outcome: 'terminal' },
  }
  const gone = { ...c, liveness: { state: 'gone', checkedAt: T0 } }
  assert.deepEqual(selectForDetail([a, b, gone], queue, detail, T0 + 10 * 60e3).map((i) => i.id), [])
  assert.deepEqual(selectForDetail([a, b, gone], queue, detail, T0 + 2 * H).map((i) => i.id), [a.id])
  assert.deepEqual(selectForDetail([a, b, gone], queue, detail, T0 + 8 * 24 * H).map((i) => i.id), [a.id, b.id])
})

test('select: Kleinanzeigen leaves alone what the watchlist just showed, checks what dropped off', () => {
  const detail = kleinanzeigen.acquisition.detail
  const items = kaWatchlist(T0)
  assert.equal(selectForDetail(items, {}, detail, T0 + 1 * H).length, 0,
    'every ad was on the Merkliste an hour ago; its tile already said what the page would')
  // Seven hours later, without another sweep: they all "dropped off". Gone ones stay excluded.
  const due = selectForDetail(items, {}, detail, T0 + 7 * H)
  assert.equal(due.length, items.filter((i) => i.liveness.state !== 'gone').length)
  // Checked an hour ago: not again until the recheck interval.
  const checked = Object.fromEntries(due.map((i) => [i.id, { at: T0 + 6 * H, outcome: 'success' }]))
  assert.equal(selectForDetail(items, checked, detail, T0 + 7 * H).length, 0)
  assert.equal(selectForDetail(items, checked, detail, T0 + 31 * H).length, due.length)
})

// ── run ─────────────────────────────────────────────────────────────────────────────────────

test('run: a MakerWorld detail page enriches the card it came from', async () => {
  const items = mwCards()
  const target = items.find((i) => i.sourceId === '9000001')
  const { fetchImpl, calls } = scriptedFetch({ [target.url]: [{ status: 200, body: MW_DETAIL }] })
  const run = await runDetailFetch(makerworld, [target], fakeEnv({ fetchImpl }))

  assert.equal(calls[0].init.credentials, 'include', 'the user\'s own session')
  assert.deepEqual(run.results.map((r) => [r.outcome, r.state]), [['success', 'live']])
  const [p] = run.partials
  assert.equal(p.ext.detailFetched, true)
  assert.ok(Array.isArray(p.ext.printProfiles) && p.ext.printProfiles.length > 0)
  assert.equal(p.times.lastSeenAt, 0, 'a detail fetch is not a sighting')
  assert.equal(p.membership, undefined, 'a detail fetch says nothing about membership')

  const merged = mergeItems(target, createItem(p), { writer: 'connector' })
  assert.deepEqual(merged.lists, target.lists, 'the card\'s list survives')
  assert.equal(merged.sightings, target.sightings)
  assert.equal(merged.times.lastSeenAt, target.times.lastSeenAt)
  assert.ok(merged.metrics.minPrintTimeHours > 0)
})

test('run: a 200 we cannot read is a site change, never a tombstone', async () => {
  const [target] = mwCards()
  const { fetchImpl } = scriptedFetch({ [target.url]: [{ status: 200, body: '<html>a new template</html>' }] })
  const run = await runDetailFetch(makerworld, [target], fakeEnv({ fetchImpl }))
  assert.deepEqual(run.results.map((r) => [r.outcome, r.state]), [['terminal', 'unknown']])
  assert.equal(run.partials.length, 0, 'nothing is written about the item')
})

test('run: a 404 is a tombstone the host writes when the connector cannot read the page', async () => {
  const [target] = mwCards()
  const { fetchImpl } = scriptedFetch({ [target.url]: [{ status: 404, body: '' }] })
  const run = await runDetailFetch(makerworld, [target], fakeEnv({ fetchImpl }))
  assert.equal(run.results[0].state, 'gone')
  assert.deepEqual(run.partials[0].liveness.evidence, { kind: 'http', status: 404, finalUrl: target.url })
})

test('run: 403 means slow down on this CDN — backed off and retried, then success [vision:ka-pace]', async () => {
  const target = mwCards().find((i) => i.sourceId === '9000001')
  const env = fakeEnv()
  const { fetchImpl, calls } = scriptedFetch({
    [target.url]: [{ status: 403 }, { status: 403 }, { status: 200, body: MW_DETAIL }],
  })
  const run = await runDetailFetch(makerworld, [target], { ...env, fetchImpl })
  assert.equal(calls.length, 3)
  assert.equal(run.results[0].outcome, 'success')
  assert.ok(env.sleeps[1] > env.sleeps[0], 'exponential, not fixed')
})

test('run: three rate-limited items in a row stop the run — the site is allowed to say stop [vision:ka-pace]', async () => {
  const items = mwCards().slice(0, 5)
  const script = Object.fromEntries(items.map((i) => [i.url, Array(10).fill({ status: 429 })]))
  const { fetchImpl, calls } = scriptedFetch(script)
  const run = await runDetailFetch(makerworld, items, fakeEnv({ fetchImpl }))
  assert.equal(run.stoppedBecause, 'rate-limited')
  assert.equal(run.results.length, 3)
  const touched = new Set(calls.map((c) => c.url))
  assert.equal(touched.size, 3, 'the fourth and fifth were never requested')
})

test('run: a page that answers for a different item is not grafted onto this one', async () => {
  const other = mwCards().find((i) => i.sourceId !== '9000001')
  const { fetchImpl } = scriptedFetch({ [other.url]: [{ status: 200, body: MW_DETAIL }] })
  const run = await runDetailFetch(makerworld, [other], fakeEnv({ fetchImpl }))
  assert.equal(run.results[0].outcome, 'terminal')
  assert.match(run.results[0].error, /id mismatch/)
  assert.equal(run.partials.length, 0)
})

test('run: a network failure is retryable and writes nothing [vision:ka-pace]', async () => {
  const [target] = mwCards()
  const { fetchImpl } = scriptedFetch({ [target.url]: [new Error('ECONNRESET'), new Error('ECONNRESET'), new Error('ECONNRESET'), new Error('ECONNRESET'), new Error('ECONNRESET')] })
  const run = await runDetailFetch(makerworld, [target], fakeEnv({ fetchImpl }))
  assert.equal(run.results[0].outcome, 'retryable')
  assert.equal(run.partials.length, 0)
})

test('run: the time budget ends a run cleanly, before the worker\'s five-minute cap does', async () => {
  const items = mwCards()
  const env = fakeEnv()
  const script = Object.fromEntries(items.map((i) => [i.url, [{ status: 200, body: '<html></html>' }]]))
  const fetchImpl = async (url) => { env.advance(70e3); return scriptedFetch(script).fetchImpl(url) }
  const run = await runDetailFetch(makerworld, items, { ...env, fetchImpl, maxRunMs: 180e3 })
  assert.equal(run.stoppedBecause, 'time-budget')
  assert.ok(run.results.length < items.length)
})

test('run: a Kleinanzeigen ad that was sold keeps its last price, title and list [vision:ka-sold-keeps-last-price] [vision:gk-price-history-survives]', async () => {
  const items = kaWatchlist(T0)
  const ad = items.find((i) => i.sourceId === '1000000001')
  const { fetchImpl } = scriptedFetch({
    [ad.url]: [{ status: 200, url: 'https://www.kleinanzeigen.de/s-drucker/c278', body: '<html>category</html>' }],
  })
  const run = await runDetailFetch(kleinanzeigen, [ad], fakeEnv({ fetchImpl }))
  assert.deepEqual(run.results.map((r) => [r.outcome, r.state]), [['terminal', 'gone']])
  const merged = mergeItems(ad, createItem(run.partials[0]), { writer: 'connector' })
  assert.equal(merged.liveness.state, 'gone')
  assert.deepEqual(merged.liveness.evidence, { kind: 'redirect', to: 'https://www.kleinanzeigen.de/s-drucker/c278' })
  assert.equal(merged.metrics.priceCents, 80000, 'the last price is the sell-side reference')
  assert.equal(merged.title, ad.title)
  assert.deepEqual(merged.lists, ['watchlist'])
  assert.equal(merged.membership.state, 'listed')
})

test('run: a live Kleinanzeigen ad page refreshes price and attributes', async () => {
  const ad = kaWatchlist(T0).find((i) => i.sourceId === '1000000001')
  const { fetchImpl } = scriptedFetch({ [ad.url]: [{ status: 200, body: KA_DETAIL.replace('800 € VB', '750 € VB') }] })
  const run = await runDetailFetch(kleinanzeigen, [ad], fakeEnv({ fetchImpl }))
  assert.equal(run.results[0].outcome, 'success')
  const merged = mergeItems(ad, createItem(run.partials[0]), { writer: 'connector' })
  assert.equal(merged.metrics.priceCents, 75000)
  assert.equal(merged.ext.attributes.zustand, 'Sehr Gut')
})

// ── queue ───────────────────────────────────────────────────────────────────────────────────

test('queue: retryable backs off and doubles; success and gone reset the failure count', () => {
  let q = nextQueue({}, [{ id: 'a', at: T0, outcome: 'retryable', state: 'unknown', status: 429 }])
  assert.equal(q.a.retryAfter, T0 + 30 * 60e3)
  q = nextQueue(q, [{ id: 'a', at: T0 + H, outcome: 'retryable', state: 'unknown', status: 429 }])
  assert.equal(q.a.failures, 2)
  assert.equal(q.a.retryAfter, T0 + H + 60 * 60e3)
  q = nextQueue(q, [{ id: 'a', at: T0 + 2 * H, outcome: 'success', state: 'live', status: 200 }])
  assert.deepEqual([q.a.failures, q.a.retryAfter, q.a.outcome], [0, null, 'success'])
  q = nextQueue(q, [{ id: 'b', at: T0, outcome: 'terminal', state: 'gone', status: 200 }])
  assert.equal(q.b.outcome, 'gone')
})

test('queue: backoff is capped at a day', () => {
  let q = {}
  for (let k = 0; k < 12; k += 1) q = nextQueue(q, [{ id: 'a', at: T0, outcome: 'retryable', state: 'unknown' }])
  assert.equal(q.a.retryAfter, T0 + 24 * H)
})
