/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The market plugin against grosse-kleinanzeigen's own tests, ported.
 *
 * Each ported test names the original it mirrors ("gk tests/classify.test.mjs:60"). The original
 * tested with what were real listing titles and its owner's personal taxonomy; neither may enter
 * this repository, so the titles are rewritten as "Synthetik …" titles that keep the trigger
 * words each rule needs, and the classification tests run on the plugin's generic example rules.
 * The original had no test for any score value; the score tests here are new and pin every
 * dimension, constant and clamp of its ranking.js.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  EXAMPLE_RULES, adFromItem, buildMarket, buildSearchUrl, bundleSignature, classify, compileRules,
  detectAccessory, extractSpecs, learnLocationId, rateAd, scoreAd, slugify, tokenizeTitle,
} from '../src/plugins/kleinanzeigen-market.js'

const FIX = JSON.parse(readFileSync(new URL('../../../fixtures/kleinanzeigen-market/ads.fixture.json', import.meta.url), 'utf8'))
const NOW = FIX.now
const DAY = 86_400_000
const market = (over = {}) => buildMarket(FIX.items, { now: NOW, events: FIX.events, since: FIX.since, ...over })
const K = (n) => `kleinanzeigen:${1000000000 + n}`
const acc = (title) => detectAccessory(title).is

/** A minimal kleinanzeigen Item, for the score tests. */
function item(title, euros, o = {}) {
  return {
    id: o.id ?? `kleinanzeigen:${slugify(title)}`,
    source: 'kleinanzeigen',
    title,
    summary: o.summary ?? '',
    lists: ['watchlist'],
    metrics: { ...(euros == null ? {} : { priceCents: euros * 100 }), ...(o.km == null ? {} : { distanceKm: o.km }) },
    times: { firstSeenAt: o.seen ?? NOW - DAY, lastSeenAt: o.seen ?? NOW - DAY },
    liveness: { state: o.gone ? 'gone' : 'live' },
    membership: { state: 'listed' },
    ext: { saleState: o.gone ? 'deleted' : o.sale ?? 'active', shipping: Boolean(o.shipping), negotiable: Boolean(o.vb), giveaway: euros === 0, ...(o.ext ?? {}) },
  }
}
const pts = (score, factor) => score.breakdown.find((b) => b.factor === factor)?.points

// ── classification and grouping ───────────────────────────────────────────────────────────

test('coarse product families: specs differ, the group is one (gk tests/classify.test.mjs:15-21)', () => {
  const m = market()
  const laptop = m.groups.find((g) => g.id === 'laptop')
  assert.deepEqual([...laptop.members].sort(), [1, 2, 3, 4, 5, 6].map(K).sort(), '14", 16", "Notebook" and every sale state in one family')
  // The original's PS5-controller rule: needs both words, and the console words exclude it.
  assert.equal(classify('Synthetik Konsole Controller weiß').key, 'konsolen-controller')
  assert.equal(classify('Synthetik Konsole Spiel Edition Controller').key, 'spielkonsole', 'exclude: the bundle is the console')
})

test('rules are ordered: a printer with new parts is a printer; parts need their family word (gk tests/classify.test.mjs:23-30)', () => {
  assert.equal(classify('Synthetik 3D-Drucker mit neuem Hotend und Lüfter').key, '3d-drucker')
  assert.equal(classify('Synthetik 3D Hotend Extruder Upgrade').key, '3d-druck-zubehoer')
  assert.equal(classify('Synthetik Hotend Extruder Upgrade').fallback, true, 'without "3d" the accessory family does not claim it')
  assert.equal(classify('Synthetik PETG 1kg').key, 'filament')
})

test('categories: "Smartphone" is a phone, not smart home; a fallback still gets a category (gk tests/classify.test.mjs:32-40)', () => {
  assert.equal(classify('Synthetik Zigbee Smart Plug Zwischenstecker').key, 'smarte-steckdose')
  assert.equal(classify('Synthetik Smart Thermostat').cat, 'smarthome')
  assert.equal(classify('Synthetik Smartphone 128 GB').key, 'smartphone')
  const fb = classify('Synthetik Objektiv Festbrennweite 50mm')
  assert.deepEqual([fb.key, fb.cat, fb.fallback], ['synthetik-objektiv-festbrennweite', 'cameras', true], 'spec tokens (50mm is not one) stay, the category comes from keywords')
  assert.equal(classify('Synthetik 16GB 512GB Pro').key, 'synthetik', 'spec tokens are not a family')
})

test('one-off unknown articles fold into one "Weitere Artikel" group, last, and unscored (gk tests/classify.test.mjs:42-52)', () => {
  const m = market()
  const misc = m.groups.filter((g) => g.misc)
  assert.equal(misc.length, 1)
  assert.deepEqual([misc[0].id, misc[0].label, misc[0].members.length], ['misc-other', 'Weitere Artikel', 3])
  assert.equal(m.groups.at(-1).misc, true, 'the catch-all comes last')
  assert.ok(misc[0].members.every((id) => m.byItem[id].score === null && m.byItem[id].priceRating === null), 'no score across unrelated products')
  assert.equal(misc[0].similarSearchUrl, null, 'and no "search similar" for a mix')
})

test('a lone unknown article keeps its own name (gk tests/classify.test.mjs:54-58)', () => {
  const g = market().groups.find((x) => x.id === 'synthetik-objektiv-festbrennweite')
  assert.equal(g.label, 'Synthetik Objektiv Festbrennweite')
  assert.equal(g.misc, false)
})

test('groups are biggest first and roll up into category tiles in tile order', () => {
  const m = market()
  const sizes = m.groups.filter((g) => !g.misc).map((g) => g.members.length)
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a))
  assert.deepEqual(m.categories.map((c) => c.cat), ['computer', 'cameras', 'printing', 'gadgets', 'other'])
  assert.equal(m.categories.find((c) => c.cat === 'computer').adCount, 6)
})

// ── accessories ───────────────────────────────────────────────────────────────────────────

test('group statistics ignore accessories (gk tests/classify.test.mjs:60-65) [vision:gk-classification-accessory]', () => {
  const m = market()
  const g = m.groups.find((x) => x.id === '3d-drucker')
  assert.equal(g.members.length, 4, 'the plates stay visible in their group')
  assert.deepEqual([...g.accessoryMembers].sort(), [K(13), K(14)])
  assert.equal(g.stats.median, 18500, '190 € and 180 €; the 9 € and 10 € plates do not count')
  assert.equal(g.stats.basis, 'products')
  assert.equal(g.variants.at(-1).key, 'zubehoer', 'the accessory bucket is always last')
  assert.equal(m.byItem[K(13)].score, null, 'an accessory is not ranked against products')
})

// The original's lists were real listing titles, so these are not those titles with a prefix:
// each is rebuilt from the trigger words its case needs, on generic printer brands the gate
// knows (prusa, ender, creality, anycubic) instead of the models anyone was shopping for.
const ACCESSORY = [
  'Synthetik Hülle für Drohne', 'Synthetik Hüllen für Smartphone 15', 'Synthetik Silikon Cases für Tablet',
  'Synthetik Ersatzteile für Drohne', 'Synthetik Netzteile 65W', 'Synthetik Zubehör Ersatzteile Bürste Reinigung',
  'Synthetik Panzerglas Smartphone 15', 'Synthetik Prusa platte effect', 'Synthetik Creality Druckplatte Effektplatte Sterne',
  'Synthetik Anycubic Effektplatte', 'Synthetik Prusa Cool Plate Neu!!', '2x Synthetik Creality PEI Plate Druckplattform',
  'Synthetik Ender Filamenthalter', 'Synthetik Prusa LED Beleuchtung Leuchtstreifen', 'Synthetik Drucker Hotends + Extruder Gear',
  'Synthetik Lüfter Kühlung für Drucker & Gehäuse', 'Synthetik Drucker swapmod',
]
const PRODUCT = [
  'Synthetik Drohne mit 2 Akkus und Fernbedienung', 'Synthetik Drohne Fly More Combo inkl. Tasche',
  'Synthetik Laptop 14 16GB inkl. Netzteil', 'Synthetik Lautsprecher Modell B mit Ladegerät',
  'Synthetik Lautsprecher, läuft einwandfrei, inkl. Akku & Netzteil', 'Synthetik Fernglas 10x42 mit grauem Etui',
  'Synthetik Creality Drucker Combo mit Druckplatte', 'Synthetik Prusa 3D-Drucker ohne Haube 300 Stunden',
  'Synthetik Creality Drucker ohne Haube + 4 Ersatzdüsen', 'Synthetik Anycubic Drucker mit Filament und Werkzeug',
  'Synthetik Prusa Drucker inkl. PEI Plate', 'Synthetik Ender Drucker mit zwei Druckplatten', 'Synthetik Creality Drucker plus Filament',
  // the collisions the printer-brand gate exists for
  'Synthetik Schallplatte Vinyl Album', 'Synthetik Kochplatte Induktion 2 Zonen', 'Synthetik Fahrrad mit Beleuchtung und Gepäckträger',
  'Synthetik Platte für Wandregal 80x30', 'Synthetik Cool Plate Kühlpad Notebook',
]

test('accessory detection: accessories (gk tests/classify.test.mjs:67-75, :88-90) [vision:gk-classification-accessory]', () => {
  for (const t of ACCESSORY) assert.equal(acc(t), true, t)
  assert.equal(detectAccessory('Synthetik Hülle für Drohne').rule, 'for-phrase')
  assert.deepEqual(detectAccessory('Synthetik Anycubic Effektplatte'), { is: true, rule: 'printer-part', match: 'Effektplatte' })
})

test('accessory detection: products, bundles and the global collisions (gk tests/classify.test.mjs:76-86, :92-94) [vision:gk-classification-accessory]', () => {
  for (const t of PRODUCT) assert.equal(acc(t), false, t)
  assert.equal(detectAccessory('Synthetik Drohne Fly More Combo inkl. Tasche').rule, 'bundle-word')
  assert.equal(detectAccessory('Synthetik Laptop 14 16GB inkl. Netzteil').rule, 'included')
})

test('known open case: a bare "+" is ambiguous, and the current answer is pinned (gk tests/classify.test.mjs:102-106)', () => {
  // Binoculars "+ Tasche" are a bundle but are flagged; "Hotends + Extruder Gear" is two parts.
  // The rule does not try to tell them apart. A change here must be deliberate.
  assert.equal(acc('Synthetik Fernglas 10x50 + Tasche, kaum benutzt'), true)
})

test('bundle signature separates package variants (gk tests/classify.test.mjs:96-100)', () => {
  assert.deepEqual(bundleSignature('Synthetik Drohne mit 2 Akkus und Fernbedienung'), ['2-akkus', 'fernbedienung'])
  assert.deepEqual(bundleSignature('Synthetik Drohne Fly More Combo'), ['set'])
  assert.deepEqual(bundleSignature('Synthetik Drohne'), [])
  assert.deepEqual(extractSpecs({ title: 'Synthetik Hülle für Drohne' }).bundleSignature, ['zubehoer'])
  const g = market().groups.find((x) => x.id === 'drohne')
  assert.deepEqual(g.variants.map((v) => v.key).sort(), ['2-akkus+fernbedienung', 'basis', 'set'])
  assert.equal(g.variants.find((v) => v.key === '2-akkus+fernbedienung').label, '2 akkus · fernbedienung')
})

// ── statistics ────────────────────────────────────────────────────────────────────────────

test('asking and ended prices stay apart; giveaways and unknown status are in neither (deliberate deviations)', () => {
  const m = market()
  const s = m.groups.find((g) => g.id === 'laptop').stats
  // Active: 900, 1500, 950 (the 0 € giveaway is out); ended: reserved 1100, deleted 700.
  assert.deepEqual([s.activeN, s.median, s.min, s.max], [3, 95000, 90000, 150000])
  assert.deepEqual([s.endedN, s.endedMedian], [2, 90000])
  assert.ok(m.byItem[K(4)].score, 'the giveaway is still scored: free is a deal')
  const d = m.groups.find((g) => g.id === 'drohne').stats
  assert.equal(d.activeN + d.endedN, 3, 'the drone whose status is unknown is neither on offer nor ended')
})

// ── the score ─────────────────────────────────────────────────────────────────────────────

const ad = (...a) => adFromItem(item(...a))

test('price: anchor savings, variant median, or unknown (ranking.js:45-52)', () => {
  assert.equal(pts(scoreAd(ad('Synthetik Laptop', 780), { anchorCents: 100000, now: NOW }), 'price'), 22, '22 % saved = 22 points')
  assert.equal(pts(scoreAd(ad('Synthetik Laptop', 500), { anchorCents: 100000, now: NOW }), 'price'), 40, '50 % saved = the full 40')
  assert.equal(pts(scoreAd(ad('Synthetik Laptop', 1200), { anchorCents: 100000, now: NOW }), 'price'), 0, 'clamped at 0')
  assert.match(scoreAd(ad('Synthetik Laptop', 780), { anchorCents: 100000, now: NOW }).breakdown[0].why, /Marktanker 1000€ \(22% gespart\)/)
  const vsMed = scoreAd(ad('Synthetik Laptop', 900), { medianCents: 100000, now: NOW })
  assert.equal(pts(vsMed, 'price'), 24, '10 % under the median: 20 + 4')
  assert.equal(vsMed.breakdown[0].why, 'Preis vs. Varianten-Median 1000€')
  assert.equal(pts(scoreAd(ad('Synthetik Laptop', 3000), { medianCents: 100000, now: NOW }), 'price'), 0)
  assert.equal(pts(scoreAd(ad('Synthetik Laptop', null), { medianCents: 100000, now: NOW }), 'price'), 15, 'no price: 15')
})

test('equipment: scaled within the variant, half points when unknown, battery cycles (ranking.js:55-62, :113-117)', () => {
  const top = ad('Synthetik Laptop M3 Max 32GB RAM 1TB', 1500)
  const low = ad('Synthetik Laptop M1 512GB SSD 16GB RAM 134 Ladezyklen', 900)
  const ranges = { ram: { min: 16, max: 32 }, storage: { min: 512, max: 1024 }, chip: { min: 12, max: 36 } }
  assert.equal(pts(scoreAd(top, { ranges, now: NOW }), 'equipment'), 18, '6 + 6 + 5, plus 1 for unknown cycles')
  assert.equal(pts(scoreAd(low, { ranges, now: NOW }), 'equipment'), 3, 'bottom of every range, plus 3 for ≤ 300 cycles')
  assert.equal(pts(scoreAd(ad('Synthetik Laptop', 900), { now: NOW }), 'equipment'), 10, '3 + 3 + 2.5 + 1 = 9.5, rounded')
  assert.equal(pts(scoreAd(ad('Synthetik Laptop 1200 Zyklen', 900), { now: NOW }), 'equipment'), 9, 'over 1000 cycles: 0')
  // The original's adjacency quirk, pinned: a value right after "RAM" reads its "RAM" as a prefix,
  // so "8GB RAM 256GB SSD" files no storage. Ported as is; a fix would change scores.
  assert.equal(extractSpecs({ title: 'Synthetik Laptop 8GB RAM 256GB SSD' }).storageGb, undefined)
})

test('condition and extras: base by rank, +2 Garantie, +1.5 each other extra, clamped at 15 (ranking.js:64-67)', () => {
  const s = (title, o) => scoreAd(ad(title, 900, o), { now: NOW })
  assert.equal(pts(s('Synthetik Laptop', {}), 'condition'), 6, 'unknown condition: 6')
  assert.equal(pts(s('Synthetik Laptop sehr gut mit OVP', {}), 'condition'), 13, '11 + 1.5 = 12.5, rounded')
  assert.equal(pts(s('Synthetik Laptop neu OVP Rechnung Garantie Zubehör', {}), 'condition'), 15, '11 + 2 + 4.5 = 17.5, clamped')
  assert.equal(pts(s('Synthetik Laptop', { ext: { attributes: { zustand: 'Gut' } } }), 'condition'), 9, 'the structured attribute wins: gut = 9')
  assert.equal(s('Synthetik Laptop', {}).breakdown.find((b) => b.factor === 'condition').why, 'Zustand unbekannt + Zubehör')
})

test('logistics: shipping 7, within the radius 8, unknown distance with shipping 3 (ranking.js:69-75)', () => {
  const s = (o, radiusKm) => pts(scoreAd(ad('Synthetik Laptop', 900, o), { now: NOW, radiusKm }), 'logistics')
  assert.equal(s({ shipping: true, km: 3 }), 15)
  assert.equal(s({ shipping: true }), 10)
  assert.equal(s({ km: 3 }), 8)
  assert.equal(s({ km: 20 }), 0)
  assert.equal(s({ km: 20 }, 25), 8, 'the radius is a setting')
  assert.equal(s({ ext: { locationText: '10115 Berlin - Mitte (5 km)' } }), 8, 'the distance is read from the location text when no metric has it')
})

test('freshness and negotiation: seen this week 6, VB without Festpreis 4 (ranking.js:77-82)', () => {
  const s = (title, o) => pts(scoreAd(ad(title, 900, o), { now: NOW }), 'freshness')
  assert.equal(s('Synthetik Laptop', { vb: true }), 10)
  assert.equal(s('Synthetik Laptop Festpreis', { vb: true }), 6)
  assert.equal(s('Synthetik Laptop', { vb: true, seen: NOW - 8 * DAY }), 4)
})

test('risk: −12 per flag, at most −30; the total is clamped to 0..100 (ranking.js:84-91)', () => {
  const one = scoreAd(ad('Synthetik Laptop defekt', 900), { now: NOW })
  assert.equal(pts(one, 'risk'), -12)
  assert.equal(one.breakdown.at(-1).why, 'Risiko: defekt/Bastler')
  const three = scoreAd(ad('Synthetik Laptop defekt, Display kaputt, Wasserschaden', 3000), { medianCents: 100000, now: NOW, radiusKm: 12 })
  assert.equal(pts(three, 'risk'), -30)
  assert.equal(three.total, 0, 'a negative sum is 0, not below')
  const clean = scoreAd(ad('Synthetik Laptop', 900), { now: NOW })
  assert.equal(clean.breakdown.some((b) => b.factor === 'risk'), false, 'no flags, no risk row')
  assert.equal(clean.total, clean.breakdown.reduce((n, b) => n + b.points, 0))
})

test('reserved, deleted and accessory ads get no score (ranking.js:40)', () => {
  assert.equal(scoreAd(ad('Synthetik Laptop', 900, { sale: 'reserved' }), { now: NOW }), null)
  assert.equal(scoreAd(ad('Synthetik Laptop', 900, { gone: true }), { now: NOW }), null)
  assert.equal(scoreAd(ad('Synthetik Hülle für Laptop', 9), { now: NOW }), null)
  const m = market()
  for (const n of [3, 5, 13, 24]) assert.equal(m.byItem[K(n)].score, null, K(n))
  const members = m.groups.find((g) => g.id === 'laptop').members.map((id) => m.byItem[id].score?.total ?? -1)
  assert.deepEqual(members, [...members].sort((a, b) => b - a), 'members are ordered by score')
})

test('price rating: against the variant median with enough evidence, or against the anchor', () => {
  const m = market()
  assert.deepEqual(
    (({ label, vsMedianPct, refCents, basis, n }) => ({ label, vsMedianPct, refCents, basis, n }))(m.byItem[K(1)].priceRating),
    { label: 'typical', vsMedianPct: -5, refCents: 95000, basis: 'variant-median', n: 3 },
  )
  assert.equal(m.byItem[K(2)].priceRating.label, 'very-high')
  assert.equal(m.byItem[K(11)].priceRating, null, 'two asking prices are not enough to rate against')
  const anchored = market({ anchors: { '3d-drucker': 250 } })
  assert.deepEqual([anchored.byItem[K(11)].priceRating.label, anchored.byItem[K(11)].priceRating.basis], ['low', 'anchor'], '190 against 250: −24 %')
  assert.equal(anchored.groups.find((g) => g.id === '3d-drucker').anchorCents, 25000)
  assert.equal(anchored.byItem[K(13)].priceRating, null, 'the anchor never rates an accessory')
  const r = (p) => rateAd(ad('Synthetik Laptop', p), { anchorCents: 100000 }).label
  assert.deepEqual([r(700), r(900), r(1000), r(1100), r(1300)], ['very-low', 'low', 'typical', 'high', 'very-high'])
})

// ── alerts ────────────────────────────────────────────────────────────────────────────────

test('a price drop on a watched, active ad alerts; gone, unlisted, accessory and not-a-cut do not (gk tests/capture.test.mjs:96-107) [vision:gk-price-drop-alert] [vision:gk-classification-accessory]', () => {
  const m = market()
  assert.deepEqual(m.alerts.map((a) => a.id), [K(2), K(1)], 'the logged cut first, then the one the site shows')
  const [logged, shown] = m.alerts
  assert.deepEqual([logged.fromCents, logged.toCents, logged.pct, logged.shown, logged.isNew], [160000, 150000, 6, false, true])
  assert.deepEqual([shown.fromCents, shown.toCents, shown.at, shown.shown, shown.isNew], [95000, 90000, null, true, false])
  const ids = new Set(m.alerts.map((a) => a.id))
  assert.ok(!ids.has(K(5)), 'deleted: its last price is history, not a deal')
  assert.ok(!ids.has(K(6)), 'unlisted: no longer on the watchlist')
  assert.ok(!ids.has(K(13)) && !ids.has(K(14)), 'an accessory never alerts')
  assert.ok(!ids.has(K(23)), 'cut, then raised again: the last change was not a cut')
  assert.ok(!ids.has(K(43)), 'a saved-search hit is not on the watchlist')
})

test('the first capture never alerts on its own, but the site\'s struck-through price does, and is never new (gk tests/capture.test.mjs:22; a deviation) [vision:gk-price-drop-alert]', () => {
  const fresh = FIX.items.map((it) => ({ ...it, metrics: { ...it.metrics, oldPriceCents: undefined } }))
  assert.deepEqual(buildMarket(fresh, { now: NOW }).alerts, [])
  // The original only drew the old price as a chip; this port turns it into an alert. It has no
  // date, so it can never be `isNew`, which keeps a first build from announcing old cuts.
  const first = buildMarket(FIX.items, { now: NOW, since: NOW - DAY })
  assert.deepEqual(first.alerts.map((a) => [a.id, a.shown, a.isNew]), [[K(1), true, false]])
})

// ── links ─────────────────────────────────────────────────────────────────────────────────

test('"search similar": an ended ad gets a search near the learned location, 12 km (dashboard.js:344-352) [vision:gk-similar-search-link]', () => {
  const m = market()
  assert.equal(m.settings.locationId, '3331', 'learned from the owner\'s own saved search')
  assert.equal(m.byItem[K(5)].similarSearchUrl, 'https://www.kleinanzeigen.de/s-synthetik-laptop-15-m1/k0l3331r12')
  assert.equal(m.byItem[K(3)].similarSearchUrl, 'https://www.kleinanzeigen.de/s-synthetik-notebook-m2-pro/k0l3331r12', 'reserved is not on offer either')
  assert.equal(m.byItem[K(1)].similarSearchUrl, null, 'an ad on offer needs none')
  assert.equal(m.groups.find((g) => g.id === 'drohne').similarSearchUrl, 'https://www.kleinanzeigen.de/s-drohnen/k0l3331r12')
  const nationwide = buildMarket(FIX.items.filter((it) => !String(it.lists).includes('search:')), { now: NOW })
  assert.equal(nationwide.settings.locationId, null)
  assert.equal(nationwide.byItem[K(5)].similarSearchUrl, 'https://www.kleinanzeigen.de/s-synthetik-laptop-15-m1/k0', 'no location known: nationwide')
  assert.equal(market({ locationId: '9999', radiusKm: 20 }).byItem[K(5)].similarSearchUrl, 'https://www.kleinanzeigen.de/s-synthetik-laptop-15-m1/k0l9999r20')
})

test('search URLs and keywords: umlauts folded, selling words and lone letters dropped (parse.js:392-401, normalize.js)', () => {
  assert.deepEqual(tokenizeTitle('Verkaufe Synthetik Stühle – TOP! a 2 Stück'), ['synthetik', 'stuehle', '2', 'stueck'])
  assert.equal(buildSearchUrl(['synthetik', 'größe'], { locationId: '1', radius: 5 }), 'https://www.kleinanzeigen.de/s-synthetik-groesse/k0l1r5')
  assert.equal(buildSearchUrl([], {}), null)
  assert.equal(learnLocationId([{ source: 'kleinanzeigen', lists: ['search:synthetik/k0'] }]), null, 'a nationwide search teaches nothing')
})

// ── sell side ─────────────────────────────────────────────────────────────────────────────

test('a saved search: asking and ended prices apart, giveaways out, a band only with enough evidence (gk dashboard.js:472-519) [vision:gk-sell-side-reference]', () => {
  const s = market().searches.find((x) => x.list === 'search:10115/synthetik-tisch/k0l3331r12')
  assert.deepEqual([s.asking.n, s.asking.median], [3, 12000], '120, 140, 100; the 15 € accessory is out')
  assert.deepEqual([s.ended.n, s.ended.median], [3, 9500], 'deleted 90 and 110, reserved 95; the giveaway and the unknown are out')
  assert.deepEqual(s.band, { lowCents: 9250, highCents: 9500, basis: 'ended', n: 3 })
  assert.match(s.caveat, /keine bestätigten Verkaufspreise/)
  assert.deepEqual(s.excluded, { giveaways: 1, accessories: 1, unknownStatus: 1, noPrice: 0 })
  assert.equal(s.recentEnded.length, 4)
  // Two ended prices are an anecdote: the band falls back to asking prices, and says so.
  const thin = buildMarket(FIX.items.filter((it) => it.id !== K(46)), { now: NOW }).searches[0]
  assert.deepEqual([thin.band.basis, thin.band.n], ['asking', 3])
  assert.match(thin.caveat, /Nur Angebotspreise/)
  const none = buildMarket(FIX.items.filter((it) => ![K(41), K(42), K(46)].includes(it.id)), { now: NOW }).searches[0]
  assert.equal(none.band, null, 'too little evidence: no band at all')
  assert.equal(none.caveat, null)
})

// ── rules ─────────────────────────────────────────────────────────────────────────────────

test('a rules file replaces the example; a broken one fails loudly, never half-loads', () => {
  const own = { schema: 1, rules: [{ key: 'tisch', label: 'Tische', cat: 'home', match: '\\btisch\\b' }] }
  const m = buildMarket([...FIX.items.map((it) => ({ ...it, lists: [...it.lists, 'watchlist'] }))], { now: NOW, rules: own })
  assert.deepEqual(m.rules, { source: 'file', count: 1 })
  assert.equal(m.byItem[K(41)].group, 'tisch')
  assert.equal(m.byItem[K(1)].group, 'synthetik-laptop', 'a laptop no rule knows falls back: the example rules are not mixed in')
  assert.deepEqual(buildMarket(FIX.items, { now: NOW }).rules, { source: 'example', count: EXAMPLE_RULES.rules.length })
  assert.throws(() => compileRules({ rules: [{ key: 'x', label: 'X', cat: 'nope', match: 'x' }] }), /rules\[0\]\.cat/)
  assert.throws(() => compileRules({ rules: [{ key: 'x', label: 'X', cat: 'home', match: '(' }] }), /rules\[0\]\.match is not a valid regex/)
  assert.throws(() => compileRules({ rules: [{ key: 'misc-home', label: 'X', cat: 'home', match: 'x' }] }), /misc-/)
  assert.throws(() => compileRules({ rules: [{ key: 'x', label: 'X', cat: 'home', match: ['x', ''] }] }), /match\[1\]/)
  assert.throws(() => compileRules({}), /expected \{ rules/)
})

test('only kleinanzeigen items are read; the output is plain, deterministic JSON', () => {
  const a = market()
  assert.equal(a.byItem['youtube:synthetik01'], undefined)
  assert.equal(a.stats.items, FIX.items.filter((it) => it.source === 'kleinanzeigen').length)
  assert.deepEqual(JSON.parse(JSON.stringify(a)), a, 'nothing that JSON would lose')
  assert.deepEqual(market(), a, 'same input, same market')
  assert.deepEqual([a.type, a.version], ['stashling-market', 1])
  assert.throws(() => buildMarket(FIX.items, {}), /pass `now`/)
})
