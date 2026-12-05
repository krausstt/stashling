/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stashling collect`: the decisions made before a browser is touched. The live run itself needs
 * a real Chrome and a signed-in profile, which is what the command is for and a test cannot be.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { run } from '../src/run.js'
import { EXIT } from '../src/errors.js'
import { chromeArgs, defaultProfile, chromeCandidates, followIntervalMs, matchTarget, idsOfJsonl, FOLLOW_MIN_MINUTES, suspiciousDrop, DROP_LIMIT } from '../src/cmd-collect.js'
import { scrollAndSerialize } from '../../../extension/strategies/scroll-script.js'

test('[vision:tv-live-sync] --every follows a list politely: never more often than every 5 minutes, and only a number', () => {
  assert.equal(FOLLOW_MIN_MINUTES, 5)
  assert.equal(followIntervalMs('10'), 600_000)
  assert.equal(followIntervalMs('1'), 300_000, 'one minute is raised to five')
  assert.equal(followIntervalMs('0.01'), 300_000)
  for (const bad of ['', '0', '-3', 'often', undefined]) assert.equal(followIntervalMs(bad), null, String(bad))
})

test('[vision:tv-live-sync] --every reads the tab that already shows the list, whatever YouTube appended to its URL', () => {
  const targets = [
    { type: 'page', targetId: 'a', url: 'https://www.youtube.com/playlist?list=LL' },
    { type: 'service_worker', targetId: 'sw', url: 'https://www.youtube.com/playlist?list=WL' },
    { type: 'page', targetId: 'b', url: 'https://www.youtube.com/playlist?list=WL&pp=abc' },
    { type: 'page', targetId: 'c', url: 'https://www.youtube.com/playlist?list=WL' },
  ]
  assert.equal(matchTarget(targets, 'https://www.youtube.com/playlist?list=WL').targetId, 'b', 'the first page tab; a worker is not a tab')
  assert.equal(matchTarget(targets, 'https://www.youtube.com/watch?v=x'), null)
  assert.equal(matchTarget([{ type: 'page', targetId: 'm', url: 'https://www.kleinanzeigen.de/m-merkliste.html/' }], 'https://www.kleinanzeigen.de/m-merkliste.html').targetId, 'm', 'a trailing slash is the same page')
  assert.equal(matchTarget([{ type: 'page', targetId: 'x', url: 'not a url' }], 'https://www.youtube.com/'), null)
  assert.equal(matchTarget(targets, 'not a url'), null)
})

test('[vision:tv-live-sync] a list that shrinks by more than a fifth in one round is a partial read, not believed', () => {
  // Measured: a covered Stashling Chrome window read 100 of 655 rows (YouTube's first page).
  assert.equal(DROP_LIMIT, 0.8)
  assert.equal(suspiciousDrop(655, 100), true)
  assert.equal(suspiciousDrop(655, 600), false, 'a few removed: believed')
  assert.equal(suspiciousDrop(655, 524), false, 'exactly a fifth less: believed')
  assert.equal(suspiciousDrop(655, 523), true)
  assert.equal(suspiciousDrop(10, 0), false, 'a small list may really be emptied')
  assert.equal(suspiciousDrop(100, 200), false, 'growing is never suspicious')
})

test('[vision:tv-live-sync] the round report counts items by id; a torn line is skipped', () => {
  const ids = idsOfJsonl('{"type":"stashling-interchange"}\n{"type":"item","id":"youtube:a"}\n{"type":"item","id":"youtube:b"}\n{"type":"item"\n')
  assert.deepEqual([...ids], ['youtube:a', 'youtube:b'])
})

const io = () => {
  const out = []; const err = []
  return { io: { out: (s) => out.push(s), err: (s) => err.push(s), isTTY: false, env: {} }, out, err }
}

test('the profile is Stashling\'s own, outside synced folders, and overridable', () => {
  assert.equal(defaultProfile({ LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, 'win32'), 'C:\\Users\\x\\AppData\\Local\\stashling\\chrome-profile')
  assert.match(defaultProfile({ XDG_DATA_HOME: '/home/x/.local/share' }, 'linux'), /stashling[\\/]chrome-profile$/)
  assert.equal(defaultProfile({ STASHLING_PROFILE: '/srv/p' }, 'linux'), '/srv/p')
})

test('signing in starts a PLAIN browser; collecting adds the debugging port', () => {
  // Google may refuse to sign in a browser it can see is remote-controlled.
  const login = chromeArgs({ profile: '/p', debug: false, urls: ['https://www.youtube.com'] })
  assert.ok(!login.some((a) => a.startsWith('--remote-debugging')))
  assert.ok(login.includes('--user-data-dir=/p'))
  const live = chromeArgs({ profile: '/p', debug: true })
  assert.ok(live.includes('--remote-debugging-port=0'))
  // Never weaken the browser to make automation easier.
  for (const a of [...login, ...live]) assert.doesNotMatch(a, /no-sandbox|disable-web-security|enable-automation/)
})

test('[vision:tv-live-sync] a collecting Chrome keeps rendering when its window is covered; the sign-in window is left alone', () => {
  // Measured 2026-11-14: a covered window reported itself hidden and YouTube served 100 of 655 rows.
  const live = chromeArgs({ profile: '/p', debug: true })
  for (const f of ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']) assert.ok(live.includes(f), f)
  assert.ok(!chromeArgs({ profile: '/p', debug: false }).some((a) => a.includes('backgrounding')), 'a plain browser to sign in, as before')
})

test('STASHLING_CHROME wins; otherwise the usual install paths are tried', () => {
  assert.deepEqual(chromeCandidates({ STASHLING_CHROME: '/x/chrome' }, 'win32'), ['/x/chrome'])
  assert.ok(chromeCandidates({ ProgramFiles: 'C:\\Program Files' }, 'win32')[0].endsWith('chrome.exe'))
  assert.ok(chromeCandidates({}, 'linux').includes('/usr/bin/google-chrome-stable'))
})

test('the extension and the CLI inject the SAME scroll function', () => {
  const ext = readFileSync(new URL('../../../extension/strategies/dom-active-tab.js', import.meta.url), 'utf8')
  assert.match(ext, /import \{ scrollAndSerialize \} from '\.\/scroll-script\.js'/)
  assert.doesNotMatch(ext, /function scrollAndSerialize/, 'no second copy to drift')
  assert.doesNotMatch(scrollAndSerialize.toString(), /chrome\.|browser\./, 'self-contained: it is serialised into the page')
})

test('a live capture makes links absolute, as a saved page has them, without touching the page', async () => {
  // A live YouTube writes `/watch?v=…`; the connectors are written against saved pages, where the
  // browser's save absolutized every link. 0/653 live rows matched their saved copies before.
  // It works on the serialised text: cloning YouTube's custom elements ran their constructors and
  // navigated the live page away. A DOM method being called here at all would be that bug again.
  const live = '<html><body><a id="x" href="/watch?v=abc&amp;list=WL">v</a><a href="https://x.test/a"></a>'
    + '<a href="#top"></a><img src="//i.ytimg.com/vi/abc/hq.jpg"><a href="mailto:a@b.test"></a><a href="../up">u</a>'
    + '<p data-href="/not-a-link">/watch</p></body></html>'
  const saved = { document: globalThis.document, location: globalThis.location }
  globalThis.document = {
    baseURI: 'https://www.youtube.com/playlist?list=WL',
    title: 't',
    documentElement: { outerHTML: live, cloneNode: () => assert.fail('the live page must not be cloned') },
  }
  globalThis.location = { href: 'https://www.youtube.com/playlist?list=WL' }
  try {
    const r = await scrollAndSerialize(null, 0, 0, 0, 0, 0)
    assert.equal(r.html, '<html><body><a id="x" href="https://www.youtube.com/watch?v=abc&amp;list=WL">v</a><a href="https://x.test/a"></a>'
      + '<a href="#top"></a><img src="https://i.ytimg.com/vi/abc/hq.jpg"><a href="mailto:a@b.test"></a><a href="https://www.youtube.com/up">u</a>'
      + '<p data-href="/not-a-link">/watch</p></body></html>')
  } finally {
    globalThis.document = saved.document
    globalThis.location = saved.location
  }
})

test('the scroll is polled, so a sign-in iframe reloading mid-scroll does not abort it', async () => {
  // A signed-in YouTube reloads accounts.youtube.com/RotateCookiesPage under the page; Chrome then
  // rejected the one long awaited evaluate with "Inspected target navigated or closed".
  const calls = []
  let polls = 0
  const cdp = {
    async send(method, params) {
      calls.push(method)
      if (!/__stashlingCollect_\w+"\] \?\? null$/.test(params.expression)) return { result: { value: true } }
      polls++
      if (polls === 1) throw new Error('Runtime.evaluate: Inspected target navigated or closed')
      if (polls === 2) return { result: { value: { done: false } } }
      return { result: { value: { done: true, r: { rowsSeen: 3, html: '<x>' } } } }
    },
  }
  const { runInPage } = await import('../src/cmd-collect.js')
  const r = await runInPage({ cdp, sessionId: 's', call: '1', timeoutMs: 5000, pollMs: 1 })
  assert.deepEqual(r, { rowsSeen: 3, html: '<x>' })
  assert.equal(polls, 3)

  // A reload takes the marker with it: start over, a bounded number of times (YouTube reloads the
  // playlist once after opening it).
  let starts = 0
  let reloaded = false
  const once = {
    async send(m, p) {
      if (!/\?\? null$/.test(p.expression)) { starts++; return { result: { value: true } } }
      if (!reloaded) { reloaded = true; return { result: { value: null } } }
      return { result: { value: { done: true, r: { rowsSeen: 1 } } } }
    },
  }
  assert.deepEqual(await runInPage({ cdp: once, sessionId: 's', call: '1', timeoutMs: 10_000, pollMs: 1 }), { rowsSeen: 1 })
  assert.equal(starts, 2, 'started again on the new document')
  // A page that keeps navigating fails, said as such.
  const gone = { async send(m, p) { return { result: { value: /\?\? null$/.test(p.expression) ? null : 'x' } } } }
  await assert.rejects(runInPage({ cdp: gone, sessionId: 's', call: '1', timeoutMs: 20_000, pollMs: 1, restarts: 1 }), /kept navigating/)

  // A script that died while the document was swapped gets the same bounded second chance.
  let tries = 0
  const flaky = {
    async send(m, p) {
      if (!/\?\? null$/.test(p.expression)) { tries++; return { result: { value: true } } }
      return { result: { value: tries < 2 ? { done: true, error: "Cannot read properties of null (reading 'scrollHeight')" } : { done: true, r: { rowsSeen: 2 } } } }
    },
  }
  assert.deepEqual(await runInPage({ cdp: flaky, sessionId: 's', call: '1', timeoutMs: 20_000, pollMs: 1 }), { rowsSeen: 2 })
  const broken = { async send(m, p) { return { result: { value: /\?\? null$/.test(p.expression) ? { done: true, error: 'boom' } : true } } } }
  await assert.rejects(runInPage({ cdp: broken, sessionId: 's', call: '1', timeoutMs: 20_000, pollMs: 1, restarts: 1 }), /page threw: boom/, 'a script that keeps failing fails')
})

test('parse points a URL at collect instead of failing to read it', async () => {
  const c = io()
  const code = await run(['parse', 'https://www.youtube.com/playlist?list=WL'], c.io)
  assert.equal(code, EXIT.USAGE)
  assert.match(c.err.join(''), /stashling collect https:\/\/www\.youtube\.com\/playlist\?list=WL/)
})
