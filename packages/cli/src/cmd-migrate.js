/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import path from 'node:path'
import { openSink, writeBundle } from './jsonl.js'
import { looksLikeCompanionExport, fromCompanionExport, eventsFileFor }
  from '../../connectors/src/migrate/kleinanzeigen-companion.js'
import { looksLikeSuiteExport, fromSuiteExport, parseThumbBundleReport }
  from '../../connectors/src/migrate/makerworld-suite.js'
import { plural, table } from './format.js'
import { UsageError, EXIT } from './errors.js'

/**
 * Which of the tools Stashling replaced wrote this file? Sniffed from the content, never the
 * name: a renamed export is still an export, and a guess from the name is how a likes file gets
 * read as a thumbnail bundle.
 */
export function sniff(text) {
  if (looksLikeCompanionExport(text)) return 'kleinanzeigen-companion'
  if (looksLikeSuiteExport(text)) return 'makerworld-suite'
  // The whole first line: one bundle line is a base64 picture, tens of kilobytes long.
  const nl = text.indexOf('\n')
  const first = nl < 0 ? text : text.slice(0, nl)
  try {
    const rec = JSON.parse(first)
    if (rec && typeof rec.modelId !== 'undefined' && typeof rec.b64 === 'string') return 'makerworld-suite-thumbs'
  } catch { /* not NDJSON */ }
  return null
}

/** Merge new change-log lines into a month's file: deduplicated, in time order. */
async function mergeEvents(dir, events) {
  const byFile = new Map()
  for (const e of events) {
    const f = eventsFileFor(e.at)
    if (!byFile.has(f)) byFile.set(f, [])
    byFile.get(f).push(JSON.stringify(e))
  }
  await mkdir(dir, { recursive: true })
  let written = 0
  for (const [name, lines] of byFile) {
    const file = path.join(dir, name)
    const old = existsSync(file) ? (await readFile(file, 'utf8')).split('\n').filter(Boolean) : []
    const all = [...new Set([...old, ...lines])]
      .map((l) => [JSON.parse(l).at ?? 0, l]).sort((a, b) => a[0] - b[0]).map(([, l]) => l)
    written += all.length - old.length
    await writeFile(file, all.join('\n') + '\n')
  }
  return { files: byFile.size, written }
}

export default {
  name: 'migrate',
  summary: 'turn an export of a tool Stashling replaced into interchange, history and thumbnails',
  usage: 'stashling migrate <export> [--out <file.jsonl>] [--events <dir>] [--thumbs <dir>] [--now <ms>]',
  options: {
    out: { type: 'string' }, events: { type: 'string' }, thumbs: { type: 'string' },
    now: { type: 'string' }, json: { type: 'boolean' },
  },
  help: `Reads, by content:
  grosse-kleinanzeigen (kleinanzeigen-companion) export   ads, price history, saved searches
  makerworld-suite likes export                            models, print profiles, your userMeta
  makerworld-suite thumbnail bundle (.ndjson or .ndjson.gz)

--out     the items as Stashling interchange. Import it once — on the box, through the
          collection page's Import in the VNC Chrome — and the box's sweeps carry on from there.
--events  the change log the box keeps (history/events-YYYY-MM.jsonl): price changes, sales,
          endings. Merged into what is there, never duplicated.
--thumbs  the picture cache (thumbs/<source>/<id>.<ext>), for a thumbnail bundle.

This is a ONE-TIME path for history that predates the box. Your exports are your shopping and
viewing history: keep the output outside any repository.`,

  async run({ values, positionals, io }) {
    const file = positionals[0]
    if (!file) throw new UsageError('an export file is required', { hint: 'usage: stashling migrate <export>' })
    const bytes = await readFile(file)
    const text = (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString('utf8')
    const kind = sniff(text)
    if (!kind) {
      throw new UsageError(`${file} is not an export this command knows`, {
        hint: 'known: a grosse-kleinanzeigen export, a makerworld-suite likes export or thumbnail bundle',
      })
    }
    const now = values.now ? Number(values.now) : Date.now()

    if (kind === 'makerworld-suite-thumbs') {
      const { thumbs, refused } = parseThumbBundleReport(text)
      if (values.thumbs) {
        const dir = path.join(values.thumbs, 'makerworld')
        await mkdir(dir, { recursive: true })
        const have = new Set(existsSync(dir) ? await readdir(dir) : [])
        let wrote = 0
        for (const t of thumbs) {
          const name = `${t.modelId}.${t.ext}`
          if (have.has(name)) continue
          await writeFile(path.join(dir, name), t.bytes)
          wrote += 1
        }
        io.out(`wrote ${plural(wrote, 'picture')} to ${dir} (${thumbs.length - wrote} already cached)\n`)
      } else {
        io.out(`${plural(thumbs.length, 'picture')} readable (dry run — pass --thumbs <dir> to write them)\n`)
      }
      if (refused?.length) io.err(`${plural(refused.length, 'line')} refused (not an image, or malformed)\n`)
      return EXIT.OK
    }

    const result = kind === 'kleinanzeigen-companion'
      ? fromCompanionExport(text, { now })
      : fromSuiteExport(text, { now })
    const { items, events = [], report } = result

    if (values.json) io.out(JSON.stringify({ kind, report }, null, 2) + '\n')
    else {
      io.out(`${kind}: ${plural(items.length, 'item')}, ${plural(events.length, 'change-log line')}\n`)
      const rows = Object.entries(report).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, String(v)])
      if (rows.length) io.out(table(['', 'count'], rows, ['left', 'right']) + '\n')
      if (report.skipped?.length) io.err(`${plural(report.skipped.length, 'record')} skipped: ${report.skipped.slice(0, 5).map((s) => `${s.id} (${s.reason})`).join(', ')}\n`)
    }

    if (values.out) {
      const sink = openSink(values.out, io)
      // A lineage of its own: this file is another collection merging in, not a snapshot of
      // the store it is imported into, so the stale-snapshot guard must not refuse it.
      const written = await writeBundle(sink, { items, meta: { generation: 1, lineage: `migrate:${kind}` } })
      await sink.end()
      io.out(`wrote ${plural(written, 'record')} to ${values.out}\n`)
    }
    if (values.events && events.length) {
      const { files, written } = await mergeEvents(values.events, events)
      io.out(`merged ${plural(written, 'change-log line')} into ${plural(files, 'month file')} in ${values.events}\n`)
    }
    if (!values.out && !values.events) io.out('(dry run — pass --out and/or --events to write)\n')
    return EXIT.OK
  },
}
