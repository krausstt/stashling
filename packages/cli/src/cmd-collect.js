/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `stashling collect <url>` — the live counterpart of `parse`: open the page in a real Chrome you
 * are logged into, scroll it the way the extension does, and run the same connector over what
 * rendered.
 *
 * WHY A PROFILE OF ITS OWN. Chrome 136+ refuses DevTools control of the default profile, and a
 * profile in use by your everyday Chrome cannot be opened twice. So Stashling keeps one profile
 * (default: %LOCALAPPDATA%\stashling\chrome-profile, ~/.local/share/stashling/chrome-profile)
 * and you sign in to each site in it ONCE; the cookies live on disk, and every later run is
 * already logged in. It is the same arrangement as the edge box, minus the box.
 *
 * WHY SIGN-IN HAPPENS WITHOUT DEVTOOLS. Google in particular may refuse to sign in a browser it
 * can see is remote-controlled. `--login` therefore starts the profile as a plain browser, with
 * no debugging port, for you to sign in; `collect` starts it with one afterwards. If a run lands
 * on a login wall anyway, it waits in the open window for you to finish rather than failing.
 *
 * It never types a password and never solves a challenge — a CAPTCHA is yours to pass.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile, writeFile, mkdtemp, rm, rename } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadRegistry, requireConnector } from './registry.js'
import { UsageError, EXIT } from './errors.js'
import parse from './cmd-parse.js'
import { scrollAndSerialize } from '../../../extension/strategies/scroll-script.js'
import { Cdp, discover, evaluate } from '../../../hosts/edge-linux/driver/cdp.mjs'
import { openPage, blockedBy } from '../../../hosts/edge-linux/driver/collect.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const EXAMPLE_CONFIG = path.resolve(HERE, '../../../hosts/edge-linux/stashling.example.json')

/** Where Chrome usually is. STASHLING_CHROME wins over all of them. */
export function chromeCandidates(env = process.env, platform = process.platform) {
  if (env.STASHLING_CHROME) return [env.STASHLING_CHROME]
  if (platform === 'win32') {
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
      .filter(Boolean).map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  return ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/opt/google/chrome/chrome', '/usr/bin/chromium']
}

/** The profile Stashling signs in with, outside every repository and every synced folder. */
export function defaultProfile(env = process.env, platform = process.platform) {
  if (env.STASHLING_PROFILE) return env.STASHLING_PROFILE
  // The path rules of the platform asked about, not of the one running: CI on Linux checks the
  // Windows answer too, and path.join there would write '/'.
  if (platform === 'win32' && env.LOCALAPPDATA) return path.win32.join(env.LOCALAPPDATA, 'stashling', 'chrome-profile')
  const base = env.XDG_DATA_HOME || path.join(homedir(), platform === 'darwin' ? 'Library/Application Support' : '.local/share')
  return path.join(base, 'stashling', 'chrome-profile')
}

/** The flags for a Stashling Chrome. With a debugging port only when something will drive it. */
export function chromeArgs({ profile, debug, urls = [] }) {
  return [
    `--user-data-dir=${profile}`,
    ...(debug ? ['--remote-debugging-port=0'] : []),
    // A collecting window is often covered by the human's own windows. Chrome then reports the
    // page hidden and YouTube loads only its first 100 rows (measured: 655 -> 100). These keep
    // a covered window rendering. Performance switches only; nothing about security changes.
    ...(debug ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    // Tall, so a virtualized list materialises more rows per scroll step.
    '--window-size=1280,1600',
    ...urls,
  ]
}

function findChrome(io) {
  const found = chromeCandidates().find((p) => existsSync(p))
  if (!found) {
    throw new UsageError('cannot find Google Chrome', {
      hint: `looked in: ${chromeCandidates().join(', ')} — set STASHLING_CHROME to its path`,
    })
  }
  return found
}

function launch(chrome, args) {
  const child = spawn(chrome, args, { detached: true, stdio: 'ignore' })
  child.unref()
  return child
}

async function blockedPatterns() {
  try { return JSON.parse(await readFile(EXAMPLE_CONFIG, 'utf8')).blockedUrlPatterns ?? [] } catch { return [] }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Is the page showing the list, or a sign-in? Two signals, because sites disagree on how they
 * say "not signed in": Kleinanzeigen and Google REDIRECT to a login URL; YouTube's Watch Later
 * stays on the playlist URL and simply renders no rows. So: wait while the tab is on a wall, on
 * another host, or shows zero of the connector's own row elements — and once the human has
 * signed in and the tab is back on the site, ask for the page again.
 */
async function readyOrWait({ cdp, sessionId, url, scope, patterns, waitS, io }) {
  const host = new URL(url).host
  const rows = scope ? `document.querySelectorAll(${JSON.stringify(scope)}).length` : '1'
  const look = () => evaluate(cdp, sessionId, `({ href: location.href, rows: ${rows} })`, { awaitPromise: false })
    .catch(() => ({ href: '', rows: 0 }))
  await sleep(2500)   // a list renders after load
  let s = await look()
  if (!blockedBy(s.href, patterns) && s.rows > 0) return true

  io.err(`stashling: ${host} shows no list yet — if you are not signed in, sign in in the Chrome window that just opened (waiting up to ${waitS}s)\n`)
  const until = Date.now() + waitS * 1000
  let lastNav = Date.now()
  while (Date.now() < until) {
    await sleep(3000)
    s = await look()
    const onSite = (() => { try { return new URL(s.href).host === host } catch { return false } })()
    if (onSite && !blockedBy(s.href, patterns) && s.rows > 0) return true
    // Back on the site after signing in, but not on the list: ask for it again, not too often.
    if (onSite && !blockedBy(s.href, patterns) && Date.now() - lastNav > 15_000) {
      await cdp.send('Page.navigate', { url }, { sessionId }).catch(() => {})
      lastNav = Date.now()
    }
  }
  return false
}

/**
 * Run the scroll in the page and poll for its result, instead of one long awaited evaluate.
 *
 * A signed-in YouTube reloads hidden sign-in iframes (accounts.youtube.com/RotateCookiesPage,
 * studio.youtube.com/persist_identity) every half minute or so, and Chrome then rejects a
 * pending `awaitPromise` evaluate with "Inspected target navigated or closed" — although the
 * list page itself never moved. Short polls survive that; a real navigation of the page does
 * not, because it takes the marker with it, and that is reported as such.
 */
export async function runInPage({ cdp, sessionId, call, timeoutMs, pollMs = 1500, restarts = 2 }) {
  const key = `__stashlingCollect_${Date.now().toString(36)}`
  const start = () => evaluate(cdp, sessionId, `(() => { window[${JSON.stringify(key)}] = { done: false };`
    + ` Promise.resolve().then(() => ${call}).then((r) => { window[${JSON.stringify(key)}] = { done: true, r } },`
    + ` (e) => { window[${JSON.stringify(key)}] = { done: true, error: String(e?.message ?? e) } }); return true })()`,
  { awaitPromise: false })
  await start()
  const until = Date.now() + timeoutMs
  let misses = 0
  let left = restarts
  while (Date.now() < until) {
    await sleep(pollMs)
    let st
    try {
      st = await evaluate(cdp, sessionId, `window[${JSON.stringify(key)}] ?? null`, { awaitPromise: false, timeoutMs: 30_000 })
    } catch {
      if (++misses > 10) throw new Error('lost the page while it scrolled (it kept navigating)')
      continue   // a frame reloaded under the poll; ask again
    }
    if (st === null) {
      // A new document. A signed-in YouTube reloads the playlist once, ~10 s after it opened
      // (measured 2026-11-04: same URL, a fresh performance.timeOrigin). Start over on it —
      // a bounded number of times, so a page that keeps navigating still fails.
      if (left-- > 0) { await sleep(2500); await start().catch(() => {}); continue }
      const where = await evaluate(cdp, sessionId, 'location.href', { awaitPromise: false }).catch(() => null)
      throw new Error(`the page kept navigating while it scrolled — nothing collected (now ${where ?? 'unknown'})`)
    }
    if (st.done) {
      if (st.error) {
        // A script that died while the document was being replaced ("Cannot read properties of
        // null (reading 'scrollHeight')", seen on a reloaded Watch Later tab) gets the same
        // bounded second chance as a vanished marker.
        if (left-- > 0) { await sleep(2500); await start().catch(() => {}); continue }
        throw new Error(`page threw: ${st.error}`)
      }
      return st.r
    }
  }
  throw new Error(`the page did not finish within ${Math.round(timeoutMs / 1000)}s`)
}

/** `--every N`: minutes between reads, never more often than every 5 minutes. */
export const FOLLOW_MIN_MINUTES = 5
export function followIntervalMs(every) {
  const n = Number(every)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.max(FOLLOW_MIN_MINUTES, n) * 60_000
}

/**
 * The open tab showing `url`, if there is one: same host and path, and every query parameter of
 * the asked URL present with the same value ("list=WL"), whatever else YouTube appended.
 */
export function matchTarget(targets, url) {
  let want
  try { want = new URL(url) } catch { return null }
  return (targets ?? []).find((t) => {
    if (t.type !== 'page') return false
    let u
    try { u = new URL(t.url) } catch { return false }
    if (u.host !== want.host || u.pathname.replace(/\/$/, '') !== want.pathname.replace(/\/$/, '')) return false
    for (const [k, v] of want.searchParams) if (u.searchParams.get(k) !== v) return false
    return true
  }) ?? null
}

/**
 * Is a new read too small to believe? A list that "shrank" by more than a fifth in one round is
 * far more likely a partial read — a covered or minimised window loads only YouTube's first page
 * of 100 rows (measured 2026-11-14: 655 → 100) — than an owner who emptied it. A false removal
 * is worse than a missed one, so such a read does not replace the file. Small lists (under 20)
 * are believed.
 */
export const DROP_LIMIT = 0.8
export function suspiciousDrop(prevCount, nextCount) {
  return prevCount >= 20 && nextCount < prevCount * DROP_LIMIT
}

/** The ids in a jsonl the connector wrote, for "+3 / −1" between two reads. */
export function idsOfJsonl(text) {
  const ids = new Set()
  for (const line of String(text ?? '').split('\n')) {
    if (!line.startsWith('{')) continue
    try { const r = JSON.parse(line); if (r?.type === 'item' && r.id) ids.add(r.id) } catch { /* skip */ }
  }
  return ids
}

/** Reload an attached tab and wait for its load event (the box's openPage does the same for a new one). */
async function reloadTab(cdp, sessionId, timeoutMs = 60_000) {
  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(new Error(`reload timed out after ${timeoutMs}ms`)) }, timeoutMs)
    const off = cdp.on('Page.loadEventFired', (_p, sid) => {
      if (sid && sid !== sessionId) return
      clearTimeout(timer)
      off()
      resolve()
    })
  })
  loaded.catch(() => {})
  await cdp.send('Page.reload', { ignoreCache: false }, { sessionId })
  await loaded
}

/** Write `text` to `file` so a reader never sees half of it: a temporary file, then a rename. */
async function writeAtomic(file, text) {
  const tmpFile = `${file}.${process.pid}.tmp`
  await writeFile(tmpFile, text)
  for (let i = 0; ; i += 1) {
    try { await rename(tmpFile, file); return } catch (err) {
      // Windows refuses a rename onto a file another process has open for a moment (a reader).
      if (i >= 10) { await rm(tmpFile, { force: true }).catch(() => {}); throw err }
      await sleep(200)
    }
  }
}

export default {
  name: 'collect',
  summary: 'open a page in your own logged-in Chrome, scroll it, and parse what rendered',
  usage: 'stashling collect <url> [--login] [--connector <id>] [--jsonl <out>] [--json] [--profile <dir>] [--scroll-ms N] [--wait-login S] [--keep-open] [--every MIN]',
  options: {
    every: { type: 'string' },
    login: { type: 'boolean' },
    connector: { type: 'string' },
    jsonl: { type: 'string' },
    json: { type: 'boolean' },
    limit: { type: 'string' },
    profile: { type: 'string' },
    'scroll-ms': { type: 'string' },
    'wait-login': { type: 'string' },
    'keep-open': { type: 'boolean' },
    'save-html': { type: 'string' },
  },
  help: `First time, sign in (a normal Chrome window opens on Stashling's own profile):
  stashling collect --login https://www.youtube.com https://www.kleinanzeigen.de https://makerworld.com

Then, as often as you like — already signed in:
  stashling collect "https://www.youtube.com/playlist?list=WL" --jsonl watch-later.jsonl

The page must stay visible while it scrolls: a virtualized list only renders rows near a
visible viewport, so a minimised window under-collects (and says so: settled / rowsSeen).
Close the Stashling Chrome before --login if it is still open.

--scroll-ms     scroll budget, overriding the connector's (MakerWorld declares none: it reads
                what the page shows; pass e.g. --scroll-ms 60000 to scroll your likes)
--wait-login    seconds to wait on a login wall for you to sign in (default 300)
--keep-open     leave the window open afterwards
--every MIN     follow the list: keep its tab open and read it again every MIN minutes (at least
                ${FOLLOW_MIN_MINUTES}), replacing --jsonl each time. A tab already showing the URL is reused.
                A login wall or a challenge after the first round stops it.
                  stashling collect "https://www.youtube.com/playlist?list=WL" --jsonl wl.jsonl --every 10
--save-html     also keep the captured page (it is your history: keep it out of repositories)
--profile       the Chrome profile (default ${defaultProfile()})`,

  async run({ values, positionals, io }) {
    const urls = positionals
    if (!urls.length) throw new UsageError('a URL is required', { hint: 'usage: stashling collect <url>' })
    const profile = values.profile ?? defaultProfile()
    mkdirSync(profile, { recursive: true })
    const chrome = findChrome(io)

    if (values.login) {
      launch(chrome, chromeArgs({ profile, debug: false, urls }))
      io.out(`Opened Chrome on the Stashling profile (${profile}).\n`
        + 'Sign in to each site there, tick "stay signed in", then CLOSE that window.\n'
        + 'From then on `stashling collect <url>` is already signed in.\n')
      return EXIT.OK
    }
    if (urls.length > 1) throw new UsageError('collect takes one URL at a time (--login takes several)')
    const url = urls[0]

    const reg = await loadRegistry()
    const connector = values.connector ? await requireConnector(values.connector) : reg.connectorFor(url)
    if (!connector) {
      throw new UsageError(`no bundled connector claims ${url}`, { hint: `bundled: ${reg.connectors.map((c) => c.id).join(', ')}` })
    }

    // Reuse a Stashling Chrome that is already running with a debugging port; otherwise start one.
    let found = await discover(profile, { timeoutMs: 1500 })
    let launched = false
    if (!found.ok) {
      launch(chrome, chromeArgs({ profile, debug: true, urls: ['about:blank'] }))
      launched = true
      found = await discover(profile, { timeoutMs: 30_000 })
      if (!found.ok) {
        throw new UsageError('Chrome started but its DevTools port never answered', {
          hint: 'is a Stashling Chrome from --login still open? Close it and run again',
        })
      }
    }
    const cdp = await new Cdp(found.wsUrl, { defaultTimeoutMs: 60_000 }).open()
    const acq = connector.acquisition ?? {}
    const patterns = await blockedPatterns()

    /**
     * One read of the list. `tab` reuses an open tab (follow mode) instead of opening one;
     * `waitS` is how long a login wall is waited out (0: not at all).
     * @returns {Promise<{code:number, ids?:Set<string>, rows?:number, tab?:object}>}
     */
    const readOnce = async ({ tab = null, waitS, out }) => {
      let tmp = null
      let { targetId, sessionId } = tab ?? {}
      try {
        if (targetId) {
          if (!sessionId) {
            // To the front FIRST: Chrome freezes a background tab, and a frozen tab answers no
            // DevTools command (measured: Page.enable timed out after 60 s on such a tab).
            await cdp.send('Target.activateTarget', { targetId })
            sessionId = await cdp.attach(targetId)
            await cdp.send('Page.enable', {}, { sessionId })
            await cdp.send('Runtime.enable', {}, { sessionId })
          }
          await reloadTab(cdp, sessionId)
        } else {
          ({ targetId, sessionId } = await openPage(cdp, url, 60_000))
        }
        await cdp.send('Target.activateTarget', { targetId })
        await cdp.send('Page.bringToFront', {}, { sessionId })
        // A minimised window renders nothing new: restore it (a covered one is the human's to uncover).
        try {
          const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId })
          await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
        } catch { /* not every Chrome answers this; the visibility check below still warns */ }

        // A login wall is the normal state of a fresh profile. Wait in the open window for the
        // human, then go back to the page that was asked for.
        if (!(await readyOrWait({ cdp, sessionId, url, scope: acq.scope, patterns, waitS, io }))) {
          io.err('stashling: still not signed in, or a challenge — nothing collected. Sign in once with: '
            + `stashling collect --login ${new URL(url).origin}\n`)
          return { code: EXIT.FAILURE, tab: { targetId, sessionId } }
        }

        const visibility = await evaluate(cdp, sessionId, 'document.visibilityState', { awaitPromise: false }).catch(() => null)
        if (visibility === 'hidden') {
          io.err('stashling: the page reports itself hidden (window covered or minimised) — a virtualized list will under-collect; uncover the Stashling Chrome window\n')
        }
        const scroll = acq.autoScroll ?? null
        const maxMs = values['scroll-ms'] ? Number(values['scroll-ms']) : (scroll ? Number(scroll.maxMs) || 0 : 0)
        const [stepMin, stepMax] = acq.throttleMs ?? [400, 1200]
        io.err(`stashling: reading ${url}${maxMs ? ` (scrolling up to ${Math.round(maxMs / 1000)}s — keep the window visible)` : ''}\n`)
        const call = `(${scrollAndSerialize.toString()})(${JSON.stringify(acq.scope ?? null)}, ${maxMs}, `
          + `${scroll ? Number(scroll.settleMs) || 1000 : 1200}, ${scroll ? Number(scroll.stableRounds) || 3 : 3}, ${stepMin}, ${stepMax})`
        const res = await runInPage({ cdp, sessionId, call, timeoutMs: maxMs + 90_000 })
        io.err(`stashling: ${res.rowsSeen} rows rendered, ${res.settled ? 'list settled' : `stopped: ${res.stoppedBecause}`}, ${Math.round(res.scrolledMs / 1000)}s\n`)

        if (values['save-html']) await writeFile(values['save-html'], res.html)
        const dir = await mkdtemp(path.join(tmpdir(), 'stashling-collect-'))
        tmp = path.join(dir, 'page.html')
        await writeFile(tmp, res.html)
        if (!tab && !values['keep-open'] && !values.every) await cdp.send('Target.closeTarget', { targetId }).catch(() => {})

        const code = await parse.run({
          values: { connector: connector.id, url: res.url || url, jsonl: out ?? values.jsonl, json: values.json, limit: values.limit },
          positionals: [tmp], io,
        })
        return { code, rows: res.rowsSeen, settled: res.settled, tab: { targetId, sessionId } }
      } finally {
        if (tmp) await rm(path.dirname(tmp), { recursive: true, force: true }).catch(() => {})
      }
    }

    const every = values.every ? followIntervalMs(values.every) : null
    if (values.every && !every) throw new UsageError('--every takes a number of minutes', { hint: 'e.g. --every 10' })
    if (every && !values.jsonl) throw new UsageError('--every needs --jsonl <file>: that file is what follows the list')
    try {
      if (!every) return (await readOnce({ waitS: Number(values['wait-login'] ?? 300) })).code
      return await follow({ cdp, url, every, file: values.jsonl, readOnce, io, waitS: Number(values['wait-login'] ?? 300) })
    } finally {
      // Closing through the protocol lets Chrome flush its cookie store — the whole point of the
      // profile is that the next run is still signed in.
      if (launched && !values['keep-open'] && !every) await cdp.send('Browser.close').catch(() => {})
      cdp.close()
    }
  },
}

/**
 * `--every N`: keep the list's tab open in the Stashling Chrome and read it again every N
 * minutes, replacing --jsonl each time in one step (a reader — the TV server — never sees half a
 * file). The tab is found by its URL, so a Watch Later tab you opened yourself in that window is
 * the one that is read; otherwise one is opened and left open.
 *
 * Polite by construction: one tab, one reload per round, at least 5 minutes apart. A login wall
 * or a challenge on a later round STOPS the loop — it is never retried in a loop; only the first
 * round waits for you to sign in.
 */
async function follow({ cdp, url, every, file, readOnce, io, waitS }) {
  let stop = false
  let wake = null
  const onSignal = () => { stop = true; wake?.() }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  // What the file already says is the baseline, so a partial first read cannot empty it either.
  let prev = null
  try { const ids = idsOfJsonl(await readFile(file, 'utf8')); if (ids.size) prev = ids } catch { /* no file yet */ }
  let tab = null
  let round = 0
  const failed = new Set()    // tabs that did not answer once: not tried again
  try {
    while (!stop) {
      round += 1
      if (!tab) {
        const targets = (await cdp.send('Target.getTargets')).targetInfos.filter((t) => !failed.has(t.targetId))
        const found = matchTarget(targets, url)
        if (found) { tab = { targetId: found.targetId }; io.err(`stashling: following the open tab ${found.url}\n`) }
      }
      const tmpOut = `${file}.round.tmp`
      let r
      try {
        r = await readOnce({ tab, waitS: round === 1 ? waitS : 0, out: tmpOut })
      } catch (err) {
        // The tab was closed by hand, or Chrome restarted it: open a fresh one next round.
        io.err(`stashling: round ${round} failed (${err.message}) — trying a fresh tab next time\n`)
        if (tab?.targetId) failed.add(tab.targetId)
        tab = null
        r = { code: EXIT.FAILURE, transient: true }
      }
      if (r.code !== EXIT.OK && !r.transient) {
        io.err('stashling: stopped following. A login wall or a challenge is yours to pass; start again afterwards.\n')
        return r.code
      }
      if (r.code === EXIT.OK) {
        tab = r.tab
        const text = await readFile(tmpOut, 'utf8')
        await rm(tmpOut, { force: true }).catch(() => {})
        const ids = idsOfJsonl(text)
        if (prev && suspiciousDrop(prev.size, ids.size)) {
          io.err(`stashling: round ${round}: only ${ids.size} items where there were ${prev.size} — probably a partial read `
            + '(is the Stashling Chrome window covered or minimised?). Kept the previous list.\n')
        } else {
          await writeAtomic(file, text)
          const added = prev ? [...ids].filter((i) => !prev.has(i)).length : 0
          const removed = prev ? [...prev].filter((i) => !ids.has(i)).length : 0
          io.err(`stashling: round ${round} at ${new Date().toLocaleTimeString()}: ${ids.size} items${prev ? ` (+${added} / −${removed})` : ''}${r.settled === false ? ' — the list did not settle, it may be partial' : ''}\n`)
          prev = ids
        }
      }
      if (stop) break
      io.err(`stashling: next read in ${Math.round(every / 60_000)} min (Ctrl+C stops)\n`)
      // NOT unref'd: this timer is what keeps the process alive between rounds (an unref'd one
      // let Node exit with "unsettled top-level await", code 13, after the first round).
      await new Promise((resolve) => { wake = resolve; setTimeout(resolve, every) })
      wake = null
    }
    return EXIT.OK
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
}
