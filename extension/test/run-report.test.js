/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { describeSweep, describeCoverage } from '../ui/run-report.js'

test('a quiet run says nothing', () => {
  assert.deepEqual(describeSweep({ unlisted: 0, returned: 0, unseen: 0, heldMultiList: 0, skipped: null }), [])
  assert.deepEqual(describeCoverage({ drops: [] }), [])
  assert.deepEqual(describeSweep(null), [])
})

test('an incomplete run says what it did NOT do, and why', () => {
  const [line] = describeSweep({ unseen: 3, skipped: 'incomplete', incompleteBecause: 'not-settled' })
  assert.match(line, /3 items were not seen/)
  assert.match(line, /nothing was marked gone because the scroll did not reach the end/)
})

test('singular and plural are both right', () => {
  assert.match(describeSweep({ unlisted: 1 })[0], /^1 item left this list and is kept/)
  assert.match(describeSweep({ unlisted: 2 })[0], /^2 items left this list and are kept/)
})

test('the mass-disappearance refusal tells the person to check the page', () => {
  assert.match(describeSweep({ unseen: 40, skipped: 'too-many-missing' })[0], /too many at once/)
})

test('coverage names at most three fields, worst first as given', () => {
  const [line] = describeCoverage({ drops: [
    { field: 'title', before: 100, after: 4 }, { field: 'metrics.views', before: 83, after: 0 },
    { field: 'byline.url', before: 67, after: 50 }, { field: 'thumb.url', before: 100, after: 90 },
  ] })
  assert.match(line, /title 100% → 4%, metrics\.views 83% → 0%, byline\.url 67% → 50%\./)
  assert.doesNotMatch(line, /thumb/)
})
