/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Open-tab snapshots → Stashling items. Pure: no file, no network, no clock.
 *
 * A snapshot is one full read of one device's tabs. Each run of `stashling tabs` adds one, and
 * the bundle is rebuilt from ALL of them, so it can say three things a single read cannot:
 *
 *   open    the URL is in some device's LATEST snapshot           ext.openOn
 *   since   the earliest snapshot that had it                     ext.tabsFirstSeenAt
 *   closed  it was open on device D, D's latest COMPLETE snapshot  ext.closedAt,
 *           (taken after that) lacks it, and no device has it      membership unlisted
 *
 * A FALSE TOMBSTONE IS WORSE THAN A MISSED ONE. Only a complete snapshot can close a tab: one
 * that read successfully and did not shrink by more than a fifth against the device's last
 * complete one (`suspiciousDrop`, shared with `collect --every`). An incomplete snapshot still
 * counts as a sighting — what it saw was open — but its silence proves nothing.
 *
 * This module imports the openbrowsertabs connector, so the command loads it lazily (see
 * registry.js for why a connector must never be a static import of the router).
 */

import { canonicalizeUrl } from '../../core/src/url.js'
import { createItem } from '../../core/src/item.js'
import {
  normalize, tabsFromTargets, extractUrls, titleFromUrl, tabsListId, TABS_SNAPSHOT_TYPE,
} from '../../connectors/src/openbrowsertabs.js'
import { forHost } from '../../connectors/src/index.js'
import { fnv1a64 } from '../../connectors/src/_shared/hash.js'
import obt from '../../connectors/src/openbrowsertabs.js'
import { suspiciousDrop } from './cmd-collect.js'

export const SNAPSHOT_VERSION = 1
/** The bundle's own collection id: never a store's, so a store never refuses it as stale. */
export const TABS_LINEAGE = 'openbrowsertabs:tabs'

/** Snapshot file name for a capture time: `2026-11-23T09-05-00Z.json`. */
export function snapshotName(capturedAt) {
  return `${new Date(capturedAt).toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-')}.json`
}

/** The identity key of a tab: the same hash the connector gives the item. */
export const tabKey = (url) => {
  const c = canonicalizeUrl(url)
  return c ? fnv1a64(c) : null
}

function snapshot({ tabs, device, browser = null, capturedAt, via }) {
  return {
    type: TABS_SNAPSHOT_TYPE,
    version: SNAPSHOT_VERSION,
    capturedAt,
    complete: true,
    device: {
      id: device.id,
      label: device.label,
      manufacturer: device.manufacturer ?? null,
      model: device.model ?? null,
    },
    browser: browser ? { package: browser.package ?? null, product: browser.product ?? null, socket: browser.socket ?? null } : null,
    via,
    tabs,
  }
}

/** A DevTools /json/list → snapshot. Non-page targets and non-http(s) pages are not tabs. */
export function snapshotFromTargets(targets, { device, browser, capturedAt, via = 'adb' }) {
  return snapshot({ tabs: tabsFromTargets(targets), device, browser, capturedAt, via })
}

/**
 * A `--file`: a saved /json/list array, a snapshot, or plain text with URLs in it (Chrome's
 * "Share tabs", Safari's "Copy Links"). Text carries no titles; the URL's words stand in.
 * Duplicates are kept — a snapshot records the tabs, and two tabs on one page are two tabs.
 */
export function snapshotFromFile(text, { device, capturedAt }) {
  const s = String(text ?? '').trim()
  if (s.startsWith('[') || s.startsWith('{')) {
    let v = null
    try { v = JSON.parse(s) } catch { /* not JSON after all: read it as text */ }
    if (Array.isArray(v)) return snapshotFromTargets(v, { device, browser: null, capturedAt, via: 'file' })
    if (v?.type === TABS_SNAPSHOT_TYPE && Array.isArray(v.tabs)) {
      return snapshot({ tabs: v.tabs.map((t, i) => ({ ...t, position: i + 1 })), device, browser: v.browser ?? null, capturedAt, via: 'file' })
    }
  }
  const tabs = extractUrls(s).map((url, i) => ({ position: i + 1, title: titleFromUrl(url), url, favicon: null }))
  return snapshot({ tabs, device, browser: null, capturedAt, via: 'file' })
}

const byTime = (a, b) => (Number(a.capturedAt) || 0) - (Number(b.capturedAt) || 0)
const keysOf = (snap) => new Set((snap?.tabs ?? []).map((t) => tabKey(t.url)).filter(Boolean))

/**
 * Is `next` complete, given the device's earlier snapshots? The baseline is the last COMPLETE
 * one: measured against a partial read, a second partial read would look normal and close
 * everything the first one missed.
 */
export function judgeComplete(next, earlier, { acceptDrop = false } = {}) {
  const base = [...(earlier ?? [])].filter((s) => s.complete).sort(byTime).pop() ?? null
  if (!base) return { complete: true, why: null, baseline: null }
  const before = keysOf(base).size
  const now = keysOf(next).size
  if (suspiciousDrop(before, now) && !acceptDrop) {
    return {
      complete: false,
      baseline: base.capturedAt,
      why: `only ${now} distinct tabs where the last complete read had ${before} - treated as a partial read; nothing is marked closed (pass --accept-drop if you really closed them)`,
    }
  }
  return { complete: true, why: null, baseline: base.capturedAt }
}

/**
 * What one read changed, for the report: new since the device's previous snapshot, closed since
 * its previous complete one (only when this read is complete), duplicates, top hosts.
 */
export function describeRead(next, earlier) {
  const prior = [...(earlier ?? [])].sort(byTime)
  const prev = prior[prior.length - 1] ?? null
  const prevComplete = prior.filter((s) => s.complete).pop() ?? null
  const keys = keysOf(next)
  const prevKeys = prev ? keysOf(prev) : null
  const added = prevKeys ? [...keys].filter((k) => !prevKeys.has(k)).length : keys.size
  const closed = next.complete && prevComplete
    ? [...keysOf(prevComplete)].filter((k) => !keys.has(k)).length
    : null
  const hosts = new Map()
  for (const t of next.tabs) {
    const c = canonicalizeUrl(t.url)
    const host = c ? c.replace(/^https?:\/\//, '').split(/[/?#]/)[0] : '?'
    hosts.set(host, (hosts.get(host) ?? 0) + 1)
  }
  return {
    tabs: next.tabs.length,
    distinct: keys.size,
    duplicates: next.tabs.length - keys.size,
    firstSnapshot: !prev,
    new: added,
    closed,
    topHosts: [...hosts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([host, count]) => ({ host, count })),
  }
}

/** A YouTube video's thumbnail is derivable from its id: no fetch, ever. */
export function derivedThumb(canonicalUrl) {
  const m = /^https:\/\/youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})$/.exec(String(canonicalUrl ?? ''))
  return m ? { url: `https://i.ytimg.com/vi/${m[1]}/mqdefault.jpg`, derived: true } : null
}

const PAGE_KEYS = ['status', 'fetchedAt', 'httpStatus', 'finalUrl', 'title', 'description', 'image', 'siteName',
  'type', 'price', 'availability', 'publishedAt', 'expired', 'lang', 'why']

/** The cache entry as `ext.page`: every key present, absent ones null. */
export function pageView(entry) {
  if (!entry || typeof entry !== 'object') return null
  const out = {}
  for (const k of PAGE_KEYS) out[k] = entry[k] ?? null
  return out
}

/**
 * Every device's snapshots + the enrichment cache → the interchange bundle.
 *
 * @param {object} o
 * @param {Object<string, object[]>|Map} o.snapshotsByDevice  deviceId → its snapshots, any order
 * @param {{pages?:object}} [o.enrich]  enrich.json (`pages` keyed by canonical URL)
 * @param {number} [o.now]
 * @returns {{items:object[], meta:object, stats:{items:number, open:number, closed:number, devices:object[]}}}
 */
export function tabsBundle({ snapshotsByDevice, enrich = null, now = 0 }) {
  const devices = snapshotsByDevice instanceof Map ? [...snapshotsByDevice] : Object.entries(snapshotsByDevice ?? {})
  const pages = enrich?.pages ?? {}
  const acc = new Map()     // key → aggregate
  const deviceStats = []
  let snapshotCount = 0

  for (const [deviceId, list] of devices) {
    const snaps = [...(list ?? [])].filter((s) => s?.type === TABS_SNAPSHOT_TYPE && Array.isArray(s.tabs)).sort(byTime)
    if (!snaps.length) continue
    snapshotCount += snaps.length
    const latest = snaps[snaps.length - 1]
    const completes = snaps.filter((s) => s.complete)
    const latestComplete = completes[completes.length - 1] ?? null
    deviceStats.push({ id: deviceId, label: latest.device?.label ?? deviceId, latestAt: latest.capturedAt, complete: Boolean(latest.complete), snapshots: snaps.length })

    for (const snap of snaps) {
      const isLatest = snap === latest
      const seenHere = new Set()
      for (const tab of snap.tabs) {
        const key = tabKey(tab.url)
        if (!key || seenHere.has(key)) continue     // a duplicate tab: its first position counts
        seenHere.add(key)
        let a = acc.get(key)
        if (!a) { a = { key, firstSeen: Infinity, lastSeen: 0, last: null, sightings: 0, perDevice: new Map() }; acc.set(key, a) }
        const at = Number(snap.capturedAt) || 0
        a.sightings += 1
        a.firstSeen = Math.min(a.firstSeen, at)
        if (at >= a.lastSeen) { a.lastSeen = at; a.last = { tab, snap } }
        let d = a.perDevice.get(deviceId)
        if (!d) { d = { lastSeen: 0, position: null, label: null, open: false }; a.perDevice.set(deviceId, d) }
        if (at >= d.lastSeen) { d.lastSeen = at; d.position = tab.position ?? null; d.label = snap.device?.label ?? deviceId }
        if (isLatest) d.open = true
      }
    }
    // Closure evidence per device: the first complete snapshot AFTER the last sighting there.
    for (const a of acc.values()) {
      const d = a.perDevice.get(deviceId)
      if (!d || d.open || d.closedAt !== undefined) continue
      const proof = latestComplete && latestComplete.capturedAt > d.lastSeen
        ? completes.find((s) => s.capturedAt > d.lastSeen)
        : null
      d.closedAt = proof ? proof.capturedAt : null
    }
  }

  const items = []
  let open = 0
  let closed = 0
  for (const a of acc.values()) {
    const { tab, snap } = a.last
    const raw = {
      type: 'tab', url: tab.url, title: tab.title, position: tab.position,
      device: { id: snap.device?.id, label: snap.device?.label }, favicon: tab.favicon ?? null, capturedAt: snap.capturedAt,
    }
    const { partial } = forHost(obt, raw, normalize(raw, { capturedAt: snap.capturedAt }))
    const openOn = []
    const lists = []
    const order = {}
    let closedAt = null
    for (const [deviceId, d] of a.perDevice) {
      lists.push(tabsListId(deviceId))
      if (d.position != null) order[tabsListId(deviceId)] = d.position
      if (d.open) openOn.push({ device: deviceId, label: d.label, position: d.position, seenAt: d.lastSeen })
      else if (d.closedAt) closedAt = Math.max(closedAt ?? 0, d.closedAt)
    }
    const isOpen = openOn.length > 0
    const isClosed = !isOpen && closedAt !== null
    if (isOpen) open += 1
    if (isClosed) closed += 1

    const canonicalUrl = partial.canonicalUrl
    const page = pageView(pages[canonicalUrl])
    const thumb = derivedThumb(canonicalUrl) ?? (page?.image ? { url: page.image, derived: false } : null)
    items.push(createItem({
      ...partial,
      lists,
      order,
      thumb,
      sightings: a.sightings,
      times: { publishedAt: null, firstSeenAt: a.firstSeen, lastSeenAt: a.lastSeen, capturedAt: a.lastSeen },
      membership: isClosed
        ? { state: 'unlisted', checkedAt: closedAt }
        : { state: 'listed', checkedAt: a.lastSeen },
      // ext is replaced WHOLESALE on merge: always the full picture, never a delta.
      ext: {
        host: canonicalUrl.replace(/^https?:\/\//, '').split(/[/?#]/)[0] || null,
        openOn: openOn.sort((x, y) => (x.position ?? 0) - (y.position ?? 0)),
        tabsFirstSeenAt: a.firstSeen,
        tabsLastSeenAt: a.lastSeen,
        closedAt: isClosed ? closedAt : null,
        favicon: tab.favicon ?? null,
        page,
      },
    }))
  }

  const rank = (it) => (it.ext.openOn.length ? 0 : it.membership.state === 'unlisted' ? 2 : 1)
  items.sort((x, y) => rank(x) - rank(y)
    || (x.ext.openOn[0]?.device ?? '').localeCompare(y.ext.openOn[0]?.device ?? '')
    || (x.ext.openOn[0]?.position ?? 0) - (y.ext.openOn[0]?.position ?? 0)
    || y.times.lastSeenAt - x.times.lastSeenAt
    || x.id.localeCompare(y.id))

  return {
    items,
    meta: { exportedAt: now, generation: snapshotCount, lineage: TABS_LINEAGE },
    stats: { items: items.length, open, closed, devices: deviceStats },
  }
}
