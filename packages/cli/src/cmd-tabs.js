/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stashling tabs` — every open tab of Chrome on an Android phone, as Stashling items.
 *
 * Each run is a full snapshot of one device, kept on disk, so the next run can tell what was
 * closed in between. The items are rebuilt from ALL snapshots of ALL devices every time
 * (tabs-bundle.js); the phone is read over adb, read-only (tabs-adb.js); and a page is fetched
 * only when asked for, under the owner's rules (tabs-enrich.js).
 *
 * Everything this writes is personal — what you are reading, shopping for, worried about — so
 * it goes to a directory you name, never to a default inside the repository.
 *
 * Testable without a phone or a network: `io.tabsDeps` may supply `runAdb`, `fetchImpl`,
 * `now`, `sleep`, `random` and `resolveHost`.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { UsageError, EXIT } from './errors.js'
import { table, jsonLine, plural } from './format.js'
import { openSink, writeBundle, readBundle, assertReadable } from './jsonl.js'
import { readStore, planImport, writeStore } from './cmd-import.js'
import { findAdb, makeRunAdb, readViaAdb, deviceLabel, slug } from './tabs-adb.js'
import { enrichPages, normalizeCache, ENRICH_TYPE } from './tabs-enrich.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

const DEFAULT_DEPS = {
  runAdb: null,
  fetchImpl: (...a) => fetch(...a),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  random: () => Math.random(),
  resolveHost: undefined,
}

/** The bundle module imports the connector, so it is loaded only when this command runs. */
async function bundleModule() {
  try {
    return await import('./tabs-bundle.js')
  } catch (err) {
    throw new UsageError('the openbrowsertabs connector failed to load', { hint: String(err?.message ?? err) })
  }
}

/** Personal data never goes inside this repository, where one `git add .` would publish it. */
function outsideRepo(dir, flag) {
  const rel = path.relative(REPO, path.resolve(dir))
  if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new UsageError(`${flag} ${dir} is inside the Stashling repository`, {
      hint: 'your tabs are personal data - keep them outside any repository (e.g. %LOCALAPPDATA%\\stashling\\tabs or ~/.local/share/stashling/tabs)',
    })
  }
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

/** snapshots/<deviceId>/*.json → Map(deviceId → snapshots). A torn or foreign file is skipped, said. */
export function loadSnapshots(dir, warn = () => {}) {
  const root = path.join(dir, 'snapshots')
  const out = new Map()
  if (!existsSync(root)) return out
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const list = []
    for (const f of readdirSync(path.join(root, d.name)).filter((n) => n.endsWith('.json')).sort()) {
      const s = readJson(path.join(root, d.name, f))
      if (s?.type === 'stashling-tabs-snapshot' && Array.isArray(s.tabs)) list.push(s)
      else warn(`skipped ${path.join('snapshots', d.name, f)}: not a tabs snapshot`)
    }
    if (list.length) out.set(d.name, list)
  }
  return out
}

function writeSnapshot(dir, snap, name) {
  const base = path.join(dir, 'snapshots', snap.device.id)
  mkdirSync(base, { recursive: true })
  let file = path.join(base, name)
  for (let i = 1; existsSync(file); i += 1) file = path.join(base, name.replace(/\.json$/, `-${i}.json`))
  writeAtomic(file, `${JSON.stringify(snap, null, 2)}\n`)
  return file
}

function human(r, values, dir) {
  const lines = []
  if (r.read) {
    const { device, browser } = r.read
    lines.push(`${device.label} (${device.id})${browser ? ` - ${browser.product ?? 'browser'}${browser.package ? `, ${browser.package}` : ''} via ${browser.socket}` : ` - from ${values.file}`}`)
    if (r.read.wireless) lines.push(`  connected over Wireless debugging (${r.read.wireless})`)
    if (r.read.otherSockets.length) lines.push(`  other DevTools sockets on the phone: ${r.read.otherSockets.join(', ')} (--socket reads one of them)`)
    const d = r.read
    lines.push(`${plural(d.tabs, 'tab')} read: ${d.distinct} distinct${d.duplicates ? `, ${d.duplicates} duplicate${d.duplicates === 1 ? '' : 's'} (same page open twice)` : ''}`)
    lines.push(d.firstSnapshot
      ? '  first snapshot of this device - closed tabs are judged from the next run on'
      : `  +${d.new} new since the last snapshot, ${d.closed === null ? 'closed: not judged (this read is incomplete)' : `${d.closed} closed since the last complete one`}`)
    if (!d.complete) lines.push(`  INCOMPLETE: ${d.why}`)
    if (d.topHosts.length) {
      lines.push('', 'top hosts:')
      lines.push(table(['host', 'tabs'], d.topHosts.map((h) => [h.host, String(h.count)]), ['left', 'right']).trimEnd().replace(/^/gm, '  '))
    }
  } else {
    lines.push(`rebuilt from ${plural(r.bundle.devices.reduce((n, x) => n + x.snapshots, 0), 'snapshot')} of ${plural(r.bundle.devices.length, 'device')} (no read: --no-read)`)
  }
  lines.push('', 'written:')
  if (r.files.snapshot) lines.push(`  snapshot  ${r.files.snapshot}`)
  lines.push(`  bundle    ${r.files.bundle}  (${plural(r.bundle.items, 'item')}: ${r.bundle.open} open, ${r.bundle.closed} closed)`)
  if (r.files.enrich) lines.push(`  enrich    ${r.files.enrich}`)
  if (r.enrich) {
    const rows = Object.entries(r.enrich.hosts).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([h, c]) => [h, c.ok, c.blocked, c.skipped, c.error, c.cached, c.held].map(String))
    lines.push('', `enrichment: ${r.enrich.fetched} page request(s) in ${Math.round(r.enrich.totalMs / 1000)} s`)
    if (rows.length) lines.push(table(['host', 'ok', 'blocked', 'skipped', 'error', 'cached', 'held'], rows, ['left', 'right', 'right', 'right', 'right', 'right', 'right']).trimEnd().replace(/^/gm, '  '))
    const t = r.enrich.thumbs
    if (values.thumbs) lines.push(`  pictures: ${t.saved} saved, ${t.kept} kept, ${t.failed} failed, ${t.refused} refused`)
  }
  if (r.into) {
    lines.push('', r.into.refused
      ? `store: NOT merged - ${r.into.why}`
      : `store: ${r.into.file} - ${r.into.added} added, ${r.into.merged} merged, ${r.into.untouched} untouched (generation ${r.into.generation})`)
  }
  const next = []
  if (!values.into) next.push(`  stashling tabs --dir ${dir} --into <store.jsonl>   merge the tabs into your collection`)
  if (!values.enrich) next.push(`  stashling tabs --dir ${dir} --enrich              fetch titles, pictures, prices (polite, opt-in)`)
  if (next.length) lines.push('', 'next:', ...next)
  return `${lines.join('\n')}\n`
}

export default {
  name: 'tabs',
  summary: 'snapshot every open Chrome tab of an Android phone (adb), opt-in enrichment',
  usage: 'stashling tabs --dir <tabsDir> [--serial S] [--socket NAME] [--device-name "Label"] [--adb PATH] '
    + '[--file <json|txt> --device-name "Label"] [--no-read] [--accept-drop] [--enrich [--thumbs <dir>]] [--into <store.jsonl>] [--json]',
  options: {
    dir: { type: 'string' },
    adb: { type: 'string' },
    serial: { type: 'string' },
    socket: { type: 'string' },
    'device-name': { type: 'string' },
    file: { type: 'string' },
    'no-read': { type: 'boolean' },
    'accept-drop': { type: 'boolean' },
    enrich: { type: 'boolean' },
    thumbs: { type: 'string' },
    into: { type: 'string' },
    json: { type: 'boolean' },
  },
  help: `Reads every open tab (URL + title) of Chrome on an Android phone connected by USB or
Wireless debugging, read-only: two GETs on Chrome's DevTools socket, forwarded by adb. Nothing
on the phone changes - no tab is activated, attached to or closed.

  stashling tabs --dir D:\\stashling-tabs --device-name "My phone"
  stashling tabs --dir D:\\stashling-tabs --into D:\\stashling\\store.jsonl
  stashling tabs --dir D:\\stashling-tabs --enrich --thumbs D:\\stashling\\thumbs
  stashling tabs --dir D:\\stashling-tabs --file shared-tabs.txt --device-name "My tablet"

Each run is a full snapshot: tabs closed on the phone since the last COMPLETE snapshot are marked
closed (membership: unlisted). A read that shrank by more than a fifth is kept but treated as
partial and closes nothing; --accept-drop says you really closed them.

--dir          where snapshots, enrich.json and tabs-latest.jsonl live (or STASHLING_TABS_DIR).
               Personal data: never inside a repository.
--serial       which device, when adb sees several
--socket       a DevTools socket other than chrome_devtools_remote (the report lists those found)
--device-name  the label (and, slugged, the id) of the device; required with --file
--adb          path to adb (else STASHLING_ADB, PATH, C:\\Android\\platform-tools, the Android SDK)
--file         a saved /json/list, or text with URLs (Chrome "Share tabs") instead of adb
--no-read      do not read a device; rebuild the bundle (and --enrich / --into) from the snapshots
--enrich       fetch each open page once, politely: honest user agent, no cookies, one request
               per host at a time 2-5 s apart, at most 4 hosts at once, 7 days fresh (deals 12 h).
               A 403/429/503 or a challenge stops that host (one strike, 3 days). Never fetched:
               MakerWorld, idealo, Kleinanzeigen, Google sign-in and search, YouTube (thumbnail
               derived), login/checkout/cart/account pages, private and local addresses.
--thumbs       with --enrich: save og:image pictures as <dir>/openbrowsertabs/<id>.<ext>
--into         merge tabs-latest.jsonl into a store, exactly as \`stashling import\` would
--json         the report as JSON

The phone, once: Developer options > USB debugging (or Wireless debugging + \`adb pair\` once),
accept "Allow debugging?", open Chrome. See docs/TABS.md.`,

  async run({ values, io }) {
    const deps = { ...DEFAULT_DEPS, ...(io.tabsDeps ?? {}) }
    const env = io.env ?? process.env
    const dir = values.dir ?? env.STASHLING_TABS_DIR
    if (!dir) {
      throw new UsageError('--dir <tabsDir> is required (or set STASHLING_TABS_DIR)', {
        hint: 'tabs are personal data: pick a folder outside any repository',
      })
    }
    outsideRepo(dir, '--dir')
    if (values.thumbs) outsideRepo(values.thumbs, '--thumbs')
    if (values.thumbs && !values.enrich) throw new UsageError('--thumbs downloads pictures, which is part of --enrich')
    if (values.file && values['no-read']) throw new UsageError('--file and --no-read contradict each other')
    if (values.file && !values['device-name']?.trim()) {
      throw new UsageError('--file needs --device-name "<the device these tabs are from>"')
    }
    const B = await bundleModule()
    const log = (s) => io.err(`stashling: ${s}\n`)

    const all = loadSnapshots(dir, log)
    let read = null
    let snapshotFile = null
    if (!values['no-read']) {
      const capturedAt = deps.now()
      let snap
      let extra = { sockets: [], wireless: null }
      if (values.file) {
        await assertReadable(values.file, 'tabs file')
        const label = values['device-name'].trim()
        snap = B.snapshotFromFile(readFileSync(values.file, 'utf8'), { device: { id: slug(label), label }, capturedAt })
      } else {
        const runAdb = deps.runAdb ?? makeRunAdb(findAdb({ flag: values.adb, env }))
        const r = await readViaAdb({ runAdb, fetchImpl: deps.fetchImpl, serial: values.serial, socket: values.socket, log })
        const label = deviceLabel(r.props, values['device-name'])
        snap = B.snapshotFromTargets(r.targets, {
          device: { id: slug(label), label, manufacturer: r.props.manufacturer || null, model: r.props.model || null },
          browser: r.browser,
          capturedAt,
          via: 'adb',
        })
        extra = { sockets: r.sockets, wireless: r.wireless }
      }
      const earlier = all.get(snap.device.id) ?? []
      const judged = B.judgeComplete(snap, earlier, { acceptDrop: values['accept-drop'] })
      snap.complete = judged.complete
      const d = B.describeRead(snap, earlier)
      snapshotFile = writeSnapshot(dir, snap, B.snapshotName(capturedAt))
      all.set(snap.device.id, [...earlier, snap])
      read = {
        device: snap.device, browser: snap.browser, via: snap.via, wireless: extra.wireless,
        otherSockets: extra.sockets.filter((s) => s !== snap.browser?.socket),
        complete: snap.complete, why: judged.why, ...d,
      }
    } else if (!all.size) {
      throw new UsageError(`no snapshots in ${dir} yet`, { hint: 'run without --no-read first, with the phone connected' })
    }

    const enrichFile = path.join(dir, 'enrich.json')
    const cache = normalizeCache(readJson(enrichFile))
    let bundle = B.tabsBundle({ snapshotsByDevice: all, enrich: cache, now: deps.now() })
    let enrich = null
    if (values.enrich) {
      const entries = bundle.items.filter((it) => it.ext.openOn.length)
        .map((it) => ({ key: it.canonicalUrl, url: it.url, source: it.source, sourceId: it.sourceId }))
      try {
        ({ report: enrich } = await enrichPages(entries, {
          cache, fetchImpl: deps.fetchImpl, now: deps.now, sleep: deps.sleep, random: deps.random,
          resolveHost: deps.resolveHost, thumbsDir: values.thumbs ?? null, log,
        }))
      } finally {
        // Whatever was learned before an interruption is kept; the next run will not ask again.
        writeAtomic(enrichFile, `${JSON.stringify({ ...cache, type: ENRICH_TYPE }, null, 2)}\n`)
      }
      bundle = B.tabsBundle({ snapshotsByDevice: all, enrich: cache, now: deps.now() })
    }

    mkdirSync(dir, { recursive: true })
    const bundleFile = path.join(dir, 'tabs-latest.jsonl')
    const sink = openSink(bundleFile, io)
    await writeBundle(sink, { items: bundle.items, meta: bundle.meta })
    await sink.end()

    let into = null
    if (values.into) {
      // The same path as `stashling import tabs-latest.jsonl --into <store>`: read back, plan, write.
      const incoming = await readBundle(bundleFile)
      const store = await readStore(values.into)
      const plan = planImport(store, incoming)
      if (plan.refused) {
        into = { file: values.into, refused: true, why: `the store refused it as a stale snapshot (generation ${plan.incomingGeneration} vs ${plan.localGeneration}); run \`stashling import ${bundleFile} --into ${values.into} --force\` if that is wrong` }
      } else {
        await writeStore(values.into, store, incoming, plan, io)
        into = { file: values.into, refused: false, added: plan.merged.added, merged: plan.merged.merged, untouched: store.items.length - plan.merged.merged, generation: plan.generation }
      }
    }

    const report = {
      read,
      files: { snapshot: snapshotFile, bundle: bundleFile, enrich: existsSync(enrichFile) ? enrichFile : null },
      bundle: bundle.stats,
      enrich,
      into,
    }
    io.out(values.json ? jsonLine(report) : human(report, values, dir))
    return into?.refused ? EXIT.FAILURE : EXIT.OK
  },
}
