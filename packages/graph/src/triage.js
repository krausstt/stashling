/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Consumption: what to look at next, without guilt.
 *
 * openbrowsertabs replaced its endless inbox with "a stack of seven": a handful of things worth
 * deciding about today, never a count of everything undone. And it lets unread things fade
 * gracefully — relevance decays with a half-life per kind of thing, and nothing is ever deleted
 * for being old; it is only offered for clearing up.
 */

const DAY = 86_400_000

/**
 * openbrowsertabs' InboxBatch.pick, ported for parity (InboxBatch.kt).
 *
 * Score: +100 when the human gave a reason but no tags (half-curated: finish it), +20 + min(s,5)
 * for something seen more than once (interest given without asking), + 40/(1 + age/14 days).
 * Fully curated items (reason AND tags) are out. First pass at most `maxPerHost` per host, so one
 * site cannot fill the stack; a second pass fills from the rest if the stack is short.
 *
 * @param {{id, host, savedAt, sightings, hasContext, hasTags}[]} items
 */
export function pickStack(items, { size = 7, maxPerHost = 2, now } = {}) {
  if (size <= 0) return []
  if (!Number.isFinite(now)) throw new TypeError('pickStack: pass `now` explicitly — a hidden clock makes the stack untestable')
  const ranked = items
    .filter((it) => !(it.hasContext && it.hasTags))
    .map((it) => ({ it, s: stackScore(it, now) }))
    // An unknown save time reads as "now" here too, as stackScore reads it.
    .sort((a, b) => b.s - a.s || (b.it.savedAt ?? now) - (a.it.savedAt ?? now))
    .map((x) => x.it)
  const out = []
  const perHost = new Map()
  for (const it of ranked) {
    if (out.length >= size) break
    const n = perHost.get(it.host) ?? 0
    if (n >= maxPerHost) continue
    perHost.set(it.host, n + 1)
    out.push(it)
  }
  if (out.length < size) {
    const taken = new Set(out.map((x) => x.id))
    for (const it of ranked) {
      if (out.length >= size) break
      if (!taken.has(it.id)) { out.push(it); taken.add(it.id) }
    }
  }
  return out
}

export function stackScore(it, now) {
  let s = 0
  if (it.hasContext && !it.hasTags) s += 100
  if ((it.sightings ?? 1) > 1) s += 20 + Math.min(it.sightings, 5)
  const ageDays = Math.max(0, now - (it.savedAt ?? now)) / DAY
  return s + 40 / (1 + ageDays / 14)
}

/** A Stashling item in pickStack's shape. "Context" is whatever the human said in the user zone. */
export function stackItemOf(item) {
  let host = item.source
  try { if (item.kind === 'link') host = new URL(item.canonicalUrl || item.url).hostname.replace(/^www\./, '') } catch { /* keep source */ }
  const u = item.user ?? {}
  return {
    id: item.id,
    host,
    // firstSeenAt 0 is the codebase's "unknown", not 1970: left undefined, stackScore reads it as
    // fresh instead of sinking the item to the bottom as 56 years old.
    savedAt: item.times?.firstSeenAt || undefined,
    sightings: item.sightings ?? 1,
    hasContext: Boolean(u.reaction || u.note || u.summary || u.notes),
    hasTags: Array.isArray(u.userTags) ? u.userTags.length > 0 : Array.isArray(u.tags) && u.tags.length > 0,
  }
}

/**
 * Half-lives in days, by what a thing is (openbrowsertabs ARCHITECTURE.md): news goes stale in
 * two weeks, a deal in one, a release or announcement in a month, an article lasts a season,
 * a reference does not decay.
 */
export const HALF_LIFE_DAYS = Object.freeze({
  news: 14, article: 90, blog: 90, deal: 7, shopping: 7, listing: 30, video: 120,
  release: 30, announcement: 30,
  reference: Infinity, docs: Infinity, repo: Infinity, paper: Infinity, model: Infinity, model_or_dataset: 180,
})

/**
 * relevance = exp(−ln2 · age / halfLife) + boost, where boost rewards what the human engaged
 * with. Never below zero, and NEVER a reason to delete: below `threshold` an item is only offered
 * for clearing up.
 */
export function relevance(item, { now, threshold = 0.25 } = {}) {
  if (!Number.isFinite(now)) throw new TypeError('relevance: pass `now` explicitly')
  const kinds = [...(item.categories ?? []), item.kind].map((k) => String(k ?? '').toLowerCase())
  const half = kinds.map((k) => HALF_LIFE_DAYS[k]).find((h) => h !== undefined) ?? 60
  const age = Math.max(0, now - (item.times?.lastSeenAt || item.times?.firstSeenAt || now)) / DAY
  const base = half === Infinity ? 1 : Math.exp(-Math.LN2 * age / half)
  const u = item.user ?? {}
  const boost = (u.reaction ? 0.3 : 0) + (u.note || u.notes ? 0.2 : 0) + Math.min(0.2, 0.05 * Math.max(0, (item.sightings ?? 1) - 1))
  const score = Math.round((base + boost) * 1e4) / 1e4
  return { score, fading: score < threshold, halfLifeDays: half }
}
