/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coverageDrops } from '../src/index.js'

const row = (field, percent) => ({ field, percent })

test('a first run reports no drops: there is nothing to compare with', () => {
  assert.deepEqual(coverageDrops(null, [row('title', 50)]), [])
})

test('a field that fell by at least 5 points is reported, worst first', () => {
  const d = coverageDrops(
    [row('title', 100), row('byline.url', 97), row('metrics.views', 100)],
    [row('title', 4), row('byline.url', 95), row('metrics.views', 80)],
  )
  assert.deepEqual(d.map((x) => x.field), ['title', 'metrics.views'], 'a 2-point wobble is churn')
  assert.equal(d[0].delta, -96)
})

test('a metric that stopped arriving entirely is a drop to 0, not a non-event', () => {
  const d = coverageDrops([row('metrics.views', 83)], [])
  assert.deepEqual(d, [{ field: 'metrics.views', before: 83, after: 0, delta: -83 }])
})

test('improvements and unmeasured fields are not drops', () => {
  assert.deepEqual(coverageDrops([row('title', 50), row('summary', null)], [row('title', 90), row('summary', 0)]), [])
})
