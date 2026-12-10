/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { diffObservations, recordSweep, readState } from '../driver/history.mjs'

const T0 = 1761800000000
const item = (id, price, extra = {}) => ({
  id, metrics: price === undefined ? {} : { priceCents: price },
  liveness: { state: 'live' }, ext: { saleState: 'active' }, ...extra,
})

test('the first sight of an item is "new", not a change [vision:edge-history-semantics]', () => {
  const { events } = diffObservations({}, [item('a', 100)], { at: T0 })
  assert.deepEqual(events, [{ at: T0, id: 'a', kind: 'new' }])
})

test('a price change is logged with from and to [vision:gk-price-history-survives]', () => {
  const { next } = diffObservations({}, [item('a', 52000)], { at: T0 })
  const { events } = diffObservations(next, [item('a', 45000)], { at: T0 + 1 })
  assert.deepEqual(events, [{ at: T0 + 1, id: 'a', kind: 'metric', key: 'priceCents', from: 52000, to: 45000 }])
})

test('a metric APPEARING is not a change — an enrichment backfill must not bury real price drops [vision:edge-history-semantics]', () => {
  const { next } = diffObservations({}, [item('m', undefined)], { at: T0 })
  const enriched = { ...item('m', undefined), metrics: { likes: 40, downloads: 300, minPrintTimeHours: 2.5 } }
  assert.deepEqual(diffObservations(next, [enriched], { at: T0 + 1 }).events, [])
})

test('liveness and sale state moves are logged', () => {
  const { next } = diffObservations({}, [item('a', 100)], { at: T0 })
  const moved = { ...item('a', 100), liveness: { state: 'gone' }, ext: { saleState: 'reserved' } }
  const kinds = diffObservations(next, [moved], { at: T0 + 1 }).events.map((e) => [e.kind, e.from, e.to])
  assert.deepEqual(kinds, [['liveness', 'live', 'gone'], ['sale', 'active', 'reserved']])
})

test('an item missing from the export is remembered, not forgotten [vision:awl-nothing-ever-deleted]', () => {
  const { next } = diffObservations({}, [item('a', 100), item('b', 200)], { at: T0 })
  const after = diffObservations(next, [item('a', 100)], { at: T0 + 1 })
  assert.deepEqual(after.events, [])
  assert.ok(after.next.items.b, 'b keeps its last observation')
})

test('joined/left only for complete captures, and the first one is a silent baseline [vision:gk-full-snapshot-left] [vision:edge-history-semantics] [vision:awl-absence-only-when-finished]', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f']
  const s1 = diffObservations({}, [], { at: T0, completeLists: new Map([['watchlist', ids]]) })
  assert.deepEqual(s1.events, [], 'first complete capture: baseline, no events')
  const s2 = diffObservations(s1.next, [], { at: T0 + 1, completeLists: new Map([['watchlist', ['a', 'b', 'c', 'd', 'e', 'g']]]) })
  assert.deepEqual(s2.events.map((e) => [e.kind, e.id]), [['joined', 'g'], ['left', 'f']])
  // A list absent from completeLists this sweep (its capture was partial) changes nothing.
  const s3 = diffObservations(s2.next, [], { at: T0 + 2 })
  assert.deepEqual(s3.events, [])
  assert.deepEqual(s3.next.lists.watchlist, ['a', 'b', 'c', 'd', 'e', 'g'])
})

test('more than half a list "leaving" at once is not believed, and the baseline is kept [vision:gk-full-snapshot-left] [vision:edge-history-semantics]', () => {
  // grosse-kleinanzeigen's scar: a lenient filter turned one card into "the whole Merkliste"
  // and flagged every real entry as removed.
  const ids = Array.from({ length: 20 }, (_, i) => `x${i}`)
  const s1 = diffObservations({}, [], { at: T0, completeLists: new Map([['watchlist', ids]]) })
  const s2 = diffObservations(s1.next, [], { at: T0 + 1, completeLists: new Map([['watchlist', ['x0']]]) })
  assert.equal(s2.events.filter((e) => e.kind === 'left').length, 0)
  assert.deepEqual(s2.suspicious, [{ at: T0 + 1, list: 'watchlist', left: 19, of: 20, seen: 1 }])
  assert.deepEqual(s2.next.lists.watchlist, ids, 'the old baseline survives')
})

test('a small list may legitimately lose most of itself [vision:gk-full-snapshot-left]', () => {
  // Below the minimum count the fraction rule does not apply: removing 3 of 4 saved ads is a
  // perfectly ordinary afternoon.
  const s1 = diffObservations({}, [], { at: T0, completeLists: new Map([['w', ['a', 'b', 'c', 'd']]]) })
  const s2 = diffObservations(s1.next, [], { at: T0 + 1, completeLists: new Map([['w', ['a']]]) })
  assert.equal(s2.events.filter((e) => e.kind === 'left').length, 3)
  assert.deepEqual(s2.suspicious, [])
})

test('recordSweep appends events to a monthly file and persists state', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-hist-'))
  try {
    const r1 = recordSweep(dir, [item('a', 100)], { at: T0 })
    assert.equal(r1.new, 1)
    const r2 = recordSweep(dir, [item('a', 90)], { at: T0 + 1000 })
    assert.equal(r2.metric, 1)
    const files = readdirSync(dir).filter((f) => f.startsWith('events-'))
    assert.deepEqual(files, [`events-${new Date(T0).toISOString().slice(0, 7)}.jsonl`])
    const lines = readFileSync(path.join(dir, files[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(lines.map((e) => e.kind), ['new', 'metric'])
    assert.equal(readState(dir).items.a.m.priceCents, 90)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a corrupt state file stops the run instead of silently starting over [vision:edge-history-semantics]', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-hist-'))
  try {
    writeFileSync(path.join(dir, 'state.json'), '{"v":1,"items":{')
    assert.throws(() => readState(dir), /unreadable/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
