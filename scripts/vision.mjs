#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The vision scorecard: every module's promises (docs/vision.json) against the tests that prove
 * them. A test proves a criterion by carrying `[vision:<id>]` in its name.
 *
 *   node scripts/vision.mjs                 run every test, print the scorecard
 *   node scripts/vision.mjs --registry      check the registry and the tags only, run nothing
 *   node scripts/vision.mjs --json          the scorecard as JSON on stdout
 *   node scripts/vision.mjs --markdown F    also write it as Markdown to F (CI: the step summary;
 *                                           $GITHUB_STEP_SUMMARY is used when set and F is not)
 *
 * WHAT MAKES IT FAIL — each of these is a promise that has quietly stopped being kept:
 *   - a criterion marked tested or partial that no test carries a tag for
 *   - a tagged test that fails
 *   - a tag naming no criterion (a typo proves nothing, silently)
 *   - a tag on a criterion still marked open, oracle, decision or field (promote it — the
 *     registry is wrong in the direction that undersells, but it is wrong)
 *   - a registry entry missing what its status requires (a gap, an oracle, a decision, a verify)
 *
 * WHAT IT DOES NOT DO: decide what a module's vision is. That is docs/VISION.md and the owner.
 * Zero dependencies, like everything else here: node:test's own run() API, no reporter package.
 */

import { readFileSync, readdirSync, statSync, appendFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { availableParallelism } from 'node:os'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REGISTRY = path.join(ROOT, 'docs', 'vision.json')
const STATUSES = ['tested', 'partial', 'oracle', 'open', 'decision', 'field']
const NEEDS = { partial: 'gap', oracle: 'oracle', decision: 'decision', field: 'verify' }
const TAG = /\[vision:([a-z0-9-]+)\]/g
const SKIP_DIRS = new Set(['node_modules', '.git', 'fixtures'])

// ── the registry ────────────────────────────────────────────────────────────────────────────

export function checkRegistry(reg) {
  const problems = []
  const seen = new Set()
  if (!Array.isArray(reg?.modules)) return ['modules must be an array']
  for (const m of reg.modules) {
    for (const k of ['id', 'name', 'vision', 'ref']) if (!m[k]) problems.push(`module ${m.id ?? '?'}: ${k} is required`)
    for (const c of m.criteria ?? []) {
      const where = `${m.id}/${c.id ?? '?'}`
      if (!/^[a-z0-9-]+$/.test(c.id ?? '')) problems.push(`${where}: id must be kebab-case`)
      if (seen.has(c.id)) problems.push(`${where}: duplicate id`)
      seen.add(c.id)
      if (!STATUSES.includes(c.status)) problems.push(`${where}: status must be one of ${STATUSES.join(', ')}`)
      if (!c.criterion) problems.push(`${where}: criterion is required`)
      const need = NEEDS[c.status]
      if (need && !c[need]) problems.push(`${where}: status ${c.status} needs "${need}"`)
    }
  }
  return problems
}

// ── the tests ───────────────────────────────────────────────────────────────────────────────

export function testFiles(dir = ROOT) {
  const out = []
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...testFiles(full))
    else if (/\.test\.m?js$/.test(name)) out.push(full)
  }
  return out.sort()
}

/** Tags as written in the source, so --registry needs no test run. */
export function tagsInSource(files) {
  const tags = new Map()
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(TAG)) {
      if (!tags.has(m[1])) tags.set(m[1], new Set())
      tags.get(m[1]).add(path.relative(ROOT, f).replace(/\\/g, '/'))
    }
  }
  return tags
}

/** Run every test file through node:test and collect each test's name and outcome. */
async function runTests(files) {
  const { run } = await import('node:test')
  const results = []
  const stream = run({ files, concurrency: Math.max(1, availableParallelism() - 1) })
  for await (const ev of stream) {
    if (ev.type !== 'test:pass' && ev.type !== 'test:fail') continue
    const d = ev.data
    // A file-level wrapper reports as a test named after the file; it carries no tags.
    if (d.details?.type === 'suite' && !TAG.test(d.name)) continue
    TAG.lastIndex = 0
    results.push({ name: d.name, file: d.file ? path.relative(ROOT, d.file).replace(/\\/g, '/') : null,
      ok: ev.type === 'test:pass' || Boolean(d.skip || d.todo), skipped: Boolean(d.skip || d.todo),
      error: ev.type === 'test:fail' ? String(d.details?.error?.message ?? d.details?.error ?? '').slice(0, 300) : null })
  }
  return results
}

// ── the scorecard ───────────────────────────────────────────────────────────────────────────

export function score(reg, results) {
  const byTag = new Map()
  for (const r of results) for (const m of r.name.matchAll(TAG)) {
    if (!byTag.has(m[1])) byTag.set(m[1], [])
    byTag.get(m[1]).push(r)
  }
  const ids = new Set(reg.modules.flatMap((m) => m.criteria.map((c) => c.id)))
  const errors = []
  for (const tag of byTag.keys()) if (!ids.has(tag)) errors.push(`tag [vision:${tag}] names no criterion in docs/vision.json`)

  const modules = reg.modules.map((m) => {
    const criteria = m.criteria.map((c) => {
      const tests = byTag.get(c.id) ?? []
      const failing = tests.filter((t) => !t.ok)
      const skipped = tests.filter((t) => t.skipped)
      let state = c.status
      if (c.status === 'tested' || c.status === 'partial') {
        if (!tests.length) { state = 'missing'; errors.push(`${c.id}: marked ${c.status}, but no test carries [vision:${c.id}]`) }
        else if (failing.length) { state = 'failing'; errors.push(`${c.id}: ${failing.length} tagged test(s) fail — ${failing.map((t) => t.name).join('; ')}`) }
        else if (skipped.length === tests.length) { state = 'missing'; errors.push(`${c.id}: every tagged test is skipped`) }
      } else if (tests.length) {
        state = 'mislabelled'
        errors.push(`${c.id}: marked ${c.status}, yet ${tests.length} test(s) carry its tag — promote it to tested or partial`)
      }
      return { id: c.id, status: c.status, state, tests: tests.length, failing: failing.length,
        criterion: c.criterion, gap: c.gap, oracle: c.oracle, decision: c.decision, verify: c.verify }
    })
    const count = (s) => criteria.filter((c) => c.state === s).length
    return { id: m.id, name: m.name, vision: m.vision, criteria,
      proven: count('tested'), partial: count('partial'), oracle: count('oracle'), open: count('open'),
      decision: count('decision'), field: count('field'),
      broken: count('missing') + count('failing') + count('mislabelled') }
  })
  const sum = (k) => modules.reduce((a, m) => a + m[k], 0)
  const totals = { criteria: ids.size, proven: sum('proven'), partial: sum('partial'), oracle: sum('oracle'),
    open: sum('open'), decision: sum('decision'), field: sum('field'), broken: sum('broken'),
    tests: results.length, taggedTests: results.filter((r) => TAG.test(r.name) && ((TAG.lastIndex = 0), true)).length }
  // Offline-provable: everything except what needs the owner or the real world.
  totals.provable = totals.criteria - totals.decision - totals.field
  return { modules, totals, errors }
}

const MARK = { tested: '✔', partial: '◐', oracle: '◇', open: '○', decision: '?', field: '⌂', missing: '✘', failing: '✘', mislabelled: '!' }

export function toText(card) {
  const lines = []
  for (const m of card.modules) {
    lines.push('', `${m.name}`, `  “${m.vision}”`,
      `  ${m.proven} proven · ${m.partial} partial · ${m.oracle + m.open} to do · ${m.decision} decision · ${m.field} field${m.broken ? ` · ${m.broken} BROKEN` : ''}`)
    for (const c of m.criteria) {
      const extra = c.state === 'partial' ? `  gap: ${c.gap}`
        : c.state === 'oracle' ? `  oracle: ${c.oracle}`
          : c.state === 'decision' ? `  needs: ${c.decision}`
            : c.state === 'field' ? `  verify: ${c.verify}` : ''
      lines.push(`  ${MARK[c.state]} ${c.id}${c.tests ? ` (${c.tests})` : ''}${extra}`)
    }
  }
  const t = card.totals
  lines.push('', `${t.proven + t.partial}/${t.provable} offline-provable criteria have passing tests `
    + `(${t.partial} of them partial); ${t.oracle} have a source-repo oracle to port, ${t.open} are open; `
    + `${t.decision} wait on a decision, ${t.field} need the real world.`
    + (card.ran ? ` ${t.taggedTests}/${t.tests} tests carry a tag.` : ' (tags read from source; no test was run)'))
  if (card.errors.length) lines.push('', 'VISION BROKEN:', ...card.errors.map((e) => `  ✘ ${e}`))
  return lines.join('\n')
}

export function toMarkdown(card) {
  const t = card.totals
  const out = ['## Vision scorecard', '',
    `**${t.proven + t.partial}/${t.provable}** offline-provable criteria proven (${t.partial} partial) · ${t.oracle} oracle · ${t.open} open · ${t.decision} decision · ${t.field} field`, '',
    '| Module | Proven | Partial | To do | Decision | Field | Broken |', '|---|---:|---:|---:|---:|---:|---:|',
    ...card.modules.map((m) => `| ${m.name} | ${m.proven} | ${m.partial} | ${m.oracle + m.open} | ${m.decision} | ${m.field} | ${m.broken || ''} |`)]
  if (card.errors.length) out.push('', '### Broken', '', ...card.errors.map((e) => `- ${e}`))
  const todo = card.modules.flatMap((m) => m.criteria.filter((c) => ['partial', 'oracle', 'open'].includes(c.state))
    .map((c) => `- \`${c.id}\` (${c.state}) ${c.gap ?? c.oracle ?? c.criterion}`))
  if (todo.length) out.push('', '<details><summary>What is left to prove offline</summary>', '', ...todo, '', '</details>')
  return out.join('\n') + '\n'
}

// ── main ────────────────────────────────────────────────────────────────────────────────────

async function main(argv) {
  const reg = JSON.parse(readFileSync(REGISTRY, 'utf8'))
  const problems = checkRegistry(reg)
  if (problems.length) {
    console.error('docs/vision.json is malformed:\n' + problems.map((p) => `  ✘ ${p}`).join('\n'))
    return 1
  }
  const files = testFiles()
  let results
  if (argv.includes('--registry')) {
    // Without running anything, every tag found in the source counts as a passing test.
    results = [...tagsInSource(files)].flatMap(([tag, where]) => [...where].map((file) => ({ name: `[vision:${tag}]`, file, ok: true, skipped: false })))
  } else {
    results = await runTests(files)
  }
  const card = { ...score(reg, results), ran: !argv.includes('--registry') }
  if (argv.includes('--json')) console.log(JSON.stringify(card, null, 2))
  else console.log(toText(card))
  const mdAt = argv.indexOf('--markdown')
  const mdFile = mdAt >= 0 ? argv[mdAt + 1] : process.env.GITHUB_STEP_SUMMARY
  if (mdFile) (mdAt >= 0 ? writeFileSync : appendFileSync)(mdFile, toMarkdown(card))
  const failedTests = results.filter((r) => !r.ok)
  if (failedTests.length && !card.errors.length) console.error(`\n${failedTests.length} untagged test(s) failed — run npm test for details.`)
  return card.errors.length || failedTests.length ? 1 : 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
