/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Field coverage — the headline number of this whole tool.
 *
 * A scraper does not fail loudly when a platform redesigns; it keeps returning rows with one
 * field quietly empty. **A drop from 100% to 96% on `title` is how you find out YouTube
 * changed overnight**, and it is invisible to any check that only asks "did it throw?" or
 * "did I get 582 rows?". So coverage is computed per field, in percent, over every command
 * that touches a collection.
 *
 * PRESENCE IS NOT TRUTHINESS. `0` and `false` are PRESENT; `null`, `undefined`, `''`, `[]`
 * and `{}` are absent. This is the `metrics` rule from ITEM-CONTRACT §3 applied to reporting:
 * a metric that is absent is different from a metric that is zero, and a coverage table that
 * conflates them would report a video of 0 views as a parse failure.
 *
 * Fields that are LEGITIMATELY incomplete are the reason this reports a percentage instead of
 * a pass/fail: measured on a real 582-item Watch Later page, 3 rows (0.5%) have no channel
 * name and 19 (3.3%) have no channel URL, because auto-generated and multi-owner bylines
 * render a link-less anchor. 96.7% on `byline.url` is the correct reading of a healthy page.
 */

import { validateItem } from '../../core/src/index.js'

// The coverage engine moved to core so the extension popup can use it; re-exported here so
// the CLI commands and their tests are unchanged.
export {
  CORE_FIELDS, isPresent, metricKeys, coverage, incomplete, coverageDelta,
} from '../../core/src/index.js'

/**
 * Structural validation across a collection, plus the one check `validateItem` cannot make
 * because it sees a single record: duplicate ids. Two rows sharing an id means dedup broke
 * upstream, and it silently halves the collection on the next merge.
 *
 * Never throws on the first bad row — a scrape of 582 items should report the 3 bad ones.
 */
export function validateAll(items) {
  const problems = []
  const seen = new Map()
  const duplicateIds = []

  ;(items ?? []).forEach((item, index) => {
    for (const problem of validateItem(item)) {
      problems.push({ index, id: item?.id ?? null, problem })
    }
    const id = item?.id
    if (typeof id === 'string' && id) {
      if (seen.has(id)) duplicateIds.push({ id, first: seen.get(id), again: index })
      else seen.set(id, index)
    }
  })

  for (const dup of duplicateIds) {
    problems.push({
      index: dup.again,
      id: dup.id,
      problem: `duplicate id (first seen at item ${dup.first})`,
    })
  }

  return { problems, duplicateIds, checked: (items ?? []).length }
}

/** Group identical problem texts so 582 rows missing a title report as one line with a count. */
export function groupProblems(problems) {
  const groups = new Map()
  for (const p of problems ?? []) {
    const key = p.problem
    const g = groups.get(key) ?? { problem: key, count: 0, examples: [] }
    g.count += 1
    if (g.examples.length < 3) g.examples.push(p.id ?? `item ${p.index}`)
    groups.set(key, g)
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.problem.localeCompare(b.problem))
}
