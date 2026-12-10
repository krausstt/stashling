/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Kleinanzeigen connector.
 *
 * The first block is grosse-kleinanzeigen's own parser suite (tests/parse.test.mjs, v0.6.0),
 * assertion for assertion, against the same fixtures (byte-identical but for one title text in
 * merkliste-legacy, see fixtures/kleinanzeigen/README.md). That is the parity
 * contract in CI form: if a change here makes one of these fail, the port has drifted from the
 * parser it claims to be. Everything after it is what the move to the Item contract adds.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import ka, {
  parseList, parseDetail, normalize, parsePrice, scrubTile, searchListId, pageType,
  splitLocation, adIdFromUrl,
} from '../src/kleinanzeigen.js'
import { createItem, validateItem, validateConnector, mergeItems } from '../../core/src/index.js'

const fx = (name) => readFileSync(fileURLToPath(new URL(`../../../fixtures/kleinanzeigen/${name}`, import.meta.url)), 'utf8')
const MERK = 'https://www.kleinanzeigen.de/m-merkliste.html'
const SEARCH = 'https://www.kleinanzeigen.de/s-10115/synthetik-cap/k0l3331r20'
const merkNew = fx('merkliste-new.fixture.html')
const merkLegacy = fx('merkliste-legacy.fixture.html')
const searchNew = fx('search-new.fixture.html')
const detailHtml = fx('detail.fixture.html')

const pick = (a, keys) => Object.fromEntries(keys.map((k) => [k, a[k]]))
const FIELDS = ['title', 'price', 'oldPrice', 'negotiable', 'giveaway', 'shipping', 'locationText', 'descriptionSnippet', 'status']

// ── the original suite, ported ──────────────────────────────────────────────────────────────

test('original: new Merkliste layout (2026-10), every field of every entry [vision:ka-layout-parity]', () => {
  const by = Object.fromEntries(parseList(merkNew, { url: MERK }).map((a) => [a.id, pick(a, FIELDS)]))
  assert.deepEqual(Object.keys(by), ['1000000001', '1000000002', '1000000003', '1000000004', '1000000005', '1000000006', '1000000007'])
  assert.deepEqual(by['1000000001'], { title: 'Synthetik Drucker X Pro mit Zubehör', price: 800, oldPrice: null, negotiable: true, giveaway: false, shipping: true, locationText: '80331 Altstadt', descriptionSnippet: 'Verkaufe meinen Testdrucker mit viel Zubehör...', status: 'active' })
  // price cut: current = first non-struck leaf, old = the struck one
  assert.deepEqual(by['1000000002'], { title: 'Synthetik Konsole 5', price: 475, oldPrice: 490, negotiable: true, giveaway: false, shipping: false, locationText: '10315 Friedrichshain', descriptionSnippet: 'Konsole mit zwei Controllern...', status: 'active' })
  // status from the structural prefix span AND the overlay icon; prefix stripped from the title
  assert.equal(by['1000000003'].status, 'deleted')
  assert.equal(by['1000000003'].title, 'Synthetik Kamera Alpha')
  assert.equal(by['1000000003'].price, 630)
  assert.equal(by['1000000004'].status, 'reserved')
  assert.equal(by['1000000004'].title, 'Synthetik Lautsprecher Go')
  assert.equal(by['1000000005'].giveaway, true)
  assert.equal(by['1000000005'].price, 0)
  // no price paragraph; a description that merely MENTIONS a price must not become the price
  assert.equal(by['1000000006'].price, null)
  assert.equal(by['1000000006'].descriptionSnippet, 'Preis: 50 € VB')
  // a seller-written title starting with "Reserviert" is not a status
  assert.equal(by['1000000007'].status, 'active')
  assert.equal(by['1000000007'].title, 'Reserviert für Anna – Synthetik Tisch')
  assert.equal(by['1000000007'].price, 1299)
})

test('original: recommendation cards without a remove control are not "saved" [vision:ka-strict-watchlist]', () => {
  assert.equal(parseList(merkNew, { url: MERK }).length, 7)
  // The same page read as anything but the watchlist keeps the recommendation card.
  assert.equal(parseList(merkNew, { url: 'https://www.kleinanzeigen.de/s-x/k0' }).length, 8)
})

test('original: the watchlist filter is strict — without remove controls nothing counts as saved [vision:ka-strict-watchlist]', () => {
  // The scar: a lenient fallback once returned the lone recommendation card as "the Merkliste"
  // when the list was empty, and the full-snapshot capture then flagged every real entry as
  // removed.
  const emptied = merkNew.replace(/<ul class="flex flex-col gap-xsmall">[\s\S]*?<\/ul>/, '<ul class="flex flex-col gap-xsmall"></ul>')
  assert.equal(parseList(emptied, { url: MERK }).length, 0)
  const noControls = merkNew
    .replace(/<button\b[\s\S]*?<\/button>/g, '')
    .replace(/<svg[^>]*data-title="trashOutline"[\s\S]*?<\/svg>/g, '')
  assert.equal(parseList(noControls, { url: MERK }).length, 0)
})

test('original: legacy Merkliste layout (.aditem) [vision:ka-layout-parity]', () => {
  const ads = parseList(merkLegacy, { url: MERK })
  const by = Object.fromEntries(ads.map((a) => [a.id, a]))
  assert.equal(ads.length, 3)
  assert.deepEqual(pick(by['2000000001'], ['title', 'price', 'negotiable', 'shipping', 'status', 'locationText']),
    { title: 'Synthetik Laptop Graphit 13 Zoll', price: 1299, negotiable: true, shipping: true, status: 'active', locationText: '10243 Wedding' })
  assert.equal(by['2000000002'].status, 'deleted')
  assert.equal(by['2000000002'].title, 'Synthetik Mac Studio M1 Max')
  assert.equal(by['2000000003'].status, 'reserved')
  assert.equal(by['2000000003'].title, 'Synthetik Konsole Disc-Version')
})

test('original: new search layout (2026-07), JSON-LD title/description, distance, shipping badge [vision:ka-layout-parity]', () => {
  const ads = parseList(searchNew, { url: SEARCH })
  assert.equal(ads.length, 2)
  assert.deepEqual(pick(ads[0], ['id', 'url', 'title', 'price', 'shipping', 'locationText', 'descriptionSnippet', 'status']), {
    id: '3000000001', url: 'https://www.kleinanzeigen.de/s-anzeige/synthetik-trucker-cap/3000000001-156-6450',
    title: 'Synthetik Trucker Cap Grau', price: 20, shipping: true,
    locationText: '10178 Lichtenberg (11 km)',
    descriptionSnippet: 'Ich biete eine Cap in Grau an. * Netzrücken * Verstellbar', status: 'active',
  })
  assert.deepEqual(pick(ads[1], ['price', 'negotiable', 'shipping', 'locationText']), { price: 250, negotiable: true, shipping: false, locationText: '10115 Mitte (2 km)' })
})

test('original: page type and ad id helpers', () => {
  assert.equal(pageType(MERK), 'watchlist')
  assert.equal(pageType('https://www.kleinanzeigen.de/s-anzeige/x/1234567890-1-2'), 'detail')
  assert.equal(pageType('https://www.kleinanzeigen.de/s-macbook/k0'), 'search')
  assert.equal(pageType('not a url'), 'other')
  assert.equal(adIdFromUrl('https://www.kleinanzeigen.de/s-anzeige/slug/1000000777-225-5556'), '1000000777')
})

test('original: a redirect away from /s-anzeige/ means the ad is gone [vision:ka-gone-semantics]', () => {
  const r = parseDetail('<html><body></body></html>', {
    url: 'https://www.kleinanzeigen.de/s-anzeige/x/1234567890-1-2',
    finalUrl: 'https://www.kleinanzeigen.de/s-notebooks/c278',
  })
  assert.equal(r.status, 'deleted')
  assert.deepEqual(r.evidence, { kind: 'redirect', to: 'https://www.kleinanzeigen.de/s-notebooks/c278' })
})

// ── prices ──────────────────────────────────────────────────────────────────────────────────

test('prices are cents, and agree with the original\'s rounded euros [vision:ka-money-cents-giveaway]', () => {
  assert.deepEqual(parsePrice('1.299 € VB'), { cents: 129900, euros: 1299, negotiable: true, giveaway: false })
  assert.deepEqual(parsePrice('1.299,50 €'), { cents: 129950, euros: 1300, negotiable: false, giveaway: false })
  assert.deepEqual(parsePrice('Zu verschenken'), { cents: 0, euros: 0, negotiable: false, giveaway: true })
  assert.deepEqual(parsePrice('VB'), { cents: null, euros: null, negotiable: true, giveaway: false })
  assert.deepEqual(parsePrice(''), { cents: null, euros: null, negotiable: false, giveaway: false })
})

// ── the Item contract ───────────────────────────────────────────────────────────────────────

const itemsOf = (html, url, list, at = 1761800000000) =>
  parseList(html, { url }).map((r) => createItem(normalize(r, { url, list, capturedAt: at })))

test('every tile becomes a valid Item', () => {
  for (const [html, url, list] of [[merkNew, MERK, 'watchlist'], [merkLegacy, MERK, 'watchlist'], [searchNew, SEARCH, searchListId(SEARCH)]]) {
    for (const item of itemsOf(html, url, list)) {
      assert.deepEqual(validateItem(item), [], `${item.id}: ${validateItem(item).join('; ')}`)
      assert.equal(item.source, 'kleinanzeigen')
      assert.equal(item.kind, 'listing')
      assert.match(item.id, /^kleinanzeigen:\d+$/)
      assert.equal(item.canonicalUrl, `https://www.kleinanzeigen.de/s-anzeige/${item.sourceId}`)
      assert.deepEqual(item.lists, [list])
    }
  }
})

test('metrics: absent is not zero — no price omits the key, a giveaway is a real 0 [vision:ka-money-cents-giveaway]', () => {
  const by = Object.fromEntries(itemsOf(merkNew, MERK, 'watchlist').map((i) => [i.sourceId, i]))
  assert.equal(by['1000000001'].metrics.priceCents, 80000)
  assert.equal(by['1000000002'].metrics.priceCents, 47500)
  assert.equal(by['1000000002'].metrics.oldPriceCents, 49000)
  assert.equal(by['1000000005'].metrics.priceCents, 0)
  assert.ok(!('priceCents' in by['1000000006'].metrics), 'a tile with no price has NO priceCents key')
  assert.ok(!('oldPriceCents' in by['1000000001'].metrics))
})

test('order follows the page, per list', () => {
  const items = itemsOf(merkNew, MERK, 'watchlist')
  assert.deepEqual(items.map((i) => i.order.watchlist), [1, 2, 3, 4, 5, 6, 7])
})

test('a deleted tile is gone by the platform\'s own statement; reserved stays live [vision:ka-gone-semantics]', () => {
  const by = Object.fromEntries(itemsOf(merkNew, MERK, 'watchlist').map((i) => [i.sourceId, i]))
  assert.equal(by['1000000003'].liveness.state, 'gone')
  assert.equal(by['1000000003'].liveness.evidence.kind, 'tile-status')
  assert.equal(by['1000000004'].liveness.state, 'live')
  assert.equal(by['1000000004'].ext.saleState, 'reserved')
  assert.equal(by['1000000001'].liveness.state, 'live')
  assert.equal(by['1000000001'].ext.saleState, 'active')
  assert.equal(ka.liveness.atScrape({ status: 'deleted' }), 'gone')
  assert.equal(ka.liveness.atScrape({ status: 'reserved' }), 'live')
})

test('location splits into postal code, place and a distance metric', () => {
  assert.deepEqual(splitLocation('10178 Lichtenberg (11 km)'), { postalCode: '10178', place: 'Lichtenberg', km: 11 })
  assert.deepEqual(splitLocation('10365 Neukölln'), { postalCode: '10365', place: 'Neukölln', km: undefined })
  const [first] = itemsOf(searchNew, SEARCH, 'search:x')
  assert.equal(first.metrics.distanceKm, 11)
  assert.equal(first.ext.postalCode, '10178')
  assert.equal(first.ext.place, 'Lichtenberg')
})

test('thumbnails come from the tile image', () => {
  const items = itemsOf(searchNew, SEARCH, 'search:x')
  assert.ok(items.every((i) => /^https:\/\//.test(i.thumb?.url ?? '')), 'every search tile has an https thumb')
  assert.equal(items[0].thumb.derived, false)
})

// ── the tokens the page embeds ──────────────────────────────────────────────────────────────

test('no stored raw ever carries the page\'s csrfToken or session id [vision:ka-no-secrets-in-raw]', () => {
  // The fixture puts SYNTHETIC tokens on the <astro-island> wrapping the whole list, which is
  // where the real page puts the real ones.
  assert.match(merkNew, /csrfToken/)
  const items = itemsOf(merkNew, MERK, 'watchlist')
  assert.equal(items.length, 7)
  for (const i of items) {
    assert.ok(i.raw, `${i.id} keeps a raw`)
    assert.doesNotMatch(i.raw.body, /csrfToken|tmxSessionId|SYNTHETIC-/, `${i.id} raw is clean`)
    assert.match(i.raw.hash, /^fnv1a64-[0-9a-f]{16}$/)
    assert.equal(i.raw.connectorVersion, ka.version)
  }
})

test('a tile that would carry a token keeps NO raw rather than a raw with a secret [vision:ka-no-secrets-in-raw]', () => {
  // Island props are scrubbed; anything token-shaped that survives drops the raw entirely.
  assert.equal(scrubTile('<article props="{&quot;csrfToken&quot;:1}"><a>x</a></article>'), '<article><a>x</a></article>')
  assert.equal(scrubTile('<article data-x="tmxSessionId=abc"><a>x</a></article>'), null)
  const tile = { type: 'tile', id: '1', title: 't', status: 'active', tile: '<article data-session="csrfToken:abc"></article>' }
  assert.equal(createItem(normalize(tile, { list: 'watchlist' })).raw, null)
})

// ── lists ───────────────────────────────────────────────────────────────────────────────────

test('a saved search is one list across its pages', () => {
  assert.equal(searchListId('https://www.kleinanzeigen.de/s-10115/retro-kappe/k0l3331r20'), 'search:10115/retro-kappe/k0l3331r20')
  assert.equal(searchListId('https://www.kleinanzeigen.de/s-10115/retro-kappe/seite:2/k0l3331r20'), 'search:10115/retro-kappe/k0l3331r20')
  assert.equal(searchListId('https://www.kleinanzeigen.de/s-macbook/k0/'), 'search:macbook/k0')
  const list = ka.lists.find((l) => l.match(SEARCH))
  assert.equal(list.id, 'search')
  assert.equal(list.instanceId(SEARCH), 'search:10115/synthetik-cap/k0l3331r20')
  assert.equal(ka.lists.find((l) => l.match(MERK)).instanceId(MERK), 'watchlist')
  assert.equal(ka.lists.find((l) => l.match('https://www.kleinanzeigen.de/s-anzeige/x/1234567890-1-2')), undefined,
    'an ad page is not a list — reading it must never add it to a collection')
})

// ── the detail page ─────────────────────────────────────────────────────────────────────────

const AD = 'https://www.kleinanzeigen.de/s-anzeige/synthetik-drucker-x-pro/1000000001-168-6411'

test('detail: an active ad with price and attributes', () => {
  const d = parseDetail(detailHtml, { url: AD, finalUrl: AD })
  assert.equal(d.status, 'active')
  assert.equal(d.title, 'Synthetik Drucker X Pro mit Zubehör')
  assert.equal(d.price, 800)
  assert.equal(d.priceCents, 80000)
  assert.equal(d.negotiable, true)
  assert.deepEqual(d.attributes, { zustand: 'Sehr Gut', versand: 'Versand möglich', art: '3D-Drucker' })
  assert.match(d.description, /^Verkaufe meinen Testdrucker mit viel Zubehör\./)
})

test('detail: a gone banner tombstones; the SAME words in the seller\'s description do not [vision:ka-gone-semantics]', () => {
  const banner = '<html><body><div class="outcomebox"><h1>Diese Anzeige ist nicht mehr verfügbar.</h1></div></body></html>'
  const gone = parseDetail(banner, { url: AD, finalUrl: AD })
  assert.equal(gone.status, 'deleted')
  assert.deepEqual(gone.evidence, { kind: 'marker', text: 'nicht mehr verfügbar' })

  // The one deliberate deviation from the original, which would have tombstoned this live ad.
  const inDescription = detailHtml.replace('Läuft einwandfrei', 'Die rote Variante ist nicht mehr verfügbar, läuft einwandfrei')
  assert.equal(parseDetail(inDescription, { url: AD, finalUrl: AD }).status, 'active')
})

test('detail: a reserved title [vision:ka-gone-semantics]', () => {
  const html = detailHtml.replace('>Synthetik Drucker X Pro mit Zubehör</h1>', '>Reserviert • Synthetik Drucker X Pro mit Zubehör</h1>')
  const d = parseDetail(html, { url: AD, finalUrl: AD })
  assert.equal(d.status, 'reserved')
  assert.equal(d.title, 'Synthetik Drucker X Pro mit Zubehör')
})

test('detail: a URL with no ad id is refused, not guessed', () => {
  assert.throws(() => parseDetail('<html></html>', { url: 'https://www.kleinanzeigen.de/s-x/k0' }), /NOT_AN_AD_URL/)
})

// ── detail + list, through the real merge ───────────────────────────────────────────────────

test('a gone detail keeps the last price, and never re-lists an unlisted ad [vision:ka-sold-keeps-last-price]', () => {
  const t0 = 1761800000000
  const [tile] = parseList(merkNew, { url: MERK })
  let stored = createItem(normalize(tile, { url: MERK, list: 'watchlist', capturedAt: t0 }))
  // The human removed it from the Merkliste; a complete snapshot recorded that.
  stored = { ...stored, membership: { state: 'unlisted', checkedAt: t0 + 1000 } }

  const gone = parseDetail('', { url: tile.url, finalUrl: 'https://www.kleinanzeigen.de/s-drucker/c1' })
  const incoming = createItem(normalize(gone, { capturedAt: t0 + 5000 }))
  const merged = mergeItems(stored, incoming, { writer: 'connector' })

  assert.equal(merged.liveness.state, 'gone')
  assert.equal(merged.liveness.evidence.kind, 'redirect')
  assert.equal(merged.metrics.priceCents, 80000, 'the last price survives — it is the sale reference')
  assert.equal(merged.title, 'Synthetik Drucker X Pro mit Zubehör', 'a gone page has no title and must not erase one')
  assert.equal(merged.membership.state, 'unlisted', 'reading an ad page does not put it back on your list')
  assert.deepEqual(merged.lists, ['watchlist'])
})

// ── the connector as a whole ────────────────────────────────────────────────────────────────

test('validates as a connector, and every facet key exists on a real item', () => {
  assert.deepEqual(validateConnector(ka), [])
  const items = [...itemsOf(merkNew, MERK, 'watchlist'), ...itemsOf(searchNew, SEARCH, 'search:x')]
  const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o)
  for (const f of ka.facets) {
    assert.ok(items.some((i) => get(i, f.key) !== undefined), `facet ${f.key} is present on at least one item`)
  }
})

test('declares the original\'s pace for status checks [vision:ka-pace]', () => {
  const d = ka.acquisition.detail
  assert.equal(d.strategy, 'detail-fetch')
  assert.equal(d.budgetPerRun, 25)
  assert.ok(d.throttleMs[0] >= 1000, 'about one request per second, never faster')
  assert.equal(d.followRedirects, true, 'the redirect target IS the deletion signal')
})
