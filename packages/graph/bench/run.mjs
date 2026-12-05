#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The graph quality benchmark — the number a change to the graph is judged by.
 *
 *   node packages/graph/bench/run.mjs              measure, compare with baseline.json, exit 1 on regression
 *   node packages/graph/bench/run.mjs --update     measure and write the new baseline (a reviewed decision)
 *
 * Quality metrics may not get WORSE than the baseline by more than the tolerance; the timing
 * metric may not get slower than the baseline by more than 3×, because CI runners vary. A change
 * that makes the graph better is recorded with --update, in the same commit, so the baseline is
 * always the best the project has achieved — the ratchet that keeps "continual iteration" from
 * being continual drift.
 *
 * The baseline also records WHICH corpus it was measured on (a fingerprint). When the corpus
 * changes, every number moves for reasons that are not the graph's, and a plain --update would
 * hide what a graph change costs — graph 1.4's reset hid catalog coverage 0.7536 → 0.7246 that
 * way. So a changed corpus fails the bench until the baseline is re-recorded, and the re-recording
 * can carry the previous graph version measured on the NEW corpus beside it:
 *
 *   node packages/graph/bench/run.mjs --update --reference <dir of the previous packages/graph/src>
 *
 * (e.g. from `git archive HEAD packages/graph/src`), so the before/after of the change itself is in
 * the commit, on one corpus.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

import * as current from '../src/index.js'
import { goldenScore, hiddenTagRecovery, coverage } from '../src/index.js'
import { corpus, identityOf, canonicalOf } from './corpus.js'
import { resolveGolden, GIVEN_UP, themeScore } from './golden.js'
import { syntheticCollection } from './synthetic.js'

const BASELINE = fileURLToPath(new URL('./baseline.json', import.meta.url))
const TOLERANCE = 0.02

/** A fingerprint of the corpus: what each item says, in id order (FNV-1a, 32 bit). */
export function corpusKey(items) {
  let h = 0x811c9dc5
  const text = [...items].sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((i) => [i.id, i.title ?? '', typeof i.summary === 'string' ? i.summary : '', (i.tags ?? []).join(','), (i.categories ?? []).join(',')].join('\t')).join('\n')
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return `${items.length}:${h.toString(16).padStart(8, '0')}`
}

/** @param {object} [lib]  a graph module (buildGraph, communities, GRAPH_VERSION); default this one */
export function measure(lib = current, { timing = true } = {}) {
  const { buildGraph, communities } = lib
  const items = corpus()
  const opts = { identityOf, canonicalOf }
  const g = buildGraph(items, opts)
  const golden = goldenScore(g, resolveGolden(items), { k: 5 })
  const givenUp = goldenScore(g, resolveGolden(items, GIVEN_UP), { k: 5 })
  // Every tagged item in turn (graph 1.5): the seeded half-sample was 17 items and 1 hit.
  const hidden = hiddenTagRecovery(items, { each: true, graphOpts: opts, build: buildGraph })
  const themes = themeScore(communities(g))
  const cov = coverage(g)
  let buildMs = null
  let bg = null
  if (timing) {
    const big = syntheticCollection(5000)
    const t0 = performance.now()
    bg = buildGraph(big)
    buildMs = Math.round(performance.now() - t0)
  }
  return {
    graphVersion: lib.GRAPH_VERSION,
    corpus: corpusKey(items),
    quality: {
      goldenHitRate: golden.hitRate,
      goldenFalsePositiveFree: golden.falsePositiveRate === null ? null : 1 - golden.falsePositiveRate,
      hiddenTagHitRate: hidden.hitRate,
      headlineThemeFree: themes.free,
      catalogCoverage: cov.catalogCoverage,
      crossSourceShare: cov.crossSourceShare,
    },
    timing: { build5000Ms: buildMs },
    // Right pairs given up on purpose (golden.js GIVEN_UP): how many, and how many are found anyway.
    givenUp: { pairs: GIVEN_UP.length, found: GIVEN_UP.length - givenUp.misses.length, misses: givenUp.misses },
    info: { corpusItems: items.length, edges: g.stats.edges, byType: g.stats.byType, edges5000: bg?.stats.edges ?? null, misses: golden.misses, falsePositives: golden.falsePositives,
      hiddenTagSampled: hidden.sampled, hiddenTagMrr: hidden.mrr, headlineThemes: themes.themes },
  }
}

/**
 * The given-up pairs are a ratchet of their own (graph 1.5.1): giving up MORE right pairs — moving
 * a golden positive to GIVEN_UP — or finding fewer of them than the baseline is a regression, so
 * a loss is decided in a reviewed --update, never absorbed. A baseline without the record (before
 * 1.5.1) is not compared.
 * @returns {string[]} problems
 */
export function compareGivenUp(base, now) {
  if (!base || !now) return []
  const out = []
  if (now.pairs > base.pairs) out.push(`given-up pairs: ${now.pairs} > baseline ${base.pairs} (more right pairs given up)`)
  if (now.found < base.found) out.push(`given-up pairs found: ${now.found} < baseline ${base.found}`)
  return out
}

async function main() {
  const now = measure()
  const update = process.argv.includes('--update')
  const refAt = process.argv.indexOf('--reference')
  console.log(JSON.stringify(now, null, 2))
  const gu = (x) => (x ? `${x.pairs} given up, ${x.found} found anyway` : 'not recorded')
  if (update || !existsSync(BASELINE)) {
    console.log(`\ngiven up on purpose: ${gu(now.givenUp)}`)
    const out = { quality: now.quality, timing: now.timing, givenUp: { pairs: now.givenUp.pairs, found: now.givenUp.found }, graphVersion: now.graphVersion, corpus: now.corpus }
    if (refAt > 0) {
      const lib = await import(pathToFileURL(path.resolve(process.argv[refAt + 1], 'index.js')).href)
      const ref = measure(lib, { timing: false })
      out.reference = { graphVersion: ref.graphVersion, quality: ref.quality, note: 'the previous graph version on this corpus' }
      const delta = Object.keys(now.quality).map((k) => `${k} ${ref.quality[k]} → ${now.quality[k]}`)
      console.log(`\nreference ${ref.graphVersion} → ${now.graphVersion} on this corpus:\n  ${delta.join('\n  ')}`)
    }
    writeFileSync(BASELINE, JSON.stringify(out, null, 2) + '\n')
    console.log(`\nbaseline written: ${BASELINE}`)
    return 0
  }
  const base = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const problems = []
  if (base.corpus && base.corpus !== now.corpus) {
    problems.push(`corpus changed (${base.corpus} → ${now.corpus}): the numbers are not comparable. Re-record with --update --reference <previous graph src> so the change is measured on one corpus`)
  }
  for (const [k, v] of Object.entries(base.quality)) {
    if (v === null) continue
    if (now.quality[k] === null || now.quality[k] < v - TOLERANCE) problems.push(`${k}: ${now.quality[k]} < baseline ${v}`)
  }
  problems.push(...compareGivenUp(base.givenUp, now.givenUp))
  console.log(`\ngiven up on purpose: ${gu(now.givenUp)} (baseline: ${gu(base.givenUp)})`)
  if (now.timing.build5000Ms > 3 * base.timing.build5000Ms + 500) problems.push(`build5000Ms: ${now.timing.build5000Ms} > 3× baseline ${base.timing.build5000Ms}`)
  const better = Object.entries(base.quality).filter(([k, v]) => v !== null && now.quality[k] > v + TOLERANCE).map(([k]) => k)
  if (better.length) console.log(`\nbetter than baseline: ${better.join(', ')} — record it with --update`)
  if (problems.length) {
    console.error(`\nGRAPH QUALITY REGRESSION\n  ${problems.join('\n  ')}`)
    return 1
  }
  console.log('\ngraph bench: no regression')
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main()
