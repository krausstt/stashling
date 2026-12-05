/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The market step: the kleinanzeigen market plugin run after a sweep, its sidecar written next
 * to the graph's, and its failures kept out of the sweep's verdict exactly like the graph's.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as lib from '../../../packages/connectors/src/plugins/kleinanzeigen-market.js'
import { afterSweep, loadConfig } from '../driver/collect.mjs'
import {
  buildMarketSidecar, defaultMarketFile, readJsonInput, readPreviousMarket, readPriceEvents, writeMarket,
} from '../driver/marketstep.mjs'

const FIX = JSON.parse(readFileSync(new URL('../../../fixtures/kleinanzeigen-market/ads.fixture.json', import.meta.url), 'utf8'))
const EXTENSION = fileURLToPath(new URL('../../../extension', import.meta.url))
const GRAPH_SRC = fileURLToPath(new URL('../../../packages/graph/src', import.meta.url))
const EXT = 'abcdefghijklmnopabcdefghijklmnop'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'stashling-market-'))
const rm = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })

test('the sidecar carries the market the explorer shows; alerts after the previous build are new', () => {
  const first = buildMarketSidecar({ items: FIX.items, lib, events: FIX.events, now: FIX.now, generation: 4 })
  assert.deepEqual([first.type, first.generation, first.builtAt], ['stashling-market', 4, FIX.now])
  assert.ok(first.groups.length > 0 && first.alerts.length > 0)
  assert.ok(first.alerts.every((a) => a.isNew === false), 'a first build calls nothing new')
  const next = buildMarketSidecar({ items: FIX.items, lib, events: FIX.events, previous: { builtAt: FIX.since }, now: FIX.now })
  assert.deepEqual(next.alerts.filter((a) => a.isNew).map((a) => a.id), ['kleinanzeigen:1000000002'])
  assert.throws(() => buildMarketSidecar({ items: [], lib }), /pass `now`/)
})

test('on the box, price groups split by spec and every ad carries its spec [vision:gk-spec-price-group-split]', () => {
  const side = buildMarketSidecar({ items: FIX.items, lib, now: FIX.now })
  assert.equal(side.settings.splitBySpec, true, 'the box default')
  assert.equal(buildMarketSidecar({ items: FIX.items, lib, now: FIX.now, splitBySpec: false }).settings.splitBySpec, false)
  const ka = FIX.items.filter((i) => i.source === 'kleinanzeigen')
  assert.ok(ka.every((i) => side.byItem[i.id].spec?.v === 1), 'byItem[id].spec on every ad')
  assert.equal(typeof side.stats.specs.withProductKey, 'number')
})

test('a torn or missing previous sidecar reads as "nothing is new", never as an error', () => {
  const dir = tmp()
  try {
    assert.equal(readPreviousMarket(path.join(dir, 'missing.json')), null)
    writeFileSync(path.join(dir, 'torn.json'), '{"type":"stashling-market","groups":[')
    assert.equal(readPreviousMarket(path.join(dir, 'torn.json')), null)
    writeFileSync(path.join(dir, 'graph.json'), '{"type":"stashling-graph"}')
    assert.equal(readPreviousMarket(path.join(dir, 'graph.json')), null, 'another sidecar is not a previous market')
    const file = path.join(dir, 'market', 'market.json')
    writeMarket(file, buildMarketSidecar({ items: FIX.items, lib, now: FIX.now, generation: 2 }))
    assert.equal(readPreviousMarket(file).generation, 2)
  } finally { rm(dir) }
})

test('price events come from the change log; a torn tail and other events are skipped', () => {
  const dir = tmp()
  try {
    assert.deepEqual(readPriceEvents(path.join(dir, 'none')), [])
    writeFileSync(path.join(dir, 'events-2025-09.jsonl'), `${JSON.stringify(FIX.events[0])}\n`)
    writeFileSync(path.join(dir, 'events-2025-10.jsonl'), [
      JSON.stringify({ at: 1, id: 'kleinanzeigen:1000000099', kind: 'new' }),
      JSON.stringify({ at: 2, id: 'kleinanzeigen:1000000099', kind: 'metric', key: 'distanceKm', from: 1, to: 2 }),
      JSON.stringify(FIX.events[1]),
      '{"at":3,"id":"kleinanzeigen:1000000098","kind":"metric","key":"priceCents","fr',
    ].join('\n'))
    writeFileSync(path.join(dir, 'state.json'), '{"priceCents":1}')
    assert.deepEqual(readPriceEvents(dir), [FIX.events[0], FIX.events[1]], 'months in order, price changes only')
  } finally { rm(dir) }
})

test('the owner\'s inputs are optional, but a configured one that cannot be read is an error', () => {
  const dir = tmp()
  try {
    assert.equal(readJsonInput(null, 'marketRulesFile'), null)
    assert.throws(() => readJsonInput(path.join(dir, 'market-rules.json'), 'marketRulesFile'), /marketRulesFile .* is unreadable/)
    writeFileSync(path.join(dir, 'market-rules.json'), JSON.stringify(lib.EXAMPLE_RULES))
    assert.deepEqual(readJsonInput(path.join(dir, 'market-rules.json'), 'marketRulesFile').rules.length, lib.EXAMPLE_RULES.rules.length)
  } finally { rm(dir) }
})

test('marketFile defaults next to graphFile; an explicit one wins', () => {
  const dir = tmp()
  try {
    const base = { profileDir: '/p', targets: [{ name: 'a', url: 'https://x.test/', minRows: 1 }] }
    const file = path.join(dir, 'c.json')
    writeFileSync(file, JSON.stringify(base))
    assert.equal(loadConfig(file).marketFile, path.join('/var/lib/stashling', 'market', 'market.json'))
    writeFileSync(file, JSON.stringify({ ...base, graphFile: '/srv/state/graph/graph.json' }))
    assert.equal(loadConfig(file).marketFile, defaultMarketFile('/srv/state/graph/graph.json'))
    assert.equal(loadConfig(file).marketRulesFile, null, 'no rules file unless configured')
    writeFileSync(file, JSON.stringify({ ...base, marketFile: '/elsewhere/m.json' }))
    assert.equal(loadConfig(file).marketFile, '/elsewhere/m.json')
  } finally { rm(dir) }
})

// The same fake DevTools connection as aftersweep.test.mjs, answering with the market fixture.
const EXPORT = [JSON.stringify({ type: 'meta', generation: 5 }), ...FIX.items.map((i) => JSON.stringify(i))].join('\n') + '\n'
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
        if (e.includes('"exportAll"')) return { result: { value: { ok: true, text: EXPORT, count: FIX.items.length } } }
        return { result: { value: null } }
      }
      return {}
    },
  }
}
// Each run its own export file: four runs renaming over one file in quick succession trip a Windows
// EPERM (a scanner holding the fresh file), which is the host's weather, not this step's behaviour.
let run = 0
const cfgIn = (dir, over = {}) => ({
  pageLoadTimeoutMs: 5000,
  enrich: [],
  latestFile: path.join(dir, `exports-${++run}`, 'latest.jsonl'),
  historyDir: path.join(dir, 'history'),
  thumbsDir: path.join(dir, 'thumbs'),
  thumbsPerSweep: 0,
  graphFile: path.join(dir, 'graph', 'graph.json'),
  graphDir: GRAPH_SRC,
  extensionDir: EXTENSION,
  ...over,
})

test('after a sweep the market is written next to the graph; a broken market step never fails the sweep', async () => {
  const dir = tmp()
  const marketFile = path.join(dir, 'market', 'market.json')
  try {
    const ok = await afterSweep(fakeCdp(), EXT, cfgIn(dir), [])
    assert.deepEqual(ok.errors, [])
    assert.equal(ok.marketError, undefined)
    assert.equal(ok.market?.rules, 'example')
    assert.ok(ok.market.groups > 0)
    const written = JSON.parse(readFileSync(marketFile, 'utf8'))
    assert.deepEqual([written.type, written.generation], ['stashling-market', 5])
    assert.ok(ok.graph, 'the graph step ran too, unaffected')

    // A rules file that is configured but missing: the step fails on its own, the sweep does not,
    // and the last good sidecar stays where the explorer reads it.
    const broken = await afterSweep(fakeCdp(), EXT, cfgIn(dir, { marketRulesFile: path.join(dir, 'nope.json') }), [])
    assert.deepEqual(broken.errors, [], 'nothing failed that counts')
    assert.match(String(broken.marketError), /marketRulesFile/)
    assert.equal(broken.market, undefined)
    assert.equal(JSON.parse(readFileSync(marketFile, 'utf8')).builtAt, written.builtAt, 'the previous market is kept')

    // The owner's own rules file is used when it is there.
    mkdirSync(path.join(dir, 'etc'), { recursive: true })
    writeFileSync(path.join(dir, 'etc', 'market-rules.json'), JSON.stringify({ schema: 1, rules: [{ key: 'tisch', label: 'Tische', cat: 'home', match: 'tisch' }] }))
    const own = await afterSweep(fakeCdp(), EXT, cfgIn(dir, { marketRulesFile: path.join(dir, 'etc', 'market-rules.json') }), [])
    assert.deepEqual([own.marketError, own.market?.rules], [undefined, 'file'])

    // Without the plugin installed at all, the same: a warning field, not an error.
    const none = await afterSweep(fakeCdp(), EXT, cfgIn(dir, { extensionDir: path.join(dir, 'no-extension-here') }), [])
    assert.deepEqual(none.errors, [])
    assert.ok(none.marketError)
    assert.ok(existsSync(marketFile))
  } finally { rm(dir) }
})
