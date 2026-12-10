#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Builds the Fire TV wrapper into dist/firetv/stashling-tv.apk — without Gradle.
 *
 *   node hosts/firetv/build.mjs            build and sign (debug key)
 *   node hosts/firetv/build.mjs --check    only say which tools were found
 *
 * WHY NO GRADLE. The app is one Java file with no libraries. Gradle would be the project's
 * first build system and several hundred megabytes of download for it. The Android SDK's own
 * tools do the same in five steps:
 *
 *   aapt2 compile + link   resources and manifest  ->  an APK without code
 *   javac                  MainActivity.java       ->  .class
 *   d8                     .class                  ->  classes.dex
 *   aapt add, zipalign     the dex into the APK, aligned
 *   apksigner              signed with a debug key kept OUTSIDE the repository
 *
 * It needs an Android SDK (build-tools + one platform) and a JDK. Both are looked for where
 * Android Studio puts them; ANDROID_HOME and JAVA_HOME override.
 *
 * The launcher banner and icon are drawn here (a PNG encoder is forty lines), so the repository
 * carries no binary.
 */

import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const OUT = path.join(REPO, 'dist', 'firetv')
const BUILD = path.join(OUT, 'build')
const VERSION = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')).version
const MIN_SDK = 22       // Fire OS 5, the oldest stick still in use
const TARGET_SDK = 34
const exe = (n) => (process.platform === 'win32' ? `${n}.exe` : n)

// ── finding the tools ───────────────────────────────────────────────────────────────────────

const newest = (dir) => (existsSync(dir) ? readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop() : null)

export function findTools(env = process.env) {
  const sdk = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk'),
    path.join(homedir(), 'Android', 'Sdk'), path.join(homedir(), 'Library', 'Android', 'sdk')]
    .find((d) => d && existsSync(path.join(d, 'build-tools')))
  const bt = sdk && newest(path.join(sdk, 'build-tools'))
  const platform = sdk && newest(path.join(sdk, 'platforms'))
  const jdk = [env.JAVA_HOME,
    'C:\\Program Files\\Android\\Android Studio\\jbr', '/Applications/Android Studio.app/Contents/jbr/Contents/Home',
    '/opt/android-studio/jbr', '/usr/lib/jvm/default-java']
    .find((d) => d && existsSync(path.join(d, 'bin', exe('javac'))))
  const t = {
    sdk, jdk,
    buildTools: bt && path.join(sdk, 'build-tools', bt),
    androidJar: platform && path.join(sdk, 'platforms', platform, 'android.jar'),
  }
  t.missing = [
    !sdk && 'an Android SDK with build-tools (set ANDROID_HOME)',
    sdk && !existsSync(t.androidJar ?? '') && 'an SDK platform (platforms/android-NN/android.jar)',
    !jdk && 'a JDK (set JAVA_HOME; Android Studio ships one under jbr/)',
  ].filter(Boolean)
  return t
}

// ── a PNG, by hand ──────────────────────────────────────────────────────────────────────────

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}
/** @param {(x:number, y:number) => number[]} pixel  [r, g, b] or, with `alpha`, [r, g, b, a] */
export function png(w, h, pixel, alpha = false) {
  const n = alpha ? 4 : 3
  const raw = Buffer.alloc((w * n + 1) * h)
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * n + 1)
    for (let x = 0; x < w; x += 1) {
      const p = pixel(x, y)
      for (let i = 0; i < n; i += 1) raw[row + 1 + x * n + i] = p[i]
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

// ── the launcher art, drawn with distance functions ──────────────────────────────────────────
//
// Every shape is a signed distance (negative inside, in pixels), so each edge is anti-aliased
// for free: a pixel is covered by clamp(0.5 - d). No image library, no binary in the repository.

const clamp01 = (v) => Math.max(0, Math.min(1, v))
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]

export function roundRect(x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2; const hx = (x1 - x0) / 2 - r; const hy = (y1 - y0) / 2 - r
  return (x, y) => {
    const qx = Math.abs(x - cx) - hx; const qy = Math.abs(y - cy) - hy
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
  }
}
const segDist = (x, y, ax, ay, bx, by) => {
  const dx = bx - ax; const dy = by - ay
  const t = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))
  return Math.hypot(x - ax - t * dx, y - ay - t * dy)
}
/** Round-capped strokes along polylines [[x,y],...], `w` wide. */
export function strokes(lines, w) {
  const segs = lines.flatMap((l) => l.slice(1).map((p, i) => [l[i][0], l[i][1], p[0], p[1]]))
  const xs = segs.flatMap((s) => [s[0], s[2]]); const ys = segs.flatMap((s) => [s[1], s[3]])
  const box = [Math.min(...xs) - w, Math.min(...ys) - w, Math.max(...xs) + w, Math.max(...ys) + w]
  return (x, y) => {
    if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return w
    let d = Infinity
    for (const s of segs) d = Math.min(d, segDist(x, y, s[0], s[1], s[2], s[3]))
    return d - w / 2
  }
}

// A stroke font on a 4x6 grid: only the letters of the name.
const arc = (cx, cy, rx, ry, from, to, n = 14) => Array.from({ length: n + 1 }, (_, i) => {
  const a = ((from + ((to - from) * i) / n) * Math.PI) / 180
  return [cx + rx * Math.cos(a), cy - ry * Math.sin(a)]
})
const GLYPHS = {
  S: { w: 4, l: [arc(2, 1.5, 2, 1.5, 25, 270), arc(2, 4.5, 2, 1.5, 90, -155)] },
  T: { w: 4, l: [[[0, 0], [4, 0]], [[2, 0], [2, 6]]] },
  A: { w: 4, l: [[[0, 6], [2, 0], [4, 6]], [[0.75, 4], [3.25, 4]]] },
  H: { w: 4, l: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]] },
  L: { w: 3.4, l: [[[0, 0], [0, 6], [3.4, 6]]] },
  I: { w: 0, l: [[[0, 0], [0, 6]]] },
  N: { w: 4, l: [[[0, 6], [0, 0], [4, 6], [4, 0]]] },
  G: { w: 4, l: [[...arc(2, 3, 2, 3, 35, 360, 20), [2.3, 3]]] },
  V: { w: 4, l: [[[0, 0], [2, 6], [4, 0]]] },
}
/** Text at (x, y) top-left, `h` pixels tall; returns the distance function and the width. */
export function text(str, x, y, h, weight = 0.16) {
  const k = h / 6; const w = weight * h; const gap = 1.6 * k + w
  let cx = x + w / 2; const lines = []
  for (const ch of str) {
    const g = GLYPHS[ch]
    lines.push(...g.l.map((l) => l.map(([gx, gy]) => [cx + gx * k, y + w / 2 + gy * k * ((h - w) / h)])))
    cx += g.w * k + gap
  }
  return { sdf: strokes(lines, w), width: cx - gap - x + w / 2 }
}

/** Layers [{sdf, color(x,y) | rgb, alpha?}] over a background, into a PNG; `mask` (an sdf) cuts it out. */
export function paint(w, h, background, layers, mask = null) {
  return png(w, h, (px, py) => {
    const x = px + 0.5; const y = py + 0.5
    let c = background(x, y)
    for (const L of layers) {
      const cover = clamp01(0.5 - L.sdf(x, y)) * (L.alpha ?? 1)
      if (cover > 0) c = mix(c, typeof L.color === 'function' ? L.color(x, y) : L.color, cover)
    }
    const out = c.map((v) => Math.round(Math.max(0, Math.min(255, v))))
    return mask ? [...out, Math.round(255 * clamp01(0.5 - mask(x, y)))] : out
  }, Boolean(mask))
}

const NAVY_TOP = hex('#16306a'); const NAVY_BOTTOM = hex('#070d1f')
const YELLOW = hex('#ffd23f'); const WHITE = hex('#f4f6fb'); const INK = hex('#0b1020')
// The test card every television showed between programmes.
const BARS = ['#e9e9e9', '#e8d43a', '#3ec6d6', '#46c25a', '#c84fc4', '#e04646', '#3f5fe0'].map(hex)

/** A television set in a box (x, y, size): yellow cabinet, test-card screen, two antennae. */
function tvSet(x, y, s) {
  const u = s / 100
  const body = roundRect(x + 4 * u, y + 26 * u, x + 96 * u, y + 90 * u, 12 * u)
  const sx0 = x + 12 * u; const sx1 = x + 76 * u; const sy0 = y + 33 * u; const sy1 = y + 83 * u
  const screen = roundRect(sx0, sy0, sx1, sy1, 7 * u)
  const bar = (bx) => BARS[Math.min(BARS.length - 1, Math.max(0, Math.floor(((bx - sx0) / (sx1 - sx0)) * BARS.length)))]
  const glare = roundRect(sx0 + 4 * u, sy0 + 3 * u, sx0 + 30 * u, sy0 + 9 * u, 3 * u)
  const knob = (ky) => (px, py) => Math.hypot(px - (x + 86 * u), py - ky) - 4.2 * u
  return [
    { sdf: strokes([[[x + 50 * u, y + 25 * u], [x + 30 * u, y + 4 * u]], [[x + 50 * u, y + 25 * u], [x + 72 * u, y + 2 * u]]], 3.2 * u), color: WHITE },
    { sdf: (px, py) => Math.hypot(px - (x + 30 * u), py - (y + 4 * u)) - 3.6 * u, color: WHITE },
    { sdf: (px, py) => Math.hypot(px - (x + 72 * u), py - (y + 2 * u)) - 3.6 * u, color: WHITE },
    { sdf: strokes([[[x + 22 * u, y + 90 * u], [x + 16 * u, y + 98 * u]], [[x + 78 * u, y + 90 * u], [x + 84 * u, y + 98 * u]]], 4 * u), color: YELLOW },
    { sdf: body, color: (px, py) => mix(YELLOW, hex('#e8a91f'), clamp01((py - y - 26 * u) / (64 * u))) },
    { sdf: (px, py) => screen(px, py) - 2 * u, color: INK },
    { sdf: screen, color: (px) => bar(px) },
    { sdf: glare, color: WHITE, alpha: 0.35 },
    { sdf: knob(y + 45 * u), color: INK },
    { sdf: knob(y + 60 * u), color: INK },
    { sdf: strokes([[[x + 82 * u, y + 72 * u], [x + 90 * u, y + 72 * u]], [[x + 82 * u, y + 77 * u], [x + 90 * u, y + 77 * u]]], 1.8 * u), color: INK },
  ]
}

const sky = (h) => (x, y) => {
  const c = mix(NAVY_TOP, NAVY_BOTTOM, clamp01(y / h))
  return Math.floor(y) % 3 === 0 ? c.map((v) => v * 0.9) : c   // scan lines
}

/** The Fire TV home screen tile: 320x180 at xhdpi (160x90 dp). */
export function banner(w = 320, h = 180) {
  const k = w / 320
  // The name is fitted into the space right of the set (x 150..304), whatever the font's widths.
  const room = 154 * k
  const nameH = Math.min(20 * k, (20 * k * room) / text('STASHLING', 0, 0, 20 * k).width)
  const name = text('STASHLING', 150 * k, 60 * k, nameH)
  const tv = text('TV', 150 * k, 60 * k + nameH + 10 * k, 50 * k, 0.17)
  return paint(w, h, sky(h), [
    ...tvSet(22 * k, 30 * k, 116 * k),
    { sdf: name.sdf, color: WHITE },
    { sdf: tv.sdf, color: YELLOW },
  ])
}

/** The square launcher icon. */
export function icon(s = 192) {
  return paint(s, s, sky(s), tvSet(s * 0.14, s * 0.12, s * 0.72), roundRect(0, 0, s, s, s * 0.22))
}

// ── the build ───────────────────────────────────────────────────────────────────────────────

function build() {
  const t = findTools()
  if (process.argv.includes('--check') || t.missing.length) {
    console.log(JSON.stringify({ sdk: t.sdk ?? null, buildTools: t.buildTools ?? null, androidJar: t.androidJar ?? null, jdk: t.jdk ?? null, missing: t.missing }, null, 2))
    if (t.missing.length) { console.error(`firetv build: missing ${t.missing.join('; ')}`); process.exit(1) }
    return
  }
  const java = path.join(t.jdk, 'bin', exe('java'))
  const run = (file, args, opts = {}) => execFileSync(file, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts })
  const bt = (n) => path.join(t.buildTools, exe(n))
  const jar = (n) => path.join(t.buildTools, 'lib', n)

  rmSync(BUILD, { recursive: true, force: true })
  mkdirSync(path.join(BUILD, 'classes'), { recursive: true })

  // 1. resources: the banner the Fire TV home screen shows and a square icon, each drawn at the
  // density it is shown at (a stick is xhdpi: 160x90 dp = 320x180 px), so nothing is upscaled.
  for (const [dir, file, data] of [
    ['drawable-xhdpi', 'banner.png', banner(320, 180)], ['drawable-xxhdpi', 'banner.png', banner(480, 270)],
    ['drawable-xhdpi', 'icon.png', icon(96)], ['drawable-xxxhdpi', 'icon.png', icon(192)],
  ]) {
    mkdirSync(path.join(BUILD, 'res', dir), { recursive: true })
    writeFileSync(path.join(BUILD, 'res', dir, file), data)
  }
  if (existsSync(path.join(HERE, 'res'))) cpSync(path.join(HERE, 'res'), path.join(BUILD, 'res'), { recursive: true })
  run(bt('aapt2'), ['compile', '--dir', path.join(BUILD, 'res'), '-o', path.join(BUILD, 'res.zip')])
  const unsigned = path.join(BUILD, 'unsigned.apk')
  // --debug-mode marks the APK debuggable: the page can then be inspected with Chrome DevTools
  // over adb (chrome://inspect). It is signed with a debug key anyway; this is no store build.
  run(bt('aapt2'), ['link', '-o', unsigned, '-I', t.androidJar, '--manifest', path.join(HERE, 'AndroidManifest.xml'), '--debug-mode',
    '--min-sdk-version', String(MIN_SDK), '--target-sdk-version', String(TARGET_SDK),
    '--version-code', String(Math.floor(Date.now() / 60_000) % 2_000_000_000), '--version-name', VERSION, path.join(BUILD, 'res.zip')])

  // 2. code
  const sources = []
  const walk = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f); statSync(p).isDirectory() ? walk(p) : p.endsWith('.java') && sources.push(p) } }
  walk(path.join(HERE, 'src'))
  run(path.join(t.jdk, 'bin', exe('javac')), ['-source', '8', '-target', '8', '-Xlint:-options', '-encoding', 'UTF-8',
    '-cp', t.androidJar, '-d', path.join(BUILD, 'classes'), ...sources])
  const classes = []
  const walkC = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f); statSync(p).isDirectory() ? walkC(p) : p.endsWith('.class') && classes.push(p) } }
  walkC(path.join(BUILD, 'classes'))
  run(java, ['-cp', jar('d8.jar'), 'com.android.tools.r8.D8', '--release', '--lib', t.androidJar, '--min-api', String(MIN_SDK), '--output', BUILD, ...classes])

  // 3. package, align, sign
  run(bt('aapt'), ['add', 'unsigned.apk', 'classes.dex'], { cwd: BUILD })
  const aligned = path.join(BUILD, 'aligned.apk')
  run(bt('zipalign'), ['-f', '-p', '4', unsigned, aligned])
  // The debug key lives outside the repository and is reused, so an update installs over the last build.
  const ks = path.join(homedir(), '.stashling', 'firetv-debug.keystore')
  if (!existsSync(ks)) {
    mkdirSync(path.dirname(ks), { recursive: true })
    run(path.join(t.jdk, 'bin', exe('keytool')), ['-genkeypair', '-keystore', ks, '-storepass', 'android', '-keypass', 'android',
      '-alias', 'stashlingtv', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Stashling TV debug'])
  }
  const apk = path.join(OUT, 'stashling-tv.apk')
  run(java, ['-jar', jar('apksigner.jar'), 'sign', '--ks', ks, '--ks-pass', 'pass:android', '--key-pass', 'pass:android', '--out', apk, aligned])
  run(java, ['-jar', jar('apksigner.jar'), 'verify', apk])
  const badging = run(bt('aapt2'), ['dump', 'badging', apk]).toString()
  console.log(`firetv build: ${apk} (${statSync(apk).size} bytes)`)
  console.log(badging.split('\n').filter((l) => /^(package|sdkVersion|targetSdkVersion|launchable-activity|leanback-launchable-activity|uses-permission)/.test(l)).join('\n'))
  copyFileSync(apk, path.join(OUT, `stashling-tv-${VERSION}.apk`))
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly && process.argv.includes('--art')) {
  // Only the launcher art, to look at: dist/firetv/banner.png and icon.png.
  mkdirSync(OUT, { recursive: true })
  writeFileSync(path.join(OUT, 'banner.png'), banner(320, 180))
  writeFileSync(path.join(OUT, 'banner-large.png'), banner(960, 540))
  writeFileSync(path.join(OUT, 'icon.png'), icon(192))
  console.log(`firetv art: ${OUT}`)
} else if (invokedDirectly) build()
