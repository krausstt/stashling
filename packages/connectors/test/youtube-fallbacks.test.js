/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Every fallback in the YouTube selector table, made to DECIDE.
 *
 * Measured before this file existed: over all 12 fixture rows, the primary candidate decided
 * every field that was decided at all, and 0 of the 12 fallback candidates ever did. The
 * ordered table was an untested promise: a fallback with a typo in its regex would have shipped
 * green, and the first anyone heard of it would be the redesign it existed for.
 *
 * Each case below is a row in which every EARLIER candidate finds nothing and this one finds
 * the right value. Folded in from actually-watch-later, whose fixture had the row where only
 * `badge-shape[aria-label]` carries the duration; that row is the template for the rest.
 *
 * Synthetic markup only (docs/FIXTURES.md).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SELECTORS, parseList } from '../src/youtube.js'
import { firstOf } from '../src/_shared/html.js'

const ID = 'fbkAAAAAAAA'
const WATCH = `https://www.youtube.com/watch?v=${ID}&amp;list=WL&amp;index=3`

// field → one case per FALLBACK, in table order (index 1, 2, ...).
// channelName/channelUrl receive the <ytd-channel-name> slice, exactly as parseList passes it.
const CASES = {
  videoId: [
    { chunk: `<a id="video-title" title="t">t</a><a id="thumbnail" href="${WATCH}"></a>`, expect: ID },
    { chunk: `<a id="video-title" title="t">t</a><div data-url="/watch?v=${ID}"></div>`, expect: ID },
  ],
  watchUrl: [
    // Entities are decoded, as the primary candidate decodes them.
    { chunk: `<a id="video-title" title="t">t</a><a id="thumbnail" href="${WATCH}"></a>`, expect: WATCH.replaceAll('&amp;', '&') },
  ],
  title: [
    { chunk: `<a id="video-title" href="${WATCH}">Inner Title</a>`, expect: 'Inner Title' },
    { chunk: '<h3 aria-label="Spoken Title 32 minutes, 18 seconds"></h3>', expect: 'Spoken Title' },
  ],
  duration: [
    { chunk: '<div class="ytBadgeShapeText">12:34</div>', expect: { text: '12:34', sec: 754 } },
    // AWL's row: no clock text anywhere, only the spoken form.
    { chunk: '<badge-shape aria-label="32 minutes, 18 seconds"></badge-shape>', expect: { text: null, sec: 1938 } },
    // No overlay, no badge: the row's own aria-label ends with the length (German live rows, 2026-11).
    { chunk: '<a id="video-title" aria-label="Erfundener Titel von Demo-Kanal 9 Minuten"></a>', expect: { text: null, sec: 540 } },
  ],
  index: [
    { chunk: '<div id="index-container"><span>7</span></div>', expect: '7' },
  ],
  videoInfo: [
    { chunk: '<div id="metadata"><span class="x">1.2K views</span></div>', expect: ['1.2K views'] },
  ],
  channelName: [
    { chunk: '<ytd-channel-name><a href="https://www.youtube.com/@fallback">Anchor Name</a></ytd-channel-name>', expect: 'Anchor Name' },
    { chunk: '<ytd-channel-name><tp-yt-paper-tooltip><div id="tooltip">Tooltip Name</div></tp-yt-paper-tooltip></ytd-channel-name>', expect: 'Tooltip Name' },
  ],
  channelUrl: [
    { chunk: '<ytd-channel-name><a href="https://www.youtube.com/someoneelse">x</a></ytd-channel-name>', expect: 'https://www.youtube.com/someoneelse' },
  ],
}

const present = (v) => v != null && v !== '' && !(Array.isArray(v) && v.length === 0)

test('every fallback in the table has a case here', () => {
  // Adding a candidate without a row that makes it decide is how the table became untested.
  for (const [field, candidates] of Object.entries(SELECTORS)) {
    assert.equal((CASES[field] ?? []).length, candidates.length - 1,
      `${field}: ${candidates.length - 1} fallback(s) in SELECTORS, ${(CASES[field] ?? []).length} case(s) here`)
  }
})

for (const [field, cases] of Object.entries(CASES)) {
  cases.forEach(({ chunk, expect }, k) => {
    const i = k + 1
    test(`${field}: fallback ${i} decides when the ones before it find nothing`, () => {
      const table = SELECTORS[field]
      for (let j = 0; j < i; j += 1) {
        assert.ok(!present(table[j].get(chunk)), `${field}[${j}] "${table[j].name}" should find nothing in this row`)
      }
      assert.deepEqual(table[i].get(chunk), expect, `${field}[${i}] "${table[i].name}"`)
      assert.deepEqual(firstOf(table, (c) => c.get(chunk)), expect, 'and the ordered table picks it')
    })
  })
}

test('end to end: a row whose ONLY duration is badge-shape[aria-label] still gets its seconds', () => {
  const page = `<html><body>
<ytd-playlist-video-renderer class="style-scope">
  <yt-formatted-string id="index">1</yt-formatted-string>
  <a id="thumbnail" href="${WATCH}"><badge-shape aria-label="1 hour, 2 minutes, 3 seconds"></badge-shape></a>
  <a id="video-title" title="Only Spoken Duration" href="${WATCH}">Only Spoken Duration</a>
</ytd-playlist-video-renderer>
</body></html>`
  const [row] = parseList(page)
  assert.equal(row.videoId, ID)
  assert.equal(row.title, 'Only Spoken Duration')
  assert.equal(row.durationSec, 3723)
  assert.equal(row.durationText, null, 'the spoken form has no clock text, and none is invented')
})
