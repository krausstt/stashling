/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The unpacked extension loads in Chrome without an entry on chrome://extensions' error list, and
 * the Firefox manifest derived from it differs in the background key and nothing else.
 *
 * Both failures this exists for were found by the owner pressing "Load unpacked", not by CI: a
 * top-level `_testing/` folder ("Filenames starting with "_" are reserved for use by the
 * system") and `background.scripts` beside `service_worker` ("'background.scripts' requires
 * manifest version of 2 or lower").
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'

import {
  EXT, CHROME_MV2_ONLY_KEYS, chromeRejectedKeys, firefoxManifest, readManifest, reservedTopLevel,
} from '../../scripts/package-extension.mjs'

const manifest = readManifest()

test('no top-level entry of extension/ starts with "_" — Chrome reserves those [vision:ext-loads-in-chrome]', () => {
  assert.deepEqual(reservedTopLevel(readdirSync(EXT)), [])
})

test('the reserved-name rule matches Chrome: top level only, _locales and friends allowed [vision:ext-loads-in-chrome]', () => {
  assert.deepEqual(reservedTopLevel(['_testing', '_locales', '_platform_specific', '__MACOSX', 'vendor', 'a_b']),
    ['_testing'])
  assert.deepEqual(reservedTopLevel(['_metadata']), ['_metadata'],
    'Chrome writes _metadata itself; a committed one would be flagged on load')
})

test('manifest.json carries no key Chrome treats as MV2-only [vision:ext-loads-in-chrome]', () => {
  assert.equal(manifest.manifest_version, 3)
  assert.deepEqual(chromeRejectedKeys(manifest), [])
  assert.equal(typeof manifest.background?.service_worker, 'string')
})

test('chromeRejectedKeys finds every MV2-only key, nested or not, and ignores MV2 manifests [vision:ext-loads-in-chrome]', () => {
  const bad = { manifest_version: 3, background: { service_worker: 'sw.js', scripts: ['sw.js'], persistent: false, page: 'b.html' },
    browser_action: {}, page_action: {} }
  assert.deepEqual(chromeRejectedKeys(bad).sort(), [...CHROME_MV2_ONLY_KEYS].sort())
  assert.deepEqual(chromeRejectedKeys({ ...bad, manifest_version: 2 }), [])
})

test('the Firefox manifest differs only in the background key, which becomes an event page [vision:ext-loads-in-chrome]', () => {
  const ff = firefoxManifest(manifest)
  const { background: chromeBg, ...chromeRest } = manifest
  const { background: ffBg, ...ffRest } = ff
  assert.deepEqual(ffRest, chromeRest)
  assert.deepEqual(ffBg.scripts, [chromeBg.service_worker])
  assert.equal(ffBg.service_worker, undefined)
  assert.equal(ffBg.type, chromeBg.type)
  assert.ok(ff.browser_specific_settings?.gecko?.id, 'Firefox needs an add-on id for storage and AMO')
  assert.equal(manifest.background.scripts, undefined, 'deriving must not touch the source manifest')
})
