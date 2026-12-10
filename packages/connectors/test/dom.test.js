/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHtml } from '../src/_shared/dom.js'

const tags = (els) => els.map((e) => e.tagName.toLowerCase() + (e.id ? `#${e.id}` : ''))

test('builds a tree with void elements and nested markup', () => {
  const doc = parseHtml('<!DOCTYPE html><html><body><div id="a"><img src="x.png"><p>hi <b>there</b></p></div></body></html>')
  const div = doc.querySelector('#a')
  assert.equal(div.children.length, 2)
  assert.equal(div.querySelector('img').getAttribute('src'), 'x.png')
  assert.equal(div.querySelector('p').textContent, 'hi there')
  assert.equal(doc.body.tagName, 'BODY')
})

test('script bodies are raw: no tags parsed, no entities decoded', () => {
  // JSON-LD containing "&amp;" must reach JSON.parse exactly as the page wrote it.
  const doc = parseHtml('<div><script type="application/ld+json">{"t":"a < b &amp; <c>"}</script><span>x</span></div>')
  const s = doc.querySelector('script[type="application/ld+json"]')
  assert.equal(s.textContent, '{"t":"a < b &amp; <c>"}')
  assert.equal(doc.querySelectorAll('c').length, 0)
  assert.equal(doc.querySelector('span').textContent, 'x')
})

test('attribute quoting styles and entity decoding', () => {
  const doc = parseHtml(`<a href="/s-anzeige/x?a=1&amp;b=2" data-x='y z' data-n=5 hidden title="5 &gt; 4">t</a>`)
  const a = doc.querySelector('a')
  assert.equal(a.getAttribute('href'), '/s-anzeige/x?a=1&b=2')
  assert.equal(a.getAttribute('data-x'), 'y z')
  assert.equal(a.getAttribute('data-n'), '5')
  assert.equal(a.getAttribute('hidden'), '')
  assert.equal(a.getAttribute('title'), '5 > 4')
  assert.equal(a.getAttribute('missing'), null)
})

test('a ">" inside a quoted attribute does not end the tag', () => {
  const doc = parseHtml('<div data-x="a>b"><span>in</span></div>')
  assert.equal(doc.querySelector('div').getAttribute('data-x'), 'a>b')
  assert.equal(doc.querySelector('div span').textContent, 'in')
})

test('self-closing svg children do not swallow their siblings', () => {
  const doc = parseHtml('<li><svg data-title="trashOutline"><path d="M0"/></svg><span>Entfernen</span></li>')
  assert.equal(doc.querySelector('svg').children.length, 1)
  assert.equal(doc.querySelector('li > span').textContent, 'Entfernen')
})

test('a block element implicitly closes an open <p>', () => {
  const doc = parseHtml('<article><p>one<div>two</div></article>')
  const p = doc.querySelector('p')
  assert.equal(p.textContent, 'one')
  assert.equal(doc.querySelector('article > div').textContent, 'two')
})

test('a new <li> implicitly closes the open one', () => {
  const doc = parseHtml('<ul><li>a<li>b<li>c</ul>')
  assert.deepEqual(doc.querySelectorAll('li').map((l) => l.textContent), ['a', 'b', 'c'])
})

test('an unmatched end tag is ignored, as a browser ignores it', () => {
  const doc = parseHtml('<div><span>a</em></span>b</div>')
  assert.equal(doc.querySelector('div').textContent, 'ab')
})

test('comments are in the tree but not in textContent', () => {
  // Astro emits <!--[--> / <!--$--> markers between text fragments; they must not leak into
  // a title.
  const doc = parseHtml('<h2><a>Mac<!--$-->Book</a></h2>')
  assert.equal(doc.querySelector('a').textContent, 'MacBook')
  assert.equal(doc.querySelector('a').childNodes.length, 3)
})

test('descendant matching backtracks past a nearer non-matching ancestor', () => {
  // The nearest .b ancestor of the span is OUTSIDE any .a; the further one is inside. A greedy
  // matcher stops at the nearest and wrongly reports no match.
  const doc = parseHtml('<div class="b"><div class="a"><div class="b"><div class="b-not"><span id="t"></span></div></div></div></div>')
  assert.deepEqual(tags(doc.querySelectorAll('.a .b span')), ['span#t'])
  const doc2 = parseHtml('<div class="a"><div class="b"><div class="x"><div class="b"><span id="t"></span></div></div></div></div>')
  assert.deepEqual(tags(doc2.querySelectorAll('.a .b .x .b span')), ['span#t'])
})

test('child combinator is strict about the direct parent', () => {
  const doc = parseHtml('<ul><li><span id="direct"></span><b><span id="nested"></span></b></li></ul>')
  assert.deepEqual(tags(doc.querySelectorAll('li > span')), ['span#direct'])
})

test('attribute operators', () => {
  const doc = parseHtml(`
    <a id="1" href="https://www.kleinanzeigen.de/s-anzeige/x/123"></a>
    <a id="2" href="/s-suche"></a>
    <svg id="3" data-title="adDisabled"></svg>
    <p id="4" class="aditem-main--middle--price x"></p>
    <i id="5" lang="de-DE"></i>`)
  assert.deepEqual(doc.querySelectorAll('a[href*="/s-anzeige/"]').map((e) => e.id), ['1'])
  assert.deepEqual(doc.querySelectorAll('a[href^="/s-"]').map((e) => e.id), ['2'])
  assert.deepEqual(doc.querySelectorAll('a[href$="123"]').map((e) => e.id), ['1'])
  assert.deepEqual(doc.querySelectorAll('svg[data-title="adDisabled"]').map((e) => e.id), ['3'])
  assert.deepEqual(doc.querySelectorAll('p[class*="price"]').map((e) => e.id), ['4'])
  assert.deepEqual(doc.querySelectorAll('[class~="x"]').map((e) => e.id), ['4'])
  assert.deepEqual(doc.querySelectorAll('[lang|="de"]').map((e) => e.id), ['5'])
  assert.deepEqual(doc.querySelectorAll('[data-title]').map((e) => e.id), ['3'])
})

test('an empty substring operator matches nothing, as in CSS', () => {
  const doc = parseHtml('<a href="x"></a>')
  assert.equal(doc.querySelectorAll('a[href*=""]').length, 0)
})

test('comma lists return document order without duplicates', () => {
  const doc = parseHtml('<article class="aditem" data-adid="1"></article><div data-adid="2"></div><article id="3"></article>')
  const got = doc.querySelectorAll('article.aditem, [data-adid], article')
  assert.equal(got.length, 3)
  assert.deepEqual(got.map((e) => e.getAttribute('data-adid') ?? e.id), ['1', '2', '3'])
})

test('querySelectorAll on an element excludes the element itself', () => {
  const doc = parseHtml('<article><article id="inner"></article></article>')
  const outer = doc.querySelector('article')
  assert.deepEqual(outer.querySelectorAll('article').map((e) => e.id), ['inner'])
})

test('closest includes the element itself, and walks up', () => {
  const doc = parseHtml('<li data-adid="9"><button><span id="s">x</span></button></li>')
  const s = doc.querySelector('#s')
  assert.equal(s.closest('button, a').tagName, 'BUTTON')
  assert.equal(s.closest('[data-adid]').getAttribute('data-adid'), '9')
  assert.equal(s.closest('span').id, 's')
  assert.equal(s.closest('table'), null)
})

test('compareDocumentPosition: following, preceding, contained', () => {
  const doc = parseHtml('<div><h2 id="h"><a id="a">t</a></h2><p id="p">x</p></div>')
  const h = doc.querySelector('#h')
  const p = doc.querySelector('#p')
  const a = doc.querySelector('#a')
  assert.ok(h.compareDocumentPosition(p) & 4, 'p follows h')
  assert.ok(p.compareDocumentPosition(h) & 2, 'h precedes p')
  assert.ok(h.compareDocumentPosition(a) & 16, 'a is contained by h')
  assert.ok(h.contains(a))
  assert.ok(!h.contains(p))
})

test('classList, firstElementChild, parentElement', () => {
  const doc = parseHtml('<div class="aditem  x"><!--c--> <span>s</span></div>')
  const div = doc.querySelector('div')
  assert.ok(div.classList.contains('aditem'))
  assert.ok(!div.classList.contains('adit'))
  assert.equal(div.firstElementChild.tagName, 'SPAN')
  assert.equal(div.firstElementChild.parentElement, div)
})

test('an unsupported selector throws instead of matching nothing', () => {
  const doc = parseHtml('<p></p>')
  assert.throws(() => doc.querySelectorAll('p:not(.x)'), /unsupported selector/)
  assert.throws(() => doc.querySelectorAll('p + p'), /unsupported selector/)
})

test('outerHTML is the verbatim source slice, not a re-serialisation', () => {
  const src = `<ul><li data-adid='1'><a href="/s-anzeige/x/1" >A &amp; B</a></li><li data-adid="2">two</li></ul>`
  const doc = parseHtml(src)
  const [a, b] = doc.querySelectorAll('li')
  assert.equal(a.outerHTML, `<li data-adid='1'><a href="/s-anzeige/x/1" >A &amp; B</a></li>`)
  assert.equal(b.outerHTML, '<li data-adid="2">two</li>')
  assert.equal(doc.querySelector('a').outerHTML, '<a href="/s-anzeige/x/1" >A &amp; B</a>')
})

test('outerHTML of implicitly closed and unclosed elements', () => {
  const doc = parseHtml('<ul><li>a<li>b</ul><p>open')
  const [a, b] = doc.querySelectorAll('li')
  assert.equal(a.outerHTML, '<li>a')
  assert.equal(b.outerHTML, '<li>b')
  assert.equal(doc.querySelector('p').outerHTML, '<p>open')
  assert.equal(parseHtml('<img src="x"><br/>').querySelector('br').outerHTML, '<br/>')
})

test('a lone "<" in text survives as text', () => {
  const doc = parseHtml('<p>1 < 2 and 3<4</p>')
  assert.equal(doc.querySelector('p').textContent, '1 < 2 and 3<4')
})
