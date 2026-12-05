/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * INVENTED open tabs for the demo: two made-up devices, made-up products ("Polaris", "Nordlicht",
 * "Kranich"…), real shop and site names only as the hosts the classifier knows. Nobody's real
 * tabs are in here, and none may ever be — real tabs stay in the owner's local data directory.
 *
 * The shape is what `stashling tabs` writes: source openbrowsertabs, list `tabs:<device>`, order
 * = the tab's position, `ext.openOn` per device, `ext.page` where the page was read.
 */

import { createItem } from '../../../packages/core/src/index.js'
import { canonicalizeUrl } from '../../../packages/core/src/url.js'
import { fnv1a64 } from '../../../packages/connectors/src/_shared/hash.js'

const PHONE = { device: 'demo-phone', label: 'Demo-Telefon' }
const TABLET = { device: 'demo-tablet', label: 'Demo-Tablet' }

// [url, title, page?] — page: { price, expired, description, type }
const TABS = [
  // A product followed across a deal, two shops, a test and a video: the graph links them.
  ['https://www.mydealz.de/deals/polaris-x5-anc-kopfhorer-fur-149-eur-2400001', 'Polaris X5 ANC Kopfhörer für 149 € – Bestpreis', { price: 149, expired: false, description: 'Erfundener Deal: Over-Ear mit ANC, 40 h Akku, Black-Week-Preis bei einem großen Händler.' }],
  ['https://www.amazon.de/Polaris-X5-Kopfhorer-Bluetooth/dp/B0DEMO0001', 'Polaris X5 Over-Ear Kopfhörer Bluetooth ANC : Amazon.de: Elektronik', { price: 159.99, type: 'product' }],
  ['https://www.rtings.com/headphones/reviews/polaris/x5', 'Polaris X5 Review - RTINGS.com', { description: 'Invented review text: strong noise cancelling, slightly bass-heavy sound, good battery.' }],
  ['https://www.youtube.com/watch?v=demoX5abcde', 'Polaris X5 vs Kranich Q9 – welcher ANC Kopfhörer lohnt sich? (Test)', null],
  ['https://www.idealo.de/preisvergleich/OffersOfProduct/9000001_-x5-polaris.html', 'Polaris X5 ab 145,90 € | Preisvergleich bei idealo.de', null],
  ['https://www.galaxus.de/de/s1/product/kranich-q9-kopfhoerer-9000002', 'Kranich Q9 – Kopfhörer – Galaxus', { price: 219, type: 'product' }],
  // A camera bundle.
  ['https://www.mydealz.de/deals/nordlicht-cam-4-bundle-mit-stativ-299-eur-2400002', 'Nordlicht Cam 4 Bundle mit Stativ für 299 € [Black Friday]', { price: 299, expired: false }],
  ['https://www.mydealz.de/deals/nordlicht-cam-3-fur-199-eur-2400003', 'Nordlicht Cam 3 für 199 €', { price: 199, expired: true }],
  ['https://store.nordlicht.example/products/cam-4', 'Nordlicht Cam 4 – Offizieller Store', { price: 349, type: 'product' }],
  ['https://www.notebookcheck.com/Nordlicht-Cam-4-im-Test.900001.0.html', 'Nordlicht Cam 4 im Test: Die beste Actioncam 2026?', null],
  ['https://www.youtube.com/watch?v=demoCam4xyz', 'Nordlicht Cam 4 Review nach 3 Monaten – lohnt es sich?', null],
  // A 3D printer and filament.
  ['https://www.mydealz.de/deals/fenix-p1-3d-drucker-499-eur-2400004', 'Fenix P1 3D-Drucker für 499 € inkl. Versand', { price: 499 }],
  ['https://eu.store.bambulab.com/products/demo-filament-bundle', 'PLA Basic Bundle (4 Rollen) – Black Friday Sale', { price: 59.96, type: 'product' }],
  ['https://www.printables.com/model/900001-filament-spool-holder', 'Filament Spool Holder by demo — Printables', null],
  ['https://www.youtube.com/watch?v=demoP1abcd', 'Fenix P1 vs. Wettbewerb: Kaufberatung 3D-Drucker 2026', null],
  // More deals.
  ['https://www.mydealz.de/deals/kranich-smartwatch-s2-89-eur-2400005', 'Kranich Smartwatch S2 für 89 € (-40%)', { price: 89 }],
  ['https://www.mydealz.de/deals/lumen-led-stehlampe-39-eur-2400006', 'Lumen LED Stehlampe dimmbar 39 €', { price: 39, expired: true }],
  ['https://www.mydealz.de/deals/orbit-e-bike-akku-2400007', 'Orbit E-Bike Ersatzakku 500 Wh für 279 € – Tiefstpreis', { price: 279 }],
  ['https://www.mydealz.de/deals/sternwarte-teleskop-2400008', 'Sternwarte 114/900 Teleskop für 129 €', { price: 129 }],
  ['https://www.mydealz.de/deals/ahorn-kaffeemuehle-2400009', 'Ahorn Kaffeemühle elektrisch 49 € statt 79 €', { price: 49 }],
  ['https://www.mydealz.de/deals/vulkan-gaming-maus-2400010', 'Vulkan Gaming-Maus kabellos 29,99 €', { price: 29.99 }],
  ['https://www.mydealz.de/deals/fjord-rucksack-2400011', 'Fjord Rucksack 30 L für 59 € – Black Week', { price: 59 }],
  ['https://www.mydealz.de/deals/zirkon-ssd-2tb-2400012', 'Zirkon NVMe SSD 2 TB für 99 €', { price: 99 }],
  ['https://www.mydealz.de/deals/polar-powerstation-2400013', 'Polar Powerstation 1000 Wh für 449 €', { price: 449, expired: true }],
  ['https://www.mydealz.de/deals/glimmer-lichterkette-2400014', 'Glimmer Lichterkette 20 m für 12,99 €', { price: 12.99 }],
  // Products in shops.
  ['https://www.otto.de/p/fjord-wanderschuh-demo-S0DEMO01/', 'Fjord Wanderschuh Gore-Tex | OTTO', { price: 129.99, type: 'product' }],
  ['https://www.mediamarkt.de/de/product/_zirkon-monitor-27-9000003.html', 'ZIRKON 27" Monitor 4K 144 Hz | MediaMarkt', { price: 399, type: 'product' }],
  ['https://www.galaxus.de/de/s1/product/vulkan-tastatur-9000004', 'Vulkan Mechanische Tastatur TKL – Galaxus', { price: 89.9, type: 'product' }],
  ['https://www.amazon.de/Ahorn-Siebtraeger-Espressomaschine/dp/B0DEMO0002', 'Ahorn Siebträger Espressomaschine mit Mahlwerk', { price: 349, type: 'product' }],
  ['https://www.amazon.de/Orbit-Fahrradschloss-Faltschloss/dp/B0DEMO0003', 'Orbit Faltschloss 1000 – Fahrradschloss', { price: 64.99, type: 'product' }],
  ['https://www.ikea.com/de/de/p/demo-regal-weiss-90000005/', 'DEMOREGAL Regal, weiß – IKEA Deutschland', { price: 79, type: 'product' }],
  ['https://www.decathlon.de/p/demo-zelt-2-personen/_/R-p-900006', 'Zelt 2 Personen wasserdicht – Decathlon', { price: 99.99, type: 'product' }],
  ['https://www.thomann.de/de/demo_synthesizer.htm', 'Demo Synth Mini – Thomann', { price: 279, type: 'product' }],
  ['https://www.backmarket.de/de-de/p/demo-tablet-11/9000007', 'Demo Tablet 11 (2024) – generalüberholt', { price: 329, type: 'product' }],
  ['https://www.amazon.de/s?k=usb+c+ladegeraet+100w', 'Amazon.de : usb c ladegeraet 100w', null],
  ['https://www.kleinanzeigen.de/s-anzeige/demo-e-bike-gebraucht/3000009999-217-1234', 'Demo E-Bike gebraucht, wenig gefahren', { price: 1200 }],
  // Reviews and comparisons.
  ['https://www.rtings.com/monitor/reviews/zirkon/27-4k', 'Zirkon 27 4K Review - RTINGS.com', null],
  ['https://www.test.de/Kaffeemaschinen-im-Test-900008/', 'Siebträgermaschinen im Test: Stiftung Warentest', null],
  ['https://www.techradar.com/best/best-e-bike-locks', 'The best e-bike locks 2026: tested and rated', null],
  ['https://www.youtube.com/watch?v=demoKeyb001', 'Vulkan TKL vs. drei andere Tastaturen – ehrlicher Vergleich', null],
  ['https://www.gsmarena.com/demo_phone_8-review-9000.php', 'Demo Phone 8 review: battery life, camera, verdict', null],
  // Videos.
  ['https://www.youtube.com/watch?v=demoVid0001', 'Wie Sterne entstehen – in 10 Minuten erklärt', null],
  ['https://www.youtube.com/watch?v=demoVid0002', 'Brot backen ohne Kneten: die einfachste Methode', null],
  ['https://www.youtube.com/watch?v=demoVid0003', 'Holzwerkstatt einrichten auf 12 m²', null],
  ['https://www.youtube.com/watch?v=demoVid0004', 'Die Geschichte der Seidenstraße', null],
  ['https://vimeo.com/900000001', 'Kurzfilm: Nordlicht über dem Fjord', null],
  // Articles.
  ['https://www.heise.de/news/Neue-Akkutechnik-erklaert-9000101.html', 'Neue Akkutechnik erklärt: Was Festkörperakkus können', { type: 'article' }],
  ['https://www.golem.de/news/open-source-router-im-eigenbau-2611-9000102.html', 'Open-Source-Router im Eigenbau', { type: 'article' }],
  ['https://www.zeit.de/wissen/2026-11/warum-wir-tabs-sammeln', 'Warum wir Tabs sammeln – und nie schließen', { type: 'article' }],
  ['https://www.theverge.com/2026/11/20/demo-e-ink-tablets', 'E-ink tablets are finally getting good', { type: 'article' }],
  ['https://example-blog.invalid/2026/11/home-office-licht-richtig-planen', 'Home-Office-Licht richtig planen', { type: 'article' }],
  ['https://example-blog.invalid/sauerteig-starter-in-sieben-tagen', 'Sauerteig-Starter in sieben Tagen', { type: 'article' }],
  ['https://medium.com/@demo/building-a-second-brain-with-plain-files-900001', 'Building a second brain with plain files', { type: 'article' }],
  ['https://www.spiegel.de/wissenschaft/demo-polarlichter-2026-a-9000103', 'Polarlichter 2026: Wo man sie in Deutschland sieht', { type: 'article' }],
  // Projects and tools.
  ['https://github.com/demo/tab-mapper', 'demo/tab-mapper: Map your browser tabs onto a zoomable canvas', null],
  ['https://github.com/demo/espresso-pid', 'demo/espresso-pid: PID controller for single-boiler espresso machines', null],
  ['https://huggingface.co/demo/small-vision-model', 'demo/small-vision-model · Hugging Face', null],
  ['https://www.printables.com/model/900002-desk-cable-tray', 'Desk Cable Tray (no screws) — Printables', null],
  ['https://docs.example.invalid/getting-started', 'Getting started — Example Docs', null],
  // Inspiration.
  ['https://www.pinterest.de/pin/900000001/', 'Kleine Werkstatt Ideen | Pinterest', null],
  ['https://www.dezeen.com/2026/11/10/demo-timber-cabin/', 'Demo timber cabin on stilts overlooks a fjord', null],
  ['https://www.behance.net/gallery/900001/Demo-Poster-Series', 'Demo Poster Series on Behance', null],
  // Places and events.
  ['https://maps.app.goo.gl/demoPlace0001', 'Café am Hafen · Google Maps', null],
  ['https://www.komoot.com/de-de/tour/900000001', 'Rundweg zum Aussichtsturm | Wanderung | Komoot', null],
  ['https://www.eventim.de/event/demo-konzert-2026-900001/', 'Demo Band – Live 2026 | Tickets bei Eventim', null],
  ['https://lu.ma/demo-meetup', 'Maker Meetup im Dezember · Luma', null],
  // Social.
  ['https://bsky.app/profile/kaffee.example/post/demo01', 'Erste Woche mit dem Ahorn-Flachmahlwerk – ein Zwischenstand', null],
  ['https://mastodon.social/@werkbank/900000002', 'Filamenthalter aus Restholz, Version zwei', null],
  ['https://x.com/demo/status/900000001', 'Demo on X: "Black Friday tip: check the price history first"', null],
  // Searches and the rest.
  ['https://www.google.com/search?q=beste+kaffeemuehle+2026', 'beste kaffeemuehle 2026 - Google Suche', null],
  ['https://www.kleinanzeigen.de/s-fahrraeder/e-bike/k0c217', 'E-Bike | Kleinanzeigen', null],
  ['https://example.invalid/', 'Example', null],
  ['https://intranet.example.invalid/kalender', 'Kalender', null],
]

/** Items as `stashling tabs` would write them, at `now`; the tablet shares a few tabs. */
export function demoTabs(now) {
  const DAY = 864e5
  const out = []
  const tabletAt = new Set([0, 3, 6, 11, 41, 47, 53, 62])
  TABS.forEach(([url, title, page], i) => {
    const canonical = canonicalizeUrl(url)
    const openOn = [{ ...PHONE, position: i + 1, seenAt: now }]
    if (tabletAt.has(i)) openOn.push({ ...TABLET, position: [...tabletAt].indexOf(i) + 1, seenAt: now })
    const lists = openOn.map((o) => `tabs:${o.device}`)
    const order = Object.fromEntries(openOn.map((o) => [`tabs:${o.device}`, o.position]))
    const firstSeen = now - (TABS.length - i) * DAY * 0.6
    const p = page ? {
      status: 'ok', fetchedAt: now, httpStatus: 200, finalUrl: url, title, image: null, siteName: null, lang: 'de',
      description: page.description ?? null, type: page.type ?? null,
      price: Number.isFinite(page.price) ? { amount: page.price, currency: 'EUR' } : null,
      availability: null, publishedAt: null, expired: typeof page.expired === 'boolean' ? page.expired : null, why: 'demo',
    } : null
    out.push(createItem({
      source: 'openbrowsertabs', sourceId: fnv1a64(canonical), kind: 'link', url, canonicalUrl: canonical,
      title, summary: '', lists, order, tags: [], categories: [], metrics: {},
      times: { publishedAt: null, firstSeenAt: firstSeen, lastSeenAt: now, capturedAt: now },
      liveness: { state: 'unknown' }, membership: { state: 'listed', checkedAt: now },
      ext: { openOn, tabsFirstSeenAt: firstSeen, ...(p ? { page: p } : {}) },
    }))
  })
  return out
}
