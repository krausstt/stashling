/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The layer rules, checked by reading the source instead of trusting the PR checklist.
 *
 * Every rule here was a checkbox before it was a test, and a checkbox is something a tired
 * reviewer ticks. What each one protects:
 *
 *   core imports nothing           — the contract runs anywhere: a browser, a box, a phone.
 *   connectors import only core    — a connector cannot know which host runs it, so the
 *                                    same parser serves the extension, the CLI and the box.
 *   the graph imports nothing,     — "domain-blind" and "no model required" are claims about
 *   reads no ext, names no source    what the code CANNOT do, which only a scan can show.
 *   the explorer imports nothing   — "if this app can be built on the export alone, so can
 *   from packages/                   yours" is false the day it reaches into the core.
 *
 * Comments are stripped before scanning, because the comments in this repo talk about fetch,
 * chrome.* and ext constantly — usually to say why the code does not use them.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { connectors } from '../packages/connectors/src/index.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function filesUnder(rel, ext = /\.m?js$/) {
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (ext.test(name)) out.push(full)
    }
  }
  walk(path.join(ROOT, rel))
  return out
}

/** Source with comments removed, close enough for a scan. It walks string and regex literals
 *  instead of matching comment markers blindly, because the literals here are full of them: every
 *  connector's `hosts: ['https://*.x/*']` holds a '/*' that would otherwise open a "comment"
 *  running to the next doc comment, and the code in between would go unscanned. Literals are
 *  kept as they are; only comments go. When the walk is unsure, it errs towards keeping text:
 *  an extra match fails loudly, a hidden line passes silently. */
function strip(src) {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    const next = src[i + 1]
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end < 0 ? n : end + 2
    } else if (c === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++
    } else if (c === "'" || c === '"' || c === '`') {
      // A quoted string cannot cross a line, so an unclosed one ends there; a template can.
      let j = i + 1
      while (j < n && src[j] !== c && (c === '`' || src[j] !== '\n')) j += src[j] === '\\' ? 2 : 1
      out += src.slice(i, j + 1)
      i = j + 1
    } else if (c === '/' && regexMayStart(out)) {
      // A regex literal: '/' ends it only outside a [class], and it never crosses a line. If
      // no closing '/' turns up on the line, it was a division after all.
      let j = i + 1
      let inClass = false
      while (j < n && src[j] !== '\n' && (inClass || src[j] !== '/')) {
        if (src[j] === '\\') j++
        else if (src[j] === '[') inClass = true
        else if (src[j] === ']') inClass = false
        j++
      }
      const end = j < n && src[j] === '/' ? j + 1 : i + 1
      out += src.slice(i, end)
      i = end
    } else if (c === '\\') {
      // Outside a literal a backslash is not code, so the walk has lost its place; keep the
      // escaped character so that the '//' of `\/\/` is never read as a comment.
      out += src.slice(i, i + 2)
      i += 2
    } else {
      out += c
      i++
    }
  }
  return out
}

/** A '/' starts a regex where an expression may start: after an operator, an opening bracket,
 *  a keyword such as `return`, or at the very beginning. After a name, a number or a closing
 *  bracket it is a division. */
function regexMayStart(before) {
  const t = before.trimEnd()
  if (t === '') return true
  const word = /[\w$]+$/.exec(t)?.[0]
  if (word) return /^(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(word)
  return !/[)\]]$/.test(t)
}

const code = (file) => strip(readFileSync(file, 'utf8'))

// Reading ext or raw: as a member (`.ext`, `?.raw`, `['ext']`), or by destructuring it out of
// an object (`const { ext } = item`, `for (const { raw } of xs)`, `({ ext }) =>`). An object
// literal with an `ext` key builds one, so it is not a read. One level of nested braces is
// allowed inside the pattern, for `{ ext = {} }` and `{ ext: { place } }`.
const BODY = String.raw`(?:[^{}]|\{[^{}]*\})*?`
const READS_EXT = new RegExp(String.raw`(?:\.|\?\.)\s*(?:ext|raw)\b|\[\s*['"](?:ext|raw)['"]\s*\]`
  + String.raw`|\{(?:${BODY},)?\s*(?:ext|raw)\s*(?=[:,}]|=(?![=>]))${BODY}\}\s*(?:=(?![=>])|(?:of|in)\b|\)\s*(?:=>|\{))`)

function specifiers(src) {
  // `import x from '…'` and `export … from '…'`; a bare `import '…'` run for its side effects;
  // and `import('…')`, whose argument may be any of the three quotes.
  return [...src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"`]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*(['"])([^'"]+)\2|\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g)]
    .map((m) => m[1] ?? m[3] ?? m[4])
}

const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/')

function violations(files, check) {
  const bad = []
  for (const f of files) for (const v of check(code(f), f)) bad.push(`${rel(f)}: ${v}`)
  return bad
}

const HOST_GLOBALS = [
  [/\bfetch\s*\(/, 'fetch()'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\b(?:document|window|navigator|localStorage|sessionStorage|indexedDB)\s*\??\./, 'a DOM global'],
  [/\bDOMParser\b/, 'DOMParser'],
  // `location` and `self` are also everyday property and variable names, so only the bare
  // global counts: `item.location.city` is data, `location.href` is the page.
  [/(?:(?<![\w$.])|\bglobalThis\s*\??\.\s*)(?:location|self)\s*\??\./, 'a page or worker global'],
  [/\bglobalThis\s*(?:\?\.\s*)?\[/, 'globalThis[…]'],
  [/\b(?:chrome|browser)\s*\??\.\s*[a-z]/, 'an extension API'],
  [/\bprocess\s*\??\./, 'process'],
  [/\brequire\s*\(/, 'require()'],
]

test('packages/core imports nothing but itself, and touches no host [vision:core-layer-import-rule]', () => {
  const bad = violations(filesUnder('packages/core/src'), (src) => [
    ...specifiers(src).filter((s) => !s.startsWith('./')).map((s) => `imports ${s}`),
    ...HOST_GLOBALS.filter(([re]) => re.test(src)).map(([, what]) => `uses ${what}`),
  ])
  assert.deepEqual(bad, [])
})

// Resolved against the importing file rather than matched as text, so `../` from _shared/ and
// `../` from a connector mean what they mean, and nothing reaches into a node_modules.
const CORE_SRC = path.join(ROOT, 'packages/core/src')
const CONNECTORS_SRC = path.join(ROOT, 'packages/connectors/src')
function connectorMayImport(s, file) {
  if (!s.startsWith('./') && !s.startsWith('../')) return false   // node:*, npm packages
  const to = path.resolve(path.dirname(file), s)
  const under = (dir) => to.startsWith(dir + path.sep)
  return (under(CORE_SRC) || under(CONNECTORS_SRC)) && !to.split(path.sep).includes('node_modules')
}

test('connectors import only core and their own _shared, and touch no host [vision:core-layer-import-rule]', () => {
  const bad = violations(filesUnder('packages/connectors/src'), (src, file) => [
    ...specifiers(src).filter((s) => !connectorMayImport(s, file)).map((s) => `imports ${s}`),
    ...HOST_GLOBALS.filter(([re]) => re.test(src)).map(([, what]) => `uses ${what}`),
  ])
  assert.deepEqual(bad, [])
})

test('the graph imports nothing, reads no ext or raw, and never names a source [vision:kg-pure-domain-blind] [vision:kg-no-model-required] [vision:core-no-plugin-reads-ext]', () => {
  // The ids come from the registry, so a fifth connector is covered the day it is added.
  const ids = connectors.map((c) => c.id)
  assert.ok(ids.length >= 4)
  const bad = violations(filesUnder('packages/graph/src'), (src) => [
    ...specifiers(src).filter((s) => !s.startsWith('./')).map((s) => `imports ${s}`),
    ...HOST_GLOBALS.filter(([re]) => re.test(src)).map(([, what]) => `uses ${what}`),
    ...(READS_EXT.test(src) ? ['reads ext or raw'] : []),
    ...ids.filter((id) => new RegExp(`['"\`]${id}['"\`]`).test(src)).map((id) => `names the source '${id}'`),
  ])
  assert.deepEqual(bad, [])
})

test('the explorer is built on the export alone: nothing from packages/ [vision:exp-export-only]', () => {
  const files = [...filesUnder('apps/explorer/public'), path.join(ROOT, 'apps/explorer/server.mjs')]
  const bad = violations(files, (src) => specifiers(src)
    .filter((s) => /(?:^|\/)packages\/|^@stashling\//.test(s))
    .map((s) => `imports ${s}`))
  assert.deepEqual(bad, [])
  // The one explicit exception is the demo builder, which makes data and is never served.
  const demo = specifiers(code(path.join(ROOT, 'apps/explorer/demo/make-demo.mjs')))
  assert.ok(demo.some((s) => s.includes('packages/')), 'make-demo.mjs is where the exception lives')
})

test('the scanner itself sees what it is looking for', () => {
  // A scan that silently matches nothing passes everything. Prove each rule can fail.
  assert.deepEqual(specifiers("import { a } from './a.js'\nexport { b } from '../b.js'\nconst c = await import('node:fs')"),
    ['./a.js', '../b.js', 'node:fs'])
  assert.ok(HOST_GLOBALS.some(([re]) => re.test('const r = await fetch(url)')))
  assert.ok(HOST_GLOBALS.some(([re]) => re.test('chrome.storage.local.get()')))
  const commented = strip("const u = 'https://x.test' // fetch(u) later\n/* chrome.tabs */ const v = 1")
  assert.match(commented, /'https:\/\/x\.test'/, 'a URL in a string is not a comment')
  assert.ok(!HOST_GLOBALS.some(([re]) => re.test(commented)), 'comments are not code')
  for (const s of ['item.ext.place', 'it.ext?.a1miniCompatible', "item['raw']", 'x?.raw']) assert.ok(READS_EXT.test(s), s)
  for (const s of ['textOf(item)', 'extract(x)', 'item.rawness']) assert.ok(!READS_EXT.test(s), s)
})

test('the scanner is not blinded by a comment marker inside a string', () => {
  // Every connector declares hosts like 'https://*.x/*'. Read naively, that '/*' opens a block
  // comment running to the next doc comment, and everything in between goes unscanned.
  const hosts = (q) => strip(`hosts: [${q}https://*.x.test/*${q}],\nconst r = fetch(u)\n/** doc */`)
  for (const q of ["'", '"', '`']) assert.ok(HOST_GLOBALS.some(([re]) => re.test(hosts(q))), `${q}-quoted host pattern`)
  assert.ok(HOST_GLOBALS.some(([re]) => re.test(strip("const s = 'it\\'s /*'\nfetch(u)\n// */"))), 'an escaped quote does not end the string')
  assert.ok(HOST_GLOBALS.some(([re]) => re.test(strip("const re = /['\"`]/g\nfetch(u)\n// '"))), 'a quote inside a regex literal opens no string')
  assert.ok(HOST_GLOBALS.some(([re]) => re.test(strip('const re = /[/*]/\nfetch(u)\n/** */'))), 'a /* inside a regex literal opens no comment')
  assert.ok(HOST_GLOBALS.some(([re]) => re.test(strip('const re = /https?:\\/\\//\nfetch(u)'))), 'an escaped slash pair is not a line comment')
  // ...and comments are still comments, including ones that mention quotes and markers.
  const commented = strip("const a = 1 // don't fetch(u) here\n/* it's chrome.tabs, 'quoted' */ const b = 'x' /* fetch(u) */\n")
  assert.ok(!HOST_GLOBALS.some(([re]) => re.test(commented)), commented)
  assert.match(commented, /const b = 'x'/)
  assert.equal(strip('const half = a / b / c // fetch(u)'), 'const half = a / b / c ', 'division is not a regex')
})

test('the scanner sees side-effect imports, backtick imports and _shared-only siblings', () => {
  assert.deepEqual(specifiers("import 'node:http'\nimport \"./polyfill.js\"\nconst m = await import(`node:fs`)"),
    ['node:http', './polyfill.js', 'node:fs'])
  assert.deepEqual(specifiers("const s = 'import x'\nconst t = important('a')"), [], 'not an import statement')
  const conn = (f) => path.join(ROOT, 'packages/connectors/src', f)
  for (const [s, f] of [['./_shared/dom.js', 'youtube.js'], ['../../core/src/url.js', 'youtube.js'],
    ['./html.js', '_shared/dom.js'], ['../../../core/src/url.js', '_shared/dom.js']]) {
    assert.ok(connectorMayImport(s, conn(f)), `${f} -> ${s}`)
  }
  for (const [s, f] of [['../node_modules/x/index.js', 'youtube.js'], ['./node_modules/x.js', 'youtube.js'],
    ['../../graph/src/graph.js', 'youtube.js'], ['../../core/src/url.js', '_shared/dom.js'], ['node:fs', 'youtube.js'],
    ['lodash', 'youtube.js'], ['../../../apps/explorer/server.mjs', '_shared/dom.js']]) {
    assert.ok(!connectorMayImport(s, conn(f)), `${f} -> ${s}`)
  }
})

test('the scanner sees optional chaining, the other browser globals and destructured ext', () => {
  const host = (s) => HOST_GLOBALS.some(([re]) => re.test(s))
  for (const s of ['chrome?.runtime?.id', 'browser ?. tabs', 'process?.env?.DEBUG', 'document?.title', 'window?.x',
    'new DOMParser()', 'location.href', 'location?.hash', 'sessionStorage.getItem(k)', 'indexedDB.open(n)',
    "globalThis['fet' + 'ch'](u)", 'globalThis [k]', 'self.postMessage(m)', 'self?.caches']) assert.ok(host(s), s)
  for (const s of ['item.location.city', 'const location = parse(x)', '{ location: a.place }', 'it.self.id',
    'const self = this', 'myself.name', 'globalThis.structuredClone', 'retrieve(url)', 'parserOf(x)',
    'chromeless', 'processed.length', 'item.browser']) assert.ok(!host(s), s)
  assert.ok(host('globalThis.location.href') && host('globalThis?.self.x'), 'the same globals reached through globalThis')
  for (const s of ['const { facets, ext } = item', 'const { raw, ...rest } = it', 'const { ext: e } = item',
    'const { ext = {} } = item', 'for (const { raw } of items)', '({ ext }) => ext.place', 'let {\n  ext,\n} = x'])
    assert.ok(READS_EXT.test(s), s)
  for (const s of ['const { facets, extra } = item', 'const { rawness } = it', 'const o = { ext: 1 }',
    'return { raw, ok }', 'f({ ext })']) assert.ok(!READS_EXT.test(s), s)
})
