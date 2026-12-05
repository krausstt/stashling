/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The disappearance sweep: the only writer of `membership: 'unlisted'`. PURE.
 *
 * Ported from actually-watch-later's `mergeScrape` as a RULE, not as code: AWL keeps a flat
 * `{videoId: record}` map with one `missingSince`, which cannot say which list an item left.
 * Here the sweep is scoped to the one list that was scraped, and it only PLANS; the host
 * applies the plan with a write that touches nothing but `membership`.
 *
 * The rules, each of which is a way to invent a disappearance that did not happen:
 *
 *  1. ABSENCE IS ONLY EVIDENCE WHEN THE SCRAPE FINISHED. An incomplete scrape (deadline hit,
 *     parse problems, fewer rows parsed than rendered, under the operator's `minRows`) has not
 *     looked at the rest of the list. It may re-list what it saw; it accuses nothing.
 *  2. ONE LIST IS NOT THE COLLECTION. `membership` is one state per item, but `lists` can
 *     name several. Leaving Watch Later while staying in Liked is not leaving the collection,
 *     and per-list membership is not in the contract (WORKLOG, open decision "Per-list membership"). So only an
 *     item whose ONLY list is the swept one is marked; the rest are counted and held.
 *  3. A MASS DISAPPEARANCE IS MORE LIKELY A BROKEN SCRAPE THAN A REAL ONE. A background tab, a
 *     half-logged-in session or a redesign all present as "most of the list vanished" while
 *     reporting success. Above `maxUnlistRatio` of the list the sweep refuses and says why.
 *  4. THE DATE IT WENT MISSING IS KEPT. An item already `unlisted` is not re-stamped, so its
 *     `membership.checkedAt` keeps meaning "first observed missing".
 *  5. ONE SOURCE AT A TIME. List ids are per connector: YouTube and MakerWorld both have
 *     `likes`. A YouTube run says nothing about a MakerWorld item, so the sweep only looks at
 *     items whose `source` is the connector that ran, and refuses to plan without one.
 *  6. TWO MISSES, NOT ONE. "Settled" means the list stopped growing for a few scroll rounds,
 *     which a slow continuation can fake. So a first miss only makes an item a SUSPECT
 *     (`nextPending`, kept by the host per source and list); it is marked when the next
 *     complete run misses it again. A sighting in between clears it.
 *
 * A false tombstone is worse than a missed one (CLAUDE.md). Every rule above errs toward
 * marking nothing.
 */

/** Refuse when more than this share of the swept list's LISTED members went unseen at once. */
export const DEFAULT_MAX_UNLIST_RATIO = 0.5
/** ...but only for lists at least this big: two of three in a tiny list is believable. */
export const MIN_ITEMS_FOR_RATIO_GUARD = 10

/**
 * Was this capture complete enough for absence to mean anything?
 *
 * @param {object} run
 * @param {boolean} run.settled       the scroll stopped because the list stopped growing
 * @param {number}  run.rowsSeen      rows rendered on the page
 * @param {number}  run.parsed        rows the connector parsed
 * @param {number}  run.problemCount  rows that failed to normalise
 * @param {number}  [run.minRows]     the operator's floor (edge host); absent from a popup run
 * @returns {{complete:boolean, reason:string|null}}
 */
export function judgeCompleteness(run = {}) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  if (run.settled !== true) return { complete: false, reason: 'not-settled' }
  if (n(run.parsed) === 0) return { complete: false, reason: 'nothing-parsed' }
  if (n(run.problemCount) > 0) return { complete: false, reason: 'parse-problems' }
  if (n(run.parsed) < n(run.rowsSeen)) return { complete: false, reason: 'rows-unparsed' }
  if (run.minRows != null && n(run.rowsSeen) < n(run.minRows)) {
    return { complete: false, reason: 'below-min-rows' }
  }
  return { complete: true, reason: null }
}

/**
 * Plan the sweep for one scraped list.
 *
 * @param {object} args
 * @param {Array<object>} args.stored   stored Items, BEFORE this run's upsert (any source, any list)
 * @param {Iterable<string>} args.seen  ids of the Items this run observed in `list`
 * @param {string} args.source          the connector that ran (rule 5)
 * @param {string} args.list            the list id that was scraped
 * @param {boolean} args.complete       from `judgeCompleteness`
 * @param {Iterable<string>} [args.pending]  suspects from the previous complete run (rule 6)
 * @param {number} args.now
 * @param {number} [args.maxUnlistRatio]
 * @returns {{
 *   unlist: string[],           ids to mark `unlisted` at `now` (missed twice in a row)
 *   nextPending: string[]|null, suspects to keep for the next run; null = keep the old ones
 *   returned: string[],         ids that were `unlisted` and were seen again
 *   unseen: number,             listed members of `list` this run did not see
 *   heldMultiList: number,      unseen members that are also in another list (rule 2)
 *   suspects: number,           first misses, not marked yet (rule 6)
 *   skipped: string|null        why nothing was marked, when something could have been
 * }}
 */
export function planMembershipSweep({
  stored, seen, source, list, complete, pending, now, maxUnlistRatio,
} = {}) {
  const seenIds = new Set(seen ?? [])
  const suspected = new Set(pending ?? [])
  const ratio = Number.isFinite(maxUnlistRatio) ? maxUnlistRatio : DEFAULT_MAX_UNLIST_RATIO
  const plan = {
    unlist: [], nextPending: null, returned: [], unseen: 0, heldMultiList: 0, suspects: 0, skipped: null,
  }
  if (!list) return { ...plan, skipped: 'no-list' }
  if (!source) return { ...plan, skipped: 'no-source' }

  let listed = 0
  const candidates = []
  for (const item of stored ?? []) {
    if (!item?.id || item.source !== source) continue // rule 5
    if (!Array.isArray(item.lists) || !item.lists.includes(list)) continue
    const unlisted = item.membership?.state === 'unlisted'
    if (seenIds.has(item.id)) {
      if (unlisted) plan.returned.push(item.id)
      else listed += 1
      continue
    }
    if (unlisted) continue // rule 4: already gone, keep its date
    listed += 1
    plan.unseen += 1
    if (item.lists.length > 1) { plan.heldMultiList += 1; continue } // rule 2
    candidates.push(item.id)
  }

  if (!complete) return { ...plan, skipped: candidates.length ? 'incomplete' : null } // rule 1
  // Rule 3 measures what vanished against what was LISTED: tombstones and returned items
  // are not members that could have vanished, and counting them dilutes the guard.
  if (listed >= MIN_ITEMS_FOR_RATIO_GUARD && plan.unseen > listed * ratio) {
    return { ...plan, skipped: 'too-many-missing' }
  }
  if (!Number.isFinite(now) || now <= 0) return { ...plan, skipped: candidates.length ? 'no-timestamp' : null }

  // Rule 6: a second consecutive miss is marked; a first miss becomes a suspect. Suspects that
  // were seen this time simply are not carried forward.
  plan.nextPending = []
  for (const id of candidates) {
    if (suspected.has(id)) plan.unlist.push(id)
    else plan.nextPending.push(id)
  }
  plan.suspects = plan.nextPending.length
  return plan
}

/** The membership a live list observation stamps on an Item it saw. */
export function listedAt(now) {
  return { state: 'listed', checkedAt: Number.isFinite(now) ? Math.trunc(now) : 0 }
}

/** The membership the sweep writes on an Item it planned to unlist. */
export function unlistedAt(now) {
  return { state: 'unlisted', checkedAt: Math.trunc(now) }
}
