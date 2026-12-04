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
 *     and per-list membership is not in the contract (open decision 7 in WORKLOG). So only an
 *     item whose ONLY list is the swept one is marked; the rest are counted and held.
 *  3. A MASS DISAPPEARANCE IS MORE LIKELY A BROKEN SCRAPE THAN A REAL ONE. A background tab, a
 *     half-logged-in session or a redesign all present as "most of the list vanished" while
 *     reporting success. Above `maxUnlistRatio` of the list the sweep refuses and says why.
 *  4. THE DATE IT WENT MISSING IS KEPT. An item already `unlisted` is not re-stamped, so its
 *     `membership.checkedAt` keeps meaning "first observed missing".
 *
 * A false tombstone is worse than a missed one (CLAUDE.md). Every rule above errs toward
 * marking nothing.
 */

/** Refuse when more than this share of the swept list would be marked at once. */
export const DEFAULT_MAX_UNLIST_RATIO = 0.5
/** ...but only when at least this many would be: two of three in a tiny list is believable. */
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
 * @param {Array<object>} args.stored   stored Items, BEFORE this run's upsert (any lists)
 * @param {Iterable<string>} args.seen  ids of the Items this run observed in `list`
 * @param {string} args.list            the list id that was scraped
 * @param {boolean} args.complete       from `judgeCompleteness`
 * @param {number} args.now
 * @param {number} [args.maxUnlistRatio]
 * @returns {{
 *   unlist: string[],      ids to mark `unlisted` at `now`
 *   returned: string[],    ids that were `unlisted` and were seen again
 *   unseen: number,        listed members of `list` this run did not see
 *   heldMultiList: number, unseen members that are also in another list (rule 2)
 *   skipped: string|null   why nothing was marked, when something could have been
 * }}
 */
export function planMembershipSweep({ stored, seen, list, complete, now, maxUnlistRatio } = {}) {
  const seenIds = new Set(seen ?? [])
  const ratio = Number.isFinite(maxUnlistRatio) ? maxUnlistRatio : DEFAULT_MAX_UNLIST_RATIO
  const plan = { unlist: [], returned: [], unseen: 0, heldMultiList: 0, skipped: null }
  if (!list) return { ...plan, skipped: 'no-list' }

  let members = 0
  const candidates = []
  for (const item of stored ?? []) {
    if (!item?.id || !Array.isArray(item.lists) || !item.lists.includes(list)) continue
    members += 1
    const unlisted = item.membership?.state === 'unlisted'
    if (seenIds.has(item.id)) {
      if (unlisted) plan.returned.push(item.id)
      continue
    }
    if (unlisted) continue // rule 4: already gone, keep its date
    plan.unseen += 1
    if (item.lists.length > 1) { plan.heldMultiList += 1; continue } // rule 2
    candidates.push(item.id)
  }

  if (!candidates.length) return plan
  if (!complete) return { ...plan, skipped: 'incomplete' } // rule 1
  if (candidates.length >= MIN_ITEMS_FOR_RATIO_GUARD && candidates.length > members * ratio) {
    return { ...plan, skipped: 'too-many-missing' } // rule 3
  }
  if (!Number.isFinite(now) || now <= 0) return { ...plan, skipped: 'no-timestamp' }
  return { ...plan, unlist: candidates }
}

/** The membership a live list observation stamps on an Item it saw. */
export function listedAt(now) {
  return { state: 'listed', checkedAt: Number.isFinite(now) ? Math.trunc(now) : 0 }
}

/** The membership the sweep writes on an Item it planned to unlist. */
export function unlistedAt(now) {
  return { state: 'unlisted', checkedAt: Math.trunc(now) }
}
