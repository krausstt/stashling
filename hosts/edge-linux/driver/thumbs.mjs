/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A local copy of each item's picture.
 *
 * Survivability, not decoration: when a seller deletes an ad or a designer pulls a model, the
 * picture goes with it, and a collection of titles with broken images is most of the way to
 * lost. makerworld-suite cached every cover for this reason; this is that cache, on the box,
 * where the explorer can serve it.
 *
 * THE URLS COME FROM DATA, AND THAT MAKES THIS A FETCHER WORTH ATTACKING. A `thumb.url` is
 * whatever a scraped page or an imported .jsonl said it was. A fetcher that follows it blindly
 * is a server-side request forgery primitive on a machine inside your home network: a crafted
 * import pointing at `http://192.168.1.1/...` or the DevTools port on 127.0.0.1 gets fetched by
 * the box itself. So:
 *   - https only, default port only, no userinfo;
 *   - the host must be on an allowlist of the image CDNs the bundled connectors actually use;
 *   - redirects are NOT followed — a 3xx is a failure, because an allowlisted host redirecting
 *     elsewhere is exactly the bypass;
 *   - the response must say image/* and stay under a size cap.
 * Public CDN images need no session, so these requests carry no cookies (Node sends none).
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** Image hosts of the bundled connectors. Anything else is refused. */
export const ALLOWED_THUMB_HOSTS = Object.freeze([
  /(^|\.)kleinanzeigen\.de$/i,     // img.kleinanzeigen.de
  /(^|\.)bblmw\.com$/i,            // MakerWorld's image CDN
  /(^|\.)makerworld\.com$/i,
  /(^|\.)ytimg\.com$/i,            // i.ytimg.com
])

const MAX_BYTES = 3 * 1024 * 1024
const EXT_BY_TYPE = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/avif': 'avif' }
export const THUMB_EXTENSIONS = Object.freeze(Object.values(EXT_BY_TYPE))

/** Path-safe: ids come from data too. */
const safe = (s) => String(s ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)

/** The URL to fetch for this item, or null with the reason it is refused. */
export function thumbSource(item, derive) {
  const raw = (derive && derive(item)) || item?.thumb?.url
  if (!raw) return { url: null, reason: 'no-thumb' }
  let u
  try { u = new URL(raw) } catch { return { url: null, reason: 'unparseable' } }
  if (u.protocol !== 'https:') return { url: null, reason: 'not-https' }
  if (u.username || u.password) return { url: null, reason: 'userinfo' }
  if (u.port && u.port !== '443') return { url: null, reason: 'port' }
  if (!ALLOWED_THUMB_HOSTS.some((re) => re.test(u.hostname))) return { url: null, reason: 'host-not-allowed' }
  return { url: u.href, reason: null }
}

export function thumbBase(dir, item) {
  return path.join(dir, safe(item.source), safe(item.sourceId))
}

export function cachedThumb(dir, item) {
  const base = thumbBase(dir, item)
  for (const ext of THUMB_EXTENSIONS) if (existsSync(`${base}.${ext}`)) return `${base}.${ext}`
  return null
}

/**
 * Fetch up to `limit` missing thumbnails, politely.
 *
 * @param {object[]} items
 * @param {object} opts `{ dir, limit, fetchImpl, sleep, derive, gapMs }`
 */
export async function cacheThumbs(items, opts) {
  const { dir, limit = 40, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    derive = null, gapMs = [300, 900] } = opts
  const out = { fetched: 0, failed: 0, refused: 0, pending: 0, reasons: {} }
  const todo = []
  for (const item of items) {
    if (!item?.source || !item?.sourceId || cachedThumb(dir, item)) continue
    const src = thumbSource(item, derive ? (i) => derive(i) : null)
    if (!src.url) {
      if (src.reason !== 'no-thumb') { out.refused += 1; out.reasons[src.reason] = (out.reasons[src.reason] ?? 0) + 1 }
      continue
    }
    todo.push({ item, url: src.url })
  }
  out.pending = Math.max(0, todo.length - limit)

  for (const [i, { item, url }] of todo.slice(0, limit).entries()) {
    if (i > 0) await sleep(gapMs[0] + Math.floor(Math.random() * Math.max(1, gapMs[1] - gapMs[0])))
    try {
      const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
      const type = String(res.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase()
      const ext = EXT_BY_TYPE[type]
      if (!ext) throw new Error(`not an image (${type || 'no content-type'})`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > MAX_BYTES) throw new Error(`too large (${buf.length} bytes)`)
      const base = thumbBase(dir, item)
      mkdirSync(path.dirname(base), { recursive: true })
      writeFileSync(`${base}.${ext}`, buf)
      out.fetched += 1
    } catch (err) {
      out.failed += 1
      const key = String(err?.message ?? err).slice(0, 40)
      out.reasons[key] = (out.reasons[key] ?? 0) + 1
    }
  }
  return out
}
