/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The sentences the popup shows after a collect: what the disappearance sweep did and whether
 * coverage fell. PURE and DOM-free so it is tested under `node --test`; the popup assigns the
 * result with textContent.
 */

const SWEEP_WHY = {
  'not-settled': 'the scroll did not reach the end',
  'nothing-parsed': 'no rows were parsed',
  'parse-problems': 'some rows failed to parse',
  'rows-unparsed': 'fewer rows were parsed than the page showed',
  'below-min-rows': 'fewer rows than expected',
}

/** What the disappearance sweep did, in one or two sentences. Silence when nothing happened. */
export function describeSweep(s) {
  if (!s) return []
  const out = []
  if (s.unlisted) out.push(`${s.unlisted} item${s.unlisted === 1 ? '' : 's'} left this list and ${s.unlisted === 1 ? 'is' : 'are'} kept as no longer listed.`)
  if (s.returned) out.push(`${s.returned} item${s.returned === 1 ? '' : 's'} came back.`)
  if (s.skipped === 'incomplete' && s.unseen) {
    out.push(`${s.unseen} item${s.unseen === 1 ? ' was' : 's were'} not seen, but nothing was marked gone because ${SWEEP_WHY[s.incompleteBecause] ?? 'the capture was incomplete'}.`)
  }
  if (s.skipped === 'too-many-missing') {
    out.push(`${s.unseen} items were not seen. That is too many at once to trust, so nothing was marked gone; check the page and collect again.`)
  }
  if (s.suspects) out.push(`${s.suspects} item${s.suspects === 1 ? ' was' : 's were'} not seen for the first time. Nothing is marked gone until the next complete collect misses ${s.suspects === 1 ? 'it' : 'them'} too.`)
  if (s.heldMultiList) out.push(`${s.heldMultiList} unseen item${s.heldMultiList === 1 ? ' is' : 's are'} still in another list, so kept as listed.`)
  return out
}

/** The coverage alarm: only fields that got worse since the last run of this list. */
export function describeCoverage(c) {
  if (!c?.drops?.length) return []
  const top = c.drops.slice(0, 3).map((d) => `${d.field} ${Math.round(d.before)}% → ${Math.round(d.after)}%`)
  return [`Fewer fields than last time: ${top.join(', ')}. The site may have changed its layout.`]
}
