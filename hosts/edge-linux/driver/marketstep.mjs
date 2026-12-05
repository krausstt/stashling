/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * After each sweep: the Kleinanzeigen market, as a sidecar the explorer reads.
 *
 * The same shape as the graph step (graphstep.mjs), for the same reasons: the explorer imports
 * nothing from the core, so product groups, scores, price ratings, alerts and the sell-side
 * reference are PRECOMPUTED here; the sidecar is derived and disposable, stamped with the export
 * generation and rebuilt every sweep, never a source of truth.
 *
 * The plugin itself is the kleinanzeigen connector's (packages/connectors/src/plugins/), loaded
 * from the installed extension's vendor/ copy, so the box rates ads with exactly the code the
 * tests ran. What is box-local is its INPUT: the owner's taxonomy (`marketRulesFile`) and market
 * anchors (`marketAnchorsFile`) are personal and never committed, so they live in files next to
 * the config. Neither is required; without a rules file the plugin's generic example rules apply.
 * A rules file that IS configured but cannot be read fails this step rather than quietly
 * regrouping the whole watchlist under the example rules.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { writeAtomic } from './history.mjs'

/** graph/graph.json → market/market.json: a sibling directory under the same state root. */
export function defaultMarketFile(graphFile) {
  return path.join(path.dirname(path.dirname(String(graphFile))), 'market', 'market.json')
}

/** A configured JSON input, or null when none is configured. Unreadable is an error, on purpose. */
export function readJsonInput(file, what) {
  if (!file) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`${what} ${file} is unreadable (${err.message})`)
  }
}

/**
 * The price changes in the change log, oldest month first. A missing history is "no changes";
 * a torn line is skipped — the log is append-only and a crash can leave half a line at the end.
 */
export function readPriceEvents(historyDir) {
  if (!historyDir || !existsSync(historyDir)) return []
  const out = []
  for (const f of readdirSync(historyDir).filter((n) => /^events-\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
    for (const line of readFileSync(path.join(historyDir, f), 'utf8').split('\n')) {
      if (!line.includes('"priceCents"')) continue
      try {
        const e = JSON.parse(line)
        if (e?.kind === 'metric' && e.key === 'priceCents') out.push(e)
      } catch { /* torn tail */ }
    }
  }
  return out
}

/**
 * @param {object} p
 * @param {object[]} p.items     the slim export's items
 * @param {object} p.lib         the market plugin (injected: the repo copy in tests, the vendored copy on the box)
 * @param {object} [p.previous]  last sweep's sidecar: alerts after its build are "new"
 * @param {boolean} [p.splitBySpec]  a price group per material spec (chip, RAM…) where that spec
 *   has enough asking prices of its own; on by default on the box, because a median over an M1
 *   Pro 16 GB and an M1 Max 32 GB rates both wrongly. It never costs a rating: the rest stays
 *   with its family (splitGroupsBySpec). The plugin's own default stays off for parity with
 *   grosse-kleinanzeigen.
 */
export function buildMarketSidecar({ items, lib, rules = null, anchors = null, events = [], previous = null, now, generation = 0, radiusKm, locationId, splitBySpec = true }) {
  if (!Number.isFinite(now)) throw new TypeError('buildMarketSidecar: pass `now`')
  return lib.buildMarket(items, {
    now, rules, anchors, events, generation, radiusKm, locationId, splitBySpec,
    // A first build has no previous and calls nothing new: on a fresh box every cut is old news.
    since: Number.isFinite(previous?.builtAt) ? previous.builtAt : null,
  })
}

export function readPreviousMarket(file) {
  try {
    const obj = JSON.parse(readFileSync(file, 'utf8'))
    return obj?.type === 'stashling-market' ? obj : null
  } catch {
    return null   // first run, or a torn file: "nothing is new" is the safe reading
  }
}

export function writeMarket(file, side) {
  writeAtomic(file, JSON.stringify(side))
}
