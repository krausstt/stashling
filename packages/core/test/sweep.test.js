/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Ported from actually-watch-later's test/collection.test.js: the RULES and their reasons,
// adapted to per-list scoping. AWL's flat map had one list; these tests add the cases that
// only exist once an item can be in several.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  planMembershipSweep, judgeCompleteness, listedAt, unlistedAt, mergeItems, createItem,
} from '../src/index.js'

const T1 = 1_000_000
const T2 = 2_000_000
const it = (id, lists = ['wl'], membership = undefined, source = 'youtube') =>
  ({ id, source, lists, membership: membership ?? { state: 'listed', checkedAt: T1 } })
const gone = (id, at = T1, lists = ['wl']) => it(id, lists, { state: 'unlisted', checkedAt: at })
const plan = (stored, seen, over = {}) =>
  planMembershipSweep({ stored, seen, source: 'youtube', list: 'wl', complete: true, now: T2, ...over })

test('a first miss makes a suspect; the next complete miss marks it', () => {
  const first = plan([it('a'), it('b'), it('c')], ['a', 'b'])
  assert.deepEqual(first.unlist, [], 'one settled run is not enough evidence')
  assert.deepEqual(first.nextPending, ['c'])
  assert.equal(first.suspects, 1)
  assert.equal(first.unseen, 1)
  assert.equal(first.skipped, null)

  const second = plan([it('a'), it('b'), it('c')], ['a', 'b'], { pending: first.nextPending })
  assert.deepEqual(second.unlist, ['c'])
  assert.deepEqual(second.nextPending, [])
})

test('a suspect seen again is cleared, and a later miss starts over', () => {
  const back = plan([it('a'), it('c')], ['a', 'c'], { pending: ['c'] })
  assert.deepEqual(back.unlist, [])
  assert.deepEqual(back.nextPending, [])
  const again = plan([it('a'), it('c')], ['a'], { pending: back.nextPending })
  assert.deepEqual(again.unlist, [], 'a miss after a sighting is a first miss again')
})

test('a YouTube run never accuses a MakerWorld item in a list with the same id', () => {
  // Review finding on PR #4: both connectors call a list `likes`, and the sweep had no source
  // check, so a complete YouTube Liked run tombstoned every MakerWorld like.
  const mw = Array.from({ length: 5 }, (_, i) => it(`mw${i}`, ['likes'], undefined, 'makerworld'))
  const yt = [it('y1', ['likes']), it('y2', ['likes'])]
  const p = plan([...mw, ...yt], ['y1', 'y2'], { list: 'likes', pending: mw.map((m) => m.id) })
  assert.deepEqual(p.unlist, [])
  assert.equal(p.unseen, 0)
})

test('no source, no sweep', () => {
  const p = plan([it('a'), it('b')], ['a'], { source: undefined, pending: ['b'] })
  assert.equal(p.skipped, 'no-source')
  assert.deepEqual(p.unlist, [])
})

test('an INCOMPLETE scrape accuses nothing', () => {
  // The guard that matters most: a run that hit its deadline has not looked at the rest.
  const p = plan([it('a'), it('b'), it('c')], ['a'], { complete: false, pending: ['b', 'c'] })
  assert.deepEqual(p.unlist, [])
  assert.equal(p.skipped, 'incomplete')
  assert.equal(p.nextPending, null, 'and it neither confirms nor clears suspects')
  assert.equal(p.unseen, 2, 'but it still says how many it could not vouch for')
})

test('items in other lists are not touched by a sweep of this one', () => {
  const p = plan([it('a'), it('x', ['likes'])], ['a'])
  assert.deepEqual(p.unlist, [])
  assert.equal(p.unseen, 0)
})

test('leaving one list while staying in another does not unlist the item', () => {
  const p = plan([it('a'), it('b', ['wl', 'likes'])], ['a'], { pending: ['b'] })
  assert.deepEqual(p.unlist, [])
  assert.equal(p.heldMultiList, 1)
})

test('the date an item went missing is kept: no re-stamp, no double count', () => {
  const p = plan([it('a'), gone('b', T1)], ['a'])
  assert.deepEqual(p.unlist, [])
  assert.equal(p.unseen, 0)
})

test('an item that comes back is reported as returned', () => {
  const p = plan([it('a'), gone('b')], ['a', 'b'])
  assert.deepEqual(p.returned, ['b'])
  assert.deepEqual(p.unlist, [])
})

test('a mass disappearance is refused as a likely broken scrape', () => {
  const stored = Array.from({ length: 20 }, (_, i) => it(`r${i}`))
  const p = plan(stored, ['r0', 'r1', 'r2'], { pending: stored.map((s) => s.id) })
  assert.deepEqual(p.unlist, [])
  assert.equal(p.skipped, 'too-many-missing')
  assert.equal(p.nextPending, null, 'a refused run does not advance suspects either')
})

test('tombstones do not dilute the mass guard', () => {
  // Review finding: the ratio counted already-unlisted items as members, so 100 old tombstones
  // let a scrape that saw 1 of 20 live items mark the other 19.
  const stored = [
    ...Array.from({ length: 100 }, (_, i) => gone(`g${i}`)),
    ...Array.from({ length: 20 }, (_, i) => it(`r${i}`)),
  ]
  const p = plan(stored, ['r0'], { pending: stored.map((s) => s.id) })
  assert.deepEqual(p.unlist, [])
  assert.equal(p.skipped, 'too-many-missing')
})

test('items held in another list still count toward the mass guard', () => {
  // 30 listed, 29 unseen, 20 of those also in another list: the scrape is broken, not the list.
  const stored = [
    ...Array.from({ length: 20 }, (_, i) => it(`m${i}`, ['wl', 'likes'])),
    ...Array.from({ length: 10 }, (_, i) => it(`s${i}`)),
  ]
  const p = plan(stored, ['s0'], { pending: stored.map((s) => s.id) })
  assert.deepEqual(p.unlist, [])
  assert.equal(p.skipped, 'too-many-missing')
})

test('seeing 6 of 15 is a broken scrape, not 9 departures', () => {
  const stored = Array.from({ length: 15 }, (_, i) => it(`r${i}`))
  const p = plan(stored, stored.slice(0, 6).map((s) => s.id), { pending: stored.map((s) => s.id) })
  assert.deepEqual(p.unlist, [])
  assert.equal(p.skipped, 'too-many-missing')
})

test('the mass guard does not fire on small lists, where 2 of 3 is believable', () => {
  const p = plan([it('a'), it('b'), it('c')], ['a'], { pending: ['b', 'c'] })
  assert.deepEqual(p.unlist.sort(), ['b', 'c'])
})

test('no list, no sweep', () => {
  const p = planMembershipSweep({ stored: [it('a')], seen: [], source: 'youtube', list: null, complete: true, now: T2 })
  assert.equal(p.skipped, 'no-list')
  assert.deepEqual(p.unlist, [])
})

test('a missing timestamp marks nothing rather than writing checkedAt 0', () => {
  const p = plan([it('a'), it('b')], ['a'], { now: 0, pending: ['b'] })
  assert.equal(p.skipped, 'no-timestamp')
})

test('planning does not mutate the stored items', () => {
  const stored = [it('a'), it('b')]
  const before = JSON.stringify(stored)
  plan(stored, ['a'])
  assert.equal(JSON.stringify(stored), before)
})

test('judgeCompleteness: each way a capture can be partial', () => {
  const ok = { settled: true, rowsSeen: 10, parsed: 10, problemCount: 0 }
  assert.deepEqual(judgeCompleteness(ok), { complete: true, reason: null })
  assert.equal(judgeCompleteness({ ...ok, settled: false }).reason, 'not-settled')
  assert.equal(judgeCompleteness({ ...ok, parsed: 0, rowsSeen: 0 }).reason, 'nothing-parsed')
  assert.equal(judgeCompleteness({ ...ok, problemCount: 1 }).reason, 'parse-problems')
  assert.equal(judgeCompleteness({ ...ok, parsed: 9 }).reason, 'rows-unparsed')
  assert.equal(judgeCompleteness({ ...ok, minRows: 11 }).reason, 'below-min-rows')
  assert.equal(judgeCompleteness({ ...ok, minRows: 10 }).complete, true)
})

test('a live sighting re-lists an unlisted item through the ordinary merge', () => {
  // The write path relies on mergeItems' newest-checkedAt rule for membership. A sighting that
  // carried the default checkedAt 0 would lose to the stored unlisted stamp forever.
  const base = { source: 'youtube', sourceId: 'abc', url: 'https://www.youtube.com/watch?v=abc', lists: ['wl'] }
  const stored = createItem({ ...base, membership: unlistedAt(T1) })
  const sighting = createItem({ ...base, membership: listedAt(T2) })
  assert.equal(mergeItems(stored, sighting, { writer: 'connector' }).membership.state, 'listed')

  const stale = createItem(base)
  assert.equal(mergeItems(stored, stale, { writer: 'connector' }).membership.state, 'unlisted',
    'and an unstamped write (a saved-page import) cannot undo a real observation')
})
