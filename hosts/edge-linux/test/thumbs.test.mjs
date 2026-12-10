/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The thumbnail cache is a fetcher driven by URLs that came from data, running on a machine
 * inside a home network. Most of these tests are the SSRF guard.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { thumbSource, cacheThumbs, cachedThumb } from '../driver/thumbs.mjs'

const it = (url, extra = {}) => ({ source: 'kleinanzeigen', sourceId: '123', thumb: { url }, ...extra })

test('allowlisted https CDN hosts are accepted [vision:edge-thumbs-ssrf]', () => {
  for (const u of [
    'https://img.kleinanzeigen.de/api/v1/prod-ads/images/ab/x.jpg?rule=$_59.AUTO',
    'https://makerworld.bblmw.com/makerworld/model/abc/cover.jpg',
    'https://i.ytimg.com/vi/abc/mqdefault.jpg',
  ]) assert.equal(thumbSource(it(u)).reason, null, u)
})

test('anything that could reach into the home network is refused [vision:edge-thumbs-ssrf]', () => {
  const cases = {
    'http://img.kleinanzeigen.de/x.jpg': 'not-https',
    'https://192.168.1.1/admin.png': 'host-not-allowed',
    'https://127.0.0.1:9222/json/list': 'port',
    'https://localhost/x.png': 'host-not-allowed',
    'https://user:pw@img.kleinanzeigen.de/x.jpg': 'userinfo',
    'https://img.kleinanzeigen.de.evil.example/x.jpg': 'host-not-allowed',
    'https://evilkleinanzeigen.de/x.jpg': 'host-not-allowed',
    'file:///etc/passwd': 'not-https',
    'not a url': 'unparseable',
  }
  for (const [u, reason] of Object.entries(cases)) assert.equal(thumbSource(it(u)).reason, reason, u)
})

test('the connector\'s derived URL is used when there is one', () => {
  const derive = (i) => `${i.thumb.url}?x-oss-process=image/resize,w_400`
  assert.equal(thumbSource(it('https://makerworld.bblmw.com/c.jpg'), derive).url,
    'https://makerworld.bblmw.com/c.jpg?x-oss-process=image/resize,w_400')
})

function fakeResponse({ status = 200, type = 'image/webp', bytes = 10 } = {}) {
  return {
    status,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) },
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  }
}

test('caches within the limit, skips what is cached, and refuses redirects and non-images [vision:edge-thumbs-ssrf]', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-thumbs-'))
  try {
    const items = [
      it('https://img.kleinanzeigen.de/a.jpg', { sourceId: 'a' }),
      it('https://img.kleinanzeigen.de/b.jpg', { sourceId: 'b' }),
      it('https://img.kleinanzeigen.de/c.jpg', { sourceId: 'c' }),
      it('https://img.kleinanzeigen.de/d.jpg', { sourceId: 'd' }),
      it('https://10.0.0.1/e.jpg', { sourceId: 'e' }),
    ]
    const calls = []
    const responses = {
      'https://img.kleinanzeigen.de/a.jpg': fakeResponse({ type: 'image/jpeg' }),
      'https://img.kleinanzeigen.de/b.jpg': fakeResponse({ status: 302 }),
      'https://img.kleinanzeigen.de/c.jpg': fakeResponse({ type: 'text/html' }),
    }
    const fetchImpl = async (url, init) => { calls.push([url, init.redirect]); return responses[url] }
    const r = await cacheThumbs(items, { dir, limit: 3, fetchImpl, sleep: async () => {} })

    assert.deepEqual(calls.map((c) => c[1]), ['manual', 'manual', 'manual'], 'redirects are never followed')
    assert.equal(r.fetched, 1)
    assert.equal(r.failed, 2)
    assert.equal(r.refused, 1, 'the private-address URL was never requested')
    assert.equal(r.pending, 1)
    assert.ok(existsSync(path.join(dir, 'kleinanzeigen', 'a.jpg')))
    assert.ok(cachedThumb(dir, items[0]))

    const again = await cacheThumbs(items.slice(0, 1), { dir, limit: 3, fetchImpl: async () => { throw new Error('should not fetch') }, sleep: async () => {} })
    assert.equal(again.fetched + again.failed, 0, 'a cached picture is not fetched again')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ids from data cannot escape the cache directory [vision:edge-thumbs-ssrf]', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-thumbs-'))
  try {
    const evil = { source: '../../etc', sourceId: '../passwd', thumb: { url: 'https://img.kleinanzeigen.de/z.png' } }
    await cacheThumbs([evil], { dir, fetchImpl: async () => fakeResponse({ type: 'image/png' }), sleep: async () => {} })
    const written = cachedThumb(dir, evil)
    assert.ok(written && path.resolve(written).startsWith(path.resolve(dir)), written)
    assert.equal(readFileSync(written).length, 10)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
