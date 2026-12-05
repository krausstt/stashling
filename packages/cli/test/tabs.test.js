/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stashling tabs`, without a phone: a fake adb and a fake DevTools endpoint stand in for it.
 * Every URL and title is invented (fixtures/openbrowsertabs/*).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { run } from '../src/run.js'
import { EXIT } from '../src/errors.js'
import {
  parseDevices, parseMdnsServices, parseSockets, parseForwardPort, pickDevice, adbCandidates, findAdb,
  deviceLabel, slug, readViaAdb, SETUP_HINT,
} from '../src/tabs-adb.js'
import {
  snapshotFromTargets, snapshotFromFile, judgeComplete, describeRead, tabsBundle, snapshotName, tabKey, TABS_LINEAGE,
} from '../src/tabs-bundle.js'
import { fromJsonl, toJsonl } from '../../core/src/interchange.js'
import { createItem, validateItem } from '../../core/src/item.js'
import { normalize, parseList } from '../../connectors/src/openbrowsertabs.js'

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const fx = (p) => readFileSync(path.join(REPO, 'fixtures', 'openbrowsertabs', p), 'utf8')
const TARGETS = JSON.parse(fx('devtools-json-list.fixture.json'))
const PROC = fx('proc-net-unix.fixture.txt')
const T0 = Date.UTC(2026, 10, 23, 9, 0, 0)
const DEVICE = { id: 'test-phone', label: 'Test Phone' }

function tmp() {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-tabs-'))
  test.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const page = (n, host = 'site.example.test') => ({ type: 'page', id: `T${n}`, title: `Synthetic page ${n}`, url: `https://${host}/p/${n}`, webSocketDebuggerUrl: `ws://x/${n}` })
const pages = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => page(from + i))
const snap = (targets, at, extra = {}) => ({ ...snapshotFromTargets(targets, { device: DEVICE, browser: null, capturedAt: at }), ...extra })

// ── adb output ──────────────────────────────────────────────────────────────────────────────

test('DevTools sockets come from /proc/net/unix: Chrome first, WebViews ignored, each once', () => {
  assert.deepEqual(parseSockets(PROC), ['chrome_devtools_remote', 'com.example.browser_devtools_remote', 'chrome_devtools_remote_23456'])
  assert.deepEqual(parseSockets(''), [])
})

test('adb forward tcp:0 prints the port it chose', () => {
  assert.equal(parseForwardPort('45678\n'), 45678)
  assert.equal(parseForwardPort('* daemon started successfully\n45678\r\n'), 45678)
  assert.equal(parseForwardPort('error: device offline'), null)
  assert.equal(parseForwardPort('99999'), null)
})

test('devices -l: none, unauthorized, offline and several each get their own answer', () => {
  const none = parseDevices('* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n\n')
  assert.deepEqual(none, [])
  assert.throws(() => pickDevice(none), (e) => e.exitCode === 2 && /no Android device/.test(e.message) && e.hint === SETUP_HINT)
  assert.match(SETUP_HINT, /Developer options[\s\S]*USB debugging[\s\S]*Wireless debugging[\s\S]*Allow debugging[\s\S]*Open Chrome/)

  const unauth = parseDevices('List of devices attached\nEX0000000001           unauthorized usb:1-1 transport_id:4\n')
  assert.throws(() => pickDevice(unauth), /not allowed this computer yet \(unauthorized\)/)
  assert.throws(() => pickDevice(parseDevices('List of devices attached\nEX0000000001 offline\n')), /offline/)

  const two = parseDevices('List of devices attached\nEX0000000001  device usb:1-1 product:ex model:EX_1 device:ex transport_id:1\n'
    + '192.0.2.7:41234 device product:ey model:EY_2 device:ey transport_id:2\n')
  assert.equal(two[0].model, 'EX_1')
  assert.throws(() => pickDevice(two), (e) => /several/.test(e.message) && /EX0000000001/.test(e.hint) && /192\.0\.2\.7:41234/.test(e.hint))
  assert.equal(pickDevice(two, '192.0.2.7:41234').model, 'EY_2')
  assert.throws(() => pickDevice(two, 'nope'), /no adb device with serial nope/)
  // One ready beside an unauthorized one: the ready one.
  assert.equal(pickDevice([...unauth, two[0]]).serial, 'EX0000000001')
})

test('mDNS lists the Wireless-debugging connect service, not the pairing one', () => {
  const out = 'List of discovered mdns services\nadb-EX0000000001-AbCdEf\t_adb-tls-pairing._tcp\t192.0.2.7:37001\n'
    + 'adb-EX0000000001-AbCdEf\t_adb-tls-connect._tcp.\t192.0.2.7:41234\n'
  assert.deepEqual(parseMdnsServices(out), [{ name: 'adb-EX0000000001-AbCdEf', type: '_adb-tls-connect._tcp', address: '192.0.2.7:41234' }])
})

test('adb is looked for in the documented order, and on PATH by name', () => {
  assert.deepEqual(adbCandidates({ flag: 'D:\\tools\\adb.exe' }), ['D:\\tools\\adb.exe'])
  const win = adbCandidates({ env: { STASHLING_ADB: 'E:\\adb.exe', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, platform: 'win32', home: 'C:\\Users\\x' })
  assert.equal(win[0], 'E:\\adb.exe')
  assert.equal(win[1], 'adb')
  assert.ok(win.indexOf('C:\\Android\\platform-tools\\adb.exe') < win.indexOf(path.join('C:\\Users\\x\\AppData\\Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe')))
  assert.ok(adbCandidates({ env: {}, platform: 'linux', home: '/home/x' }).some((c) => /Android[\\/]Sdk[\\/]platform-tools[\\/]adb$/.test(c)))

  const onPath = path.join('/opt/pt', 'adb')
  assert.equal(findAdb({ env: { PATH: '/usr/bin:/opt/pt' }, platform: 'linux', exists: (p) => p === onPath, home: '/h' }), onPath)
  assert.throws(() => findAdb({ env: { PATH: '' }, platform: 'linux', exists: () => false, home: '/h' }), (e) => e.exitCode === 2 && /cannot find adb/.test(e.message))
  assert.throws(() => findAdb({ flag: '/nope/adb', exists: () => false }), /adb not found at \/nope\/adb/)
})

test('the device is named by people, its id is a slug of that, and the serial is never kept', () => {
  assert.equal(deviceLabel({ manufacturer: 'Example', model: 'EX_1', marketname: '' }), 'Example EX 1')
  assert.equal(deviceLabel({ manufacturer: 'Example', model: 'EX_1', marketname: 'Phone (9)' }), 'Example Phone (9)')
  assert.equal(deviceLabel({ manufacturer: 'Example', marketname: 'Example Phone (9)' }), 'Example Phone (9)')
  assert.equal(deviceLabel({ manufacturer: 'Example' }, '  Example Phone 2 '), 'Example Phone 2')
  assert.equal(slug('Example Phone 2'), 'example-phone-2')
  assert.equal(slug('Example Phone (9)'), 'example-phone-9')
  assert.equal(slug('Ünïcode Tablet!'), 'unicode-tablet')
  assert.equal(slug(''), 'android-device')
})

// ── a fake phone ────────────────────────────────────────────────────────────────────────────

function fakePhone({ targets = TARGETS, devices = 'List of devices attached\nEX0000000001 device usb:1-1 model:EX_1 transport_id:1\n', mdns = '', connect = null } = {}) {
  const calls = []
  const state = { targets, devices }
  const runAdb = async (args) => {
    calls.push(args.join(' '))
    const a = args.join(' ')
    if (a === 'devices -l') return { code: 0, stdout: state.devices, stderr: '' }
    if (a === 'mdns services') return { code: 0, stdout: mdns, stderr: '' }
    if (a.startsWith('connect ')) {
      if (connect) state.devices = connect
      return { code: 0, stdout: `connected to ${args[1]}\n`, stderr: '' }
    }
    const serial = args[1]
    const rest = args.slice(2).join(' ')
    if (rest === 'shell getprop ro.product.manufacturer') return { code: 0, stdout: 'Example\n', stderr: '' }
    if (rest === 'shell getprop ro.product.model') return { code: 0, stdout: 'EX_1\n', stderr: '' }
    if (rest === 'shell getprop ro.product.marketname') return { code: 0, stdout: '\n', stderr: '' }
    if (rest === 'shell cat /proc/net/unix') return { code: 0, stdout: PROC, stderr: '' }
    if (rest === 'forward tcp:0 localabstract:chrome_devtools_remote') return { code: 0, stdout: '45678\n', stderr: '' }
    if (rest === 'forward --remove tcp:45678') return { code: 0, stdout: '', stderr: '' }
    return { code: 1, stdout: '', stderr: `fake adb: unexpected ${serial} ${rest}` }
  }
  const requests = []
  const fetchImpl = async (url) => {
    requests.push(url)
    if (url === 'http://127.0.0.1:45678/json/version') {
      return new Response(JSON.stringify({ Browser: 'Chrome/999.0.0.0', 'Android-Package': 'com.android.chrome', 'Protocol-Version': '1.3' }), { headers: { 'content-type': 'application/json' } })
    }
    if (url === 'http://127.0.0.1:45678/json/list') return new Response(JSON.stringify(state.targets), { headers: { 'content-type': 'application/json' } })
    return new Response('not here', { status: 404 })
  }
  return { runAdb, fetchImpl, calls, requests, state }
}

test('the read is two GETs on the forwarded socket, and the forward is removed again', async () => {
  const phone = fakePhone()
  const r = await readViaAdb({ runAdb: phone.runAdb, fetchImpl: phone.fetchImpl })
  assert.deepEqual(phone.requests, ['http://127.0.0.1:45678/json/version', 'http://127.0.0.1:45678/json/list'], 'read-only: no websocket, no /json/activate or /json/close')
  assert.ok(phone.calls.includes('-s EX0000000001 forward --remove tcp:45678'))
  assert.deepEqual(r.browser, { package: 'com.android.chrome', product: 'Chrome/999.0.0.0', socket: 'chrome_devtools_remote' })
  assert.deepEqual(r.props, { manufacturer: 'Example', model: 'EX_1', marketname: '' })
  assert.equal(r.targets.length, TARGETS.length)
  assert.equal(r.wireless, null)
})

test('the forward is removed even when Chrome does not answer', async () => {
  const phone = fakePhone()
  const broken = async () => new Response('no', { status: 500 })
  await assert.rejects(readViaAdb({ runAdb: phone.runAdb, fetchImpl: broken }), (e) => e.exitCode === 2 && /did not answer/.test(e.message))
  assert.ok(phone.calls.includes('-s EX0000000001 forward --remove tcp:45678'))
})

test('with nothing on USB, a phone paired for Wireless debugging is found by mDNS and connected', async () => {
  const logs = []
  const phone = fakePhone({
    devices: 'List of devices attached\n\n',
    mdns: 'List of discovered mdns services\nadb-EX0000000001-AbCdEf\t_adb-tls-connect._tcp\t192.0.2.7:41234\n',
    connect: 'List of devices attached\n192.0.2.7:41234 device product:ex model:EX_1 transport_id:9\n',
  })
  const r = await readViaAdb({ runAdb: phone.runAdb, fetchImpl: phone.fetchImpl, log: (s) => logs.push(s) })
  assert.ok(phone.calls.includes('connect 192.0.2.7:41234'))
  assert.equal(r.wireless, '192.0.2.7:41234')
  assert.match(logs.join('\n'), /Wireless debugging.*mDNS/)
})

// ── snapshots ───────────────────────────────────────────────────────────────────────────────

test('a /json/list becomes a snapshot: tabs only, in order, titled, nothing about the serial', () => {
  const s = snapshotFromTargets(TARGETS, { device: { ...DEVICE, manufacturer: 'Example', model: 'EX_1' }, browser: { package: 'com.android.chrome', product: 'Chrome/9', socket: 'chrome_devtools_remote' }, capturedAt: T0 })
  assert.equal(s.type, 'stashling-tabs-snapshot')
  assert.equal(s.version, 1)
  assert.equal(s.via, 'adb')
  assert.equal(s.tabs.length, 9)
  assert.deepEqual(Object.keys(s.tabs[0]), ['position', 'title', 'url', 'favicon'])
  assert.equal(s.tabs.find((t) => t.url.includes('setup-wizard')).title, 'setup wizard')
  assert.doesNotMatch(JSON.stringify(s), /EX0000000001|chrome:\/\/|about:blank|content:\/\/|service_worker|ads\.example/)
  assert.equal(snapshotName(T0), '2026-11-23T09-00-00Z.json')
})

test('a shared text list is a snapshot too, with titles from the URL and duplicates kept', () => {
  const text = 'Meine Tabs:\nhttps://news.example.test/a?utm_source=x\nhttps://recipes.example.test/apfel-zimt-kuchen,\nhttps://news.example.test/a\nftp://not.a.tab.example.test/'
  const s = snapshotFromFile(text, { device: { id: 'test-tablet', label: 'Test Tablet' }, capturedAt: T0 })
  assert.equal(s.via, 'file')
  assert.equal(s.browser, null)
  assert.deepEqual(s.tabs.map((t) => t.title), ['a', 'apfel zimt kuchen', 'a'])
  assert.equal(describeRead({ ...s, complete: true }, []).duplicates, 1)
  // A saved /json/list goes through the same filter as a live one.
  assert.equal(snapshotFromFile(JSON.stringify(TARGETS), { device: DEVICE, capturedAt: T0 }).tabs.length, 9)
})

test('a read that shrinks by more than a fifth against the last COMPLETE one is incomplete', () => {
  const full = snap(pages(1, 30), T0)
  const partial = snap(pages(1, 10), T0 + 1000)
  assert.equal(judgeComplete(full, []).complete, true, 'the first read is believed')
  const j = judgeComplete(partial, [full])
  assert.equal(j.complete, false)
  assert.match(j.why, /only 10 distinct tabs .* had 30/)
  assert.equal(judgeComplete(snap(pages(1, 24), T0 + 1000), [full]).complete, true, 'exactly a fifth less is believed')
  // The baseline is the last COMPLETE read, so a second partial read does not pass for normal.
  assert.equal(judgeComplete(snap(pages(1, 10), T0 + 2000), [full, { ...partial, complete: false }]).complete, false)
  assert.equal(judgeComplete(partial, [full], { acceptDrop: true }).complete, true, '--accept-drop: the owner really closed them')
  assert.equal(judgeComplete(snap(pages(1, 3), T0 + 1000), [snap(pages(1, 15), T0)]).complete, true, 'a small list may really be emptied')
})

// ── closure ─────────────────────────────────────────────────────────────────────────────────

const X = page(1); const Y = page(2); const Z = page(3); const W = page(4)
const itemFor = (bundle, p) => bundle.items.find((i) => i.sourceId === tabKey(p.url))

test('a tab missing from the latest COMPLETE snapshot is closed; an incomplete one closes nothing', () => {
  const s1 = snap([X, Y, Z], T0)
  const s2 = snap([X, Y], T0 + 1000)
  let b = tabsBundle({ snapshotsByDevice: { 'test-phone': [s1, s2] } })
  assert.deepEqual(itemFor(b, Z).membership, { state: 'unlisted', checkedAt: T0 + 1000 })
  assert.equal(itemFor(b, Z).ext.closedAt, T0 + 1000)
  assert.deepEqual(itemFor(b, Z).ext.openOn, [])
  assert.equal(itemFor(b, X).membership.state, 'listed')
  assert.equal(itemFor(b, X).ext.closedAt, null)
  assert.deepEqual(b.stats, { ...b.stats, items: 3, open: 2, closed: 1 })

  // An incomplete read lacking Y proves nothing about Y.
  const s3 = snap([X], T0 + 2000, { complete: false })
  b = tabsBundle({ snapshotsByDevice: { 'test-phone': [s1, s2, s3] } })
  assert.deepEqual(itemFor(b, Y).membership, { state: 'listed', checkedAt: T0 + 1000 })
  assert.equal(itemFor(b, Y).ext.closedAt, null)
  assert.deepEqual(itemFor(b, Y).ext.openOn, [], 'not open now - but not closed either')
  assert.equal(itemFor(b, Z).membership.state, 'unlisted', 'an earlier complete closure stands')

  // Seen only AFTER the last complete read, then missing from an incomplete one: not closed.
  const s4 = snap([X, W], T0 + 3000, { complete: false })
  const s5 = snap([X], T0 + 4000, { complete: false })
  b = tabsBundle({ snapshotsByDevice: { 'test-phone': [s1, s2, s4, s5] } })
  assert.equal(itemFor(b, W).membership.state, 'listed')
})

test('a tab closed on one device but open on another stays open', () => {
  const a1 = snap([X, Z], T0)
  const a2 = snap([X], T0 + 1000)
  const b1 = { ...snapshotFromTargets([Z], { device: { id: 'test-tablet', label: 'Test Tablet' }, browser: null, capturedAt: T0 + 500 }) }
  const b = tabsBundle({ snapshotsByDevice: { 'test-phone': [a1, a2], 'test-tablet': [b1] } })
  const z = itemFor(b, Z)
  assert.equal(z.membership.state, 'listed')
  assert.deepEqual(z.ext.openOn, [{ device: 'test-tablet', label: 'Test Tablet', position: 1, seenAt: T0 + 500 }])
  assert.deepEqual(z.lists.sort(), ['tabs:test-phone', 'tabs:test-tablet'])
  assert.equal(z.ext.tabsFirstSeenAt, T0)
  assert.equal(z.sightings, 2)
})

// ── the bundle ──────────────────────────────────────────────────────────────────────────────

test('the bundle: valid items, the full ext every time, derived and fetched thumbnails', () => {
  const s1 = snap(TARGETS, T0)
  const enrich = { pages: { 'https://shop.example.test/p/akku-schrauber-x1': { status: 'ok', fetchedAt: T0, httpStatus: 200, title: 'Akku-Schrauber X1', image: 'https://img.example.test/p/x1-front.webp', price: { amount: 89.9, currency: 'EUR' }, thumbFrom: 'internal, not shown' } } }
  const b = tabsBundle({ snapshotsByDevice: { 'test-phone': [s1] }, enrich, now: T0 + 5 })
  assert.equal(b.items.length, 8)
  for (const it of b.items) {
    assert.deepEqual(validateItem(it), [], it.id)
    assert.equal(it.source, 'openbrowsertabs')
    assert.deepEqual(Object.keys(it.ext), ['host', 'openOn', 'tabsFirstSeenAt', 'tabsLastSeenAt', 'closedAt', 'favicon', 'page'])
    assert.equal(Object.keys(it.user).length, 0)
  }
  const yt = b.items.find((i) => i.canonicalUrl === 'https://youtube.com/watch?v=vidAAAAAAAA')
  assert.deepEqual(yt.thumb, { url: 'https://i.ytimg.com/vi/vidAAAAAAAA/mqdefault.jpg', derived: true })
  const shop = b.items.find((i) => i.canonicalUrl === 'https://shop.example.test/p/akku-schrauber-x1')
  assert.deepEqual(shop.thumb, { url: 'https://img.example.test/p/x1-front.webp', derived: false })
  assert.equal(shop.ext.page.price.amount, 89.9)
  assert.equal(shop.ext.page.description, null, 'absent stays null')
  assert.equal('thumbFrom' in shop.ext.page, false, 'cache bookkeeping stays in the cache')
  const mw = b.items.find((i) => i.url.includes('makerworld'))
  assert.equal(mw.canonicalUrl, 'https://makerworld.com/models/9000001', 'a link into a collected site takes that site\'s identity')
  assert.equal(b.items.find((i) => i.url.includes('filament-storage')).order['tabs:test-phone'], 1, 'a page open twice keeps its first position')
  assert.deepEqual(b.meta, { exportedAt: T0 + 5, generation: 1, lineage: TABS_LINEAGE })
  // Round-trips through the interchange format untouched.
  const back = fromJsonl(toJsonl({ items: b.items, meta: b.meta }))
  assert.deepEqual(back.items, b.items)
})

// ── the command ─────────────────────────────────────────────────────────────────────────────

function cli(deps) {
  return async (...argv) => {
    const out = []; const err = []
    const code = await run(argv, { out: (s) => out.push(s), err: (s) => err.push(s), isTTY: false, env: {}, tabsDeps: deps })
    return { code, stdout: out.join(''), stderr: err.join('') }
  }
}

function clock(t = T0) {
  const c = { t, now: () => c.t, sleep: async (ms) => { c.t += ms } }
  return c
}

test('usage: --dir is required, never inside the repository; --file needs a device name', async () => {
  const c = cli({})
  assert.equal((await c('tabs')).code, EXIT.USAGE)
  const inRepo = await c('tabs', '--dir', path.join(REPO, 'my-tabs'))
  assert.equal(inRepo.code, EXIT.USAGE)
  assert.match(inRepo.stderr, /inside the Stashling repository/)
  assert.equal((await c('tabs', '--dir', tmp(), '--file', 'x.txt')).code, EXIT.USAGE)
  assert.match((await c('tabs', '--dir', tmp(), '--thumbs', tmp())).stderr, /part of --enrich/)
  assert.match((await c('tabs', '--dir', tmp(), '--no-read')).stderr, /no snapshots/)
})

test('a run writes a snapshot and the bundle; the next run reports new and closed tabs', async () => {
  const dir = tmp()
  const phone = fakePhone()
  const t = clock()
  const c = cli({ runAdb: phone.runAdb, fetchImpl: phone.fetchImpl, now: t.now, sleep: t.sleep })

  const first = await c('tabs', '--dir', dir, '--device-name', 'Test Phone')
  assert.equal(first.code, EXIT.OK, first.stderr)
  assert.match(first.stdout, /Test Phone \(test-phone\) - Chrome\/999\.0\.0\.0, com\.android\.chrome via chrome_devtools_remote/)
  assert.match(first.stdout, /other DevTools sockets on the phone: com\.example\.browser_devtools_remote, chrome_devtools_remote_23456/)
  assert.match(first.stdout, /9 tabs read: 8 distinct, 1 duplicate/)
  assert.match(first.stdout, /first snapshot of this device/)
  assert.match(first.stdout, /news\.example\.test\s+2/)
  assert.match(first.stdout, /--into <store\.jsonl>/)
  const snaps = readdirSync(path.join(dir, 'snapshots', 'test-phone'))
  assert.deepEqual(snaps, ['2026-11-23T09-00-00Z.json'])
  const saved = JSON.parse(readFileSync(path.join(dir, 'snapshots', 'test-phone', snaps[0]), 'utf8'))
  assert.deepEqual(saved.device, { id: 'test-phone', label: 'Test Phone', manufacturer: 'Example', model: 'EX_1' })
  assert.doesNotMatch(JSON.stringify(saved), /EX0000000001/, 'the adb serial is never stored')

  // Two tabs closed on the phone, one opened.
  phone.state.targets = [...TARGETS.filter((x) => !/apfel|setup-wizard/.test(x.url)), page(42)]
  t.t += 3_600_000
  const second = await c('tabs', '--dir', dir, '--device-name', 'Test Phone', '--json')
  assert.equal(second.code, EXIT.OK, second.stderr)
  const r = JSON.parse(second.stdout)
  assert.equal(r.read.new, 1)
  assert.equal(r.read.closed, 2)
  assert.equal(r.read.complete, true)
  assert.deepEqual(r.bundle.devices.map((d) => d.snapshots), [2])
  const bundle = fromJsonl(readFileSync(path.join(dir, 'tabs-latest.jsonl'), 'utf8'))
  assert.equal(bundle.meta.lineage, TABS_LINEAGE)
  const closed = bundle.items.filter((i) => i.membership.state === 'unlisted')
  assert.deepEqual(closed.map((i) => i.title).sort(), ['apfel zimt kuchen', 'setup wizard'])
  assert.ok(closed.every((i) => i.ext.closedAt === T0 + 3_600_000))
})

test('--file reads a shared text list for a named device', async () => {
  const dir = tmp()
  const file = path.join(tmp(), 'shared.txt')
  writeFileSync(file, 'https://news.example.test/a\nhttps://recipes.example.test/apfel-zimt-kuchen\n')
  const c = cli({ now: clock().now })
  const r = await c('tabs', '--dir', dir, '--file', file, '--device-name', 'Test Tablet', '--json')
  assert.equal(r.code, EXIT.OK, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.read.device.id, 'test-tablet')
  assert.equal(out.read.via, 'file')
  assert.ok(existsSync(path.join(dir, 'snapshots', 'test-tablet')))
})

test('--into merges like `stashling import`: the user zone survives, firstSeenAt keeps the earlier time', async () => {
  const dir = tmp()
  const store = path.join(tmp(), 'store.jsonl')
  // The owner already kept this link (openbrowsertabs export), with a note, before the tab was seen.
  const [raw] = parseList('https://recipes.example.test/apfel-zimt-kuchen')
  const kept = { ...createItem(normalize(raw, { list: 'saved', capturedAt: T0 - 86_400_000 })), user: { note: 'für Sonntag', stars: 5 } }
  const other = createItem({ source: 'youtube', sourceId: 'vidZZZZZZZZ', kind: 'video', url: 'https://www.youtube.com/watch?v=vidZZZZZZZZ', title: 'untouched', user: { liked: true } })
  writeFileSync(store, toJsonl({ items: [kept, other], meta: { generation: 4, lineage: 'store:test' } }))

  const phone = fakePhone()
  const t = clock()
  const c = cli({ runAdb: phone.runAdb, fetchImpl: phone.fetchImpl, now: t.now, sleep: t.sleep })
  const r = await c('tabs', '--dir', dir, '--device-name', 'Test Phone', '--into', store)
  assert.equal(r.code, EXIT.OK, r.stderr)
  assert.match(r.stdout, /store: .* 7 added, 1 merged, 1 untouched \(generation 5\)/)

  let s = fromJsonl(readFileSync(store, 'utf8'))
  assert.equal(s.meta.lineage, 'store:test', 'the store keeps its own lineage')
  let item = s.items.find((i) => i.id === kept.id)
  assert.deepEqual(item.user, { note: 'für Sonntag', stars: 5 })
  assert.equal(item.times.firstSeenAt, T0 - 86_400_000, 'the earlier sighting wins')
  assert.deepEqual(item.lists, ['saved', 'tabs:test-phone'])
  assert.equal(item.ext.openOn[0].device, 'test-phone')
  assert.deepEqual(s.items.find((i) => i.id === other.id).user, { liked: true })

  // The tab is closed on the phone; the next merge marks it unlisted (newer membership wins)...
  phone.state.targets = TARGETS.filter((x) => !/apfel/.test(x.url))
  t.t += 60_000
  assert.equal((await c('tabs', '--dir', dir, '--device-name', 'Test Phone', '--into', store)).code, EXIT.OK)
  s = fromJsonl(readFileSync(store, 'utf8'))
  item = s.items.find((i) => i.id === kept.id)
  assert.deepEqual(item.membership, { state: 'unlisted', checkedAt: T0 + 60_000 })
  assert.equal(item.ext.closedAt, T0 + 60_000)
  // ...while `lists` is a union and still names both lists: membership is what says "closed".
  assert.deepEqual(item.lists, ['saved', 'tabs:test-phone'])
  assert.deepEqual(item.user, { note: 'für Sonntag', stars: 5 })
  assert.equal(s.meta.generation, 6)
})

test('a partial read is kept, imported as sightings, and closes nothing', async () => {
  const dir = tmp()
  const phone = fakePhone({ targets: pages(1, 30) })
  const t = clock()
  const c = cli({ runAdb: phone.runAdb, fetchImpl: phone.fetchImpl, now: t.now, sleep: t.sleep })
  assert.equal((await c('tabs', '--dir', dir)).code, EXIT.OK)
  phone.state.targets = pages(1, 10)
  t.t += 1000
  const r = await c('tabs', '--dir', dir)
  assert.equal(r.code, EXIT.OK)
  assert.match(r.stdout, /INCOMPLETE: only 10 distinct tabs where the last complete read had 30/)
  assert.match(r.stdout, /closed: not judged/)
  const files = readdirSync(path.join(dir, 'snapshots', 'example-ex-1'))
  assert.equal(files.length, 2)
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'snapshots', 'example-ex-1', files[1]), 'utf8')).complete, false)
  const bundle = fromJsonl(readFileSync(path.join(dir, 'tabs-latest.jsonl'), 'utf8'))
  assert.equal(bundle.items.filter((i) => i.membership.state === 'unlisted').length, 0)
})
