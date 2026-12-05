/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What happens after the captures, driven through a fake DevTools connection.
 *
 * The fake answers only what afterSweep asks: open a tab, report the extension id, hand back a
 * slim export. Everything after that — the change log, the graph, the pictures — runs for real
 * against temporary directories.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterSweep } from '../driver/collect.mjs'

const EXT = 'abcdefghijklmnopabcdefghijklmnop'
const GRAPH_SRC = fileURLToPath(new URL('../../../packages/graph/src', import.meta.url))

// Synthetic: one Merkliste ad, no picture, so the thumbnail step has nothing to fetch.
const EXPORT = [
  JSON.stringify({ type: 'meta', generation: 2 }),
  JSON.stringify({
    type: 'item', id: 'kleinanzeigen:1', source: 'kleinanzeigen', sourceId: '1', kind: 'listing',
    title: 'Retro Kappe', url: 'https://www.kleinanzeigen.de/s-anzeige/retro-kappe/1-1-1',
    canonicalUrl: 'https://www.kleinanzeigen.de/s-anzeige/1', times: { firstSeenAt: 1761800000000 },
  }),
].join('\n') + '\n'

function fakeCdp() {
  const listeners = new Map()
  return {
    on(method, fn) {
      listeners.set(method, [...(listeners.get(method) ?? []), fn])
      return () => listeners.set(method, (listeners.get(method) ?? []).filter((f) => f !== fn))
    },
    async attach() { return 'S1' },
    async send(method, params = {}) {
      if (method === 'Target.createTarget') return { targetId: 'T1' }
      if (method === 'Page.navigate') {
        setImmediate(() => { for (const fn of listeners.get('Page.loadEventFired') ?? []) fn({}, 'S1') })
        return {}
      }
      if (method === 'Runtime.evaluate') {
        const e = String(params.expression)
        if (e.includes('chrome?.runtime?.id')) return { result: { value: EXT } }
        if (e.includes('"exportAll"')) return { result: { value: { ok: true, text: EXPORT, count: 1 } } }
        return { result: { value: null } }
      }
      return {}
    },
  }
}

function cfgIn(dir, graphDir) {
  return {
    pageLoadTimeoutMs: 5000,
    enrich: [],
    latestFile: path.join(dir, 'exports', 'latest.jsonl'),
    historyDir: path.join(dir, 'history'),
    thumbsDir: path.join(dir, 'thumbs'),
    thumbsPerSweep: 0,
    graphFile: path.join(dir, 'graph', 'graph.json'),
    graphDir,
    extensionDir: path.join(dir, 'no-extension-here'),
  }
}

test('a broken graph step is reported on its own and never fails the sweep', async () => {
  // The graph is derived and disposable. If its failure counted as an after-sweep error, the
  // collect unit would go `failed` on every tick and upgrade-chrome.sh would call a good Chrome
  // upgrade broken — all over a sidecar the next sweep rewrites anyway.
  const dir = mkdtempSync(path.join(tmpdir(), 'stash-after-'))
  try {
    const out = await afterSweep(fakeCdp(), EXT, cfgIn(dir, path.join(dir, 'graph-not-installed')), [])
    assert.deepEqual(out.errors, [], 'the export and the change log worked; nothing failed that counts')
    assert.equal(out.latest?.count, 1)
    assert.ok(out.history, 'the change log still ran')
    assert.equal(out.graph, undefined)
    assert.match(String(out.graphError), /graph/i, 'kept visible for doctor.sh, in its own field')
    assert.equal(existsSync(path.join(dir, 'graph', 'graph.json')), false)

    // The control: with the graph installed, the same run writes it and reports no graph error.
    const ok = await afterSweep(fakeCdp(), EXT, cfgIn(dir, GRAPH_SRC), [])
    assert.deepEqual(ok.errors, [])
    assert.equal(ok.graphError, undefined)
    assert.equal(ok.graph?.items, 1)
    assert.ok(existsSync(path.join(dir, 'graph', 'graph.json')))
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
