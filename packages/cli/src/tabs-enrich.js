/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stashling tabs --enrich`: a polite look at each open tab's page — title, description,
 * picture, price, whether a deal has expired. OFF unless asked for.
 *
 * THE RULES ARE THE OWNER'S, AND THEY ARE HARD:
 *
 *  - Some sources are never fetched by a machine at all. MakerWorld and idealo are "highly
 *    restrictive": they are only ever captured by an owner's click. Kleinanzeigen, Google
 *    sign-in and search, and every login/checkout/cart/account page are skipped as well.
 *  - Nothing private is ever touched. A tab on the router, a NAS or `localhost` is a URL in a
 *    list, not an invitation: private, loopback and link-local addresses are refused, whether
 *    written as an IP or reached by a name that resolves to one, and every redirect hop is
 *    checked again.
 *  - It says who it is (`Stashling/<version> (+repo)`), sends no cookies, and never imitates a
 *    browser.
 *  - ONE STRIKE per host per run. A 403, 429 or 503, or a challenge page, stops that host for
 *    the run and for three days after. It is never retried in a loop and never worked around.
 *  - One request in flight per host, 2-5 s apart, at most 4 hosts at once. Fresh entries are not
 *    fetched again: 7 days for a page, 12 hours for a deal.
 *
 * Extraction is regular expressions over at most 1.5 MB of HTML — no dependencies, no DOM.
 * Absent stays null: a field this cannot read is not a field it guesses.
 */

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import { thumbBase, THUMB_EXTENSIONS } from '../../../hosts/edge-linux/driver/thumbs.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

export const LIMITS = Object.freeze({
  timeoutMs: 15_000,
  maxRedirects: 5,
  maxPageBytes: 1.5 * 1024 * 1024,
  maxImageBytes: 2 * 1024 * 1024,
  minGapMs: 2_000,
  maxGapMs: 5_000,
  maxHosts: 4,
})

export const FRESH = Object.freeze({ ok: 7 * DAY, deal: 12 * HOUR, blocked: 3 * DAY, error: DAY })

export const ENRICH_TYPE = 'stashling-tabs-enrich'

export function stashlingUserAgent() {
  let v = '0.0.0'
  try { v = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version } catch { /* keep 0.0.0 */ }
  return `Stashling/${v} (+https://github.com/krausstt/stashling)`
}

// ── the rules ───────────────────────────────────────────────────────────────────────────────

const v4 = (ip) => ip.split('.').map(Number)

/** Private, loopback, link-local, CGNAT, multicast, reserved — anything that is not the public web. */
export function isPrivateAddress(ip) {
  const s = String(ip ?? '').replace(/^\[|\]$/g, '').toLowerCase()
  const fam = isIP(s)
  if (fam === 4) {
    const [a, b] = v4(s)
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19)) || a >= 224
  }
  if (fam === 6) {
    if (s === '::' || s === '::1') return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
    if (mapped) return isPrivateAddress(mapped[1])
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(s)) return true   // mapped, hex-written: refuse
    const first = parseInt(s.split(':')[0] || '0', 16)
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00
  }
  return false
}

const LOCAL_NAME = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|home\.arpa|fritz\.box)$|^speedport\.ip$/i

/** Owner rules by host. MakerWorld and idealo are only ever captured by an owner's click. */
const HOST_RULES = [
  [/(^|\.)makerworld\.com$/i, 'makerworld: highly restrictive, captured only by an owner click'],
  [/(^|\.)idealo\.[a-z]{2,3}(\.[a-z]{2})?$/i, 'idealo: highly restrictive, captured only by an owner click'],
  [/(^|\.)kleinanzeigen\.de$/i, 'kleinanzeigen: not fetched by machine'],
  [/^accounts\.google\.com$/i, 'google sign-in'],
  [/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i, 'youtube: thumbnail derived from the id, page not fetched'],
]
const GOOGLE = /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/i
const PRIVATE_PATH = /(^|\/)(login|log-in|signin|sign-in|signup|sign-up|logout|log-out|register|checkout|check-out|cart|basket|warenkorb|kasse|account|accounts|myaccount|my-account|konto|mein-konto|auth|oauth|oauth2|sso|password|passwort)(\/|$|\.|;)/i
const NOT_A_PAGE = /\.(pdf|zip|gz|tgz|rar|7z|apk|exe|msi|dmg|iso|mp3|mp4|m4a|mov|avi|mkv|webm|jpe?g|png|gif|webp|avif|svg|stl|3mf|step|stp)$/i

/**
 * May this URL be fetched at all? Static rules only (no DNS): `{ ok, url }` or `{ ok:false, why }`.
 * `kind: 'image'` skips the page-only rules (a picture is not a login page).
 */
export function checkUrl(raw, { kind = 'page' } = {}) {
  let u
  try { u = new URL(raw) } catch { return { ok: false, why: 'not a URL' } }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, why: `not http(s) (${u.protocol})` }
  if (u.username || u.password) return { ok: false, why: 'credentials in the URL' }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (isIP(host)) {
    if (isPrivateAddress(host)) return { ok: false, why: `private address ${host}` }
  } else {
    if (!host.includes('.') || LOCAL_NAME.test(host)) return { ok: false, why: `local host ${host}` }
    if (/^consent\./.test(host)) return { ok: false, why: `consent wall (${host})` }
    for (const [re, why] of HOST_RULES) if (re.test(host)) return { ok: false, why }
    if (kind === 'page' && GOOGLE.test(host) && /^\/search\b/.test(u.pathname)) return { ok: false, why: 'google search results' }
  }
  if (kind === 'page') {
    if (PRIVATE_PATH.test(u.pathname)) return { ok: false, why: 'login/checkout/cart/account page' }
    if (NOT_A_PAGE.test(u.pathname)) return { ok: false, why: 'not a web page (file link)' }
  }
  return { ok: true, url: u, host }
}

/** Does the NAME resolve somewhere private? (A public-looking name pointing at 192.168.x.x.) */
async function checkResolves(host, resolveHost) {
  if (isIP(host)) return { ok: true }
  let addrs
  try { addrs = await resolveHost(host) } catch (err) { return { ok: false, status: 'error', why: `dns: ${err.code ?? err.message}` } }
  const priv = (addrs ?? []).find((a) => isPrivateAddress(a?.address ?? a))
  return priv ? { ok: false, status: 'skipped', why: `resolves to a private address (${priv.address ?? priv})` } : { ok: true }
}

const defaultResolve = (host) => lookup(host, { all: true, verbatim: true })

export const DEAL_HOST = /(^|\.)(mydealz\.de|preisjaeger\.at|dealabs\.com|hotukdeals\.com|pepper\.[a-z]{2,3}(\.[a-z]{2})?)$/i
const DEAL_CURRENCY = { 'mydealz.de': 'EUR', 'preisjaeger.at': 'EUR', 'dealabs.com': 'EUR', 'hotukdeals.com': 'GBP' }
export const isDealUrl = (url) => { try { return DEAL_HOST.test(new URL(url).hostname) } catch { return false } }

/**
 * A challenge or bot wall, not the page: Cloudflare's interstitial ("Just a moment…",
 * "Nur einen Moment…", `cf-chl`), a block page, or a CAPTCHA. Normal Cloudflare pages carry
 * `/cdn-cgi/challenge-platform/` scripts too, so that alone is NOT a challenge.
 */
export function isChallenge(html) {
  const s = String(html ?? '')
  const head = s.slice(0, 65536)
  if (/cf-chl|_cf_chl_opt/i.test(head)) return true
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? ''
  if (/just a moment|nur einen moment|attention required|captcha|robot check|are you a (?:human|robot)|access denied/i.test(title)) return true
  return s.length < 20_000 && /captcha/i.test(s)
}

// ── extraction ──────────────────────────────────────────────────────────────────────────────

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü',
  Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', euro: '€', pound: '£', ndash: '–', mdash: '—', hellip: '…',
  laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', copy: '©', reg: '®', trade: '™' }

export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return NAMED[e] ?? NAMED[e.toLowerCase()] ?? m
  })
}

const clean = (s) => {
  const t = decodeEntities(String(s ?? '')).replace(/\s+/g, ' ').trim()
  return t || null
}

function cut(s, max = 600) {
  if (!s || s.length <= max) return s
  const c = s.slice(0, max - 1)
  const sp = c.lastIndexOf(' ')
  return `${(sp > max / 2 ? c.slice(0, sp) : c).trimEnd()}…`
}

function attrsOf(tag) {
  const out = {}
  for (const m of tag.matchAll(/([^\s=/<>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
  }
  return out
}

/** "1299.00", "12,99", "1.299,00", 12.5 → a number; anything else → null. */
export function parsePrice(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null
  let s = String(v ?? '').replace(/[^\d.,]/g, '')
  if (!s || !/\d/.test(s)) return null
  const dot = s.lastIndexOf('.')
  const comma = s.lastIndexOf(',')
  if (dot >= 0 && comma >= 0) {
    const dec = dot > comma ? '.' : ','
    s = s.split(dec === '.' ? ',' : '.').join('').replace(dec, '.')
  } else if (comma >= 0) {
    s = /,\d{1,2}$/.test(s) && s.split(',').length === 2 ? s.replace(',', '.') : s.split(',').join('')
  } else if (s.split('.').length > 2) {
    s = s.split('.').join('')
  }
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 ? n : null
}

const absolute = (u, base) => {
  if (!u) return null
  try {
    const x = new URL(decodeEntities(u).trim(), base)
    return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null
  } catch { return null }
}

const types = (n) => [].concat(n?.['@type'] ?? []).map(String)

function ldNodes(html) {
  const out = []
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let v
    try { v = JSON.parse(m[1].trim()) } catch { continue }
    for (const top of [].concat(v)) {
      if (!top || typeof top !== 'object') continue
      out.push(top)
      for (const g of [].concat(top['@graph'] ?? [])) if (g && typeof g === 'object') out.push(g)
    }
  }
  return out
}

function offerOf(product) {
  for (const o of [].concat(product?.offers ?? [])) {
    if (!o || typeof o !== 'object') continue
    const amount = parsePrice(o.price ?? o.lowPrice ?? o.priceSpecification?.price)
    if (amount === null) continue
    return {
      amount,
      currency: typeof (o.priceCurrency ?? o.priceSpecification?.priceCurrency) === 'string'
        ? (o.priceCurrency ?? o.priceSpecification.priceCurrency).toUpperCase() : null,
      availability: typeof o.availability === 'string' ? o.availability.replace(/^https?:\/\/schema\.org\//i, '') : null,
    }
  }
  return null
}

/** Where a JSON object that contains position `idx` starts and ends, strings respected. */
export function enclosingObject(s, idx, maxScan = 400_000) {
  const escaped = (i) => { let n = 0; for (let j = i - 1; j >= 0 && s[j] === '\\'; j -= 1) n += 1; return n % 2 === 1 }
  let depth = 0
  let inStr = false
  let start = -1
  for (let i = idx - 1; i >= 0 && idx - i < maxScan; i -= 1) {
    const c = s[i]
    if (c === '"' && !escaped(i)) { inStr = !inStr; continue }
    if (inStr) continue
    if (c === '}') depth += 1
    else if (c === '{') { if (depth === 0) { start = i; break } depth -= 1 }
  }
  if (start < 0) return null
  depth = 0
  inStr = false
  for (let i = start; i < s.length && i - start < maxScan; i += 1) {
    const c = s[i]
    if (c === '"' && !escaped(i)) { inStr = !inStr; continue }
    if (inStr) continue
    if (c === '{') depth += 1
    else if (c === '}') { depth -= 1; if (depth === 0) return s.slice(start, i + 1) }
  }
  return null
}

/**
 * A Pepper-platform deal page (mydealz, preisjaeger, dealabs, hotukdeals, pepper.*). Measured on
 * one public mydealz deal on 2026-11-23: no og:* tags and no Product JSON-LD; the deal is an
 * object in the page's embedded state, keyed `"threadId":"<id>"`, carrying `price` (a number),
 * `isExpired` (a boolean), `title` and `metaDescription`. The page also embeds RELATED deals with
 * their own `price`, and the deal itself has `shipping.price` — so the object is located by the
 * page's own thread id and parsed as JSON, never scraped with a loose regex.
 */
export function extractDeal(html, url) {
  const s = String(html ?? '')
  const id = /data-t-d=['"]\{(?:"|&quot;)threadId(?:"|&quot;):(\d+)/.exec(s)?.[1]
    ?? /-(\d{4,})(?:[/?#]|$)/.exec(new URL(url).pathname)?.[1]
    ?? /\/share-deal\/(\d+)/.exec(s)?.[1]
  if (!id) return null
  for (const text of [s, s.includes('&quot;threadId&quot;') ? decodeEntities(s) : null].filter(Boolean)) {
    for (const m of text.matchAll(new RegExp(`"threadId":"?${id}"?[,}]`, 'g'))) {
      const body = enclosingObject(text, m.index)
      if (!body) continue
      let o
      try { o = JSON.parse(body) } catch { continue }
      if (!o || typeof o !== 'object' || !('price' in o || 'isExpired' in o)) continue
      const amount = parsePrice(o.price)
      const symbol = typeof o.displayPrice === 'string' ? o.displayPrice : ''
      const host = new URL(url).hostname.replace(/^www\./, '')
      const currency = /€/.test(symbol) ? 'EUR' : /£/.test(symbol) ? 'GBP' : (DEAL_CURRENCY[host] ?? null)
      return {
        threadId: id,
        price: amount === null ? null : { amount, currency },
        expired: typeof o.isExpired === 'boolean' ? o.isExpired : null,
        title: typeof o.title === 'string' ? clean(o.title) : null,
        description: typeof o.metaDescription === 'string' ? clean(o.metaDescription)
          : typeof o.metadata?.description === 'string' ? clean(o.metadata.description) : null,
      }
    }
  }
  return null
}

/**
 * Everything this reads from one page. Every key is present; what the page does not say is null.
 */
export function extractPage(html, { url, finalUrl = url } = {}) {
  const s = String(html ?? '')
  const end = s.search(/<\/head\s*>/i)
  const head = s.slice(0, end > 0 ? end : 262_144)
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrsOf(m[0]))
  const meta = (...keys) => {
    for (const k of keys) {
      for (const a of metas) {
        const name = String(a.property ?? a.name ?? '').toLowerCase()
        if (name === k && a.content && a.content.trim()) return a.content
      }
    }
    return null
  }
  const ld = ldNodes(s)
  const product = ld.find((n) => types(n).some((t) => /^Product$/i.test(t)))
  const looseOffer = ld.find((n) => types(n).some((t) => /^(Aggregate)?Offer$/i.test(t)))
  const offer = offerOf(product) ?? (looseOffer ? offerOf({ offers: looseOffer }) : null)
  const published = meta('article:published_time') ?? ld.map((n) => n.datePublished).find((d) => typeof d === 'string') ?? null
  const publishedAt = published && Number.isFinite(Date.parse(published)) ? Date.parse(published) : null

  const metaAmount = parsePrice(meta('product:price:amount', 'og:price:amount'))
  const metaCurrency = meta('product:price:currency', 'og:price:currency')
  const deal = isDealUrl(finalUrl) ? extractDeal(s, finalUrl) : null

  let price = null
  if (deal?.price) price = deal.price
  else if (offer) price = { amount: offer.amount, currency: offer.currency }
  else if (metaAmount !== null) price = { amount: metaAmount, currency: metaCurrency ? metaCurrency.trim().toUpperCase() : null }

  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]
  return {
    title: clean(meta('og:title', 'twitter:title')) ?? deal?.title ?? clean(titleTag),
    description: cut(clean(meta('og:description', 'description', 'twitter:description')) ?? deal?.description ?? null),
    image: absolute(meta('og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src'), finalUrl),
    siteName: clean(meta('og:site_name')),
    type: clean(meta('og:type')),
    price,
    availability: offer?.availability ?? clean(meta('product:availability', 'og:availability')),
    publishedAt,
    expired: deal ? deal.expired : null,
    lang: clean(/<html\b[^>]*\blang\s*=\s*["']?([A-Za-z0-9-]+)/i.exec(s)?.[1]),
    deal: Boolean(deal),
  }
}

// ── fetching ────────────────────────────────────────────────────────────────────────────────

const REDIRECT = new Set([301, 302, 303, 307, 308])
const STRIKE = new Set([403, 429, 503])
const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' }

async function readCapped(res, max) {
  const reader = res.body?.getReader?.()
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer())
    return { bytes: buf.subarray(0, max), over: buf.length > max }
  }
  const chunks = []
  let total = 0
  let over = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
    if (total >= max) { over = total > max; await reader.cancel().catch(() => {}); break }
  }
  const out = new Uint8Array(Math.min(total, max))
  let o = 0
  for (const c of chunks) {
    const take = Math.min(c.length, out.length - o)
    out.set(c.subarray(0, take), o)
    o += take
    if (o >= out.length) break
  }
  return { bytes: out, over }
}

function decode(bytes, contentType) {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1]
  if (!charset) charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 2048)))?.[1]
  try { return new TextDecoder(charset || 'utf-8').decode(bytes) } catch { return new TextDecoder('utf-8').decode(bytes) }
}

const drain = (res) => res.body?.cancel?.().catch(() => {})

/**
 * GET with the host rules re-checked on every hop. Never throws.
 * @returns {Promise<object>} `{ status:'ok', … }` or `{ status:'skipped'|'blocked'|'error', why, … }`
 */
async function fetchChecked(startUrl, kind, ctx) {
  let current = startUrl
  for (let hop = 0; hop <= ctx.limits.maxRedirects; hop += 1) {
    const rule = checkUrl(current, { kind })
    if (!rule.ok) return { status: 'skipped', why: hop ? `redirected: ${rule.why}` : rule.why, finalUrl: current }
    const host = rule.host
    if (ctx.isBlocked(host)) return { status: 'held', why: `${host} is blocked for now`, host }
    const dns = await checkResolves(host, ctx.resolveHost)
    if (!dns.ok) return { status: dns.status, why: hop ? `redirected: ${dns.why}` : dns.why, finalUrl: current }
    let res
    try {
      res = await ctx.fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': ctx.userAgent,
          accept: kind === 'image' ? 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9' : 'text/html,application/xhtml+xml;q=0.9',
          'accept-language': 'de-DE,de;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(ctx.limits.timeoutMs),
      })
    } catch (err) {
      return { status: 'error', why: err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : `network: ${String(err?.message ?? err).slice(0, 80)}`, finalUrl: current }
    }
    if (REDIRECT.has(res.status)) {
      drain(res)
      const loc = res.headers.get('location')
      if (!loc) return { status: 'error', httpStatus: res.status, why: 'redirect without a location', finalUrl: current }
      current = new URL(loc, current).href
      continue
    }
    if (STRIKE.has(res.status)) {
      drain(res)
      return { status: 'blocked', httpStatus: res.status, why: `HTTP ${res.status}`, finalUrl: current, strike: host }
    }
    if (res.status !== 200) {
      drain(res)
      return { status: 'error', httpStatus: res.status, why: `HTTP ${res.status}`, finalUrl: current }
    }
    const type = String(res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const max = kind === 'image' ? ctx.limits.maxImageBytes : ctx.limits.maxPageBytes
    if (kind === 'image') {
      if (!IMAGE_EXT[type]) { drain(res); return { status: 'error', httpStatus: 200, why: `not an image (${type || 'no type'})`, finalUrl: current } }
      if (Number(res.headers.get('content-length')) > max) { drain(res); return { status: 'error', httpStatus: 200, why: 'image too large', finalUrl: current } }
      const { bytes, over } = await readCapped(res, max)
      if (over) return { status: 'error', httpStatus: 200, why: 'image too large', finalUrl: current }
      return { status: 'ok', httpStatus: 200, finalUrl: current, bytes, ext: IMAGE_EXT[type] }
    }
    if (type !== 'text/html' && type !== 'application/xhtml+xml') {
      drain(res)
      return { status: 'error', httpStatus: 200, why: `not html (${type || 'no type'})`, finalUrl: current }
    }
    const { bytes, over } = await readCapped(res, max)
    const html = decode(bytes, res.headers.get('content-type'))
    if (isChallenge(html)) return { status: 'blocked', httpStatus: 200, why: 'challenge page', finalUrl: current, strike: host }
    return { status: 'ok', httpStatus: 200, finalUrl: current, html, truncated: over || bytes.length >= max }
  }
  return { status: 'error', why: `more than ${ctx.limits.maxRedirects} redirects`, finalUrl: current }
}

// ── the cache ───────────────────────────────────────────────────────────────────────────────

export function emptyCache() {
  return { type: ENRICH_TYPE, version: 1, pages: {}, hosts: {} }
}

export function normalizeCache(v) {
  if (!v || v.type !== ENRICH_TYPE) return emptyCache()
  return { type: ENRICH_TYPE, version: 1, pages: { ...(v.pages ?? {}) }, hosts: { ...(v.hosts ?? {}) } }
}

const blankPage = () => ({
  status: null, fetchedAt: null, httpStatus: null, finalUrl: null, title: null, description: null, image: null,
  siteName: null, type: null, price: null, availability: null, publishedAt: null, expired: null, lang: null, why: null,
})

/** Is this entry due for a fetch? */
export function isDue(entry, now) {
  if (!entry) return true
  const last = entry.lastAttempt
  if (last && now - last.at < (last.status === 'blocked' ? FRESH.blocked : FRESH.error)) return false
  const at = Number(entry.fetchedAt) || 0
  switch (entry.status) {
    case 'ok': return now - at >= (entry.deal ? FRESH.deal : FRESH.ok)
    case 'blocked': return now - at >= FRESH.blocked
    case 'error': return now - at >= FRESH.error
    case 'skipped': return !at || now - at >= FRESH.ok   // a rule skip is re-judged every run
    default: return true
  }
}

const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase() } catch { return '?' } }

// ── the run ─────────────────────────────────────────────────────────────────────────────────

/**
 * Enrich the given pages, politely. Mutates and returns `cache`.
 *
 * @param {Array<{key:string, url:string, source:string, sourceId:string}>} entries
 * @param {object} o
 * @param {object} o.cache           enrich.json (normalizeCache)
 * @param {Function} [o.fetchImpl]   fetch
 * @param {Function} [o.now]         () => ms
 * @param {Function} [o.sleep]       (ms) => Promise
 * @param {Function} [o.random]      () => [0,1)
 * @param {Function} [o.resolveHost] (host) => Promise<[{address}]>
 * @param {string} [o.thumbsDir]     also download og:image here as <source>/<sourceId>.<ext>
 * @param {(s:string)=>void} [o.log]
 */
export async function enrichPages(entries, o = {}) {
  const {
    cache = emptyCache(), fetchImpl = fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    random = Math.random, resolveHost = defaultResolve, thumbsDir = null, log = () => {},
    userAgent = stashlingUserAgent(), limits: lim = {},
  } = o
  const limits = { ...LIMITS, ...lim }
  const started = now()
  const report = { hosts: {}, thumbs: { saved: 0, kept: 0, failed: 0, refused: 0 }, fetched: 0, totalMs: 0 }
  const tally = (host, k) => {
    const h = report.hosts[host] ?? (report.hosts[host] = { ok: 0, blocked: 0, skipped: 0, error: 0, cached: 0, held: 0 })
    h[k] += 1
  }

  const runBlocked = new Set()
  const isBlocked = (host) => {
    if (runBlocked.has(host)) return true
    const b = cache.hosts[host]
    return Boolean(b?.blockedAt && now() - b.blockedAt < FRESH.blocked)
  }
  const strike = (host, why, httpStatus) => {
    runBlocked.add(host)
    cache.hosts[host] = { blockedAt: now(), why, httpStatus: httpStatus ?? null }
    log(`  ${host}: ${why} - stopped for this run and the next 3 days (one strike)`)
  }

  // One in flight per host, and a 2-5 s gap since that host last answered.
  const locks = new Map()
  const lastDone = new Map()
  const withHost = async (host, fn) => {
    const prev = locks.get(host) ?? Promise.resolve()
    let release
    const mine = new Promise((r) => { release = r })
    locks.set(host, prev.then(() => mine))
    await prev
    try {
      if (lastDone.has(host)) {
        const gap = limits.minGapMs + Math.floor(random() * (limits.maxGapMs - limits.minGapMs))
        const wait = lastDone.get(host) + gap - now()
        if (wait > 0) await sleep(wait)
      }
      return await fn()
    } finally {
      lastDone.set(host, now())
      release()
    }
  }
  const ctx = { fetchImpl, resolveHost, userAgent, limits, isBlocked }

  const thumbTodo = (entry, page) => {
    if (!thumbsDir || page?.status !== 'ok' || !page.image) return false
    const base = thumbBase(thumbsDir, entry)
    const have = THUMB_EXTENSIONS.some((ext) => existsSync(`${base}.${ext}`))
    if (have && page.thumbFrom === page.image) { report.thumbs.kept += 1; return false }
    return true
  }

  const getThumb = async (entry, page) => {
    const rule = checkUrl(page.image, { kind: 'image' })
    if (!rule.ok || isBlocked(rule.host)) { report.thumbs.refused += 1; return }
    const r = await withHost(rule.host, () => fetchChecked(page.image, 'image', ctx))
    if (r.status === 'blocked' && r.strike) strike(r.strike, `${r.why} (picture)`, r.httpStatus)
    if (r.status !== 'ok') { report.thumbs[r.status === 'skipped' || r.status === 'held' ? 'refused' : 'failed'] += 1; return }
    const base = thumbBase(thumbsDir, entry)
    mkdirSync(path.dirname(base), { recursive: true })
    const tmp = `${base}.${r.ext}.tmp`
    writeFileSync(tmp, r.bytes)
    for (const ext of THUMB_EXTENSIONS) if (ext !== r.ext) rmSync(`${base}.${ext}`, { force: true })
    renameSync(tmp, `${base}.${r.ext}`)
    page.thumbFrom = page.image
    report.thumbs.saved += 1
  }

  // Sort into hosts. Rule skips, held hosts and fresh entries cost no request.
  const queues = new Map()
  const freshThumbs = []
  const seenKeys = new Set()
  for (const e of entries) {
    // youtu.be/x and youtube.com/watch?v=x are two tabs and one page: asked about once.
    if (seenKeys.has(e.key)) continue
    seenKeys.add(e.key)
    const host = hostOf(e.url)
    const rule = checkUrl(e.url)
    if (!rule.ok) {
      cache.pages[e.key] = { ...blankPage(), status: 'skipped', why: rule.why }
      tally(host, 'skipped')
      continue
    }
    const prev = cache.pages[e.key]
    if (isBlocked(rule.host)) { tally(rule.host, 'held'); continue }
    if (!isDue(prev, now())) {
      tally(rule.host, 'cached')
      if (thumbTodo(e, prev)) freshThumbs.push([e, prev])
      continue
    }
    if (!queues.has(rule.host)) queues.set(rule.host, [])
    queues.get(rule.host).push(e)
  }

  const total = [...queues.values()].reduce((n, q) => n + q.length, 0)
  if (total || freshThumbs.length) {
    log(`enriching ${total} page(s) on ${queues.size} host(s)${freshThumbs.length ? `, ${freshThumbs.length} picture(s) for cached pages` : ''} - one request per host at a time, 2-5 s apart`)
  }

  const hostList = [...queues.keys()]
  const worker = async () => {
    for (let host = hostList.shift(); host; host = hostList.shift()) {
      for (const e of queues.get(host)) {
        if (isBlocked(host)) { tally(host, 'held'); continue }
        const r = await withHost(host, () => fetchChecked(e.url, 'page', ctx))
        report.fetched += 1
        const at = now()
        const prev = cache.pages[e.key]
        if (r.status === 'ok') {
          const x = extractPage(r.html, { url: e.url, finalUrl: r.finalUrl })
          const page = {
            ...blankPage(), ...x, status: 'ok', fetchedAt: at, httpStatus: r.httpStatus, finalUrl: r.finalUrl,
            why: r.truncated ? `read the first ${Math.round(limits.maxPageBytes / 1024)} KB only` : null,
            thumbFrom: prev?.image === x.image ? prev?.thumbFrom ?? null : null,
          }
          cache.pages[e.key] = page
          tally(host, 'ok')
          if (thumbTodo(e, page)) await getThumb(e, page)
          continue
        }
        if (r.status === 'held') { tally(host, 'held'); continue }
        if (r.status === 'blocked' && r.strike) strike(r.strike, r.why, r.httpStatus)
        tally(host, r.status)
        if (prev?.status === 'ok' && r.status !== 'skipped') {
          // What the page said last time is still the best knowledge there is: keep it, note the try.
          prev.lastAttempt = { at, status: r.status, httpStatus: r.httpStatus ?? null, why: r.why }
        } else {
          cache.pages[e.key] = { ...blankPage(), status: r.status, fetchedAt: at, httpStatus: r.httpStatus ?? null, finalUrl: r.finalUrl ?? null, why: r.why }
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limits.maxHosts, hostList.length)) }, worker))
  for (const [e, page] of freshThumbs) await getThumb(e, page)

  report.totalMs = now() - started
  return { cache, report }
}
