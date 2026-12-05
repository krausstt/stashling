/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reading the open tabs of Chrome on an Android phone, over adb. READ-ONLY by construction.
 *
 * Chrome on Android serves the DevTools HTTP endpoints on an abstract unix socket on the phone
 * (`@chrome_devtools_remote`) whenever USB or Wireless debugging is on. adb forwards a local TCP
 * port to it, and two plain GETs answer everything this needs:
 *
 *   /json/version   which browser (product, Android package)
 *   /json/list      every target, tabs included, in the browser's order
 *
 * That is all. No websocket is ever opened, no tab is activated, attached to or closed — the
 * DevTools protocol could do all of that, which is exactly why this file never speaks it. The
 * forward is removed again in a `finally`.
 *
 * Every adb call goes through an injected `runAdb(args)` (execFile, never a shell), so the whole
 * read is testable with a fake adb. Nothing here stores the adb serial: it identifies the phone's
 * hardware, and the device id Stashling keeps is a slug of its human label instead.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { UsageError } from './errors.js'

export const DEFAULT_SOCKET = 'chrome_devtools_remote'

export const SETUP_HINT = `To let this computer read the phone's tabs (once):
  1. On the phone: Settings > About phone > tap "Build number" 7 times to unlock Developer
     options (the exact menu differs between phones).
  2. Settings > Developer options: turn on "USB debugging" (cable) or "Wireless debugging"
     (same Wi-Fi; pair once with \`adb pair <ip:port>\` and the code the phone shows).
  3. Plug in the cable (or \`adb connect <ip:port>\`) and accept "Allow debugging?" on the
     phone - tick "Always allow from this computer".
  4. Open Chrome on the phone once, then run this again.`

// ── finding adb ─────────────────────────────────────────────────────────────────────────────

/**
 * Where adb may be, in the order tried: --adb, STASHLING_ADB, `adb` on PATH, the usual
 * platform-tools folders. `{ path, onPath }` — a bare `adb` is looked up on PATH, not run blind.
 */
export function adbCandidates({ flag, env = process.env, platform = process.platform, home = homedir() } = {}) {
  if (flag) return [flag]
  const out = []
  if (env.STASHLING_ADB) out.push(env.STASHLING_ADB)
  out.push('adb')
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT].filter(Boolean)) {
    out.push(path.join(sdk, 'platform-tools', platform === 'win32' ? 'adb.exe' : 'adb'))
  }
  if (platform === 'win32') {
    out.push('C:\\Android\\platform-tools\\adb.exe')
    if (env.LOCALAPPDATA) out.push(path.join(env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'))
  } else if (platform === 'darwin') {
    out.push(path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb'))
  } else {
    out.push(path.join(home, 'Android', 'Sdk', 'platform-tools', 'adb'))
  }
  return [...new Set(out)]
}

/** The first candidate that exists. A bare name is resolved against PATH (and PATHEXT on Windows). */
export function findAdb({ flag, env = process.env, platform = process.platform, exists = existsSync, home } = {}) {
  const candidates = adbCandidates({ flag, env, platform, home })
  for (const c of candidates) {
    if (c.includes('/') || c.includes('\\')) {
      if (exists(c)) return c
      continue
    }
    const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
    for (const dir of String(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
      for (const ext of exts) {
        const p = path.join(dir, c + ext)
        if (exists(p)) return p
      }
    }
  }
  if (flag) {
    throw new UsageError(`adb not found at ${flag}`, { hint: 'pass the full path to adb (platform-tools) with --adb' })
  }
  throw new UsageError('cannot find adb (Android platform-tools)', {
    hint: `looked for: ${candidates.join(', ')} - install platform-tools, then pass --adb <path> or set STASHLING_ADB`,
  })
}

/** `runAdb(args)` over execFile: `{ code, stdout, stderr }`, never a shell, never a throw for exit != 0. */
export function makeRunAdb(adbPath, { timeoutMs = 20_000 } = {}) {
  return (args) => new Promise((resolve, reject) => {
    execFile(adbPath, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) {
        reject(new UsageError(`cannot run adb at ${adbPath} (${err.code})`, { hint: 'pass the right path with --adb' }))
        return
      }
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

// ── parsing adb's output ────────────────────────────────────────────────────────────────────

/**
 * `adb devices -l`:
 *   List of devices attached
 *   0A1B2C3D4E          device usb:1-1 product:x model:Phone_3 device:y transport_id:2
 *   192.168.0.9:41234   unauthorized transport_id:3
 * Daemon chatter (`* daemon started successfully`) is skipped.
 */
export function parseDevices(stdout) {
  const out = []
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('*') || /^List of devices/i.test(t) || /^adb server/i.test(t)) continue
    const m = /^(\S+)\s+(device|unauthorized|offline|authorizing|connecting|no permissions|recovery|sideload|bootloader|host)\b(.*)$/.exec(t)
    if (!m) continue
    const props = {}
    for (const kv of m[3].trim().split(/\s+/)) {
      const i = kv.indexOf(':')
      if (i > 0) props[kv.slice(0, i)] = kv.slice(i + 1)
    }
    out.push({ serial: m[1], state: m[2], model: props.model ?? null, product: props.product ?? null, transportId: props.transport_id ?? null })
  }
  return out
}

/**
 * `adb mdns services` → the Wireless-debugging services a paired phone advertises.
 *   adb-0A1B2C3D-Xy12Zw	_adb-tls-connect._tcp	192.168.0.9:41234
 * Only `_adb-tls-connect` can be connected to; `_adb-tls-pairing` needs the pairing code.
 */
export function parseMdnsServices(stdout) {
  const out = []
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const m = /^\s*(\S+)\s+(_adb-tls-connect\._tcp)\.?\s+(\S+:\d+)\s*$/.exec(line)
    if (m) out.push({ name: m[1], type: m[2], address: m[3] })
  }
  return out
}

/**
 * `/proc/net/unix` → DevTools socket names, `chrome_devtools_remote` first. WebView sockets
 * (`webview_devtools_remote_<pid>`) belong to apps embedding a WebView, not to a browser's tabs.
 */
export function parseSockets(procNetUnix) {
  const found = []
  for (const line of String(procNetUnix ?? '').split(/\r?\n/)) {
    const m = /@(\S*_devtools_remote(?:_\d+)?)\s*$/.exec(line)
    if (!m || /^webview_devtools_remote/.test(m[1]) || found.includes(m[1])) continue
    found.push(m[1])
  }
  return found.sort((a, b) => (a === DEFAULT_SOCKET ? -1 : b === DEFAULT_SOCKET ? 1 : 0))
}

/** `adb forward tcp:0 …` prints the port it allocated. */
export function parseForwardPort(stdout) {
  const m = /^\s*(\d{2,5})\s*$/m.exec(String(stdout ?? ''))
  const port = m ? Number(m[1]) : NaN
  return port > 0 && port < 65536 ? port : null
}

/**
 * Which device to read. Several ready devices need --serial; a lone unauthorized or offline one
 * gets the sentence that fixes it rather than "no device".
 */
export function pickDevice(devices, serial) {
  const list = Array.isArray(devices) ? devices : []
  if (serial) {
    const d = list.find((x) => x.serial === serial)
    if (!d) throw new UsageError(`no adb device with serial ${serial}`, { hint: `adb sees: ${list.map((x) => `${x.serial} (${x.state})`).join(', ') || 'nothing'}` })
    return checkState(d)
  }
  const ready = list.filter((d) => d.state === 'device')
  if (ready.length === 1) return ready[0]
  if (ready.length > 1) {
    throw new UsageError('several Android devices are connected - pass --serial <serial>', {
      hint: ready.map((d) => `${d.serial}${d.model ? `  (${d.model})` : ''}`).join('\n  '),
    })
  }
  if (!list.length) throw new UsageError('no Android device found over adb', { hint: SETUP_HINT })
  return checkState(list.find((d) => d.state === 'unauthorized') ?? list[0])
}

function checkState(d) {
  if (d.state === 'device') return d
  if (d.state === 'unauthorized') {
    throw new UsageError('the phone has not allowed this computer yet (unauthorized)', {
      hint: 'unlock the phone and accept "Allow debugging?" (tick "Always allow"), then run again',
    })
  }
  if (d.state === 'offline') {
    throw new UsageError('the phone is connected but offline to adb', {
      hint: 'unplug and replug the cable (or toggle Wireless debugging), then run again; `adb kill-server` helps if it stays offline',
    })
  }
  throw new UsageError(`the phone is in state "${d.state}", not ready for debugging`, { hint: SETUP_HINT })
}

/** A label people recognise: --device-name, else marketing name, else maker + model. */
export function deviceLabel({ manufacturer, model, marketname } = {}, override) {
  if (override && String(override).trim()) return String(override).trim()
  const maker = String(manufacturer ?? '').trim()
  const name = String(marketname ?? '').trim() || String(model ?? '').trim().replace(/_/g, ' ')
  if (!name) return maker || 'Android device'
  return maker && !name.toLowerCase().startsWith(maker.toLowerCase()) ? `${maker} ${name}` : name
}

/** `Example Phone (2)` → `example-phone-2`. The id that names a device's snapshots and list. */
export function slug(label) {
  const s = String(label ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return s || 'android-device'
}

// ── the read ────────────────────────────────────────────────────────────────────────────────

async function adbOk(runAdb, args, what) {
  const r = await runAdb(args)
  if (r.code !== 0) {
    throw new UsageError(`adb ${what} failed`, { hint: (r.stderr || r.stdout || `exit ${r.code}`).trim().slice(0, 300) })
  }
  return r.stdout
}

async function getJson(fetchImpl, url, timeoutMs) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (res.status !== 200) throw new Error(`${url} answered HTTP ${res.status}`)
  return JSON.parse(await res.text())
}

/**
 * Read the phone's open tabs. Returns what was found; decides nothing about the data.
 *
 * @param {object} o
 * @param {(args:string[])=>Promise<{code:number,stdout:string,stderr:string}>} o.runAdb
 * @param {Function} o.fetchImpl   GETs the forwarded DevTools port on 127.0.0.1
 * @param {string} [o.serial]      --serial
 * @param {string} [o.socket]      --socket (default: chrome_devtools_remote when present)
 * @param {(s:string)=>void} [o.log]
 * @returns {Promise<{props:object, browser:object, targets:Array, sockets:string[], wireless:string|null}>}
 */
export async function readViaAdb({ runAdb, fetchImpl, serial, socket, log = () => {}, timeoutMs = 15_000 }) {
  let devices = parseDevices(await adbOk(runAdb, ['devices', '-l'], 'devices'))
  let wireless = null
  if (!devices.length && !serial) {
    // Nothing on USB: a phone paired once for Wireless debugging advertises itself over mDNS,
    // and `adb connect` to that service needs no new pairing code.
    const services = parseMdnsServices((await runAdb(['mdns', 'services']).catch(() => ({ stdout: '' }))).stdout)
    for (const s of services) {
      const r = await runAdb(['connect', s.address])
      if (r.code === 0 && /connected to/i.test(r.stdout) && !/fail|cannot|unable/i.test(r.stdout)) {
        wireless = s.address
        log(`no phone on USB - connected over Wireless debugging to ${s.name} (${s.address}), found by mDNS`)
        break
      }
    }
    if (wireless) devices = parseDevices(await adbOk(runAdb, ['devices', '-l'], 'devices'))
  }
  const device = pickDevice(devices, serial)
  const S = ['-s', device.serial]

  const prop = async (k) => (await runAdb([...S, 'shell', 'getprop', k])).stdout.trim()
  const props = {
    manufacturer: await prop('ro.product.manufacturer'),
    model: await prop('ro.product.model'),
    marketname: await prop('ro.product.marketname'),
  }

  const unix = await runAdb([...S, 'shell', 'cat', '/proc/net/unix'])
  const sockets = parseSockets(unix.stdout)
  const chosen = socket || (sockets.includes(DEFAULT_SOCKET) ? DEFAULT_SOCKET : sockets[0] ?? DEFAULT_SOCKET)
  if (socket && sockets.length && !sockets.includes(socket)) {
    log(`--socket ${socket} is not among the sockets the phone lists (${sockets.join(', ')}) - trying it anyway`)
  }
  if (!sockets.length) log('the phone lists no DevTools socket - is Chrome open? trying chrome_devtools_remote anyway')

  const port = parseForwardPort(await adbOk(runAdb, [...S, 'forward', 'tcp:0', `localabstract:${chosen}`], 'forward'))
  if (!port) throw new UsageError('adb forward did not report a port', { hint: 'update platform-tools (adb 1.0.36 or later prints the port)' })
  try {
    let version
    try {
      version = await getJson(fetchImpl, `http://127.0.0.1:${port}/json/version`, timeoutMs)
    } catch (err) {
      throw new UsageError(`Chrome on the phone did not answer on ${chosen} (${err.message})`, {
        hint: 'open Chrome on the phone and keep it unlocked, then run again; --socket picks another browser',
      })
    }
    const targets = await getJson(fetchImpl, `http://127.0.0.1:${port}/json/list`, timeoutMs)
    if (!Array.isArray(targets)) throw new UsageError('/json/list did not return a list of targets')
    return {
      props,
      browser: {
        package: typeof version?.['Android-Package'] === 'string' ? version['Android-Package'] : null,
        product: typeof version?.Browser === 'string' ? version.Browser : null,
        socket: chosen,
      },
      targets,
      sockets,
      wireless,
    }
  } finally {
    await runAdb([...S, 'forward', '--remove', `tcp:${port}`]).catch(() => {})
  }
}
