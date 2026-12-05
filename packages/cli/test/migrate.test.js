/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stashling migrate`: the one-time path for history that predates the box. Run here on the
 * SYNTHETIC export fixtures only — a real export is someone's shopping and likes history.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../src/run.js'
import { EXIT } from '../src/errors.js'
import { sniff } from '../src/cmd-migrate.js'
import { fromJsonl } from '../../core/src/interchange.js'
import { validateItem, mergeBundle } from '../../core/src/index.js'
import { connectors } from '../../connectors/src/index.js'

const FX = path.resolve(fileURLToPath(new URL('../../../fixtures', import.meta.url)))
const NOW = 1793000000000

async function cli(...argv) {
  const out = []
  const err = []
  const code = await run(argv, { out: (s) => out.push(s), err: (s) => err.push(s), isTTY: false, env: {} })
  return { code, out: out.join(''), err: err.join('') }
}

function withDir(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-migrate-'))
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
}

test('the format is recognised by content, not by file name', () => {
  assert.equal(sniff(readFileSync(path.join(FX, 'kleinanzeigen-companion/export.fixture.json'), 'utf8')), 'kleinanzeigen-companion')
  assert.equal(sniff(readFileSync(path.join(FX, 'makerworld-suite/likes.fixture.json'), 'utf8')), 'makerworld-suite')
  assert.equal(sniff(readFileSync(path.join(FX, 'makerworld-suite/thumbs.fixture.ndjson'), 'utf8')), 'makerworld-suite-thumbs')
  assert.equal(sniff('{"type":"meta","schema":1}\n'), null, 'Stashling\'s own interchange is not a legacy export')
})

test('both exports become interchange the box can import, with history, and nothing invented [vision:migrate-one-time-path]', () => withDir(async (dir) => {
  const events = path.join(dir, 'history')
  for (const [src, out] of [['kleinanzeigen-companion/export.fixture.json', 'ka.jsonl'], ['makerworld-suite/likes.fixture.json', 'mw.jsonl']]) {
    const r = await cli('migrate', path.join(FX, src), '--out', path.join(dir, out), '--events', events, '--now', String(NOW))
    assert.equal(r.code, EXIT.OK, r.err)
  }
  const ka = fromJsonl(readFileSync(path.join(dir, 'ka.jsonl'), 'utf8'))
  const mw = fromJsonl(readFileSync(path.join(dir, 'mw.jsonl'), 'utf8'))
  for (const it of [...ka.items, ...mw.items]) assert.deepEqual(validateItem(it), [], it.id)
  // Each file is its own collection merging in, so the stale-snapshot guard never refuses it.
  assert.notEqual(ka.meta.lineage, mw.meta.lineage)
  // Identity is what the connectors would give the same thing on the next sweep.
  const own = (src) => connectors.find((c) => c.id === src)
  for (const it of [...ka.items, ...mw.items]) {
    const c = own(it.source)
    assert.ok(c, it.source)
    if (it.url && typeof c.canonicalize === 'function') assert.equal(it.canonicalUrl, c.canonicalize(it.url), it.id)
  }
  // The suite's untouched defaults are not presented as the human's word.
  assert.ok(mw.items.every((i) => i.user?.printed !== false), 'no seeded printed:false')
  // Price history arrives as the box's change log, by month, and re-running adds nothing.
  const months = readdirSync(events).filter((f) => /^events-\d{4}-\d{2}\.jsonl$/.test(f))
  assert.ok(months.length >= 1)
  const count = () => months.reduce((n, f) => n + readFileSync(path.join(events, f), 'utf8').trim().split('\n').length, 0)
  const before = count()
  await cli('migrate', path.join(FX, 'kleinanzeigen-companion/export.fixture.json'), '--events', events, '--now', String(NOW))
  assert.equal(count(), before, 'idempotent')
  assert.ok(readFileSync(path.join(events, months[0]), 'utf8').includes('"kind":"metric"') || months.length > 1)
  // Importing both into one store merges, deleting nothing.
  const store = mergeBundle(mergeBundle({ items: [], attrs: [] }, ka), mw)
  assert.equal(store.items.length, ka.items.length + mw.items.length)
}))

test('a thumbnail bundle, gzipped or not, unpacks into the picture cache and refuses what is not an image', () => withDir(async (dir) => {
  const text = readFileSync(path.join(FX, 'makerworld-suite/thumbs.fixture.ndjson'))
  const gz = path.join(dir, 'thumbs.ndjson.gz')
  writeFileSync(gz, gzipSync(text))
  const r = await cli('migrate', gz, '--thumbs', path.join(dir, 'thumbs'))
  assert.equal(r.code, EXIT.OK, r.err)
  const files = readdirSync(path.join(dir, 'thumbs', 'makerworld'))
  assert.equal(files.length, 2)
  assert.ok(files.every((f) => /\.(png|webp|jpe?g|gif)$/.test(f)))
  assert.match(r.err, /refused/)
  const again = await cli('migrate', gz, '--thumbs', path.join(dir, 'thumbs'))
  assert.match(again.out, /0 pictures|already cached/)
}))

test('anything else is refused with a hint, not half-read', () => withDir(async (dir) => {
  const f = path.join(dir, 'x.json')
  writeFileSync(f, '{"hello":"world"}')
  const r = await cli('migrate', f)
  assert.equal(r.code, EXIT.USAGE)
  assert.match(r.err, /not an export this command knows/)
}))
