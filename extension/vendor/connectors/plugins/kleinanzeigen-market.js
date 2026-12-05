/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Kleinanzeigen market: product groups, accessory detection, the 0–100 deal score, a price
 * rating, price-drop alerts, "search similar" links and the sell-side reference of a saved
 * search. Computed from the collection, written by the box as a sidecar, read by the explorer.
 *
 * A PORT, NOT A REWRITE. The rules are grosse-kleinanzeigen's (`src/lib/taxonomy.js`,
 * `grouping.js`, `extract.js`, `ranking.js`, `normalize.js`, `parse.js`), carried over rule for
 * rule; each function below names the one it mirrors. That repo once said ranking and taxonomy
 * would stay there. The owner has since asked for them here, so the one place that collects the
 * ads is also the one place that rates them.
 *
 * A CONNECTOR-OWNED PLUGIN, AND THAT IS WHY IT MAY READ `ext`. The knowledge graph is
 * domain-blind and must never read a connector's private zone (test/layers.test.js scans it).
 * This module is the opposite case: it belongs to the kleinanzeigen connector, knows what that
 * connector writes into `ext` (saleState, negotiable, shipping, giveaway, locationText,
 * attributes) and ignores every item from any other source. It imports nothing and touches no
 * host, so it runs in Node on the box and could run in the extension unchanged.
 *
 * THE TAXONOMY IS DATA, AND THE REAL ONE IS NOT IN THIS REPOSITORY. A product taxonomy that
 * works is tuned on somebody's own watchlist, and publishing it publishes what they shop for.
 * So the MECHANISM is here — ordered rules `{key, label, cat, match, exclude}`, first match wins,
 * a token fallback for the long tail, eleven category tiles — and only a small generic example
 * rule set ships with it. The rules that matter are loaded at runtime from a local JSON file
 * (`marketRulesFile` in the box config) and passed in as `rules`. See `compileRules`.
 *
 * DERIVED AND DISPOSABLE. Nothing here is written back into an item: `categories` belongs to the
 * connector, and a grouping that changes when a rule changes must not leave traces in the
 * collection. Delete the sidecar and the next sweep computes the same thing again.
 *
 * Deliberate deviations from grosse-kleinanzeigen, each pinned by a test:
 *  - Money is integer CENTS, as Stashling stores it. A median of two values rounds the mean in
 *    cents, so it can differ from the original's whole-euro median by under 1 €.
 *  - A giveaway (0 €) is left out of every price statistic. The original counted it, and one
 *    "Zu verschenken" pulled a group's median towards zero. It is still scored: free is a deal.
 *  - An accessory-only ad gets no score and no rating. The original scored it against other
 *    accessories and then hid it from its top deals; a score nobody is shown is only noise.
 *  - An accessory never raises a price-drop alert. The original's chip promised this and its
 *    service worker never checked it.
 *  - The site's own struck-through price raises an alert (`shown: true`). The original only drew
 *    it as a chip and notified only on a cut it saw itself. Such an alert has no date, so it is
 *    never `isNew`: a first build does not announce cuts that happened before anyone looked.
 *  - A saved search's sell-side figures leave accessories out. The original's watch medians
 *    counted every listing, so one 15 € case pulled a used-price band down.
 *  - An ad whose liveness is `unknown` (a status check that was blocked, or a migrated listing
 *    the original called "ended" after a failed fetch) is neither an asking price nor an ended
 *    one. Counting it as ended would turn a fetch error into market evidence.
 *  - Every ad carries its product SPEC (`byItem[id].spec`, from ./kleinanzeigen-specs.js): line,
 *    chip, RAM, storage and the rest, each with its source and confidence. The original had only
 *    the score's few spec chips. Additive: nothing the original computed reads it.
 *  - OPT-IN, `splitBySpec`: inside a family whose ads differ in a material spec (the schema's
 *    `split` fields, for a Mac: line, chip, RAM), a spec with enough asking prices of its own
 *    becomes its own price group, `<family>~<spec>`, so an M1 Pro with 16 GB is not rated
 *    against an M1 Max with 32 GB. Everything else (thin specs, unknown RAM or chip) stays under
 *    the family's id and is rated against the whole family, marked "Vergleich über ähnliche
 *    Konfigurationen": a split never costs a rating. Off by default, because the original
 *    groups by family and the parity tests pin that; the box turns it on.
 */

import { compactSpec, extractProductSpec, specInputFromItem, specSplitKey } from './kleinanzeigen-specs.js'

export const MARKET_VERSION = 1
const SOURCE = 'kleinanzeigen'
const ORIGIN = 'https://www.kleinanzeigen.de'
const DAY_MS = 86_400_000
const DEFAULT_RADIUS_KM = 12
/** Below this many prices a median is an anecdote: no rating, no band. Same floor as the explorer's band. */
const MIN_EVIDENCE = 3
const RECENT_ENDED = 30

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

// ── categories (taxonomy.js:16-28; order = tile order) ────────────────────────────────────

export const CATEGORIES = Object.freeze([
  { cat: 'computer', label: 'Computer', icon: '💻' },
  { cat: 'gaming', label: 'Gaming', icon: '🎮' },
  { cat: 'cameras', label: 'Kameras, Drohnen & Optik', icon: '📷' },
  { cat: 'audio', label: 'Musik & Audio', icon: '🎵' },
  { cat: 'printing', label: '3D-Druck', icon: '🖨️' },
  { cat: 'smarthome', label: 'Smart Home', icon: '💡' },
  { cat: 'plants', label: 'Pflanzen', icon: '🪴' },
  { cat: 'bikes', label: 'Fahrrad & Mobilität', icon: '🚲' },
  { cat: 'home', label: 'Wohnen & Küche', icon: '🪑' },
  { cat: 'gadgets', label: 'Gadgets & Zubehör', icon: '🔌' },
  { cat: 'other', label: 'Sonstiges', icon: '📦' },
].map((c) => Object.freeze(c)))
const CAT_IDS = new Set(CATEGORIES.map((c) => c.cat))

/**
 * A GENERIC example rule set, so the module does something sensible without a rules file and so
 * the tests have rules to exercise every mechanism with. Nobody's shopping list: product
 * families, not models. The file format is exactly this object, as JSON.
 *
 *   match    a regex source, or an array of them that must ALL match (case-insensitive)
 *   exclude  optional regex source; a title it matches skips the rule
 *
 * "A or (B and C)" is two consecutive rules with the same key — first match wins, so that is
 * an OR without a third operator in the format.
 */
const SMART_WORD = '\\bsmart(?:e|er|es|en)?\\b|zigbee|z-?wave'
export const EXAMPLE_RULES = Object.freeze({
  schema: 1,
  note: 'Generic example. The real rules live in a local file named by marketRulesFile and are never committed.',
  rules: [
    { key: 'laptop', label: 'Laptops', cat: 'computer', match: 'laptop|notebook' },
    { key: 'tablet', label: 'Tablets', cat: 'computer', match: '\\btablet\\b' },
    // A controller is not the console it is sold for, unless the title says it is the console.
    { key: 'konsolen-controller', label: 'Controller', cat: 'gaming', match: ['konsole|console|gamepad|joypad', 'controller|gamepad|joypad'], exclude: 'spiel|edition|bundle|\\bset\\b' },
    { key: 'spielkonsole', label: 'Spielkonsolen', cat: 'gaming', match: 'konsole|console' },
    { key: 'drohne', label: 'Drohnen', cat: 'cameras', match: 'drohne|drone' },
    { key: 'kamera', label: 'Kameras', cat: 'cameras', match: 'kamera|camera' },
    { key: 'lautsprecher', label: 'Lautsprecher', cat: 'audio', match: 'lautsprecher|speaker|boombox' },
    // Printers before their parts: a printer listed "with a new hotend" is still a printer.
    { key: '3d-drucker', label: '3D-Drucker', cat: 'printing', match: '3d[\\s-]?drucker|3d[\\s-]?printer' },
    { key: '3d-druck-zubehoer', label: '3D-Druck Zubehör', cat: 'printing', match: ['3d', 'hotend|extruder|d(?:ü|ue)se|nozzle'] },
    { key: 'filament', label: 'Filament', cat: 'printing', match: 'filament|\\bpla\\b|petg' },
    { key: 'smarte-steckdose', label: 'Smarte Steckdosen', cat: 'smarthome', match: ['steckdose|plug', SMART_WORD] },
    { key: 'smart-home', label: 'Smart Home', cat: 'smarthome', match: SMART_WORD },
    { key: 'zimmerpflanze', label: 'Zimmerpflanzen', cat: 'plants', match: '\\b(?:zimmerpflanzen?|pflanzen?|ableger|kaktus|kakteen)\\b' },
    { key: 'fahrrad', label: 'Fahrräder', cat: 'bikes', match: 'fahrrad|\\bbike\\b' },
    { key: 'sofa', label: 'Sofas & Sessel', cat: 'home', match: 'sofa|couch|sessel' },
    { key: 'regal', label: 'Regale', cat: 'home', match: 'regal' },
    // After "smart": a "Smartphone" is a phone, and SMART_WORD's \b makes sure it never was smart home.
    { key: 'smartphone', label: 'Smartphones', cat: 'gadgets', match: 'smartphone|handy|\\bphone\\b' },
  ],
  categoryKeywords: [
    { cat: 'printing', match: '3d.?druck|filament' },
    { cat: 'cameras', match: 'kamera|objektiv|drohne|drone|gimbal|fernglas' },
    { cat: 'audio', match: 'lautsprecher|kopfh(?:ö|oe)rer|mikrofon|radio|plattenspieler|kassette' },
    { cat: 'gaming', match: 'konsole|controller|gamepad' },
    { cat: 'computer', match: 'laptop|notebook|tablet|monitor|tastatur' },
    { cat: 'smarthome', match: SMART_WORD },
    { cat: 'plants', match: 'pflanze|ableger|kaktus' },
    { cat: 'bikes', match: 'fahrrad|e-?bike|laufrad|roller' },
    { cat: 'home', match: 'm(?:ö|oe)bel|sofa|regal|lampe|leuchte|k(?:ü|ue)che|tisch' },
    { cat: 'gadgets', match: 'kabel|adapter|ladeger(?:ä|ae)t|smartphone|handy' },
  ],
})

/**
 * Validate and compile a rules object (EXAMPLE_RULES' shape). Throws on the first problem with
 * its position, because a rules file that half-loads regroups the whole watchlist silently.
 */
export function compileRules(spec = EXAMPLE_RULES, { source = spec === EXAMPLE_RULES ? 'example' : 'file' } = {}) {
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.rules)) throw new TypeError('market rules: expected { rules: [...] }')
  const re = (s, where) => {
    if (typeof s !== 'string' || !s) throw new TypeError(`market rules: ${where} must be a non-empty regex string`)
    try { return new RegExp(s, 'i') } catch (err) { throw new TypeError(`market rules: ${where} is not a valid regex (${err.message})`) }
  }
  const rules = spec.rules.map((r, i) => {
    const at = `rules[${i}]`
    if (!r || typeof r !== 'object') throw new TypeError(`market rules: ${at} is not an object`)
    // misc- is the catch-all's namespace; a rule that took it would merge with a catch-all.
    if (typeof r.key !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(r.key) || r.key.startsWith('misc-')) {
      throw new TypeError(`market rules: ${at}.key must be a lowercase slug not starting with "misc-"`)
    }
    if (typeof r.label !== 'string' || !r.label.trim()) throw new TypeError(`market rules: ${at}.label is required`)
    if (!CAT_IDS.has(r.cat)) throw new TypeError(`market rules: ${at}.cat "${r.cat}" is not one of ${[...CAT_IDS].join(', ')}`)
    const all = (Array.isArray(r.match) ? r.match : [r.match]).map((s, j) => re(s, `${at}.match${Array.isArray(r.match) ? `[${j}]` : ''}`))
    if (!all.length) throw new TypeError(`market rules: ${at}.match is empty`)
    return { key: r.key, label: r.label, cat: r.cat, all, not: r.exclude == null ? null : re(r.exclude, `${at}.exclude`) }
  })
  const kw = spec.categoryKeywords ?? EXAMPLE_RULES.categoryKeywords
  if (!Array.isArray(kw)) throw new TypeError('market rules: categoryKeywords must be an array')
  const categoryKeywords = kw.map((k, i) => {
    if (!CAT_IDS.has(k?.cat)) throw new TypeError(`market rules: categoryKeywords[${i}].cat "${k?.cat}" is unknown`)
    return { cat: k.cat, re: re(k.match, `categoryKeywords[${i}].match`) }
  })
  return { rules, categoryKeywords, source, count: rules.length }
}

let exampleCompiled = null
const exampleRules = () => (exampleCompiled ??= compileRules(EXAMPLE_RULES))

// ── text (normalize.js:6-35, 78-82) ───────────────────────────────────────────────────────

const STOPWORDS = new Set([
  'verkaufe', 'biete', 'suche', 'tausche', 'top', 'super', 'wie', 'neu',
  'neuwertig', 'gebraucht', 'ovp', 'original', 'originalverpackt', 'zustand',
  'guter', 'sehr', 'mit', 'und', 'oder', 'fuer', 'in', 'von', 'im', 'am',
  'an', 'der', 'die', 'das', 'ein', 'eine', 'inkl', 'inklusive', 'incl',
  'abholung', 'versand', 'moeglich', 'nur', 'auch', 'noch', 'vb', 'vhb',
  'festpreis', 'angebot', 'rechnung', 'the',
])

export function foldUmlauts(s) {
  return String(s)
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/Ä/g, 'ae').replace(/Ö/g, 'oe').replace(/Ü/g, 'ue')
    .replace(/ß/g, 'ss')
}

/** 'Laptop 14" 16GB – TOP!' → ['laptop', '14', '16gb']: selling words and lone letters go. */
export function tokenizeTitle(title) {
  return foldUmlauts(String(title ?? '').toLowerCase())
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOPWORDS.has(t) && !(t.length === 1 && !/\d/.test(t)))
}

export function slugify(words) {
  return foldUmlauts((Array.isArray(words) ? words.join(' ') : String(words ?? '')).toLowerCase())
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

// ── classification (taxonomy.js:131-162) ──────────────────────────────────────────────────

const SPEC_TOKEN = /^(m[1-4]|\d+gb|\d+tb|gb|tb|ram|ssd|hdd|nvme|zoll|ovp|cpu|gpu|core|pro|max|ultra|neu|neuwertig|wie|top|edition|version|slim|digital|\d{1,4}|\d+x\d+|\d+w)$/
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s)

/**
 * → `{ key, label, cat, fallback? }`, from the title only. The first rule whose every `match`
 * holds and whose `exclude` does not wins. A title no rule knows gets its first three
 * non-spec words as a family, and `fallback: true` so that `groupAds` can fold one-offs.
 */
export function classify(title, compiled = exampleRules()) {
  const t = String(title ?? '')
  for (const r of compiled.rules) {
    if (r.all.every((re) => re.test(t)) && !(r.not && r.not.test(t))) return { key: r.key, label: r.label, cat: r.cat }
  }
  const head = tokenizeTitle(t).filter((x) => !SPEC_TOKEN.test(x)).slice(0, 3)
  const cat = compiled.categoryKeywords.find((k) => k.re.test(t))?.cat ?? 'other'
  return { key: head.join('-') || 'sonstiges', label: head.map(cap).join(' ') || 'Sonstiges', cat, fallback: true }
}

// ── accessory-only detection (extract.js:116-160) ─────────────────────────────────────────

/** "Combo/Set/Bundle": the whole product WITH extras, not the extras alone. */
const BUNDLE_SIGNAL = /fly\s?more|\bcombo\b|komplett(?:paket|set)|\bbundle\b|\bset\b/i
// The optional plural is load-bearing: the first version knew only singulars and missed "Hotends".
const ACCESSORY_NOUNS = /\b(?:h(?:ü|ue)lle|schutzh(?:ü|ue)lle|tasche|etui|case|cover|sleeve|skin|schutzfolie|panzerglas|displayschutz|ersatzteil|ersatz-?akku|ersatzdisplay|netzteil|ladeger(?:ä|ae)t|ladekabel|adapter|dockingstation|dock|halterung|st(?:ä|ae)nder|propeller|rotorbl(?:ä|ae)tter|nd-?filter|gimbal-?schutz|landing\s?pad|k(?:ü|ue)hlung|l(?:ü|ue)fter|hotend|extruder\s?gear|swap-?mod|mod-?kit|umbausatz)(?:n|en|e|s)?\b/i
const FOR_PATTERN = /\b(f(ü|ue)r|passend\s(zu|f(ü|ue)r)|geeignet\sf(ü|ue)r|kompatibel\s(mit|zu))\b/i
// Printer vocabulary is far too ambiguous on its own (Schallplatte, Kochplatte, Fahrrad mit
// Beleuchtung), so it only counts next to a 3D-printer brand or model. Nozzles are deliberately
// absent: "printer without AMS + 4 spare nozzles" is a whole printer.
const PRINTER_BRAND = /\b(bambu\w*|snapmaker|prusa|ender|creality|anycubic|p1s|p2s)\b/i
const PRINTER_ACCESSORY = /[a-zäöüß]*platte\b|\bplates?\b|[a-zäöüß]*plattform\b|\bprint\s?bed\b|\b(?:heiz|druck)bett\b|filamenthalter|spulenhalter|leuchtstreifen|\bbeleuchtung\b/i
// A bare "+" is deliberately NOT a connector: real titles use it both ways, and the one case it
// gets wrong is pinned by a test rather than guessed at (the original's issue #4).
const INCLUSION_CONNECTOR = /\b(mit|inkl\.?|inklusive|und)\b|&/i

/**
 * Is this listing ONLY an accessory? Title only — "für" in a description is too common to mean
 * anything. `rule` says which step decided, so the explorer can explain a flag it shows.
 *   noun anywhere → "für"-phrase: yes → bundle word: no → inclusion connector before the noun: no → yes
 * The connector check reads the whole prefix before the noun, as the original's code does.
 */
export function detectAccessory(title) {
  const t = String(title ?? '')
  let noun = t.match(ACCESSORY_NOUNS)
  let printer = false
  if (!noun && PRINTER_BRAND.test(t)) { noun = t.match(PRINTER_ACCESSORY); printer = Boolean(noun) }
  if (!noun) return { is: false, rule: null, match: null }
  if (FOR_PATTERN.test(t)) return { is: true, rule: 'for-phrase', match: noun[0] }
  if (BUNDLE_SIGNAL.test(t)) return { is: false, rule: 'bundle-word', match: noun[0] }
  if (INCLUSION_CONNECTOR.test(t.slice(0, noun.index))) return { is: false, rule: 'included', match: noun[0] }
  return { is: true, rule: printer ? 'printer-part' : 'noun', match: noun[0] }
}

/** Which package variant? Sorted tokens; `[]` is the bare product (extract.js:164-177). */
export function bundleSignature(text) {
  const lower = foldUmlauts(String(text ?? '').toLowerCase())
  const sig = []
  const akku = lower.match(/(\d+)\s*(?:x\s*)?(?:akkus?|batterien)\b/)
  if (akku && Number.parseInt(akku[1], 10) > 1) sig.push(`${akku[1]}-akkus`)
  if (BUNDLE_SIGNAL.test(lower)) sig.push('set')
  if (/\bohne\s(zubehoer|akkus?|fernbedienung|controller|ladegeraet|netzteil)/.test(lower)) sig.push('ohne-zubehoer')
  else if (/fernbedienung|\brc[\s-]?(controller|n?\d)?\b|remote\s?control/.test(lower)) sig.push('fernbedienung')
  if (/koffer|transporttasche|tragetasche/.test(lower)) sig.push('koffer')
  return sig.sort()
}

// ── specs feeding the score (extract.js:8-114) ────────────────────────────────────────────

const CONDITION_RANK = { neu: 5, neuwertig: 4, 'sehr gut': 4, gut: 3, 'in ordnung': 2, defekt: 0 }
const EXTRA_PATTERNS = [
  { re: /\bovp\b|originalverpackung|original\s*verpackt/i, label: 'OVP' },
  { re: /rechnung|kaufbeleg|beleg vorhanden/i, label: 'Rechnung' },
  { re: /garantie|gewährleistung|apple\s*care|applecare/i, label: 'Garantie' },
  { re: /ladekabel|netzteil|zubehör|original.?zubehör|hülle|case/i, label: 'Zubehör' },
]
const RISK_PATTERNS = [
  { re: /defekt|bastler|ersatzteil|funktioniert nicht|geht nicht/i, label: 'defekt/Bastler' },
  { re: /display\s*(kaputt|gebrochen|riss)|sprung im display|glasbruch/i, label: 'Displayschaden' },
  { re: /akku\s*(schwach|defekt|tauschen|muss getauscht)/i, label: 'Akku-Problem' },
  { re: /wasserschaden|feuchtigkeit/i, label: 'Wasserschaden' },
  { re: /icloud|aktivierungssperre|gesperrt|blacklist/i, label: 'Sperre erwähnt' },
  { re: /starke (kratzer|gebrauchsspuren)|dellen|macken/i, label: 'starke Gebrauchsspuren' },
]
// Word boundaries matter: a bare includes('neu') matches "Neupreis".
const CONDITION_KEYWORDS = [
  ['defekt', /\bdefekt|\bbastler/],
  ['neuwertig', /neuwertig|wie neu|kaum (benutzt|genutzt)/],
  ['sehr gut', /sehr gut/],
  ['neu', /\bneu\b/],
]

/** @param {{title: string, text: string, attributes?: object}} ad */
export function extractSpecs(ad) {
  const text = String(ad?.text ?? ad?.title ?? '')
  const lower = text.toLowerCase()
  const specs = {}

  const chip = lower.match(/\bm([1-4])\s*(pro|max|ultra)?\b/)
  if (chip) {
    specs.chipGen = Number.parseInt(chip[1], 10)
    specs.chipTier = chip[2] ? { pro: 2, max: 3, ultra: 4 }[chip[2]] : 1
    specs.chip = `M${chip[1]}${chip[2] ? ` ${cap(chip[2])}` : ''}`
  }

  // RAM and storage by IMMEDIATE adjacency only. A loose window once filed the RAM of
  // "<n>GB, <m>TB SSD" as storage, because the "ssd" fell inside its window.
  let ram = null
  let storage = null
  const leftovers = []
  const re = /(\d{1,4})\s*(gb|tb)\b/gi
  let m
  while ((m = re.exec(lower)) !== null) {
    const isTb = m[2].toLowerCase() === 'tb'
    const val = Number.parseInt(m[1], 10) * (isTb ? 1024 : 1)
    if (isTb) { if (!storage) storage = val; continue }
    const after = lower.slice(m.index + m[0].length, m.index + m[0].length + 14)
    const before = lower.slice(Math.max(0, m.index - 16), m.index)
    if (/^\s*(ram|unified|arbeitsspeicher|memory)/.test(after) || /(ram|arbeitsspeicher|memory)[:\s]*$/.test(before)) {
      if (!ram) ram = val
    } else if (/^[\s,]*(ssd|nvme|hdd|festplatte|speicher)/.test(after) || /(ssd|festplatte|speicher(platz)?)[:\s]*$/.test(before)) {
      if (!storage) storage = val
    } else {
      leftovers.push(val)
    }
  }
  // "16 GB / 512 GB": the smaller plausible value is the RAM.
  for (const v of [...new Set(leftovers)].sort((a, b) => a - b)) {
    if (!ram && v <= 96) { ram = v; continue }
    if (!storage && v >= 128) storage = v
  }
  if (ram) specs.ramGb = ram
  if (storage) specs.storageGb = storage

  const cyc = lower.match(/(\d{1,4})\s*(?:lade)?zyklen/) || lower.match(/zyklen\D{0,5}(\d{1,4})/)
  if (cyc) specs.cycles = Number.parseInt(cyc[1], 10)

  // The structured "Zustand" of a detail page wins over keywords in free text.
  const attrCond = String(ad?.attributes?.zustand ?? ad?.attributes?.Zustand ?? '').toLowerCase().trim()
  let condition = attrCond && CONDITION_RANK[attrCond] != null ? attrCond : null
  if (!condition) condition = CONDITION_KEYWORDS.find(([, kre]) => kre.test(lower))?.[0] ?? null
  if (condition) {
    specs.condition = condition
    specs.conditionRank = CONDITION_RANK[condition]
  }

  specs.extras = EXTRA_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.label)
  specs.risks = RISK_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.label)
  if (/festpreis|preis ist fest|keine verhandlung/i.test(text)) specs.fixedPrice = true

  const acc = detectAccessory(ad?.title)
  specs.accessory = acc
  specs.bundleSignature = acc.is ? ['zubehoer'] : bundleSignature(text)
  return specs
}

/** One-line chips: ["M3", "8GB RAM", "256GB", "50 Zyklen", "Zustand: gut"] (extract.js:180-188). */
export function specChips(specs) {
  const chips = []
  if (specs.chip) chips.push(specs.chip)
  if (specs.ramGb) chips.push(`${specs.ramGb}GB RAM`)
  if (specs.storageGb) chips.push(specs.storageGb >= 1024 ? `${specs.storageGb / 1024}TB` : `${specs.storageGb}GB`)
  if (specs.cycles != null) chips.push(`${specs.cycles} Zyklen`)
  if (specs.condition) chips.push(`Zustand: ${specs.condition}`)
  return chips
}

// ── an item, read as an ad ────────────────────────────────────────────────────────────────

/**
 * 'active' | 'reserved' | 'deleted' | 'unknown'. Reserved is up but promised to someone, so it
 * is not on offer; `unknown` is a status nobody could check, which is not the same as ended.
 */
export function statusOf(item) {
  const sale = item?.ext?.saleState
  const live = item?.liveness?.state
  if (live === 'gone' || sale === 'deleted') return 'deleted'
  if (sale === 'reserved') return 'reserved'
  if (live === 'live' || (live == null && sale === 'active') || (live === 'unknown' && sale === 'active')) return 'active'
  return 'unknown'
}

/** A kleinanzeigen Item, as the fields the original's rules read. Exported for the tests. */
export function adFromItem(item) {
  const ext = item.ext ?? {}
  const price = finite(item.metrics?.priceCents)
  const ad = {
    id: item.id,
    title: String(item.title ?? ''),
    text: [item.title, item.summary].filter(Boolean).join(' \n '),
    attributes: ext.attributes && typeof ext.attributes === 'object' ? ext.attributes : null,
    priceCents: price,
    oldPriceCents: finite(item.metrics?.oldPriceCents),
    giveaway: ext.giveaway === true || price === 0,
    status: statusOf(item),
    negotiable: ext.negotiable === true,
    shipping: ext.shipping === true,
    distanceKm: finite(item.metrics?.distanceKm) ?? parseDistanceKm(ext.locationText),
    firstSeen: finite(item.times?.firstSeenAt) ?? 0,
    lastSeen: finite(item.times?.lastSeenAt) ?? 0,
    lists: Array.isArray(item.lists) ? item.lists : [],
    unlisted: item.membership?.state === 'unlisted',
  }
  ad.watched = ad.lists.includes('watchlist')
  ad.specs = extractSpecs(ad)
  // The market's accessory verdict is passed in, so both modules always agree on it.
  ad.spec = extractProductSpec({ ...specInputFromItem(item), accessory: ad.specs.accessory.is })
  return ad
}

/** "10115 Berlin - Mitte (2 km)" → 2; no bracket → null (ranking.js:120-123). */
export function parseDistanceKm(text) {
  const m = String(text ?? '').match(/\((?:ca\.\s*)?(\d+)\s*km\)/i)
  return m ? Number.parseInt(m[1], 10) : null
}

// ── statistics (grouping.js:107-125) ──────────────────────────────────────────────────────

export function median(xs) {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2)
}

function quantile(xs, q) {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const pos = (s.length - 1) * q
  const lo = Math.floor(pos)
  return Math.round(s[lo] + (s[Math.ceil(pos)] - s[lo]) * (pos - lo))
}

const pricedNotFree = (a) => a.priceCents != null && !a.giveaway
const ENDED = new Set(['reserved', 'deleted'])

/** Asking prices (active) and ended prices (reserved or deleted), never mixed, never free, never unknown. */
export function priceStats(ads) {
  const act = ads.filter((a) => a.status === 'active' && pricedNotFree(a)).map((a) => a.priceCents)
  const ended = ads.filter((a) => ENDED.has(a.status) && pricedNotFree(a)).map((a) => a.priceCents)
  return {
    n: ads.length,
    activeN: act.length,
    endedN: ended.length,
    median: median(act),
    p25: quantile(act, 0.25),
    p75: quantile(act, 0.75),
    min: act.length ? Math.min(...act) : null,
    max: act.length ? Math.max(...act) : null,
    endedMedian: median(ended),
  }
}

// ── grouping (grouping.js:9-105) ──────────────────────────────────────────────────────────

const VARIANT_LABELS = { basis: 'Basis', zubehoer: 'Nur Zubehör' }

function splitVariants(ads) {
  const map = new Map()
  for (const ad of ads) {
    const sig = ad.specs.bundleSignature
    const key = sig.length ? sig.join('+') : 'basis'
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(ad)
  }
  return [...map.entries()]
    .map(([key, list]) => ({
      key,
      label: VARIANT_LABELS[key] ?? key.split('+').map((s) => s.replace(/-/g, ' ')).join(' · '),
      ads: list,
      stats: priceStats(list),
    }))
    // Biggest first, the accessory bucket always last.
    .sort((a, b) => (a.key === 'zubehoer') - (b.key === 'zubehoer') || b.ads.length - a.ads.length)
}

function makeGroup(key, label, category, ads, flags) {
  // A 15 € case must not drag down the median of the product it fits.
  const main = ads.filter((a) => !a.specs.accessory.is)
  return { key, label, category, ads, stats: priceStats(main.length ? main : ads), statsBasis: main.length ? 'products' : 'all', variants: splitVariants(ads), ...flags }
}

/**
 * Group by product family. Oldest first for stable output; one-off fallbacks fold into one
 * "Weitere Artikel" group per category where a category has at least two, so forty one-item
 * groups do not bury the overview; biggest groups first, the catch-alls last.
 */
export function groupAds(ads, compiled = exampleRules()) {
  const sorted = [...ads].sort((a, b) => (a.firstSeen || 0) - (b.firstSeen || 0))
  const byKey = new Map()
  for (const ad of sorted) {
    const c = classify(ad.title, compiled)
    if (!byKey.has(c.key)) byKey.set(c.key, { info: c, ads: [] })
    byKey.get(c.key).ads.push(ad)
  }
  const groups = [...byKey.values()].map(({ info, ads: list }) => makeGroup(info.key, info.label, info.cat ?? 'other', list, { fallback: Boolean(info.fallback) }))

  const singlesByCat = new Map()
  for (const g of groups) {
    if (!g.fallback || g.ads.length !== 1) continue
    if (!singlesByCat.has(g.category)) singlesByCat.set(g.category, [])
    singlesByCat.get(g.category).push(g)
  }
  const folded = new Set()
  const misc = []
  for (const [cat, list] of singlesByCat) {
    if (list.length < 2) continue
    for (const g of list) folded.add(g)
    misc.push(makeGroup(`misc-${cat}`, 'Weitere Artikel', cat, list.flatMap((g) => g.ads), { misc: true }))
  }
  return groups.filter((g) => !folded.has(g))
    .sort((a, b) => b.ads.length - a.ads.length)
    .concat(misc.sort((a, b) => b.ads.length - a.ads.length))
}

/** What a rest group's ratings say they compared with: the whole family, not the item's own spec. */
export const SIMILAR_CONFIGS_NOTE = 'Vergleich über ähnliche Konfigurationen'

const variantKeyOf = (ad) => (ad.specs.bundleSignature.length ? ad.specs.bundleSignature.join('+') : 'basis')

/** The ads `rateAd` can rate when `ads` form one group: on offer, priced, and in a bundle variant
 *  with at least MIN_EVIDENCE asking prices (exactly the market's own test, anchors aside). */
function ratableIds(ads) {
  const asking = new Map()
  for (const a of ads) if (a.status === 'active' && pricedNotFree(a)) asking.set(variantKeyOf(a), (asking.get(variantKeyOf(a)) ?? 0) + 1)
  return new Set(ads.filter((a) => a.status === 'active' && !a.specs.accessory.is && pricedNotFree(a)
    && (asking.get(variantKeyOf(a)) ?? 0) >= MIN_EVIDENCE).map((a) => a.id))
}

/**
 * One price group per material spec inside a family (a layer under the grouping above), but only
 * where that makes the comparison better and never where it costs a rating:
 *
 * - The family must hold at least TWO different complete specs: one known spec plus unknowns is
 *   no evidence of a mix.
 * - A spec group splits off only with at least MIN_EVIDENCE asking prices of its own, and only if
 *   every ad of it the family could rate stays ratable in it (a thin bundle variant could
 *   otherwise fall below the minimum).
 * - A PARTIAL key (RAM or chip unknown) never forms a group: such an ad stays in the family.
 * - Everything that does not split off stays in a group under the family's id and is rated
 *   against the WHOLE family (`basis`), as before the split: its ratings carry
 *   SIMILAR_CONFIGS_NOTE, and the ad's own spec is on its byItem entry. So a split can only add
 *   ratings, never remove one.
 *
 * Anchors: a split-off group has its own id and takes only an anchor set for that id; the
 * family's anchor stays with the family's group.
 */
export function splitGroupsBySpec(groups) {
  const out = []
  for (const g of groups) {
    if (g.misc) { out.push(g); continue }
    const parts = new Map()
    for (const ad of g.ads) {
      const k = ad.specs.accessory.is || !ad.spec ? null : specSplitKey(ad.spec)
      if (!k || k.partial) continue
      if (!parts.has(k.key)) parts.set(k.key, { k, ads: [] })
      parts.get(k.key).ads.push(ad)
    }
    if (parts.size < 2) { out.push(g); continue }
    const familyRatable = ratableIds(g.ads)
    const asking = (ads) => ads.filter((a) => a.status === 'active' && pricedNotFree(a)).length
    const chosen = []
    for (const part of [...parts.values()].sort((a, b) => b.ads.length - a.ads.length || (a.k.key < b.k.key ? -1 : 1))) {
      if (asking(part.ads) < MIN_EVIDENCE) continue
      const own = ratableIds(part.ads)
      if (part.ads.some((a) => familyRatable.has(a.id) && !own.has(a.id))) continue
      chosen.push(part)
    }
    if (!chosen.length) { out.push(g); continue }
    const famLabel = g.label.toLowerCase()
    const taken = new Set()
    for (const { k, ads } of chosen) {
      for (const a of ads) taken.add(a)
      // "MacBook Pro · MacBook Pro · M1 Max" says the family twice.
      const extra = k.labels.filter((l) => !famLabel.includes(l.toLowerCase())).join(' · ')
      out.push(makeGroup(`${g.key}~${k.key}`, extra ? `${g.label} · ${extra}` : g.label, g.category, ads,
        { fallback: g.fallback, family: g.key, specKey: k.key, specValues: k.values }))
    }
    const rest = g.ads.filter((a) => !taken.has(a))
    if (rest.length) out.push(makeGroup(g.key, g.label, g.category, rest, { fallback: g.fallback, family: g.key, specKey: null, specValues: null, basis: g }))
  }
  return out
}

// ── the score (ranking.js:16-117) ─────────────────────────────────────────────────────────

const eur = (cents) => (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace('.', ','))
const chipScore = (s) => (s.chipGen ? s.chipGen * 10 + (s.chipTier || 1) * 2 : null)

function specRanges(ads) {
  const vals = (fn) => ads.filter((a) => a.status === 'active').map((a) => fn(a.specs)).filter((v) => v != null)
  const range = (xs) => (xs.length ? { min: Math.min(...xs), max: Math.max(...xs) } : null)
  return { ram: range(vals((s) => s.ramGb)), storage: range(vals((s) => s.storageGb)), chip: range(vals(chipScore)) }
}

/** Into the variant's min..max as 0..maxPts; unknown, or everyone equal, is half the points. */
function scaled(val, range, maxPts) {
  if (val == null || !range || range.max === range.min) return maxPts / 2
  return clamp(((val - range.min) / (range.max - range.min)) * maxPts, 0, maxPts)
}

/**
 * One ad's 0–100 score with its breakdown, or null. Six dimensions: price 0–40, equipment 0–20,
 * condition & extras 0–15, logistics 0–15, freshness & negotiation 0–10, risk 0 to −30.
 *
 * @param {object} ad
 * @param {{medianCents: number|null, ranges: object, anchorCents?: number|null, radiusKm?: number, now: number}} ctx
 */
export function scoreAd(ad, { medianCents = null, ranges = specRanges([ad]), anchorCents = null, radiusKm = DEFAULT_RADIUS_KM, now }) {
  // Not on offer means not a deal: reserved and deleted ads stay visible as price references.
  if (ad.status !== 'active' || ad.specs.accessory.is) return null
  const specs = ad.specs
  const b = []

  const price = ad.priceCents
  if (price != null && anchorCents) {
    const save = 1 - price / anchorCents
    b.push({ factor: 'price', points: clamp(Math.round(8 + save * 64), 0, 40), why: `Preis vs. Marktanker ${eur(anchorCents)}€ (${Math.round(save * 100)}% gespart)` })
  } else if (price != null && medianCents) {
    const rel = (medianCents - price) / medianCents
    b.push({ factor: 'price', points: clamp(Math.round(20 + rel * 40), 0, 40), why: `Preis vs. Varianten-Median ${eur(medianCents)}€` })
  } else {
    b.push({ factor: 'price', points: 15, why: 'Preis unbekannt' })
  }

  let spec = scaled(specs.ramGb, ranges.ram, 6) + scaled(specs.storageGb, ranges.storage, 6) + scaled(chipScore(specs), ranges.chip, 5)
  spec += specs.cycles == null ? 1 : specs.cycles <= 300 ? 3 : specs.cycles <= 700 ? 2 : specs.cycles <= 1000 ? 1 : 0
  b.push({ factor: 'equipment', points: Math.round(spec), why: 'Ausstattung (RAM/Speicher/Chip/Zyklen)' })

  let cond = specs.conditionRank != null ? [0, 4, 6, 9, 11, 11][specs.conditionRank] : 6
  for (const e of specs.extras) cond += e === 'Garantie' ? 2 : 1.5
  b.push({ factor: 'condition', points: Math.round(clamp(cond, 0, 15)), why: `Zustand${specs.condition ? `: ${specs.condition}` : ' unbekannt'} + Zubehör` })

  let logi = 0
  if (ad.shipping) logi += 7
  // Unknown distance with shipping still earns a little: it can come to you either way.
  if (ad.distanceKm != null && ad.distanceKm <= radiusKm) logi += 8
  else if (ad.distanceKm == null && ad.shipping) logi += 3
  b.push({ factor: 'logistics', points: logi, why: 'Logistik (Versand/Nähe)' })

  let fresh = 0
  const seen = ad.lastSeen || ad.firstSeen
  if (seen && now - seen < 7 * DAY_MS) fresh += 6
  if (ad.negotiable && !specs.fixedPrice) fresh += 4
  b.push({ factor: 'freshness', points: fresh, why: 'Frische & Verhandelbarkeit' })

  if (specs.risks.length) b.push({ factor: 'risk', points: -clamp(specs.risks.length * 12, 0, 30), why: `Risiko: ${specs.risks.join(', ')}` })

  return { total: clamp(b.reduce((s, x) => s + x.points, 0), 0, 100), breakdown: b }
}

/**
 * Where the asking price sits against the comparison price. Not the original's: it had only the
 * score. The ±10 % band follows its price-radar concept ("similar price ±10 %"), and a rating
 * needs at least MIN_EVIDENCE asking prices, or the owner's own anchor, to compare with.
 */
// Ordered; the first band whose test holds wins. ±10 % either way leaves "typical".
export const RATING_BANDS = Object.freeze([
  { label: 'very-low', text: 'sehr günstig', test: (p) => p <= -25 },
  { label: 'low', text: 'günstig', test: (p) => p <= -10 },
  { label: 'typical', text: 'marktüblich', test: (p) => p < 10 },
  { label: 'high', text: 'teuer', test: (p) => p < 25 },
  { label: 'very-high', text: 'sehr teuer', test: () => true },
])

export function rateAd(ad, { medianCents = null, n = 0, anchorCents = null }) {
  if (ad.status !== 'active' || ad.specs.accessory.is || ad.priceCents == null || ad.giveaway) return null
  const ref = anchorCents || (n >= MIN_EVIDENCE ? medianCents : null)
  if (!ref) return null
  const vsMedianPct = Math.round((ad.priceCents / ref - 1) * 100)
  const band = RATING_BANDS.find((x) => x.test(vsMedianPct))
  return { label: band.label, text: band.text, vsMedianPct, refCents: ref, basis: anchorCents ? 'anchor' : 'variant-median', n }
}

// ── links (parse.js:392-401; dashboard.js:219, 344-352) ───────────────────────────────────

export function buildSearchUrl(keywords, { locationId = null, radius = null } = {}) {
  const slug = slugify(keywords)
  if (!slug) return null
  let tail = 'k0'
  if (locationId) {
    tail += `l${locationId}`
    if (radius) tail += `r${radius}`
  }
  return `${ORIGIN}/s-${slug}/${tail}`
}

/** The location id the owner's own saved searches use most (`search:…/k0l3331r20`). */
export function learnLocationId(items) {
  const counts = new Map()
  for (const it of items) {
    if (it?.source !== SOURCE) continue
    for (const l of it.lists ?? []) {
      const m = /^search:.*\/k\d+l(\d+)(?:r\d+)?$/.exec(String(l))
      if (m) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
    }
  }
  let best = null
  for (const [id, n] of counts) if (!best || n > best[1] || (n === best[1] && id < best[0])) best = [id, n]
  return best ? best[0] : null
}

// ── alerts (service-worker.js:131-143) ────────────────────────────────────────────────────

/**
 * A drop worth telling the owner about: on the watchlist and still listed there, on offer, not an
 * accessory, and the LAST recorded price change was a cut to today's price. The first sighting
 * never alerts — a cut needs a "before", which only a change log or the site's own struck-through
 * price can give.
 */
function dropOf(ad, lastEvent) {
  if (lastEvent && lastEvent.to < lastEvent.from && (ad.priceCents == null || lastEvent.to === ad.priceCents)) {
    return { fromCents: lastEvent.from, toCents: lastEvent.to, at: finite(lastEvent.at), shown: false }
  }
  if (!lastEvent && ad.oldPriceCents != null && ad.priceCents != null && ad.priceCents < ad.oldPriceCents) {
    return { fromCents: ad.oldPriceCents, toCents: ad.priceCents, at: null, shown: true }
  }
  return null
}

// ── sell side: one saved search's market (dashboard.js:472-519) ───────────────────────────

const isSearchList = (l) => typeof l === 'string' && (l.startsWith('search:') || l.startsWith('companion-watch:'))

function searchMarket(list, ads) {
  const usable = ads.filter((a) => !a.specs.accessory.is && pricedNotFree(a) && a.status !== 'unknown')
  const asking = usable.filter((a) => a.status === 'active').map((a) => a.priceCents)
  const ended = usable.filter((a) => ENDED.has(a.status)).map((a) => a.priceCents)
  const part = (xs) => ({ n: xs.length, median: median(xs), p25: quantile(xs, 0.25), p75: quantile(xs, 0.75) })
  // Ended prices first: a last asking price before an ad went away is closer to what sold than
  // any price still on offer. Neither is a sale price, which is what the caveat is for.
  const basis = ended.length >= MIN_EVIDENCE ? 'ended' : asking.length >= MIN_EVIDENCE ? 'asking' : null
  const xs = basis === 'ended' ? ended : asking
  return {
    list,
    n: ads.length,
    asking: part(asking),
    ended: part(ended),
    band: basis ? { lowCents: quantile(xs, 0.25), highCents: median(xs), basis, n: xs.length } : null,
    caveat: basis === 'ended'
      ? `Letzte Preise von ${xs.length} beendeten Anzeigen – keine bestätigten Verkaufspreise.`
      : basis === 'asking' ? `Nur Angebotspreise (${xs.length}) – noch zu wenig beendete Anzeigen.` : null,
    excluded: {
      giveaways: ads.filter((a) => a.giveaway).length,
      accessories: ads.filter((a) => a.specs.accessory.is).length,
      unknownStatus: ads.filter((a) => a.status === 'unknown').length,
      noPrice: ads.filter((a) => a.priceCents == null).length,
    },
    recentEnded: ads.filter((a) => ENDED.has(a.status)).sort((a, b) => b.lastSeen - a.lastSeen || (a.id < b.id ? -1 : 1))
      .slice(0, RECENT_ENDED).map((a) => a.id),
  }
}

/** Counts only: how far the specs got, for the box log and a health line in a UI. */
function specStats(ads, groups) {
  const byCategory = {}
  for (const a of ads) byCategory[a.spec.category] = (byCategory[a.spec.category] ?? 0) + 1
  return {
    byCategory,
    withProductKey: ads.filter((a) => a.spec.productKey).length,
    completeForPrice: ads.filter((a) => a.spec.completeness.score === 1).length,
    withConflicts: ads.filter((a) => a.spec.conflicts.length).length,
    splitFamilies: new Set(groups.filter((g) => g.family).map((g) => g.family)).size,
    splitGroups: groups.filter((g) => g.family).length,
  }
}

// ── the whole market ──────────────────────────────────────────────────────────────────────

/**
 * @param {object[]} items  Stashling items, any source; only kleinanzeigen ones are read
 * @param {object} opts
 * @param {number} opts.now
 * @param {object} [opts.rules]       a rules object (EXAMPLE_RULES' shape); default: the example
 * @param {Record<string, number>} [opts.anchors]  per group key, the owner's market anchor in EUROS
 * @param {object[]} [opts.events]    the box change log; only `metric` priceCents events are read
 * @param {number} [opts.since]       alerts after this time are `isNew` (the previous build)
 * @param {number} [opts.radiusKm]    default 12
 * @param {string} [opts.locationId]  default: learned from the saved searches
 * @param {number} [opts.generation]
 * @param {boolean} [opts.splitBySpec] one price group per material spec; default false (parity)
 */
export function buildMarket(items, opts = {}) {
  const { now, rules = null, anchors = null, events = [], since = null, generation = 0, splitBySpec = false } = opts
  if (!Number.isFinite(now)) throw new TypeError('buildMarket: pass `now`')
  const compiled = rules ? compileRules(rules, { source: 'file' }) : exampleRules()
  const radiusKm = Number.isFinite(opts.radiusKm) && opts.radiusKm > 0 ? opts.radiusKm : DEFAULT_RADIUS_KM
  const ka = (Array.isArray(items) ? items : []).filter((it) => it?.source === SOURCE && it.id)
  const locationId = opts.locationId ? String(opts.locationId) : learnLocationId(ka)
  const link = (kw) => buildSearchUrl(kw, { locationId, radius: locationId ? radiusKm : null })

  const ads = ka.map(adFromItem)
  const byItem = {}
  for (const ad of ads) {
    byItem[ad.id] = {
      group: null,
      category: null,
      status: ad.status,
      watched: ad.watched,
      unlisted: ad.unlisted,
      accessory: ad.specs.accessory,
      bundle: ad.specs.bundleSignature,
      variant: null,
      chips: specChips(ad.specs),
      spec: compactSpec(ad.spec),
      score: null,
      priceRating: null,
      // Only for ads no longer on offer: "this one is gone, show me the same thing near me".
      similarSearchUrl: ad.status === 'active' ? null : link(tokenizeTitle(ad.title).slice(0, 4)),
    }
  }

  // The buy side is the watchlist: what the owner is considering. Saved searches are the market
  // around it and get their own section below.
  const families = groupAds(ads.filter((a) => a.watched), compiled)
  const groups = splitBySpec ? splitGroupsBySpec(families) : families
  const anchorOf = (key) => {
    const v = anchors?.[key]
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 100) : null
  }
  const outGroups = []
  for (const g of groups) {
    const anchorCents = g.misc ? null : anchorOf(g.key)
    // A family's rest group after a split compares with the whole family (splitGroupsBySpec).
    const basis = g.basis ?? g
    const ctxOf = (v) => {
      const asking = v.ads.filter((a) => a.status === 'active' && pricedNotFree(a))
      return { medianCents: v.stats.median, n: asking.length, ranges: specRanges(v.ads), radiusKm, now, anchorCents: v.key === 'zubehoer' ? null : anchorCents }
    }
    const basisCtx = new Map(basis.variants.map((v) => [v.key, ctxOf(v)]))
    for (const v of g.variants) {
      const ctx = basisCtx.get(v.key) ?? ctxOf(v)
      for (const a of v.ads) {
        const e = byItem[a.id]
        e.group = g.key
        if (g.family) e.family = g.family
        e.category = g.category
        e.variant = v.key
        // A catch-all mixes unrelated things: a median over it means nothing, so nothing in it is scored.
        if (g.misc) continue
        e.score = scoreAd(a, ctx)
        e.priceRating = rateAd(a, ctx)
        if (g.basis && e.priceRating && e.priceRating.basis !== 'anchor') {
          e.priceRating.basis = 'family-median'
          e.priceRating.note = SIMILAR_CONFIGS_NOTE
        }
      }
    }
    const total = (id) => byItem[id].score?.total ?? -1
    const members = g.ads.map((a) => a.id).sort((x, y) => total(y) - total(x))
    outGroups.push({
      id: g.key,
      label: g.label,
      category: g.category,
      misc: Boolean(g.misc),
      fallback: Boolean(g.fallback),
      members,
      accessoryMembers: members.filter((id) => byItem[id].accessory.is),
      stats: { ...g.stats, basis: g.statsBasis },
      variants: g.variants.map((v) => ({ key: v.key, label: v.label, members: v.ads.map((a) => a.id), stats: v.stats })),
      anchorCents,
      similarSearchUrl: g.misc ? null : link(tokenizeTitle(g.label)),
      // Only on a family that split: which family, and which spec this group is (null: the rest).
      ...(g.family ? { family: g.family, specKey: g.specKey, spec: g.specValues } : {}),
      // The rest of a split family: its ratings compare with the whole family, whose stats these are.
      ...(g.basis ? { comparison: { scope: 'family', note: SIMILAR_CONFIGS_NOTE, n: g.basis.ads.length, stats: { ...g.basis.stats, basis: g.basis.statsBasis } } } : {}),
    })
  }

  const categories = CATEGORIES.map((c) => {
    const gs = outGroups.filter((g) => g.category === c.cat)
    return gs.length ? { cat: c.cat, label: c.label, icon: c.icon, groups: gs.map((g) => g.id), adCount: gs.reduce((n, g) => n + g.members.length, 0) } : null
  }).filter(Boolean)

  const lastPriceEvent = new Map()
  for (const e of Array.isArray(events) ? events : []) {
    if (e?.kind !== 'metric' || e.key !== 'priceCents' || finite(e.from) == null || finite(e.to) == null) continue
    const prev = lastPriceEvent.get(e.id)
    if (!prev || (e.at ?? 0) >= (prev.at ?? 0)) lastPriceEvent.set(e.id, e)
  }
  const alerts = []
  for (const ad of ads) {
    if (!ad.watched || ad.unlisted || ad.status !== 'active' || ad.specs.accessory.is) continue
    const d = dropOf(ad, lastPriceEvent.get(ad.id))
    if (!d) continue
    alerts.push({
      id: ad.id,
      kind: 'price-drop',
      group: byItem[ad.id].group,
      ...d,
      pct: Math.round((1 - d.toCents / d.fromCents) * 100),
      isNew: since != null && d.at != null && d.at > since,
    })
  }
  alerts.sort((a, b) => (b.at ?? -1) - (a.at ?? -1) || b.pct - a.pct || (a.id < b.id ? -1 : 1))

  const lists = new Map()
  for (const ad of ads) for (const l of ad.lists) if (isSearchList(l)) (lists.get(l) ?? lists.set(l, []).get(l)).push(ad)
  const searches = [...lists.keys()].sort().map((l) => searchMarket(l, lists.get(l)))

  const entries = Object.values(byItem)
  return {
    type: 'stashling-market',
    version: MARKET_VERSION,
    builtAt: now,
    generation,
    rules: { source: compiled.source, count: compiled.count },
    settings: { radiusKm, locationId, minEvidence: MIN_EVIDENCE, splitBySpec: Boolean(splitBySpec) },
    stats: {
      items: ads.length,
      watched: ads.filter((a) => a.watched).length,
      groups: outGroups.length,
      miscGroups: outGroups.filter((g) => g.misc).length,
      accessories: entries.filter((e) => e.accessory.is).length,
      scored: entries.filter((e) => e.score).length,
      rated: entries.filter((e) => e.priceRating).length,
      alerts: alerts.length,
      searches: searches.length,
      specs: specStats(ads, outGroups),
    },
    categories,
    groups: outGroups,
    byItem,
    alerts,
    searches,
  }
}
