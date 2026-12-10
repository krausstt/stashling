/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Copies the extension into a per-browser folder with nothing test-only in it.
 *
 *   node scripts/package-extension.mjs        # writes dist/chrome/ and dist/firefox/
 *
 * Development needs none of this: `extension/` itself loads unpacked in Chrome as it is. The
 * script exists for the two things one manifest cannot do.
 *
 * 1. Chrome and Firefox disagree on the MV3 background key. Chrome runs `background.service_worker`
 *    and, since Chrome 121, ignores `background.scripts` in MV3 — but still lists it on
 *    chrome://extensions as "'background.scripts' requires manifest version of 2 or lower"
 *    (`max_manifest_version: 2` in extensions/common/api/_manifest_features.json). Firefox has no
 *    extension service worker (bug 1573659) and needs `background.scripts`. So `manifest.json` is
 *    the Chrome form and stays the ONE source; the Firefox form is derived from it here, never
 *    hand-maintained, so the two cannot drift.
 * 2. `test/` and `testing/` are test-only. They are harmless when `extension/` is loaded directly
 *    (nothing imports them), but a copy someone is given should not carry them.
 *
 * The pure parts are exported for scripts/check-extension.mjs and extension/test/manifest.test.js.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
export const EXT = path.join(ROOT, 'extension')
const DIST = path.join(ROOT, 'dist')

/**
 * Manifest keys whose Chromium feature has `max_manifest_version: 2`
 * (extensions/common/api/_manifest_features.json; chrome/common/extensions/api has none). In an
 * MV3 manifest Chrome drops each one and shows an error entry for it on chrome://extensions.
 */
export const CHROME_MV2_ONLY_KEYS = Object.freeze([
  'background.page', 'background.persistent', 'background.scripts', 'browser_action', 'page_action',
])

/**
 * Chrome reserves top-level names starting with "_" (file_util.cc CheckForIllegalFilenames: a
 * NON-recursive scan of the extension root). These are the exceptions it allows; `_metadata` is
 * not one of them, but Chrome writes it itself into store-installed copies.
 */
export const CHROME_ALLOWED_UNDERSCORE = Object.freeze(['_locales', '_platform_specific', '__MACOSX'])

/** Test-only top-level entries left out of every packaged copy. */
export const TEST_ONLY = Object.freeze(['test', 'testing'])

const has = (obj, dotted) => {
  let cur = obj
  for (const part of dotted.split('.')) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return false
    cur = cur[part]
  }
  return true
}

/** The MV2-only keys present in a manifest, as dotted paths. */
export function chromeRejectedKeys(manifest) {
  return manifest?.manifest_version === 3 ? CHROME_MV2_ONLY_KEYS.filter((k) => has(manifest, k)) : []
}

/** Top-level entry names Chrome would refuse as reserved. */
export function reservedTopLevel(names) {
  return names.filter((n) => n.startsWith('_') && !CHROME_ALLOWED_UNDERSCORE.includes(n))
}

/**
 * The Firefox manifest: the Chrome one with the background declared as an event page.
 * `service_worker` is dropped rather than kept beside `scripts` — Firefox would only ignore it.
 */
export function firefoxManifest(chrome) {
  const bg = chrome.background ?? {}
  if (!bg.service_worker) throw new Error('manifest.json has no background.service_worker to derive from')
  const { service_worker: sw, ...rest } = bg
  return { ...chrome, background: { ...rest, scripts: [sw] } }
}

export function readManifest(dir = EXT) {
  return JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
}

function copyShipped(target) {
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(EXT)) {
    if (TEST_ONLY.includes(name)) continue
    cpSync(path.join(EXT, name), path.join(target, name), {
      recursive: true,
      filter: (src) => !/\.test\.m?js$/.test(src),
    })
  }
}

function main() {
  const manifest = readManifest()
  const reserved = reservedTopLevel(readdirSync(EXT))
  const rejected = chromeRejectedKeys(manifest)
  if (reserved.length || rejected.length) {
    console.error(`package-extension: refusing — reserved names [${reserved.join(', ')}], `
      + `MV2-only keys [${rejected.join(', ')}]`)
    process.exit(1)
  }
  const chrome = path.join(DIST, 'chrome')
  const firefox = path.join(DIST, 'firefox')
  copyShipped(chrome)
  copyShipped(firefox)
  writeFileSync(path.join(firefox, 'manifest.json'), `${JSON.stringify(firefoxManifest(manifest), null, 2)}\n`)
  for (const dir of [chrome, firefox]) {
    if (!existsSync(path.join(dir, 'manifest.json'))) throw new Error(`no manifest in ${dir}`)
  }
  process.stdout.write(`package-extension: wrote ${path.relative(ROOT, chrome)}/ (Chrome: Load unpacked) `
    + `and ${path.relative(ROOT, firefox)}/ (Firefox: about:debugging → Load Temporary Add-on → manifest.json)\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main()
