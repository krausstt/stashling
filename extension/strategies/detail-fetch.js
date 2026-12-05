/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `detail-fetch` — throttled per-item fetches inside the user's own session, for items that
 * already exist.
 *
 * Two connectors declared this and nothing implemented it, which is the whole gap between this
 * repository and the tools it was distilled from. MakerWorld's likes page yields an id, a title
 * and a position; the print profiles, the A1-mini flag and every counter live on the model page.
 * Kleinanzeigen's watchlist says what is on it; whether an ad that DROPPED OFF it was sold,
 * reserved or just removed is on the ad page, behind a redirect.
 *
 * The connector declares; this implements. `acquisition.detail` carries the pace, the retry
 * policy and the selection policy; `liveness.probe(item).interpret` carries how to read a
 * response; `parseDetail`/`normalize` carry how to read a page. Nothing here knows which site it
 * is talking to.
 *
 * FOUR RULES, each from a scar in the corpus:
 *
 * 1. ONLY EXISTING ITEMS. A detail page never creates an item. Reading an ad page must not put
 *    it on your list, and the host — not the connector — is what can guarantee that, by only
 *    ever selecting from what is already stored. (Open decision 1 in docs/WORKLOG.md.)
 *
 * 2. A DETAIL FETCH IS NOT A SIGHTING. `lastSeenAt` takes the later value and a changed one
 *    counts as a new sighting, so every partial written from here has its seen-times zeroed and
 *    carries no membership. Otherwise a status check looks like "seen on your list again".
 *
 * 3. TERMINAL AND RETRYABLE STAY APART. makerworld-suite dequeued a model on ANY failure and
 *    never tried it again; a 30-second Cloudflare hiccup cost an item forever. Here a retryable
 *    outcome is re-armed after a backoff, a terminal one after a week, and only a positive
 *    "gone" ends checks — until the item is sighted on a list again.
 *
 * 4. NEVER TOMBSTONE ON A PARSE FAILURE. A 200 whose payload we cannot read means the SITE
 *    CHANGED, not that the item died. That is recorded against the run and changes nothing
 *    about the item. A false tombstone is worse than a missed one.
 *
 * And the site is allowed to say stop. Three consecutive rate-limit outcomes end the run
 * early: the box is the user's own residential line and their own logged-in account, and
 * hammering through a bot wall is how the account gets flagged.
 */

const HOUR = 3600e3
const TERMINAL_RECHECK_MS = 7 * 24 * HOUR
const DEFAULT_BUDGET = 20
const DEFAULT_MAX_RUN_MS = 180e3       // well inside the MV3 worker's five-minute-per-request cap
const REQUEST_TIMEOUT_MS = 30e3
const RATE_LIMIT_BREAKER = 3

/** The interpretation used when a connector declares no probe table. */
const DEFAULT_RULES = Object.freeze([
  { when: { status: 404 }, state: 'gone', outcome: 'terminal' },
  { when: { status: 410 }, state: 'gone', outcome: 'terminal' },
  { when: { status: 429 }, state: 'unknown', outcome: 'retryable' },
  { when: { statusRange: [500, 599] }, state: 'unknown', outcome: 'retryable' },
  { when: { status: 200 }, state: 'live', outcome: 'success' },
])

/**
 * First matching rule wins. Every condition present in `when` must hold; an empty `when`
 * matches anything, which makes a catch-all possible but not accidental.
 */
export function interpretResponse(rules, { status, finalUrl, body }) {
  for (const rule of rules ?? DEFAULT_RULES) {
    const w = rule?.when ?? {}
    if (w.status !== undefined && w.status !== status) continue
    if (w.statusRange && !(status >= w.statusRange[0] && status <= w.statusRange[1])) continue
    if (w.finalUrlLacks !== undefined && String(finalUrl ?? '').includes(w.finalUrlLacks)) continue
    if (w.bodyMissing !== undefined && String(body ?? '').includes(w.bodyMissing)) continue
    return rule
  }
  return null
}

const firstOrder = (item) => {
  const vals = Object.values(item?.order ?? {}).filter((v) => Number.isFinite(v))
  return vals.length ? Math.min(...vals) : Number.MAX_SAFE_INTEGER
}

/**
 * Which items to fetch this run, in order.
 *
 * Policy comes from the connector's `acquisition.detail`:
 *   enrichOnce            fetch each item once (MakerWorld: a model page barely changes)
 *   recheckAfterHours     fetch again once the last check is this old (Kleinanzeigen)
 *   skipIfSeenWithinHours leave alone anything a list sweep saw this recently — the tile
 *                         already said what the page would say
 *   budgetPerRun          at most this many fetches
 *
 * Never-tried first, in the list's own order (a Likes page is newest-first); then the
 * longest-unseen, which on Kleinanzeigen is exactly "dropped off a list, sold or not?".
 *
 * @param {object[]} items  this connector's stored items
 * @param {Record<string, object>} queue  per-item bookkeeping from previous runs
 */
export function selectForDetail(items, queue, detail = {}, now = Date.now(), budget) {
  const limit = Number.isInteger(budget) && budget > 0 ? budget : (detail.budgetPerRun ?? DEFAULT_BUDGET)
  const skipMs = Number(detail.skipIfSeenWithinHours) > 0 ? detail.skipIfSeenWithinHours * HOUR : 0
  const recheckMs = Number(detail.recheckAfterHours) > 0 ? detail.recheckAfterHours * HOUR : 0
  const picked = []

  for (const item of items) {
    if (!item?.id || !item.url) continue
    // Gone is terminal until the item is sighted again; a list sweep that sees it re-arms it.
    if (item.liveness?.state === 'gone') continue
    const q = queue?.[item.id]
    if (q?.retryAfter && q.retryAfter > now) continue
    if (skipMs && now - (Number(item.times?.lastSeenAt) || 0) < skipMs) continue

    if (!q) { picked.push({ item, rank: 0 }); continue }
    if (q.outcome === 'retryable') { picked.push({ item, rank: 1 }); continue }
    if (q.outcome === 'terminal' && now - q.at >= TERMINAL_RECHECK_MS) { picked.push({ item, rank: 2 }); continue }
    if (detail.enrichOnce) continue
    if (recheckMs && now - q.at >= recheckMs) picked.push({ item, rank: 3 })
  }

  picked.sort((a, b) => a.rank - b.rank
    || firstOrder(a.item) - firstOrder(b.item)
    || (Number(a.item.times?.lastSeenAt) || 0) - (Number(b.item.times?.lastSeenAt) || 0))
  return picked.slice(0, limit).map((p) => p.item)
}

/** Zero the seen-times and drop membership: rule 2. */
function asDetailPartial(partial, item, now) {
  const { membership: _m, ...rest } = partial
  return {
    ...rest,
    lists: [],
    times: { publishedAt: partial.times?.publishedAt ?? null, firstSeenAt: 0, lastSeenAt: 0, capturedAt: now },
  }
}

/** A tombstone the host builds when the connector cannot read a gone page. */
function gonePartial(connector, item, now, evidence) {
  return {
    source: connector.id,
    sourceId: item.sourceId,
    kind: item.kind,
    url: item.url,
    title: '',
    lists: [],
    metrics: {},
    times: { publishedAt: null, firstSeenAt: 0, lastSeenAt: 0, capturedAt: now },
    liveness: { state: 'gone', checkedAt: now, evidence },
    ext: {},
  }
}

const jitter = ([lo, hi] = [400, 1200], random = Math.random) =>
  lo + Math.floor(random() * Math.max(1, hi - lo))

/**
 * One request with the connector's retry policy. Returns the final observation; never throws.
 *
 * `retryOn` statuses back off exponentially and are retried up to `maxRetries`; a network error
 * backs off linearly. This is makerworld-suite's `fetchDetail`, which learned on that CDN that
 * 403 means "slow down", not "forbidden".
 */
async function fetchWithRetry(url, detail, env) {
  const retry = detail.retry ?? {}
  const retryOn = new Set(retry.retryOn ?? [429])
  const maxRetries = Number.isInteger(retry.maxRetries) ? retry.maxRetries : 2
  let attempt = 0
  for (;;) {
    attempt += 1
    let res
    try {
      res = await env.fetchImpl(url, {
        credentials: detail.credentials ?? 'include',
        redirect: detail.followRedirects === false ? 'manual' : 'follow',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      if (attempt > maxRetries) return { status: 0, finalUrl: url, body: null, networkError: err?.message ?? String(err) }
      await env.sleep(jitter(detail.throttleMs, env.random) * attempt * 2)
      continue
    }
    if (retryOn.has(res.status) && attempt <= maxRetries) {
      await env.sleep(jitter(detail.throttleMs, env.random) * 2 ** attempt)
      continue
    }
    const body = res.status >= 200 && res.status < 300 ? await res.text() : null
    return { status: res.status, finalUrl: res.url || url, body, attempts: attempt }
  }
}

/**
 * Fetch, interpret, parse, normalise. Returns partial Items to merge and one result per item.
 *
 * @param {object} connector
 * @param {object[]} picks  from `selectForDetail`
 * @param {object} env  `{ fetchImpl, sleep, now, random, maxRunMs, onProgress }` — all
 *   injectable, so the whole decision table runs in a test with no network and no browser
 */
export async function runDetailFetch(connector, picks, env = {}) {
  const e = {
    fetchImpl: env.fetchImpl ?? globalThis.fetch,
    sleep: env.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    now: env.now ?? (() => Date.now()),
    random: env.random ?? Math.random,
    maxRunMs: env.maxRunMs ?? DEFAULT_MAX_RUN_MS,
    onProgress: env.onProgress ?? (() => {}),
  }
  const detail = connector.acquisition?.detail ?? {}
  const started = e.now()
  const partials = []
  const results = []
  let rateLimitedInARow = 0
  let stoppedBecause = 'done'

  for (const [i, item] of picks.entries()) {
    if (e.now() - started > e.maxRunMs) { stoppedBecause = 'time-budget'; break }
    if (rateLimitedInARow >= RATE_LIMIT_BREAKER) { stoppedBecause = 'rate-limited'; break }
    if (i > 0) await e.sleep(jitter(detail.throttleMs, e.random))

    const at = e.now()
    const obs = await fetchWithRetry(item.url, detail, e)
    const result = { id: item.id, status: obs.status, finalUrl: obs.finalUrl, at }

    if (obs.networkError) {
      Object.assign(result, { outcome: 'retryable', state: 'unknown', error: obs.networkError })
      results.push(result)
      e.onProgress({ done: i + 1, total: picks.length, last: result })
      continue
    }

    const rules = typeof connector.liveness?.probe === 'function'
      ? connector.liveness.probe(item)?.interpret
      : null
    const rule = interpretResponse(rules ?? DEFAULT_RULES, obs)
    const outcome = rule?.outcome ?? 'terminal'
    const state = rule?.state ?? 'unknown'
    Object.assign(result, { outcome, state })

    rateLimitedInARow = outcome === 'retryable' && (obs.status === 429 || obs.status === 403)
      ? rateLimitedInARow + 1
      : 0

    const wantsParse = outcome === 'success' || (outcome === 'terminal' && state === 'gone')
    if (wantsParse) {
      let partial = null
      if (typeof connector.parseDetail === 'function') {
        try {
          const raw = connector.parseDetail(obs.body ?? '', { url: item.url, finalUrl: obs.finalUrl })
          partial = connector.normalize(raw, { url: item.url, capturedAt: at })
        } catch (err) {
          if (outcome === 'success') {
            // Rule 4: a 200 we cannot read is a site change, not a death.
            Object.assign(result, { outcome: 'terminal', state: 'unknown', error: `parse: ${err?.code ?? err?.message}` })
          }
        }
      }
      if (partial && String(partial.sourceId) !== String(item.sourceId)) {
        // The page answered for a different item — a redirect to a related model, a merged ad.
        // Writing it would graft one item's data onto another's id.
        Object.assign(result, { outcome: 'terminal', state: 'unknown', error: `id mismatch: page is ${partial.sourceId}` })
        partial = null
      }
      if (!partial && state === 'gone' && result.outcome === 'terminal') {
        partial = gonePartial(connector, item, at, { kind: 'http', status: obs.status, finalUrl: obs.finalUrl })
      }
      if (partial) {
        partials.push(asDetailPartial(partial, item, at))
        if (partial.liveness?.state === 'gone') result.state = 'gone'
      }
    }

    results.push(result)
    e.onProgress({ done: i + 1, total: picks.length, last: result })
  }

  if (stoppedBecause === 'done' && results.length < picks.length) stoppedBecause = 'stopped'
  return { partials, results, stoppedBecause, ms: e.now() - started }
}

/**
 * Fold a run's results into the bookkeeping that drives the next selection. Host state, not
 * item state: "when did the HOST last ask" belongs to the scheduler, and keeping it out of
 * `ext` keeps it out of the zone a list sweep replaces wholesale.
 */
export function nextQueue(queue, results) {
  const out = { ...(queue ?? {}) }
  for (const r of results) {
    const prev = out[r.id]
    const failures = r.outcome === 'success' || r.state === 'gone' ? 0 : (prev?.failures ?? 0) + 1
    out[r.id] = {
      at: r.at,
      outcome: r.state === 'gone' ? 'gone' : r.outcome,
      status: r.status,
      failures,
      // Retryable: back off 30 min, doubling, capped at a day. Everything else: no gate here.
      retryAfter: r.outcome === 'retryable' ? r.at + Math.min(24 * HOUR, 30 * 60e3 * 2 ** (failures - 1)) : null,
      ...(r.error ? { error: String(r.error).slice(0, 200) } : {}),
    }
  }
  return out
}
