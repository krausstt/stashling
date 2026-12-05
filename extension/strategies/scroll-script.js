/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The function both live hosts inject into a logged-in page: scroll a virtualized list until the
 * row count stops growing, then hand back the rendered DOM. The extension injects it with
 * `chrome.scripting.executeScript` (dom-active-tab.js); `stashling collect` evaluates its source
 * over the DevTools protocol. One file, so the two can never scroll differently.
 *
 * It must be entirely self-contained — it is serialised across a process boundary, so it closes
 * over nothing and receives everything as arguments. No `chrome.*` here either: the CLI imports
 * this module in Node.
 */
export function scrollAndSerialize(scope, maxMs, settleMs, stableRounds, stepMin, stepMax) {
  return new Promise((resolve) => {
    const countRows = () => {
      if (!scope) return 0
      // Count OPEN TAGS via the live DOM rather than a substring of the HTML: on the measured
      // page the bare element name appears 12,804 times as a CSS scope token and only 582 times
      // as an element.
      try {
        return document.getElementsByTagName(scope).length
          || document.querySelectorAll(scope).length
      } catch {
        return document.getElementsByTagName(scope).length
      }
    }

    const started = Date.now()
    let last = countRows()
    let stable = 0
    let stoppedBecause = 'settled'

    // A saved page ("Save page as") has every link absolute; a live DOM keeps them as authored —
    // YouTube writes `/watch?v=…`. Connectors are written against saved pages, so the live
    // capture absolutizes too — in the serialised TEXT. Not in a cloned DOM: cloning YouTube's
    // custom elements runs their constructors, and on 2026-11-04 that navigated the live page
    // away mid-capture. A string cannot run anything, and the user's page is not touched.
    // outerHTML always double-quotes attribute values, so the pattern is exact.
    const serialize = () => document.documentElement.outerHTML.replace(
      /(\s(?:href|src)=")((?:\/|\.\.?\/|\?)[^"]*)"/g,
      (all, pre, v) => { try { return `${pre}${new URL(v, document.baseURI).href}"` } catch { return all } },
    )

    const finish = () => {
      resolve({
        html: serialize(),
        url: location.href,
        title: document.title,
        rowsSeen: countRows(),
        settled: stoppedBecause === 'settled',
        stoppedBecause,
        scrolledMs: Date.now() - started,
      })
    }

    if (!scope || !maxMs) {
      stoppedBecause = 'no-autoscroll'
      finish()
      return
    }

    const step = () => {
      if (Date.now() - started > maxMs) {
        // A deadline, not a failure: a pathological page must not scroll forever. The caller is
        // told the budget ran out so it can say the capture may be partial.
        stoppedBecause = 'deadline'
        finish()
        return
      }

      window.scrollTo(0, document.documentElement.scrollHeight)

      // Randomised, not fixed. A metronome is the most legible bot signature there is, and this
      // runs inside the user's own logged-in session.
      const wait = settleMs + Math.floor(Math.random() * Math.max(1, stepMax - stepMin)) + stepMin

      setTimeout(() => {
        const now = countRows()
        if (now > last) {
          last = now
          stable = 0
        } else {
          stable += 1
          if (stable >= stableRounds) {
            stoppedBecause = 'settled'
            finish()
            return
          }
        }
        step()
      }, wait)
    }

    step()
  })
}
