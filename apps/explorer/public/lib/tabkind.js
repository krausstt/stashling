/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an open tab IS, and whether it matters for a shopping week. Pure; reads only the
 * interchange item: url, title, summary, and `ext.page` when `stashling tabs --enrich` looked at
 * the page. Rules, not a model — and every answer carries the evidence it was made from, which
 * the page shows as "warum". A rule that fires on nothing says nothing: "Sonstiges" is an honest
 * answer, a guessed "Produkt" is not.
 */

export const KINDS = Object.freeze([
  { id: 'deal', label: 'Deals', one: 'Deal' },
  { id: 'product', label: 'Produkte', one: 'Produkt' },
  { id: 'review', label: 'Tests & Vergleiche', one: 'Test' },
  { id: 'video', label: 'Videos', one: 'Video' },
  { id: 'article', label: 'Artikel', one: 'Artikel' },
  { id: 'project', label: 'Projekte & Werkzeuge', one: 'Projekt' },
  { id: 'inspiration', label: 'Inspiration', one: 'Inspiration' },
  { id: 'place', label: 'Orte & Events', one: 'Ort' },
  { id: 'social', label: 'Social', one: 'Post' },
  { id: 'search', label: 'Suchen', one: 'Suche' },
  { id: 'other', label: 'Sonstiges', one: 'Seite' },
])
export const KIND_BY_ID = Object.freeze(Object.fromEntries(KINDS.map((k) => [k.id, k])))

// ── hosts ──────────────────────────────────────────────────────────────────────────────────

/** Lower-case host without `www.`/`m.`/`mobile.`; '' for anything that is not an http(s) URL. */
export function hostOf(url) {
  let u
  try { u = new URL(String(url ?? '')) } catch { return '' }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  return u.hostname.toLowerCase().replace(/^(www\d?|m|mobile|de)\./, '')
}

const on = (host, list) => list.some((d) => host === d || host.endsWith(`.${d}`))
const AMAZON = /(^|\.)amazon\.(de|com|co\.uk|fr|it|es|nl|se|pl|com\.be|at)$|(^|\.)(amzn\.(to|eu)|a\.co)$/

const DEAL_HOSTS = ['mydealz.de', 'preisjaeger.at', 'dealabs.com', 'hotukdeals.com', 'chollometro.com', 'pepper.com',
  'pepper.pl', 'pepper.it', 'slickdeals.net', 'ozbargain.com.au', 'dealdoktor.de', 'schnaeppchenfuchs.com',
  'gg.deals', 'isthereanydeal.com', 'psprices.com', 'dealbunny.de', 'sparwelt.de', 'kleinanzeigen-deals.de']
const PRICE_HOSTS = ['idealo.de', 'idealo.at', 'idealo.co.uk', 'idealo.fr', 'geizhals.de', 'geizhals.at', 'geizhals.eu',
  'billiger.de', 'guenstiger.de', 'preis.de', 'camelcamelcamel.com', 'keepa.com', 'check24.de', 'pricespy.co.uk']
const SHOP_HOSTS = ['otto.de', 'mediamarkt.de', 'saturn.de', 'galaxus.de', 'galaxus.at', 'digitec.ch', 'notebooksbilliger.de',
  'cyberport.de', 'alternate.de', 'mindfactory.de', 'conrad.de', 'reichelt.de', 'ebay.de', 'ebay.com', 'kleinanzeigen.de',
  'apple.com', 'store.google.com', 'samsung.com', 'lidl.de', 'aldi-sued.de', 'aldi-nord.de', 'kaufland.de', 'tchibo.de',
  'ikea.com', 'zalando.de', 'aboutyou.de', 'decathlon.de', 'bergfreunde.de', 'bike-components.de', 'bike24.de',
  'rosebikes.de', 'globetrotter.de', 'douglas.de', 'dm.de', 'rossmann.de', 'tink.de', 'aliexpress.com', 'temu.com',
  'etsy.com', 'bol.com', 'thomann.de', 'coolblue.de', 'euronics.de', 'expert.de', 'gravis.de', 'backmarket.de',
  'rebuy.de', 'refurbed.de', 'asgoodasnew.de', 'store.bambulab.com', 'eu.store.bambulab.com', 'bambulab.com',
  'prusa3d.com', 'store.dji.com', 'dji.com', 'insta360.com', 'anker.com', 'ecoflow.com', 'ugreen.com', 'logitech.com',
  'steampowered.com', 'store.steampowered.com', 'playstation.com', 'nintendo.com', 'xbox.com', 'lego.com',
  'hornbach.de', 'obi.de', 'bauhaus.info', 'toom.de', 'manomano.de', 'home24.de', 'westwingnow.de', 'westwing.de',
  'shop.apotheke.com', 'zooplus.de', 'fressnapf.de', 'jbl.com', 'sonos.com', 'bose.de', 'sennheiser.com', 'teufel.de',
  'netto-online.de', 'penny.de', 'rewe.de', 'proshop.de', 'computeruniverse.net', 'caseking.de', 'arlt.com']
const REVIEW_HOSTS = ['rtings.com', 'notebookcheck.com', 'notebookcheck.net', 'test.de', 'techradar.com', 'tomsguide.com',
  'tomshardware.com', 'dpreview.com', 'gsmarena.com', 'soundguys.com', 'dxomark.com', 'outdoorgearlab.com',
  'displayninja.com', 'hardwareluxx.de', 'pcgameshardware.de', 'connect-living.de', 'testberichte.de', 'kassensturz.ch',
  'wirecutter.com', 'whathifi.com', 'avforums.com', 'versus.com', 'chip.de']
const VIDEO_HOSTS = ['youtube.com', 'youtu.be', 'vimeo.com', 'tiktok.com', 'twitch.tv', 'dailymotion.com', 'ardmediathek.de', 'zdf.de', 'arte.tv', 'netflix.com']
const PROJECT_HOSTS = ['github.com', 'gitlab.com', 'codeberg.org', 'huggingface.co', 'npmjs.com', 'pypi.org', 'crates.io',
  'makerworld.com', 'printables.com', 'thingiverse.com', 'cults3d.com', 'instructables.com', 'hackaday.io', 'hackaday.com',
  'readthedocs.io', 'stackoverflow.com', 'arxiv.org', 'paperswithcode.com', 'kaggle.com', 'colab.research.google.com', 'replit.com', 'vercel.app', 'github.io']
const INSPIRATION_HOSTS = ['pinterest.com', 'pinterest.de', 'behance.net', 'dribbble.com', 'dezeen.com', 'designboom.com',
  'archdaily.com', 'awwwards.com', 'unsplash.com', 'cosmos.so', 'are.na', 'mymind.com', 'savee.it', 'houzz.de', 'houzz.com']
const PLACE_HOSTS = ['maps.app.goo.gl', 'komoot.com', 'komoot.de', 'outdooractive.com', 'booking.com', 'airbnb.de', 'airbnb.com',
  'tripadvisor.de', 'tripadvisor.com', 'yelp.de', 'yelp.com', 'eventim.de', 'ticketmaster.de', 'ticketmaster.com',
  'eventbrite.de', 'eventbrite.com', 'meetup.com', 'lu.ma', 'luma.com', 'songkick.com', 'ra.co', 'bahn.de', 'opentable.de', 'quandoo.de']
const SOCIAL_HOSTS = ['reddit.com', 'x.com', 'twitter.com', 'instagram.com', 'threads.net', 'threads.com', 'bsky.app',
  'linkedin.com', 'facebook.com', 'tumblr.com', 'mastodon.social', 'news.ycombinator.com', 'lemmy.world']
const NEWS_HOSTS = ['heise.de', 'golem.de', 'computerbase.de', 'spiegel.de', 'zeit.de', 'sueddeutsche.de', 'faz.net', 'tagesschau.de',
  'theverge.com', 'arstechnica.com', 'wired.com', 'engadget.com', 'medium.com', 'substack.com', 't3n.de', 'netzpolitik.org',
  'nytimes.com', 'theguardian.com', 'bbc.com', 'bbc.co.uk', 'techcrunch.com', '9to5mac.com', '9to5google.com', 'macrumors.com',
  'androidauthority.com', 'caschys.blog', 'stadt-bremerhaven.de', 'mobilegeeks.de', 'notebookcheck.com', 'dev.to', 'stern.de', 'welt.de']

const reTitle = {
  deal: /\b(black\s*(friday|week)|cyber\s*(monday|week)|singles\s*day|prime\s*(day|deal)|deal|angebot|bestpreis|tiefstpreis|tiefpreis|sale|rabatt|gutschein|coupon|aktion|sparen|preisfehler|schn[aä]ppchen)\b|-\s?\d{1,2}\s?%|\d{1,2}\s?%\s?(rabatt|off|günstiger)/i,
  review: /\b(review|reviews|test|tests|im test|getestet|testbericht|vergleich|vs\.?|versus|kaufberatung|buying guide|testsieger|hands[- ]?on|unboxing|erfahrung(en)?|langzeit|worth it|lohnt (es )?sich|best\b.*\b20\d\d|beste[nrs]?\b.*\b20\d\d|top \d+)\b/i,
  shopping: /\b(kaufen|kauf|buy|shop|bestellen|preis|price|euro|€|günstig|cheap|bundle|set|angebot)\b/i,
}

/** A euro price stated in a title: "für 199 €", "199,99€", "€ 1.299". null when none. */
export function priceInText(text) {
  const t = String(text ?? '')
  const m = /(?:€\s?(\d{1,3}(?:[.\s]\d{3})*|\d+)(?:,(\d{2}))?)|(?:(\d{1,3}(?:[.\s]\d{3})*|\d+)(?:,(\d{2}|-{1,2}))?\s?(?:€|EUR\b|Euro\b))/i.exec(t)
  if (!m) return null
  const whole = (m[1] ?? m[3]).replace(/[.\s]/g, '')
  const cents = /^\d{2}$/.test(m[2] ?? m[4] ?? '') ? (m[2] ?? m[4]) : '00'
  const v = Number(`${whole}.${cents}`)
  return Number.isFinite(v) && v > 0 && v < 1e6 ? v : null
}

const PRODUCT_PATH = /\/(dp|gp\/product|gp\/aw\/d|product|products|produkt|produkte|p|item|itm|artikel|pd|pdp|buy|shop\/buy-[^/]+|s-anzeige)\/|[-_/]p\d{5,}|\/\d{6,}\.html?$|-a\d{5,}\.html|\/[a-z0-9-]+-\d{6,}(\.html)?$/i
const SEARCH_PATH = /[?&](q|query|k|keywords|search|s)=|\/(search|suche|results|s|sch)(\/|$|\?)|\/s-[a-z0-9-]+\/?/i

/**
 * `{ kind, why: [..], score, price, expired, shop }` for one item.
 * `score` is shopping relevance 0..1 (the "Black Week" lens shows ≥ 0.5).
 */
export function classify(it) {
  const url = String(it?.url ?? '')
  const host = hostOf(url)
  let path = ''
  try { const u = new URL(url); path = `${u.pathname}${u.search}` } catch { /* no URL: rules on the title only */ }
  const title = String(it?.title ?? '')
  const page = it?.ext?.page && typeof it.ext.page === 'object' ? it.ext.page : null
  const why = []
  const amazon = AMAZON.test(host)
  const shop = amazon || on(host, SHOP_HOSTS)
  const pageType = String(page?.type ?? '').toLowerCase()
  const pagePrice = Number.isFinite(page?.price?.amount) ? page.price.amount : null
  const titlePrice = priceInText(title)
  const price = pagePrice ?? titlePrice
  const expired = page?.expired === true ? true : (page?.expired === false ? false : null)

  let kind = null
  const youtubeLike = on(host, VIDEO_HOSTS)

  if (on(host, DEAL_HOSTS)) {
    kind = 'deal'; why.push(`${host}: Deal-Portal`)
  } else if (SEARCH_PATH.test(path) && (shop || on(host, ['google.com', 'google.de', 'bing.com', 'duckduckgo.com', 'youtube.com', 'ecosia.org', 'startpage.com']) || /^\/(search|s)\b/.test(path)) && !PRODUCT_PATH.test(path)) {
    kind = 'search'; why.push('Suchergebnisseite')
  } else if (on(host, PRICE_HOSTS)) {
    kind = 'product'; why.push(`${host}: Preisvergleich`)
  } else if (shop && PRODUCT_PATH.test(path)) {
    kind = 'product'; why.push(`${host}: Produktseite`)
  } else if (pageType === 'product' || pageType === 'og:product' || (pagePrice != null && !youtubeLike)) {
    kind = 'product'; why.push(pagePrice != null ? 'Seite nennt einen Preis' : 'Seite sagt: Produkt')
  } else if (youtubeLike) {
    kind = reTitle.review.test(title) ? 'review' : 'video'
    why.push(kind === 'review' ? 'Video: Test/Vergleich im Titel' : `${host}: Video`)
  } else if (on(host, REVIEW_HOSTS) || (on(host, NEWS_HOSTS) && reTitle.review.test(title))) {
    kind = 'review'; why.push(on(host, REVIEW_HOSTS) ? `${host}: Testportal` : 'Test/Vergleich im Titel')
  } else if (shop && /^\/?$/.test(path.replace(/\?.*$/, '')) === false) {
    kind = 'product'; why.push(`${host}: Shop`)
  } else if (shop) {
    kind = 'product'; why.push(`${host}: Shop-Startseite`)
  } else if (on(host, PROJECT_HOSTS) || /^docs\./.test(host)) {
    kind = 'project'; why.push(`${host}: Projekt/Werkzeug`)
  } else if (on(host, INSPIRATION_HOSTS)) {
    kind = 'inspiration'; why.push(`${host}: Inspiration`)
  } else if (on(host, PLACE_HOSTS) || /(^|\.)google\.[a-z.]+$/.test(host) && /^\/maps/.test(path) || /^goo\.gl$/.test(host) && /^\/maps/.test(path)) {
    kind = 'place'; why.push('Karte/Ort/Termin')
  } else if (on(host, SOCIAL_HOSTS)) {
    kind = 'social'; why.push(`${host}: Social`)
  } else if (reTitle.review.test(title) && (titlePrice != null || reTitle.shopping.test(title))) {
    kind = 'review'; why.push('Test/Vergleich im Titel')
  } else if (pageType === 'article' || on(host, NEWS_HOSTS) || /\/20\d\d\/\d{1,2}\//.test(path) || /\/[a-z0-9]+(-[a-z0-9]+){3,}\/?$/i.test(path.replace(/\?.*$/, ''))) {
    kind = 'article'; why.push(pageType === 'article' ? 'Seite sagt: Artikel' : 'Artikel-Adresse')
  } else {
    kind = 'other'
  }

  // A deal word in the title of a product or a deal-ish article.
  const dealWord = reTitle.deal.exec(title)
  if (dealWord && kind !== 'deal') why.push(`Titel: »${dealWord[0].trim()}«`)
  if (price != null) why.push(`Preis: ${formatEuro(price)}${pagePrice != null ? '' : ' (im Titel)'}`)
  if (expired === true) why.push('Deal abgelaufen')

  let score = { deal: 1, product: 0.9, review: 0.75, search: shop ? 0.55 : 0.2 }[kind] ?? 0
  if (dealWord) score = Math.max(score, 0.8)
  if (price != null) score = Math.max(score, 0.65)
  if ((kind === 'video' || kind === 'article' || kind === 'social') && reTitle.shopping.test(title) && reTitle.review.test(title)) score = Math.max(score, 0.55)
  if (expired === true) score = Math.min(score, 0.4)

  return { kind, why, score, price, expired, shop, host, sale: Boolean(dealWord) }
}

export function formatEuro(v) {
  if (!Number.isFinite(v)) return ''
  const s = v >= 100 || Number.isInteger(v) ? Math.round(v).toLocaleString('de-DE') : v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${s} €`
}

/** The lens: shopping-relevant means score ≥ this. */
export const SHOPPING_MIN = 0.5
