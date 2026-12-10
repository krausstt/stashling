/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import * as lib from '../../../packages/graph/src/index.js'
import { canonicalFor } from '../../../packages/connectors/src/index.js'
import { corpus } from '../../../packages/graph/bench/corpus.js'
import { buildSidecar, readPrevious, writeSidecar, viewOf } from '../driver/graphstep.mjs'

const items = corpus()
const T = 1761800000000

test('the sidecar carries everything the explorer shows, precomputed and explained [vision:edge-graph-after-sweep]', () => {
  const side = buildSidecar({ items, lib, canonicalFor, now: T, generation: 3 })
  assert.equal(side.type, 'stashling-graph')
  assert.equal(side.generation, 3)
  assert.equal(side.builtAt, T)
  const anyRelated = Object.values(side.related)[0]
  assert.ok(anyRelated.length > 0 && anyRelated.every((r) => r.why.length === r.types.length && r.why.every((w) => typeof w === 'string' && w)))
  assert.ok(side.stack.length > 0 && side.stack.length <= 7)
  assert.ok(side.communities.length > 0)
  assert.ok(side.features.every((f) => !('members' in f)), 'degrees only: member lists are rebuilt each time')
  assert.deepEqual(side.digest.arrived, [], 'a first build calls nothing new')
})

test('the next sweep reports what is new against the previous sidecar [vision:edge-graph-after-sweep]', () => {
  const before = buildSidecar({ items: items.filter((i) => i.source !== 'openbrowsertabs'), lib, canonicalFor, now: T, generation: 1 })
  const added = items.map((i) => (i.source === 'openbrowsertabs' ? { ...i, times: { ...i.times, firstSeenAt: T + 1000 } } : i))
  const after = buildSidecar({ items: added, lib, canonicalFor, previous: JSON.parse(JSON.stringify(before)), now: T + 5000, generation: 2 })
  assert.ok(after.digest.arrived.length > 0, 'the openbrowsertabs import arrived since the last build')
  assert.ok(after.digest.newConnections.length > 0 && after.digest.newConnections.every((e) => e.crossSource))
})

test('a torn or missing previous sidecar reads as "nothing to compare", never as an error [vision:edge-graph-after-sweep]', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-graph-'))
  try {
    assert.equal(readPrevious(path.join(dir, 'missing.json')), null)
    writeFileSync(path.join(dir, 'torn.json'), '{"type":"stashling-graph","edges":[')
    assert.equal(readPrevious(path.join(dir, 'torn.json')), null)
    const side = buildSidecar({ items, lib, canonicalFor, now: T })
    writeSidecar(path.join(dir, 'graph.json'), side)
    assert.equal(readPrevious(path.join(dir, 'graph.json')).generation, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('beside the full sidecar, a slim view for the explorer: everything it shows, none of the diff data [vision:edge-graph-after-sweep]', () => {
  const side = buildSidecar({ items: corpus(), lib, canonicalFor, now: 1, generation: 4 })
  const dir = mkdtempSync(path.join(tmpdir(), 'stash-view-'))
  try {
    writeSidecar(path.join(dir, 'graph.json'), side)
    const full = JSON.parse(readFileSync(path.join(dir, 'graph.json'), 'utf8'))
    const view = JSON.parse(readFileSync(path.join(dir, 'view.json'), 'utf8'))
    assert.ok(full.edges.length > 0 && full.nodes.length > 0, 'the next sweep still diffs against the full one')
    assert.deepEqual(view.edges, [])
    assert.equal(view.nodes, undefined)
    assert.equal(view.features, undefined)
    for (const k of ['type', 'version', 'generation', 'related', 'communities', 'digest', 'stack', 'stats']) assert.deepEqual(view[k], full[k], k)
    assert.ok(JSON.stringify(view).length < JSON.stringify(full).length / 2)
    assert.deepEqual(viewOf(side), view)
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
})