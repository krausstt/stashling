/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An openbrowsertabs export, imported through the real service worker.
 *
 * The failure this exists for: the export's first line is a `meta` record, exactly like
 * Stashling's own interchange, so the import path used to take it for interchange, ignore every
 * `node` line as an unknown type, and report success with nothing in it.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { installIndexedDB, installBrowser, send } from '../testing/harness.js'

const EXPORT = readFileSync(fileURLToPath(new URL('../../fixtures/openbrowsertabs/export.fixture.jsonl', import.meta.url)), 'utf8')

const idb = installIndexedDB()
installBrowser({ tabUrl: 'about:blank', grantedOrigins: [] })
const store = await import('../store.js')
await import('../sw.js')
const { looksLikeInterchange, looksLikeObtExport } = await import('../strategies/file-import.js')

async function fresh() {
  await globalThis.browser.storage.local.clear()
  try { await store.clearAll() } catch { /* first run */ }
  store.closeDb?.()
  idb.reset()
}

test('an openbrowsertabs export is routed to its connector, not read as empty interchange', async () => {
  await fresh()
  assert.equal(looksLikeObtExport(EXPORT), true)
  assert.equal(looksLikeInterchange(EXPORT), false)

  const res = await send('importFile', { text: EXPORT, name: 'export.jsonl' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.kind, 'saved-page')
  assert.equal(res.connector, 'openbrowsertabs')
  assert.equal(res.items.length, 11)

  const { items } = await send('items', { source: 'openbrowsertabs' })
  assert.equal(items.length, 11)
})

test('[vision:core-cross-source-same-node] links into collected sites take the owning connector\'s identity', async () => {
  await fresh()
  await send('importFile', { text: EXPORT, name: 'export.jsonl' })
  const { items } = await send('items', { source: 'openbrowsertabs' })
  const urls = new Set(items.map((i) => i.canonicalUrl))
  assert.ok(urls.has('https://youtube.com/watch?v=vidAAAAAAAA'), 'youtu.be share → Watch Later identity')
  assert.ok(urls.has('https://youtube.com/watch?v=vidDDDDDDDD'), '/shorts/ → Watch Later identity')
  assert.ok(urls.has('https://makerworld.com/models/9000001'), 'locale and slug dropped, MakerWorld identity')
  assert.ok(urls.has('https://www.kleinanzeigen.de/s-anzeige/1000000001'), 'any slug → the ad')
})

test('[vision:obt-reaction-and-note] the human\'s answers arrive in the user zone, and survive a re-import', async () => {
  await fresh()
  await send('importFile', { text: EXPORT, name: 'export.jsonl' })
  let { items } = await send('items', { source: 'openbrowsertabs' })
  const vise = items.find((i) => i.canonicalUrl === 'https://youtube.com/watch?v=vidAAAAAAAA')
  assert.deepEqual(vise.user, { reaction: 'build', note: 'für die Werkbank' })

  // The human adds their own key in Stashling; the next import must merge, never wipe it.
  const { mergeItems } = await import('../vendor/core/index.js')
  await store.upsertItems([{ ...vise, user: { ...vise.user, starred: true } }], { mergeItems, writer: 'user' })
  await send('importFile', { text: EXPORT, name: 'export.jsonl' })
  ;({ items } = await send('items', { source: 'openbrowsertabs' }))
  const again = items.find((i) => i.id === vise.id)
  assert.deepEqual(again.user, { reaction: 'build', note: 'für die Werkbank', starred: true })
  assert.equal(items.length, 11, 'a re-import is not a duplicate')
})
