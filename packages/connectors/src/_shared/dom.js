/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A small, tolerant HTML tree with just enough of the DOM's surface to port a field-proven
 * DOM parser without rewriting its logic.
 *
 * WHY THIS EXISTS. Connectors are pure: string in, plain objects out, no browser DOM — they
 * must run in an MV3 service worker (no `DOMParser`), in Node and in a test. For YouTube and
 * MakerWorld that was fine, because their rows carry stable attribute hooks a regex can anchor
 * on. Kleinanzeigen's new Astro/Tailwind markup does not. Its proven parser finds the price by
 * asking "which LEAF element's ENTIRE text is a price", decides "old price" by walking up the
 * ancestors looking for a strike-through, and finds the description as "the first <p> after the
 * heading that is not inside a link". Those are tree questions. Re-asking them as regexes over
 * a string would throw away the one thing that parser has that nothing else does: it was
 * checked field by field against 161 real watchlist entries.
 *
 * So this gives the port the same tree questions to ask. The method names are the DOM's own
 * (`querySelectorAll`, `closest`, `textContent`, `compareDocumentPosition`, …) so the ported
 * code reads like the original and a diff between them stays meaningful.
 *
 * WHAT IT IS NOT. Not a spec HTML parser. It handles what server-rendered pages actually
 * contain — void elements, raw-text elements (`<script>`, `<style>`), comments, `<!DOCTYPE>`,
 * self-closing `<svg>` children, all three attribute quoting styles, and the two implied end
 * tags real markup leans on (`<p>` and `<li>`). It does not do the adoption agency algorithm,
 * foster parenting, or `<template>` contents. A stray end tag with no matching open element is
 * ignored, which is what browsers do. The parity check against the original parser running in
 * jsdom over real saved pages is what says this is enough; see the Kleinanzeigen connector.
 *
 * The selector engine supports: type, `*`, `#id`, `.class`, `[attr]`, `[attr=v]`,
 * `[attr*=v]`, `[attr^=v]`, `[attr$=v]`, `[attr~=v]`, the descendant and `>` combinators, and
 * comma lists. Anything else throws, loudly, rather than silently matching nothing.
 */

import { decodeEntities } from './html.js'

const VOID = new Set([
  'AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'PARAM',
  'SOURCE', 'TRACK', 'WBR',
])
const RAW_TEXT = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'TITLE'])

/** Elements whose start implicitly closes an open <p>, per the HTML parsing rules. */
const CLOSES_P = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DETAILS', 'DIV', 'DL', 'FIELDSET',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
  'HR', 'MAIN', 'MENU', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'UL',
])

const ELEMENT_NODE = 1
const TEXT_NODE = 3
const COMMENT_NODE = 8

// ── nodes ───────────────────────────────────────────────────────────────────────────────────

class Node {
  constructor(nodeType, parent) {
    this.nodeType = nodeType
    this.parentNode = parent
    this.childNodes = []
    /** Position in document order, assigned at parse time. */
    this.order = 0
  }

  get parentElement() {
    const p = this.parentNode
    return p && p.nodeType === ELEMENT_NODE ? p : null
  }

  get textContent() {
    if (this.nodeType === TEXT_NODE) return this.data
    if (this.nodeType === COMMENT_NODE) return ''
    let out = ''
    for (const c of this.childNodes) {
      if (c.nodeType === TEXT_NODE) out += c.data
      else if (c.nodeType === ELEMENT_NODE) out += c.textContent
    }
    return out
  }

  /** True if `other` is this node or a descendant of it — the DOM's definition. */
  contains(other) {
    for (let n = other; n; n = n.parentNode) if (n === this) return true
    return false
  }

  /**
   * Only the two bits the ported code reads: FOLLOWING (4) and PRECEDING (2), plus
   * CONTAINED_BY (16) / CONTAINS (8). Document order comes from the parse-time `order`.
   */
  compareDocumentPosition(other) {
    if (other === this) return 0
    let bits = other.order > this.order ? 4 : 2
    if (this.contains(other)) bits |= 16
    else if (other.contains(this)) bits |= 8
    return bits
  }
}

class Text extends Node {
  constructor(data, parent) {
    super(TEXT_NODE, parent)
    this.data = data
  }
}

class Comment extends Node {
  constructor(data, parent) {
    super(COMMENT_NODE, parent)
    this.data = data
  }
}

class Element extends Node {
  constructor(tagName, attrs, parent) {
    super(ELEMENT_NODE, parent)
    this.tagName = tagName
    this.attrs = attrs
  }

  get children() { return this.childNodes.filter((c) => c.nodeType === ELEMENT_NODE) }
  get firstElementChild() { return this.childNodes.find((c) => c.nodeType === ELEMENT_NODE) ?? null }

  getAttribute(name) {
    const v = this.attrs.get(String(name).toLowerCase())
    return v === undefined ? null : v
  }

  hasAttribute(name) { return this.attrs.has(String(name).toLowerCase()) }

  get id() { return this.getAttribute('id') ?? '' }
  get className() { return this.getAttribute('class') ?? '' }

  /**
   * The element's VERBATIM source, sliced from the original string by the offsets recorded at
   * parse time — not re-serialised. That is what makes it usable as `raw`: a re-serialiser
   * would normalise quoting and entities, and `raw` exists precisely so a future parser can
   * re-read what the page actually said.
   */
  get outerHTML() {
    const src = this.ownerDocument?.source
    return src && this.end > this.start ? src.slice(this.start, this.end) : ''
  }

  get classList() {
    const set = new Set(this.className.split(/\s+/).filter(Boolean))
    return { contains: (c) => set.has(c), [Symbol.iterator]: () => set.values() }
  }

  querySelectorAll(selector) {
    const groups = compile(selector)
    const out = []
    walk(this, (el) => {
      if (el !== this && groups.some((g) => matchesComplex(el, g, this))) out.push(el)
    })
    return out
  }

  querySelector(selector) {
    const groups = compile(selector)
    let found = null
    walk(this, (el) => {
      if (found) return false
      if (el !== this && groups.some((g) => matchesComplex(el, g, this))) { found = el; return false }
      return true
    })
    return found
  }

  matches(selector) {
    return compile(selector).some((g) => matchesComplex(this, g, null))
  }

  closest(selector) {
    const groups = compile(selector)
    for (let n = this; n && n.nodeType === ELEMENT_NODE; n = n.parentNode) {
      if (groups.some((g) => matchesComplex(n, g, null))) return n
    }
    return null
  }
}

class Document extends Element {
  constructor() {
    super('#DOCUMENT', new Map(), null)
    this.nodeType = 9
  }

  get documentElement() { return this.children.find((c) => c.tagName === 'HTML') ?? this.firstElementChild }
  get body() { return this.querySelector('body') }
  get head() { return this.querySelector('head') }
}

/** Depth-first, document order. The visitor may return `false` to stop the whole walk. */
function walk(root, visit) {
  const stack = root.nodeType === ELEMENT_NODE ? [root] : [...root.children].reverse()
  while (stack.length) {
    const el = stack.pop()
    if (visit(el) === false) return
    const kids = el.children
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i])
  }
}

// ── tokenizer + tree builder ────────────────────────────────────────────────────────────────

const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

function parseAttrs(src) {
  const attrs = new Map()
  ATTR_RE.lastIndex = 0
  let m
  while ((m = ATTR_RE.exec(src))) {
    const name = m[1].toLowerCase()
    // First occurrence wins, as in a browser.
    if (attrs.has(name)) continue
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    attrs.set(name, decodeEntities(value))
  }
  return attrs
}

/**
 * Parse an HTML string into a Document.
 *
 * @param {string} html
 * @returns {Document}
 */
export function parseHtml(html) {
  const src = String(html ?? '')
  const doc = new Document()
  doc.source = src
  let current = doc
  let order = 0
  let i = 0

  const append = (node) => {
    node.parentNode = current
    node.order = ++order
    node.ownerDocument = doc
    current.childNodes.push(node)
  }

  /**
   * Close the nearest open `tagName`. Elements closed IMPLICITLY on the way (an unclosed <span>
   * inside a closing </div>) end where the closing tag begins; the matched element ends after
   * its own end tag.
   */
  const closeTo = (tagName, at, after) => {
    for (let n = current; n && n !== doc; n = n.parentNode) {
      if (n.tagName === tagName) {
        for (let k = current; k !== n; k = k.parentNode) k.end = at
        n.end = after
        current = n.parentNode
        return true
      }
    }
    return false
  }

  const hasOpen = (tagName, stopAt) => {
    for (let n = current; n && n !== doc; n = n.parentNode) {
      if (n.tagName === tagName) return true
      if (stopAt && stopAt.has(n.tagName)) return false
    }
    return false
  }

  while (i < src.length) {
    const lt = src.indexOf('<', i)
    if (lt === -1) {
      append(new Text(decodeEntities(src.slice(i)), current))
      break
    }
    if (lt > i) append(new Text(decodeEntities(src.slice(i, lt)), current))

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      const stop = end === -1 ? src.length : end
      append(new Comment(src.slice(lt + 4, stop), current))
      i = end === -1 ? src.length : end + 3
      continue
    }

    if (src[lt + 1] === '!' || src[lt + 1] === '?') {
      // <!DOCTYPE …>, <![CDATA[ … ]]>, <?xml … ?> — no tree content.
      const end = src.indexOf('>', lt)
      i = end === -1 ? src.length : end + 1
      continue
    }

    if (src[lt + 1] === '/') {
      const m = /^<\/([a-zA-Z][\w:-]*)\s*>/.exec(src.slice(lt, lt + 200))
      if (!m) { append(new Text('<', current)); i = lt + 1; continue }
      // Unmatched end tags are ignored, as a browser ignores them.
      closeTo(m[1].toUpperCase(), lt, lt + m[0].length)
      i = lt + m[0].length
      continue
    }

    const m = /^<([a-zA-Z][\w:-]*)/.exec(src.slice(lt, lt + 100))
    if (!m) {
      // A lone `<` in text: "a < b".
      append(new Text('<', current))
      i = lt + 1
      continue
    }

    // Find the end of the start tag, respecting quoted attribute values that may contain `>`.
    let j = lt + m[0].length
    let quote = null
    while (j < src.length) {
      const ch = src[j]
      if (quote) { if (ch === quote) quote = null }
      else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '>') break
      j += 1
    }
    const inner = src.slice(lt + m[0].length, j)
    const selfClosing = /\/\s*$/.test(inner)
    const tagName = m[1].toUpperCase()
    i = j + 1

    // The two implied end tags that real server-rendered markup actually leans on.
    if (CLOSES_P.has(tagName) && hasOpen('P', new Set(['BUTTON']))) closeTo('P', lt, lt)
    if (tagName === 'LI' && hasOpen('LI', new Set(['UL', 'OL']))) closeTo('LI', lt, lt)

    const el = new Element(tagName, parseAttrs(selfClosing ? inner.replace(/\/\s*$/, '') : inner), current)
    append(el)
    el.start = lt
    el.end = i

    if (VOID.has(tagName) || selfClosing) continue

    if (RAW_TEXT.has(tagName)) {
      const closeRe = new RegExp(`</${m[1]}\\s*>`, 'i')
      const rest = src.slice(i)
      const cm = closeRe.exec(rest)
      const body = cm ? rest.slice(0, cm.index) : rest
      // Script and style bodies are NOT entity-decoded — a browser does not decode them either,
      // and JSON-LD containing "&amp;" must reach JSON.parse exactly as written.
      const text = tagName === 'SCRIPT' || tagName === 'STYLE' ? body : decodeEntities(body)
      if (text) {
        const t = new Text(text, el)
        t.order = ++order
        el.childNodes.push(t)
      }
      i += cm ? cm.index + cm[0].length : rest.length
      el.end = i
      continue
    }

    current = el
  }

  // Anything still open at end of input ends at end of input.
  for (let n = current; n && n !== doc; n = n.parentNode) n.end = src.length

  return doc
}

// ── selectors ───────────────────────────────────────────────────────────────────────────────

const cache = new Map()

/** Split on a delimiter that is not inside brackets or quotes. */
function splitTop(s, delim) {
  const out = []
  let depth = 0
  let quote = null
  let start = 0
  for (let k = 0; k < s.length; k += 1) {
    const ch = s[k]
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[' || ch === '(') depth += 1
    else if (ch === ']' || ch === ')') depth -= 1
    else if (ch === delim && depth === 0) { out.push(s.slice(start, k)); start = k + 1 }
  }
  out.push(s.slice(start))
  return out
}

const COMPOUND_RE = /^(\*|[a-zA-Z][\w-]*)?((?:#[\w-]+|\.[\w-]+|\[[^\]]+\])*)$/
const PART_RE = /#([\w-]+)|\.([\w-]+)|\[\s*([\w:-]+)\s*(?:([*^$~|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*(i)?\s*\]/g

function compileCompound(text) {
  const m = COMPOUND_RE.exec(text)
  if (!m || !text) throw new SyntaxError(`dom.js: unsupported selector "${text}"`)
  const tag = m[1] && m[1] !== '*' ? m[1].toUpperCase() : null
  const tests = []
  PART_RE.lastIndex = 0
  let p
  while ((p = PART_RE.exec(m[2]))) {
    if (p[1]) { const id = p[1]; tests.push((el) => el.getAttribute('id') === id); continue }
    if (p[2]) { const c = p[2]; tests.push((el) => el.classList.contains(c)); continue }
    const name = p[3].toLowerCase()
    const op = p[4]
    const insensitive = Boolean(p[8])
    const want = insensitive ? (p[5] ?? p[6] ?? p[7] ?? '').toLowerCase() : (p[5] ?? p[6] ?? p[7] ?? '')
    tests.push((el) => {
      let v = el.getAttribute(name)
      if (v === null) return false
      if (!op) return true
      if (insensitive) v = v.toLowerCase()
      switch (op) {
        case '=': return v === want
        case '*=': return want !== '' && v.includes(want)
        case '^=': return want !== '' && v.startsWith(want)
        case '$=': return want !== '' && v.endsWith(want)
        case '~=': return v.split(/\s+/).includes(want)
        case '|=': return v === want || v.startsWith(`${want}-`)
        default: return false
      }
    })
  }
  return { tag, tests }
}

function compileComplex(text) {
  // Tokenise into compounds and combinators: "a > b c" → [a, '>', b, ' ', c]
  const tokens = text.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean)
  const steps = []
  let combinator = null
  for (const tok of tokens) {
    if (tok === '>') { combinator = '>'; continue }
    steps.push({ compound: compileCompound(tok), combinator: steps.length ? (combinator ?? ' ') : null })
    combinator = null
  }
  if (!steps.length) throw new SyntaxError(`dom.js: empty selector "${text}"`)
  return steps
}

function compile(selector) {
  const key = String(selector)
  let groups = cache.get(key)
  if (!groups) {
    groups = splitTop(key, ',').map((s) => compileComplex(s))
    cache.set(key, groups)
  }
  return groups
}

const matchesCompound = (el, { tag, tests }) =>
  el.nodeType === ELEMENT_NODE && el.tagName !== '#DOCUMENT'
  && (!tag || el.tagName === tag) && tests.every((t) => t(el))

/**
 * Does `node` (already known to match `steps[k]`) have the ancestry `steps[0..k-1]` asks for?
 *
 * Backtracking, not greedy. `.a .b .c` must try EVERY `.b` ancestor, not just the nearest one:
 * the nearest `.b` may sit outside any `.a` while a further one sits inside it. A greedy walk
 * gets that wrong silently — it returns no match, never an error.
 */
function matchAncestry(node, steps, k) {
  if (k === 0) return true
  const want = steps[k - 1].compound
  if (steps[k].combinator === '>') {
    const p = node.parentElement
    return Boolean(p) && matchesCompound(p, want) && matchAncestry(p, steps, k - 1)
  }
  for (let p = node.parentElement; p; p = p.parentElement) {
    if (matchesCompound(p, want) && matchAncestry(p, steps, k - 1)) return true
  }
  return false
}

/**
 * Right-to-left match. Ancestors are NOT bounded by the element `querySelectorAll` was called
 * on — a browser matches the selector against the whole document and then keeps descendants of
 * the scope, so `tile.querySelectorAll('div p')` can match a `div` outside the tile. Same here.
 */
function matchesComplex(el, steps, _scope) {
  const k = steps.length - 1
  return matchesCompound(el, steps[k].compound) && matchAncestry(el, steps, k)
}

export { ELEMENT_NODE, TEXT_NODE, COMMENT_NODE }
