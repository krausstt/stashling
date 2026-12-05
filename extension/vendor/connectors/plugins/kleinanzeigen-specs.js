/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Kleinanzeigen product specs: what exactly is for sale, read from an ad's title, its description
 * and the site's attribute table, so that a price can be compared with the price of the SAME
 * product. A MacBook with 8 GB is not a MacBook with 32 GB, and an M1 Pro is not an M1 Max.
 *
 * FOUR RULES, each the reason for a pattern below:
 *
 * 1. EMPTY BEATS FABRICATED. A field nobody stated is absent; no value is filled in from what a model
 *    "usually" has; the one inference made (an "M1" with no tier word is the base chip) is marked
 *    `inferred` and carries a lower confidence, and a stated tier always replaces it.
 * 2. EVERY VALUE SAYS WHERE IT CAME FROM. `source` is one of SPEC_SOURCES; `sources` lists every
 *    source that agreed; `match` is the text that produced it, so a UI can show its evidence.
 * 3. A CONFLICT IS REPORTED, NOT RESOLVED. Title says 16 GB, description says 32 GB: the field is
 *    absent and `conflicts` holds both. Only the product LINE is decided by the title, because the
 *    title is what the seller says the item is, and descriptions name other devices all the time
 *    ("ersetzt durch ein MacBook Pro"). A less specific value is not a conflict: "MacBook" and
 *    "MacBook Pro", "M1" (tier inferred) and "M1 Pro", "englisch" and "US" refine each other.
 * 4. A NUMBER IN THE WRONG PHRASE IS NOT THE ITEM'S. Compatibility and comparison phrases
 *    ("kompatibel mit", "für", "statt", "als", "vs"), accessories and extras ("inkl.", "+",
 *    "Lieferumfang"), ranges and bounds ("bis zu", "8–16 GB", "erweiterbar auf"), negations ("ohne
 *    SSD"), storage that is not the machine's ("64GB USB", "externe SSD") and purchase dates
 *    ("gekauft 2024") are each excluded by a test. Unlabelled numbers count only in the title.
 *
 * PURE. String in, plain objects out, like every connector module. It imports nothing, so the
 * market plugin, the box and the extension run exactly the code the tests ran. Images are not
 * read: docs/MARKET-SPECS.md designs how a later, opt-in step could, and `image` is reserved in
 * SPEC_SOURCES for it.
 */

export const SPECS_VERSION = 1
export const SPEC_SOURCES = Object.freeze(['attributes', 'title', 'description', 'image'])
const SOURCE_RANK = { attributes: 3, title: 2, description: 1, image: 0 }
const MIGRATOR_PREFIX = 'kleinanzeigen-companion-migrate/'
/** The site's title limit. Only a title AT it can have been cut; a shorter one is whole. */
export const TITLE_LIMIT = 65

// ── schemas ─────────────────────────────────────────────────────────────────────────────────

/**
 * Per category: which fields exist, which a price lookup needs (`price`), and which make two ads
 * different products for a price group (`split`). `chip` in a list means "the chip, or for an
 * Intel machine the CPU". `price` may depend on the line: a Mac mini has no screen.
 */
export const SCHEMAS = Object.freeze({
  mac: Object.freeze({
    label: 'Apple Mac',
    fields: ['brand', 'line', 'screenInch', 'chip', 'cpu', 'cpuCores', 'gpuCores', 'ramGb', 'storageGb', 'year', 'purchaseYear',
      'colour', 'keyboardLayout', 'batteryCycles', 'batteryHealthPct', 'condition', 'damage', 'modelNumber', 'partNumber'],
    price: (line) => (line === 'mac-mini' || line === 'mac-studio' || line === 'mac-pro'
      ? ['line', 'chip', 'ramGb', 'storageGb']
      : ['line', 'screenInch', 'chip', 'ramGb', 'storageGb']),
    split: ['line', 'chip', 'ramGb'],
  }),
  laptop: Object.freeze({
    label: 'Laptop',
    fields: ['brand', 'screenInch', 'cpu', 'cpuCores', 'ramGb', 'storageGb', 'year', 'purchaseYear', 'colour', 'keyboardLayout',
      'batteryCycles', 'batteryHealthPct', 'condition', 'damage'],
    price: () => ['brand', 'cpu', 'ramGb', 'storageGb', 'screenInch'],
    split: ['brand', 'cpu', 'ramGb'],
  }),
  // Mini PCs, NAS, single-board computers, desktops. `model` is the token after the brand in the
  // title ("SER7", "DX42+"), marked inferred. No split: too few, too varied to group by spec.
  computer: Object.freeze({
    label: 'Computer',
    fields: ['brand', 'model', 'cpu', 'ramGb', 'storageGb', 'condition', 'damage'],
    price: () => ['brand', 'model', 'cpu', 'ramGb', 'storageGb'],
    split: [],
  }),
  other: Object.freeze({
    label: 'Sonstiges',
    fields: ['brand', 'ramGb', 'storageGb', 'sizeInch', 'condition', 'damage'],
    price: () => [],
    split: [],
  }),
  accessory: Object.freeze({
    label: 'Zubehör',
    fields: ['brand', 'condition'],
    price: () => [],
    split: [],
  }),
})

export const LINE_LABELS = Object.freeze({
  'macbook-air': 'MacBook Air', 'macbook-pro': 'MacBook Pro', macbook: 'MacBook',
  'mac-mini': 'Mac mini', 'mac-studio': 'Mac Studio', imac: 'iMac', 'mac-pro': 'Mac Pro',
})
const LINES = [
  ['macbook-air', /\bmac\s?book[\s-]*air\b/gi],
  ['macbook-pro', /\bmac\s?book[\s-]*pro\b/gi],
  ['macbook', /\bmac\s?book\b(?![\s-]*(?:air|pro)\b)/gi],
  ['mac-mini', /\bmac[\s-]*mini\b/gi],
  ['mac-studio', /\bmac[\s-]*studio\b/gi],
  ['imac', /\bimac\b/gi],
  ['mac-pro', /\bmac[\s-]+pro\b/gi],
]
const LAPTOP_WORD = /\b(?:laptop|notebook|thinkpad|ideapad|zenbook|vivobook|xps\s?1\d|latitude|inspiron|elitebook|probook|chromebook|matebook|galaxy\s?book|surface\s(?:laptop|book))\b/i
// A computer that is not a laptop or a Mac, unless the word names what goes WITH one ("PC Monitor").
const COMPUTER_WORD = /\b(?:mini[\s-]?pc|desktop[\s-]?pc|gaming[\s-]?pc|pc|nas|homeserver|server|nuc|thinkcentre|optiplex|elitedesk|prodesk|workstation|barebone|raspberry\s?pi|computer|rechner)\b(?![\s-]*(?:spiel\w*|games?|monitor\w*|bildschirm\w*|tisch\w*|stuhl\w*|lautsprecher|boxen|maus|m(?:ä|ae)use|tastatur\w*|headset\w*|geh(?:ä|ae)use\w*|netzteil\w*|l(?:ü|ue)fter\w*|kabel\w*|zubeh(?:ö|oe)r\w*|brille\w*|controller\w*|halterung\w*|schrank\w*|lenkrad\w*))/i
// RAM in a title is a computer's, unless the title names a phone, tablet, console or graphics card.
const RAM_IN_TITLE = /\b\d{1,3}\s*gb\s*(?:ram|arbeitsspeicher)\b|\bddr[345]\b/i
const NOT_A_COMPUTER = /\b(?:iphone|handy|smartphone|tablet|ipad|galaxy\s?(?:s|a|z|tab|note)\s?\d*|pixel\s?\d|konsole|playstation|ps[345]|xbox|switch|steam\s?deck|grafikkarte|uhr|watch)\b/i
// A GPU name alone is a graphics card for sale; next to a computer word AND a system RAM size it is
// a part of that computer. Without the RAM size it stays a card, even next to "PC".
const GPU_NAME = /\b(?:rtx|gtx|radeon)\b/i
// Apple products that are not Macs: named next to a Mac in a title, they are another item in the ad.
const OTHER_APPLE = /\b(?:ipad|iphone|apple[\s-]?watch|airpods|apple[\s-]?tv|studio[\s-]?display|pro[\s-]?display|homepod|vision[\s-]?pro)\b/gi
const COMPAT_BEFORE = /\b(?:f(?:ü|ue)rs?|for|kompatibel|compatible|passend|passt|statt|anstatt|wie|als|vs\.?|versus|(?:ä|ae)hnlich|zu)\b[^.,;|]{0,24}$/i

/** Configurations Apple sold, for a WARNING only; never used to change or fill a value. */
const RAM_OPTIONS = {
  M1: [8, 16], 'M1 Pro': [16, 32], 'M1 Max': [32, 64], 'M1 Ultra': [64, 128],
  M2: [8, 16, 24], 'M2 Pro': [16, 32], 'M2 Max': [32, 64, 96], 'M2 Ultra': [64, 128, 192],
  M3: [8, 16, 24], 'M3 Pro': [18, 36], 'M3 Max': [36, 48, 64, 96, 128], 'M3 Ultra': [96, 256, 512],
  M4: [16, 24, 32], 'M4 Pro': [24, 48, 64], 'M4 Max': [36, 48, 64, 128],
}

const BRANDS = [
  ['Apple', /\b(?:apple|mac\s?book|imac|mac\s?(?:mini|studio)|ipad|iphone|airpods)\b/i],
  ['Lenovo', /\b(?:lenovo|thinkpad|ideapad)\b/i], ['Dell', /\b(?:dell|xps|latitude|inspiron|alienware)\b/i],
  ['HP', /\b(?:hp|hewlett|elitebook|probook)\b/i], ['ASUS', /\b(?:asus|zenbook|vivobook|rog)\b/i], ['Acer', /\bacer\b/i],
  ['MSI', /\bmsi\b/i], ['Microsoft', /\b(?:microsoft|surface|xbox)\b/i], ['Samsung', /\bsamsung\b/i],
  ['Sony', /\b(?:sony|playstation|ps[45])\b/i], ['Nintendo', /\bnintendo\b/i], ['Google', /\b(?:google|pixel)\b/i],
  ['Huawei', /\bhuawei\b/i], ['Xiaomi', /\bxiaomi\b/i], ['Synology', /\bsynology\b/i], ['QNAP', /\bqnap\b/i],
  ['Raspberry Pi', /\braspberry\s?pi\b/i], ['DJI', /\bdji\b/i], ['GoPro', /\bgopro\b/i], ['Insta360', /\binsta\s?360\b/i],
  ['Garmin', /\bgarmin\b/i], ['Bose', /\bbose\b/i], ['JBL', /\bjbl\b/i], ['Sonos', /\bsonos\b/i],
  ['Bambu Lab', /\bbambu\b/i], ['Prusa', /\bprusa\b/i], ['Creality', /\bcreality\b/i], ['Anycubic', /\banycubic\b/i],
  ['Snapmaker', /\bsnapmaker\b/i], ['Canon', /\bcanon\b/i], ['Nikon', /\bnikon\b/i], ['Fujifilm', /\bfuji(?:film)?\b/i],
  ['Logitech', /\blogitech\b/i], ['Philips', /\bphilips\b/i], ['IKEA', /\bikea\b/i], ['Osram', /\bosram\b/i],
  ['Beelink', /\bbeelink\b/i], ['Minisforum', /\bminisforum\b/i], ['GMKtec', /\bgmk\s?tec\b/i], ['Fujitsu', /\bfujitsu\b/i],
  ['Medion', /\bmedion\b/i], ['TerraMaster', /\bterra\s?master\b/i], ['UGREEN', /\bugreen\b/i], ['Intel', /\bintel\s+nuc\b/i],
]

// ── text ────────────────────────────────────────────────────────────────────────────────────

/** Invisible joiners, soft hyphens, NBSP and markdown emphasis go; length may change, so the
 *  normalised string is the one every index refers to. */
function clean(s) {
  return String(s ?? '')
    .replace(/[\u200b-\u200d\u2060\u00ad\ufeff]/g, '')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/\*\*+/g, ' ')
    // A description pasted without its line breaks runs a year into the next sentence ("2021Das").
    .replace(/\b((?:19|20)\d\d)(?=[A-ZÄÖÜ][a-zäöüß])/g, '$1 ')
    .replace(/[ \t]+/g, ' ')
}
/** "Gelöscht • …" and "Reserviert • …" are the site's state, not the seller's words. */
const STATE_PREFIX = /^\s*(?:gel(?:ö|oe)scht|reserviert|deleted|reserved)\s*[•·]\s*/i

/**
 * Where a clause ends: list separators, sentence ends, dashes between words, a decimal-free comma.
 * The period of an abbreviation ("ca.", "inkl.", "kl.") or of an ordinal ("im 4. Quartal") does
 * not end one, or "Kauf ca. im 3. Quartal 2024" would lose its "Kauf".
 */
const BOUNDARY = /[\n\r;|•·*!?]|(?<!\b(?:ca|bzw|inkl|ggf|evtl|kl|gr|nr|zb|ink|incl|approx|(?<!\bm\d[\s-]?)max|min|mind|ehem|urspr|orig|stk|jan|feb|m(?:ä|ae)r|apr|jun|jul|aug|sept?|okt|nov|dez)|\b\d{1,2})\.(?!\d)|,(?!\d)|\s[-–—]\s|(?<=\S)[-–]\s/gi
function boundaries(text) {
  const out = [0]
  for (const m of text.matchAll(BOUNDARY)) out.push(m.index, m.index + m[0].length)
  out.push(text.length)
  return out.sort((a, b) => a - b)
}
function clauseOf(bounds, start, end) {
  let lo = 0
  let hi = bounds[bounds.length - 1]
  for (const b of bounds) {
    if (b <= start) lo = b
    if (b >= end) { hi = b; break }
  }
  return [lo, hi]
}

/**
 * The words after which the rest of a clause is about something else: compatibility, comparison,
 * replacement, extras and the seller's other things. "for sale" is not one.
 */
const TRAP = /\b(?:kompatibel|compatible|passend|passt|geeignet|suitable|fits?|f(?:ü|ue)rs?|for(?!\s+sale)|statt|anstatt|anstelle|instead|ersetzt|replaced?|vergleich\w*|(?<!weniger\s|mehr\s)als|than|vs\.?|versus|gegen(?:ü|ue)ber|gegen|vorher\w*|fr(?:ü|ue)her\w*|previous\w*|vorg(?:ä|ae)nger\w*|upgrade\s+(?:von|from)|alte[nmrs]?|old|suche|tausch\w*|swap|zubeh(?:ö|oe)r|accessor(?:y|ies)|lieferumfang|dabei|inkl\.?|inklusive|including|plus|zus(?:ä|ae)tzlich\w*|extra|dazu|nebst)\b|\s\+\s?|\+(?=\s?\d)/gi
function blockedSpans(text, bounds) {
  const spans = []
  for (const m of text.matchAll(TRAP)) {
    const end = bounds.find((b) => b > m.index + m[0].length) ?? text.length
    spans.push([m.index, end])
  }
  return spans
}

// A negation reaches the next noun phrase and no further: "ohne 64 GB Stick" negates the 64 GB,
// "ohne SSD 8GB RAM" negates the SSD and leaves the RAM. Between it and the value only an article
// or a qualifier may stand.
const NEGATION_BEFORE = /\b(?:kein(?:e[nmrs]?)?|ohne|no|without|nicht|frei\s+von|free\s+of)\s+(?:(?:mehr|in|im|den|die|das|der|dem|eine?[nmrs]?|zus(?:ä|ae)tzliche\w*|weitere\w*|extra|separate?\w*|externe?\w*|interne?\w*|ca\.?|(?:ü|ue)ber|mehr\s+als)\s+){0,2}$/i
// "max" is a bound, unless it is the chip's ("M1 Max 32GB"). "8/16 GB" is a range; "32 GB/1 TB" is not.
const RANGE_BEFORE = /(?:\bbis\s+zu|\bup\s+to|(?<!\bm\d[\s-]?)\bmax(?:\.|imal|imum)?|\berweiterbar\s+(?:auf|bis)|\baufr(?:ü|ue)stbar\s+(?:auf|bis)|\bupgrad(?:e|ea)ble\s+to|\bab|\bfrom|\bmindestens|\bmin\.|\bat\s+least|\d\s*(?:gb|tb)?\s*(?:-|–|bis|to|oder|or)|\b\d{1,3}\s*\/)\s*$/i
const RANGE_AFTER = /^\s*(?:-|–|bis|to|oder|or)\s*\d/i
const FOREIGN_AFTER = /^\s*(?:usb|stick|sd\b|sd-?karte|micro\s?sd|speicherkarte|karte|card|extern|external|cloud|icloud|daten\w*|ddr\d?[\s-]*(?:riegel|modul|kit)|riegel|modul)/i
const FOREIGN_BEFORE = /(?:usb|stick|extern\w*|external|sd-?karte|cloud|icloud|iphone|ipad|handy|smartphone|riegel)[^\d]{0,10}$/i

// Short words that are whole as they are; any other last token of one or two letters is a stub.
const WHOLE_SHORT = new Set(['gb', 'tb', 'mb', 'de', 'en', 'us', 'uk', 'ch', 'fr', 'pc', 'hp', 'ok', 'tv', 'xl', 'ai'])

/**
 * One source's text, ready to scan. `cut`: the text ends where the site cut it (a tile snippet
 * ending "…", a title at TITLE_LIMIT), so what follows its last word is unknown. Cut ONCE: the
 * last word stays (the site cuts snippets between words), and `scan` distrusts a match touching
 * the end only when the last token is a stub ("1TB S") or the caller says the value could still
 * grow ("M3" → "M3 Max", "Neu" → "Neuwertig").
 */
function prepare(text, cut) {
  let t = clean(text).trimEnd()
  if (cut === 'snippet') t = t.replace(/\s*(?:\.\.\.|…)\s*$/, '').trimEnd()
  const bounds = boundaries(t)
  const last = /[\p{L}\p{N}]+$/u.exec(t)?.[0] ?? ''
  const stub = Boolean(cut) && /^\p{L}{1,2}$/u.test(last) && !WHOLE_SHORT.has(last.toLowerCase())
  return { text: t, lower: t.toLowerCase(), bounds, blocked: blockedSpans(t, bounds), cut: Boolean(cut), stub }
}

/** Does this match touch the end of a cut text? */
const atCutEnd = (p, end, slack = 0) => p.cut && end >= p.text.length - slack

/** Every match of `re` that no trap excludes, with its clause-limited before/after context. */
function* scan(p, re, { allowBlocked = false } = {}) {
  re.lastIndex = 0
  for (const m of p.lower.matchAll(re)) {
    const start = m.index
    const end = start + m[0].length
    if (!allowBlocked && p.blocked.some(([a, b]) => start >= a && start < b)) continue
    if (p.stub && atCutEnd(p, end)) continue
    const [lo, hi] = clauseOf(p.bounds, start, end)
    yield { m, start, end, before: p.lower.slice(Math.max(lo, start - 40), start), after: p.lower.slice(end, Math.min(hi, end + 16)), text: p.text.slice(start, end) }
  }
}

const num = (s) => Number.parseFloat(String(s).replace(',', '.'))
const RAM_SET = new Set([2, 4, 6, 8, 12, 16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 512])
const STORAGE_STD = [64, 128, 256, 512, 1024, 2048, 4096, 8192]
/** 500 → 512, 1000 → 1024, "1 TB" → 1024: the marketing capacity within 6 %, else as stated. */
function storageGb(value, unit) {
  const gb = String(unit).toLowerCase() === 'tb' ? value * 1024 : value
  const std = STORAGE_STD.find((s) => Math.abs(gb - s) / s <= 0.06)
  return std ?? Math.round(gb)
}

// ── per-field extraction (one source at a time) ──────────────────────────────────────────────

function cand(out, field, value, source, confidence, match, extra = {}) {
  if (value == null || value === '') return
  out.push({ field, value, source, confidence, match: String(match).trim().slice(0, 40), ...extra })
}

function lines(p, source, out) {
  for (const [line, re] of LINES) {
    for (const s of scan(p, re)) cand(out, 'line', line, source, source === 'title' ? 0.95 : 0.8, s.text)
  }
}

// Not "M2 NVMe" or an "M3 Schraube": the M.2 slot and metric threads share the spelling.
const CHIP = /\bm([1-5])(?:[\s-]?(pro|max|ultra))?(?!\w)(?!\s*(?:nvme|ssd|sata|slot|schraube|gewinde|mutter))/g
function chips(p, source, out) {
  for (const s of scan(p, CHIP)) {
    const fam = `M${s.m[1]}`
    const tier = s.m[2] ?? null
    if (!tier) {
      // An untiered chip at the end of a cut text may be a cut "M3 Max".
      if (atCutEnd(p, s.end, 1)) continue
      cand(out, 'chip', fam, source, source === 'title' ? 0.75 : 0.6, s.text, { family: fam, tier: 'base', inferred: 'no tier word' })
    } else {
      const label = `${fam} ${tier[0].toUpperCase()}${tier.slice(1)}`
      cand(out, 'chip', label, source, source === 'title' ? 0.92 : 0.82, s.text, { family: fam, tier })
    }
  }
}

// "i7", "i7-8750H", "i5-1135G7", "i7 12700H".
const INTEL = /\b(?:intel\s*)?(?:core\s*)?(i[3579])(?:[\s-]*(\d{4,5}(?:[a-z]{1,2}\d?)?))?\b/g
const RYZEN = /\bryzen\s*([3579])(?:\s*(?:pro\s*)?(\d{4}[a-z]{0,2}))?\b/g
function cpus(p, source, out) {
  for (const s of scan(p, INTEL)) cand(out, 'cpu', `intel-${s.m[1]}${s.m[2] ? `-${s.m[2]}` : ''}`, source, s.m[2] ? 0.9 : 0.75, s.text)
  for (const s of scan(p, RYZEN)) cand(out, 'cpu', `amd-ryzen${s.m[1]}${s.m[2] ? `-${s.m[2]}` : ''}`, source, s.m[2] ? 0.9 : 0.75, s.text)
}

const CORES = /(\d{1,2})\s*[-‑]?\s*(?:cores?|kern(?:e|ig)?|c)?\s*[-‑]?\s*(cpu|gpu)\b|\b(cpu|gpu)\s*[:-]?\s*(\d{1,2})\s*[-‑]?\s*(?:cores?|kerne)\b|(\d{1,2})\s*(cpu|gpu)[\s-]*(?:cores?|kerne)\b/g
// "10-Core CPU und GPU", "8-Core CPU/GPU": one count for both.
const CORES_BOTH = /(\d{1,2})\s*[-‑]?\s*(?:cores?|kern(?:e|ig)?|c)?\s*[-‑]?\s*cpu\s*(?:und|and|&|\/|\+)\s*gpu\b/g
function cores(p, source, out) {
  const both = []
  for (const s of scan(p, CORES_BOTH)) {
    both.push([s.start, s.end])
    const n = Number(s.m[1])
    if (!(n >= 2 && n <= 80)) continue
    cand(out, 'cpuCores', n, source, 0.8, s.text)
    cand(out, 'gpuCores', n, source, 0.8, s.text)
  }
  for (const s of scan(p, CORES)) {
    if (both.some(([a, b]) => s.start < b && s.end > a)) continue
    const n = Number(s.m[1] ?? s.m[4] ?? s.m[5])
    const kind = (s.m[2] ?? s.m[3] ?? s.m[6]).toLowerCase()
    if (!(n >= 2 && n <= 80)) continue
    cand(out, kind === 'cpu' ? 'cpuCores' : 'gpuCores', n, source, 0.85, s.text)
  }
}

const RAM_LABELLED_AFTER = /(\d{1,3})\s*gb\s*(?:(?:unified\s*)?(?:ram|memory|arbeitsspeicher|unified|gemeinsamer\s+arbeitsspeicher)|(?:lp)?ddr\d\w*)/g
const RAM_LABELLED_BEFORE = /\b(?:ram|arbeitsspeicher|memory|unified\s+memory)\s*[:=]?\s*(\d{1,3})\s*gb\b/g
const STO_LABELLED_AFTER = /(\d{1,4}(?:[.,]\d)?)\s*(gb|tb)\s*(?:ssd|nvme|flash|festplatte|hdd|speicher(?!\s*\(?ram)|storage|speicherplatz|interner\s+speicher)/g
const STO_LABELLED_BEFORE = /\b(?:ssd|nvme|festplatte|speicher(?:platz)?|storage|flash|interner\s+speicher)\s*[:=]?\s*(\d{1,4}(?:[.,]\d)?)\s*(gb|tb)\b/g
// "24/512", "16/256_NEU", "16 GB / 1 TB". A trailing letter or digit is not the end of it.
const SHORTHAND = /\b(\d{1,3})\s*(?:gb)?\s*\/\s*(\d{1,4})\s*(gb|tb)?(?![\d.,]*\d)(?![a-z])/g
const ANY_CAP = /(\d{1,4}(?:[.,]\d)?)\s*(gb|tb)\b/g

// "2x 4TB" are two drives, "2 x 8 GB" two modules: a count, not the machine's total.
const MULTIPLIER_BEFORE = /\b\d\s*x\s*$/i
function excluded(s) {
  return NEGATION_BEFORE.test(s.before) || RANGE_BEFORE.test(s.before) || RANGE_AFTER.test(s.after)
    || FOREIGN_AFTER.test(s.after) || FOREIGN_BEFORE.test(s.before) || MULTIPLIER_BEFORE.test(s.before)
}

/** RAM and storage. Labelled values from any source; shorthand and bare values from the title only. */
function capacities(p, source, out, { bare }) {
  const used = []
  const take = (s) => used.push([s.start, s.end])
  const overlaps = (s) => used.some(([a, b]) => s.start < b && s.end > a)
  for (const re of [RAM_LABELLED_AFTER, RAM_LABELLED_BEFORE]) {
    for (const s of scan(p, re)) {
      if (overlaps(s)) continue
      take(s)
      if (excluded(s)) continue
      const v = Number(s.m[1])
      if (v >= 1 && v <= 512) cand(out, 'ramGb', v, source, source === 'title' ? 0.92 : 0.85, s.text)
    }
  }
  for (const re of [STO_LABELLED_AFTER, STO_LABELLED_BEFORE]) {
    for (const s of scan(p, re)) {
      if (overlaps(s)) continue
      take(s)
      if (excluded(s)) continue
      cand(out, 'storageGb', storageGb(num(s.m[1]), s.m[2]), source, source === 'title' ? 0.92 : 0.85, s.text)
    }
  }
  if (!bare) return
  for (const s of scan(p, SHORTHAND)) {
    if (overlaps(s)) continue
    const a = Number(s.m[1])
    const bRaw = Number(s.m[2])
    const tb = (s.m[3] ?? '').toLowerCase() === 'tb' || (!s.m[3] && bRaw >= 1 && bRaw <= 8)
    const b = tb ? bRaw * 1024 : bRaw
    if (!RAM_SET.has(a) || a > 128 || !(b >= 128 && b <= 8192) || b <= a * 2) continue
    take(s)
    if (NEGATION_BEFORE.test(s.before) || FOREIGN_AFTER.test(s.after)) continue
    cand(out, 'ramGb', a, source, 0.75, s.text, { inferred: 'n/m shorthand' })
    cand(out, 'storageGb', storageGb(b, 'gb'), source, 0.75, s.text, { inferred: 'n/m shorthand' })
  }
  const loose = []
  for (const s of scan(p, ANY_CAP)) {
    if (overlaps(s)) continue
    take(s)
    if (excluded(s)) continue
    loose.push(s)
  }
  for (const s of loose) {
    const v = num(s.m[1])
    if (s.m[2].toLowerCase() === 'tb') { cand(out, 'storageGb', storageGb(v, 'tb'), source, 0.8, s.text, { inferred: 'TB is storage' }); continue }
    // 128 is both a RAM size and a disk size: left alone. Above it is a disk; up to 96 is memory.
    if (v >= 256) cand(out, 'storageGb', storageGb(v, 'gb'), source, 0.65, s.text, { inferred: 'large GB is storage' })
    else if (v <= 96 && RAM_SET.has(v)) cand(out, 'ramGb', v, source, 0.65, s.text, { inferred: 'small GB is memory' })
  }
}

const INCH = /(\d{2})(?:[.,](\d))?\s*(?:-?\s*zoll|inch|"|''|”|“|″)/g
const INCH_AFTER_LINE = /\b(?:mac\s?book(?:[\s-]*(?:air|pro))?|imac)\s+(1[1-7]|2[147])(?![.,]?\d)(?!\s*(?:gb|tb|%|kern|core|cpu|gpu|zyklen))/g
/** A device's inches are its screen; anything else's (a wheel, a monitor arm) are just its size. */
function inches(p, source, out, { mac, field = 'screenInch' }) {
  for (const s of scan(p, INCH)) {
    if (FOREIGN_BEFORE.test(s.before)) continue
    const v = Number(s.m[1])
    if (v < 10 || v > 99) continue
    cand(out, field, v, source, 0.88, s.text, s.m[2] ? { stated: num(`${s.m[1]}.${s.m[2]}`) } : {})
  }
  if (!mac) return
  for (const s of scan(p, INCH_AFTER_LINE)) {
    cand(out, 'screenInch', Number(s.m[1]), source, 0.75, s.text, { inferred: 'number after the model name' })
  }
}

const MONTH = '(?:januar|jan|februar|feb|m(?:ä|ae)rz|m(?:ä|ae)r|mrz|april|apr|mai|juni|jun|juli|jul|august|aug|september|sept?|oktober|okt|november|nov|dezember|dez|january|february|march|may|june|july|october|december)\\.?'
// Words that may stand between the purchase word and the year: "Kauf ca. im 3. Quartal 2024".
const DATE_FILLER = `(?:ca\\.?|circa|etwa|ungef(?:ä|ae)hr|im|am|in|vom?|anfang|mitte|ende|q[1-4]|\\d{1,2}\\.?|quartal|${MONTH})`
const PURCHASE_BEFORE = new RegExp(`(?:gekauft|kauf(?:datum)?|erworben|rechnung|bought|purchased|garantie|applecare|neupreis|seit|bis)[^\\p{L}\\d]*(?:${DATE_FILLER}[^\\p{L}\\d]+){0,4}(?:[\\p{L}\\d.]+[^\\p{L}\\d]+){0,2}$`, 'iu')
// "aus Mai 2026", "vom März 2024": a month makes it a date the seller got it, not a model year.
const YEAR_PURCHASE = new RegExp(`\\b(?:aus|seit|vom|von|ab|im)\\s+(?:dem\\s+)?(?:(?:anfang|mitte|ende)\\s+)?${MONTH}\\s+(20[0-3]\\d)\\b`, 'g')
const YEAR_MODEL = /\((?:late|early|mid|ende|anfang|mitte)?\s*(20[0-3]\d)\)|\b(?:late|early|mid|ende|anfang|mitte)\s+(20[0-3]\d)\b|\b(?:modell(?:jahr|reihe)?|model(?:\s+year)?|baujahr|jahrgang|generation|gen\.)\s*:?\s*(?:late|early|mid|ende|anfang|mitte)?\s*(20[0-3]\d)\b|\baus\s+(?:dem\s+jahr\s+)?(20[0-3]\d)\b/g
const YEAR_BARE = /\b(20[0-3]\d)\b/g
function years(p, source, out) {
  const seen = new Set()
  for (const s of scan(p, YEAR_PURCHASE)) {
    seen.add(s.start)
    const y = Number(s.m[1])
    if (y >= 2006) cand(out, 'purchaseYear', y, source, 0.7, s.text)
  }
  for (const s of scan(p, YEAR_MODEL)) {
    if ([...seen].some((x) => x <= s.start && s.start < x + 24)) continue
    const y = Number(s.m[1] ?? s.m[2] ?? s.m[3] ?? s.m[4])
    seen.add(s.start)
    if (y < 2006) continue
    if (PURCHASE_BEFORE.test(s.before)) cand(out, 'purchaseYear', y, source, 0.7, s.text)
    else cand(out, 'year', y, source, 0.85, s.text)
  }
  for (const s of scan(p, YEAR_BARE)) {
    if ([...seen].some((x) => x <= s.start && s.start < x + 24)) continue
    const y = Number(s.m[1])
    if (y < 2006) continue
    if (PURCHASE_BEFORE.test(s.before)) { cand(out, 'purchaseYear', y, source, 0.7, s.text); continue }
    // A bare year only counts in the title; in a description it is as often a purchase as a model.
    if (source === 'title') cand(out, 'year', y, source, 0.7, s.text, { inferred: 'bare year in the title' })
  }
}

const COLOUR_NAMED = [
  ['space-gray', /\bspace[\s-]*(?:gr(?:a|e)y|grau)\b|\bspacegr(?:au|ey|ay)/g],
  ['space-black', /\bspace[\s-]*(?:black|schwarz)\b/g],
  ['midnight', /\bmitternacht\b|\bmidnight\b/g],
  ['starlight', /\bpolarstern\b|\bstarlight\b/g],
  ['sky-blue', /\bhimmelblau\b|\bsky\s*blue\b/g],
  ['rose-gold', /\bros(?:é|e)[\s-]?gold\b/g],
]
const COLOUR_PLAIN = { silber: 'silver', silver: 'silver', gold: 'gold' }
const COLOUR_LABELLED = /\b(?:farbe|colou?r)\s*[:=]?\s*(silber|silver|gold|schwarz|black|blau|blue|gr(?:ü|ue)n|green|pink|rosa|lila|violett|purple|gelb|yellow|orange|wei(?:ß|ss)|white|grau|gr(?:a|e)y)\b/g
const COLOUR_WORD = { silber: 'silver', schwarz: 'black', blau: 'blue', 'grün': 'green', gruen: 'green', rosa: 'pink', lila: 'purple', violett: 'purple', gelb: 'yellow', 'weiß': 'white', weiss: 'white', grau: 'gray', grey: 'gray' }
function colours(p, source, out) {
  const at = new Set()
  for (const [c, re] of COLOUR_NAMED) for (const s of scan(p, re)) { at.add(s.start); cand(out, 'colour', c, source, 0.88, s.text) }
  for (const s of scan(p, COLOUR_LABELLED)) {
    if ([...at].some((x) => Math.abs(x - s.start) < 14)) continue
    const w = s.m[1]
    cand(out, 'colour', COLOUR_WORD[w] ?? w, source, 0.85, s.text)
  }
  // "in Silber", "in der Farbe Gold": a finish named as the item's, in any source.
  for (const s of scan(p, /\bin\s+(?:der\s+farbe\s+)?(silber|silver|gold)\b(?![\s-]*(?:ton|farben|optik|kette|ring|rahmen))/g)) {
    if ([...at].some((x) => Math.abs(x - s.start) < 14)) continue
    at.add(s.start)
    cand(out, 'colour', COLOUR_PLAIN[s.m[1]], source, 0.8, s.text)
  }
  if (source !== 'title') return
  for (const s of scan(p, /\b(silber|silver|gold)\b/g)) {
    if ([...at].some((x) => Math.abs(x - s.start) < 14)) continue
    cand(out, 'colour', COLOUR_PLAIN[s.m[1]], source, 0.75, s.text)
  }
}

const LAYOUT_WORD = {
  deutsch: 'de', deutsche: 'de', german: 'de', de: 'de', qwertz: 'de', ger: 'de', deu: 'de',
  englisch: 'en', englische: 'en', english: 'en', eng: 'en', en: 'en', qwerty: 'en', international: 'en',
  us: 'us', amerikanisch: 'us', amerikanische: 'us', uk: 'uk', britisch: 'uk', britische: 'uk',
  schweiz: 'ch', schweizer: 'ch', ch: 'ch', 'französisch': 'fr', azerty: 'fr', fr: 'fr',
}
const LAYOUT_AFTER = /\b(?:tastatur(?:layout|belegung)?|keyboard(?:\s+layout)?|layout)\s*[:=]?\s*\(?\s*(deutsch|german|de|deu|ger|qwertz|englisch|english|eng|en|us|uk|britisch|amerikanisch|international|schweiz|ch|französisch|azerty|fr|qwerty)\b/g
const LAYOUT_BEFORE = /\b(deutsche?|german|de|englische?|english|eng|us|uk|amerikanische?|britische?|schweizer|qwertz|qwerty|azerty)[\s-]*(?:tastatur|keyboard|layout)/g
function layouts(p, source, out) {
  for (const re of [LAYOUT_AFTER, LAYOUT_BEFORE]) {
    for (const s of scan(p, re)) {
      if (NEGATION_BEFORE.test(s.before)) continue
      cand(out, 'keyboardLayout', LAYOUT_WORD[s.m[1]], source, 0.85, s.text)
    }
  }
  for (const s of scan(p, /\b(qwertz|azerty)\b/g)) cand(out, 'keyboardLayout', LAYOUT_WORD[s.m[1]], source, 0.8, s.text)
}

const CYCLES_AFTER = /(\d{1,4})\s*(?:lade)?(?:zyklen|zyklus|cycles?)\b/g
const CYCLES_BEFORE = /\b(?:ladezyklen|zyklen|zyklenzahl|zykluszahl|cycle\s*count|cycles)\s*[:=]?\s*(?:ca\.?|nur|etwa|~|unter|<|weniger\s+als|under)?\s*(\d{1,4})\b/g
const RATED = /(?:ausgelegt|bis\s+zu|max(?:\.|imal)?|rated|up\s+to|von\s+apple)\W*$|^\W*(?:ausgelegt|rated)/i
function cycles(p, source, out) {
  for (const re of [CYCLES_AFTER, CYCLES_BEFORE]) {
    for (const s of scan(p, re)) {
      if (RATED.test(s.before) || RATED.test(s.after) || RANGE_AFTER.test(s.after)) continue
      const bound = /(?:unter|<|weniger\s+als|under|less\s+than)\s*$/i.test(s.before) || /(?:unter|<|weniger\s+als|under)\s*\d+$/i.test(s.text)
      cand(out, 'batteryCycles', Number(s.m[1]), source, bound ? 0.6 : 0.85, s.text, bound ? { bound: 'max' } : {})
    }
  }
}

const HEALTH_AFTER = /(\d{2,3})\s*%\s*(?:akku|batterie|battery|kapazit(?:ä|ae)t|capacity|max(?:imale)?\.?\s*kapazit(?:ä|ae)t|batteriegesundheit|battery\s+health|akkugesundheit|akkukapazit(?:ä|ae)t|akku-?zustand|batteriezustand)/g
const HEALTH_BEFORE = /\b(?:akku|batterie|battery|batteriegesundheit|akkugesundheit|akku-?zustand|batteriezustand|battery\s+health|akkukapazit(?:ä|ae)t|max(?:imale)?\.?\s*kapazit(?:ä|ae)t)\s*(?:zustand|health|kapazit(?:ä|ae)t)?\s*[:=]?\s*(?:bei|von|ca\.?|noch|liegt\s+bei|liegt|aktuell)?\s*(\d{2,3})\s*%/g
function health(p, source, out) {
  for (const re of [HEALTH_AFTER, HEALTH_BEFORE]) {
    for (const s of scan(p, re)) {
      const v = Number(s.m[1])
      if (v < 50 || v > 100) continue
      cand(out, 'batteryHealthPct', v, source, 0.85, s.text)
    }
  }
}

const CONDITION_ATTR = { neu: 'new', 'sehr gut': 'very-good', gut: 'good', 'in ordnung': 'ok', defekt: 'defective' }
const CONDITION_TEXT = [
  ['defective', /\bdefekt\b|\bbastler\w*|\bf(?:ü|ue)r\s+teile\b|\bfor\s+parts\b|\bnicht\s+funktions(?:fähig|faehig)/g],
  ['new', /(?<!wie\s)\bneu\s*(?:&|und|,|\+)\s*ovp\b|(?<!wie\s)\bneu\s+in\s+ovp\b|(?<!wie\s)\bneu\s*\(?\s*unge(?:ö|oe)ffnet|\bunge(?:ö|oe)ffnet\b|\bversiegelt\b|\bsealed\b|\bbrand\s?new\b|\bnagelneu\b|\bbrandneu\b/g],
  ['like-new', /\bwie\s+neue?\b|\bneuwertig\w*|\blike\s+new\b|\bas\s+new\b|\bkaum\s+(?:benutzt|genutzt)\b/g],
  // Before "good", and a span it took is not read again: "very good condition" is not "good".
  ['very-good', /\bsehr\s+gute[mnrs]?(?:[,\s]+(?!zustand\b)[a-zäöüß-]+){0,2}[,\s]+zustand\b|\bsehr\s+gut\s+erhalten\b|\bzustand\s*(?:[:=]|ist)?\s*sehr\s+gut\b|\bvery\s+good\s+(?:condition|shape)\b|\bexcellent\s+condition\b/g],
  ['good', /(?<!sehr\s)\bgute[mnrs]?(?:[,\s]+(?!zustand\b)[a-zäöüß-]+){0,2}[,\s]+zustand\b|(?<!sehr\s)\bgut\s+erhalten\b|\bzustand\s*(?:[:=]|ist)?\s*gut\b|(?<!very\s)\bgood\s+(?:condition|shape)\b/g],
]
// "Neu" alone in a title says the item is new; "Akku neu", "neu gekauft", "wie neu" do not.
const NEW_BARE = /(?<![\p{L}\d-])neu(?![\p{L}\d-])/gu
const PART_WORD = '(?:akku|batterie|battery|display|bildschirm|screen|tastatur|keyboard|geh(?:ä|ae)use|ssd|festplatte|l(?:ü|ue)fter|netzteil|kabel|lautsprecher|scharnier|trackpad|topcase)'
const NEW_BARE_NOT_BEFORE = new RegExp(`(?:\\bwie|\\bfast|\\bquasi|\\bnicht|\\bnie|${PART_WORD})[\\s:]*(?:ist\\s+|wurde\\s+|komplett\\s+|ganz\\s+)?$`, 'i')
const NEW_BARE_NOT_AFTER = new RegExp(`^\\s*(?:gekauft|bezogen|eingebaut|getauscht|ersetzt|verbaut|${PART_WORD}|preis|wertig)`, 'i')
function conditions(p, source, out) {
  const taken = []
  const free = (s) => !taken.some(([a, b]) => s.start < b && s.end > a)
  for (const [c, re] of CONDITION_TEXT) {
    for (const s of scan(p, re)) {
      if (!free(s)) continue
      taken.push([s.start, s.end])
      if (NEGATION_BEFORE.test(s.before)) continue
      cand(out, 'condition', c, source, 0.7, s.text)
    }
  }
  if (source !== 'title') return
  for (const s of scan(p, NEW_BARE)) {
    // A cut title's last "Neu" may have been "Neuwertig".
    if (!free(s) || atCutEnd(p, s.end) || NEW_BARE_NOT_BEFORE.test(s.before) || NEW_BARE_NOT_AFTER.test(s.after)) continue
    if (NEGATION_BEFORE.test(s.before)) continue
    cand(out, 'condition', 'new', source, 0.65, s.text, { inferred: '"Neu" in the title' })
  }
}

const DAMAGE = [
  ['display', /\bdisplay\w*\s*(?:schaden|defekt|kaputt|gebrochen|riss|gesprungen)|\bdisplayschaden\b|\bpixelfehler\w*|\bsprung\s+im\s+display\b|\bdruckstellen?\b|\bstreifen\s+im\s+(?:bild|display)\b/g],
  ['battery', /\bakku\w*\s*(?:defekt|schwach|tauschen|muss\s+getauscht)|\bservice\s+empfohlen\b|\bwartung\s+empfohlen\b|\bbattery\s+service\b/g],
  ['keyboard', /\btast(?:e|en|atur)\w*\s*(?:defekt|klemm\w*|fehlt|kaputt)/g],
  ['water', /\bwasserschaden\b|\bfl(?:ü|ue)ssigkeitsschaden\b|\bwater\s+damage\b/g],
  ['housing', /\bdelle[n]?\b|\bgeh(?:ä|ae)useschaden\b|\bstarke\s+(?:kratzer|gebrauchsspuren)\b|\bsturz\w*/g],
  ['lock', /\bicloud[\s-]*(?:sperre|gesperrt|lock)|\baktivierungssperre\b|\bmdm\b|\bgesperrt\b/g],
]
// Wider than NEGATION_BEFORE: "frei von Dellen und Pixelfehlern" negates both.
const DAMAGE_NEGATION = /\b(?:kein(?:e[nmrs]?)?|ohne|no|without|nicht|frei\s+von|free\s+of)\b[^\d.;!?]{0,30}$/i
function damages(p, source, out) {
  for (const [d, re] of DAMAGE) {
    for (const s of scan(p, re)) {
      if (DAMAGE_NEGATION.test(s.before)) continue
      cand(out, 'damage', d, source, 0.75, s.text)
    }
  }
}

function modelNumbers(p, source, out) {
  for (const s of scan(p, /\b(a[12]\d{3})\b/g)) cand(out, 'modelNumber', s.m[1].toUpperCase(), source, 0.9, s.text)
  for (const s of scan(p, /\b(m[a-z0-9]{3,4}\d?[a-z]{0,2}\/a)\b/g)) cand(out, 'partNumber', s.m[1].toUpperCase(), source, 0.9, s.text)
}

function brands(p, source, out) {
  for (const [b, re] of BRANDS) {
    const m = re.exec(p.text)
    if (!m) continue
    if (p.blocked.some(([a, z]) => m.index >= a && m.index < z)) continue
    cand(out, 'brand', b, source, 0.9, m[0])
  }
}

// ── category and accessory ─────────────────────────────────────────────────────────────────

// The same noun list and gates as the market plugin's accessory detection (grosse-kleinanzeigen's
// extract.js). The market passes its own verdict in, so in the market both always agree; this copy
// only serves callers that use this module on its own.
const ACCESSORY_NOUNS = /\b(?:h(?:ü|ue)lle|schutzh(?:ü|ue)lle|tasche|etui|case|cover|sleeve|skin|schutzfolie|panzerglas|displayschutz|ersatzteil|ersatz-?akku|ersatzdisplay|netzteil|ladeger(?:ä|ae)t|ladekabel|adapter|dockingstation|dock|halterung|st(?:ä|ae)nder)(?:n|en|e|s)?\b/i
const FOR_PATTERN = /\b(f(ü|ue)r|passend\s(zu|f(ü|ue)r)|geeignet\sf(ü|ue)r|kompatibel\s(mit|zu)|for)\b/i
const INCLUSION = /\b(mit|inkl\.?|inklusive|und|plus)\b|&|\+/i
function accessoryTitle(title) {
  const noun = title.match(ACCESSORY_NOUNS)
  if (!noun) return false
  if (FOR_PATTERN.test(title)) return true
  if (/\bset\b|\bbundle\b|\bcombo\b/i.test(title)) return false
  return !INCLUSION.test(title.slice(0, noun.index))
}

/** The distinct lines a prepared text names outside trap phrases. */
function linesIn(p) {
  const out = []
  lines(p, 'title', out)
  return [...new Set(out.map((c) => c.value))]
}

/** Is another Apple product (an iPad, an iPhone …) named in the title as a thing for sale? */
function otherAppleItem(t) {
  OTHER_APPLE.lastIndex = 0
  for (const m of t.matchAll(OTHER_APPLE)) if (!COMPAT_BEFORE.test(t.slice(0, m.index))) return true
  return false
}

/** Is it a computer that is neither a Mac nor a laptop: a mini PC, a NAS, a desktop? */
function computerTitle(p) {
  if (NOT_A_COMPUTER.test(p.text)) return false
  const re = new RegExp(COMPUTER_WORD.source, 'gi')
  const word = [...p.text.matchAll(re)].some((m) => !p.blocked.some(([a, z]) => m.index >= a && m.index < z))
  if (GPU_NAME.test(p.text)) return word && RAM_IN_TITLE.test(p.text)
  return word || RAM_IN_TITLE.test(p.text)
}

/**
 * → `{ category, multiItem }`. From the title: a Mac line → `mac`, a laptop word → `laptop`, a
 * mini PC, NAS or desktop (or a stated RAM size on anything that is not a phone, tablet or
 * console) → `computer`, an accessory title → `accessory`, else `other`. Two different Mac lines
 * in one title, a Mac next to an iPad or iPhone, or "2x" is a listing of several things:
 * `multiItem`, which makes the item unkeyable.
 */
export function detectCategory(title, { accessory } = {}) {
  const t = clean(title).replace(STATE_PREFIX, '')
  const p = prepare(t, false)
  const isAcc = accessory ?? accessoryTitle(t)
  if (isAcc) return { category: 'accessory', multiItem: false }
  const found = linesIn(p)
  const ls = found.filter((l) => l !== 'macbook' || !found.some((x) => x.startsWith('macbook-')))
  // Only a device listing is checked: "2x Controller" or "56 x 37 cm" say nothing about a key.
  const several = /\b(?:[2-9]|zwei|drei|vier|two|three|four)\s*x\s*(?:apple|mac|macbook|imac|laptop|notebook|pc|nas)|\b(?:[2-9]|zwei|drei|vier)\s+(?:st(?:ü|ue)ck|macs|macbooks|laptops|notebooks|ger(?:ä|ae)te)\b|\bkonvolut\b|\bsammlung\b/i.test(t)
  if (ls.length) return { category: 'mac', multiItem: ls.length > 1 || several || otherAppleItem(t) }
  if (LAPTOP_WORD.test(t)) return { category: 'laptop', multiItem: several }
  if (computerTitle(p)) return { category: 'computer', multiItem: several }
  return { category: 'other', multiItem: false }
}

// "Beelink SER7", "Synology DX42+", "QNAP TS-0815": the first token after the brand that has
// a digit and is not a capacity, a year, a count or a CPU, within three tokens ("Disk Station
// DX42+"). A series prefix written apart is joined the way the hyphenated form writes it, so
// "TS 0815" and "TS-0815" are one model, "ts-0815".
const MODEL_TOKEN = /^(?=[\p{L}\d+-]*\d)[\p{L}\d][\p{L}\d+-]{0,11}$/u
const NOT_MODEL = /^(?:\d+(?:[.,]\d+)?\s*(?:gb|tb|mb|zoll|tlg|w|x)?|\d+-?bay|(?:19|20)\d\d|i[3579]|m[1-5]|ddr\d|\d+x\d+)$/i
const SERIES_PREFIX = /^\p{L}{1,3}$/u
const NOT_SERIES = /^(?:pc|nas|mit|und|aus|ohne|f(?:ü|ue)r|neu|top|ssd|hdd|ram|cpu|gpu|usb|ovp|ink|inkl|the|and|for|with|new)$/i
// A number may follow a series prefix ("TS 0815"), a capacity or a year may not ("EQ 16GB").
const joinable = (prev, x) => SERIES_PREFIX.test(prev) && !NOT_SERIES.test(prev) && /^\d/.test(x)
  && (!NOT_MODEL.test(x) || (/^\d{2,5}$/.test(x) && !/^(?:19|20)\d\d$/.test(x)))
function models(p, out) {
  for (const [, re] of BRANDS) {
    const m = re.exec(p.text)
    if (!m || p.blocked.some(([a, z]) => m.index >= a && m.index < z)) continue
    const rest = p.text.slice(m.index + m[0].length).trim().split(/[\s,;|/()]+/).slice(0, 3)
    const joined = rest.map((x, i) => (i > 0 && joinable(rest[i - 1], x) ? `${rest[i - 1]}-${x}` : x))
    const at = joined.findIndex((x) => MODEL_TOKEN.test(x) && !NOT_MODEL.test(x))
    const tok = joined[at]
    if (tok && !(p.cut && p.text.trimEnd().endsWith(rest[at]))) cand(out, 'model', tok.toLowerCase(), 'title', 0.6, `${m[0]} ${tok}`, { inferred: 'token after the brand' })
    return
  }
}

// ── input ───────────────────────────────────────────────────────────────────────────────────

/**
 * The text an Item carries, by source. The full description is read from `ext.description`
 * (what the migration writes) or, failing that, from the companion record a migration kept in
 * `raw`; the tile's `summary` is a snippet of it. Raw is not in the box's slim export, so on the
 * box only `ext.description` and the summary reach this.
 */
export function specInputFromItem(item) {
  const ext = item?.ext && typeof item.ext === 'object' ? item.ext : {}
  let full = typeof ext.description === 'string' && ext.description.trim() ? ext.description : null
  if (!full && item?.raw?.contentType === 'application/json' && String(item.raw.connectorVersion ?? '').startsWith(MIGRATOR_PREFIX)) {
    try {
      const r = JSON.parse(item.raw.body)
      if (typeof r?.description === 'string' && r.description.trim()) full = r.description
    } catch { /* not ours to repair */ }
  }
  const summary = String(item?.summary ?? '').trim()
  let description = full
  let kind = full ? 'full' : 'none'
  if (!full && summary) {
    description = summary
    kind = /(?:\.\.\.|…)\s*$/.test(summary) ? 'snippet' : 'full'
  }
  return {
    title: String(item?.title ?? ''),
    description: description ?? '',
    descriptionKind: kind,
    attributes: ext.attributes && typeof ext.attributes === 'object' && !Array.isArray(ext.attributes) ? ext.attributes : null,
  }
}

// ── resolution ──────────────────────────────────────────────────────────────────────────────

/** Is `a` a less specific statement of `b`? Then they agree, and `b` is the value. */
function refines(field, a, b) {
  if (field === 'line') return a.value === 'macbook' && String(b.value).startsWith('macbook-')
  if (field === 'chip') return a.inferred && a.family === b.family && !b.inferred
  if (field === 'keyboardLayout') return a.value === 'en' && (b.value === 'us' || b.value === 'uk')
  return false
}

const key = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))

function resolve(field, cands) {
  let list = cands.filter((c) => c.field === field)
  if (!list.length) return { field: null, conflict: null }
  if (field === 'damage') {
    const values = [...new Set(list.map((c) => c.value))].sort()
    const sources = [...new Set(list.map((c) => c.source))].sort((a, b) => SOURCE_RANK[b] - SOURCE_RANK[a])
    return { field: { value: values, source: sources[0], sources, confidence: Math.max(...list.map((c) => c.confidence)), match: list[0].match }, conflict: null }
  }
  list = list.filter((c) => !list.some((d) => d !== c && refines(field, c, d)))
  const byValue = new Map()
  for (const c of list) (byValue.get(key(c.value)) ?? byValue.set(key(c.value), []).get(key(c.value))).push(c)
  const pick = (group) => {
    const sorted = [...group].sort((a, b) => SOURCE_RANK[b.source] - SOURCE_RANK[a.source] || b.confidence - a.confidence)
    const best = sorted[0]
    const sources = [...new Set(sorted.map((c) => c.source))]
    const out = { value: best.value, source: best.source, confidence: Math.min(0.99, Math.round((Math.max(...group.map((c) => c.confidence)) + 0.04 * (sources.length - 1)) * 100) / 100), match: best.match }
    if (sources.length > 1) out.sources = sources
    for (const k of ['family', 'tier', 'stated', 'bound']) if (best[k] != null) out[k] = best[k]
    if (group.every((c) => c.inferred)) out.inferred = best.inferred
    return out
  }
  if (byValue.size === 1) return { field: pick(list), conflict: null }
  const values = [...byValue.values()].map((g) => ({ value: g[0].value, sources: [...new Set(g.map((c) => c.source))], match: g[0].match }))
  // The line is the item's identity, and the title is where the seller states it.
  if (field === 'line') {
    const fromTitle = list.filter((c) => c.source === 'title')
    if (fromTitle.length && new Set(fromTitle.map((c) => c.value)).size === 1) {
      return { field: pick(fromTitle), conflict: { field, values, kept: 'title' } }
    }
  }
  return { field: null, conflict: { field, values } }
}

// ── the spec ────────────────────────────────────────────────────────────────────────────────

const CHIP_SLUG = (f) => f.value.toLowerCase().replace(/\s+/g, '')
const capSlug = (gb) => (gb >= 1024 && gb % 1024 === 0 ? `${gb / 1024}tb` : `${gb}gb`)

function chipOrCpu(fields) {
  return fields.chip ?? fields.cpu ?? null
}

/** Built only from fields that were extracted; null when the identity (brand + line) is missing. */
function productKeyOf(category, fields, multiItem) {
  if (multiItem) return { productKey: null, keyFields: [] }
  const parts = []
  const used = []
  const add = (name, s) => { if (s != null) { parts.push(s); used.push(name) } }
  if (category === 'mac') {
    if (!fields.line) return { productKey: null, keyFields: [] }
    add('brand', 'apple')
    add('line', fields.line.value)
    add('screenInch', fields.screenInch ? String(fields.screenInch.value) : null)
    if (fields.chip) add('chip', CHIP_SLUG(fields.chip))
    else if (fields.cpu) { add('cpu', fields.cpu.value); add('year', fields.year ? String(fields.year.value) : null) }
  } else if (category === 'laptop') {
    if (!fields.brand) return { productKey: null, keyFields: [] }
    add('brand', fields.brand.value.toLowerCase().replace(/\s+/g, '-'))
    add('screenInch', fields.screenInch ? String(fields.screenInch.value) : null)
    add('cpu', fields.cpu?.value ?? null)
  } else if (category === 'computer') {
    if (!fields.brand) return { productKey: null, keyFields: [] }
    add('brand', fields.brand.value.toLowerCase().replace(/\s+/g, '-'))
    add('model', fields.model?.value ?? null)
    add('cpu', fields.cpu?.value ?? null)
  } else {
    return { productKey: null, keyFields: [] }
  }
  add('ramGb', fields.ramGb ? capSlug(fields.ramGb.value) : null)
  add('storageGb', fields.storageGb ? capSlug(fields.storageGb.value) : null)
  return { productKey: parts.join('-'), keyFields: used }
}

function completenessOf(category, fields) {
  const required = SCHEMAS[category].price(fields.line?.value)
  if (!required.length) return { score: null, required, missing: [] }
  const have = (f) => (f === 'chip' ? chipOrCpu(fields) != null : fields[f] != null)
  const missing = required.filter((f) => !have(f))
  return { score: Math.round(((required.length - missing.length) / required.length) * 100) / 100, required, missing }
}

function warningsOf(fields) {
  const w = []
  const chip = fields.chip?.value
  const ram = fields.ramGb?.value
  if (chip && ram && RAM_OPTIONS[chip] && !RAM_OPTIONS[chip].includes(ram)) {
    w.push({ kind: 'ram-not-offered', text: `${ram} GB was not offered with ${chip}${fields.chip.inferred ? ' (tier inferred)' : ''}` })
  }
  return w
}

/**
 * @param {{title: string, description?: string, descriptionKind?: 'full'|'snippet'|'none',
 *          attributes?: object|null, accessory?: boolean}} input
 * @returns the spec: `{ v, category, multiItem, fields, conflicts, warnings, productKey, keyFields,
 *          completeness, text }`. `fields[name]` is `{ value, source, confidence, match,
 *          sources?, inferred?, family?, tier?, stated?, bound? }`.
 */
export function extractProductSpec(input) {
  const title = clean(input?.title ?? '').replace(STATE_PREFIX, '').trimEnd()
  const descKind = input?.descriptionKind ?? (input?.description ? 'full' : 'none')
  const attributes = input?.attributes && typeof input.attributes === 'object' ? input.attributes : null
  const { category, multiItem } = detectCategory(title, { accessory: input?.accessory })
  const schema = SCHEMAS[category]
  // Only a title AT the site's limit can have been cut ("…, 1TB S"); one shorter is whole.
  const tp = prepare(title, title.length >= TITLE_LIMIT ? 'title' : false)
  const dp = descKind === 'none' ? null : prepare(input.description, descKind === 'snippet' ? 'snippet' : false)

  const cands = []
  const run = (p, source) => {
    if (!p) return
    const mac = category === 'mac'
    const devices = mac || category === 'laptop'
    const computer = category === 'computer'
    // Brand from the title only: descriptions name the SSD's, the charger's and the old phone's.
    if (source === 'title') brands(p, source, cands)
    if (source === 'title' && computer) models(p, cands)
    if (mac) { lines(p, source, cands); chips(p, source, cands); modelNumbers(p, source, cands) }
    if (devices) { cpus(p, source, cands); cores(p, source, cands); years(p, source, cands); colours(p, source, cands); layouts(p, source, cands); cycles(p, source, cands); health(p, source, cands) }
    if (computer) cpus(p, source, cands)
    if (category !== 'accessory') {
      capacities(p, source, cands, { bare: source === 'title' && (devices || computer) })
      inches(p, source, cands, { mac, field: devices ? 'screenInch' : 'sizeInch' })
      damages(p, source, cands)
    }
    conditions(p, source, cands)
  }
  run(tp, 'title')
  run(dp, 'description')
  if (attributes) {
    for (const [k, v] of Object.entries(attributes)) {
      const kk = String(k).toLowerCase()
      const vv = String(v ?? '').trim()
      if (kk === 'zustand' && CONDITION_ATTR[vv.toLowerCase()]) cand(cands, 'condition', CONDITION_ATTR[vv.toLowerCase()], 'attributes', 0.95, `${k}: ${vv}`)
      if ((kk === 'marke' || kk === 'hersteller' || kk === 'brand') && vv) cand(cands, 'brand', vv, 'attributes', 0.95, `${k}: ${vv}`)
    }
  }

  const fields = {}
  const conflicts = []
  for (const f of schema.fields) {
    const { field, conflict } = resolve(f, cands)
    if (field) fields[f] = field
    if (conflict) conflicts.push(conflict)
  }
  // Several items in one ad: a value that differs inside the listing is not the listing's.
  const { productKey, keyFields } = productKeyOf(category, fields, multiItem)
  return {
    v: SPECS_VERSION,
    category,
    multiItem,
    fields,
    conflicts,
    warnings: warningsOf(fields),
    productKey,
    keyFields,
    completeness: completenessOf(category, fields),
    text: { title: Boolean(title), description: descKind, attributes: attributes ? Object.keys(attributes).length : 0, images: 0 },
  }
}

// ── price groups ────────────────────────────────────────────────────────────────────────────

const SPLIT_PART = {
  line: (f) => (f.line ? { k: f.line.value, l: LINE_LABELS[f.line.value] } : null),
  brand: (f) => (f.brand ? { k: f.brand.value.toLowerCase().replace(/\s+/g, '-'), l: f.brand.value } : null),
  chip: (f) => (f.chip ? { k: CHIP_SLUG(f.chip), l: f.chip.value } : f.cpu ? { k: f.cpu.value, l: f.cpu.value } : null),
  cpu: (f) => (f.cpu ? { k: f.cpu.value, l: f.cpu.value } : null),
  ramGb: (f) => (f.ramGb ? { k: `${f.ramGb.value}gb`, l: `${f.ramGb.value} GB` } : null),
}
const SPLIT_UNKNOWN = { line: 'line-x', brand: 'brand-x', chip: 'chip-x', cpu: 'cpu-x', ramGb: 'ram-x' }
const SPLIT_UNKNOWN_LABEL = { line: 'Modell ?', brand: 'Marke ?', chip: 'Chip ?', cpu: 'CPU ?', ramGb: 'RAM ?' }

/**
 * Which price group within a product family an ad belongs to: `{ key, label, values }` from the
 * schema's `split` fields, or null when no MATERIAL one is known (or the ad lists several items).
 * Line and brand name the product; they say nothing about which configuration it is, so an ad
 * that states only them has no split key. A missing field is part of the key ("ram-x"), never
 * guessed from the others, and makes the key partial: the market keeps such an ad in its family.
 */
const IDENTITY = new Set(['line', 'brand'])
export function specSplitKey(spec) {
  const split = SCHEMAS[spec?.category]?.split ?? []
  if (!split.length || spec.multiItem) return null
  const parts = split.map((f) => [f, SPLIT_PART[f](spec.fields)])
  if (!parts.some(([f, x]) => x && !IDENTITY.has(f))) return null
  const labels = parts.map(([f, x]) => x?.l ?? SPLIT_UNKNOWN_LABEL[f])
  return {
    key: parts.map(([f, x]) => x?.k ?? SPLIT_UNKNOWN[f]).join('-'),
    label: labels.join(' · '),
    labels,
    partial: parts.some(([, x]) => !x),
    values: Object.fromEntries(parts.filter(([, x]) => x).map(([f]) => [f, f === 'chip' ? (spec.fields.chip ?? spec.fields.cpu).value : spec.fields[f].value])),
  }
}

/** The spec as the market sidecar carries it: everything but the empty parts. */
export function compactSpec(spec) {
  const out = { v: spec.v, category: spec.category }
  if (spec.multiItem) out.multiItem = true
  out.fields = spec.fields
  if (spec.conflicts.length) out.conflicts = spec.conflicts
  if (spec.warnings.length) out.warnings = spec.warnings
  out.productKey = spec.productKey
  if (spec.completeness.score != null) out.completeness = { score: spec.completeness.score, missing: spec.completeness.missing }
  out.text = spec.text
  return out
}
