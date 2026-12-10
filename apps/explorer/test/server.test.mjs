/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The explorer's server runs on the machine that holds every session cookie, beside a Chrome
 * that visits whatever your lists link to. These are its guards.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createHandler } from '../server.mjs'

async function withServer(fn, { graph = null, view = null, market = null } = {}) {
  const data = mkdtempSync(path.join(tmpdir(), 'stashling-explorer-'))
  if (graph != null) {
    mkdirSync(path.join(data, 'graph'), { recursive: true })
    writeFileSync(path.join(data, 'graph', 'graph.json'), graph)
    if (view != null) writeFileSync(path.join(data, 'graph', 'view.json'), view)
  }
  if (market != null) {
    mkdirSync(path.join(data, 'market'), { recursive: true })
    writeFileSync(path.join(data, 'market', 'market.json'), market)
  }
  mkdirSync(path.join(data, 'exports'), { recursive: true })
  mkdirSync(path.join(data, 'history'), { recursive: true })
  mkdirSync(path.join(data, 'thumbs', 'kleinanzeigen'), { recursive: true })
  writeFileSync(path.join(data, 'exports', 'latest.jsonl'), '{"type":"meta"}\n{"type":"item","id":"kleinanzeigen:1"}\n')
  writeFileSync(path.join(data, 'history', 'events-2026-10.jsonl'), '{"at":2,"id":"a","kind":"new"}\n')
  writeFileSync(path.join(data, 'history', 'events-2026-09.jsonl'), '{"at":1,"id":"b","kind":"new"}\n')
  writeFileSync(path.join(data, 'history', 'state.json'), '{"secret":"not served"}')
  writeFileSync(path.join(data, 'thumbs', 'kleinanzeigen', '1.webp'), Buffer.from([1, 2, 3]))

  const server = createServer()
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()
  server.on('request', createHandler({ dataDir: data, port }))
  // node:http, not fetch: fetch treats Host as a forbidden header and silently sends the real
  // one, so a fetch-based test of the rebinding guard passes without ever exercising it.
  // Bodies are always read to the end, so no file stream is left open on the server.
  const get = (p, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: p, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const body = Buffer.concat(chunks)
        resolve({ status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] ?? null }, text: async () => body.toString('utf8') })
      })
    })
    req.on('error', reject)
    req.end()
  })
  try {
    await fn({ get, port })
  } finally {
    server.closeAllConnections?.()
    await new Promise((r) => server.close(r))
    // Windows holds a just-written file briefly (indexer, scanner); retry rather than flake.
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
}

test('serves the page with a strict CSP and nosniff [vision:exp-server-hardening]', () => withServer(async ({ get }) => {
  const r = await get('/')
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/)
  assert.doesNotMatch(r.headers.get('content-security-policy'), /unsafe-inline/)
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  assert.match(await r.text(), /Stashling Explorer/)
}))

test('serves the collection and the change log, months in order', () => withServer(async ({ get }) => {
  const items = await get('/data/items')
  assert.equal(items.status, 200)
  assert.match(await items.text(), /kleinanzeigen:1/)
  const events = (await (await get('/data/events')).text()).trim().split('\n').map((l) => JSON.parse(l).at)
  assert.deepEqual(events, [1, 2])
}))

test('no graph yet is a plain 404, not an error — the graph is optional [vision:exp-graph-sidecar-optional]', () => withServer(async ({ get }) => {
  // Items first: a streamed file closes just after its response ends, and on Windows the
  // temp-dir cleanup races that close if a file response is the last request.
  assert.equal((await get('/data/items')).status, 200, 'everything else works')
  assert.equal((await get('/data/graph')).status, 404)
}))

test('serves the graph sidecar the box wrote, behind the same guards', () => withServer(async ({ get }) => {
  const r = await get('/data/graph')
  assert.equal(r.status, 200)
  assert.equal(JSON.parse(await r.text()).type, 'stashling-graph')
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await get('/data/graph', { host: 'evil.example:80' })).status, 421, 'the rebinding guard covers it too')
  assert.equal((await get('/data/graph', {}, 'POST')).status, 405)
}, { graph: '{"type":"stashling-graph","edges":[]}' }))

test('no market yet is a plain 404 as well — the market sidecar is optional', () => withServer(async ({ get }) => {
  assert.equal((await get('/data/items')).status, 200, 'everything else works')
  assert.equal((await get('/data/market')).status, 404)
}))

test('serves the market sidecar the box wrote, behind the same guards', () => withServer(async ({ get }) => {
  const r = await get('/data/market')
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(JSON.parse(await r.text()).type, 'stashling-market')
  assert.equal((await get('/data/market', { host: 'evil.example:80' })).status, 421, 'the rebinding guard covers it too')
  assert.equal((await get('/data/market', {}, 'POST')).status, 405)
}, { market: '{"type":"stashling-market","groups":[]}' }))

test('serves a cached thumbnail by source and id', () => withServer(async ({ get }) => {
  const r = await get('/thumbs/kleinanzeigen/1')
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/webp')
  assert.equal((await get('/thumbs/kleinanzeigen/2')).status, 404)
}))

test('a foreign Host header is refused — the DNS-rebinding guard [vision:exp-server-hardening]', () => withServer(async ({ get }) => {
  const r = await get('/data/items', { host: 'evil.example:80' })
  assert.equal(r.status, 421)
}))

test('only GET and HEAD [vision:exp-server-hardening]', () => withServer(async ({ get }) => {
  assert.equal((await get('/data/items', {}, 'POST')).status, 405)
  assert.equal((await get('/data/items', {}, 'HEAD')).status, 200)
}))

test('nothing outside the public directory or the three data routes is reachable [vision:exp-server-hardening]', () => withServer(async ({ get }) => {
  for (const p of ['/../server.mjs', '/%2e%2e/server.mjs', '/history/state.json', '/data/state', '/thumbs/../exports/latest.jsonl',
    '/thumbs/kleinanzeigen/..%2f..%2fexports%2flatest', '/lib/../../server.mjs']) {
    const r = await get(p)
    assert.notEqual(r.status, 200, p)
  }
}))

test('the slim view is served when the box wrote one; the full sidecar otherwise', () => withServer(async ({ get }) => {
  // Last request is not a streamed file: Windows' temp cleanup races a file stream's close.
  assert.equal((await get('/data/items')).status, 200)
  const g = JSON.parse(await (await get('/data/graph')).text())
  assert.equal(g.view, true)
  assert.equal((await get('/data/nothing')).status, 404)
}, { graph: '{"type":"stashling-graph","edges":[{"src":"a","dst":"b"}]}', view: '{"type":"stashling-graph","edges":[],"view":true}' }))
test('the picture-cache index counts files per cached source, never names one [vision:exp-thumbs-index]', () => withServer(async ({ get }) => {
  const r = await get('/data/thumbs-index')
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8')
  const body = await r.text()
  assert.deepEqual(JSON.parse(body), { type: 'stashling-thumbs-index', version: 1, sources: { kleinanzeigen: 1 } })
  assert.doesNotMatch(body, /1\.webp/, 'counts only')
  assert.equal((await get('/data/thumbs-index', { host: 'evil.example:80' })).status, 421, 'the rebinding guard covers it too')
  assert.equal((await get('/data/thumbs-index', {}, 'POST')).status, 405)
}))