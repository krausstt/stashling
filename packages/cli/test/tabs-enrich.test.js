/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stashling tabs --enrich`: the owner's rules, held by tests. A fake web (fetch + DNS) and a
 * fake clock stand in for the network; every page is a synthetic fixture.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  checkUrl, isPrivateAddress, isChallenge, extractPage, extractDeal, parsePrice, enrichPages, emptyCache, isDue,
  stashlingUserAgent, FRESH, LIMITS, enclosingObject,
} from '../src/tabs-enrich.js'
import { run } from '../src/run.js'
import { EXIT } from '../src/errors.js'
import { fromJsonl } from '../../core/src/interchange.js'

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const fx = (p) => readFileSync(path.join(REPO, 'fixtures', 'openbrowsertabs', p), 'utf8')
const T0 = Date.UTC(2026, 10, 23, 9, 0, 0)
const DEAL_URL = 'https://www.mydealz.de/deals/synthetisches-test-angebot-9900001'
const tick = () => new Promise((r) => setImmediate(r))

function tmp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-enrich-'))
  test.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// ── rules ───────────────────────────────────────────────────────────────────────────────────

test('never fetched: MakerWorld, idealo anywhere, Kleinanzeigen, Google sign-in and search, account pages', () => {
  const no = [
    'https://makerworld.com/de/models/9000001-hex-bit-caddy',
    'https://www.makerworld.com/en/@someone/likes',
    'https://www.idealo.de/preisvergleich/OffersOfProduct/1_synthetic.html',
    'https://idealo.co.uk/compare/1/synthetic.html',
    'https://www.idealo.at/x', 'https://idealo.fr/x', 'https://m.idealo.it/x',
    'https://www.kleinanzeigen.de/s-anzeige/synthetic/1000000001-1-1',
    'https://accounts.google.com/v3/signin/identifier',
    'https://www.google.de/search?q=synthetic', 'https://www.google.com/search?q=x',
    'https://shop.example.test/checkout/step-1', 'https://shop.example.test/cart',
    'https://shop.example.test/de/warenkorb', 'https://shop.example.test/account/orders',
    'https://login.example.test/login', 'https://example.test/oauth/authorize',
    'https://www.youtube.com/watch?v=vidAAAAAAAA', 'https://youtu.be/vidAAAAAAAA',
    'https://consent.example.test/m?continue=x',
    'https://files.example.test/manual.pdf',
  ]
  for (const u of no) assert.equal(checkUrl(u).ok, false, u)
  assert.match(checkUrl(no[0]).why, /makerworld: highly restrictive, captured only by an owner click/)
  assert.match(checkUrl(no[2]).why, /idealo: highly restrictive/)
  for (const u of ['https://news.example.test/a', 'https://www.google.de/maps/place/x', 'https://shop.example.test/p/cartography-book', DEAL_URL]) {
    assert.equal(checkUrl(u).ok, true, u)
  }
})

test('nothing private: loopback, LAN, link-local, CGNAT and local names, however written', () => {
  for (const u of [
    'http://127.0.0.1:9222/json', 'http://2130706433/', 'http://0x7f000001/', 'http://127.1/',
    'http://10.1.2.3/', 'http://172.16.0.1/', 'http://192.168.178.1/', 'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/', 'http://[::1]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://[::ffff:192.168.0.1]/',
    'http://localhost:3000/', 'http://nas.local/', 'http://fritz.box/', 'http://router/', 'http://printer.home.arpa/',
    'https://user:pw@example.test/', 'ftp://example.test/', 'file:///C:/x', 'not a url',
  ]) assert.equal(checkUrl(u).ok, false, u)
  assert.equal(isPrivateAddress('203.0.113.10'), false)
  assert.equal(isPrivateAddress('172.32.0.1'), false)
  assert.equal(isPrivateAddress('2001:db8::1'), false)
})

test('a challenge is a challenge; Cloudflare\'s everyday script is not', () => {
  assert.equal(isChallenge(fx('page-challenge.fixture.html')), true)
  assert.equal(isChallenge('<html><head><title>Just a moment...</title></head></html>'), true)
  assert.equal(isChallenge('<html><head><title>Robot Check</title></head><form action="/errors/validateCaptcha"></form></html>'), true)
  assert.equal(isChallenge(fx('page-article.fixture.html')), false)
  assert.equal(isChallenge(fx('page-deal.fixture.html')), false)
})

// ── extraction ──────────────────────────────────────────────────────────────────────────────

test('an article: OpenGraph first, entities decoded, relative image made absolute, meta date wins', () => {
  const p = extractPage(fx('page-article.fixture.html'), { url: 'https://news.example.test/2026/filament-storage' })
  assert.deepEqual(p, {
    title: 'Storing filament dry & cheap',
    description: 'Silica gel, a gasket and a hygrometer: three things that keep a spool printable for months.',
    image: 'https://news.example.test/media/2026/filament-box.jpg',
    siteName: 'Example News',
    type: 'article',
    price: null,
    availability: null,
    publishedAt: Date.parse('2026-10-02T08:30:00+02:00'),
    expired: null,
    lang: 'en-GB',
    deal: false,
  })
})

test('a product: the page\'s own Product JSON-LD offer, not the meta tags and not the related product', () => {
  const p = extractPage(fx('page-product.fixture.html'), { url: 'https://shop.example.test/p/akku-schrauber-x1' })
  assert.deepEqual(p.price, { amount: 89.9, currency: 'EUR' })
  assert.equal(p.availability, 'InStock')
  assert.equal(p.title, 'Akku-Schrauber X1')
  assert.equal(p.description, null, 'absent stays null')
  assert.equal(p.expired, null, 'only a deal can expire')
  // Meta tags alone still give a price.
  const metaOnly = extractPage('<head><meta property="product:price:amount" content="1.299,00"><meta property="product:price:currency" content="eur"></head>', { url: 'https://shop.example.test/x' })
  assert.deepEqual(metaOnly.price, { amount: 1299, currency: 'EUR' })
})

test('a deal: the page\'s own thread object - price and expiry, never a related deal or the shipping', () => {
  const live = extractPage(fx('page-deal.fixture.html'), { url: DEAL_URL })
  assert.deepEqual(live.price, { amount: 19.99, currency: 'EUR' })
  assert.equal(live.expired, false)
  assert.equal(live.deal, true)
  assert.equal(live.lang, 'de')
  assert.equal(live.image, null, 'no og:image on the page: none is guessed from the image path')
  assert.match(live.description, /\{geschweiften\} Klammern und "Zitaten"/)

  const gone = extractPage(fx('page-deal-expired.fixture.html'), { url: 'https://www.mydealz.de/deals/abgelaufenes-test-angebot-9900004' })
  assert.deepEqual(gone.price, { amount: 5, currency: 'EUR' })
  assert.equal(gone.expired, true)

  // Not a deal host: the same markup is not read as a deal.
  assert.equal(extractPage(fx('page-deal.fixture.html'), { url: 'https://deals.example.test/x-9900001' }).expired, null)
  // A deal page whose state cannot be found says nothing rather than guessing.
  assert.equal(extractDeal('<html><body>"price":9.99</body></html>', 'https://www.mydealz.de/deals/x-9900005'), null)
  assert.equal(enclosingObject('{"a":"}{","b":{"c":1},"k":2}', 21), '{"a":"}{","b":{"c":1},"k":2}')
})

test('prices are numbers whichever way they are written', () => {
  assert.equal(parsePrice('89.90'), 89.9)
  assert.equal(parsePrice('12,99'), 12.99)
  assert.equal(parsePrice('1.299,00'), 1299)
  assert.equal(parsePrice('1,299.00'), 1299)
  assert.equal(parsePrice('1.299.000'), 1299000)
  assert.equal(parsePrice(5), 5)
  assert.equal(parsePrice(''), null)
  assert.equal(parsePrice('auf Anfrage'), null)
})

// ── a fake web ──────────────────────────────────────────────────────────────────────────────

const html = (body, headers = {}) => () => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })
const status = (code, headers = {}) => () => new Response(code === 204 ? null : 'x', { status: code, headers: { 'content-type': 'text/html', ...headers } })
const redirect = (to) => () => new Response(null, { status: 302, headers: { location: to } })
const image = (bytes, type = 'image/webp', headers = {}) => () => new Response(bytes, { status: 200, headers: { 'content-type': type, ...headers } })

function fakeWeb(routes, { dns = {} } = {}) {
  const c = { t: T0 }
  const calls = []
  const sleeps = []
  let inflight = 0
  const perHost = new Map()
  const web = {
    calls, sleeps, maxInflight: 0, maxPerHost: 0,
    now: () => c.t,
    set: (t) => { c.t = t },
    sleep: async (ms) => { sleeps.push(ms); c.t += ms; await tick() },
    random: () => 0.5,
    resolveHost: async (host) => [{ address: dns[host] ?? '203.0.113.10', family: 4 }],
    fetchImpl: async (url, init) => {
      const host = new URL(url).hostname
      calls.push({ url, init, at: c.t })
      inflight += 1
      perHost.set(host, (perHost.get(host) ?? 0) + 1)
      web.maxInflight = Math.max(web.maxInflight, inflight)
      web.maxPerHost = Math.max(web.maxPerHost, perHost.get(host))
      try {
        await tick(); await tick()
        c.t += 100
        const r = routes[url]
        return r ? r(init) : new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } })
      } finally {
        inflight -= 1
        perHost.set(host, perHost.get(host) - 1)
      }
    },
  }
  return web
}

const entry = (url, sourceId = String(url.length)) => ({ key: url, url, source: 'openbrowsertabs', sourceId })
const opts = (web, extra = {}) => ({ fetchImpl: web.fetchImpl, now: web.now, sleep: web.sleep, random: web.random, resolveHost: web.resolveHost, ...extra })

test('it says who it is, sends no cookie, asks in German first, and follows no redirect blindly', async () => {
  const web = fakeWeb({ 'https://news.example.test/a': html(fx('page-article.fixture.html')) })
  await enrichPages([entry('https://news.example.test/a')], opts(web))
  const { init } = web.calls[0]
  assert.match(init.headers['user-agent'], /^Stashling\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/krausstt\/stashling\)$/)
  assert.equal(init.headers['user-agent'], stashlingUserAgent())
  assert.doesNotMatch(init.headers['user-agent'], /Mozilla|Chrome|Safari/, 'never a browser\'s name')
  assert.equal(Object.keys(init.headers).some((h) => /cookie|referer/i.test(h)), false)
  assert.equal(init.headers['accept-language'], 'de-DE,de;q=0.9,en;q=0.8')
  assert.equal(init.redirect, 'manual')
  assert.equal(init.method, 'GET')
})

test('rule skips cost no request and are recorded with their reason', async () => {
  const web = fakeWeb({})
  const { cache, report } = await enrichPages([
    entry('https://makerworld.com/de/models/9000001-x'), entry('https://www.idealo.de/preisvergleich/x'),
    entry('http://192.168.178.1/'), entry('https://www.youtube.com/watch?v=vidAAAAAAAA'),
  ], opts(web))
  assert.equal(web.calls.length, 0)
  assert.equal(cache.pages['https://www.idealo.de/preisvergleich/x'].status, 'skipped')
  assert.match(cache.pages['http://192.168.178.1/'].why, /private address/)
  assert.equal(report.hosts['makerworld.com'].skipped, 1)
})

test('every redirect hop is judged again: private targets, owner-only hosts, too many hops, private DNS', async () => {
  const loop = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`https://loop.example.test/${i}`, redirect(`https://loop.example.test/${i + 1}`)]))
  const web = fakeWeb({
    'https://a.example.test/x': redirect('http://10.0.0.5/admin'),
    'https://b.example.test/x': redirect('https://www.idealo.de/preisvergleich/x'),
    'https://c.example.test/x': redirect('/moved'),
    'https://c.example.test/moved': html(fx('page-article.fixture.html')),
    'https://d.example.test/x': redirect('https://rebind.example.test/'),
    ...loop,
  }, { dns: { 'evil.example.test': '192.168.1.10', 'rebind.example.test': '127.0.0.1' } })
  const { cache } = await enrichPages(['https://a.example.test/x', 'https://b.example.test/x', 'https://c.example.test/x',
    'https://d.example.test/x', 'https://loop.example.test/0', 'https://evil.example.test/x'].map((u) => entry(u)), opts(web))
  assert.match(cache.pages['https://a.example.test/x'].why, /^redirected: private address 10\.0\.0\.5/)
  assert.match(cache.pages['https://b.example.test/x'].why, /^redirected: idealo/)
  assert.equal(cache.pages['https://c.example.test/x'].status, 'ok')
  assert.equal(cache.pages['https://c.example.test/x'].finalUrl, 'https://c.example.test/moved')
  assert.match(cache.pages['https://d.example.test/x'].why, /resolves to a private address \(127\.0\.0\.1\)/)
  assert.equal(cache.pages['https://loop.example.test/0'].status, 'error')
  assert.match(cache.pages['https://loop.example.test/0'].why, /more than 5 redirects/)
  assert.match(cache.pages['https://evil.example.test/x'].why, /private address/)
  assert.equal(web.calls.filter((x) => x.url.startsWith('http://10.') || x.url.includes('idealo') || x.url.includes('rebind') || x.url.includes('evil')).length, 0, 'none of them was requested')
  assert.equal(web.calls.filter((x) => x.url.startsWith('https://loop.')).length, 6, 'the first request and five redirects, no more')
})

test('ONE STRIKE: a 429 stops the host for the run and for three days; never retried in a loop', async () => {
  const urls = [1, 2, 3].map((n) => `https://busy.example.test/p/${n}`)
  const web = fakeWeb({
    [urls[0]]: status(429), [urls[1]]: html(fx('page-article.fixture.html')), [urls[2]]: html(fx('page-article.fixture.html')),
    'https://calm.example.test/a': html(fx('page-article.fixture.html')),
  })
  const run1 = await enrichPages([...urls, 'https://calm.example.test/a'].map((u) => entry(u)), opts(web))
  assert.equal(web.calls.filter((x) => x.url.includes('busy.')).length, 1, 'one request, then nothing')
  assert.equal(run1.cache.pages[urls[0]].status, 'blocked')
  assert.equal(run1.cache.pages[urls[0]].httpStatus, 429)
  assert.equal(run1.cache.pages[urls[1]], undefined, 'not tried, so nothing is claimed about it')
  assert.deepEqual(run1.report.hosts['busy.example.test'], { ok: 0, blocked: 1, skipped: 0, error: 0, cached: 0, held: 2 })
  assert.equal(run1.cache.hosts['busy.example.test'].httpStatus, 429)
  assert.equal(run1.cache.pages['https://calm.example.test/a'].status, 'ok', 'other hosts carry on')

  web.set(T0 + 2 * 86_400_000)
  const before = web.calls.length
  await enrichPages(urls.map((u) => entry(u)), opts(web, { cache: run1.cache }))
  assert.equal(web.calls.length, before, 'still held two days later')

  web.set(T0 + FRESH.blocked + 1000)
  await enrichPages(urls.map((u) => entry(u)), opts(web, { cache: run1.cache }))
  assert.ok(web.calls.length > before, 'asked again after three days')
})

test('a challenge page is a strike too, whatever its status', async () => {
  const web = fakeWeb({
    'https://walled.example.test/1': html(fx('page-challenge.fixture.html')),
    'https://walled.example.test/2': html(fx('page-article.fixture.html')),
    'https://walled2.example.test/1': status(403),
    'https://walled3.example.test/1': status(503),
  })
  const { cache } = await enrichPages(['https://walled.example.test/1', 'https://walled.example.test/2', 'https://walled2.example.test/1', 'https://walled3.example.test/1'].map((u) => entry(u)), opts(web))
  assert.equal(cache.pages['https://walled.example.test/1'].why, 'challenge page')
  assert.equal(web.calls.filter((x) => x.url.includes('walled.')).length, 1)
  assert.ok(cache.hosts['walled2.example.test'] && cache.hosts['walled3.example.test'])
})

test('pacing: one request per host at a time, 2-5 s apart, at most 4 hosts at once', async () => {
  const routes = {}
  const entries = []
  for (let h = 1; h <= 6; h += 1) {
    for (let p = 1; p <= 3; p += 1) {
      const u = `https://h${h}.example.test/p/${p}`
      routes[u] = html(fx('page-article.fixture.html'))
      entries.push(entry(u))
    }
  }
  const web = fakeWeb(routes)
  await enrichPages(entries, opts(web, { random: Math.random }))
  assert.equal(web.calls.length, 18)
  assert.equal(web.maxPerHost, 1, 'never two requests in flight to one host')
  assert.ok(web.maxInflight <= LIMITS.maxHosts, `at most 4 at once (saw ${web.maxInflight})`)
  assert.ok(web.maxInflight > 1, 'hosts do run side by side')
  for (let h = 1; h <= 6; h += 1) {
    const at = web.calls.filter((x) => x.url.includes(`//h${h}.`)).map((x) => x.at)
    for (let i = 1; i < at.length; i += 1) assert.ok(at[i] - at[i - 1] >= 2000, `h${h}: ${at[i] - at[i - 1]} ms apart`)
  }
  assert.ok(web.sleeps.length > 0 && web.sleeps.every((ms) => ms > 0 && ms <= 5000), web.sleeps.join(','))
})

test('limits: only HTML is read, at most 1.5 MB of it; pictures only as images, at most 2 MB', async () => {
  let pulled = 0
  const head = new TextEncoder().encode('<html><head><meta property="og:title" content="Huge page"></head><body>')
  const huge = () => new Response(new ReadableStream({
    pull(ctl) {
      if (pulled >= 4 * 1024 * 1024) { ctl.close(); return }
      const chunk = pulled === 0 ? head : new Uint8Array(65_536).fill(32)
      pulled += chunk.length
      ctl.enqueue(chunk)
    },
  }), { status: 200, headers: { 'content-type': 'text/html' } })
  const dir = tmp()
  const web = fakeWeb({
    'https://big.example.test/a': huge,
    'https://files.example.test/data': html('{"a":1}', { 'content-type': 'application/json' }),
    'https://pics.example.test/a': html('<head><meta property="og:image" content="https://img.example.test/huge.jpg"></head>'),
    'https://img.example.test/huge.jpg': image(new Uint8Array(10), 'image/jpeg', { 'content-length': String(3 * 1024 * 1024) }),
    'https://pics.example.test/b': html('<head><meta property="og:image" content="https://img.example.test/not-an-image"></head>'),
    'https://img.example.test/not-an-image': html('<html></html>'),
  })
  const { cache, report } = await enrichPages(['https://big.example.test/a', 'https://files.example.test/data', 'https://pics.example.test/a', 'https://pics.example.test/b'].map((u) => entry(u)), opts(web, { thumbsDir: dir }))
  assert.equal(cache.pages['https://big.example.test/a'].status, 'ok')
  assert.equal(cache.pages['https://big.example.test/a'].title, 'Huge page')
  assert.match(cache.pages['https://big.example.test/a'].why, /first 1536 KB only/)
  assert.ok(pulled <= LIMITS.maxPageBytes + 3 * 65_536, `stopped reading at ${pulled} bytes`)
  assert.match(cache.pages['https://files.example.test/data'].why, /not html \(application\/json\)/)
  assert.equal(report.thumbs.failed, 2)
  assert.equal(readdirSync(dir).length, 0, 'no file for a picture that was too big or not a picture')
})

test('pictures land where the explorer looks, and are not fetched again while unchanged', async () => {
  const dir = tmp()
  const page = 'https://shop.example.test/p/akku-schrauber-x1'
  const web = fakeWeb({ [page]: html(fx('page-product.fixture.html')), 'https://img.example.test/p/x1-front.webp': image(new Uint8Array([82, 73, 70, 70])) })
  const e = { ...entry(page), sourceId: 'b92eed7a2a84cafa' }
  const first = await enrichPages([e], opts(web, { thumbsDir: dir }))
  assert.equal(first.report.thumbs.saved, 1)
  assert.ok(existsSync(path.join(dir, 'openbrowsertabs', 'b92eed7a2a84cafa.webp')))
  // Eight days later the page is due again, the picture is the same: one request, not two.
  web.set(T0 + 8 * 86_400_000)
  const n = web.calls.length
  const second = await enrichPages([e], opts(web, { thumbsDir: dir, cache: first.cache }))
  assert.equal(web.calls.length, n + 1)
  assert.equal(second.report.thumbs.kept, 1)
})

test('freshness: a page is asked again after 7 days, a deal after 12 hours, an error after a day', () => {
  const now = T0
  assert.equal(isDue(null, now), true)
  assert.equal(isDue({ status: 'ok', fetchedAt: now - 6 * 86_400_000 }, now), false)
  assert.equal(isDue({ status: 'ok', fetchedAt: now - 8 * 86_400_000 }, now), true)
  assert.equal(isDue({ status: 'ok', deal: true, fetchedAt: now - 11 * 3_600_000 }, now), false)
  assert.equal(isDue({ status: 'ok', deal: true, fetchedAt: now - 13 * 3_600_000 }, now), true)
  assert.equal(isDue({ status: 'blocked', fetchedAt: now - 2 * 86_400_000 }, now), false)
  assert.equal(isDue({ status: 'blocked', fetchedAt: now - 4 * 86_400_000 }, now), true)
  assert.equal(isDue({ status: 'error', fetchedAt: now - 3_600_000 }, now), false)
  assert.equal(isDue({ status: 'ok', fetchedAt: now - 9 * 86_400_000, lastAttempt: { at: now - 3_600_000, status: 'error' } }, now), false, 'a failed retry waits a day')
  assert.deepEqual(emptyCache(), { type: 'stashling-tabs-enrich', version: 1, pages: {}, hosts: {} })
})

test('a good page that fails on its next visit keeps what it said', async () => {
  const u = 'https://news.example.test/a'
  let fail = false
  const web = fakeWeb({ [u]: () => (fail ? new Response('x', { status: 500, headers: { 'content-type': 'text/html' } }) : html(fx('page-article.fixture.html'))()) })
  const first = await enrichPages([entry(u)], opts(web))
  fail = true
  web.set(T0 + 8 * 86_400_000)
  const { cache } = await enrichPages([entry(u)], opts(web, { cache: first.cache }))
  assert.equal(cache.pages[u].status, 'ok')
  assert.equal(cache.pages[u].title, 'Storing filament dry & cheap')
  assert.equal(cache.pages[u].lastAttempt.why, 'HTTP 500')
})

test('`stashling tabs --enrich` end to end: deal state, skips and pictures reach the bundle', async () => {
  const targets = JSON.parse(fx('devtools-json-list.fixture.json'))
  const web = fakeWeb({
    'https://news.example.test/2026/filament-storage?utm_source=share': html(fx('page-article.fixture.html')),
    'https://news.example.test/media/2026/filament-box.jpg': image(new Uint8Array([255, 216, 255]), 'image/jpeg'),
    'https://recipes.example.test/apfel-zimt-kuchen': status(404),
    'https://docs.example.test/guide/setup-wizard': html('<html lang="en"><head><title>Setup wizard</title></head></html>'),
    [DEAL_URL]: html(fx('page-deal.fixture.html')),
    'https://shop.example.test/p/akku-schrauber-x1': html(fx('page-product.fixture.html')),
    'https://img.example.test/p/x1-front.webp': image(new Uint8Array([82, 73, 70, 70])),
  })
  const phoneFetch = async (url, init) => {
    if (url.endsWith('/json/version')) return new Response('{"Browser":"Chrome/999.0.0.0","Android-Package":"com.android.chrome"}')
    if (url.endsWith('/json/list')) return new Response(JSON.stringify(targets))
    return web.fetchImpl(url, init)
  }
  const runAdb = async (args) => {
    const a = args.join(' ')
    if (a === 'devices -l') return { code: 0, stdout: 'List of devices attached\nEX0000000001 device model:EX_1\n', stderr: '' }
    if (a.endsWith('cat /proc/net/unix')) return { code: 0, stdout: '0: 00000002 0 10000 0001 01 1 @chrome_devtools_remote\n', stderr: '' }
    if (a.includes('forward tcp:0')) return { code: 0, stdout: '40001\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const dir = tmp()
  const thumbs = tmp()
  const out = []
  const code = await run(['tabs', '--dir', dir, '--device-name', 'Test Phone', '--enrich', '--thumbs', thumbs], {
    out: (s) => out.push(s), err: () => {}, isTTY: false, env: {},
    tabsDeps: { runAdb, fetchImpl: phoneFetch, now: web.now, sleep: web.sleep, random: web.random, resolveHost: web.resolveHost },
  })
  assert.equal(code, EXIT.OK, out.join(''))
  const text = out.join('')
  assert.match(text, /enrichment: \d+ page request\(s\)/)
  assert.match(text, /mydealz\.de\s+1\s+0\s+0\s+0/)
  assert.match(text, /pictures: 2 saved/)

  const items = fromJsonl(readFileSync(path.join(dir, 'tabs-latest.jsonl'), 'utf8')).items
  const by = (s) => items.find((i) => i.url.includes(s))
  assert.deepEqual(by('mydealz').ext.page.price, { amount: 19.99, currency: 'EUR' })
  assert.equal(by('mydealz').ext.page.expired, false)
  assert.equal(by('makerworld').ext.page.status, 'skipped')
  assert.equal(by('192.168.178.1').ext.page.status, 'skipped')
  assert.equal(by('youtube').ext.page.status, 'skipped')
  assert.equal(by('youtube').thumb.derived, true)
  assert.equal(by('apfel').ext.page.status, 'error')
  assert.equal(by('filament-storage').thumb.url, 'https://news.example.test/media/2026/filament-box.jpg')
  assert.equal(web.calls.filter((c) => /makerworld|idealo|192\.168|youtube/.test(c.url)).length, 0)
  const enrichFile = JSON.parse(readFileSync(path.join(dir, 'enrich.json'), 'utf8'))
  assert.equal(enrichFile.type, 'stashling-tabs-enrich')
  assert.deepEqual(readdirSync(path.join(thumbs, 'openbrowsertabs')).map((f) => path.extname(f)).sort(), ['.jpg', '.webp'])
})
