/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The background worker: a message hub and the single writer.
 *
 * THREE CONSTRAINTS SHAPE EVERY LINE HERE.
 *
 * 1. NO IN-MEMORY STATE ACROSS TICKS. Chrome terminates this worker after 30 s of inactivity,
 *    after 5 minutes on one request, or after 30 s waiting on a fetch. Firefox does not support
 *    background service workers AT ALL (bug 1573659) and runs this same file as an event page;
 *    Safari's MV3 service-worker debugging is broken, so the event-page path is what people
 *    will actually use there. A module-level variable is therefore never a place to keep a
 *    fact. Everything durable goes through `store.js`; everything transient is re-derived.
 *
 * 2. STATIC IMPORTS ONLY. Dynamic `import()` is still unsupported in an MV3 background service
 *    worker (w3c/webextensions#212, open, crbug 1198822), and fetching connector code at
 *    runtime is a Chrome Web Store rejection under the remote-hosted-code policy. The connector
 *    registry is bundled and imported statically, from `vendor/`, which `npm run sync` fills
 *    from `packages/`.
 *
 * 3. A HEARTBEAT, NOT A LOCK. A lock taken by a process the platform may kill without notice is
 *    a lock nobody can release — which is exactly how the MakerWorld scraper ended up with a
 *    stuck `running: true` that no amount of clicking could clear. `isRunLive()` treats a run
 *    whose heartbeat has gone stale as dead and therefore restartable.
 */

import {
  connectors, connectorFor, listFor, allHosts, forHost, openbrowsertabs,
} from './vendor/connectors/index.js'
import { pageFromHead } from './vendor/connectors/openbrowsertabs.js'
import { capturePage } from './strategies/page-meta.js'
import {
  createItem, mergeItems, toJsonl,
  planMembershipSweep, judgeCompleteness, listedAt, unlistedAt,
  coverage, coverageDrops,
} from './vendor/core/index.js'
import * as store from './store.js'
import * as perms from './permissions.js'
import { capture } from './strategies/dom-active-tab.js'
import { importInterchange, importSavedPage, looksLikeInterchange, looksLikeObtExport } from './strategies/file-import.js'
import { selectForDetail, runDetailFetch, nextQueue } from './strategies/detail-fetch.js'

if (!globalThis.browser) globalThis.browser = chrome

const KEEPALIVE = 'stashling-keepalive'

// ── run bookkeeping ───────────────────────────────────────────────────────────

async function beat(patch = {}) {
  await store.writeStatus({ ...patch, lastProgressAt: Date.now() })
}

async function startKeepalive() {
  // Names are capped at 1024 bytes since Chrome 150; this one is a constant, but any per-job
  // alarm name would need the cap in mind.
  try {
    await browser.alarms.create(KEEPALIVE, { periodInMinutes: 0.5 })
  } catch { /* alarms are unavailable in some test harnesses; the run still works */ }
}

async function stopKeepalive() {
  try { await browser.alarms.clear(KEEPALIVE) } catch { /* ignore */ }
}

browser.alarms?.onAlarm.addListener((alarm) => {
  // The listener existing is the point: it wakes the worker. There is nothing to do in it.
  if (alarm.name !== KEEPALIVE) return
})

// ── the collect run ───────────────────────────────────────────────────────────

/**
 * Collect the active tab.
 *
 * Permission is checked but NEVER requested here — a request must come from a user gesture, and
 * a background message is not one. The popup asks; this refuses politely if the answer is no.
 */
async function collect({ tabId, url, connectorId, listId, minRows }) {
  const existing = await store.readStatus()
  if (store.isRunLive(existing)) {
    return { ok: false, reason: 'already-running', status: existing }
  }

  const connector = connectorId
    ? connectors.find((c) => c.id === connectorId)
    : connectorFor(url)
  if (!connector) return { ok: false, reason: 'no-connector', url }

  const origins = perms.hostsFor(connector, url)
  if (!(await perms.has(origins))) {
    return { ok: false, reason: 'needs-permission', origins, connector: connector.id }
  }

  const list = listFor(connector, url)
  const resolvedList = listId ?? list?.instanceId?.(url) ?? list?.id ?? null

  await store.resetStatus()
  // Key names must match INITIAL_STATUS, or the declared fields stay null forever while
  // undeclared ones appear beside them and no reader can tell which to trust.
  await beat({ running: true, phase: 'scanning', connectorId: connector.id, listId: resolvedList, lastError: null })
  await startKeepalive()

  try {
    const page = await capture(connector, tabId, { onProgress: (p) => beat(p) })

    await beat({ phase: 'parsing', seen: page.rowsSeen })

    const now = Date.now()
    // `capturedAt` is the name the connectors read; `now` is the name the CLI host uses. Passing
    // only one of them is how the first version of this shipped every collected item with
    // `times.firstSeenAt: 0` — losing the provenance timestamps that are one of the six
    // mechanisms this whole design was distilled from.
    const ctx = {
      url: page.url ?? url, list: resolvedList, listId: resolvedList,
      now, capturedAt: now, strategy: 'dom-active-tab',
    }
    const raws = connector.parseList(page.html, ctx)

    await beat({ total: raws.length })

    // Batched, never one-at-a-time: re-serialising a growing collection per item is O(n^2) and
    // is the bug MakerWorld's storage layer shipped with until it was fixed by exactly this.
    const items = []
    const problems = []
    for (let i = 0; i < raws.length; i += 1) {
      try {
        const partial = connector.normalize(raws[i], { ...ctx, index: i })
        // `normalize` returns a PARTIAL Item — no `id`, because the id is core's to derive from
        // source + sourceId. Handing the partial straight to the store meant every record hit
        // the `if (!item?.id) continue` guard and was silently skipped: the run reported success
        // and stored nothing.
        // A live list observation is evidence the item IS listed, stamped with when. Without
        // the stamp, the merge's newest-checkedAt rule would let a stored `unlisted` win over
        // this sighting forever. Saved-page imports deliberately do not stamp: an old page
        // imported today is not an observation made today.
        if (partial) items.push(createItem(resolvedList ? { ...partial, membership: listedAt(now) } : partial))
        // A row the connector could not read is a row the sweep cannot vouch for. Dropping it
        // silently let a complete-looking run tombstone the item that row was (review on PR #4);
        // the CLI has always counted it.
        else problems.push({ index: i, message: 'normalize returned nothing' })
      } catch (err) {
        problems.push({ index: i, message: err?.message ?? String(err) })
      }
      if (i % store.FLUSH_EVERY === 0) await beat({ done: i })
    }

    await beat({ phase: 'storing', done: raws.length })
    // The sweep is planned against the collection as it was BEFORE this run's upsert, so an
    // item that comes back can be counted as returned. It is applied after, and only touches
    // `membership`.
    const before = resolvedList ? await store.readItems() : []
    const written = await store.upsertItems(items, { mergeItems, writer: 'connector' })

    const judged = judgeCompleteness({
      settled: page.settled, rowsSeen: page.rowsSeen, parsed: raws.length,
      problemCount: problems.length, minRows,
    })
    // Suspects (first misses) are kept per source and list; a second complete miss marks them.
    const pendingKey = `sweep-pending:${connector.id}:${resolvedList ?? '-'}`
    const plan = planMembershipSweep({
      stored: before, seen: items.map((i) => i.id), source: connector.id, list: resolvedList,
      complete: judged.complete, pending: resolvedList ? await store.getMeta(pendingKey, []) : [], now,
    })
    const unlisted = await store.markUnlisted(plan.unlist, unlistedAt(now), {
      source: connector.id, list: resolvedList,
    })
    if (resolvedList && plan.nextPending) await store.setMeta(pendingKey, plan.nextPending)
    const sweep = {
      complete: judged.complete,
      incompleteBecause: judged.reason,
      unlisted,
      returned: plan.returned.length,
      unseen: plan.unseen,
      heldMultiList: plan.heldMultiList,
      suspects: plan.suspects,
      skipped: plan.skipped,
    }

    // Coverage after every run, compared with the previous run of the same list. The CLI has
    // had this since v0.1; the popup did not, so a redesign that empties one field reached
    // nobody who was actually scraping.
    const covKey = `coverage:${connector.id}:${resolvedList ?? '-'}`
    const cov = coverage(items)
    const prevCov = await store.getMeta(covKey, null)
    const drops = coverageDrops(prevCov?.rows ?? null, cov.rows)
    // Only a complete run becomes the baseline. An empty or truncated run would set every field
    // to null and blind the next run's comparison (review on PR #4).
    if (judged.complete) await store.setMeta(covKey, { at: now, total: cov.total, rows: cov.rows })
    const coverageReport = { total: cov.total, baseline: Boolean(prevCov), drops }

    await store.bumpGeneration()
    await beat({
      running: false,
      phase: 'done',
      done: raws.length,
      seen: page.rowsSeen,
      // Reported, never quietly assumed: autoScroll is a mitigation, not a guarantee, and a
      // capture that stopped on the deadline may be short. The UI says so.
      settled: page.settled,
      stoppedBecause: page.stoppedBecause,
      added: written?.added ?? 0,
      merged: written?.merged ?? 0,
      // `problems` is declared as an array; writing a count into it was a live type violation.
      // The array is capped because the status is re-read and re-written on every heartbeat.
      problems: problems.slice(0, 20),
      problemCount: problems.length,
      sweep,
      coverage: coverageReport,
    })

    return {
      ok: true,
      connector: connector.id,
      list: resolvedList,
      parsed: raws.length,
      items: items.length,
      ...written,
      settled: page.settled,
      stoppedBecause: page.stoppedBecause,
      rowsSeen: page.rowsSeen,
      problems,
      // Exactly which items this capture saw, in page order. A host that knows a capture was
      // COMPLETE can then say what left the list — which nothing can say from the store alone,
      // because `lists` is a set union and an item never stops being "in" a list there.
      ids: items.map((i) => i.id),
      sweep,
      coverage: coverageReport,
    }
  } catch (err) {
    await beat({ running: false, phase: 'error', lastError: err?.message ?? String(err) })
    return { ok: false, reason: 'failed', error: err?.message ?? String(err) }
  } finally {
    await stopKeepalive()
  }
}

// ── file import ───────────────────────────────────────────────────────────────

/**
 * @param {object} msg
 * @param {string} [msg.connectorId] force a connector, for a saved page that does not say what
 *   it is. Real saved pages usually carry `<link rel="canonical">` — the measured Watch Later
 *   capture does — but plenty of sites do not, and without this the only answer the UI can give
 *   is "no bundled connector recognises that page", which is unactionable.
 * @param {string} [msg.url] override the sniffed page URL, which also selects the list.
 */
async function importFile({ text, name, force, connectorId, url }) {
  if (looksLikeInterchange(text)) {
    const local = { items: await store.readItems(), attrs: await store.readAttrs() }
    const state = {
      generation: await store.readGeneration(),
      lineage: await store.getMeta('lineage', null),
      force,
    }
    const result = importInterchange(text, local, state)
    if (!result.ok) return result

    await store.putItems(result.items)
    await store.upsertAttrRows(result.attrs)
    if (result.meta?.lineage && !state.lineage) await store.setMeta('lineage', result.meta.lineage)
    await store.bumpGeneration()
    return { ...result, kind: 'interchange', name }
  }

  // An openbrowsertabs export names no URL and no connector; it is recognised by its shape.
  const forced = connectorId ?? (looksLikeObtExport(text) ? 'openbrowsertabs' : undefined)
  const parsed = importSavedPage(text, { now: Date.now(), connectorId: forced, url })
  if (!parsed.ok) return parsed
  // 'import' when the file carries the human's own answers (an openbrowsertabs reaction or note),
  // because only the import writer may bring user keys into an item that already exists.
  const written = await store.upsertItems(parsed.items, { mergeItems, writer: parsed.writer ?? 'connector' })
  await store.bumpGeneration()
  return { ...parsed, ...written, kind: 'saved-page', name }
}

// ── detail fetch ──────────────────────────────────────────────────────────────

/**
 * Fetch detail pages for items this connector already holds. See strategies/detail-fetch.js.
 *
 * Shares the run lock with `collect`: both are the store's single writer, and an enrichment
 * merging while a collect merges is the import-during-collect race in another coat.
 *
 * @param {object} msg
 * @param {string} msg.connectorId
 * @param {number} [msg.budget]  at most this many fetches; defaults to the connector's own
 * @param {boolean} [msg.dryRun] report what WOULD be fetched, fetch nothing
 */
async function enrich({ connectorId, budget, dryRun = false } = {}) {
  const connector = connectors.find((c) => c.id === connectorId)
  if (!connector) return { ok: false, reason: 'no-connector', connectorId }
  const detail = connector.acquisition?.detail
  if (!detail || detail.strategy !== 'detail-fetch') {
    return { ok: false, reason: 'no-detail-strategy', connectorId }
  }

  const origins = connector.hosts ?? []
  if (!(await perms.has(origins))) {
    return { ok: false, reason: 'needs-permission', origins, connector: connector.id }
  }

  const existing = await store.readStatus()
  if (store.isRunLive(existing)) return { ok: false, reason: 'already-running', status: existing }

  const now = Date.now()
  const mine = (await store.readItems()).filter((i) => i.source === connector.id)
  const queueKey = `detail-queue:${connector.id}`
  const queue = await store.getMeta(queueKey, {})
  const picks = selectForDetail(mine, queue, detail, now, budget)

  if (dryRun || picks.length === 0) {
    return { ok: true, connector: connector.id, dryRun, held: mine.length, selected: picks.length,
      ids: picks.map((p) => p.id) }
  }

  await store.resetStatus()
  await beat({ running: true, phase: 'enriching', connectorId: connector.id, total: picks.length, done: 0, lastError: null })
  await startKeepalive()
  try {
    const run = await runDetailFetch(connector, picks, {
      onProgress: ({ done }) => beat({ done }),
    })

    const items = run.partials.map((p) => createItem(p))
    const written = items.length
      ? await store.upsertItems(items, { mergeItems, writer: 'connector' })
      : { added: 0, merged: 0 }
    await store.setMeta(queueKey, nextQueue(queue, run.results))
    if (items.length) await store.bumpGeneration()

    const count = (pred) => run.results.filter(pred).length
    const summary = {
      ok: true,
      connector: connector.id,
      selected: picks.length,
      attempted: run.results.length,
      success: count((r) => r.outcome === 'success'),
      gone: count((r) => r.state === 'gone'),
      terminal: count((r) => r.outcome === 'terminal' && r.state !== 'gone'),
      retryable: count((r) => r.outcome === 'retryable'),
      written: items.length,
      merged: written?.merged ?? 0,
      stoppedBecause: run.stoppedBecause,
      ms: run.ms,
      // Capped: the status record is re-read and re-written on every heartbeat.
      failures: run.results.filter((r) => r.outcome !== 'success' && r.state !== 'gone').slice(0, 10)
        .map((r) => ({ id: r.id, status: r.status, outcome: r.outcome, error: r.error ?? null })),
    }
    await beat({ running: false, phase: 'done', done: run.results.length, lastError: null })
    return summary
  } catch (err) {
    await beat({ running: false, phase: 'error', lastError: err?.message ?? String(err) })
    return { ok: false, reason: 'failed', error: err?.message ?? String(err) }
  } finally {
    await stopKeepalive()
  }
}

// ── export ────────────────────────────────────────────────────────────────────

/**
 * @param {object} [msg]
 * @param {string} [msg.source] one connector's items only
 * @param {boolean} [msg.slim]  leave out `raw`. For a host that reads the collection after every
 *   sweep: MakerWorld's raw is the ~53 KB design object, so a full export of a 733-model Likes
 *   list is tens of megabytes across the DevTools socket every half hour. A slim export is NOT a
 *   backup — it cannot be re-shredded by a newer parser — and must never be the only one kept.
 */
async function exportAll({ source, slim = false } = {}) {
  const all = await store.readItems()
  const picked = source ? all.filter((i) => i.source === source) : all
  const items = slim ? picked.map(({ raw: _raw, ...rest }) => ({ ...rest, raw: null })) : picked
  const keep = new Set(items.map((i) => i.id))
  const attrs = (await store.readAttrs()).filter((a) => keep.has(a.itemId))
  let lineage = await store.getMeta('lineage', null)
  if (!lineage) {
    lineage = `store:${crypto.randomUUID()}`
    await store.setMeta('lineage', lineage)
  }
  return {
    ok: true,
    filename: `stashling-${source ?? 'all'}-${new Date().toISOString().slice(0, 10)}.jsonl`,
    text: toJsonl({
      items,
      attrs,
      meta: {
        generation: await store.readGeneration(), exportedAt: Date.now(), lineage,
        // `toJsonl` passes only known meta keys through, plus whatever is under `extra`.
        ...(slim ? { extra: { slim: true } } : {}),
      },
    }),
    count: items.length,
  }
}

// ── one page, saved by hand ───────────────────────────────────────────────────

/**
 * "Diese Seite merken": any http(s) page, as a saved link (openbrowsertabs, list `saved`), with
 * what its head says about it and the human's optional "why". The click that opened the popup
 * is the permission (`activeTab`); nothing is fetched, the page is read as the human sees it.
 * A page that cannot be read (a PDF viewer, a store page) is still saved with its address and
 * title.
 */
async function savePage({ tabId, url, title = '', note = '' }) {
  if (!/^https?:\/\//i.test(String(url ?? ''))) return { ok: false, reason: 'not-a-web-page' }
  const head = Number.isInteger(tabId) ? await capturePage(tabId) : null
  const at = Date.now()
  // The address the tab had when the popup asked, not one the page claims (a canonical link may
  // point anywhere); the head only describes it.
  const raw = pageFromHead({ ...(head ?? {}), url, title: head?.title || title }, { note, capturedAt: at })
  const partial = openbrowsertabs.normalize(raw, { capturedAt: at })
  const { partial: hosted, writer } = forHost(openbrowsertabs, raw, partial)
  const item = createItem(hosted)
  const written = await store.upsertItems([item], { mergeItems, writer })
  await store.bumpGeneration()
  return {
    ok: true, id: item.id, title: item.title, read: Boolean(head),
    added: written?.added ?? 0, merged: written?.merged ?? 0,
    hasPicture: Boolean(item.thumb?.url), hasNote: Boolean(hosted.user?.note),
  }
}

// ── message hub ───────────────────────────────────────────────────────────────

const HANDLERS = {
  status: () => store.readStatus(),
  stats: () => store.stats(),
  connectors: () => connectors.map((c) => ({
    id: c.id, kind: c.kind, version: c.version,
    hosts: c.hosts ?? [], lists: (c.lists ?? []).map((l) => ({ id: l.id, label: l.label })),
    facets: c.facets ?? [],
  })),
  allHosts: () => allHosts(),
  grantedHosts: () => perms.granted(),

  /** What would happen if the user pressed the button on this tab, without doing it. */
  async describeTab({ url }) {
    const connector = url ? connectorFor(url) : null
    if (!connector) return { connector: null, url }
    const list = listFor(connector, url)
    const origins = perms.hostsFor(connector, url)
    return {
      url,
      connector: { id: connector.id, kind: connector.kind, version: connector.version },
      list: list ? { id: list.instanceId?.(url) ?? list.id, label: list.label } : null,
      strategy: connector.acquisition?.strategy ?? null,
      scope: connector.acquisition?.scope ?? null,
      autoScroll: Boolean(connector.acquisition?.autoScroll),
      origins,
      hasPermission: await perms.has(origins),
    }
  },

  collect,
  savePage,
  enrich,
  importFile,
  exportAll,
  clearAll: () => store.clearAll().then(() => ({ ok: true })),
  items: async ({ limit = 500, source } = {}) => {
    const all = await store.readItems()
    const filtered = source ? all.filter((i) => i.source === source) : all
    return { total: filtered.length, items: filtered.slice(0, limit) }
  },
}

browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = HANDLERS[msg?.type]
  if (!handler) {
    sendResponse({ error: `unknown message type: ${msg?.type}` })
    return false
  }
  Promise.resolve(handler(msg.payload ?? {}))
    .then((result) => sendResponse(result))
    .catch((err) => sendResponse({ error: err?.message ?? String(err) }))
  // `true` keeps the message channel open for the async response. Returning it unconditionally
  // for known types is deliberate: forgetting it produces a silently dropped reply, which is
  // one of the least debuggable failures in the whole extension surface.
  return true
})

browser.runtime.onInstalled.addListener(async () => {
  // A run interrupted by an update or a crash leaves `running: true` behind. Clearing it on
  // install is the other half of the heartbeat: the user should never have to wonder why the
  // button does nothing.
  const status = await store.readStatus()
  if (status?.running && !store.isRunLive(status)) await store.resetStatus()
})
