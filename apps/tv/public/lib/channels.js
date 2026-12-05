/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stashling TV: Watch Later as linear television.
 *
 * Pure logic, shared by the server (which builds the channel list from the box's export) and the
 * page (which asks "what is on, right now?"). No DOM, no clock of its own, no Math.random: every
 * function takes `now`.
 *
 * THE IDEA. A channel is a set of videos that belong together, played in a fixed order, in a
 * loop, against the wall clock. You do not start a video — you tune in, and it is already
 * running, as it was on a television in 2010. Zap away and back and it has moved on. The
 * programme is seeded by the day, so today's order is stable and tomorrow's is another.
 *
 * What a channel is made of comes from what the box already knows:
 *   theme    a knowledge-graph community (coherent, with enough videos in it)
 *   creator  one YouTube channel the owner saved several videos from
 *   length   short ones, long ones
 *   all      everything, as channel 1
 * A video may run on several channels, as a film did.
 */

export const TV_VERSION = 1

export const DEFAULTS = {
  minThemeVideos: 3,
  minCreatorVideos: 5,
  maxThemeChannels: 40,
  maxCreatorChannels: 20,
  shortMaxSec: 10 * 60,
  longMinSec: 40 * 60,
}

const DAY_MS = 86_400_000
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/

/** FNV-1a, 32 bit: a seed from a string. */
export function hash32(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** mulberry32: a small deterministic generator, so a programme can be reshuffled per day. */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffled(list, seed) {
  const out = list.slice()
  const r = rng(seed)
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(r() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** The day a programme belongs to (UTC days: the same on the box, the stick and the laptop). */
export const dayOf = (now) => Math.floor(now / DAY_MS)

/**
 * What the page needs of a video, and nothing else: the id to play, what to print in the
 * banner, how long it runs. The rest of the item — sightings, raw, the user zone — stays on the
 * box. `null` for anything that cannot be scheduled (no id, no duration).
 */
export function videoOf(item) {
  if (item?.source !== 'youtube') return null
  const v = String(item.sourceId ?? '')
  const d = Number(item.metrics?.durationSec)
  if (!VIDEO_ID.test(v) || !Number.isFinite(d) || d <= 0) return null
  if (item.liveness?.state === 'gone') return null
  return { v, t: String(item.title ?? ''), d: Math.round(d), c: String(item.byline?.name ?? '') }
}

const titleCase = (s) => String(s).replace(/(^|[\s·])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())

/**
 * @param {object[]} items   the box's export (any sources; only YouTube is used)
 * @param {object|null} graph  the graph sidecar or its slim view (communities with members)
 * @param {{fresh?: Set<string>, votes?: Map<string, number>}} options  `fresh`: the videos for
 *        channel 2; `votes`: voteKey -> 1 | -1, a -1 takes the video off that theme channel
 * @returns {{version:number, channels:object[], videos:number}}
 */
export function buildChannels(items, graph = null, options = {}) {
  const o = { ...DEFAULTS, ...options }
  const byId = new Map()
  for (const it of items ?? []) {
    const vid = videoOf(it)
    if (vid && !byId.has(it.id)) byId.set(it.id, vid)
  }
  const all = [...byId.values()]
  const channels = []
  const add = (kind, key, name, videos) => {
    const seen = new Set()
    const list = videos.filter((x) => x && !seen.has(x.v) && seen.add(x.v))
    if (list.length) channels.push({ id: `${kind}:${key}`, kind, name, videos: list })
  }

  add('all', 'all', 'Alles', all)
  // Channel 2 is reserved for what arrived lately, so the numbers after it do not move when it
  // appears or empties. Who decides "lately" is the caller (the server remembers first sightings).
  if (o.fresh) add('fresh', 'new', 'Neu in Watch Later', all.filter((x) => o.fresh.has(x.v)))

  const themes = (graph?.communities ?? [])
    .filter((c) => c.coherent !== false && c.label)
    .map((c) => ({ c, vids: (c.members ?? []).map((m) => byId.get(m)).filter(Boolean) }))
    .filter((x) => x.vids.length >= o.minThemeVideos)
    .sort((a, b) => b.vids.length - a.vids.length || String(a.c.label).localeCompare(String(b.c.label)))
    .slice(0, o.maxThemeChannels)
  // A video voted off a theme channel ("passt nicht") is not on it any more; it stays everywhere else.
  const off = (key, v) => o.votes?.get(voteKey(`theme:${key}`, v)) === -1
  for (const { c, vids } of themes) {
    const key = String(c.id ?? c.label)
    add('theme', key, titleCase(c.label), vids.filter((x) => !off(key, x.v)))
  }

  const byCreator = new Map()
  for (const vid of all) {
    if (!vid.c) continue
    if (!byCreator.has(vid.c)) byCreator.set(vid.c, [])
    byCreator.get(vid.c).push(vid)
  }
  const creators = [...byCreator.entries()]
    .filter(([, list]) => list.length >= o.minCreatorVideos)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, o.maxCreatorChannels)
  for (const [name, list] of creators) add('creator', name, name, list)

  add('length', 'short', 'Kurz & knapp', all.filter((x) => x.d <= o.shortMaxSec))
  add('length', 'long', 'Lange Abende', all.filter((x) => x.d >= o.longMinSec))

  let n = 0
  for (const ch of channels) {
    if (ch.kind === 'all') ch.n = 1
    else if (ch.kind === 'fresh') ch.n = 2
    else { n = Math.max(n, 2) + 1; ch.n = n }
  }
  return { version: TV_VERSION, videos: all.length, channels, stamp: stampOf(channels) }
}

/** Changes whenever any channel's line-up changes: the page polls for it. */
export function stampOf(channels) {
  return hash32((channels ?? []).map((c) => `${c.id}:${c.videos.map((x) => x.v).join(',')}`).join('|')).toString(36)
}

/** Which videos are new, from a memory of first sightings (video id -> ms; 0 = there from the start). */
export const FRESH_DAYS = 7
export function freshSet(seen, now, days = FRESH_DAYS) {
  const out = new Set()
  for (const [v, at] of seen) if (at > 0 && now - at <= days * DAY_MS) out.add(v)
  return out
}

/**
 * Update the memory of first sightings with the videos of one build. On the very first build
 * (an empty memory) everything counts as there from the start — otherwise switching the TV on
 * would call the whole list "new".
 *
 * A video missing from one build is NOT forgotten: a partial read (a covered window gives
 * YouTube's first 100 rows) would otherwise make everything after it "new" on the next full read
 * — measured on 2026-11-14, 555 of 655. So a video that left and comes back is not new either.
 * The memory is capped at `cap` entries; the longest-known absent ones go first.
 * @returns {Map<string, number>} the new memory
 */
export function remember(seen, videoIds, now, cap = 5000) {
  const first = seen.size === 0
  const present = new Set(videoIds)
  const next = new Map(seen)
  for (const v of present) if (!next.has(v)) next.set(v, first ? 0 : now)
  if (next.size > cap) {
    const absent = [...next].filter(([v]) => !present.has(v)).sort((a, b) => a[1] - b[1])
    for (const [v] of absent.slice(0, next.size - cap)) next.delete(v)
  }
  return next
}

/**
 * Two presses of OK within `windowMs` are one "double tap"; one press is acted on once the
 * window has passed. Timers are injected, so a test needs no clock.
 */
export function createTapper({ windowMs = 350, onSingle, onDouble, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let pending = null
  return function tap() {
    if (pending) {
      clearTimer(pending)
      pending = null
      onDouble()
      return
    }
    pending = setTimer(() => { pending = null; onSingle() }, windowMs)
  }
}

/**
 * Today's programme of a channel: its videos in the day's order, minus the ones that turned out
 * not to play (`blocked`: embedding disabled, removed). Cumulative start times make "what is on
 * at second t" a lookup.
 */
export function programme(channel, now, blocked = null) {
  const list = (channel?.videos ?? []).filter((x) => !blocked?.has(x.v))
  const order = shuffled(list, hash32(`${channel?.id}|${dayOf(now)}`))
  const starts = []
  let total = 0
  for (const x of order) { starts.push(total); total += x.d }
  return { order, starts, total }
}

/**
 * What is on, right now.
 *
 * @param {number} shiftSec  how far this viewer moved the channel's clock (skip, restart); 0 is
 *                           the channel as broadcast
 * @returns {null | {index, video, offsetSec, remainingSec, next, total}}
 */
export function scheduleAt(channel, now, { shiftSec = 0, blocked = null } = {}) {
  const p = programme(channel, now, blocked)
  if (!p.order.length || p.total <= 0) return null
  const sinceMidnight = (now - dayOf(now) * DAY_MS) / 1000
  const t = (((sinceMidnight + shiftSec) % p.total) + p.total) % p.total
  // The last video whose start is <= t. Linear is fine up to a few thousand videos.
  let index = 0
  for (let i = 0; i < p.starts.length; i += 1) { if (p.starts[i] <= t) index = i; else break }
  const video = p.order[index]
  const offsetSec = t - p.starts[index]
  return {
    index,
    video,
    offsetSec,
    remainingSec: video.d - offsetSec,
    next: p.order[(index + 1) % p.order.length],
    total: p.total,
  }
}

/**
 * The clock shift that puts the video after the current one at its first second — "skip" — or
 * the current one back at its start (`restart`). Linear television has neither, but a remote
 * with a right key does, and afterwards the channel runs on as if it had always been so.
 */
export function shiftFor(channel, now, { shiftSec = 0, blocked = null, to = 'next' } = {}) {
  const s = scheduleAt(channel, now, { shiftSec, blocked })
  if (!s) return shiftSec
  if (to === 'restart') return shiftSec - s.offsetSec
  if (to === 'prev') {
    // The video before this one, at its first second (the last of the day's order before the first).
    const { order } = programme(channel, now, blocked)
    return shiftSec - s.offsetSec - order[(s.index - 1 + order.length) % order.length].d
  }
  return shiftSec + s.remainingSec
}

/**
 * ◀ as on a music player: in the first seconds of a video it goes to the one before, later it
 * starts this one again. So one press restarts, a second press soon after goes back further —
 * and a video skipped by mistake is one press away.
 */
export const BACK_RESTART_SEC = 5
export const backAction = (positionSec) => (positionSec > BACK_RESTART_SEC ? 'restart' : 'prev')

/**
 * Holding ◀ or ▶ scrubs, faster the longer it is held: seconds of video per second held.
 * Returns the new target, kept inside the video (never past its last two seconds, never before 0).
 */
export function scrubStep(target, { dir, heldSec, dtSec, durationSec }) {
  const rate = heldSec < 2 ? 15 : heldSec < 5 ? 45 : 120
  const next = target + dir * Math.max(1, rate * Math.min(dtSec, 0.5))
  return Math.max(0, Math.min(Math.max(0, durationSec - 2), next))
}

/**
 * Channel votes, the feedback that teaches the grouping. In the guide, ◀ says "this video does
 * not belong on this channel", ▶ "it does". Only theme channels are voted on: a creator's or a
 * length channel is a fact, a theme is the graph's guess. Key: `${channelId}|${videoId}`.
 */
export const VOTABLE = new Set(['theme'])
export const voteKey = (channelId, v) => `${channelId}|${v}`

/** Channel up/down, wrapping: after the last comes the first. */
export function neighbour(count, index, dir) {
  if (!count) return 0
  return (((index + dir) % count) + count) % count
}

/**
 * Which channels to keep a cued player for, nearest first: the direction last zapped in before
 * the other. `ahead` 0 means none (a small stick), 1 means one each way.
 */
export function preloadPlan(count, index, { ahead = 1, lastDir = 1 } = {}) {
  const out = []
  if (count <= 1 || ahead <= 0) return out
  for (let k = 1; k <= ahead; k += 1) {
    for (const dir of [lastDir, -lastDir]) {
      const i = neighbour(count, index, dir * k)
      if (i !== index && !out.includes(i)) out.push(i)
    }
  }
  return out
}

/** "1:02:03" / "12:34" */
export function clock(sec) {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`
}
