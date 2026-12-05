/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Diese Seite merken": any page, saved with one click, read from what its head says about
 * itself. Every page here is invented.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { normalize, userIntent, pageFromHead, tabsFromTargets } from '../src/openbrowsertabs.js'
import { forHost, openbrowsertabs } from '../src/index.js'
import { createItem } from '../../core/src/index.js'

const VIDEO = {
  url: 'https://mediathek.example/play/reportagen/demo-doku-100/demo-doku-100?q=demo',
  title: 'Demo-Doku | Mediathek',
  lang: 'de',
  metas: [
    { key: 'og:title', content: 'Haben jetzt alle Demo? – Doku' },
    { key: 'og:description', content: 'Eine erfundene Reportage über ein erfundenes Thema.' },
    { key: 'og:image', content: '/img/demo-doku.jpg' },
    { key: 'og:site_name', content: 'Demo Mediathek' },
    { key: 'og:type', content: 'video.episode' },
    { key: 'description', content: 'Zweite Beschreibung, die nicht gewinnt.' },
  ],
  ldjson: ['{"@context":"https://schema.org","@type":"VideoObject","name":"Demo-Doku","uploadDate":"2026-11-20T18:00:00+01:00"}', '{ broken'],
}

test('a saved page keeps what its head says: title, description, picture, site, date', () => {
  const raw = pageFromHead(VIDEO, { note: '  für  später ', capturedAt: 1000 })
  assert.equal(raw.type, 'page')
  assert.equal(raw.title, 'Haben jetzt alle Demo? – Doku', 'og:title over <title>')
  assert.equal(raw.description, 'Eine erfundene Reportage über ein erfundenes Thema.')
  assert.equal(raw.image, 'https://mediathek.example/img/demo-doku.jpg', 'a relative picture is made absolute')
  assert.equal(raw.siteName, 'Demo Mediathek')
  assert.equal(raw.publishedAt, Date.parse('2026-11-20T18:00:00+01:00'), 'from JSON-LD; a broken block is skipped')
  assert.equal(raw.price, null)

  const it = createItem(normalize(raw, { capturedAt: 1000 }))
  assert.deepEqual(it.lists, ['saved'])
  assert.equal(it.thumb.url, 'https://mediathek.example/img/demo-doku.jpg')
  assert.equal(it.summary, 'Eine erfundene Reportage über ein erfundenes Thema.')
  assert.equal(it.ext.page.via, 'extension')
  assert.equal(it.ext.host, 'mediathek.example')
  assert.equal(it.user?.note, undefined, 'the connector never writes the user zone')
  assert.deepEqual(userIntent(raw), { note: 'für später' })
})

test('[vision:obt-dedup-after-normalization] a saved page and the same page open as a tab are one item', () => {
  const page = normalize(pageFromHead(VIDEO, { capturedAt: 1 }), { capturedAt: 1 })
  const [tab] = tabsFromTargets([{ type: 'page', url: VIDEO.url, title: 'x' }])
  const asTab = normalize({ ...tab, type: 'tab', device: { id: 'p', label: 'p' }, capturedAt: 1 }, { capturedAt: 1 })
  assert.equal(page.sourceId, asTab.sourceId)
})

test('a product page gives its price; a page that says nothing about itself still keeps address and title', () => {
  const shop = pageFromHead({
    url: 'https://shop.example/p/lampe', title: 'Lampe',
    metas: [{ key: 'product:price:amount', content: '49,90' }, { key: 'product:price:currency', content: 'EUR' }],
  })
  assert.deepEqual(shop.price, { amount: 49.9, currency: 'EUR' })
  const ld = pageFromHead({ url: 'https://shop.example/p/b', title: 'B', ldjson: ['{"@graph":[{"@type":"Product","name":"B","offers":{"price":"12","priceCurrency":"EUR"},"image":["https://shop.example/b.jpg"]}]}'] })
  assert.deepEqual(ld.price, { amount: 12, currency: 'EUR' })
  assert.equal(ld.image, 'https://shop.example/b.jpg')

  const bare = createItem(normalize(pageFromHead({ url: 'https://plain.example/a/b-c', title: '' }, { capturedAt: 5 }), { capturedAt: 5 }))
  assert.equal(bare.title, 'b c', 'no title: the address in words')
  assert.equal(bare.thumb, null)
  assert.equal(bare.ext.page.description, null, 'absent stays null')
})

test('only http(s) pictures; the human\'s "why" reaches the user zone through the host, as an import', () => {
  const raw = pageFromHead({ url: 'https://a.example/', title: 'A', metas: [{ key: 'og:image', content: 'javascript:alert(1)' }] }, { note: 'Geschenkidee' })
  assert.equal(raw.image, null)
  const { partial, writer } = forHost(openbrowsertabs, raw, normalize(raw, { capturedAt: 1 }))
  assert.deepEqual(partial.user, { note: 'Geschenkidee' })
  assert.equal(writer, 'import')
  const quiet = pageFromHead({ url: 'https://a.example/', title: 'A' })
  assert.equal(forHost(openbrowsertabs, quiet, normalize(quiet, { capturedAt: 1 })).writer, 'connector')
})
