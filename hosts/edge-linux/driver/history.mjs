/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What changed since the last sweep — the price history, the watchdog's memory.
 *
 * The store holds the CURRENT state of every item. "This ad was 520 € last week and is 450 €
 * now", "this one was reserved yesterday", "this one is no longer on your Merkliste" are facts
 * about change, and the store keeps no history of its own (the metric-history plugin is phase 6
 * in docs/WORKLOG.md). So the box records it here, from the slim export after every sweep, as
 * an append-only log of changes. A consumer of the interchange format, not a part of the core —
 * which is the project's whole claim about being pipeable, tested on the project's own data.
 *
 * CHANGES, NOT SNAPSHOTS. Forty-eight full snapshots a day of a thousand items is gigabytes a
 * month; the changes in the same period are kilobytes.
 *
 * WHAT COUNTS AS A CHANGE, and what deliberately does not:
 *   metric     a number that was a number and is now a DIFFERENT number. A metric appearing for
 *              the first time is not a change — MakerWorld's enrichment adds ten at once to every
 *              model, and logging that would bury every real price drop under a backfill.
 *   liveness   the source's own state moved (live -> gone).
 *   sale       ext.saleState moved (active -> reserved).
 *   joined     the item appeared in a list's COMPLETE capture, and was not in the previous one.
 *   left       it was in the previous complete capture of that list and is not in this one.
 *
 * "LEFT" IS THE DANGEROUS ONE, and it is gated twice. A list's ids are compared only when the
 * host knows the capture was complete — the target is declared `fullSnapshot` AND the sweep
 * passed both its settled and its row-count checks. And a capture in which more than half of a
 * list "left" at once is not believed: it is recorded as suspicious and the baseline is kept.
 * That is grosse-kleinanzeigen's scar — a lenient filter once turned one recommendation card
 * into "the whole Merkliste" and flagged every real entry as removed. A false "left" is a false
 * tombstone with a different name.
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MASS_LEAVE_MIN = 5
const MASS_LEAVE_FRACTION = 0.5

/** The tracked facts of one item, compactly. */
export function observe(item) {
  const metrics = {}
  for (const [k, v] of Object.entries(item?.metrics ?? {})) {
    if (typeof v === 'number' && Number.isFinite(v)) metrics[k] = v
  }
  return {
    m: metrics,
    l: item?.liveness?.state ?? null,
    s: item?.ext?.saleState ?? null,
  }
}

/**
 * @param {{items?: object, lists?: object}} prev  the state the last run left behind
 * @param {object[]} items  the slim export's items
 * @param {{at: number, completeLists?: Map<string, string[]>}} opts
 *   `completeLists` — for each list whose capture this sweep was COMPLETE, the ids it saw
 * @returns {{events: object[], next: object, suspicious: object[]}}
 */
export function diffObservations(prev, items, { at, completeLists = new Map() } = {}) {
  const before = prev?.items ?? {}
  const events = []
  const nextItems = { ...before }

  for (const item of items) {
    if (!item?.id) continue
    const now = observe(item)
    const was = before[item.id]
    nextItems[item.id] = now
    if (!was) { events.push({ at, id: item.id, kind: 'new' }); continue }

    for (const [k, v] of Object.entries(now.m)) {
      const old = was.m?.[k]
      if (typeof old === 'number' && old !== v) events.push({ at, id: item.id, kind: 'metric', key: k, from: old, to: v })
    }
    if (was.l && now.l && was.l !== now.l) events.push({ at, id: item.id, kind: 'liveness', from: was.l, to: now.l })
    if (was.s && now.s && was.s !== now.s) events.push({ at, id: item.id, kind: 'sale', from: was.s, to: now.s })
  }

  const nextLists = { ...(prev?.lists ?? {}) }
  const suspicious = []
  for (const [list, ids] of completeLists) {
    const cur = new Set(ids)
    const had = nextLists[list]
    if (!had) { nextLists[list] = [...cur]; continue }   // first complete capture: a baseline, no events
    const old = new Set(had)
    const left = had.filter((id) => !cur.has(id))
    if (left.length >= MASS_LEAVE_MIN && left.length > old.size * MASS_LEAVE_FRACTION) {
      suspicious.push({ at, list, left: left.length, of: old.size, seen: cur.size })
      events.push({ at, kind: 'suspicious-capture', list, left: left.length, of: old.size, seen: cur.size })
      continue                                            // keep the old baseline; believe nothing
    }
    for (const id of cur) if (!old.has(id)) events.push({ at, id, kind: 'joined', list })
    for (const id of left) events.push({ at, id, kind: 'left', list })
    nextLists[list] = [...cur]
  }

  return { events, next: { v: 1, at, items: nextItems, lists: nextLists }, suspicious }
}

// ── files ───────────────────────────────────────────────────────────────────────────────────

const stateFile = (dir) => path.join(dir, 'state.json')
const eventsFile = (dir, at) => path.join(dir, `events-${new Date(at).toISOString().slice(0, 7)}.jsonl`)

export function readState(dir) {
  try {
    return JSON.parse(readFileSync(stateFile(dir), 'utf8'))
  } catch (err) {
    if (err?.code === 'ENOENT') return { v: 1, items: {}, lists: {} }
    // A corrupt state file must not be silently replaced by an empty one: that would log every
    // item as "new" and every list as a fresh baseline, and nothing would say why.
    throw new Error(`history state at ${stateFile(dir)} is unreadable (${err.message}); move it aside to start over`)
  }
}

/** Write-then-rename, so a crash mid-write leaves the previous state, never half a file. */
export function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

/**
 * Diff, append the events, then persist the new state — in that order, so a crash between the
 * two replays a few events rather than losing them.
 */
export function recordSweep(dir, items, opts) {
  const prev = readState(dir)
  const { events, next, suspicious } = diffObservations(prev, items, opts)
  if (events.length) {
    mkdirSync(dir, { recursive: true })
    appendFileSync(eventsFile(dir, opts.at), events.map((e) => JSON.stringify(e)).join('\n') + '\n')
  }
  writeAtomic(stateFile(dir), JSON.stringify(next))
  const count = (k) => events.filter((e) => e.kind === k).length
  return {
    events: events.length,
    new: count('new'),
    metric: count('metric'),
    liveness: count('liveness'),
    sale: count('sale'),
    joined: count('joined'),
    left: count('left'),
    suspicious,
  }
}
