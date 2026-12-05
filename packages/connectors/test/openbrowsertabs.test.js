/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The openbrowsertabs connector, against the vision criteria in docs/VISION.md.
 *
 * openbrowsertabs' promise is "a second brain for the tabs you never close": what you shared is
 * kept forever and is useful at every later sighting. For Stashling that means three things a
 * test can check — the export round-trips into Items without losing the human's answers, the
 * same link never becomes two things, and a link into a collected site IS that site's item.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import obt, {
  parseList, normalize, userIntent, looksLikeObtExport, extractUrls, titleFromUrl, lead, REACTIONS,
  tabsFromTargets, readTabsInput, tabsListId, TABS_SNAPSHOT_TYPE,
} from '../src/openbrowsertabs.js'
import { connectors, canonicalFor, forHost } from '../src/index.js'
import * as yt from '../src/youtube.js'
import * as mw from '../src/makerworld.js'
import * as ka from '../src/kleinanzeigen.js'
import { createItem, validateItem, validateConnector, toJsonl } from '../../core/src/index.js'

const fx = (p) => readFileSync(fileURLToPath(new URL(`../../../fixtures/${p}`, import.meta.url)), 'utf8')
const EXPORT = fx('openbrowsertabs/export.fixture.jsonl')
const LINKS = fx('openbrowsertabs/links.fixture.txt')
const T = 1761800000000

const itemsOf = (text) => parseList(text).map((r) => createItem(normalize(r, { capturedAt: T })))

test('[vision:obt-registered-statically] a fourth static connector that validates', () => {
  assert.deepEqual(validateConnector(obt), [])
  assert.deepEqual(connectors.map((c) => c.id), ['youtube', 'makerworld', 'kleinanzeigen', 'openbrowsertabs'])
  assert.equal(obt.match('https://github.com/x/y'), false, 'it never claims a live tab')
})

test('[vision:obt-import-interchange-v7] every node line becomes a valid link Item', () => {
  const items = itemsOf(EXPORT)
  assert.ok(items.length >= 10)
  for (const i of items) {
    assert.deepEqual(validateItem(i), [], `${i.id}: ${validateItem(i).join('; ')}`)
    assert.equal(i.kind, 'link')
    assert.equal(i.source, 'openbrowsertabs')
    assert.match(i.sourceId, /^[0-9a-f]{16}$/, 'identity is the URL hash, never the phone\'s row id')
    assert.deepEqual(i.lists, ['saved'])
    assert.equal(i.user && Object.keys(i.user).length, 0, 'normalize never writes the user zone')
  }
  const guide = items.find((i) => i.title.startsWith('How to dry filament'))
  assert.equal(guide.times.firstSeenAt, 1761300000000, 'saved_at is when it was first seen')
  assert.match(guide.summary, /^Filament drying temperatures/)
  assert.deepEqual(guide.categories, ['blog'])
  assert.equal(guide.raw.contentType, 'application/json', 'the export line is kept verbatim as raw')
})

test('[vision:obt-ignore-unknown-lines] cloud-batch edge lines are skipped, not failed', () => {
  const raws = parseList(EXPORT)
  assert.ok(raws.every((r) => r.type === 'node'))
  assert.ok(EXPORT.includes('"type":"edge"'))

  // The fixture carries only meta, node and edge. Every other record type the schema names, plus
  // one from a future schema and a torn line, must be skipped without costing the node after it.
  const mixed = [
    '{"type":"meta","schema":7,"exported_at":1761800000000,"count":2}',
    '{"type":"node","id":1,"kind":"link","key":"https://synthetic.example/first","label":"First"}',
    '{"type":"attr","node":1,"key":"topic","value":"workshop","source":"cloud_batch","created_at":1761800000000}',
    '{"type":"edge","from":1,"to":2,"kind":"similar_to","weight":0.4,"source":"local_rules"}',
    '{"type":"cluster","id":"c1","label":"Werkstatt","members":[1,2]}',
    '{"type":"vocab","term":"klipper","kind":"standard"}',
    '{"type":"somethingNew","payload":{"x":1}}',
    '{"type":"node","id":3,"kind":"note","key":"not-a-link","label":"a note, not a link"}',
    '{"type":"node", torn',
    '{"type":"node","id":2,"kind":"link","key":"https://synthetic.example/second","label":"Second"}',
  ].join('\n')
  assert.equal(looksLikeObtExport(mixed), true)
  const items = itemsOf(mixed)
  assert.deepEqual(items.map((i) => i.title), ['First', 'Second'])
  for (const i of items) assert.deepEqual(validateItem(i), [])
})

test('[vision:obt-dedup-after-normalization] keys that differ only by tracking, www or slash are one link', () => {
  const items = itemsOf(EXPORT)
  const drying = items.filter((i) => i.canonicalUrl.startsWith('https://blog.example.org/2026/filament-drying-guide'))
  assert.equal(drying.length, 1)
  assert.equal(drying[0].title, 'How to dry filament properly · Example Blog', 'first occurrence wins, as LinkParser does')
  // 12 node lines, one pair collapses.
  assert.equal(items.length, 11)

  // The fixture pair differs by tracking only. One page reached four ways — tracking parameters,
  // Google's AMP wrapper, www. and a trailing slash — is still one link, and the first sighting
  // wins.
  const node = (id, key) => JSON.stringify({ type: 'node', id, kind: 'link', key, label: `seen as #${id}` })
  const quartet = [
    '{"type":"meta","schema":7,"exported_at":1761800000000,"count":4}',
    node(1, 'https://news.example.org/2026/printer-review?utm_source=share&utm_medium=android'),
    node(2, 'https://www.google.com/amp/s/news.example.org/2026/printer-review.amp'),
    node(3, 'https://www.news.example.org/2026/printer-review'),
    node(4, 'https://news.example.org/2026/printer-review/'),
  ].join('\n')
  const one = itemsOf(quartet)
  assert.equal(one.length, 1, one.map((i) => i.canonicalUrl).join(' | '))
  assert.equal(one[0].canonicalUrl, 'https://news.example.org/2026/printer-review')
  assert.equal(one[0].title, 'seen as #1')
})

test('[vision:obt-reaction-and-note] the human\'s answers go to the host, sanitised, never via normalize', () => {
  const raws = parseList(EXPORT)
  const byKey = (k) => raws.find((r) => r.node.key.includes(k))
  assert.deepEqual(userIntent(byKey('youtu.be')), { reaction: 'build', note: 'für die Werkbank' })
  // An unknown reaction is dropped (openbrowsertabs' sanitize); the note is collapsed.
  assert.deepEqual(userIntent(byKey('whisper-tiny-de')), { note: 'ASR für Deutsch' })
  assert.deepEqual(userIntent(byKey('silica-gel')), { summary: 'Für die Filamentbox, siehe Trocknungs-Guide' })
  assert.equal(userIntent(byKey('voron-mods')), null)
  const long = { type: 'node', node: { note: 'x'.repeat(9000) } }
  assert.equal(userIntent(long).note.length, 280)
  assert.deepEqual(REACTIONS, ['idea', 'understand', 'build', 'reference', 'now'])
})

test('an openbrowsertabs export is not mistaken for Stashling interchange, and vice versa', () => {
  assert.equal(looksLikeObtExport(EXPORT), true)
  const stashling = toJsonl({ items: itemsOf(EXPORT).slice(0, 1), attrs: [], meta: { generation: 1 } })
  assert.equal(looksLikeObtExport(stashling), false)
  assert.equal(looksLikeObtExport('https://example.com'), false)
  assert.equal(looksLikeObtExport(''), false)
})

test('a pasted list follows LinkParser: trailing punctuation trimmed, duplicates collapsed', () => {
  assert.deepEqual(extractUrls('see https://a.example/x. and https://b.example/y, ok;'), ['https://a.example/x', 'https://b.example/y'])
  const items = itemsOf(LINKS)
  assert.deepEqual(items.map((i) => i.canonicalUrl), [
    'https://example.com/Some/Path?id=42',
    'https://github.com/synthorg/klipper-macros',
    'https://example.org/news/story?id=7',
    'https://rezepte.example.de/apfel-zimt-kuchen-mit-streuseln',
  ])
  assert.equal(items[3].title, 'apfel zimt kuchen mit streuseln')
  assert.equal(titleFromUrl('https://example.com/'), 'example.com')
  assert.equal(titleFromUrl('https://example.com/%E0%A4%A'), '%E0%A4%A', 'a malformed escape does not throw')
})

test('lead keeps whole sentences and never cuts mid-word', () => {
  assert.equal(lead('One. Two. Three.', 10), 'One. Two.')
  assert.equal(lead('a '.repeat(400), 20).endsWith('…'), true)
  assert.equal(lead(''), '')
})

// ── identity across sources ─────────────────────────────────────────────────────────────────

test('[vision:core-cross-source-same-node] a link shared from the phone IS the collected item', () => {
  // YouTube: a youtu.be share and a /shorts/ link land on Watch Later's identity.
  const wl = yt.parseList(fx('youtube/watch-later.fixture.html'), { url: 'https://www.youtube.com/playlist?list=WL' })
    .map((r) => createItem(yt.normalize(r, { list: 'watch-later' })))
  const ytIds = new Set(wl.map((i) => i.canonicalUrl))
  assert.ok(ytIds.has(canonicalFor('https://youtu.be/vidAAAAAAAA?si=SynthShare01')))
  assert.ok(ytIds.has(canonicalFor('https://www.youtube.com/shorts/vidDDDDDDDD')))

  // MakerWorld: a German-locale link lands on the model's locale-free identity.
  const design = createItem(mw.normalize(mw.parseDetail(fx('makerworld/detail.fixture.html')), {}))
  assert.equal(canonicalFor('https://makerworld.com/de/models/9000001-hex-bit-caddy'), design.canonicalUrl)

  // Kleinanzeigen: a different slug, different trailing numbers and tracking — the same ad.
  const [tile] = ka.parseList(fx('kleinanzeigen/merkliste-new.fixture.html'), { url: 'https://www.kleinanzeigen.de/m-merkliste.html' })
  const ad = createItem(ka.normalize(tile, { list: 'watchlist' }))
  assert.equal(canonicalFor('https://www.kleinanzeigen.de/s-anzeige/drucker-x-pro/1000000001-999-111?utm_source=share'), ad.canonicalUrl)

  // Anything no connector owns falls back to the generic normaliser.
  assert.equal(canonicalFor('https://www.Example.COM/a/?utm_source=x'), 'https://example.com/a')
})

test('canonicalize returns null for what a connector does not own', () => {
  for (const c of connectors.filter((x) => x.canonicalize)) {
    assert.equal(c.canonicalize('https://example.com/whatever'), null, c.id)
    assert.equal(c.canonicalize('not a url'), null, c.id)
  }
  assert.equal(yt.default.canonicalize('https://www.youtube.com/playlist?list=WL'), null, 'a playlist is not a video')
  assert.equal(ka.default.canonicalize('https://www.kleinanzeigen.de/s-macbook/k0'), null, 'a search is not an ad')
})

test('forHost is the one rule both file hosts apply: owner identity for links, intent as an import', () => {
  const [raw] = parseList(EXPORT)
  const partial = normalize(raw, { capturedAt: T })
  const before = JSON.stringify(partial)
  const out = forHost(obt, raw, partial)
  assert.equal(JSON.stringify(partial), before, 'the partial it was given is left alone')
  assert.equal(out.partial.canonicalUrl, 'https://youtube.com/watch?v=vidAAAAAAAA')
  assert.deepEqual(out.partial.user, { reaction: 'build', note: 'für die Werkbank' })
  assert.equal(out.writer, 'import', 'only the import writer may bring user keys in')

  // No intent: the connector stays the writer and the user zone is not invented.
  const plain = parseList('https://youtu.be/vidAAAAAAAA')[0]
  const p = forHost(obt, plain, normalize(plain, {}))
  assert.equal(p.writer, 'connector')
  assert.equal(p.partial.user, undefined)

  // A site item keeps its connector's own identity; only links are re-resolved.
  const video = { kind: 'video', url: 'https://youtu.be/vidAAAAAAAA', canonicalUrl: 'kept' }
  assert.equal(forHost(yt.default, {}, video).partial.canonicalUrl, 'kept')
})

test('a playlist or channel embed is not a video, so it never becomes a fake watch?v= identity', () => {
  // `videoseries` and `live_stream` are YouTube's placeholders for "a playlist" and "this
  // channel's live stream". Both are 11 characters, exactly like a real id, so the id pattern
  // alone cannot tell them apart; read as videos, every embedded playlist on the web is one node.
  for (const u of [
    'https://www.youtube.com/embed/videoseries?list=PLsynthA0000000001',
    'https://www.youtube-nocookie.com/embed/videoseries?list=PLsynthB0000000002',
    'https://www.youtube.com/v/videoseries?list=PLsynthA0000000001',
    'https://www.youtube.com/embed/live_stream?channel=UCsynth00000000000000001',
  ]) {
    assert.equal(yt.default.canonicalize(u), null, u)
    assert.doesNotMatch(canonicalFor(u), /watch\?v=/, u)
  }
  // A real embedded video is still that video, playlist context or not.
  assert.equal(canonicalFor('https://www.youtube.com/embed/vidAAAAAAAA?list=PLsynthA0000000001'), 'https://youtube.com/watch?v=vidAAAAAAAA')
})

test('a MakerWorld model is its modelId: any slug, no slug or any locale is one identity', () => {
  // A shared link often has no slug, and a renamed model has a new one; neither is a new model.
  const design = createItem(mw.normalize(mw.parseDetail(fx('makerworld/detail.fixture.html')), {}))
  assert.equal(design.canonicalUrl, 'https://makerworld.com/models/9000001')
  for (const u of [
    'https://makerworld.com/models/9000001?appSharePlatform=copy',
    'https://makerworld.com/en/models/9000001-hex-bit-caddy',
    'https://www.makerworld.com/de/models/9000001-hex-bit-caddy-v2#profileId-1',
  ]) assert.equal(canonicalFor(u), design.canonicalUrl, u)
  // The fetchable address keeps its slug; only the identity drops it.
  assert.equal(design.url, 'https://makerworld.com/en/models/9000001-hex-bit-caddy')

  const [card] = mw.parseList(fx('makerworld/listing.fixture.html'), { url: 'https://makerworld.com/en/@someone/likes' })
  const liked = createItem(mw.normalize(card, { list: 'likes' }))
  assert.equal(liked.canonicalUrl, `https://makerworld.com/models/${liked.sourceId}`)
  assert.match(liked.url, new RegExp(`/models/${liked.sourceId}-[a-z]`), 'card url keeps the slug')
})

// ── open tabs (stashling tabs) ──────────────────────────────────────────────────────────────

const JSON_LIST = fx('openbrowsertabs/devtools-json-list.fixture.json')
const SNAP = {
  type: TABS_SNAPSHOT_TYPE,
  version: 1,
  capturedAt: T,
  complete: true,
  device: { id: 'test-phone', label: 'Test Phone', manufacturer: 'Example', model: 'TP1' },
  browser: { package: 'com.android.chrome', product: 'Chrome/1.0', socket: 'chrome_devtools_remote' },
  via: 'adb',
  tabs: [
    { position: 1, title: 'Synthetic headline', url: 'https://news.example.test/a?utm_source=x', favicon: 'https://news.example.test/f.ico' },
    { position: 2, title: '', url: 'https://recipes.example.test/apfel-zimt-kuchen', favicon: null },
    { position: 3, title: 'Synthetic headline, again', url: 'https://www.news.example.test/a/', favicon: null },
  ],
}

test('a DevTools /json/list keeps only http(s) page tabs, in order, with a title for each', () => {
  const tabs = tabsFromTargets(JSON.parse(JSON_LIST))
  assert.equal(tabs.length, 9, 'chrome://, about:, content:, a service worker and an iframe are not tabs')
  assert.deepEqual(tabs.map((t) => t.position), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.ok(tabs.every((t) => /^https?:\/\//.test(t.url)))
  assert.equal(tabs.find((t) => t.url.includes('apfel')).title, 'apfel zimt kuchen', 'an empty title falls back to the URL')
  assert.equal(tabs.find((t) => t.url.includes('setup-wizard')).title, 'setup wizard', 'a title that is the URL is no title')
  assert.equal(tabs[0].favicon, 'https://news.example.test/favicon.ico')
})

test('a tabs snapshot becomes link items on the device\'s list, in the browser\'s order', () => {
  const text = JSON.stringify(SNAP, null, 2)
  assert.ok(readTabsInput(text).snapshot)
  assert.equal(looksLikeObtExport(text), false)
  const raws = parseList(text)
  assert.deepEqual(raws.map((r) => r.type), ['tab', 'tab'], 'two tabs on one page are one item')
  const items = raws.map((r) => createItem(normalize(r, {})))
  for (const i of items) {
    assert.deepEqual(validateItem(i), [])
    assert.equal(i.kind, 'link')
    assert.deepEqual(i.lists, [tabsListId('test-phone')])
    assert.equal(i.lists[0], 'tabs:test-phone')
    assert.deepEqual(i.membership, { state: 'listed', checkedAt: T })
    assert.equal(i.liveness.state, 'unknown', 'an open tab says nothing about the page itself')
    assert.equal(i.times.firstSeenAt, T)
    assert.equal(Object.keys(i.user).length, 0)
    assert.equal(i.raw, null, 'a tab carries no payload; the snapshot file is the record')
  }
  assert.deepEqual(items.map((i) => i.order), [{ 'tabs:test-phone': 1 }, { 'tabs:test-phone': 2 }])
  assert.equal(items[1].title, 'apfel zimt kuchen')
  assert.deepEqual(items[0].ext.openOn, [{ device: 'test-phone', label: 'Test Phone', position: 1, seenAt: T }])
})

test('a tab and the same link saved in openbrowsertabs are ONE item', () => {
  const tab = createItem(normalize(parseList(JSON.stringify({ ...SNAP, tabs: [{ position: 1, title: 't', url: 'https://www.news.example.test/a?utm_medium=y' }] }))[0], {}))
  const saved = itemsOf('https://news.example.test/a/')[0]
  assert.equal(tab.id, saved.id)
  assert.equal(tab.sourceId, saved.sourceId)
})

test('a bare /json/list array is read as tabs of the device the host names', () => {
  const raws = parseList(JSON_LIST, { device: { id: 'other-phone', label: 'Other Phone' }, capturedAt: T })
  assert.equal(raws.length, 8, '9 tabs, one page open twice')
  assert.ok(raws.every((r) => r.type === 'tab' && r.device.id === 'other-phone' && r.capturedAt === T))
  const unnamed = parseList(JSON_LIST)
  assert.equal(unnamed[0].device.id, 'unknown-device')
  // Not every JSON array is a tab list: one without DevTools fields is read as text, as before.
  assert.equal(readTabsInput('[{"a":1}]'), null)
  assert.equal(readTabsInput('[]'), null)
  assert.equal(readTabsInput('https://example.com'), null)
})
