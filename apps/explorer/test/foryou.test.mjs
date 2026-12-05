/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Entdecken feed (public/lib/foryou.js), on synthetic data only.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  candidates, buildFeed, countKinds, dayKey, unit, hash32, ago, termsOf, judgment, latestVerdicts,
  parseJudgments, exportJudgments, dwellTracker, since, stepTarget, stackSize, KINDS, KIND_LABEL, CAPS,
  STEP_PARK, HOOK_WINDOW, STATED_DROP_MIN_PCT, STATED_DROP_MIN_CENTS,
} from '../public/lib/foryou.js'

const DAY = 864e5
const NOW = 1761800000000
const pic = (id) => ({ url: `https://img.example/${id}.jpg` })

const mk = (source, n, extra = {}) => ({
  type: 'item', id: `${source}:${n}`, source, sourceId: String(n), title: `${source} thing ${n}`,
  thumb: pic(`${source}-${n}`), liveness: { state: 'live' },
  times: { firstSeenAt: NOW - 90 * DAY, lastSeenAt: NOW }, ...extra,
})

/** A small but complete world: two sources, a theme, a creator, price moments, the stack, new things. */
function world() {
  const items = []
  for (let i = 0; i < 12; i++) items.push(mk('makerworld', i, { byline: { name: i < 5 ? 'Creator A' : `Creator ${i}` } }))
  for (let i = 0; i < 12; i++) items.push(mk('kleinanzeigen', i, { metrics: { priceCents: 1000 + i * 100 } }))
  for (let i = 0; i < 3; i++) items.push(mk('youtube', i))
  // The very first capture, so "new" has a baseline before it.
  items.push(mk('youtube', 9, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } }))
  // Arrived recently, after the baseline.
  for (let i = 20; i < 23; i++) items.push(mk('makerworld', i, { times: { firstSeenAt: NOW - 2 * DAY, lastSeenAt: NOW } }))
  const graph = {
    digest: {
      bridges: [
        { src: 'kleinanzeigen:0', dst: 'makerworld:6', surprise: 2, weight: 0.9, why: ['shared words: alpha, beta'], evidence: ['term:alpha', 'term:beta'] },
        { src: 'kleinanzeigen:1', dst: 'youtube:0', surprise: 1, why: 'shared words: gamma' },
        // Same source on both ends: not a bridge, whatever the graph says.
        { src: 'makerworld:7', dst: 'makerworld:8', surprise: 2, why: 'x: y' },
        // Points at nothing in the export: dropped quietly.
        { src: 'kleinanzeigen:999', dst: 'makerworld:9', surprise: 2 },
      ],
      newConnections: [{ src: 'kleinanzeigen:2', dst: 'makerworld:9', why: 'shared words: delta' }],
      emerging: [{ id: 'c1', growth: 2 }],
    },
    communities: [
      { id: 'c1', label: 'pegs · boards', terms: ['pegs', 'boards'], coherent: true, members: ['makerworld:10', 'makerworld:11', 'kleinanzeigen:10', 'kleinanzeigen:11', 'makerworld:20'], shown: ['makerworld:10'] },
      { id: 'c2', label: 'noise', terms: ['noise'], coherent: false, members: ['makerworld:1', 'makerworld:2', 'makerworld:3', 'makerworld:4'] },
      { id: 'c3', label: 'too small', coherent: true, members: ['youtube:1', 'youtube:2'] },
    ],
    related: {
      'kleinanzeigen:3': [{ id: 'youtube:1', score: 1.2, why: ['shared words: eps'] }, { id: 'youtube:2', score: 0.2, why: 'weak' }],
    },
    stack: ['kleinanzeigen:5'],
  }
  items.find((i) => i.id === 'kleinanzeigen:6').metrics.priceCents = 3900
  const market = {
    byItem: {
      'kleinanzeigen:6': { priceRating: { label: 'very-low', vsMedianPct: -35, n: 8, refCents: 6000 } },
      'kleinanzeigen:7': { priceRating: { label: 'low', vsMedianPct: -20, n: 5 }, accessory: { is: true } },
    },
  }
  const signals = new Map([
    ['kleinanzeigen:4', { priceDrop: { from: 2000, to: 1500, pct: 25, at: NOW - 3 * DAY } }],
    ['kleinanzeigen:8', { reserved: true }],
    ['kleinanzeigen:9', { priceDrop: { from: 2000, to: 1000, pct: 50, at: NOW - DAY } }],
  ])
  items.find((i) => i.id === 'kleinanzeigen:9').liveness = { state: 'gone' }
  return { items, graph, market, signals, now: NOW, seed: dayKey(NOW) }
}

const keysOf = (list) => list.map((c) => c.key)

test('candidates: every kind the data can back, each built from observed fields only [vision:exp-feed-from-evidence]', () => {
  const ctx = world()
  const c = candidates(ctx)
  const by = (k) => c.filter((x) => x.kind === k)
  for (const k of new Set(c.map((x) => x.kind))) assert.ok(KINDS.includes(k) && KIND_LABEL[k], k)

  const bridges = by('bridge')
  assert.ok(bridges.some((b) => b.key === 'bridge:kleinanzeigen:0⟷makerworld:6'))
  assert.ok(bridges.some((b) => b.ids.includes('makerworld:9')), 'a new connection is a bridge too')
  assert.ok(bridges.some((b) => b.ids.includes('youtube:1')), 'a strong cross-source neighbour')
  assert.ok(!bridges.some((b) => b.ids.includes('youtube:2')), 'a weak neighbour is not a card')
  assert.ok(!bridges.some((b) => b.ids.includes('makerworld:7')), 'same source on both ends is no bridge')
  assert.ok(!bridges.some((b) => b.ids.includes('kleinanzeigen:999')))
  const strong = bridges.find((b) => b.key === 'bridge:kleinanzeigen:0⟷makerworld:6')
  assert.deepEqual(strong.terms, ['alpha', 'beta'])
  assert.equal(strong.hook, 'Deine Kleinanzeigen-Anzeige und dein MakerWorld-Modell: beide „alpha · beta“')
  // Without words to name, the hook claims no more than that they connect, and shows the reason.
  const plain = candidates({ items: ctx.items, graph: { digest: { bridges: [{ src: 'kleinanzeigen:0', dst: 'youtube:0', why: 'same link' }] } }, now: NOW })[0]
  assert.match(plain.hook, /haben etwas gemeinsam$/)
  assert.equal(plain.sub, 'same link')
  // The same edge to a listing that is gone ranks lower.
  const goneItems = ctx.items.map((i) => (i.id === 'kleinanzeigen:0' ? { ...i, liveness: { state: 'gone' } } : i))
  const weaker = candidates({ ...ctx, items: goneItems }).find((b) => b.key === strong.key)
  assert.ok(weaker.base < strong.base)
  assert.equal(strong.about.edge.src, 'kleinanzeigen:0')
  assert.equal(strong.about.digest, true)
  assert.ok(strong.base > bridges.find((b) => b.ids.includes('youtube:1')).base, 'a digest bridge outranks a plain neighbour')

  const themes = by('theme')
  assert.deepEqual(themes.map((t) => t.key), ['theme:c1'], 'incoherent and tiny themes are not cards')
  assert.match(themes[0].hook, /„pegs · boards“: 5 Einträge, 2 neu/)
  assert.equal(themes[0].pool[0], 'makerworld:10', 'the graph\'s own shown member leads the mosaic')

  assert.deepEqual(by('creator').map((x) => x.about.creator.name), ['Creator A'])
  assert.match(by('creator')[0].hook, /^Du hast 5 Modelle von Creator A geliked$/)

  assert.deepEqual(by('drop').map((x) => x.ids[0]), ['kleinanzeigen:4'], 'a gone item has no price moment')
  assert.match(by('drop')[0].sub, /^Beobachtet vor 3 Tagen: 20 € → 15 €$/)
  assert.deepEqual(by('deal').map((x) => x.ids[0]), ['kleinanzeigen:6'], 'an accessory is never a deal')
  assert.equal(by('deal')[0].hook, 'Günstig: 21 € unter dem Median')
  assert.deepEqual(by('stack').map((x) => x.ids[0]), ['kleinanzeigen:5'])
  assert.ok(by('moment').some((x) => x.ids[0] === 'kleinanzeigen:8' && /Reserviert/.test(x.hook)))
  assert.deepEqual(by('fresh').map((x) => x.ids[0]).sort(), ['makerworld:20', 'makerworld:21', 'makerworld:22'])
  // Rediscovery only with something to say: here, the theme the old item belongs to.
  assert.deepEqual(by('again').map((x) => x.ids[0]).sort(), ['kleinanzeigen:10', 'kleinanzeigen:11', 'makerworld:10', 'makerworld:11'])
  assert.ok(by('again').every((x) => x.hook === 'Aus deinem Thema „pegs · boards“' && /^Seit (mindestens )?\S.* in deiner Sammlung/.test(x.sub)))
})

// ── the verifier's findings, one synthetic case each ──────────────────────────────────────

test('no sentence without a field: rediscovery says how long it has been collected, and only what liveness recorded [vision:exp-feed-from-evidence]', () => {
  const ctx = world()
  // One item with a recorded liveness check, one captured on the very first day of collecting.
  const items = ctx.items.map((i) => (i.id === 'makerworld:3' ? { ...i, liveness: { state: 'live', checkedAt: NOW - 2 * DAY } } : i))
  items.push(mk('makerworld', 30, { times: { firstSeenAt: NOW - 400 * DAY + 3600e3, lastSeenAt: NOW } }))
  // Give both a theme to belong to, so each has something recorded to say.
  const graph = { ...ctx.graph, communities: [...ctx.graph.communities, { id: 'c9', label: 'hooks · rails', coherent: true, members: ['makerworld:2', 'makerworld:3', 'makerworld:30', 'makerworld:5'] }] }
  const again = candidates({ ...ctx, items, graph }).filter((c) => c.kind === 'again')
  for (const c of again) {
    assert.doesNotMatch(`${c.hook} ${c.sub}`, /angesehen|Gemerkt/, 'nothing records viewing or saving')
  }
  const checked = again.find((c) => c.ids[0] === 'makerworld:3')
  assert.equal(checked.hook, 'Aus deinem Thema „hooks · rails“')
  assert.equal(checked.sub, 'Seit 3 Monaten in deiner Sammlung · noch online, geprüft vor 2 Tagen')
  const unchecked = again.find((c) => c.ids[0] === 'makerworld:2')
  assert.equal(unchecked.sub, 'Seit 3 Monaten in deiner Sammlung', 'live without a check time: say nothing about being online')
  // Captured on the first day: Stashling cannot know how much longer it was saved before.
  assert.equal(again.find((c) => c.ids[0] === 'makerworld:30').sub, 'Seit mindestens über einem Jahr in deiner Sammlung')
})

test('rediscovery earns its card: a related arrival, a moved price or a theme; age alone is no card [vision:exp-feed-from-evidence]', () => {
  const old = (n, extra = {}) => mk('makerworld', n, { times: { firstSeenAt: NOW - 200 * DAY, lastSeenAt: NOW }, ...extra })
  const items = [
    mk('youtube', 0, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } }),   // the baseline
    old(1), old(2), old(3, { metrics: { priceCents: 1800 } }),
    old(4),                                                                         // nothing to say
    mk('youtube', 5, { times: { firstSeenAt: NOW - 3 * DAY, lastSeenAt: NOW } }),   // arrived lately
  ]
  const graph = {
    related: { 'makerworld:1': [{ id: 'youtube:5', score: 0.9, evidence: ['term:clamp', 'term:bench'] }] },
    communities: [{ id: 't', label: 'clamps · benches', coherent: true, members: ['makerworld:2', 'x1', 'x2', 'x3'] }],
  }
  const events = new Map([['makerworld:3', [{ kind: 'metric', key: 'priceCents', from: 1500, to: 1800, at: NOW - 20 * DAY }]]])
  const again = candidates({ items, graph, events, now: NOW }).filter((c) => c.kind === 'again')
  const of = (id) => again.find((c) => c.ids[0] === id)
  assert.deepEqual(of('makerworld:1').ids, ['makerworld:1', 'youtube:5'], 'shown beside what just arrived')
  assert.equal(of('makerworld:1').hook, 'Seit 7 Monaten in deiner Sammlung — jetzt kam Ähnliches dazu')
  assert.equal(of('makerworld:1').sub, 'Neu vor 3 Tagen · beide „clamp · bench“')
  assert.equal(of('makerworld:3').hook, 'Preis gestiegen, seit es in deiner Sammlung ist')
  assert.equal(of('makerworld:3').sub, '15 € → 18 € · seit 7 Monaten')
  assert.equal(of('makerworld:2').hook, 'Aus deinem Thema „clamps · benches“')
  assert.equal(of('makerworld:4'), undefined, 'age alone is the same sentence on every card')
  assert.ok(of('makerworld:1').base > of('makerworld:2').base, 'a related arrival is the strongest reason')
  // However many qualify, the feed shows a few (CAPS).
  const many = []
  for (let i = 0; i < 20; i++) many.push({ key: `again:${i}`, kind: 'again', ids: [`a${i}`], base: 0.9 })
  for (let i = 0; i < 20; i++) many.push({ key: `bridge:${i}`, kind: 'bridge', ids: [`b${i}`], base: 0.1 })
  assert.equal(countKinds(buildFeed(many, { seed: 'x' })).again, CAPS.again)
})

test('the stack and the reserved moment say what is recorded: how long it waits, its theme, its price, when it was checked [vision:exp-feed-from-evidence]', () => {
  const items = [
    mk('youtube', 0, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } }),
    mk('kleinanzeigen', 1, { metrics: { priceCents: 4500 }, times: { firstSeenAt: NOW - 40 * DAY, lastSeenAt: NOW } }),
    mk('makerworld', 2, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } }),
    mk('kleinanzeigen', 3, { ext: { saleState: 'reserved' }, liveness: { state: 'live', checkedAt: NOW - 2 * DAY } }),
    mk('kleinanzeigen', 4, { ext: { saleState: 'reserved' }, liveness: { state: 'live' }, times: { firstSeenAt: NOW - 90 * DAY, lastSeenAt: NOW - 5 * DAY } }),
  ]
  const graph = { stack: ['kleinanzeigen:1', 'makerworld:2'], communities: [{ id: 't', label: 'desk · lamp', coherent: true, members: ['kleinanzeigen:1', 'y1', 'y2', 'y3'] }] }
  const signals = new Map([['kleinanzeigen:3', { reserved: true }], ['kleinanzeigen:4', { reserved: true }]])
  const c = candidates({ items, graph, signals, now: NOW })
  const of = (id) => c.find((x) => x.ids[0] === id)
  assert.equal(of('kleinanzeigen:1').hook, 'Wartet seit 6 Wochen auf deine Entscheidung')
  assert.equal(of('kleinanzeigen:1').sub, 'Aus dem Stapel der Sieben · Thema „desk · lamp“ · 45 €. Kaufen — oder verwerfen?')
  assert.equal(of('makerworld:2').hook, 'Wartet seit mindestens über einem Jahr auf deine Entscheidung')
  assert.notEqual(of('kleinanzeigen:1').hook, of('makerworld:2').hook)
  assert.equal(of('kleinanzeigen:3').sub, 'Noch online, geprüft vor 2 Tagen — aber reserviert. Vielleicht fällt es zurück.')
  assert.equal(of('kleinanzeigen:4').sub, 'Zuletzt gesehen vor 5 Tagen, da schon reserviert.', 'no check time: no "noch online"')
  // A check three months old says how it was, not that it still is.
  const stale = candidates({
    items: [...items, mk('kleinanzeigen', 5, { ext: { saleState: 'reserved' }, liveness: { state: 'live', checkedAt: NOW - 100 * DAY } })],
    graph, signals: new Map([...signals, ['kleinanzeigen:5', { reserved: true }]]), now: NOW,
  }).find((x) => x.ids[0] === 'kleinanzeigen:5')
  assert.equal(stale.sub, 'Bei der Prüfung vor 3 Monaten noch online, schon reserviert.')
})

test('stack cards without a capture time differ by what deciding costs: a video\'s length, a model\'s print time [vision:exp-feed-from-evidence]', () => {
  const noTime = { times: { firstSeenAt: null, lastSeenAt: null } }
  const items = [
    mk('youtube', 0, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } }),
    mk('youtube', 1, { ...noTime, metrics: { durationSec: 14 * 60 + 20 } }),
    mk('youtube', 2, { ...noTime, metrics: { durationSec: 3 * 3600 } }),
    mk('makerworld', 3, { ...noTime, metrics: { minPrintTimeHours: 2.6 } }),
    mk('youtube', 4, noTime),
  ]
  const graph = { stack: ['youtube:1', 'youtube:2', 'makerworld:3', 'youtube:4'] }
  const c = candidates({ items, graph, now: NOW })
  const hook = (id) => c.find((x) => x.kind === 'stack' && x.ids[0] === id)?.hook
  assert.equal(hook('youtube:1'), '14 Minuten Video — wartet auf deine Entscheidung')
  assert.equal(hook('youtube:2'), '3 Stunden Video — wartet auf deine Entscheidung')
  assert.equal(hook('makerworld:3'), 'Ab 3 Stunden Druckzeit — wartet auf deine Entscheidung')
  assert.equal(hook('youtube:4'), 'Wartet auf deine Entscheidung', 'nothing recorded: nothing claimed')
  assert.equal(stackSize({ source: 'youtube', metrics: { durationSec: 20 } }), 'Ein Video unter einer Minute')
  assert.equal(stackSize({ source: 'kleinanzeigen', metrics: { durationSec: 600 } }), '', 'a field means something only for its source')
})

test('creators the owner already knows are no news; seller-stated cuts are capped; the owner\'s 👎 on a creator card sinks the rest [vision:exp-feed-judgments]', () => {
  const items = [mk('youtube', 0, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } })]
  for (let i = 1; i <= 8; i++) items.push(mk('makerworld', i, { byline: { name: 'Creator Old' } }))
  for (let i = 11; i <= 18; i++) items.push(mk('makerworld', i, { byline: { name: 'Creator Busy' }, times: { firstSeenAt: NOW - (i < 13 ? 4 : 120) * DAY, lastSeenAt: NOW } }))
  const c = candidates({ items, now: NOW }).filter((x) => x.kind === 'creator')
  const old = c.find((x) => x.about.creator.name === 'Creator Old')
  const busy = c.find((x) => x.about.creator.name === 'Creator Busy')
  assert.equal(old.sub, '')
  assert.equal(busy.sub, '2 davon neu in den letzten 30 Tagen')
  assert.ok(busy.base > old.base + 0.2, 'something new from them is what makes it news')
  assert.ok(old.base < 0.25, 'many likes for one creator alone ranks low')
  // Stated drops: a few, observed ones uncapped.
  const cands = []
  for (let i = 0; i < 12; i++) cands.push({ key: `drop:s${i}`, kind: 'drop', cap: 'drop:stated', ids: [`s${i}`], base: 0.9 })
  for (let i = 0; i < 6; i++) cands.push({ key: `drop:o${i}`, kind: 'drop', ids: [`o${i}`], base: 0.5, tier: 1 })
  for (let i = 0; i < 60; i++) cands.push({ key: `bridge:${i}`, kind: 'bridge', ids: [`b${i}`], base: 0.1 })
  const feed = buildFeed(cands, { seed: 'x' })
  assert.equal(feed.filter((x) => x.cap === 'drop:stated').length, CAPS['drop:stated'])
  assert.equal(feed.filter((x) => x.kind === 'drop' && !x.cap).length, 6)
  // Ended ads: one sentence for each of them, so a few; the other moments are not capped.
  const gone = candidates({
    items: [mk('youtube', 0, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } }),
      ...Array.from({ length: 12 }, (_, i) => mk('kleinanzeigen', i, { liveness: { state: 'gone' }, metrics: { priceCents: 1000 + i } }))],
    now: NOW,
  }).filter((x) => x.kind === 'moment')
  assert.equal(gone.length, 12)
  assert.ok(gone.every((x) => x.cap === 'moment:gone' && x.hook === 'Nicht mehr online'))
  const withGone = buildFeed([...gone, ...cands.filter((x) => x.kind === 'bridge')], { seed: 'x' })
  assert.equal(withGone.filter((x) => x.kind === 'moment').length, CAPS['moment:gone'])
  // A 👎 on one creator card: that card is gone, and its kind is nudged down.
  // (Two creators: one sentence twice in a row would be dropped as a repeat, HOOK_WINDOW.)
  const two = [{ ...old, key: 'creator:a' }, { ...old, key: 'creator:b', base: old.base, hook: `${old.hook} (b)` }]
  const down = judgment(two[0], 'down', NOW)
  const after = buildFeed(two, { seed: 'x', judgments: [down] })
  assert.deepEqual(after.map((x) => x.key), ['creator:b'])
  assert.ok(after[0].score < buildFeed(two, { seed: 'x' }).find((x) => x.key === 'creator:b').score)
})

test('j/k steps from where the reader is: a focus left off screen is ignored, j never goes back, a held key moves on from the pending target [vision:exp-feed-scroll-stable]', () => {
  // Eight cards of 500 px; the reader has wheeled to card 5 (its top is just under a 60 px header).
  const at = (scrolled) => Array.from({ length: 8 }, (_, i) => ({ top: i * 500 - scrolled, bottom: i * 500 + 480 - scrolled }))
  const view = { inset: 60, height: 900 }
  const r = at(2440)   // card 5 top at 60
  // The focus a click on card 0 left behind, twenty screens up: not where the reader is.
  assert.equal(stepTarget(r, { ...view, dir: 1, focus: 0 }), 6, 'forward from the screen, not back to card 1')
  assert.equal(stepTarget(r, { ...view, dir: -1, focus: 0 }), 4)
  // A focused card on screen is where the reader is.
  assert.equal(stepTarget(r, { ...view, dir: 1, focus: 5 }), 6)
  // Mid-card: j goes to the next card's top, never back to the start of the current one.
  const mid = at(2700)   // card 5 top at -200, card 6 top at 300
  assert.equal(stepTarget(mid, { ...view, dir: 1 }), 6)
  assert.equal(stepTarget(mid, { ...view, dir: -1 }), 5, 'k first goes to the start of the card being read')
  // A held key: from where the last step is going, whatever the animation shows.
  assert.equal(stepTarget(r, { ...view, dir: 1, pending: 6 }), 7)
  assert.equal(stepTarget(r, { ...view, dir: 1, pending: 7 }), 7, 'clamped at the end')
  assert.equal(stepTarget([], { ...view, dir: 1 }), -1)
  assert.equal(stepTarget(at(3600), { ...view, dir: 1 }), -1, 'past the last card start: nowhere to go')
})

test('the feed only appends while scrolling: nothing a scroll, a dwell or a verdict does rebuilds it [vision:exp-feed-scroll-stable]', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  const body = (name) => {
    const i = app.indexOf(`function ${name}(`)
    assert.ok(i >= 0, name)
    const j = app.indexOf('\n}\n', i)
    return app.slice(i, j)
  }
  for (const fn of ['appendCards', 'nearEnd', 'watchSeen', 'markSeen', 'judge', 'refreshExport', 'feedCard', 'stepFeed']) {
    assert.doesNotMatch(body(fn), /renderResults\(|renderAll\(|discoverView\(|replaceChildren\(|writeHash\(/, `${fn} must not rebuild the feed`)
  }
  assert.match(body('appendCards'), /F\.root\.append\(/)
  // The first fill does not wait for an observer callback that may never come.
  assert.match(body('discoverView'), /observe\(sentinel\);\s*nearEnd\(\)/)
  // The arrow keys scroll the page; only j/k step.
  assert.doesNotMatch(app, /ArrowDown:\s*1/)
  // A step parks its card on stepTarget's reading line, and stays pending until the page arrives
  // there (a slow smooth scroll outlived a fixed 450 ms and the next j stepped behind).
  assert.match(body('stepFeed'), /inset - STEP_PARK/)
  assert.match(app, /const stepPending = \(now\) => [^\n]*Math\.abs\(scrollY - stepping\.y\) > 2/)
  assert.match(app, /\['wheel', 'touchstart', 'pointerdown'\]\) addEventListener\(ev, stepCancel/)
  const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8')
  assert.match(css, /html:has\(dialog\[open\]\)\s*\{\s*overflow:\s*hidden/, 'a wheel over the detail must not scroll the feed beneath')
  assert.match(css, /dialog\s*\{[^}]*overscroll-behavior:\s*contain/)
})

test('"Neu" is measured from now: a collection that stopped growing has no fresh cards [vision:exp-feed-from-evidence]', () => {
  const ctx = world()
  // The same world eleven days later: the "new" items are 13 days old.
  const later = candidates({ ...ctx, now: NOW + 11 * DAY, seed: dayKey(NOW + 11 * DAY) })
  assert.equal(later.filter((c) => c.kind === 'fresh').length, 0, 'nothing fresh rather than stale "new"')
  const today = candidates(ctx).filter((c) => c.kind === 'fresh')
  assert.ok(today.every((c) => c.sub === 'zuerst gesehen vor 2 Tagen'))
})

test('a drop card names one old price and where it comes from; observed drops rank above seller-stated ones [vision:exp-feed-from-evidence]', () => {
  const items = [
    // Watched: the log saw 30 € → 24 €, while the ad itself strikes a different, older 40 €.
    mk('kleinanzeigen', 1, { metrics: { priceCents: 2400, oldPriceCents: 4000 } }),
    // Stated only: the seller strikes 50 €, the log saw nothing — and a bigger cut.
    mk('kleinanzeigen', 2, { metrics: { priceCents: 1000, oldPriceCents: 5000 } }),
  ]
  const signals = new Map([
    ['kleinanzeigen:1', { priceDrop: { from: 3000, to: 2400, pct: 20, at: NOW - 5 * DAY } }],
    ['kleinanzeigen:2', { priceDrop: { from: 5000, to: 1000, pct: 80, at: null, shown: true } }],
  ])
  const c = candidates({ items, signals, now: NOW })
  const seen = c.find((x) => x.ids[0] === 'kleinanzeigen:1')
  const said = c.find((x) => x.ids[0] === 'kleinanzeigen:2')
  assert.equal(seen.hook, 'Preis gesunken: −20 %')
  assert.equal(seen.sub, 'Beobachtet vor 5 Tagen: 30 € → 24 €')
  assert.deepEqual(seen.about.price, { from: 3000, to: 2400, observed: true }, 'the card strikes 30 €, not the ad\'s 40 €')
  assert.equal(said.hook, 'Laut Anzeige reduziert: −80 %')
  assert.equal(said.sub, 'Der Verkäufer nennt 50 € als alten Preis')
  assert.equal(said.about.price.observed, false)
  for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const feed = buildFeed(c, { seed }).filter((x) => x.kind === 'drop')
    assert.deepEqual(feed.map((x) => x.ids[0]), ['kleinanzeigen:1', 'kleinanzeigen:2'], `${seed}: observed first, whatever the jitter`)
  }
})

test('an ad the platform marked deleted is gone; a seller\'s own word is not; disagreeing fields claim nothing [vision:exp-feed-from-evidence]', () => {
  const items = [
    // The platform's status prefix (word + bullet) kept in the title, liveness still "live".
    mk('kleinanzeigen', 1, { title: 'Gelöscht • synthetic lamp', metrics: { priceCents: 2000 }, ext: { saleState: 'active' } }),
    // A seller writing the word without the bullet: an ordinary title.
    mk('kleinanzeigen', 2, { title: 'Geloescht and restored synthetic shelf', metrics: { priceCents: 2000 } }),
    // Liveness live, last sale state deleted: the fields disagree.
    mk('kleinanzeigen', 3, { metrics: { priceCents: 2000 }, ext: { saleState: 'deleted' } }),
  ]
  const drop = { priceDrop: { from: 3000, to: 2000, pct: 33, at: NOW - DAY } }
  const signals = new Map(items.map((i) => [i.id, drop]))
  const c = candidates({ items, signals, now: NOW })
  const of = (id) => c.filter((x) => x.ids.includes(id)).map((x) => `${x.kind}|${x.hook}`)
  assert.deepEqual(of('kleinanzeigen:1'), ['moment|Nicht mehr online'])
  assert.deepEqual(of('kleinanzeigen:2'), ['drop|Preis gesunken: −33 %'])
  assert.deepEqual(of('kleinanzeigen:3'), [])
})

test('deals must save real money: a cheap thing a little cheaper is not a card [vision:exp-feed-from-evidence]', () => {
  const items = [
    mk('kleinanzeigen', 1, { metrics: { priceCents: 700 } }),     // median 12 €: 5 € off, -42 %
    mk('kleinanzeigen', 2, { metrics: { priceCents: 4000 } }),    // median 50 €: 10 € off
    mk('kleinanzeigen', 3, { metrics: { priceCents: 9000 } }),    // median 120 €: 30 € off
  ]
  const market = {
    byItem: {
      'kleinanzeigen:1': { priceRating: { label: 'very-low', vsMedianPct: -42, n: 9, refCents: 1200 } },
      'kleinanzeigen:2': { priceRating: { label: 'low', vsMedianPct: -20, n: 9, refCents: 5000 } },
      'kleinanzeigen:3': { priceRating: { label: 'low', vsMedianPct: -25, n: 9, refCents: 12000 } },
    },
  }
  const deals = candidates({ items, market, now: NOW }).filter((x) => x.kind === 'deal')
  assert.deepEqual(deals.map((d) => d.ids[0]), ['kleinanzeigen:3'])
  assert.equal(deals[0].sub, 'Median 120 € aus 9 ähnlichen Anzeigen (−25 %)')
})

test('bridges name their shared words; one shared word ranks below two; no sentence repeats on every card [vision:exp-feed-from-evidence]', () => {
  const items = [mk('kleinanzeigen', 1), mk('makerworld', 1), mk('kleinanzeigen', 2), mk('makerworld', 2), mk('kleinanzeigen', 3), mk('youtube', 3)]
  const graph = {
    digest: {
      bridges: [
        { src: 'kleinanzeigen:1', dst: 'makerworld:1', surprise: 1, weight: 0.5, evidence: ['term:alpha'] },
        { src: 'kleinanzeigen:2', dst: 'makerworld:2', surprise: 1, weight: 0.5, evidence: ['term:beta', 'term:gamma'] },
        { src: 'kleinanzeigen:3', dst: 'youtube:3', surprise: 1, weight: 0.5, evidence: ['term:a1', 'term:b2', 'term:c3', 'term:d4', 'term:e5'] },
      ],
    },
  }
  const b = candidates({ items, graph, now: NOW }).filter((x) => x.kind === 'bridge')
  const one = b.find((x) => x.terms.length === 1)
  const two = b.find((x) => x.terms.length === 2)
  const five = b.find((x) => x.terms.length === 5)
  assert.ok(two.base > one.base, 'two shared words outrank one')
  assert.match(one.hook, /„alpha“$/)
  assert.match(two.hook, /„beta · gamma“$/)
  assert.equal(one.sub, '')
  assert.equal(two.sub, '')
  assert.equal(five.sub, 'und d4 · e5', 'the words the hook could not hold')
  // A single shared word on a strong edge is not penalised.
  const strong = candidates({ items, graph: { digest: { bridges: [{ ...graph.digest.bridges[0], weight: 0.9 }] } }, now: NOW })[0]
  assert.ok(strong.base > one.base)
})

test('the stack asks in the source\'s own verb [vision:exp-feed-from-evidence]', () => {
  const items = [mk('youtube', 1), mk('makerworld', 1), mk('kleinanzeigen', 1)]
  const c = candidates({ items, graph: { stack: items.map((i) => i.id) }, now: NOW }).filter((x) => x.kind === 'stack')
  const sub = (id) => c.find((x) => x.ids[0] === id).sub
  assert.match(sub('youtube:1'), /Ansehen — oder loslassen\?$/)
  assert.match(sub('makerworld:1'), /Drucken — oder loslassen\?$/)
  assert.match(sub('kleinanzeigen:1'), /Kaufen — oder verwerfen\?$/)
  for (const x of c) assert.doesNotMatch(x.sub, /behalten, kaufen/)
})

test('the first screen mixes: a kind (drop+deal as "price") at most once in any four cards [vision:exp-feed-interleaved]', () => {
  // Price cards with the strongest evidence, plenty of them, and a few of each other kind.
  const cands = []
  for (let i = 0; i < 12; i++) cands.push({ key: `drop:${i}`, kind: 'drop', ids: [`d${i}`], base: 1.5 })
  for (let i = 0; i < 12; i++) cands.push({ key: `deal:${i}`, kind: 'deal', ids: [`e${i}`], base: 1.4 })
  // Uncapped kinds (CAPS would end creator and again lanes early and starve the window).
  for (const k of ['bridge', 'theme', 'moment', 'fresh']) for (let i = 0; i < 6; i++) cands.push({ key: `${k}:${i}`, kind: k, ids: [`${k}${i}`], base: 0.3 })
  for (const seed of ['2026-01-01', '2026-11-06', 'x']) {
    const feed = buildFeed(cands, { seed })
    const fam = (c) => (c.kind === 'drop' || c.kind === 'deal' ? 'price' : c.kind)
    const first12 = feed.slice(0, 12).map(fam)
    assert.equal(first12.filter((f) => f === 'price').length, 3, `${seed}: ${first12.join(' ')}`)
    for (let i = 0; i + 4 <= 24; i++) {
      const w = feed.slice(i, i + 4).map(fam)
      assert.equal(new Set(w).size, 4, `${seed}: window at ${i}: ${w.join(' ')}`)
    }
  }
})

test('seen means looked at: a card counts once it stayed in view for the dwell time [vision:exp-feed-deterministic]', () => {
  const d = dwellTracker(1000)
  // Rendered and scrolled past in 300 ms: not seen.
  d.enter('a', 0)
  assert.equal(d.leave('a', 300), false)
  // In view for 1.2 s, then left: seen, once.
  d.enter('b', 0)
  assert.equal(d.leave('b', 1200), true)
  d.enter('b', 2000)
  assert.equal(d.leave('b', 4000), false, 'reported once')
  // Still in view: the timer's check picks it up after the dwell, not before.
  d.enter('c', 5000)
  assert.deepEqual(d.due(5500), [])
  assert.deepEqual(d.due(6000), ['c'])
  assert.deepEqual(d.due(9000), [])
  // A leave without an enter (a card that was never half in view) is nothing.
  assert.equal(d.leave('z', 10), false)
})

test('the Entdecken tab shows no edge count [vision:exp-feed-from-evidence]', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  const tab = app.slice(app.indexOf("class: 'discover-tab'"), app.indexOf("class: 'discover-tab'") + 500)
  assert.doesNotMatch(tab, /crossSource/)
})

test('candidates survive a missing or partial graph and market [vision:exp-graph-sidecar-optional]', () => {
  const { items, signals } = world()
  const bare = candidates({ items, graph: null, market: null, signals, now: NOW })
  assert.ok(bare.length > 0)
  assert.ok(!bare.some((c) => c.kind === 'bridge' || c.kind === 'theme' || c.kind === 'stack'))
  const odd = candidates({ items, graph: { digest: {}, communities: [null, { id: 'x' }], related: { 'makerworld:1': 'nope' } }, market: { byItem: {} }, now: NOW })
  assert.ok(Array.isArray(odd))
})

test('the feed never shows an item twice, and mosaics take only unused members [vision:exp-feed-interleaved]', () => {
  const ctx = world()
  const feed = buildFeed(candidates(ctx), { seed: ctx.seed })
  const ids = feed.flatMap((c) => c.ids)
  assert.equal(ids.length, new Set(ids).size)
  assert.equal(new Set(keysOf(feed)).size, feed.length)
  for (const c of feed.filter((x) => x.pool)) assert.ok(c.ids.length >= 2 && c.ids.length <= 3)
})

test('no two cards of a kind in a row while another kind is left [vision:exp-feed-interleaved]', () => {
  const ctx = world()
  for (const seed of ['2026-01-01', '2026-01-02', '2026-03-15', '2026-11-06']) {
    const feed = buildFeed(candidates({ ...ctx, seed }), { seed })
    for (let i = 1; i < feed.length; i++) {
      if (feed[i].kind !== feed[i - 1].kind) continue
      // Allowed only when nothing of another kind was left to pick.
      const rest = feed.slice(i)
      assert.ok(rest.every((c) => c.kind === feed[i].kind), `${seed}: ${feed[i].kind} twice at ${i}`)
    }
  }
  // A world of one kind still yields a feed: the rule bends instead of stopping.
  const only = Array.from({ length: 5 }, (_, i) => ({ key: `fresh:${i}`, kind: 'fresh', ids: [`a:${i}`], base: 0.5 }))
  assert.equal(buildFeed(only, { seed: 's' }).length, 5)
})

test('the same day gives the same feed; another day reshuffles it [vision:exp-feed-deterministic]', () => {
  const ctx = world()
  const c = candidates(ctx)
  const a = keysOf(buildFeed(c, { seed: '2026-11-06' }))
  const b = keysOf(buildFeed(candidates(world()), { seed: '2026-11-06' }))
  assert.deepEqual(a, b)
  const days = ['2026-11-07', '2026-11-08', '2026-11-09'].map((s) => keysOf(buildFeed(c, { seed: s })))
  assert.ok(days.some((d) => d.join() !== a.join()), 'some later day orders differently')
  assert.equal(dayKey(NOW), dayKey(NOW + 1000))
  assert.equal(unit('s', 'k'), unit('s', 'k'))
  assert.ok(unit('s', 'k') >= 0 && unit('s', 'k') < 1)
  assert.equal(hash32('abc'), 440920331)
  // No hidden randomness or clock in the pure module.
  const src = readFileSync(new URL('../public/lib/foryou.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  assert.doesNotMatch(src, /Math\.random|Date\.now|new Date\(\)/)
})

test('ranking: stronger evidence first; cards seen on an earlier day sink [vision:exp-feed-deterministic]', () => {
  const cands = [
    { key: 'bridge:hi', kind: 'bridge', ids: ['a', 'b'], base: 1.5 },
    { key: 'bridge:lo', kind: 'bridge', ids: ['c', 'd'], base: 0.1 },
    { key: 'drop:x', kind: 'drop', ids: ['e'], base: 1.2 },
  ]
  const f = keysOf(buildFeed(cands, { seed: 'z' }))
  assert.equal(f[0], 'bridge:hi')
  assert.equal(f[1], 'drop:x')
  // Equal evidence: the one shown on an earlier day goes after the one not yet seen.
  const pair = [
    { key: 'fresh:1', kind: 'fresh', ids: ['p'], base: 0.5 },
    { key: 'deal:1', kind: 'deal', ids: ['q'], base: 0.5 },
  ]
  for (const seed of ['a', 'b', 'c', 'd']) {
    const plain = keysOf(buildFeed(pair, { seed }))
    const seen = keysOf(buildFeed(pair, { seed, seenBefore: new Set([plain[0]]) }))
    // The 0.15 penalty is not always enough against the 0.3 jitter, but it never helps.
    if (seen[0] !== plain[0]) assert.equal(seen[0], plain[1])
  }
  const always = [{ key: 'a', kind: 'fresh', ids: ['1'], base: 0.5 }, { key: 'b', kind: 'deal', ids: ['2'], base: 0.36 }]
  assert.equal(keysOf(buildFeed(always, { seed: 'q', seenBefore: new Set(['a']) }))[0], unit('q', 'a') - 0.15 + 0.5 > unit('q', 'b') + 0.36 ? 'a' : 'b')
  assert.equal(buildFeed(cands, { seed: 'z', limit: 2 }).length, 2)
})

test('a thumbs-down hides the card for good; verdicts nudge their kind [vision:exp-feed-judgments]', () => {
  const ctx = world()
  const c = candidates(ctx)
  const feed = buildFeed(c, { seed: ctx.seed })
  const victim = feed[0]
  const down = judgment(victim, 'down', NOW)
  const after = buildFeed(c, { seed: ctx.seed, judgments: [down] })
  assert.ok(!after.some((x) => x.key === victim.key))
  // Withdrawn later (undo): back again.
  const undone = buildFeed(c, { seed: ctx.seed, judgments: [down, { ...down, verdict: 'none', at: NOW + 1 }] })
  assert.ok(undone.some((x) => x.key === victim.key))
  // A thumbs-up on a kind lifts its other cards a little, never past the cap.
  const two = [
    { key: 'deal:1', kind: 'deal', ids: ['x'], base: 0.5 },
    { key: 'fresh:1', kind: 'fresh', ids: ['y'], base: 0.5 + 0.3 * (unit('s', 'deal:1') - unit('s', 'fresh:1')) + 0.02 },
  ]
  assert.equal(buildFeed(two, { seed: 's' })[0].key, 'fresh:1')
  const ups = ['a', 'b', 'c'].map((k) => judgment({ key: `deal:${k}`, kind: 'deal', ids: [k] }, 'up', NOW))
  assert.equal(buildFeed(two, { seed: 's', judgments: ups })[0].key, 'deal:1')
  assert.throws(() => judgment(victim, 'maybe', NOW))
})

test('judgments: latest wins, malformed storage is dropped, the export says what it is [vision:exp-feed-judgments]', () => {
  const card = { key: 'bridge:a⟷b', kind: 'bridge', ids: ['a', 'b'], about: { edge: { src: 'a', dst: 'b', terms: ['t'] } } }
  const j1 = judgment(card, 'up', 10)
  const j2 = judgment(card, 'down', 20)
  const other = judgment({ key: 'theme:c', kind: 'theme', ids: ['x', 'y', 'z'], about: { theme: { id: 'c' } } }, 'up', 15)
  assert.equal(latestVerdicts([j2, j1]).get(card.key).verdict, 'down', 'by time, not by order')
  assert.deepEqual(parseJudgments('{nope'), [])
  assert.deepEqual(parseJudgments(JSON.stringify([j1, { key: 1 }, null, { key: 'k', kind: 'x' }])), [j1])
  assert.deepEqual(parseJudgments(JSON.stringify({ judgments: [j1] })), [j1])
  const file = exportJudgments([j1, other, j2], { at: 30, generation: 'g1' })
  assert.equal(file.type, 'stashling-judgments')
  assert.equal(file.version, 1)
  assert.equal(file.exportedAt, 30)
  assert.equal(file.generation, 'g1')
  assert.deepEqual(file.judgments.map((j) => [j.key, j.verdict, j.at]), [['theme:c', 'up', 15], ['bridge:a⟷b', 'down', 20]])
  const b = file.judgments[1]
  assert.deepEqual(b.ids, ['a', 'b'])
  assert.equal(b.kind, 'bridge')
  assert.deepEqual(b.about.edge, { src: 'a', dst: 'b', terms: ['t'] })
  assert.deepEqual(parseJudgments(JSON.stringify(file)).length, 2, 'an export reads back in')
})

test('wording helpers: ago and the shared words of an edge [vision:exp-feed-from-evidence]', () => {
  assert.equal(ago(0), 'heute')
  assert.equal(ago(DAY), 'gestern')
  assert.equal(ago(5 * DAY), 'vor 5 Tagen')
  assert.equal(ago(21 * DAY), 'vor 3 Wochen')
  assert.equal(ago(330 * DAY), 'vor 11 Monaten')
  assert.equal(ago(400 * DAY), 'vor über einem Jahr')
  assert.equal(since(DAY), 'einem Tag')
  assert.equal(since(5 * DAY), '5 Tagen')
  assert.equal(since(21 * DAY), '3 Wochen')
  assert.equal(since(35 * DAY + 0), '5 Wochen')
  assert.equal(since(75 * DAY), '3 Monaten')
  assert.equal(since(400 * DAY), 'über einem Jahr')
  assert.deepEqual(termsOf({ evidence: ['term:a', 'tag:b', 'url:x', 'term:a'] }), ['a', 'b'])
  assert.deepEqual(termsOf({ why: ['shared words: c, d', 'no colon'] }), ['c', 'd'])
  assert.deepEqual(termsOf({}), [])
  assert.deepEqual(countKinds([{ kind: 'a' }, { kind: 'a' }, { kind: 'b' }]), { a: 2, b: 1 })
})

// ── round 3: the j step, repeated sentences, 👍 and the caps ───────────────────────────────

/** Cards of `h` px with a 16 px gap, scrolled so card `i` starts at `top` (px from the viewport top). */
const column = (n, h, i, top) => Array.from({ length: n }, (_, k) => ({ top: top + (k - i) * (h + 16), bottom: top + (k - i) * (h + 16) + h }))

test('j steps from the parked card, never onto it: a focus below the screen is ignored, the reading line is where the step parks [vision:exp-feed-step-reading-line]', () => {
  const view = { inset: 57, height: 800 }
  // The checker's case: card 66 parked at inset + STEP_PARK = 69, the focus left on card 69, below the screen.
  const r = column(80, 380, 66, view.inset + STEP_PARK)
  assert.ok(r[69].top > view.height, 'card 69 is below the screen')
  assert.equal(stepTarget(r, { ...view, dir: 1, focus: 69 }), 67, 'the parked card is not "next"')
  assert.equal(stepTarget(r, { ...view, dir: 1 }), 67)
  // A pixel or two off the line (sub-pixel scroll, zoom) is still parked.
  for (const off of [-3.5, -0.4, 0.6, 3.5]) assert.equal(stepTarget(column(80, 380, 66, 69 + off), { ...view, dir: 1, focus: 69 }), 67, `off ${off}`)
  // A focus still on screen ABOVE the parked card (its bottom under the header) cannot pull j back onto it.
  const peek = column(80, 380, 66, 69).map((x, k) => (k === 65 ? { ...x, bottom: view.inset + 5 } : x))
  assert.equal(stepTarget(peek, { ...view, dir: 1, focus: 65 }), 67)
  // Eight presses, each landing where app.js parks a card: eight cards on, from wherever the focus was left.
  let at = 66
  let focus = 69
  for (let k = 0; k < 8; k++) {
    const next = stepTarget(column(80, 380, at, view.inset + STEP_PARK), { ...view, dir: 1, focus })
    assert.ok(next > at, `press ${k}: ${next} after ${at}`)
    at = next
    focus = next
  }
  assert.equal(at, 74, '8 presses, 8 cards')
  // Cards shorter than the screen: the same; a focused card further down the screen (clicked) is where the reader is.
  assert.equal(stepTarget(column(80, 200, 66, 69), { ...view, dir: 1 }), 67)
  assert.equal(stepTarget(column(80, 200, 66, 69), { ...view, dir: 1, focus: 69 }), 70)
  // The end: nothing after the last card.
  assert.equal(stepTarget(column(80, 380, 79, 69), { ...view, dir: 1, focus: 79 }), -1)
})

test('k steps back from the parked card, never onto it or below it; mid-card it goes to that card\'s start [vision:exp-feed-step-reading-line]', () => {
  const view = { inset: 57, height: 800 }
  const r = column(80, 380, 66, view.inset + STEP_PARK)
  assert.equal(stepTarget(r, { ...view, dir: -1, focus: 69 }), 65, 'a focus below the screen is ignored')
  assert.equal(stepTarget(r, { ...view, dir: -1 }), 65)
  // A focus on screen below the parked card (a click on the next card) cannot hold k on 66.
  assert.equal(stepTarget(r, { ...view, dir: -1, focus: 67 }), 65)
  for (const off of [-3.5, 3.5]) assert.equal(stepTarget(column(80, 380, 66, 69 + off), { ...view, dir: -1 }), 65, `off ${off}`)
  // Read halfway into card 66: k brings its start back first.
  assert.equal(stepTarget(column(80, 380, 66, -150), { ...view, dir: -1, focus: 66 }), 66)
  // Eight presses back: eight cards.
  let at = 66
  for (let k = 0; k < 8; k++) at = stepTarget(column(80, 380, at, view.inset + STEP_PARK), { ...view, dir: -1, focus: at })
  assert.equal(at, 58)
  // The top of the feed: nowhere to go.
  assert.equal(stepTarget(column(80, 380, 0, 69), { ...view, dir: -1, focus: 0 }), -1)
})

/** Made-up filler with sentences of its own, so a window can hold other cards. */
const filler = (n, base = 0.1) => Array.from({ length: n }, (_, i) => ({ key: `bridge:f${i}`, kind: 'bridge', ids: [`f${i}`], base, hook: `Füller ${i}` }))
/** The smallest distance between two cards with the same hook; Infinity when none repeats. */
const minHookGap = (feed) => {
  const at = new Map()
  let gap = Infinity
  feed.forEach((c, i) => { if (at.has(c.hook)) gap = Math.min(gap, i - at.get(c.hook)); at.set(c.hook, i) })
  return gap
}

test('no sentence twice within a screen: stack, rediscovery, reserved and ended ads vary their hook only with recorded facts [vision:exp-feed-no-repeat-hook]', () => {
  const base = mk('youtube', 0, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } })
  // Three stack ads captured the same day: the same wait.
  const stack = [1, 2, 3].map((n) => mk('kleinanzeigen', n, { metrics: { priceCents: 1000 * n + 500 }, times: { firstSeenAt: NOW - 14 * DAY, lastSeenAt: NOW } }))
  // Four old models, each with a video that arrived three days ago: the same age, the same news.
  const old = [11, 12, 13, 14].map((n) => mk('makerworld', n, { times: { firstSeenAt: NOW - 100 * DAY, lastSeenAt: NOW } }))
  // (Ten days: added lately, but no "Neu" card of their own that would take the item first.)
  const fresh = [21, 22, 23, 24].map((n) => mk('youtube', n, { times: { firstSeenAt: NOW - 10 * DAY, lastSeenAt: NOW } }))
  const words = [['clamp', 'bench'], ['shelf', 'bracket'], ['lamp', 'shade'], ['hook', 'rail']]
  const related = Object.fromEntries(old.map((it, k) => [it.id, [{ id: fresh[k].id, score: 0.9, evidence: words[k].map((w) => `term:${w}`) }]]))
  // Six reserved ads, two of them with no time recorded.
  const reserved = [31, 32, 33, 34, 35, 36].map((n) => mk('kleinanzeigen', n, {
    ext: { saleState: 'reserved' }, metrics: { priceCents: 2000 + n },
    liveness: n < 35 ? { state: 'live', checkedAt: NOW - 2 * DAY } : { state: 'live' }, times: n < 35 ? { firstSeenAt: NOW - 90 * DAY, lastSeenAt: NOW } : {},
  }))
  const items = [base, ...stack, ...old, ...fresh, ...reserved]
  const signals = new Map(reserved.map((it) => [it.id, { reserved: true }]))
  const c = candidates({ items, graph: { stack: stack.map((i) => i.id), related }, signals, now: NOW })
  // (The related pairs are bridges too; left out here so the rediscoveries get their items.)
  const feed = buildFeed([...c.filter((x) => x.kind !== 'bridge'), ...filler(120)], { seed: 'x' })
  assert.ok(minHookGap(feed) >= HOOK_WINDOW, `same hook ${minHookGap(feed)} cards apart`)

  const hooks = (kind, re = /./) => feed.filter((x) => x.kind === kind && re.test(x.hook)).map((x) => x.hook)
  const st = hooks('stack')
  assert.equal(st.length, 3)
  assert.equal(new Set(st).size, 3, 'three stack cards, three sentences')
  // Each variant is the wait plus a recorded fact: the source, the price.
  assert.ok(st.every((h) => /wartet seit 2 Wochen auf deine Entscheidung$/i.test(h)), st.join(' | '))
  assert.ok(st.includes('Wartet seit 2 Wochen auf deine Entscheidung'))
  assert.ok(st.includes('Deine Kleinanzeigen-Anzeige wartet seit 2 Wochen auf deine Entscheidung'))
  assert.ok(st.some((h) => /^\d+[,.]?\d* € — wartet seit 2 Wochen/.test(h)), 'the price it is recorded at')

  const ag = hooks('again')
  assert.equal(ag.length, CAPS.again)
  assert.equal(new Set(ag).size, ag.length, 'four rediscoveries, four sentences')
  for (const h of ag) {
    const shared = /„([^“]+)“/.exec(h)?.[1]
    if (shared) assert.ok(words.some((w) => shared === w.join(' · ')), `only words the edge records: ${h}`)
  }

  // Reserved: two a day, the ones with a time first; their sentences differ.
  const rs = feed.filter((x) => x.kind === 'moment' && x.cap === 'moment:reserved')
  assert.equal(rs.length, CAPS['moment:reserved'])
  assert.ok(rs.every((x) => x.sub !== 'Als reserviert erfasst.'), 'a reserved card with a time beats one without')
  assert.equal(new Set(rs.map((x) => x.hook)).size, rs.length)

  // Without variants left, a repeat waits for HOOK_WINDOW cards; with nothing else left it is dropped.
  const same = Array.from({ length: 5 }, (_, i) => ({ key: `moment:s${i}`, kind: 'moment', ids: [`s${i}`], base: 0.9, hook: 'Nicht mehr online' }))
  const spread = buildFeed([...same, ...filler(40)], { seed: 'x' })
  assert.equal(spread.filter((x) => x.hook === 'Nicht mehr online').length, 5)
  assert.ok(minHookGap(spread) >= HOOK_WINDOW)
  assert.deepEqual(buildFeed(same, { seed: 'x' }).map((x) => x.hook), ['Nicht mehr online'])
})

test('a seller-stated cut earns a card only at 10 % and 10 € or more; below that the item is what else it is [vision:exp-feed-no-repeat-hook]', () => {
  const items = [mk('youtube', 0, { times: { firstSeenAt: NOW - 400 * DAY, lastSeenAt: NOW } })]
  const stated = (n, from, to) => { items.push(mk('kleinanzeigen', n, { metrics: { priceCents: to, oldPriceCents: from } })); return [`kleinanzeigen:${n}`, { priceDrop: { from, to, pct: Math.round((1 - to / from) * 100), at: null, shown: true } }] }
  const signals = new Map([
    stated(1, 18000, 17460),   // −3 %, 5,40 €: the owner's case
    stated(2, 1500, 800),      // −47 %, 7 €
    stated(3, 10000, 9000),    // −10 %, 10 €: just enough
    stated(4, 20000, 0.95 * 20000),   // −5 %, 10 €: not enough
  ])
  const c = candidates({ items, graph: { stack: ['kleinanzeigen:1'] }, signals, now: NOW })
  const live = c.filter((x) => x.kind === 'drop' && !x.spare).map((x) => x.ids[0])
  assert.deepEqual(live, ['kleinanzeigen:3'])
  assert.ok(STATED_DROP_MIN_PCT === 10 && STATED_DROP_MIN_CENTS === 1000)
  assert.ok(c.some((x) => x.kind === 'stack' && x.ids[0] === 'kleinanzeigen:1'), 'below the bar it falls through to the stack')
  assert.deepEqual(buildFeed(c, { seed: 'x' }).filter((x) => x.kind === 'drop').map((x) => x.ids[0]), ['kleinanzeigen:3'])
  // Observed drops keep their own bar: Stashling watched them happen.
  const obs = candidates({ items, signals: new Map([['kleinanzeigen:2', { priceDrop: { from: 1500, to: 1400, pct: 7, at: NOW - DAY } }]]), now: NOW })
  assert.ok(obs.some((x) => x.kind === 'drop' && !x.spare && x.about.price.observed))
})

test('a 👍 card is exempt from the caps and stays eligible, but is never shown twice [vision:exp-feed-up-exempt]', () => {
  const cands = []
  for (let i = 0; i < 12; i++) cands.push({ key: `drop:s${i}`, kind: 'drop', cap: 'drop:stated', ids: [`s${i}`], base: 0.9 - i * 0.05, hook: `Laut Anzeige reduziert: −${20 + i} %` })
  cands.push(...filler(60))
  const ups = ['drop:s10', 'drop:s11'].map((key) => judgment(cands.find((x) => x.key === key), 'up', NOW))
  const plain = buildFeed(cands, { seed: 'x' })
  assert.equal(plain.filter((x) => x.cap === 'drop:stated').length, CAPS['drop:stated'])
  assert.ok(!plain.some((x) => x.key === 'drop:s11'), 'without the vote the cap stops it')
  const voted = buildFeed(cands, { seed: 'x', judgments: ups })
  const stated = voted.filter((x) => x.cap === 'drop:stated').map((x) => x.key)
  assert.ok(stated.includes('drop:s10') && stated.includes('drop:s11'), 'both voted cards are in')
  assert.equal(stated.length, CAPS['drop:stated'] + 2, 'and they do not use up the cap\'s places')
  // The same card offered twice (or a spare one): once.
  const twice = buildFeed([...cands, { ...cands[11] }], { seed: 'x', judgments: ups })
  assert.equal(twice.filter((x) => x.key === 'drop:s11').length, 1)
  assert.equal(new Set(twice.map((x) => x.key)).size, twice.length)
  // A spare card (a rediscovery beyond the day's handful, a cut below the bar) only with a 👍.
  const spare = { key: 'again:old', kind: 'again', ids: ['o1'], base: 0.9, hook: 'Aus deinem Thema „x“', spare: true }
  assert.ok(!buildFeed([spare, ...filler(5)], { seed: 'x' }).some((x) => x.key === spare.key))
  assert.ok(buildFeed([spare, ...filler(5)], { seed: 'x', judgments: [judgment(spare, 'up', NOW)] }).some((x) => x.key === spare.key))
  // A 👍 never brings back an item another card already shows.
  const clash = [{ key: 'deal:a', kind: 'deal', ids: ['z'], base: 0.99, hook: 'A' }, { key: 'drop:z', kind: 'drop', ids: ['z'], base: 0.1, hook: 'B' }]
  assert.deepEqual(buildFeed(clash, { seed: 'x', judgments: [judgment(clash[1], 'up', NOW)] }).map((x) => x.key), ['deal:a'])
})