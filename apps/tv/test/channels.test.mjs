/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stashling TV's schedule: what a channel is, and what is on at a given second. Invented data. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { buildChannels, videoOf, programme, scheduleAt, shiftFor, neighbour, preloadPlan, clock, dayOf, remember, freshSet, createTapper, backAction, scrubStep, voteKey, VOTABLE } from '../public/lib/channels.js'

const DAY = 86_400_000
const vid = (n) => `vid${String(n).padStart(8, '0')}`          // 11 characters, as a YouTube id
const yt = (n, { d = 600, creator = `Kanal ${n % 3}`, title = `Video ${n}`, ...rest } = {}) => ({
  id: `youtube:${vid(n)}`, source: 'youtube', sourceId: vid(n), title, byline: { name: creator }, metrics: { durationSec: d }, ...rest,
})
const items = [
  ...Array.from({ length: 12 }, (_, i) => yt(i + 1, { d: 300 + i * 120, creator: i < 6 ? 'Werkbank' : `Kanal ${i}` })),
  yt(20, { d: 3000 }), yt(21, { d: 4000 }),
  { id: 'kleinanzeigen:1', source: 'kleinanzeigen', sourceId: '1', title: 'Regal' },
  yt(30, { d: 0 }),                                   // no duration: cannot be scheduled
  yt(31, { liveness: { state: 'gone' } }),           // gone: not on television
  { ...yt(32), sourceId: 'short' },                   // not a video id
]
const graph = { communities: [
  { id: 'c1', label: 'steckbrett · halter', coherent: true, members: ['youtube:' + vid(1), 'youtube:' + vid(2), 'youtube:' + vid(3), 'kleinanzeigen:1'] },
  { id: 'c2', label: 'zwei videos', coherent: true, members: ['youtube:' + vid(4), 'youtube:' + vid(5)] },
  { id: 'c3', label: 'solved', coherent: false, members: ['youtube:' + vid(6), 'youtube:' + vid(7), 'youtube:' + vid(8)] },
] }

test('[vision:tv-channels-from-collection] channels come from themes, creators and length; only what can be played and only what the page needs', () => {
  const { channels, videos } = buildChannels(items, graph)
  assert.equal(videos, 14, 'the ad, the zero-length, the gone and the id-less are not videos')
  assert.deepEqual(channels.map((c) => [c.n, c.kind, c.name, c.videos.length]), [
    [1, 'all', 'Alles', 14],
    // 2 is reserved for "new in Watch Later": the numbers after it do not move when it comes and goes.
    [3, 'theme', 'Steckbrett · Halter', 3],          // the ad in the theme is not a video; two videos are no channel; incoherent is none
    [4, 'creator', 'Werkbank', 6],
    [5, 'length', 'Kurz & knapp', 3],
    [6, 'length', 'Lange Abende', 2],
  ])
  assert.deepEqual(Object.keys(channels[0].videos[0]).sort(), ['c', 'd', 't', 'v'], 'id, title, creator, length — nothing else leaves the box')
  assert.equal(videoOf({ source: 'makerworld', sourceId: vid(1), metrics: { durationSec: 5 } }), null)
  assert.equal(buildChannels(items, null).channels.some((c) => c.kind === 'theme'), false, 'without a graph there are no theme channels, and it still works')
  assert.deepEqual(buildChannels([], graph).channels, [])
})

test('[vision:tv-linear-schedule] a channel runs against the clock: tune in and it is already running', () => {
  const ch = buildChannels(items, graph).channels[2]
  const day = 20_000 * DAY
  const p = programme(ch, day)
  assert.equal(p.total, ch.videos.reduce((a, x) => a + x.d, 0))
  // Midnight: the first video of the day, at its first second.
  const s0 = scheduleAt(ch, day)
  assert.deepEqual([s0.index, s0.offsetSec, s0.video.v], [0, 0, p.order[0].v])
  // 100 s into the second video.
  const t = day + (p.starts[1] + 100) * 1000
  const s1 = scheduleAt(ch, t)
  assert.deepEqual([s1.index, s1.offsetSec, s1.remainingSec, s1.next.v], [1, 100, p.order[1].d - 100, p.order[2].v])
  // Zap away and come back 30 s later: it moved on by 30 s. Nobody waited.
  assert.equal(scheduleAt(ch, t + 30_000).offsetSec, 130)
  // The programme loops: one full length later the same second is on.
  const later = scheduleAt(ch, t + p.total * 1000)
  if (dayOf(t + p.total * 1000) === dayOf(t)) assert.deepEqual([later.index, later.offsetSec], [1, 100])
  // After the last video comes the first.
  const last = scheduleAt(ch, day + (p.total - 1) * 1000)
  assert.equal(last.next.v, p.order[0].v)
})

test('[vision:tv-linear-schedule] the programme is the same all day, for everyone, and another tomorrow', () => {
  const ch = { id: 'theme:x', videos: Array.from({ length: 30 }, (_, i) => ({ v: vid(i), t: '', d: 60 + i, c: '' })) }
  const day = 20_000 * DAY
  const a = programme(ch, day + 1000).order.map((x) => x.v)
  assert.deepEqual(programme(ch, day + 80_000_000).order.map((x) => x.v), a, 'same day, same order')
  assert.notDeepEqual(programme(ch, day + DAY).order.map((x) => x.v), a, 'tomorrow is reshuffled')
  assert.notDeepEqual(programme({ ...ch, id: 'theme:y' }, day).order.map((x) => x.v), a, 'another channel has another order')
  assert.deepEqual([...a].sort(), ch.videos.map((x) => x.v).sort(), 'a shuffle loses nothing')
})

test('[vision:tv-linear-schedule] skip and restart move the channel\'s clock; a video that will not play leaves the programme', () => {
  const ch = buildChannels(items, graph).channels[2]
  const t = 20_000 * DAY + 4_000_000
  const s = scheduleAt(ch, t)
  const skipped = scheduleAt(ch, t, { shiftSec: shiftFor(ch, t, { to: 'next' }) })
  assert.deepEqual([skipped.video.v, Math.round(skipped.offsetSec)], [s.next.v, 0], 'skip: the next video, from its first second')
  const again = scheduleAt(ch, t, { shiftSec: shiftFor(ch, t, { to: 'restart' }) })
  assert.deepEqual([again.video.v, Math.round(again.offsetSec)], [s.video.v, 0], 'restart: this video, from its first second')
  // 20 s later the shifted channel has simply run on.
  assert.equal(Math.round(scheduleAt(ch, t + 20_000, { shiftSec: shiftFor(ch, t, { to: 'next' }) }).offsetSec), 20)
  const blocked = new Set([s.video.v])
  assert.notEqual(scheduleAt(ch, t, { blocked }).video.v, s.video.v)
  assert.equal(programme(ch, t, blocked).order.length, ch.videos.length - 1)
  assert.equal(scheduleAt(ch, t, { blocked: new Set(ch.videos.map((x) => x.v)) }), null, 'nothing left: no programme, not a crash')
  assert.equal(scheduleAt({ id: 'x', videos: [] }, t), null)
})

test('[vision:tv-zap-preload] the next channel is cued before you zap: the direction you zap in first, wrapping at the ends', () => {
  assert.equal(neighbour(45, 44, 1), 0)
  assert.equal(neighbour(45, 0, -1), 44)
  assert.deepEqual(preloadPlan(45, 10, { ahead: 1, lastDir: 1 }), [11, 9])
  assert.deepEqual(preloadPlan(45, 10, { ahead: 1, lastDir: -1 }), [9, 11], 'zapping down: the one below is the prediction')
  assert.deepEqual(preloadPlan(45, 44, { ahead: 1, lastDir: 1 }), [0, 43])
  assert.deepEqual(preloadPlan(45, 10, { ahead: 1, lastDir: 1 }).slice(0, 1), [11], 'a stick keeps one: the prediction')
  assert.deepEqual(preloadPlan(2, 0, { ahead: 1 }), [1], 'two channels: the other one, once')
  assert.deepEqual(preloadPlan(1, 0), [])
  assert.deepEqual(preloadPlan(45, 10, { ahead: 0 }), [])
})

test('[vision:tv-live-sync] what arrived lately is channel 2; the first look at a list calls nothing new; a list change changes the stamp', () => {
  const t0 = 20_000 * DAY
  let seen = remember(new Map(), [vid(1), vid(2)], t0)
  assert.deepEqual([...freshSet(seen, t0)], [], 'switching on is not "everything is new"')
  seen = remember(seen, [vid(1), vid(2), vid(3)], t0 + 3600_000)
  assert.deepEqual([...freshSet(seen, t0 + 3600_000)], [vid(3)])
  assert.deepEqual([...freshSet(seen, t0 + 8 * DAY)], [], 'after a week it is no longer new')
  // A partial read (a covered window: the first 100 of 655 rows) must not make the rest "new" later.
  seen = remember(seen, [vid(1)], t0 + 2 * 3600_000)
  assert.equal(seen.has(vid(2)), true, 'missing from one read: remembered')
  seen = remember(seen, [vid(1), vid(2), vid(3)], t0 + 3 * 3600_000)
  assert.deepEqual([...freshSet(seen, t0 + 3 * 3600_000)], [vid(3)], 'back on the next full read: still not new')
  // The memory is capped; the longest-known absent go first, present ones never.
  let big = remember(new Map(), ['a', 'b', 'c'], t0)
  big = remember(big, ['c', 'd'], t0 + 1, 3)
  assert.deepEqual([...big.keys()].sort(), ['b', 'c', 'd'].sort().filter((k) => big.has(k)))
  assert.equal(big.size, 3)
  assert.ok(big.has('c') && big.has('d'), 'present videos stay')

  const fresh = new Set([vid(3)])
  const a = buildChannels(items, graph, { fresh })
  assert.deepEqual(a.channels.slice(0, 3).map((c) => [c.n, c.kind, c.videos.map((x) => x.v)]), [[1, 'all', a.channels[0].videos.map((x) => x.v)], [2, 'fresh', [vid(3)]], [3, 'theme', [vid(1), vid(2), vid(3)]]])
  assert.equal(buildChannels(items, graph, { fresh: new Set() }).channels[1].n, 3, 'nothing new: no channel 2, and 3 stays 3')
  assert.equal(buildChannels(items, graph).stamp, buildChannels(items, graph).stamp, 'the same list, the same stamp')
  assert.notEqual(buildChannels(items.slice(1), graph).stamp, buildChannels(items, graph).stamp, 'one video less, another stamp')
})

test('[vision:tv-like] two presses of OK within the window are a like; one press acts once the window has passed', () => {
  const timers = []
  const fake = { setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t }, clearTimer: (t) => { t.live = false } }
  const got = []
  const tap = createTapper({ windowMs: 350, onSingle: () => got.push('single'), onDouble: () => got.push('double'), ...fake })
  const fire = () => { for (const t of timers.splice(0)) if (t.live) t.fn() }
  tap(); fire()
  assert.deepEqual(got, ['single'], 'one press: the banner, after the window')
  tap(); tap(); fire()
  assert.deepEqual(got, ['single', 'double'], 'two presses: a like, and no banner as well')
  tap(); tap(); tap(); fire()
  assert.deepEqual(got, ['single', 'double', 'double', 'single'], 'a third press starts a new tap')
  assert.equal(timers.length, 0)
})

test('clock prints a running time the way a television does', () => {
  assert.equal(clock(0), '0:00')
  assert.equal(clock(754.9), '12:34')
  assert.equal(clock(3723), '1:02:03')
})

test('[vision:tv-back-and-scrub] ◀ goes back like a music player: early in a video to the one before, later to this one\'s start', () => {
  const ch = buildChannels(items, graph).channels[2]
  const t = 20_000 * DAY + 4_000_000
  const s = scheduleAt(ch, t)
  const { order } = programme(ch, t)
  const prev = scheduleAt(ch, t, { shiftSec: shiftFor(ch, t, { to: 'prev' }) })
  assert.deepEqual([prev.video.v, Math.round(prev.offsetSec)], [order[(s.index - 1 + order.length) % order.length].v, 0], 'prev: the video before, from its first second')
  // A skip by mistake is undone by one ◀ right after it.
  const skip = shiftFor(ch, t, { to: 'next' })
  const undo = scheduleAt(ch, t, { shiftSec: shiftFor(ch, t, { shiftSec: skip, to: 'prev' }) })
  assert.equal(undo.video.v, s.video.v)
  // At midnight the one before is the last of the day's order.
  const day = 20_000 * DAY
  assert.equal(scheduleAt(ch, day, { shiftSec: shiftFor(ch, day, { to: 'prev' }) }).video.v, programme(ch, day).order.at(-1).v)
  assert.equal(backAction(2), 'prev', 'in the first seconds: back to the one before')
  assert.equal(backAction(5), 'prev')
  assert.equal(backAction(40), 'restart', 'later: this one from the start')
})

test('[vision:tv-back-and-scrub] holding ◀ ▶ scrubs, faster the longer it is held, and never leaves the video', () => {
  const at = (heldSec) => scrubStep(100, { dir: 1, heldSec, dtSec: 0.05, durationSec: 3600 }) - 100
  assert.ok(at(0.5) < at(3) && at(3) < at(8), 'it accelerates')
  assert.equal(scrubStep(100, { dir: 1, heldSec: 0, dtSec: 0.01, durationSec: 3600 }), 101, 'every repeat moves at least a second')
  assert.equal(scrubStep(100, { dir: -1, heldSec: 0.5, dtSec: 0.1, durationSec: 3600 }), 98.5)
  assert.equal(scrubStep(1, { dir: -1, heldSec: 9, dtSec: 0.5, durationSec: 600 }), 0, 'not before the start')
  assert.equal(scrubStep(590, { dir: 1, heldSec: 9, dtSec: 0.5, durationSec: 600 }), 598, 'not past the last two seconds')
  assert.equal(scrubStep(100, { dir: 1, heldSec: 9, dtSec: 30, durationSec: 3600 }), 160, 'a long pause between repeats is not a leap')
})

test('[vision:tv-channel-votes] a "passt nicht" takes the video off that theme channel only; a "passt" changes nothing', () => {
  const theme = buildChannels(items, graph).channels.find((c) => c.kind === 'theme')
  const off = theme.videos[0].v
  const votes = new Map([[voteKey(theme.id, off), -1], [voteKey(theme.id, theme.videos[1].v), 1]])
  const built = buildChannels(items, graph, { votes })
  const after = built.channels.find((c) => c.id === theme.id)
  assert.deepEqual(after.videos.map((x) => x.v), theme.videos.slice(1).map((x) => x.v))
  assert.equal(after.n, theme.n, 'the channel keeps its number')
  assert.ok(built.channels[0].videos.some((x) => x.v === off), 'still on channel 1 and everywhere else')
  assert.notEqual(built.stamp, buildChannels(items, graph).stamp, 'the page sees the change')
  // A vote keyed to a creator channel is not a theme vote and is not applied.
  const creator = built.channels.find((c) => c.kind === 'creator')
  const c2 = buildChannels(items, graph, { votes: new Map([[voteKey(creator.id, creator.videos[0].v), -1]]) }).channels.find((c) => c.id === creator.id)
  assert.equal(c2.videos.length, creator.videos.length)
  assert.deepEqual([...VOTABLE], ['theme'])
})