/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What an open tab is, and whether it counts for a shopping week. Every URL here is invented. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { classify, hostOf, priceInText, formatEuro, SHOPPING_MIN, KINDS } from '../public/lib/tabkind.js'

const tab = (url, title = '', page) => ({ url, title, ...(page ? { ext: { page } } : {}) })

test('hosts are compared without www/m and only for http(s)', () => {
  assert.equal(hostOf('https://www.mydealz.de/deals/x-1'), 'mydealz.de')
  assert.equal(hostOf('https://m.example.test/a'), 'example.test')
  assert.equal(hostOf('chrome://newtab'), '')
  assert.equal(hostOf('not a url'), '')
})

test('[vision:exp-raum-kinds] a deal portal is a deal, a shop product page a product, a price comparison a product', () => {
  assert.equal(classify(tab('https://www.mydealz.de/deals/demo-kopfhoerer-1', 'Demo Kopfhörer für 99 €')).kind, 'deal')
  assert.equal(classify(tab('https://www.amazon.de/Demo/dp/B0DEMO0001', 'Demo Lampe')).kind, 'product')
  assert.equal(classify(tab('https://www.otto.de/p/demo-schuh-S0DEMO/', 'Demo Schuh | OTTO')).kind, 'product')
  const idealo = classify(tab('https://www.idealo.de/preisvergleich/OffersOfProduct/1_-demo.html', 'Demo ab 45,90 €'))
  assert.equal(idealo.kind, 'product')
  assert.match(idealo.why.join(' '), /Preisvergleich/)
  // A Kleinanzeigen ad is a product; a Kleinanzeigen search is a search.
  assert.equal(classify(tab('https://www.kleinanzeigen.de/s-anzeige/demo-rad/3000000001-217-1', 'Demo Rad')).kind, 'product')
  assert.equal(classify(tab('https://www.kleinanzeigen.de/s-fahrraeder/k0c217', 'Fahrräder | Kleinanzeigen')).kind, 'search')
  assert.equal(classify(tab('https://www.amazon.de/s?k=demo+kabel', 'Amazon.de : demo kabel')).kind, 'search')
})

test('[vision:exp-raum-kinds] the page itself can say product, and a stated price makes a page shopping-relevant', () => {
  const c = classify(tab('https://shop.example.test/item-name', 'Item name', { type: 'product', price: { amount: 19.9, currency: 'EUR' } }))
  assert.equal(c.kind, 'product')
  assert.equal(c.price, 19.9)
  assert.ok(c.score >= SHOPPING_MIN)
})

test('[vision:exp-raum-kinds] a video with test/vergleich in its title is a test; others are videos', () => {
  assert.equal(classify(tab('https://www.youtube.com/watch?v=abc', 'Demo X5 vs Demo Q9 – welcher lohnt sich? (Test)')).kind, 'review')
  assert.equal(classify(tab('https://www.youtube.com/watch?v=def', 'Brot backen ohne Kneten')).kind, 'video')
  assert.equal(classify(tab('https://www.rtings.com/tv/reviews/demo/x', 'Demo TV Review')).kind, 'review')
})

test('[vision:exp-raum-kinds] projects, inspiration, places, social and articles are told apart by host and address', () => {
  assert.equal(classify(tab('https://github.com/demo/repo', 'demo/repo')).kind, 'project')
  assert.equal(classify(tab('https://www.printables.com/model/1-demo', 'Demo')).kind, 'project')
  assert.equal(classify(tab('https://www.pinterest.de/pin/1/', 'Pin')).kind, 'inspiration')
  assert.equal(classify(tab('https://maps.app.goo.gl/demo', 'Café')).kind, 'place')
  assert.equal(classify(tab('https://www.google.com/maps/place/Demo', 'Demo')).kind, 'place')
  assert.equal(classify(tab('https://bsky.app/profile/demo.example/post/1', 'x')).kind, 'social')
  assert.equal(classify(tab('https://blog.example.test/2026/11/ein-langer-artikel-ueber-etwas', 'Ein Artikel')).kind, 'article')
  assert.equal(classify(tab('https://example.test/', 'Example')).kind, 'other')
})

test('[vision:exp-raum-kinds] the lens: deals, products and tests count; an ordinary article does not; an expired deal drops below', () => {
  assert.ok(classify(tab('https://www.mydealz.de/deals/a-1', 'A')).score >= SHOPPING_MIN)
  assert.ok(classify(tab('https://www.rtings.com/x/reviews/y', 'Y Review')).score >= SHOPPING_MIN)
  assert.ok(classify(tab('https://blog.example.test/2026/11/warum-wir-tabs-sammeln', 'Warum wir Tabs sammeln')).score < SHOPPING_MIN)
  // A deal word in an article's title is enough to look at it this week.
  assert.ok(classify(tab('https://news.example.test/2026/11/black-friday-tipps', 'Black Friday: fünf Tipps')).score >= SHOPPING_MIN)
  const gone = classify(tab('https://www.mydealz.de/deals/b-2', 'B für 9 €', { expired: true }))
  assert.equal(gone.expired, true)
  assert.ok(gone.score < SHOPPING_MIN, 'an expired deal is history, not an offer')
  assert.match(gone.why.join(' '), /abgelaufen/)
})

test('[vision:exp-raum-kinds] a price is read from a title only when it is written as one', () => {
  assert.equal(priceInText('Demo für 199 €'), 199)
  assert.equal(priceInText('Demo 1.299,00€'), 1299)
  assert.equal(priceInText('Demo € 49,99'), 49.99)
  assert.equal(priceInText('Demo 12,99 EUR'), 12.99)
  assert.equal(priceInText('Demo 27" Monitor 4K 144 Hz'), null, 'numbers without a currency are not prices')
  assert.equal(priceInText('Top 10 Kopfhörer 2026'), null)
  assert.equal(formatEuro(1299), '1.299 €')
  assert.equal(formatEuro(49.99), '49,99 €')
})

test('[vision:exp-raum-kinds] every answer says why, and every kind has a label', () => {
  const c = classify(tab('https://www.mydealz.de/deals/x-1', 'X für 5 €'))
  assert.ok(c.why.length >= 2)
  for (const k of KINDS) assert.ok(k.label && k.one)
  assert.deepEqual(classify({}).kind, 'other')
})
