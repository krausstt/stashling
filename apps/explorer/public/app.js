/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stashling Explorer — browse, filter and read what the box has collected.
 *
 * All logic lives in lib/model.js and is tested there; this file only renders. Every value from
 * the data reaches the page through `textContent` or a validated attribute — never innerHTML —
 * because every title, description and place name here came from someone else's web page.
 */

import {
  parseInterchange, parseEvents, indexEvents, listsOf, listLabel, signalsOf, baselineOf, priceSeries,
  deriveFacets, filterItems, sortItems, SORTS, marketStats, histogram, chartRange, formatMetric, labelOf,
  valueLabel, unitOf, safeHref, parseGraph, fitGraph, parseMarket, fitMarket, RATING_TONE,
} from './lib/model.js'
import { candidates, buildFeed, dayKey, judgment, parseJudgments, exportJudgments, latestVerdicts, dwellTracker, stepTarget, STEP_PARK, KIND_LABEL } from './lib/foryou.js'
import { parseThumbIndex, thumbStats, thumbRoute, noteThumb } from './lib/thumbs.js'

const PAGE = 120
const SOURCES = { makerworld: 'MakerWorld', kleinanzeigen: 'Kleinanzeigen', youtube: 'YouTube', openbrowsertabs: 'Links' }
const SIGNALS = [
  ['priceDrop', 'Preis gesunken', 'down'],
  ['reserved', 'Reserviert', 'warn'],
  ['gone', 'Beendet / weg', 'gone'],
  ['left', 'Von Liste entfernt', 'warn'],
  ['isNew', 'Neu (7 Tage)', 'new'],
]
const DAY = 864e5

const $ = (id) => document.getElementById(id)

/** Build an element. Children are nodes or strings; strings become text nodes, always. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c))
  return el
}

const svg = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : String(c))
  return el
}

const eur = (cents) => formatMetric('priceCents', cents)
const when = (at) => {
  if (!at) return '–'
  const d = Math.round((Date.now() - at) / DAY)
  if (d <= 0) return 'heute'
  if (d === 1) return 'gestern'
  if (d < 30) return `vor ${d} Tagen`
  return new Date(at).toLocaleDateString('de-DE')
}

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key)
    localStorage.setItem(key, value)
  } catch { /* private window or blocked storage: the page still works */ }
  return null
}

// ── state ───────────────────────────────────────────────────────────────────────────────────

const S = {
  items: [],
  meta: null,
  eventsById: new Map(),
  events: [],
  signals: new Map(),
  q: { text: '', source: '', list: '', ranges: {}, terms: {}, bools: {}, signal: '', group: '' },
  sort: 'recent',
  shown: PAGE,
  fromServer: true,
  thumbIndex: null,          // which sources the box's picture cache holds (lib/thumbs.js), null: unknown
  thumbStats: thumbStats(),  // per source: cache hits and misses seen so far
  // The knowledge graph sidecar, when the box has written one. Everything in it is precomputed
  // and already explained; this page only renders it.
  graphRaw: null,   // as the server sent it
  graph: null,      // fitted to the export on screen (fitGraph)
  // The Kleinanzeigen market sidecar: product groups, accessories, scores, price ratings.
  marketRaw: null,
  market: null,
  view: 'browse',
}

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1))
  S.q.source = p.get('source') ?? ''
  S.q.list = p.get('list') ?? ''
  S.q.text = p.get('q') ?? ''
  S.q.signal = p.get('signal') ?? ''
  S.q.group = p.get('group') ?? ''
  S.sort = SORTS[p.get('sort')] ? p.get('sort') : S.sort
  S.view = p.get('view') === 'discover' && S.graph ? 'discover' : 'browse'
}

function writeHash() {
  const p = new URLSearchParams()
  if (S.q.source) p.set('source', S.q.source)
  if (S.q.list) p.set('list', S.q.list)
  if (S.q.text) p.set('q', S.q.text)
  if (S.q.signal) p.set('signal', S.q.signal)
  if (S.q.group) p.set('group', S.q.group)
  if (S.sort !== 'recent') p.set('sort', S.sort)
  if (S.view === 'discover') p.set('view', 'discover')
  history.replaceState(null, '', `#${p}`)
}

// ── loading ─────────────────────────────────────────────────────────────────────────────────

async function load() {
  try {
    const [itemsRes, eventsRes, graphRes, marketRes, thumbsRes] = await Promise.all([
      fetch('data/items'), fetch('data/events'), fetch('data/graph'), fetch('data/market'),
      fetch('data/thumbs-index').catch(() => null),
    ])
    if (!itemsRes.ok) throw new Error(await itemsRes.text())
    // An older server has no index: thumbEl then learns per source which ones the cache serves.
    S.thumbIndex = thumbsRes?.ok ? parseThumbIndex(await thumbsRes.text()) : null
    // The graph is optional: a box that has not built one yet still shows the collection.
    S.graphRaw = graphRes.ok ? parseGraph(await graphRes.text()) : null
    S.marketRaw = marketRes.ok ? parseMarket(await marketRes.text()) : null
    ingest(await itemsRes.text(), eventsRes.ok ? await eventsRes.text() : '')
  } catch (err) {
    S.fromServer = false
    showEmpty(String(err?.message ?? err))
  }
}

function ingest(itemsText, eventsText) {
  const { items, meta } = parseInterchange(itemsText)
  S.items = items
  S.byId = new Map(items.map((i) => [i.id, i]))
  S.feedCands = null
  S.meta = meta
  S.graph = fitGraph(S.graphRaw, items, meta)
  S.market = fitMarket(S.marketRaw, items, meta)
  S.events = parseEvents(eventsText)
  S.eventsById = indexEvents(S.events)
  const now = Date.now()
  const baselineAt = baselineOf(items)
  S.signals = new Map(items.map((it) => [it.id, signalsOf(it, S.eventsById.get(it.id) ?? [], now, { baselineAt })]))
  if (!items.length) return showEmpty('Der Export enthält keine Einträge.')
  $('empty').hidden = true
  document.querySelector('.layout').hidden = false
  readHash()
  $('q').value = S.q.text
  renderAll()
}

function showEmpty(why) {
  document.querySelector('.layout').hidden = true
  $('empty').hidden = false
  $('empty-why').textContent = why
}

$('file').addEventListener('change', async (ev) => {
  const f = ev.target.files?.[0]
  if (!f) return
  S.fromServer = false
  // The box's graph describes the box's export, not a file from somewhere else.
  S.graphRaw = null
  S.marketRaw = null
  ingest(await f.text(), '')
})

// ── render ──────────────────────────────────────────────────────────────────────────────────

function scoped() {
  // The facet sidebar describes what the source/list selection contains, before other filters.
  return S.items.filter((it) => (!S.q.source || it.source === S.q.source) && (!S.q.list || (it.lists ?? []).includes(S.q.list)))
}

function renderAll() {
  renderSources()
  renderSort()
  // The feed shows no sidebar; its facets (a pass over every item) wait until the list is opened.
  if (S.view === 'discover' && S.graph) S.sideStale = true
  else { renderSide(); S.sideStale = false }
  renderResults()
  const at = S.meta?.exportedAt
  $('asof').textContent = at ? `Stand ${new Date(at).toLocaleString('de-DE')}` : ''
}

/**
 * Every filter control leads back to the list. Left in the discovery view, a click on a list,
 * a signal or a facet changed the query, pressed the button — and showed nothing different.
 */
function toBrowse() {
  if (S.view !== 'discover') return
  S.view = 'browse'
  renderSources()
  if (S.sideStale) { renderSide(); S.sideStale = false }
}

function renderSources() {
  const counts = {}
  for (const it of S.items) counts[it.source] = (counts[it.source] ?? 0) + 1
  const tab = (id, label, n) => h('button', {
    type: 'button', 'aria-pressed': String(S.view !== 'discover' && S.q.source === id),
    // The view is switched BEFORE rendering: set after, the render would still draw the
    // discovery view and a source tab would appear to do nothing.
    onclick: () => { S.view = 'browse'; S.q = { ...S.q, source: id, list: '', ranges: {}, terms: {}, bools: {} }; S.shown = PAGE; renderAll() },
  }, label, h('span', { class: 'n' }, n))
  const discover = S.graph
    ? h('button', {
      type: 'button', class: 'discover-tab', 'aria-pressed': String(S.view === 'discover'),
      onclick: () => { S.view = S.view === 'discover' ? 'browse' : 'discover'; renderAll() },
    // No number: the cross-source edge count read as "2,277 cards"; the feed header says how many there are.
    }, '✦ Entdecken')
    : null
  $('sources').replaceChildren(
    tab('', 'Alle', S.items.length),
    ...Object.keys(counts).sort().map((s) => tab(s, SOURCES[s] ?? s, counts[s])),
    discover,
  )
}

function renderSort() {
  const sel = $('sort')
  if (!sel.options.length) {
    for (const [k, v] of Object.entries(SORTS)) sel.append(h('option', { value: k }, v.label))
    sel.addEventListener('change', () => { toBrowse(); S.sort = sel.value; S.shown = PAGE; renderResults() })
  }
  sel.value = S.sort
}

function renderSide() {
  const items = scoped()
  const groups = []

  const lists = listsOf(S.items.filter((it) => !S.q.source || it.source === S.q.source))
  if (lists.length) {
    groups.push(h('div', { class: 'group' }, h('h3', {}, 'Listen'),
      ...lists.map((l) => h('button', {
        type: 'button', class: 'list-item', 'aria-pressed': String(S.q.list === l.id),
        onclick: () => { S.view = 'browse'; S.q.list = S.q.list === l.id ? '' : l.id; S.q.ranges = {}; S.q.terms = {}; S.q.bools = {}; S.shown = PAGE; renderAll() },
      }, h('span', {}, S.q.source ? null : h('span', { class: 'src' }, SOURCES[l.source] ?? l.source), l.label), h('span', { class: 'n' }, l.n)))))
  }

  const sigCounts = Object.fromEntries(SIGNALS.map(([k]) => [k, items.filter((it) => S.signals.get(it.id)?.[k]).length]))
  const sigs = SIGNALS.filter(([k]) => sigCounts[k] > 0)
  if (sigs.length) {
    groups.push(h('div', { class: 'group chip-row' }, h('h3', {}, 'Signale'),
      ...sigs.map(([k, label]) => h('button', {
        type: 'button', 'aria-pressed': String(S.q.signal === k),
        onclick: () => { toBrowse(); S.q.signal = S.q.signal === k ? '' : k; S.shown = PAGE; renderSide(); renderResults() },
      }, label, h('span', { class: 'n' }, sigCounts[k])))))
  }

  const facets = deriveFacets(items)

  for (const b of facets.bools) {
    const cur = S.q.bools[b.key]
    groups.push(h('div', { class: 'tri' }, h('span', {}, labelOf(b.key)),
      h('select', {
        'aria-label': labelOf(b.key),
        onchange: (e) => { toBrowse(); const v = e.target.value; S.q.bools[b.key] = v === '' ? null : v === 'yes'; S.shown = PAGE; renderResults() },
      },
      h('option', { value: '', selected: cur == null }, 'egal'),
      h('option', { value: 'yes', selected: cur === true }, `ja (${b.yes})`),
      h('option', { value: 'no', selected: cur === false }, `nein (${b.no})`))))
  }

  if (facets.ranges.length) {
    const rows = facets.ranges.map((r) => {
      const u = unitOf(r.key)
      const [lo, hi] = S.q.ranges[r.key] ?? [null, null]
      const input = (which, value, ph) => h('input', {
        type: 'number', inputmode: 'decimal', placeholder: ph, value: value == null ? '' : value / u.scale,
        'aria-label': `${labelOf(r.key)} ${which}`,
        onchange: (e) => {
          toBrowse()
          const raw = e.target.value.trim()
          const cur = S.q.ranges[r.key] ?? [null, null]
          const v = raw === '' ? null : Number(raw.replace(',', '.')) * u.scale
          cur[which === 'min' ? 0 : 1] = Number.isFinite(v) ? v : null
          S.q.ranges[r.key] = cur
          if (cur[0] == null && cur[1] == null) delete S.q.ranges[r.key]
          S.shown = PAGE
          renderResults()
        },
      })
      return [
        h('div', { class: 'range-label' }, h('span', {}, labelOf(r.key)), h('span', { class: 'muted' }, `${formatMetric(r.key, r.min)} – ${formatMetric(r.key, r.max)}`)),
        h('div', { class: 'range' }, input('min', lo, 'min'), h('span', { class: 'muted' }, '–'), input('max', hi, 'max')),
      ]
    })
    groups.push(h('div', { class: 'group' }, h('h3', {}, 'Bereiche'), ...rows.flat()))
  }

  for (const t of facets.terms) {
    const set = S.q.terms[t.key] ?? new Set()
    groups.push(h('div', { class: 'group' }, h('h3', {}, labelOf(t.key)),
      ...t.values.slice(0, 12).map(({ value, n }) => h('label', { class: 'term' },
        h('input', {
          type: 'checkbox', checked: set.has(value),
          onchange: (e) => {
            toBrowse()
            const s = S.q.terms[t.key] ?? new Set()
            if (e.target.checked) s.add(value); else s.delete(value)
            S.q.terms[t.key] = s
            S.shown = PAGE
            renderResults()
          },
        }), h('span', {}, valueLabel(t.key, value)), h('span', { class: 'n' }, n)))))
  }

  $('side').replaceChildren(...groups)
}

function renderResults() {
  writeHash()
  for (const b of $('sources').querySelectorAll('.discover-tab')) b.setAttribute('aria-pressed', String(S.view === 'discover'))
  const discovering = S.view === 'discover' && S.graph
  document.querySelector('.resultbar').hidden = Boolean(discovering)
  $('grid').hidden = Boolean(discovering)
  // Entdecken is a feed, not a filtered list: no sidebar, no sort, one centred column.
  document.querySelector('.layout').classList.toggle('is-feed', Boolean(discovering))
  $('side').hidden = Boolean(discovering)
  $('sort').closest('label').hidden = Boolean(discovering)
  // A feed that grows on scroll must not be read out card by card.
  $('panel').setAttribute('aria-live', discovering ? 'off' : 'polite')
  if (!discovering) stopFeed()
  if (discovering) {
    $('panel').replaceChildren(discoverView())
    $('more').hidden = true
    return
  }
  const inGroup = S.q.group ? new Set(S.market?.groupById?.[S.q.group]?.members ?? []) : null
  const filtered = sortItems(filterItems(S.items, S.q, S.signals), S.sort, S.signals).filter((it) => !inGroup || inGroup.has(it.id))
  renderPanel(filtered)
  const active = S.q.text || S.q.signal || S.q.group || Object.keys(S.q.ranges).length
    || Object.values(S.q.terms).some((s) => s.size) || Object.values(S.q.bools).some((b) => b != null)
  $('clear').hidden = !active
  $('summary').textContent = `${filtered.length.toLocaleString('de-DE')} von ${scoped().length.toLocaleString('de-DE')}`
  $('grid').replaceChildren(...filtered.slice(0, S.shown).map(card))
  $('more').hidden = filtered.length <= S.shown
}

$('more').addEventListener('click', () => { S.shown += PAGE; renderResults() })
$('clear').addEventListener('click', () => {
  S.q = { ...S.q, text: '', ranges: {}, terms: {}, bools: {}, signal: '', group: '' }
  $('q').value = ''
  renderSide()
  renderResults()
})
let typing
$('q').addEventListener('input', (e) => {
  clearTimeout(typing)
  typing = setTimeout(() => { toBrowse(); S.q.text = e.target.value; S.shown = PAGE; renderResults() }, 120)
})
document.addEventListener('keydown', (e) => {
  const typingIn = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')
  if (e.key === '/' && !typingIn) { e.preventDefault(); $('q').focus() }
  // j/k only. The arrow keys scroll the page as everywhere else: taken over, every press (and a
  // held key, 30 a second) jumped a whole card, from a focus that could be twenty cards back.
  if (S.view === 'discover' && !typingIn && !$('detail').open && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const dir = { j: 1, k: -1 }[e.key]
    if (dir) { e.preventDefault(); stepFeed(dir, e.repeat) }
  }
})

// ── cards ───────────────────────────────────────────────────────────────────────────────────

function thumbEl(it, cls = 'thumb') {
  const remote = safeHref(it.thumb?.url)
  // The box only ever caches a picture it had a URL for, so no URL means no picture — asking the
  // cache anyway was one 404 per card (521 of them for an export with no Kleinanzeigen images).
  if (!remote) return h('div', { class: `${cls} none` }, 'kein Bild')
  const img = h('img', {
    class: cls, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    src: S.fromServer ? `thumbs/${encodeURIComponent(it.source)}/${encodeURIComponent(it.sourceId)}` : remote,
  })
  // Not cached on the box yet: fall back to the platform's own URL once, then give up quietly.
  img.addEventListener('error', () => {
    if (cached && img.getAttribute('src') === local) { noteThumb(S.thumbStats, it.source, 'miss'); img.setAttribute('src', remote) }
    else img.replaceWith(h('div', { class: `${cls} none` }, 'kein Bild'))
  })
  const local = img.getAttribute('src')
  // Which sources the box caches is known (the server's index) or learned (lib/thumbs.js).
  // Swapped before the image is in the document: a lazy, detached image has fetched nothing yet.
  const cached = S.fromServer && thumbRoute(it.source, S.thumbIndex, S.thumbStats) === 'cache'
  if (!cached) img.setAttribute('src', remote)
  // A hit counts only when the CACHE answered — the remote fallback loading says nothing about it.
  if (cached) img.addEventListener('load', () => { if (img.getAttribute('src') === local) noteThumb(S.thumbStats, it.source, 'hit') }, { once: true })
  return img
}

function badges(it) {
  const s = S.signals.get(it.id) ?? {}
  const out = []
  if (s.priceDrop) out.push(h('span', { class: 'badge down' }, `−${s.priceDrop.pct} %`))
  if (s.reserved) out.push(h('span', { class: 'badge warn' }, 'reserviert'))
  if (s.gone) out.push(h('span', { class: 'badge gone' }, 'beendet'))
  if (s.left) out.push(h('span', { class: 'badge warn' }, `nicht mehr in ${listLabel(s.left.list)}`))
  if (s.isNew) out.push(h('span', { class: 'badge new' }, 'neu'))
  if (it.ext?.a1miniCompatible) out.push(h('span', { class: 'badge' }, 'A1 mini'))
  if (it.ext?.printableWithoutAms === true) out.push(h('span', { class: 'badge' }, 'ohne AMS'))
  out.push(...marketBadges(it))
  return out
}

/** `oldCents` overrides the struck-through price, so a drop card strikes the same old price its sentence names. */
function priceLine(it, oldCents = it.metrics?.oldPriceCents) {
  const m = it.metrics ?? {}
  if (typeof m.priceCents === 'number') {
    return h('div', { class: 'price' }, m.priceCents === 0 ? 'zu verschenken' : eur(m.priceCents),
      typeof oldCents === 'number' && oldCents > m.priceCents ? h('s', {}, eur(oldCents)) : null,
      it.ext?.negotiable ? h('span', { class: 'muted small' }, ' VB') : null)
  }
  return null
}

function metaLine(it) {
  const m = it.metrics ?? {}
  const bits = []
  if (it.ext?.place) bits.push(it.ext.place)
  if (typeof m.distanceKm === 'number') bits.push(`${m.distanceKm} km`)
  if (typeof m.minPrintTimeHours === 'number') bits.push(`ab ${formatMetric('minPrintTimeHours', m.minPrintTimeHours)}`)
  if (typeof m.likes === 'number') bits.push(`♥ ${m.likes.toLocaleString('de-DE')}`)
  if (typeof m.downloads === 'number') bits.push(`↓ ${m.downloads.toLocaleString('de-DE')}`)
  if (typeof m.durationSec === 'number') bits.push(formatMetric('durationSec', m.durationSec))
  if (it.byline?.name) bits.push(it.byline.name)
  if (it.source === 'makerworld' && it.ext?.detailFetched !== true) bits.push('Details folgen')
  const spans = bits.map((b) => h('span', {}, b))
  // How many related items the detail view's "Verbindungen" lists — said in words on hover,
  // because a bare "⟷ 8" reads like anything from a rating to a page count.
  const links = S.graph?.related?.[it.id]?.length
  if (links) {
    const label = `${links} ${links === 1 ? 'Verbindung' : 'Verbindungen'} zu anderen Einträgen`
    spans.push(h('span', { class: 'links', title: label, 'aria-label': label }, `⟷ ${links}`))
  }
  return h('div', { class: 'meta' }, ...spans)
}

function card(it) {
  const gone = it.liveness?.state === 'gone'
  return h('button', { type: 'button', class: `card${gone ? ' is-gone' : ''}`, onclick: () => openDetail(it) },
    thumbEl(it),
    h('div', { class: 'body' },
      // Which source, at first glance — the same chip the Entdecken references carry.
      h('div', { class: 'title' }, sourceChip(it), ' ', it.title || '(ohne Titel)'),
      priceLine(it),
      metaLine(it),
      h('div', { class: 'badges' }, ...badges(it))))
}

// ── panels: the watchdog, the market, the catalogue ─────────────────────────────────────────

function stat(v, k, cls = '') {
  return h('div', { class: `stat ${cls}` }, h('div', { class: 'v' }, v), h('div', { class: 'k' }, k))
}

function renderPanel(filtered) {
  const panel = $('panel')
  if (S.q.list.startsWith('search:')) return panel.replaceChildren(marketPanel(scoped()))
  if (S.q.list === 'watchlist' || (S.q.source === 'kleinanzeigen' && !S.q.list)) return panel.replaceChildren(watchPanel(scoped()))
  if (S.q.source === 'makerworld') return panel.replaceChildren(catalogPanel(scoped()))
  panel.replaceChildren()
  return filtered
}

function eventText(e) {
  if (e.kind === 'metric' && e.key === 'priceCents') {
    return [`${eur(e.from)} → ${eur(e.to)}`, e.to < e.from ? 'down' : 'up']
  }
  if (e.kind === 'metric') return [`${labelOf(e.key)} ${formatMetric(e.key, e.from)} → ${formatMetric(e.key, e.to)}`, '']
  if (e.kind === 'liveness') return [e.to === 'gone' ? 'beendet' : `wieder ${e.to}`, e.to === 'gone' ? 'gone' : '']
  if (e.kind === 'sale') return [e.to === 'reserved' ? 'reserviert' : `${e.from} → ${e.to}`, 'warn']
  if (e.kind === 'left') return [`aus ${listLabel(e.list)} entfernt`, 'warn']
  if (e.kind === 'joined') return [`zu ${listLabel(e.list)} hinzugefügt`, '']
  return null
}

function watchPanel(items) {
  const ids = new Set(items.map((i) => i.id))
  const sig = (k) => items.filter((it) => S.signals.get(it.id)?.[k]).length
  const recent = S.events.filter((e) => ids.has(e.id) && e.kind !== 'new' && eventText(e)).slice(-40).reverse()
  const byId = new Map(items.map((i) => [i.id, i]))
  return h('div', { class: 'panel' },
    h('h2', {}, 'Merkliste · Wächter'),
    h('div', { class: 'muted small' }, 'Preis, Reservierung und Ende jeder gemerkten Anzeige, bei jedem Durchlauf neu gelesen.'),
    h('div', { class: 'stats' },
      stat(items.length, 'gemerkt'),
      stat(sig('priceDrop'), 'Preis gesunken', 'down'),
      stat(sig('reserved'), 'reserviert', 'warn'),
      stat(sig('gone'), 'beendet', 'gone'),
      stat(sig('left'), 'entfernt', 'warn')),
    marketOverview(),
    recent.length
      ? h('ul', { class: 'feed' }, ...recent.map((e) => {
        const it = byId.get(e.id)
        const [text, cls] = eventText(e)
        return h('li', {}, h('span', { class: 'muted' }, when(e.at)),
          h('button', { type: 'button', onclick: () => it && openDetail(it) }, it?.title ?? e.id),
          h('span', { class: `badge ${cls}` }, text))
      }))
      : h('div', { class: 'muted small' }, 'Noch keine Änderungen beobachtet — die Historie entsteht ab dem ersten Durchlauf.'))
}

// ── the Kleinanzeigen market (grosse-kleinanzeigen's grouping and price rating) ──────────────

/** On a card: how the price compares with the item's group, its score, and "accessory". */
function marketBadges(it) {
  const m = S.market?.byItem?.[it.id]
  if (!m) return []
  const out = []
  if (m.accessory?.is) out.push(h('span', { class: 'badge', title: 'Zubehör, nicht das Gerät selbst — zählt nicht in die Gruppenpreise' }, 'Zubehör'))
  if (m.priceRating) {
    const r = m.priceRating
    const tip = `${r.text}: ${r.vsMedianPct > 0 ? '+' : ''}${r.vsMedianPct} % gegenüber dem Median von ${r.n} vergleichbaren Anzeigen (${eur(r.refCents)})`
    out.push(h('span', { class: `badge ${RATING_TONE[r.label] ?? ''}`, title: tip }, r.text))
  }
  if (m.score) out.push(h('span', { class: 'badge', title: 'Wie gut das Angebot ist, 0–100 — Aufschlüsselung im Detail' }, `★ ${m.score.total}`))
  return out
}

/** In the detail view: the group, the comparison, the score's reasons, "search similar". */
function marketSection(it) {
  const m = S.market?.byItem?.[it.id]
  if (!m) return null
  const g = S.market.groupById?.[m.group]
  const st = g?.stats ?? {}
  const parts = [h('h3', {}, 'Marktvergleich')]
  if (g) {
    parts.push(h('p', { class: 'small' },
      h('button', { type: 'button', class: 'ref', onclick: () => { $('detail').close(); showGroup(g.id) } }, g.label),
      h('span', { class: 'muted' }, st.activeN
        ? ` · ${st.activeN} aktiv · Median ${eur(st.median)} (${eur(st.p25)}–${eur(st.p75)})${st.endedN ? ` · ${st.endedN} beendet${st.endedMedian != null ? `, zuletzt ${eur(st.endedMedian)}` : ''}` : ''}`
        : ` · ${g.members.length} Anzeigen`)))
  }
  if (m.accessory?.is) parts.push(h('p', { class: 'muted small' }, 'Als Zubehör erkannt — kein Score, keine Preiseinordnung, kein Preisalarm.'))
  if (m.priceRating) parts.push(h('p', { class: 'small' }, h('b', {}, m.priceRating.text), ` — ${m.priceRating.vsMedianPct > 0 ? '+' : ''}${m.priceRating.vsMedianPct} % gegenüber ${eur(m.priceRating.refCents)}`))
  if (m.score) {
    parts.push(h('p', { class: 'small' }, h('b', {}, `★ ${m.score.total} / 100`)),
      h('ul', { class: 'why-list small' }, ...(m.score.breakdown ?? []).filter((b) => b.points).map((b) =>
        h('li', {}, h('span', { class: b.points > 0 ? 'up' : 'down' }, `${b.points > 0 ? '+' : ''}${b.points}`), ` ${b.why}`))))
  }
  if (m.chips?.length) parts.push(h('div', { class: 'chips' }, ...m.chips.map((c) => h('span', { class: 'chip' }, c))))
  const similar = safeHref(m.similarSearchUrl ?? g?.similarSearchUrl)
  if (similar) parts.push(h('a', { class: 'out', href: similar, target: '_blank', rel: 'noopener noreferrer' }, 'Ähnliche Anzeigen suchen ↗'))
  return h('div', { class: 'market' }, ...parts)
}

function showGroup(id) {
  S.view = 'browse'
  S.q = { ...S.q, source: 'kleinanzeigen', list: '', group: id }
  S.shown = PAGE
  renderAll()
}

/** In the Merkliste panel: product groups by category, and the price alerts. */
function marketOverview() {
  const M = S.market
  if (!M) return null
  const alerts = [...M.alerts].sort((a, b) => Number(b.isNew) - Number(a.isNew) || (b.at ?? 0) - (a.at ?? 0)).slice(0, 12)
  const byId = new Map(S.items.map((i) => [i.id, i]))
  return h('div', { class: 'market-overview' },
    M.stale ? h('p', { class: 'muted small stale' }, 'Die Gruppierung stammt aus einem früheren Durchlauf als die Einträge.') : null,
    alerts.length ? h('div', {}, h('h3', {}, 'Preisalarme'),
      h('ul', { class: 'feed' }, ...alerts.map((a) => {
        const it = byId.get(a.id)
        return h('li', {},
          h('button', { type: 'button', onclick: () => it && openDetail(it) }, it?.title ?? a.id),
          h('span', { class: `badge down${a.isNew ? ' new' : ''}`, title: a.shown ? 'vom Verkäufer durchgestrichener Preis' : 'vom Wächter beobachtete Senkung' },
            `${eur(a.fromCents)} → ${eur(a.toCents)} (−${a.pct} %)`))
      }))) : null,
    h('h3', {}, 'Produktgruppen'),
    h('div', { class: 'groups' }, ...M.categories.map((c) => h('details', { open: c.groups.length <= 6 },
      h('summary', {}, `${c.icon ?? ''} ${c.label} `, h('span', { class: 'muted' }, `${c.groups.length} Gruppen`)),
      h('ul', { class: 'group-list' }, ...c.groups.map((gid) => M.groupById[gid]).filter(Boolean).map((g) =>
        h('li', {}, h('button', { type: 'button', class: 'ref', 'aria-pressed': String(S.q.group === g.id), onclick: () => showGroup(g.id) }, g.label),
          h('span', { class: 'muted small' }, ` ${g.members.length}${g.stats?.activeN ? ` · Median ${eur(g.stats.median)}` : ''}${g.accessoryMembers?.length ? ` · ${g.accessoryMembers.length} Zubehör` : ''}`))))))))
}

function marketPanel(items) {
  const m = marketStats(items)
  const all = [...m.values.asking, ...m.values.ended]
  const children = [
    h('h2', {}, `${listLabel(S.q.list)} · Preisniveau`),
    h('div', { class: 'stats' },
      stat(m.asking.n, 'aktuell angeboten'),
      stat(m.asking.n ? eur(m.asking.median) : '–', 'Median Angebot'),
      stat(m.asking.n ? `${eur(m.asking.p25)} – ${eur(m.asking.p75)}` : '–', 'mittlere Hälfte'),
      stat(m.ended.n, 'beendet / reserviert', 'gone'),
      stat(m.ended.n ? eur(m.ended.median) : '–', 'Median zuletzt verlangt', 'gone')),
  ]
  if (m.band) {
    children.push(h('div', { class: 'band' }, 'Verkaufen: realistisch ', h('b', {}, `${eur(m.band.lo)} – ${eur(m.band.hi)}`),
      h('span', { class: 'muted small' }, m.band.basis === 'ended'
        ? ' (aus den letzten Preisen beendeter Anzeigen)'
        : ' (aus aktuellen Angeboten — noch zu wenige beendete)')))
  }
  if (all.length >= 2) children.push(marketChart(m))
  children.push(h('div', { class: 'caveat' },
    'Kleinanzeigen veröffentlicht keine Verkaufspreise. „Beendet“ heißt: gelöscht oder reserviert, mit dem zuletzt '
    + 'verlangten Preis — oft verkauft, nicht immer. Gratis-Angebote zählen nicht mit.'))
  return h('div', { class: 'panel' }, ...children)
}

function marketChart(m) {
  const W = 600
  const H = 150
  const pad = 22
  const range = chartRange([...m.values.asking, ...m.values.ended])
  const { lo } = range
  const hi = range.hi > lo ? range.hi : lo + 1
  const bins = histogram(m.values.asking, lo, hi, 14)
  const max = Math.max(1, ...bins.map((b) => b.n))
  const bw = (W - 2 * pad) / bins.length
  const x = (v) => pad + ((Math.min(v, hi) - lo) / (hi - lo)) * (W - 2 * pad)
  const last = bins.length - 1
  return svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Preisverteilung' },
    ...bins.map((b, i) => svg('rect', {
      class: 'ask', x: pad + i * bw + 1, width: Math.max(1, bw - 2),
      y: H - pad - ((H - 2 * pad) * b.n) / max, height: ((H - 2 * pad) * b.n) / max,
    }, svg('title', {}, i === last && range.clipped ? `ab ${eur(b.lo)}: ${b.n}` : `${eur(b.lo)}–${eur(b.hi)}: ${b.n}`))),
    ...m.values.ended.map((v) => svg('circle', { class: 'end', cx: x(v), cy: H - pad + 6, r: 3.5 }, svg('title', {}, `beendet: ${eur(v)}`))),
    svg('line', { class: 'axis', x1: pad, x2: W - pad, y1: H - pad, y2: H - pad }),
    svg('text', { x: pad, y: H - 4 }, eur(lo)),
    svg('text', { x: W - pad, y: H - 4, 'text-anchor': 'end' }, range.clipped ? `≥ ${eur(hi)} (${range.clipped} darüber)` : eur(hi)))
}

/** Through CSSOM, not a style attribute: the CSP (`style-src 'self'`) blocks inline attributes. */
function progressFill(pct) {
  const el = h('span')
  el.style.width = `${pct}%`
  return el
}

function catalogPanel(items) {
  const done = items.filter((i) => i.ext?.detailFetched === true).length
  const a1 = items.filter((i) => i.ext?.a1miniCompatible === true).length
  const noAms = items.filter((i) => i.ext?.printableWithoutAms === true).length
  const pct = items.length ? Math.round((done / items.length) * 100) : 0
  return h('div', { class: 'panel' },
    h('h2', {}, 'MakerWorld · Katalog'),
    h('div', { class: 'stats' },
      stat(items.length, 'Modelle'),
      stat(a1, 'A1 mini kompatibel'),
      stat(noAms, 'ohne AMS druckbar'),
      stat(`${pct} %`, 'mit Details')),
    done < items.length
      ? [h('div', { class: 'progress' }, progressFill(pct)),
        h('div', { class: 'muted small' }, `${items.length - done} Modelle warten auf ihre Detailseite — die Box holt 20 pro Durchlauf.`)]
      : null)
}

// ── detail ──────────────────────────────────────────────────────────────────────────────────

function sparkline(points) {
  if (points.length < 2) return null
  const W = 300
  const H = 60
  const xs = points.map((p) => p.at)
  const ys = points.map((p) => p.cents)
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)]
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)]
  const px = (v) => 4 + ((v - x0) / ((x1 - x0) || 1)) * (W - 8)
  const py = (v) => H - 6 - ((v - y0) / ((y1 - y0) || 1)) * (H - 12)
  return svg('svg', { class: 'spark', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Preisverlauf' },
    svg('polyline', { points: points.map((p) => `${px(p.at)},${py(p.cents)}`).join(' ') }),
    ...points.map((p) => svg('circle', { cx: px(p.at), cy: py(p.cents), r: 2.5 }, svg('title', {}, `${new Date(p.at).toLocaleDateString('de-DE')}: ${eur(p.cents)}`))))
}

function flatExt(ext) {
  const rows = []
  for (const [k, v] of Object.entries(ext ?? {})) {
    if (v == null || v === '') continue
    if (typeof v === 'object' && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v)) if (typeof v2 !== 'object') rows.push([k2, String(v2)])
    } else if (!Array.isArray(v)) {
      rows.push([labelOf(k), typeof v === 'boolean' ? (v ? 'ja' : 'nein') : String(v)])
    }
  }
  return rows
}

function openDetail(it) {
  const events = S.eventsById.get(it.id) ?? []
  const series = priceSeries(it, events)
  const link = safeHref(it.url)
  const metrics = Object.entries(it.metrics ?? {}).filter(([, v]) => typeof v === 'number')
  const rows = [
    ...metrics.map(([k, v]) => [labelOf(k), formatMetric(`metrics.${k}`, v)]),
    ...flatExt(it.ext),
    ['Listen', (it.lists ?? []).map(listLabel).join(', ') || '–'],
    ['Zuerst gesehen', it.times?.firstSeenAt ? new Date(it.times.firstSeenAt).toLocaleString('de-DE') : '–'],
    ['Zuletzt gesehen', it.times?.lastSeenAt ? new Date(it.times.lastSeenAt).toLocaleString('de-DE') : '–'],
    ['Online', it.liveness?.state === 'gone'
      ? `nein — beendet${it.liveness.evidence?.kind ? ` (${it.liveness.evidence.kind})` : ''}`
      : ({ live: 'ja', restricted: 'eingeschränkt' }[it.liveness?.state] ?? 'unbekannt')],
  ]
  // What the human said about it, from their own tools (an openbrowsertabs "why", a note).
  const u = it.user ?? {}
  if (u.reaction) rows.unshift(['Warum', REACTION_LABEL[u.reaction] ?? u.reaction])
  if (u.note) rows.unshift(['Notiz', u.note])
  if (u.summary) rows.unshift(['Deine Zusammenfassung', u.summary])
  const timeline = events.map((e) => [e, e.kind === 'new' ? ['erstmals erfasst', ''] : eventText(e)]).filter(([, t]) => t)
  const connections = connectionsOf(it.id)
  const dlg = $('detail')
  dlg.replaceChildren(
    h('button', { type: 'button', class: 'close', 'aria-label': 'Schließen', onclick: () => dlg.close() }, '×'),
    h('div', { class: 'detail' },
      h('div', {}, thumbEl(it), sparkline(series)),
      h('div', {},
        h('h2', { id: 'detail-title' }, it.title || '(ohne Titel)'),
        priceLine(it),
        h('div', { class: 'badges' }, ...badges(it)),
        it.summary ? h('p', { class: 'summary-text' }, it.summary) : null,
        h('dl', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
        marketSection(it),
        connections,
        timeline.length
          ? h('ul', { class: 'timeline' }, ...timeline.reverse().map(([e, [text]]) =>
            h('li', {}, h('span', { class: 'when' }, when(e.at)), h('span', {}, text))))
          : null,
        link ? h('a', { class: 'out', href: link, target: '_blank', rel: 'noopener noreferrer' }, `Auf ${SOURCES[it.source] ?? it.source} öffnen ↗`) : null)))
  dlg.showModal()
}

$('detail').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close() })

// ── the knowledge graph ─────────────────────────────────────────────────────────────────────

const REACTION_LABEL = { idea: '💡 Idee', understand: '🤔 Verstehen', build: '🛠️ Bauen', reference: '🔖 Merken', now: '🔥 Bald lesen' }
const SOURCE_SHORT = { makerworld: 'MW', kleinanzeigen: 'KA', youtube: 'YT', openbrowsertabs: 'OT' }
const SOURCE_NAME = { makerworld: 'MakerWorld', kleinanzeigen: 'Kleinanzeigen', youtube: 'YouTube', openbrowsertabs: 'Open tabs' }

const itemById = (id) => S.byId?.get(id) ?? S.items.find((i) => i.id === id)

function sourceChip(it) {
  return h('span', { class: `src src-${it.source}`, title: SOURCE_NAME[it.source] ?? it.source }, SOURCE_SHORT[it.source] ?? it.source)
}

/** A clickable item reference: source badge and title, opens that item. */
function itemRef(id) {
  const it = itemById(id)
  if (!it) return h('span', { class: 'muted' }, id)
  return h('button', { type: 'button', class: 'ref', onclick: () => openDetail(it) },
    sourceChip(it), ' ', it.title || '(ohne Titel)')
}

/** "Verbindungen" in the detail view: each related item with the sentence that explains it. */
function connectionsOf(id) {
  const rel = S.graph?.related?.[id]
  if (!rel?.length) return S.graph ? h('p', { class: 'muted small' }, 'Keine Verbindungen — lieber nichts als etwas Falsches.') : null
  return h('div', { class: 'connections' },
    h('h3', {}, 'Verbindungen'),
    h('ul', {}, ...rel.map((r) => h('li', {}, itemRef(r.id), h('div', { class: 'why' }, r.why.join(' · '))))),
    staleNote())
}

/** Said wherever connections are shown, when the graph is older than the items on screen. */
function staleNote() {
  return S.graph?.stale
    ? h('p', { class: 'muted small stale' }, 'Diese Verbindungen stammen aus einem früheren Durchlauf als die Einträge — '
      + 'der Graph wurde zuletzt nicht neu gebaut (doctor.sh sagt, warum).')
    : null
}

// ── Entdecken: the "Für dich" feed (logic in lib/foryou.js) ─────────────────────────────────

const FEED_FIRST = 6
const FEED_STEP = 6
/** How far below the screen the feed keeps cards ready, in px: a few wheel flicks. */
const FEED_AHEAD = 2400
const JUDGMENTS_KEY = 'stashling.judgments'
const SEEN_KEY = 'stashling.foryou.seen'
const KIND_ICON = { bridge: '⟷', theme: '▦', drop: '↘', deal: '€', stack: '◎', creator: '♥', fresh: '✦', moment: '◷', again: '↺' }
const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } }

/** How long a card must stay in view to count as seen (and sink in tomorrow's feed). */
const SEEN_MS = 1000
const F = { cards: [], shown: 0, observer: null, root: null, watch: null, dwell: null, dwellTimer: 0 }

function readJudgments() { return parseJudgments(store(JUDGMENTS_KEY) ?? '[]') }
function writeJudgments(list) { store(JUDGMENTS_KEY, JSON.stringify(list.slice(-5000))) }
function readSeen() {
  try { const v = JSON.parse(store(SEEN_KEY) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} }
}

/** Keys first shown on an earlier day; the key keeps the day it was FIRST shown, so a reload today changes nothing. */
function markSeen(keys, seed) {
  const seen = readSeen()
  let changed = false
  for (const k of keys) if (!seen[k]) { seen[k] = seed; changed = true }
  if (!changed) return
  const entries = Object.entries(seen)
  store(SEEN_KEY, JSON.stringify(Object.fromEntries(entries.slice(-3000))))
}

function stopFeed() {
  F.observer?.disconnect()
  F.observer = null
  F.watch?.disconnect()
  F.watch = null
  clearTimeout(F.dwellTimer)
}

/**
 * Seen means looked at: half a card in view for SEEN_MS. Rendering alone (the next six load
 * ahead of the scroll) marks nothing. Without IntersectionObserver nothing is marked — a card
 * not sinking tomorrow is better than every rendered card sinking.
 */
function watchSeen(el) {
  if (typeof IntersectionObserver !== 'function') return
  if (!F.watch) {
    F.dwell = dwellTracker(SEEN_MS)
    const flush = () => {
      const keys = F.dwell.due(performance.now())
      if (keys.length) markSeen(keys, S.feedSeed)
    }
    F.watch = new IntersectionObserver((entries) => {
      const now = performance.now()
      const left = []
      for (const e of entries) {
        const key = e.target.dataset.key
        if (e.isIntersecting && e.intersectionRatio >= 0.5) F.dwell.enter(key, now)
        else if (F.dwell.leave(key, now)) left.push(key)
      }
      if (left.length) markSeen(left, S.feedSeed)
      clearTimeout(F.dwellTimer)
      F.dwellTimer = setTimeout(flush, SEEN_MS + 50)
    }, { threshold: [0, 0.5] })
  }
  F.watch.observe(el)
}

/**
 * The scroll check behind the observer: some embedded or background views never deliver
 * IntersectionObserver callbacks, and a feed that stops at six cards is a broken feed.
 */
function nearEnd() {
  const s = F.root?.parentElement?.querySelector('.fy-sentinel')
  if (!s || !s.isConnected) return
  // Until the end is AHEAD below the screen: the observer fires only when the sentinel crosses the
  // margin, so one batch that leaves it inside would stall the feed, and a fast wheel hit the
  // bottom and waited for the next batch.
  for (let i = 0; i < 10 && F.shown < F.cards.length && s.getBoundingClientRect().top < innerHeight + FEED_AHEAD; i++) appendCards(FEED_STEP)
}
let feedTick = 0
addEventListener('scroll', () => {
  if (S.view !== 'discover' || feedTick) return
  // A timer, not requestAnimationFrame: a background view may never paint a frame either.
  feedTick = setTimeout(() => { feedTick = 0; nearEnd() }, 80)
}, { passive: true })

/** The second brain's front page: one column of cards, one idea each, best first. */
function discoverView() {
  stopFeed()
  const now = Date.now()
  const seed = dayKey(now)
  if (!S.feedCands || S.feedSeed !== seed) {
    S.feedCands = candidates({ items: S.items, graph: S.graph, market: S.market, signals: S.signals, events: S.eventsById, now, seed })
    S.feedSeed = seed
  }
  const seenBefore = new Set(Object.entries(readSeen()).filter(([, d]) => d !== seed).map(([k]) => k))
  F.dwell = null
  F.cards = buildFeed(S.feedCands, { seed, judgments: readJudgments(), seenBefore, limit: 150 })
  F.shown = 0
  const list = h('div', { class: 'fy-list', role: 'feed', 'aria-label': 'Für dich' })
  const sentinel = h('div', { class: 'fy-sentinel', 'aria-hidden': 'true' })
  F.root = list
  const head = h('div', { class: 'fy-head' },
    h('div', {}, h('h2', {}, 'Für dich'),
      h('div', { class: 'muted small' }, `${new Date(now).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })} · ${F.cards.length} Karten · j/k zum Blättern`)),
    exportButton())
  const view = h('div', { class: 'fy' }, staleNote(), head, list, sentinel,
    h('p', { class: 'fy-end muted small', hidden: true }, 'Das war alles für heute. Morgen mischt sich der Stapel neu.'))
  appendCards(FEED_FIRST)
  if (!F.cards.length) list.append(h('p', { class: 'muted' }, 'Noch nichts zu entdecken — der Graph braucht ein paar Einträge mehr.'))
  if (typeof IntersectionObserver === 'function') {
    F.observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) nearEnd()
    }, { rootMargin: `${FEED_AHEAD}px 0px` })
    // Observed after the view is in the document; queueMicrotask runs after replaceChildren. The
    // first fill does not wait for the observer: a view that delivers no callbacks (measured: a
    // hidden pane) stopped at six cards on a phone, whose six end above FEED_AHEAD.
    queueMicrotask(() => { F.observer?.observe(sentinel); nearEnd() })
  } else {
    appendCards(F.cards.length)
  }
  return view
}

function appendCards(n) {
  if (!F.root) return
  const next = F.cards.slice(F.shown, F.shown + n)
  if (!next.length) {
    F.root.parentElement?.querySelector('.fy-end')?.removeAttribute('hidden')
    stopFeed()
    return
  }
  const first = F.shown === 0
  const els = next.map(feedCard)
  F.root.append(...els)
  F.shown += next.length
  for (const el of els) watchSeen(el)
  if (first) { try { performance.mark('stashling:first-card') } catch { /* old browser */ } }
  if (F.shown >= F.cards.length) F.root.parentElement?.querySelector('.fy-end')?.removeAttribute('hidden')
}

function exportButton() {
  const n = latestVerdicts(readJudgments()).size
  return h('button', {
    type: 'button', class: 'fy-export', disabled: n === 0, title: 'Deine 👍/👎 als JSON — für den Graph-Benchmark',
    onclick: downloadJudgments,
  }, 'Bewertungen exportieren', h('span', { class: 'n' }, n))
}

function refreshExport() {
  const old = document.querySelector('.fy-export')
  if (old) old.replaceWith(exportButton())
}

function downloadJudgments() {
  const file = exportJudgments(readJudgments(), { at: Date.now(), generation: S.meta?.generation ?? null })
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(file, null, 2)}\n`], { type: 'application/json' }))
  const a = h('a', { href: url, download: `stashling-judgments-${dayKey(Date.now())}.json` })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function verdictOf(key) { return latestVerdicts(readJudgments()).get(key)?.verdict ?? null }

function judge(c, verdict) {
  const list = readJudgments().filter((j) => j.key !== c.key)
  if (verdict) list.push(judgment(c, verdict, Date.now()))
  writeJudgments(list)
  refreshExport()
}

/** A picture that opens its item. */
function pic(it, cls) {
  return h('button', { type: 'button', class: `fy-pic ${cls}`, 'aria-label': `${it.title || 'Eintrag'} öffnen`, onclick: () => openDetail(it) },
    thumbEl(it, 'fy-img'), sourceChip(it))
}

function feedCard(c) {
  const its = c.ids.map(itemById).filter(Boolean)
  const media = c.kind === 'bridge'
    ? h('div', { class: 'fy-media pair' }, ...its.map((it) => pic(it, '')), h('span', { class: 'fy-link', 'aria-hidden': 'true' }, '⟷'))
    : its.length > 1
      ? h('div', { class: `fy-media mosaic n${its.length}` }, ...its.map((it, i) => pic(it, i === 0 ? 'big' : '')))
      : h('div', { class: 'fy-media single' }, ...its.map((it) => pic(it, '')))
  const primary = itemById(c.primary) ?? its[0]
  const lead = its.length === 1 ? its[0] : null
  const v = verdictOf(c.key)
  const up = h('button', { type: 'button', class: 'fy-up', 'aria-pressed': String(v === 'up'), title: 'Mehr davon' }, '👍 spannend')
  const down = h('button', { type: 'button', class: 'fy-down', title: 'Karte ausblenden und als Fehler merken' },
    c.kind === 'bridge' ? '👎 falsche Verbindung' : '👎 passt nicht')
  const el = h('article', { class: `fy-card k-${c.kind}`, tabindex: '0', 'data-key': c.key, 'aria-label': c.hook },
    media,
    h('div', { class: 'fy-body' },
      h('div', { class: 'fy-kind' }, h('span', { 'aria-hidden': 'true' }, KIND_ICON[c.kind] ?? '•'), ' ', KIND_LABEL[c.kind] ?? c.kind),
      h('h3', { class: 'fy-hook' }, c.hook),
      c.sub ? h('p', { class: 'fy-sub' }, c.sub) : null,
      lead ? h('div', { class: 'fy-title' }, lead.title || '(ohne Titel)', priceLine(lead, c.about?.price ? c.about.price.from : undefined))
        : h('div', { class: 'fy-refs' }, ...its.map((it) => itemRef(it.id))),
      h('div', { class: 'fy-react' }, up, down)))
  up.addEventListener('click', () => {
    const on = up.getAttribute('aria-pressed') !== 'true'
    judge(c, on ? 'up' : null)
    up.setAttribute('aria-pressed', String(on))
  })
  down.addEventListener('click', () => {
    judge(c, 'down')
    const undo = h('button', { type: 'button', class: 'link' }, 'Rückgängig')
    const note = h('div', { class: 'fy-gone muted small', role: 'status' }, 'Ausgeblendet — landet in deinen Bewertungen. ', undo)
    undo.addEventListener('click', () => { judge(c, null); note.replaceWith(feedCard(c)) })
    el.replaceWith(note)
  })
  el.addEventListener('click', (e) => {
    if (e.target.closest('button, a')) return
    if (primary) openDetail(primary)
  })
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target === el && primary) { e.preventDefault(); openDetail(primary) }
  })
  return el
}

/**
 * A step still scrolling to its card: the next press moves on from there (lib/foryou.js stepTarget).
 * It is pending until the page ARRIVES at the step's scroll position, not for a fixed time: on a
 * busy machine a smooth scroll took longer than the 450 ms once assumed, the next press then read
 * the half-scrolled screen and stepped behind (measured: 8 presses, 6 cards). The reader's own
 * wheel, touch, click or another key ends it; STEP_MAX_MS is the backstop.
 */
let stepping = { index: -1, y: 0, until: 0 }
const STEP_MAX_MS = 2500
const stepPending = (now) => stepping.index >= 0 && now < stepping.until && Math.abs(scrollY - stepping.y) > 2
const stepCancel = () => { stepping.index = -1 }
for (const ev of ['wheel', 'touchstart', 'pointerdown']) addEventListener(ev, stepCancel, { passive: true, capture: true })
addEventListener('keydown', (e) => { if (e.key !== 'j' && e.key !== 'k') stepCancel() }, { capture: true })

/** j/k: from card to card, the card's top STEP_PARK px under the sticky header (the reading line stepTarget uses). */
function stepFeed(dir, repeat = false) {
  const cards = [...document.querySelectorAll('.fy-card')]
  if (!cards.length) return
  const inset = Math.max(0, document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0)
  const now = performance.now()
  const at = stepTarget(cards.map((c) => c.getBoundingClientRect()), {
    dir,
    focus: cards.indexOf(document.activeElement?.closest?.('.fy-card')),
    pending: stepPending(now) ? stepping.index : -1,
    inset,
    height: innerHeight,
  })
  if (at < 0) return
  const next = cards[at]
  next.focus({ preventScroll: true })
  // A held key or a press while a step still scrolls jumps: smooth scrolls that interrupt each other jitter.
  const smooth = !repeat && !stepPending(now) && !reducedMotion()
  // Where the page will come to rest: near the end of the feed the last cards cannot reach the line.
  const y = Math.max(0, Math.min(scrollY + next.getBoundingClientRect().top - inset - STEP_PARK, document.documentElement.scrollHeight - innerHeight))
  stepping = { index: at, y, until: now + STEP_MAX_MS }
  scrollTo({ top: y, behavior: smooth ? 'smooth' : 'auto' })
}

// "Neu seit dem letzten Besuch" is the isNew signal over 7 days; the visit stamp is kept for a
// future per-viewer view and is a convenience only — nothing depends on it surviving.
store('stashling.lastVisit', String(Date.now()))

load()
