/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Product specs from a Kleinanzeigen ad, and the market's price groups that depend on them.
 *
 * The table in fixtures/kleinanzeigen-specs/cases.fixture.json is the bulk of it: one invented
 * ad per rule or trap, with what must be extracted and what must stay absent. The tests below it
 * pin the properties a table cannot show well: provenance, the shape the sidecar carries, and
 * what a spec does to the market's groups, scores and anchors.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  SCHEMAS, SPEC_SOURCES, compactSpec, detectCategory, extractProductSpec, specInputFromItem, specSplitKey,
} from '../src/plugins/kleinanzeigen-specs.js'
import { buildMarket } from '../src/plugins/kleinanzeigen-market.js'

const FIX = JSON.parse(readFileSync(new URL('../../../fixtures/kleinanzeigen-specs/cases.fixture.json', import.meta.url), 'utf8'))
const spec = (title, description = '', o = {}) => extractProductSpec({ title, description, descriptionKind: description ? 'full' : 'none', ...o })
const val = (s, f) => s.fields[f]?.value ?? null

// ── the case table ──────────────────────────────────────────────────────────────────────────

for (const c of FIX.cases) {
  test(`case ${c.id} [vision:gk-spec-fields-provenance] [vision:gk-spec-traps]`, () => {
    const s = extractProductSpec(c.input)
    const e = c.expect
    assert.equal(s.category, e.category, 'category')
    for (const [f, want] of Object.entries(e.fields ?? {})) assert.deepEqual(val(s, f), want, f)
    if ('productKey' in e) assert.equal(s.productKey, e.productKey, 'productKey')
    if ('multiItem' in e) assert.equal(s.multiItem, e.multiItem, 'multiItem')
    if ('conflicts' in e) assert.deepEqual(s.conflicts.map((x) => x.field).sort(), [...e.conflicts].sort(), 'conflicts')
    if ('warnings' in e) assert.deepEqual(s.warnings.map((w) => w.kind), e.warnings, 'warnings')
    if ('complete' in e) assert.equal(s.completeness.score === 1, e.complete, `completeness ${JSON.stringify(s.completeness)}`)
    for (const [f, srcs] of Object.entries(e.sources ?? {})) assert.deepEqual(s.fields[f].sources ?? [s.fields[f].source], srcs, `${f} sources`)
  })
}

test('the case table covers every rule it claims to (no case is silently empty)', () => {
  assert.ok(FIX.cases.length >= 25)
  assert.equal(new Set(FIX.cases.map((c) => c.id)).size, FIX.cases.length, 'ids are unique')
  for (const c of FIX.cases) assert.ok(c.input.title.startsWith('Beispiel'), `${c.id}: synthetic title`)
})

// ── provenance ──────────────────────────────────────────────────────────────────────────────

test('every value says where it came from, how sure, and from what text [vision:gk-spec-fields-provenance]', () => {
  const s = spec('Beispiel MacBook Pro 14 M1 Pro 16GB RAM', 'Mit 512 GB SSD und 16 GB RAM.', { attributes: { zustand: 'Gut' } })
  for (const [name, f] of Object.entries(s.fields)) {
    assert.ok(SPEC_SOURCES.includes(f.source), `${name}.source`)
    assert.ok(f.confidence > 0 && f.confidence < 1, `${name}.confidence`)
    assert.equal(typeof f.match, 'string', `${name}.match`)
  }
  assert.equal(s.fields.storageGb.source, 'description')
  assert.equal(s.fields.condition.source, 'attributes')
  assert.deepEqual(s.fields.ramGb.sources, ['title', 'description'], 'agreeing sources are all listed, best first')
  assert.ok(s.fields.ramGb.confidence > spec('Beispiel MacBook Pro 14 M1 Pro 16GB RAM').fields.ramGb.confidence, 'agreement raises confidence')
  const inferred = spec('Beispiel MacBook Air M2 8GB')
  assert.equal(inferred.fields.chip.inferred, 'no tier word')
  assert.equal(inferred.fields.chip.tier, 'base')
  assert.equal(inferred.fields.ramGb.inferred, 'small GB is memory')
})

test('empty beats fabricated: nothing is filled from what a model usually has [vision:gk-spec-fields-provenance]', () => {
  const s = spec('Beispiel MacBook Pro 14 M1 Pro')
  assert.deepEqual(Object.keys(s.fields).sort(), ['brand', 'chip', 'line', 'screenInch'])
  assert.deepEqual(s.completeness, { score: 0.6, required: ['line', 'screenInch', 'chip', 'ramGb', 'storageGb'], missing: ['ramGb', 'storageGb'] })
  assert.equal(s.productKey, 'apple-macbook-pro-14-m1pro', 'the key is built from what was found, and the completeness says what is missing')
  assert.equal(spec('Beispiel Mac-mini M2 16GB 512GB').completeness.score, 1, 'a Mac mini has no screen to miss')
})

test('a conflict is reported with every value and where each came from, never resolved [vision:gk-spec-conflicts-reported]', () => {
  const s = spec('Beispiel MacBook Pro 14 M1 Pro 16GB RAM', 'Ausgestattet mit 32 GB RAM.')
  assert.equal(s.fields.ramGb, undefined)
  assert.deepEqual(s.conflicts, [{ field: 'ramGb', values: [
    { value: 16, sources: ['title'], match: '16GB RAM' },
    { value: 32, sources: ['description'], match: '32 GB RAM' },
  ] }])
  const chip = spec('Beispiel MacBook Pro 14 M1 Pro', 'Der Chip ist ein M1 Max.')
  assert.equal(chip.fields.chip, undefined, 'two stated tiers conflict; only an inferred one is refined')
  assert.equal(chip.productKey, 'apple-macbook-pro-14', 'and the key stops at what is certain')
})

// ── traps, beyond the table ─────────────────────────────────────────────────────────────────

test('traps: the item is not what it is compatible with, compared to, or sold with [vision:gk-spec-traps]', () => {
  const cmp = spec('Beispiel Mac Studio M2 Max', 'Deutlich schneller als ein M1 mit 16 GB RAM.')
  assert.equal(val(cmp, 'chip'), 'M2 Max')
  assert.equal(val(cmp, 'ramGb'), null, '"als …" is a comparison')
  const extras = spec('Beispiel MacBook Air 13 M1', 'Inkl. 2 TB SSD extern. Zusätzlich 128 GB SD-Karte.')
  assert.equal(val(extras, 'storageGb'), null)
  const neg = spec('Beispiel Heim-NAS mit 4 Schaechten, 4 GB RAM, ohne Platten')
  assert.deepEqual([neg.category, val(neg, 'ramGb'), val(neg, 'storageGb')], ['computer', 4, null])
  assert.equal(val(spec('Beispiel MacBook Pro 14 M1 Pro', 'Weniger als 100 Zyklen.'), 'batteryCycles'), 100, '"weniger als" is a bound, not a comparison')
  assert.equal(spec('Beispiel MacBook Pro 14 M1 Pro', 'Weniger als 100 Zyklen.').fields.batteryCycles.bound, 'max')
  const cut = spec('Beispiel Apple MacBook Pro 16 Zoll – M2 Max – 96 GB RAM – 4 TB SSD – Space')
  assert.equal(val(cut, 'colour'), null, 'a title cut at the site limit does not name a colour by its first word')
  const cutChip = spec('Beispiel Apple Mac mini, sehr gepflegt, mit Rechnung und Karton, M3')
  assert.ok(cutChip.fields.chip == null && 'Beispiel Apple Mac mini, sehr gepflegt, mit Rechnung und Karton, M3'.length >= 65)
  assert.equal(val(spec('Beispiel Apple Mac mini, gepflegt, mit Rechnung, M3'), 'chip'), 'M3', 'below the limit nothing was cut')
  const stub = spec('Beispiel Mac mini mit M2 Pro, 32 GB und 4TB, Rechnung vorhanden, sehr gute Ko')
  assert.deepEqual([val(stub, 'storageGb'), val(stub, 'ramGb')], [4096, 32], 'a stub at the cut ("Ko") costs nothing before it')
  assert.equal(val(spec('Beispiel MacBook Air 13 M1 8GB 256GB, mit Rechnung, Neu'), 'condition'), 'new')
  assert.equal(val(spec('Beispiel MacBook Air 13 M1 8GB 256GB, gepflegt, mit Rechnung und OVP, Neu'), 'condition'), null,
    'a "Neu" at the end of a cut title may have been "Neuwertig"')
  const snip = spec('Beispiel MacBook Pro 14 M1 Pro', 'Technische Daten: Apple M3...', { descriptionKind: 'snippet' })
  assert.equal(val(snip, 'chip'), 'M1 Pro', 'the untiered chip at a snippet\'s cut is still distrusted, so no conflict')
})

test('a negation reaches its noun, not the next value [vision:gk-spec-traps]', () => {
  assert.equal(val(spec('Beispiel Mac mini M2', 'Ohne Netzteil 16 GB RAM verbaut.'), 'ramGb'), 16)
  assert.equal(val(spec('Beispiel Mac mini M2', 'Ohne die 512 GB SSD.'), 'storageGb'), null)
  assert.equal(val(spec('Beispiel Mac mini M2', 'Kein zusaetzlicher 16 GB RAM Riegel.'), 'ramGb'), null)
  assert.equal(val(spec('Beispiel Mac mini M2', 'Nicht in gutem Zustand.'), 'condition'), null)
})

test('a computer: a GPU next to a PC and its RAM is a part, and a model is found past series words [vision:gk-spec-traps]', () => {
  const cat = (t) => detectCategory(t).category
  assert.equal(cat('Beispiel Selbstbau Gaming PC mit 64GB RAM und RTX 4060'), 'computer', 'RAM and a PC word: the GPU is inside')
  assert.equal(cat('Beispiel RTX 4060 Ti ausgebaut aus PC'), 'other', 'no system RAM: the card is for sale')
  assert.equal(cat('Beispiel Gaming PC RTX 4060'), 'other', 'a GPU and a PC word alone stay undecided, so not a computer')
  assert.equal(cat('Beispiel Radeon Grafikkarte, 16GB RAM im PC getestet'), 'other', 'a graphics card says so')
  const model = (t) => val(spec(t), 'model')
  assert.equal(model('Beispiel TerraMaster Disk Station F9-123 NAS'), 'f9-123', 'up to three tokens after the brand')
  assert.equal(model('Beispiel QNAP TS 0815 NAS'), 'ts-0815', 'a series prefix written apart')
  assert.equal(model('Beispiel QNAP TS-0815 NAS'), 'ts-0815', 'is the same model as written with a hyphen')
  assert.equal(model('Beispiel Beelink Mini PC SER9'), 'ser9', '"PC" is not a series prefix')
  assert.equal(model('Beispiel Synology NAS 1234'), null, 'nor is "NAS", and a bare number is no model')
})

test('condition: the stronger phrase wins its span, in German and English [vision:gk-spec-traps]', () => {
  const c = (d) => val(spec('Beispiel Mac mini M2', d), 'condition')
  assert.equal(c('Ein Geraet in sehr gutem, kaum benutztem Zustand.'), 'very-good', 'words between the grade and its noun')
  assert.equal(c('Der Zustand ist sehr gut.'), 'very-good')
  assert.equal(c('Der Zustand ist gut.'), 'good')
  assert.equal(c('In good shape, minor marks.'), 'good')
  assert.equal(c('Optisch wie neue Ware.'), 'like-new')
})

test('a seller listing several devices gets no product key and no price group [vision:gk-spec-traps]', () => {
  assert.deepEqual(detectCategory('Beispiel 2x MacBook Air M1'), { category: 'mac', multiItem: true })
  assert.deepEqual(detectCategory('Beispiel Regal 56 x 37 cm'), { category: 'other', multiItem: false }, 'dimensions are not a count')
  const s = spec('Beispiel MacBook Air und Mac mini M1 8GB')
  assert.equal(s.productKey, null)
  assert.equal(specSplitKey(s), null)
})

// ── the item, as input ──────────────────────────────────────────────────────────────────────

test('the description is read from ext.description, then a migrated raw record, then the summary [vision:gk-spec-description-kept]', () => {
  const base = { source: 'kleinanzeigen', title: 'Beispiel MacBook Pro 14 M1 Pro', summary: 'Kurz und gut...' }
  assert.deepEqual(specInputFromItem({ ...base, ext: { description: 'Lang: 32 GB RAM' } }),
    { title: base.title, description: 'Lang: 32 GB RAM', descriptionKind: 'full', attributes: null })
  const raw = { contentType: 'application/json', connectorVersion: 'kleinanzeigen-companion-migrate/1.0.0', body: JSON.stringify({ description: 'Aus dem Export: 16 GB RAM' }) }
  assert.equal(specInputFromItem({ ...base, ext: {}, raw }).description, 'Aus dem Export: 16 GB RAM')
  assert.equal(specInputFromItem({ ...base, ext: {}, raw: { ...raw, connectorVersion: 'other/1' } }).descriptionKind, 'snippet', 'only the migrator\'s raw record is read')
  assert.equal(specInputFromItem({ ...base, summary: 'Ganz ohne Ellipse' }).descriptionKind, 'full', 'a detail fetch writes the whole description into summary')
  assert.equal(specInputFromItem({ ...base, summary: '' }).descriptionKind, 'none')
  assert.deepEqual(specInputFromItem({ ...base, ext: { attributes: { zustand: 'Gut' } } }).attributes, { zustand: 'Gut' })
})

test('the sidecar form drops only what is empty [vision:gk-spec-fields-provenance]', () => {
  const s = spec('Beispiel MacBook Pro 14 M1 Pro 16GB RAM 512GB SSD')
  const c = compactSpec(s)
  assert.deepEqual(Object.keys(c), ['v', 'category', 'fields', 'productKey', 'completeness', 'text'])
  assert.deepEqual(c.completeness, { score: 1, missing: [] })
  assert.deepEqual(c.text, { title: true, description: 'none', attributes: 0, images: 0 })
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c, 'plain JSON')
  const o = compactSpec(spec('Beispiel Lampe'))
  assert.ok(!('completeness' in o), 'no schema, no completeness')
})

test('every schema names its fields; split and price fields are among them', () => {
  for (const [name, sc] of Object.entries(SCHEMAS)) {
    for (const f of sc.split) assert.ok(sc.fields.includes(f), `${name}.split ${f}`)
    for (const f of [...sc.price('macbook-pro'), ...sc.price('mac-mini')]) assert.ok(sc.fields.includes(f), `${name}.price ${f}`)
  }
  const laptop = specSplitKey(spec('Beispiel Lenovo ThinkPad 14 Zoll i5-1135G7 16GB RAM 512GB SSD'))
  assert.deepEqual([laptop.key, laptop.partial], ['lenovo-intel-i5-1135g7-16gb', false], 'a laptop splits by its CPU')
  const partial = specSplitKey(spec('Beispiel MacBook Pro 14 M2 Pro 1TB'))
  assert.deepEqual([partial.key, partial.partial], ['macbook-pro-m2pro-ram-x', true], 'an unknown RAM makes the key partial')
})

// ── the market: price groups by spec ────────────────────────────────────────────────────────

const NOW = 1_800_000_000_000
const DAY = 86_400_000
const RULES = { schema: 1, rules: [{ key: 'macbook-pro', label: 'MacBook Pro', cat: 'computer', match: 'macbook' }] }
let n = 0
function item(title, euros, o = {}) {
  n += 1
  return {
    id: `kleinanzeigen:${1100000000 + n}`, source: 'kleinanzeigen', title, summary: o.summary ?? '',
    lists: ['watchlist'], metrics: { priceCents: euros * 100 },
    times: { firstSeenAt: NOW - DAY - n, lastSeenAt: NOW - DAY },
    liveness: { state: 'live' }, membership: { state: 'listed' },
    ext: { saleState: 'active', shipping: false, negotiable: false, giveaway: false, ...(o.ext ?? {}) },
  }
}
const ITEMS = [
  item('Beispiel 16 GB RAM / 512 GB – MacBook Pro 14 mit M2 Pro', 950),
  item('Beispiel 16 GB RAM / 1 TB – MacBook Pro 14 mit M2 Pro', 1100),
  item('Beispiel 16 GB RAM / 512 GB – MacBook Pro 16 mit M2 Pro', 1200),
  item('Beispiel 96 GB RAM / 1 TB – MacBook Pro 14 mit M2 Max', 1900),
  item('Beispiel 96 GB RAM / 1 TB – MacBook Pro 16 mit M2 Max', 2000),
  item('Beispiel 96 GB RAM / 2 TB – MacBook Pro 16 mit M2 Max', 2100),
  item('Beispiel MacBook Pro, Zustand siehe Fotos', 1500),
  item('Beispiel Hülle für MacBook Pro 14', 20),
]
const PRO_KEY = 'macbook-pro~macbook-pro-m2pro-16gb'
const MAX_KEY = 'macbook-pro~macbook-pro-m2max-96gb'

test('off by default: one family, as grosse-kleinanzeigen groups it; every ad still carries its spec [vision:gk-spec-price-group-split]', () => {
  const m = buildMarket(ITEMS, { now: NOW, rules: RULES })
  assert.deepEqual(m.groups.map((g) => g.id), ['macbook-pro'])
  assert.equal(m.settings.splitBySpec, false)
  assert.ok(!('family' in m.groups[0]), 'an unsplit group has no split fields')
  const e = m.byItem[ITEMS[5].id]
  assert.equal(e.spec.productKey, 'apple-macbook-pro-16-m2max-96gb-2tb')
  assert.equal(e.spec.fields.chip.value, 'M2 Max')
  assert.equal(m.stats.specs.splitGroups, 0)
})

test('splitBySpec: an M2 Pro 16 GB and an M2 Max 96 GB are separate price groups [vision:gk-spec-price-group-split]', () => {
  const m = buildMarket(ITEMS, { now: NOW, rules: RULES, splitBySpec: true })
  const ids = m.groups.map((g) => g.id)
  assert.deepEqual(ids, [MAX_KEY, PRO_KEY, 'macbook-pro'])
  const [max, pro, rest] = m.groups
  assert.equal(pro.label, 'MacBook Pro · M2 Pro · 16 GB', 'the family\'s own name is not repeated')
  assert.deepEqual(pro.spec, { line: 'macbook-pro', chip: 'M2 Pro', ramGb: 16 })
  assert.deepEqual([pro.family, pro.specKey], ['macbook-pro', 'macbook-pro-m2pro-16gb'])
  assert.equal(pro.stats.median, 110000, 'each group\'s median is its own')
  assert.equal(max.stats.median, 200000)
  assert.deepEqual([rest.specKey, rest.spec, rest.members.length], [null, null, 2], 'unknown spec and the accessory stay under the family id')
  assert.equal(m.byItem[ITEMS[0].id].group, PRO_KEY)
  assert.equal(m.byItem[ITEMS[0].id].family, 'macbook-pro')
  assert.equal(m.byItem[ITEMS[0].id].priceRating.label, 'low', '950 vs its own 1100 median, not the mixed one')
  assert.deepEqual([m.stats.specs.splitFamilies, m.stats.specs.splitGroups], [1, 3])
  assert.equal(m.settings.splitBySpec, true)
})

test('splitBySpec: one known spec among unknowns is no evidence of a mix; anchors follow the id [vision:gk-spec-price-group-split]', () => {
  const one = buildMarket(ITEMS.filter((_, i) => i < 3 || i === 6), { now: NOW, rules: RULES, splitBySpec: true })
  assert.deepEqual(one.groups.map((g) => g.id), ['macbook-pro'])
  const anchored = buildMarket(ITEMS, { now: NOW, rules: RULES, splitBySpec: true, anchors: { 'macbook-pro': 1500, [MAX_KEY]: 2500 } })
  const by = Object.fromEntries(anchored.groups.map((g) => [g.id, g.anchorCents]))
  assert.deepEqual(by, { [MAX_KEY]: 250000, [PRO_KEY]: null, 'macbook-pro': 150000 },
    'a family anchor never prices a split-off spec it was not set for')
})

const rated = (m) => Object.values(m.byItem).filter((e) => e.priceRating).length

test('splitBySpec never costs a rating: a thin spec stays with its family and is compared across it [vision:gk-spec-split-keeps-ratings]', () => {
  // Three M2 Pro 16 GB (enough to stand alone), two M2 Max 96 GB (not), one ad with no spec.
  const items = [ITEMS[0], ITEMS[1], ITEMS[2], ITEMS[3], ITEMS[4], ITEMS[6]]
  const off = buildMarket(items, { now: NOW, rules: RULES })
  const on = buildMarket(items, { now: NOW, rules: RULES, splitBySpec: true })
  assert.deepEqual(on.groups.map((g) => g.id), [PRO_KEY, 'macbook-pro'], 'no group of two')
  assert.ok(rated(on) >= rated(off), `rated ${rated(on)} >= ${rated(off)}`)
  const rest = on.groups[1]
  assert.deepEqual(rest.comparison, { scope: 'family', note: 'Vergleich über ähnliche Konfigurationen', n: 6,
    stats: { ...off.groups[0].stats } }, 'the rest compares with the whole family, and says so')
  const e = on.byItem[ITEMS[3].id]
  assert.deepEqual([e.group, e.priceRating.basis, e.priceRating.note, e.priceRating.refCents],
    ['macbook-pro', 'family-median', 'Vergleich über ähnliche Konfigurationen', off.byItem[ITEMS[3].id].priceRating.refCents])
  assert.equal(e.spec.fields.chip.value, 'M2 Max', 'the item still shows its own spec')
})

test('splitBySpec: an ad with unknown RAM or chip never forms a group of its own [vision:gk-spec-split-keeps-ratings]', () => {
  const partial = [1, 2, 3].map((i) => item(`Beispiel MacBook Pro 14 mit M2 Max, ${i} TB`, 1800 + i))
  const on = buildMarket([...ITEMS, ...partial], { now: NOW, rules: RULES, splitBySpec: true })
  assert.ok(on.groups.every((g) => !/-x\b|-x-/.test(g.id)), on.groups.map((g) => g.id).join(' '))
  for (const p of partial) assert.equal(on.byItem[p.id].group, 'macbook-pro')
})

test('splitBySpec: a split that would leave a bundle variant too thin to rate is not made [vision:gk-spec-split-keeps-ratings]', () => {
  // The family's "Set" variant has four asking prices; split by spec, the M2 Pro's would have one.
  const items = [
    ITEMS[0], ITEMS[1],
    item('Beispiel Set: 16 GB RAM / 512 GB – MacBook Pro 14 mit M2 Pro', 1300),
    ...[1, 2, 3].map((i) => item(`Beispiel Set: 96 GB RAM / 1 TB – MacBook Pro 14 mit M2 Max ${'!'.repeat(i)}`, 2000 + i)),
  ]
  const off = buildMarket(items, { now: NOW, rules: RULES })
  const on = buildMarket(items, { now: NOW, rules: RULES, splitBySpec: true })
  assert.deepEqual(on.groups.map((g) => g.id), [MAX_KEY, 'macbook-pro'])
  assert.equal(rated(on), rated(off))
  assert.ok(on.byItem[items[2].id].priceRating, 'the M2 Pro in a set is still rated, against the family\'s sets')
})
