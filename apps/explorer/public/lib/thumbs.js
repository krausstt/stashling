/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a thumbnail comes from: the box's picture cache or the platform's own URL. Pure.
 *
 * The box caches pictures per source (thumbs/<source>/), and not every source has a cache: asking
 * it for a source it never cached is one 404 per card. So:
 *   - the server's /data/thumbs-index says which sources have a cache and how many files. A
 *     source missing from it goes straight to the platform. A cached source still falls back per
 *     picture on a miss; one that missed five times without a single hit is treated as uncached.
 *   - an older server without the index: learn per source. The first picture of a source probes
 *     the cache; until it answers, the rest go to the platform. A hit opens the cache for that
 *     source, a miss closes it.
 * A hit is counted only for a picture that loaded FROM THE CACHE, never for the remote fallback.
 */

/** Misses without a single hit after which a source the index lists is still treated as uncached. */
export const MISS_LIMIT = 5

/** The server's index, or null when it sent none or something unreadable. */
export function parseThumbIndex(text) {
  let v
  try { v = JSON.parse(text) } catch { return null }
  if (v?.type !== 'stashling-thumbs-index' || !v.sources || typeof v.sources !== 'object' || Array.isArray(v.sources)) return null
  const out = {}
  for (const [k, n] of Object.entries(v.sources)) if (Number.isFinite(n) && n > 0) out[k] = n
  return out
}

/** Per-source counters, kept by the page. */
export function thumbStats() { return {} }

const of = (stats, source) => (stats[source] ??= { hit: 0, miss: 0, probing: 0 })

/**
 * 'cache' or 'remote' for the next picture of `source`. With no index, a 'cache' answer is a probe
 * and is counted as one; report its outcome with noteThumb.
 */
export function thumbRoute(source, index, stats) {
  const s = of(stats, source)
  if (index) {
    if (!(index[source] > 0)) return 'remote'
    return s.hit === 0 && s.miss >= MISS_LIMIT ? 'remote' : 'cache'
  }
  if (s.hit > 0) return 'cache'
  if (s.miss > 0 || s.probing > 0) return 'remote'
  s.probing += 1
  return 'cache'
}

/** The cache answered for one picture of `source`: 'hit' or 'miss'. */
export function noteThumb(stats, source, outcome) {
  const s = of(stats, source)
  if (s.probing > 0) s.probing -= 1
  if (outcome === 'hit') s.hit += 1
  else if (outcome === 'miss') s.miss += 1
}
