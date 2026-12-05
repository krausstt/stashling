/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stashling TV, the page: tune in, zap, see what is on.
 *
 * The schedule is lib/channels.js (pure). This file is the set: players, the banner, the guide,
 * the remote.
 *
 * PLAYERS. One YouTube embed per channel that is on or about to be: the channel being watched
 * plays; its neighbours are CUED — player loaded, video and position set, not playing — so a zap
 * is "show that frame and press play", not "load a player". No player plays hidden.
 *
 * The embed is driven by postMessage, the protocol YouTube's own iframe_api script speaks, so
 * the page loads no remote script and the CSP stays `script-src 'self'`.
 *
 * THE REMOTE. Keys arrive as keyboard events (a browser, a keyboard) or through
 * `window.stashlingKey(name)`, which the Fire TV wrapper calls: a WebView does not hand a
 * D-pad to the page reliably, so the wrapper does not leave it to chance.
 */

import { scheduleAt, shiftFor, neighbour, preloadPlan, clock, createTapper, backAction, scrubStep, VOTABLE, voteKey } from './lib/channels.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const store = {
  get(k) { try { return localStorage.getItem(k) } catch { return null } },
  set(k, v) { try { localStorage.setItem(k, v) } catch { /* a convenience only */ } },
}

// youtube-nocookie by default: no YouTube cookies, so no history written from the television.
// ?yt=cookie uses www.youtube.com, where a signed-in browser's own settings apply.
const YT = params.get('yt') === 'cookie' ? 'https://www.youtube.com' : 'https://www.youtube-nocookie.com'
const STICK = /\bAFT|Fire TV|Silk\b/i.test(navigator.userAgent)
// How many embeds may exist at once. A stick has little memory: the channel and one prediction.
const MAX_PLAYERS = Math.max(1, Math.min(5, Number(params.get('players')) || (STICK ? 2 : 3)))
const BANNER_MS = 5000
// How often the page asks whether Watch Later changed. The server answers from memory unless the
// file changed, so this is cheap; the list itself changes only as often as it is collected.
const POLL_MS = Math.max(15_000, Number(params.get('poll')) * 1000 || 60_000)
// Subtitles off: some uploads switch captions on by default (seen on the stick in a language
// nobody asked for). The player's language follows the page; ?cc=1 keeps captions, ?hl=en sets it.
const CAPTIONS = params.get('cc') === '1'
const LANG = /^[a-z]{2}$/.test(params.get('hl') ?? '') ? params.get('hl') : (navigator.language || 'de').slice(0, 2).toLowerCase()
// ff / rw: one press moves this far.
const SEEK_SEC = 30

const S = {
  stamp: null,
  onAir: null,             // the video the player on screen is actually showing
  liked: new Set(),        // video ids liked from this television
  channels: [],
  cur: 0,
  lastDir: 1,
  on: false,
  shift: new Map(),        // channel id -> seconds this viewer moved its clock
  blocked: new Set(),      // video ids that would not play
  players: new Map(),      // channel index -> Player
  guide: false,
  guideSel: 0,
  digits: '',
  pausedAt: 0,
  scrub: null,             // while ◀/▶ is held: {dir, from, last, target, v, d}
  undo: null,              // the last skip, to take back: {channel, shift, at, title}
  votes: new Map(),        // voteKey -> 1 | -1, as the server has them
  timers: {},
}

const now = () => Date.now()
const chan = (i = S.cur) => S.channels[i]
const sched = (i = S.cur, t = now()) => scheduleAt(chan(i), t, { shiftSec: S.shift.get(chan(i)?.id) ?? 0, blocked: S.blocked })

// ── one embedded player ─────────────────────────────────────────────────────────────────────

let seq = 0
/** Only ever a YouTube video id goes into a URL: eleven characters of its alphabet, or nothing. */
const safeId = (v) => (/^[A-Za-z0-9_-]{11}$/.test(String(v)) ? String(v) : '')

class Player {
  constructor(video, startSec, autoplay) {
    this.id = `p${++seq}`
    this.video = video.v
    this.state = -1
    this.time = 0
    this.ready = false
    this.queue = []
    this.el = document.createElement('iframe')
    this.el.allow = 'autoplay; encrypted-media'
    this.el.referrerPolicy = 'strict-origin-when-cross-origin'
    this.el.title = 'YouTube'
    this.el.tabIndex = -1
    const q = new URLSearchParams({
      enablejsapi: '1', playsinline: '1', controls: '0', rel: '0', fs: '0', disablekb: '1', iv_load_policy: '3',
      start: String(Math.max(0, Math.floor(startSec))), autoplay: autoplay ? '1' : '0', origin: location.origin,
      hl: LANG, cc_lang_pref: LANG, cc_load_policy: CAPTIONS ? '1' : '0',
    })
    this.el.src = `${YT}/embed/${safeId(video.v)}?${q}`
    // The player only reports to a parent that said it is listening; say so until it answers.
    this.el.addEventListener('load', () => {
      let tries = 0
      this.hello = setInterval(() => {
        if (this.ready || ++tries > 40) return clearInterval(this.hello)
        this.post({ event: 'listening' })
      }, 250)
    })
    $('players').append(this.el)
  }

  post(msg) {
    try { this.el.contentWindow?.postMessage(JSON.stringify({ ...msg, id: this.id, channel: 'widget' }), YT) } catch { /* not loaded yet */ }
  }

  cmd(func, ...args) {
    if (!this.ready) { this.queue.push([func, args]); return }
    this.post({ event: 'command', func, args })
  }

  /** A message from this player's frame. */
  hear(data) {
    if (data.event === 'onReady' || data.event === 'initialDelivery') {
      if (!this.ready) {
        this.ready = true
        for (const [f, a] of this.queue.splice(0)) this.post({ event: 'command', func: f, args: a })
      }
    }
    const info = data.info
    if (info && typeof info === 'object') {
      if (typeof info.playerState === 'number') this.setState(info.playerState)
      if (typeof info.currentTime === 'number') this.time = info.currentTime
    }
    if (data.event === 'onStateChange' && typeof info === 'number') this.setState(info)
    if (data.event === 'onError') onPlayerError(this, Number(info))
  }

  setState(s) {
    if (s === this.state) return
    this.state = s
    // cc_load_policy=0 does not stop captions an upload switches on itself; unloading the
    // captions module does. It comes back with every video, so on every start of play.
    if (s === 1 && !CAPTIONS) { this.cmd('unloadModule', 'captions'); this.cmd('unloadModule', 'cc') }
    onPlayerState(this, s)
  }

  load(video, startSec, play) {
    this.video = video.v
    this.time = startSec
    this.state = -1
    this.cmd(play ? 'loadVideoById' : 'cueVideoById', { videoId: video.v, startSeconds: Math.max(0, Math.floor(startSec)) })
  }

  destroy() {
    clearInterval(this.hello)
    this.el.remove()
  }
}

window.addEventListener('message', (e) => {
  if (e.origin !== YT) return
  let data
  try { data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data } catch { return }
  if (!data || typeof data !== 'object') return
  for (const p of S.players.values()) {
    if (p.el.contentWindow === e.source) { p.hear(data); return }
  }
})

// ── tuning ──────────────────────────────────────────────────────────────────────────────────

function still(video) {
  $('still').style.backgroundImage = video && safeId(video.v) ? `url("https://i.ytimg.com/vi/${safeId(video.v)}/hqdefault.jpg")` : ''
}

/** Put channel `index` on screen, at whatever it is showing right now. */
function tune(index, dir = 0) {
  if (!S.channels.length) return
  if (dir) S.lastDir = dir
  S.cur = index
  S.pausedAt = 0
  store.set('stashling.tv.channel', chan().id)
  const s = sched()
  if (!s) { toast(`${chan().name}: kein Programm`); return }

  snow()
  still(s.video)
  S.onAir = s.video
  let p = S.players.get(index)
  if (!p) {
    p = new Player(s.video, s.offsetSec, true)
    S.players.set(index, p)
  } else if (p.video === s.video.v) {
    // Cued a moment ago: move to where the programme is NOW, then play.
    p.cmd('seekTo', Math.floor(s.offsetSec), true)
    p.cmd('playVideo')
  } else {
    p.load(s.video, s.offsetSec, true)
  }
  p.cmd('unMute')
  for (const [i, other] of S.players) {
    other.el.classList.toggle('on', i === index)
    if (i !== index && (other.state === 1 || other.state === 3)) other.cmd('pauseVideo')
  }
  preload()
  banner()
}

/** Keep a cued player for the channels a zap is likely to land on; drop the others. */
function preload() {
  const want = preloadPlan(S.channels.length, S.cur, { ahead: 1, lastDir: S.lastDir }).slice(0, MAX_PLAYERS - 1)
  for (const [i, p] of S.players) {
    if (i !== S.cur && !want.includes(i)) { p.destroy(); S.players.delete(i) }
  }
  for (const i of want) {
    const s = sched(i)
    if (!s) continue
    const p = S.players.get(i)
    if (!p) S.players.set(i, new Player(s.video, s.offsetSec, false))
    else if (p.video !== s.video.v) p.load(s.video, s.offsetSec, false)
  }
}

function zap(dir) {
  if (!S.on) return
  tune(neighbour(S.channels.length, S.cur, dir), dir)
}

/** Move this channel's clock: on to the next video, back to the one before, or to the start of this one. */
function jump(to) {
  const c = chan()
  const before = S.shift.get(c.id) ?? 0
  // A skip can be taken back: ◀ soon after returns to the very second it left (see back()).
  S.undo = to === 'next' ? { channel: c.id, shift: before, at: now(), title: S.onAir?.t ?? '' } : null
  S.shift.set(c.id, shiftFor(c, now(), { shiftSec: before, blocked: S.blocked, to }))
  tune(S.cur)
  if (to === 'prev') toast('◀ Voriges Video')
}

/** Where the video on screen is: the player's own second when it has one, else the clock's. */
function position() {
  const p = S.players.get(S.cur)
  const s = sched()
  if (p && s && p.video === s.video.v && p.time > 0) return p.time
  return s ? s.offsetSec : 0
}

/**
 * ◀ pressed. Right after a skip (within UNDO_MS): back to where the skipped video was, to the
 * second — the clock runs on, so it is as if the skip never happened. Otherwise like a music
 * player: in the first seconds the video before, later this one from its start.
 */
const UNDO_MS = 20_000
function back() {
  const c = chan()
  const u = S.undo
  S.undo = null
  if (u && u.channel === c.id && now() - u.at < UNDO_MS) {
    S.shift.set(c.id, u.shift)
    tune(S.cur)
    toast(`◀ Zurück zu „${u.title}“`)
    return
  }
  jump(backAction(position()))
}

/** Put the video on screen at `sec` by moving the channel's clock; no static, the same player. */
function seekTo(sec) {
  const c = chan()
  const s = sched()
  const p = S.players.get(S.cur)
  if (!c || !s) return
  const target = Math.max(0, Math.min(s.video.d - 2, sec))
  S.shift.set(c.id, (S.shift.get(c.id) ?? 0) + (target - s.offsetSec))
  if (p && p.video === s.video.v) { p.time = target; p.cmd('seekTo', Math.floor(target), true); if (!S.pausedAt) p.cmd('playVideo') } else tune(S.cur)
  banner()
}

/** ◀/▶ held (the wrapper's key repeat, or a keyboard's): the banner shows where it will land. */
function scrub(dir) {
  const s = sched()
  if (!s) return
  const t = performance.now()
  if (!S.scrub || S.scrub.v !== s.video.v || S.scrub.dir !== dir) {
    S.scrub = { dir, from: t, last: t - 100, target: position(), v: s.video.v, d: s.video.d }
  }
  const sc = S.scrub
  sc.target = scrubStep(sc.target, { dir, heldSec: (t - sc.from) / 1000, dtSec: (t - sc.last) / 1000, durationSec: sc.d })
  sc.last = t
  banner(true, true)
  // A lost key-up (focus moved away) must not leave the banner stuck: land after a quiet second.
  clearTimeout(S.timers.scrub)
  S.timers.scrub = setTimeout(scrubEnd, 1200)
}

function scrubEnd() {
  clearTimeout(S.timers.scrub)
  const sc = S.scrub
  S.scrub = null
  if (sc && sched()?.video.v === sc.v) seekTo(sc.target)
  else banner()
}

function onPlayerState(p, state) {
  if (p !== S.players.get(S.cur)) return
  if (state === 1) { $('still').style.backgroundImage = ''; banner(false) }
  if (state === 0) ended(p)
}

/**
 * The video on screen finished. The clock and the player rarely agree to the second (an advert
 * before the video, a rounded duration), so the programme is re-aligned to the player: the next
 * video starts at its first second, and the channel runs on from there.
 */
function ended(p) {
  const c = chan()
  const base = S.shift.get(c.id) ?? 0
  const s = sched()
  if (!s) return
  if (s.video.v === p.video) S.shift.set(c.id, shiftFor(c, now(), { shiftSec: base, blocked: S.blocked, to: 'next' }))
  else if (s.offsetSec < 180) S.shift.set(c.id, base - s.offsetSec)
  tune(S.cur)
}

const UNPLAYABLE = new Set([2, 5, 100, 101, 150])

function onPlayerError(p, code) {
  if (code === 153) { toast('YouTube verweigert die Einbettung (Fehler 153): die Seite muss über http(s) geladen sein.'); return }
  if (!UNPLAYABLE.has(code)) return
  // Removed, private, or its owner forbids embedding: not on this television. Skip it for good.
  S.blocked.add(p.video)
  store.set('stashling.tv.blocked', JSON.stringify([...S.blocked].slice(-500)))
  const i = [...S.players].find(([, q]) => q === p)?.[0]
  if (i === S.cur) { toast('Dieses Video lässt sich nicht einbetten — weiter im Programm.'); tune(S.cur) } else preload()
}

function pause() {
  const p = S.players.get(S.cur)
  if (!p) return
  if (S.pausedAt) {
    // The channel waited for you: resume where you stopped, by moving its clock back.
    const c = chan()
    S.shift.set(c.id, (S.shift.get(c.id) ?? 0) - (now() - S.pausedAt) / 1000)
    S.pausedAt = 0
    p.cmd('playVideo')
    banner()
  } else {
    S.pausedAt = now()
    p.cmd('pauseVideo')
    banner(true, true)
  }
}

// ── on-screen display ───────────────────────────────────────────────────────────────────────

const hhmm = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })

function paintBanner() {
  const c = chan()
  const s = sched(S.cur, S.pausedAt || now())
  if (!c || !s) return
  const p = S.players.get(S.cur)
  // After Watch Later changed, the programme moved on but the video on screen plays to its end:
  // the banner describes what is on screen.
  const shown = p && S.onAir && p.video === S.onAir.v ? S.onAir : s.video
  // The player knows where it really is (an advert may have delayed it); the clock is the fallback.
  const scrubbing = S.scrub && S.scrub.v === shown.v
  const at = scrubbing ? S.scrub.target : p && p.video === shown.v && p.time > 0 ? Math.min(p.time, shown.d) : s.offsetSec
  $('b-n').textContent = String(c.n).padStart(2, '0')
  $('b-name').textContent = c.name
  $('b-clock').textContent = hhmm(now())
  $('b-title').textContent = `${S.liked.has(shown.v) ? '♥ ' : ''}${shown.t || '(ohne Titel)'}`
  $('b-creator').textContent = shown.c
  $('b-time').textContent = `${scrubbing ? (S.scrub.dir < 0 ? '⏪ ' : '⏩ ') : S.pausedAt ? 'Pause · ' : ''}${clock(at)} / ${clock(shown.d)}`
  $('b-fill').style.width = `${Math.min(100, (100 * at) / shown.d).toFixed(1)}%`
  $('b-next').textContent = s.next && s.next.v !== shown.v ? `Danach: ${s.next.t}` : ''
}

function banner(show = true, sticky = false) {
  clearTimeout(S.timers.banner)
  if (!show) { S.timers.banner = setTimeout(() => { $('banner').hidden = true }, BANNER_MS); return }
  paintBanner()
  $('banner').hidden = false
  if (!sticky) S.timers.banner = setTimeout(() => { $('banner').hidden = true }, BANNER_MS)
}

function toast(text) {
  clearTimeout(S.timers.toast)
  $('toast').textContent = text
  $('toast').hidden = false
  S.timers.toast = setTimeout(() => { $('toast').hidden = true }, 4500)
}

/** A quarter second of static between channels, as an aerial gave you. Off for reduced motion. */
function snow() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const cv = $('snow')
  const ctx = cv.getContext('2d')
  cv.width = 160; cv.height = 90
  cv.classList.add('on')
  const until = performance.now() + 220
  const frame = () => {
    const img = ctx.createImageData(cv.width, cv.height)
    for (let i = 0; i < img.data.length; i += 4) {
      const v = (Math.random() * 255) | 0
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v
      img.data[i + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    if (performance.now() < until) requestAnimationFrame(frame)
    else cv.classList.remove('on')
  }
  frame()
  // A page in the background gets no animation frames; never leave the static on.
  setTimeout(() => cv.classList.remove('on'), 400)
}

// ── likes ───────────────────────────────────────────────────────────────────────────────────

/** Double-tap OK: like (or unlike) what is on screen. Kept by the server in likes.jsonl. */
async function like() {
  const v = S.onAir?.v ?? sched()?.video.v
  if (!v) return
  const want = !S.liked.has(v)
  heart(want)
  try {
    const res = await fetch('api/like', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v, liked: want }) })
    // A plain file server (the static copy on a Pi) answers a POST with 501 or 405.
    if (res.status === 405 || res.status === 501) throw new Error('static')
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`)
    const r = await res.json()
    if (r.liked) S.liked.add(v); else S.liked.delete(v)
    toast(r.liked ? '♥ Gefällt mir — in Stashling gemerkt' : 'Gefällt mir zurückgenommen')
  } catch (err) {
    heart(null)
    toast(err.message === 'static'
      ? 'Gefällt mir braucht den Stashling-TV-Server — eine statische Kopie nimmt nichts an.'
      : `Gefällt mir ging nicht: ${err.message}`)
  }
  if (!$('banner').hidden) paintBanner()
}

function heart(on) {
  const el = $('heart')
  el.classList.remove('pop', 'off')
  if (on === null) { el.hidden = true; return }
  void el.offsetWidth                      // restart the animation
  el.textContent = on ? '♥' : '♡'
  el.classList.add(on ? 'pop' : 'off')
  el.hidden = false
  clearTimeout(S.timers.heart)
  S.timers.heart = setTimeout(() => { el.hidden = true }, 1200)
}

// How quickly the second OK must follow. 350 ms suits a thumb; ?tap=500 for a slow remote.
const TAP_MS = Math.min(1000, Math.max(150, Number(params.get('tap')) || 350))
const okTap = createTapper({
  windowMs: TAP_MS,
  onDouble: like,
  onSingle: () => {
    if ($('banner').hidden) banner()
    else { clearTimeout(S.timers.banner); $('banner').hidden = true }
  },
})

// ── following Watch Later ───────────────────────────────────────────────────────────────────

/**
 * The channel list changed on the server (Watch Later was collected again). Swap it in without
 * touching the picture: the video on screen plays to its end, the players keep their channels
 * (by id — numbers may shift), and only cued neighbours that now show something else reload.
 */
function swapChannels(data) {
  const next = (data.channels ?? []).filter((c) => c.videos?.length)
  if (!next.length) return
  const before = new Set(S.channels.flatMap((c) => c.videos.map((x) => x.v)))
  const after = new Set(next.flatMap((c) => c.videos.map((x) => x.v)))
  const added = [...after].filter((v) => !before.has(v)).length
  const removed = [...before].filter((v) => !after.has(v)).length
  const indexOf = new Map(next.map((c, i) => [c.id, i]))
  const curId = chan()?.id
  const players = new Map()
  for (const [i, p] of S.players) {
    const j = indexOf.get(S.channels[i]?.id)
    if (j === undefined) p.destroy(); else players.set(j, p)
  }
  S.channels = next
  S.players = players
  S.stamp = data.stamp
  if (!S.on) return
  const j = indexOf.get(curId)
  if (j === undefined) {
    toast(`Den Sender gibt es nicht mehr — weiter auf ${chan(Math.min(S.cur, next.length - 1)).name}`)
    tune(Math.min(S.cur, next.length - 1))
    return
  }
  S.cur = j
  preload()
  if (added || removed) {
    toast([added && `${added} ${added === 1 ? 'neues Video' : 'neue Videos'}`, removed && `${removed} weg`].filter(Boolean).join(' · ') + ' in Watch Later')
  }
  if (S.guide) paintGuide()
}

async function poll() {
  try {
    const res = await fetch('data/channels.json', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    if (data.stamp && data.stamp !== S.stamp) swapChannels(data)
  } catch { /* the server restarts, the network blinks: next time */ }
}

// ── the guide ───────────────────────────────────────────────────────────────────────────────

function paintGuide() {
  $('g-clock').textContent = hhmm(now())
  const rows = S.channels.map((c, i) => {
    const s = sched(i)
    const li = document.createElement('li')
    if (i === S.guideSel) li.className = 'sel'
    if (i === S.cur) li.classList.add('cur')
    const cell = (cls, text) => { const el = document.createElement('span'); el.className = cls; el.textContent = text; return el }
    // Theme channels: this video's vote, else how the channel's votes stand (✓ fits, ✗ voted off).
    let mark = ''; let cls = 'gvote'
    if (VOTABLE.has(c.kind) && s) {
      const mine = S.votes.get(voteKey(c.id, s.video.v))
      if (mine) { mark = mine > 0 ? '✓ passt' : '✗ passt nicht'; cls += mine > 0 ? ' up' : ' down' } else {
        let up = 0; let down = 0
        for (const [k, val] of S.votes) if (k.startsWith(`${c.id}|`)) { if (val > 0) up += 1; else down += 1 }
        mark = up || down ? `✓${up} ✗${down}` : ''
      }
    }
    li.append(cell('gn', String(c.n).padStart(2, '0')), cell('gname', c.name),
      cell('gnow', s ? s.video.t : '—'), cell('gleft', s ? `noch ${clock(s.remainingSec)}` : ''), cell(cls, mark))
    return li
  })
  $('g-list').replaceChildren(...rows)
  $('g-list').children[S.guideSel]?.scrollIntoView({ block: 'nearest' })
}

/**
 * In the guide, ◀ / ▶ on a theme channel: does the video it is showing belong there? The answer
 * is kept by the server (votes.jsonl); "passt nicht" takes it off that channel at the next build,
 * which the page picks up at once. The same key again takes the vote back.
 */
async function vote(value) {
  const c = chan(S.guideSel)
  const s = sched(S.guideSel)
  if (!c || !s) return
  if (!VOTABLE.has(c.kind)) { toast('Bewerten lassen sich die Themen-Sender: Ersteller und Länge sind keine Vermutung.'); return }
  const k = voteKey(c.id, s.video.v)
  const want = S.votes.get(k) === value ? 0 : value
  try {
    const res = await fetch('api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: c.id, v: s.video.v, vote: want }) })
    if (res.status === 405 || res.status === 501) throw new Error('static')
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`)
    if (want) S.votes.set(k, want); else S.votes.delete(k)
    toast(want > 0 ? `✓ „${s.video.t}“ passt zu ${c.name}` : want < 0 ? `✗ „${s.video.t}“ fliegt aus ${c.name}` : 'Bewertung zurückgenommen')
    paintGuide()
    if (want < 0) poll()
  } catch (err) {
    toast(err.message === 'static' ? 'Bewerten braucht den Stashling-TV-Server.' : `Bewerten ging nicht: ${err.message}`)
  }
}

function guide(open) {
  S.guide = open
  $('guide').hidden = !open
  if (open) { S.guideSel = S.cur; paintGuide() }
}

// ── the remote ──────────────────────────────────────────────────────────────────────────────

function digit(d) {
  S.digits = (S.digits + d).slice(-3)
  $('number').textContent = S.digits
  $('number').hidden = false
  clearTimeout(S.timers.digits)
  S.timers.digits = setTimeout(() => {
    const n = Number(S.digits)
    S.digits = ''
    $('number').hidden = true
    const i = S.channels.findIndex((c) => c.n === n)
    if (i >= 0) { guide(false); tune(i) } else toast(`Kein Sender ${n}`)
  }, 1300)
}

/** One remote key, by name. Returns false when the key meant nothing here (the wrapper may exit). */
function key(name) {
  if (!S.on) { if (name === 'back') return false; power(); return true }
  if (/^digit\d$/.test(name)) { digit(name.slice(5)); return true }
  if (S.guide) {
    if (name === 'up' || name === 'down') { S.guideSel = neighbour(S.channels.length, S.guideSel, name === 'down' ? 1 : -1); paintGuide() }
    else if (name === 'ok') { guide(false); tune(S.guideSel) }
    else if (name === 'left') vote(-1)
    else if (name === 'right') vote(1)
    else if (name === 'back' || name === 'menu') guide(false)
    return true
  }
  switch (name) {
    case 'up': zap(1); break
    case 'down': zap(-1); break
    case 'right': jump('next'); break
    case 'left': back(); break
    case 'ff': seekTo(position() + SEEK_SEC); break
    case 'rw': seekTo(position() - SEEK_SEC); break
    // Held: the wrapper (or a keyboard's repeat) sends scrub-<key> while held, then scrub-end.
    case 'scrub-right': case 'scrub-ff': scrub(1); break
    case 'scrub-left': case 'scrub-rw': scrub(-1); break
    case 'scrub-end': scrubEnd(); break
    case 'ok': okTap(); break
    case 'like': like(); break
    case 'playpause': pause(); break
    case 'menu': guide(true); break
    case 'back': return false
    case 'reach':
      // Let the pointer through to the player for a moment (a "skip" button, a consent box).
      document.body.classList.add('reach')
      toast('Maus erreicht jetzt den Player (10 s).')
      setTimeout(() => document.body.classList.remove('reach'), 10_000)
      break
    default: return false
  }
  return true
}
window.stashlingKey = key
/** For looking at a running set from the console or a test browser: what is on, per player. */
window.stashlingTv = () => ({
  on: S.on, channel: chan()?.n, channels: S.channels.length, maxPlayers: MAX_PLAYERS, stamp: S.stamp, liked: S.liked.size,
  onAir: S.onAir?.v ?? null, videos: new Set(S.channels.flatMap((c) => c.videos.map((x) => x.v))).size,
  players: [...S.players].map(([i, p]) => ({ channel: S.channels[i].n, current: i === S.cur, ready: p.ready, state: p.state, time: Math.round(p.time), video: p.video })),
  likedIds: [...S.liked], scheduled: sched()?.video.v ?? null,
  blocked: S.blocked.size,
})

const KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', PageUp: 'up', PageDown: 'down',
  ChannelUp: 'up', ChannelDown: 'down', Enter: 'ok', ' ': 'playpause', MediaPlayPause: 'playpause',
  MediaFastForward: 'ff', MediaTrackNext: 'ff', MediaRewind: 'rw', MediaTrackPrevious: 'rw',
  g: 'menu', G: 'menu', ContextMenu: 'menu', Escape: 'back', Backspace: 'back', BrowserBack: 'back', GoBack: 'back',
  a: 'reach', A: 'reach', l: 'like', L: 'like',
}
// ◀ ▶ (and ff/rw) act when let go, so that holding them can mean something else: scrubbing.
const HOLDABLE = new Set(['left', 'right', 'ff', 'rw'])
let held = null                            // {name, scrubbed}
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return
  const name = /^\d$/.test(e.key) ? `digit${e.key}` : KEYS[e.key]
  if (!name) return
  if (HOLDABLE.has(name) && S.on && !S.guide) {
    e.preventDefault()
    if (!e.repeat) held = { name, scrubbed: false }
    else if (held?.name === name) { held.scrubbed = true; key(`scrub-${name}`) }
    return
  }
  // An unhandled Back is left to the browser.
  if (key(name) || name !== 'back') e.preventDefault()
})
document.addEventListener('keyup', (e) => {
  const name = KEYS[e.key]
  if (!held || name !== held.name) return
  const h = held
  held = null
  key(h.scrubbed ? 'scrub-end' : h.name)
})
$('glass').addEventListener('click', () => key('ok'))
$('off').addEventListener('click', () => key('ok'))

// ── power ───────────────────────────────────────────────────────────────────────────────────

function power() {
  if (S.on || !S.channels.length) return
  S.on = true
  $('off').hidden = true
  const want = params.get('ch') ? S.channels.findIndex((c) => c.n === Number(params.get('ch'))) : S.channels.findIndex((c) => c.id === store.get('stashling.tv.channel'))
  tune(want >= 0 ? want : 0)
  // Once a second: the banner's clock; and a player that stopped without saying so.
  setInterval(() => {
    if (!$('banner').hidden) paintBanner()
    if (S.guide) paintGuide()
    const p = S.players.get(S.cur)
    if (!p || S.pausedAt) return
    if (p.state === 0) { ended(p); return }
    // A player that should be playing and is not (stuck buffering, a play that did not take):
    // ask again after 6 s, load afresh after 15 s. Seen when the page was briefly in the background.
    if (p.state === 1) { p.stuck = 0; return }
    p.stuck = (p.stuck ?? 0) + 1
    if (p.stuck === 6) p.cmd('playVideo')
    if (p.stuck === 15) { p.stuck = 0; const s = sched(); if (s) p.load(s.video, s.offsetSec, true) }
  }, 1000)
}

async function start() {
  try {
    const res = await fetch('data/channels.json', { cache: 'no-store' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    S.channels = (data.channels ?? []).filter((c) => c.videos?.length)
    S.stamp = data.stamp ?? null
  } catch (err) {
    $('off-msg').textContent = `Kein Programm: ${err.message}. Läuft der Server mit --data auf dem Box-Verzeichnis?`
    return
  }
  try { for (const v of JSON.parse(store.get('stashling.tv.blocked') ?? '[]')) S.blocked.add(v) } catch { /* fine */ }
  // Likes live on the server; a static copy has none, and that is fine.
  fetch('data/likes.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
    .then((d) => { for (const v of d?.liked ?? []) S.liked.add(v) }).catch(() => {})
  fetch('data/votes.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null))
    .then((d) => { for (const x of d?.votes ?? []) S.votes.set(voteKey(x.channel, x.v), x.vote) }).catch(() => {})
  setInterval(poll, POLL_MS)
  if (!S.channels.length) { $('off-msg').textContent = 'Noch keine Videos in der Sammlung.'; return }
  const videos = new Set(S.channels.flatMap((c) => c.videos.map((x) => x.v))).size
  $('off-msg').textContent = `${S.channels.length} Sender · ${videos} Videos — OK drücken zum Einschalten`
  // A browser wants one key press before sound may play. The wrapper allows it and says so.
  if (params.get('autostart') === '1') power()
}

start()
