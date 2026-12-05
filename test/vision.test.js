/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scorecard is only worth something if it fails when a promise breaks. Each case below is
 * one way a promise breaks quietly; each must turn the scorecard red.
 *
 * The last test runs on the REAL registry and the real tags, so `npm test` alone already
 * catches a typo in a tag or a criterion marked tested that nothing proves.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { checkRegistry, score, testFiles, tagsInSource, toMarkdown } from '../scripts/vision.mjs'

const reg = (criteria) => ({ modules: [{ id: 'm', name: 'M', vision: 'v', ref: 'r', criteria }] })
const pass = (name) => ({ name, ok: true, skipped: false })
const fail = (name) => ({ name, ok: false, skipped: false })
// Built, never written out: this file is scanned for tags like every other test file, and a
// literal tag here would be a real (and wrong) claim.
const T = (id) => '[vision' + ':' + id + ']'

test('a criterion marked tested that no test proves is broken', () => {
  const card = score(reg([{ id: 'a', status: 'tested', criterion: 'x' }]), [pass('unrelated')])
  assert.match(card.errors.join('\n'), /a: marked tested, but no test carries/)
  assert.equal(card.modules[0].broken, 1)
})

test('a failing tagged test breaks its criterion', () => {
  const card = score(reg([{ id: 'a', status: 'tested', criterion: 'x' }]), [pass(`one ${T('a')}`), fail(`two ${T('a')}`)])
  assert.match(card.errors.join('\n'), /a: 1 tagged test\(s\) fail — two/)
})

test('a tag that names no criterion is broken — a typo proves nothing', () => {
  const card = score(reg([{ id: 'a', status: 'tested', criterion: 'x' }]), [pass(T('a')), pass(T('aa'))])
  assert.deepEqual(card.errors, [`tag ${T('aa')} names no criterion in docs/vision.json`])
})

test('a tagged criterion still marked open is mislabelled', () => {
  const card = score(reg([{ id: 'a', status: 'open', criterion: 'x' }]), [pass(T('a'))])
  assert.match(card.errors[0], /promote it/)
})

test('only skipped tests prove nothing', () => {
  const card = score(reg([{ id: 'a', status: 'tested', criterion: 'x' }]), [{ name: T('a'), ok: true, skipped: true }])
  assert.match(card.errors[0], /every tagged test is skipped/)
})

test('a partial needs its gap, an oracle its source, a decision its question, a field check its how', () => {
  const problems = checkRegistry(reg([
    { id: 'p', status: 'partial', criterion: 'x' },
    { id: 'o', status: 'oracle', criterion: 'x' },
    { id: 'd', status: 'decision', criterion: 'x' },
    { id: 'f', status: 'field', criterion: 'x' },
    { id: 'p', status: 'maybe', criterion: 'x' },
    { id: 'Bad_Id', status: 'open' },
  ]))
  for (const re of [/p: status partial needs "gap"/, /o: status oracle needs "oracle"/, /d: status decision needs "decision"/,
    /f: status field needs "verify"/, /p: duplicate id/, /status must be one of/, /kebab-case/, /criterion is required/]) {
    assert.match(problems.join('\n'), re)
  }
})

test('the markdown summary names what is broken and what is left', () => {
  const card = score(reg([
    { id: 'a', status: 'tested', criterion: 'x' },
    { id: 'b', status: 'open', criterion: 'still to prove' },
  ]), [])
  const md = toMarkdown(card)
  assert.match(md, /## Vision scorecard/)
  assert.match(md, /### Broken\n\n- a: marked tested/)
  assert.match(md, /`b` \(open\) still to prove/)
})

test('THE REAL REGISTRY: well-formed, every tag names a criterion, every tested criterion is tagged', () => {
  const real = JSON.parse(readFileSync(new URL('../docs/vision.json', import.meta.url), 'utf8'))
  assert.deepEqual(checkRegistry(real), [])
  const results = [...tagsInSource(testFiles())].map(([tag]) => pass(T(tag)))
  assert.deepEqual(score(real, results).errors, [])
})
