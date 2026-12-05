/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The pure parts of the edge-linux driver.
 *
 * What is NOT tested here is the CDP conversation itself, and the guide says so out loud: it
 * needs a real Chrome, a real X display and a real logged-in profile, which is exactly the
 * thing `doctor.sh` exists to exercise on the box. What IS tested is every decision made
 * *before* a socket is opened — because those are the ones that decide whether a sweep that
 * collects 7% of a list is reported as a failure or merged into the store as a success.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  validateConfig, loadConfig, extensionIdFrom, unpackedExtensionId, resolveExtensionId, lockIsStale,
  blockedBy, incompleteness, outdatedBlockedPatterns,
} from '../driver/collect.mjs'
import { readActivePort } from '../driver/cdp.mjs'

const okTarget = { name: 'wl', url: 'https://www.youtube.com/playlist?list=WL', minRows: 20 }
const okConfig = { profileDir: '/var/lib/stashling/chrome-profile', targets: [okTarget] }

test('validateConfig accepts a complete config', () => {
  assert.deepEqual(validateConfig(okConfig), [])
})

test('validateConfig requires a profile directory', () => {
  const problems = validateConfig({ targets: [okTarget] })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /profileDir/)
})

test('validateConfig refuses a target with no row floor [vision:edge-minrows-mandatory]', () => {
  // The whole point. A target without `minRows` cannot distinguish "the list is short today"
  // from "the tab was never visible and we scraped the first screenful", and the second one
  // merges cleanly into the store and looks like success.
  for (const bad of [undefined, 0, -1, 1.5, '20', null]) {
    const problems = validateConfig({ ...okConfig, targets: [{ ...okTarget, minRows: bad }] })
    assert.equal(problems.length, 1, `minRows: ${JSON.stringify(bad)} should be rejected`)
    assert.match(problems[0], /minRows/)
  }
})

test('validateConfig accepts a row floor of exactly 1 [vision:edge-minrows-mandatory]', () => {
  assert.deepEqual(validateConfig({ ...okConfig, targets: [{ ...okTarget, minRows: 1 }] }), [])
})

test('validateConfig refuses a non-https target', () => {
  // The box holds live session cookies for every platform it is logged into. A plain-http
  // target on the same machine is a downgrade waiting for a hostile DNS answer.
  const problems = validateConfig({ ...okConfig, targets: [{ ...okTarget, url: 'http://example.com/x' }] })
  assert.equal(problems.length, 1)
  assert.match(problems[0], /https/)
})

test('validateConfig refuses an empty target list', () => {
  assert.match(validateConfig({ ...okConfig, targets: [] })[0], /non-empty/)
})

test('validateConfig reports every problem at once, not just the first [vision:edge-minrows-mandatory]', () => {
  const problems = validateConfig({ targets: [{ url: 'http://x.test/' }] })
  assert.ok(problems.length >= 4, `expected profileDir + name + https + minRows, got ${problems.length}`)
})

test('extensionIdFrom finds the id from the service-worker target', () => {
  const targets = [
    { type: 'page', url: 'https://www.youtube.com/playlist?list=WL' },
    { type: 'service_worker', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/sw.js' },
  ]
  assert.equal(extensionIdFrom(targets), 'abcdefghijklmnopabcdefghijklmnop')
})

test('extensionIdFrom ignores a different extension running its own service worker', () => {
  // A real profile has more than one extension, and several of them have a service worker.
  // Matching on the path is what keeps this from attaching to a password manager.
  const targets = [
    { type: 'service_worker', url: 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/background.js' },
    { type: 'service_worker', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/sw.js' },
  ]
  assert.equal(extensionIdFrom(targets), 'abcdefghijklmnopabcdefghijklmnop')
})

test('extensionIdFrom does not mistake an extension PAGE for the worker', () => {
  const targets = [
    { type: 'page', url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/ui/collection.html' },
  ]
  assert.equal(extensionIdFrom(targets), null)
})

test('extensionIdFrom returns null when no worker target exists — which includes an asleep worker', () => {
  assert.equal(extensionIdFrom([{ type: 'page', url: 'https://example.com/' }]), null)
  assert.equal(extensionIdFrom([]), null)
})

// ── the extension id, when the worker is asleep ─────────────────────────────────────────────

test('unpackedExtensionId maps SHA-256 hex digits 0-f onto a-p', () => {
  // SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad, a standard
  // published vector. The first 32 hex digits, mapped by hand (0->a … f->p), pin the mapping
  // against something this code did not produce.
  assert.equal(unpackedExtensionId('abc'), 'lkhibglpipabmpokebebeanofnkocccd')
  const id = unpackedExtensionId('/opt/stashling/extension')
  assert.match(id, /^[a-p]{32}$/)
  assert.equal(id, unpackedExtensionId('/opt/stashling/extension'), 'deterministic')
  assert.notEqual(id, unpackedExtensionId('/opt/stashling/extension2'), 'path-specific')
})

test('resolveExtensionId does not need a running worker — that is the bug it fixes [vision:edge-lock-and-id]', () => {
  // Between sweeps the MV3 worker is asleep and has NO DevTools target. The old driver read the
  // id only from that target, so most half-hourly sweeps would have failed "not running".
  const ext = resolveExtensionId([], { extensionDir: '/opt/stashling/extension' })
  assert.equal(ext.id, unpackedExtensionId('/opt/stashling/extension'))
  assert.equal(ext.via, 'path')
  assert.equal(ext.awake, false, 'asleep is reported, not treated as missing')
})

test('resolveExtensionId reports the worker awake when its target is ours', () => {
  const id = unpackedExtensionId('/opt/stashling/extension')
  const ext = resolveExtensionId(
    [{ type: 'service_worker', url: `chrome-extension://${id}/sw.js` }],
    { extensionDir: '/opt/stashling/extension' },
  )
  assert.equal(ext.awake, true)
})

test('resolveExtensionId never adopts ANOTHER extension that happens to have a /sw.js [vision:edge-lock-and-id]', () => {
  // The old heuristic matched any worker ending in /sw.js — a password manager would do.
  const other = 'ponmlkjihgfedcbaponmlkjihgfedcba'
  const ext = resolveExtensionId(
    [{ type: 'service_worker', url: `chrome-extension://${other}/sw.js` }],
    { extensionDir: '/opt/stashling/extension' },
  )
  assert.notEqual(ext.id, other)
  assert.equal(ext.awake, false)
})

test('an explicit extensionId wins over derivation', () => {
  const ext = resolveExtensionId([], { extensionDir: '/x', extensionId: 'abcdefghijklmnopabcdefghijklmnop' })
  assert.equal(ext.id, 'abcdefghijklmnopabcdefghijklmnop')
  assert.equal(ext.via, 'config')
})

test('loadConfig defaults extensionDir to where bootstrap.sh installs the extension', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-'))
  try {
    const file = path.join(dir, 'c.json')
    writeFileSync(file, JSON.stringify(okConfig))
    const cfg = loadConfig(file)
    assert.equal(cfg.extensionDir, '/opt/stashling/extension')
    assert.ok(cfg.staleLockMs > 20 * 60_000, 'must outlast the unit TimeoutStartSec of 20 min')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── the lock that must never outlive its sweep ──────────────────────────────────────────────

const NOW = Date.parse('2026-10-30T12:00:00Z')
const lockText = (pid, ago) => `pid=${pid} started=${new Date(NOW - ago).toISOString()}`

test('a lock held by a live, recent sweep is respected [vision:edge-lock-and-id]', () => {
  const v = lockIsStale(lockText(4242, 60_000), { now: NOW, isAlive: () => true })
  assert.equal(v.stale, false)
})

test('a lock whose process is gone is stale — systemd killed it and finally never ran', () => {
  // The failure this prevents: one hung sweep killed at TimeoutStartSec leaves the lock behind
  // (across reboots, it lives in /var/lib), and every later tick exits 0 "already running".
  const v = lockIsStale(lockText(4242, 60_000), { now: NOW, isAlive: () => false })
  assert.equal(v.stale, true)
  assert.match(v.why, /not running/)
})

test('a lock older than any sweep could run is stale even if the pid is alive', () => {
  // After a reboot the recorded pid may belong to an unrelated process.
  const v = lockIsStale(lockText(1, 3 * 60 * 60_000), { now: NOW, isAlive: () => true })
  assert.equal(v.stale, true)
  assert.match(v.why, /older than/)
})

test('an unparseable lock is stale', () => {
  for (const junk of ['', 'garbage', 'pid=abc started=x', 'pid=12', 'started=2026-01-01T00:00:00Z']) {
    assert.equal(lockIsStale(junk, { now: NOW, isAlive: () => true }).stale, true, `"${junk}"`)
  }
})

test('readActivePort reads the port from the first line', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-'))
  try {
    // Chrome writes the port on line 1 and the browser-target path on line 2.
    writeFileSync(path.join(dir, 'DevToolsActivePort'), '45321\n/devtools/browser/abc-def\n')
    assert.deepEqual(readActivePort(dir), { ok: true, port: 45321, file: path.join(dir, 'DevToolsActivePort') })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readActivePort reports a missing file rather than guessing 9222', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-'))
  try {
    const got = readActivePort(dir)
    assert.equal(got.ok, false)
    assert.equal(got.reason, 'no-port-file')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readActivePort refuses a truncated or garbage port file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-'))
  try {
    for (const junk of ['', '\n', 'not-a-port\n', '0\n', '99999\n', '-1\n']) {
      writeFileSync(path.join(dir, 'DevToolsActivePort'), junk)
      const got = readActivePort(dir)
      assert.equal(got.ok, false, `"${junk.trim()}" should not parse as a port`)
      assert.equal(got.reason, 'unparseable')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('validateConfig: enrich entries need a connector and a sane budget', () => {
  assert.deepEqual(validateConfig({ ...okConfig, enrich: [{ connectorId: 'makerworld' }, { connectorId: 'kleinanzeigen', budget: 10 }] }), [])
  assert.match(validateConfig({ ...okConfig, enrich: {} })[0], /enrich must be an array/)
  assert.match(validateConfig({ ...okConfig, enrich: [{}] })[0], /connectorId is required/)
  assert.match(validateConfig({ ...okConfig, enrich: [{ connectorId: 'x', budget: 0 }] })[0], /positive integer/)
})

/**
 * The example config as bootstrap.sh installs it: its own `sed` line, read out of the script and
 * applied here, so this test and the installer cannot drift apart. sed semantics: without `g`,
 * only the first match on each line is replaced.
 */
function installedExample({ STASH_HOME = '/var/lib/stashling', STASH_OPT = '/opt/stashling' } = {}) {
  const script = readFileSync(new URL('../bootstrap.sh', import.meta.url), 'utf8')
  const expr = /sed -i "([^"]*__PROFILE__[^"]*)"/.exec(script)?.[1]
  assert.ok(expr, 'bootstrap.sh still substitutes the example with one sed -i line')
  const vars = { STASH_HOME, STASH_OPT }
  let lines = readFileSync(new URL('../stashling.example.json', import.meta.url), 'utf8').split('\n')
  for (const cmd of expr.split(';').map((s) => s.trim()).filter(Boolean)) {
    const [, from, to, flags] = /^s#([^#]*)#([^#]*)#(g?)$/.exec(cmd) ?? []
    assert.ok(from, `unparsed sed command: ${cmd}`)
    const value = to.replace(/\$\{(\w+)\}/g, (_, v) => vars[v])
    lines = lines.map((l) => (flags === 'g' ? l.split(from).join(value) : l.replace(from, () => value)))
  }
  return lines.join('\n')
}

test('every install path in the shipped example follows bootstrap.sh\'s STASH_OPT and STASH_HOME', () => {
  // graphDir was once hard-coded to /opt/stashling/graph. With STASH_OPT=/srv/stashling the
  // extension moved and the graph did not, so the graph step failed on every sweep.
  const cfg = JSON.parse(installedExample({ STASH_HOME: '/srv/stash-home', STASH_OPT: '/srv/stashling' }))
  assert.equal(cfg.extensionDir, '/srv/stashling/extension')
  assert.equal(cfg.graphDir, '/srv/stashling/graph')
  for (const [k, v] of Object.entries(cfg)) {
    if (typeof v === 'string' && v.startsWith('/')) {
      assert.match(v, /^\/srv\/(stashling|stash-home)(\/|$)/, `${k} = ${v} ignores the install overrides`)
    }
  }
})

test('the shipped example config validates, and every target still holding a placeholder is OFF [vision:edge-minrows-mandatory]', () => {
  // It once "disabled" its MakerWorld target with an explanatory key nothing read, so the
  // @YOUR-HANDLE URL ran on the very first sweep.
  const text = installedExample()
  assert.doesNotMatch(text, /__[A-Z]+__/, 'bootstrap.sh substitutes every placeholder this file uses')
  const cfg = JSON.parse(text)
  assert.deepEqual(validateConfig(cfg), [])
  for (const t of cfg.targets) {
    if (/YOUR-|DEIN-/.test(t.url)) assert.equal(t.enabled, false, `${t.name} has a placeholder URL and must ship disabled`)
  }
  assert.ok(cfg.targets.some((t) => t.enabled !== false), 'at least one target runs out of the box')
  assert.equal(cfg.targets.find((t) => t.name === 'kleinanzeigen-merkliste').fullSnapshot, true)
})

test('validateConfig: enabled is a real boolean, and a config with nothing enabled is refused', () => {
  assert.match(validateConfig({ ...okConfig, targets: [{ ...okTarget, enabled: 'no' }] })[0], /enabled must be/)
  assert.match(validateConfig({ ...okConfig, targets: [{ ...okTarget, enabled: false }] })[0], /every target is disabled/)
})

test('validateConfig: fullSnapshot is a boolean or absent — "yes" is not a declaration', () => {
  // fullSnapshot is what licenses "this ad left your Merkliste". A truthy string that some
  // reader treats as true and another as false is exactly how that becomes a false tombstone.
  assert.deepEqual(validateConfig({ ...okConfig, targets: [{ ...okTarget, fullSnapshot: true }] }), [])
  assert.match(validateConfig({ ...okConfig, targets: [{ ...okTarget, fullSnapshot: 'yes' }] })[0], /fullSnapshot/)
})

test('a login, consent or challenge wall is needs-human, and an ordinary page is not [vision:edge-needs-human]', () => {
  const { blockedUrlPatterns } = JSON.parse(readFileSync(new URL('../stashling.example.json', import.meta.url), 'utf8'))
  for (const wall of [
    'https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fwww.youtube.com',
    'https://consent.youtube.com/m?continue=https://www.youtube.com/playlist?list=WL',
    'https://www.google.com/sorry/index?continue=x',
    'https://www.kleinanzeigen.de/m-einloggen.html?targetUrl=/m-merkliste.html',
    'https://login.kleinanzeigen.de/u/login',
    'https://makerworld.com/en/sign-in?redirect=/en/@me/likes',
    'https://example.org/challenge?id=1',
    'https://example.org/captcha/verify',
  ]) assert.ok(blockedBy(wall, blockedUrlPatterns), `${wall} must stop the sweep`)
  for (const page of [
    'https://www.kleinanzeigen.de/m-merkliste.html',
    'https://www.youtube.com/playlist?list=WL',
    'https://makerworld.com/en/@someone/likes',
    'https://www.kleinanzeigen.de/s-anzeige/login-tisch-eiche/1234567890-86-1',
    // `\b` treats "-" as a boundary; these saved searches once read as login walls forever.
    'https://www.kleinanzeigen.de/s-10115/login-tisch/k0l3331r20',
    'https://www.kleinanzeigen.de/s-10115/sign-in-schild/k0',
    'https://www.kleinanzeigen.de/s-captcha-buch/k0',
  ]) assert.equal(blockedBy(page, blockedUrlPatterns), null, `${page} is a list, not a wall`)
  // The example config and the driver's built-in defaults are the same list.
  const dir = mkdtempSync(path.join(tmpdir(), 'stash-blocked-'))
  try {
    const file = path.join(dir, 'c.json')
    writeFileSync(file, JSON.stringify(okConfig))
    assert.deepEqual(loadConfig(file).blockedUrlPatterns, blockedUrlPatterns)
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) }
  assert.equal(blockedBy('https://x.test/login', undefined), null, 'no patterns, no verdict')
})

test('doctor can tell a box still carrying the old \\b wall patterns from a current one', () => {
  // bootstrap.sh never rewrites an existing /etc/stashling/stashling.json, and the config's own
  // list replaces the driver's defaults — so the whole-segment fix never reached a box set up
  // before it. These are the two lists earlier example configs shipped.
  const old = [
    'accounts\\.google\\.com', '/sorry/', '/signin\\b', '/sign-?in\\b', '/login\\b', 'einloggen',
    'login\\.kleinanzeigen\\.de', '/challenge\\b', '/captcha\\b',
  ]
  assert.deepEqual(outdatedBlockedPatterns(old), ['/signin\\b', '/sign-?in\\b', '/login\\b', '/challenge\\b', '/captcha\\b'])
  const { blockedUrlPatterns } = JSON.parse(readFileSync(new URL('../stashling.example.json', import.meta.url), 'utf8'))
  assert.deepEqual(outdatedBlockedPatterns(blockedUrlPatterns), [], 'the shipped list is current')
  assert.deepEqual(outdatedBlockedPatterns(undefined), [], 'no list in the config means the driver\'s defaults')
  assert.deepEqual(outdatedBlockedPatterns(['(unclosed']), [], 'a broken regex is not this check\'s verdict')
})

test('a capture is believed only if it settled and BOTH the page and the parser reached the floor [vision:edge-completeness-gates] [vision:gk-capture-never-silent]', () => {
  const full = { settled: true, rowsSeen: 170, items: 170 }
  assert.equal(incompleteness(full, 150), null)
  assert.equal(incompleteness({ ...full, settled: false, stoppedBecause: 'deadline' }, 150).reason, 'not-settled')
  assert.equal(incompleteness({ ...full, rowsSeen: 12, items: 12 }, 150).reason, 'truncated')
  // THE silent failure: the page rendered every row, the parser kept none. That is a markup
  // change, and it must never read as "your Merkliste is empty".
  const empty = incompleteness({ ...full, items: 0 }, 150)
  assert.equal(empty.reason, 'parsed-short')
  assert.match(empty.detail, /rendered 170 rows but the parser kept 0/)
  // A short scroll that ALSO hit the deadline is reported as the deadline: the cause, not the symptom.
  assert.equal(incompleteness({ settled: false, rowsSeen: 3, items: 0 }, 150).reason, 'not-settled')
  // Missing counts are zero for this purpose — an unknown count never passes a floor.
  assert.equal(incompleteness({ settled: true }, 1).reason, 'truncated')
})