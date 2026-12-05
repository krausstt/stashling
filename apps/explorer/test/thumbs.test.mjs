/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Where a thumbnail comes from (public/lib/thumbs.js), on synthetic data only.

import test from 'node:test'
import assert from 'node:assert/strict'

import { parseThumbIndex, thumbStats, thumbRoute, noteThumb, MISS_LIMIT } from '../public/lib/thumbs.js'

test('with the index, a source the cache does not hold never asks it [vision:exp-thumbs-index]', () => {
  const index = parseThumbIndex(JSON.stringify({ type: 'stashling-thumbs-index', version: 1, sources: { alpha: 12, beta: 0 } }))
  assert.deepEqual(index, { alpha: 12 })
  const stats = thumbStats()
  // 50 cards of an uncached source: 50 remote, 0 cache requests, so 0 404s.
  const routes = Array.from({ length: 50 }, () => thumbRoute('gamma', index, stats))
  assert.ok(routes.every((r) => r === 'remote'))
  assert.equal(thumbRoute('beta', index, stats), 'remote', 'an empty cache dir is no cache')
  assert.equal(thumbRoute('alpha', index, stats), 'cache')
  // A cached source keeps the cache through a few misses, as long as it ever hit…
  noteThumb(stats, 'alpha', 'hit')
  for (let i = 0; i < 20; i++) noteThumb(stats, 'alpha', 'miss')
  assert.equal(thumbRoute('alpha', index, stats), 'cache')
  // …but one that only ever missed is treated as uncached after MISS_LIMIT.
  const fresh = thumbStats()
  for (let i = 0; i < MISS_LIMIT; i++) noteThumb(fresh, 'alpha', 'miss')
  assert.equal(thumbRoute('alpha', index, fresh), 'remote')
  for (const bad of ['{nope', '{"type":"other","sources":{}}', '{"type":"stashling-thumbs-index","sources":[1]}']) assert.equal(parseThumbIndex(bad), null)
})

test('without the index, one probe per source decides; the remote fallback is never a hit [vision:exp-thumbs-index]', () => {
  const stats = thumbStats()
  // First picture of a source probes; the rest wait on the platform until it answers.
  assert.equal(thumbRoute('alpha', null, stats), 'cache')
  assert.equal(thumbRoute('alpha', null, stats), 'remote')
  assert.equal(thumbRoute('alpha', null, stats), 'remote')
  // The probe missed (its remote fallback then loads — and is NOT reported as a hit).
  noteThumb(stats, 'alpha', 'miss')
  const after = Array.from({ length: 30 }, () => thumbRoute('alpha', null, stats))
  assert.ok(after.every((r) => r === 'remote'), 'a source with a miss and no hit goes straight to remote')
  // Another source whose probe hits opens the cache for all its pictures.
  assert.equal(thumbRoute('beta', null, stats), 'cache')
  noteThumb(stats, 'beta', 'hit')
  assert.ok(Array.from({ length: 10 }, () => thumbRoute('beta', null, stats)).every((r) => r === 'cache'))
})
