/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Text, for relating items by what they say.
 *
 * A port of openbrowsertabs' TextSimilarity (core/.../TextSimilarity.kt): Unicode letter/digit
 * tokens of three or more characters, its 88-word German+English stoplist, TF-IDF with the
 * smoothed IDF `ln((n+1)/(df+1)) + 1`, L2-normalised, cosine. Two deliberate additions, both
 * because this corpus mixes languages and sources where openbrowsertabs' was one person's tabs:
 *
 *   - umlauts are folded (ä→ae, ö→oe, ü→ue, ß→ss), so "Zubehör" and "Zubehoer" are one term;
 *   - all-digit tokens are dropped: "2026" in two titles says nothing about either.
 *
 * And one rule from openbrowsertabs' own vision: a description repeated verbatim across two or
 * more items (a site's boilerplate) is excluded, so a shared footer never relates anything.
 */

/** openbrowsertabs' STOPWORDS, verbatim (TextSimilarity.kt). */
export const STOPWORDS = new Set([
  'der', 'die', 'das', 'und', 'oder', 'ein', 'eine', 'einen', 'einem', 'mit', 'für', 'von', 'auf',
  'ist', 'sind', 'wird', 'werden', 'nicht', 'auch', 'als', 'bei', 'sich', 'den', 'dem', 'des',
  'aus', 'nach', 'über', 'wie', 'was', 'wir', 'ich', 'sie', 'aber', 'noch', 'schon',
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'are', 'was', 'were', 'will',
  'can', 'you', 'your', 'its', 'our', 'not', 'but', 'all', 'how', 'why', 'what', 'when', 'more',
  'most', 'into', 'than', 'then', 'them', 'they', 'there', 'here', 'about',
  'www', 'http', 'https', 'com', 'org',
])

const FOLDED_STOPWORDS = new Set([...STOPWORDS].map(foldTerm))

/**
 * Words that end in "s" and are not plurals, for termKey(). Above WEAK_TERMS, which is built
 * through termKey() when the module loads. "news" cut to "new" became a weak word, so news items
 * lost the word that says what they are.
 */
const SINGULAR_S = new Set(['news'])

/**
 * Words that are not a subject, for RELATING items — on top of STOPWORDS, which stays
 * openbrowsertabs' verbatim list for parity. The first real collection (WORKLOG 2026-11-02)
 * joined a pegboard ad to AI news through "zeigt", a lamp to an agents tutorial through
 * "managed", and sampled edges through "talks", "month", "made", "line": verbs, time words and
 * generic nouns say how something is told, not what it is about. Folded and singular (termKey).
 * A short list of the words that actually turned up and their close forms — not a dictionary.
 */
export const WEAK_TERMS = new Set([
  // German verbs and their headline forms
  'zeigt', 'zeigen', 'zeige', 'gezeigt', 'macht', 'machen', 'mache', 'gemacht', 'gibt', 'geben', 'geht', 'gehen', 'kommt', 'kommen',
  'sagt', 'sagen', 'erklaert', 'erklaeren', 'baut', 'bauen', 'testet', 'testen', 'findet', 'finden', 'bringt', 'nutzt', 'nutzen',
  'kann', 'koennen', 'muss', 'muessen', 'soll', 'sollte', 'will', 'wollen', 'habe', 'hat', 'haben', 'hatte', 'bin', 'war', 'wurde', 'wurden',
  'verkaufe', 'verkaufen', 'biete', 'bieten', 'suche', 'passt', 'passend',
  // German function and filler words
  'nur', 'hier', 'zum', 'zur', 'beim', 'vom', 'ins', 'ueber', 'unter', 'ohne', 'gegen', 'durch', 'bis', 'dann', 'wenn', 'weil', 'dass',
  'jetzt', 'heute', 'mal', 'einfach', 'ganz', 'sehr', 'viel', 'viele', 'mehr', 'alle','wieder', 'immer', 'man', 'uns', 'euch',
  'dies', 'diese', 'dieser', 'dieses', 'diesem', 'diesen', 'mein', 'meine', 'meinen', 'meiner', 'dein', 'deine', 'ihr', 'ihre', 'unser', 'unsere',
  'neu', 'neue', 'neuen', 'neuer', 'neues', 'gut', 'gute', 'guter', 'gutes', 'top', 'zustand', 'zwei', 'drei', 'vier', 'fuenf', 'etwa',
  // English verbs
  'show', 'shows', 'showing', 'shown', 'manage', 'managed', 'managing', 'make', 'made', 'making', 'talk', 'talking', 'get', 'got',
  'getting', 'use', 'used', 'using', 'take', 'took', 'need', 'want', 'look', 'see', 'try', 'tried', 'find', 'found', 'keep', 'know',
  'think', 'go', 'going', 'come', 'give', 'let', 'say', 'said', 'tell', 'explain', 'explained', 'build', 'built', 'fit', 'work', 'worked',
  'possible', 'available', 'finally',
  // English function, filler and time words
  'just', 'like', 'really', 'very', 'much', 'many', 'some', 'other', 'also', 'only', 'now', 'out', 'off', 'over', 'every', 'each',
  'any', 'after', 'before', 'without', 'within', 'through', 'which', 'who', 'one', 'two', 'three', 'four', 'five', 'first', 'last',
  'way', 'thing', 'part', 'line', 'lot', 'month', 'week', 'year', 'day', 'time', 'today', 'ever', 'still', 'even', 'well', 'back',
  'new', 'best', 'good', 'great', 'big', 'small', 'little', 'long', 'quick', 'easy', 'simple', 'perfect', 'ultimate', 'cool', 'nice',
  'free', 'full', 'real', 'own', 'better', 'condition',
  // Second pass on the real collection (verification sample): "wirklich" and "Welt" joined a
  // toy review to an aircraft video and a VR room to a family history; "world" was the second
  // word of a bridge between two drone titles that are superlatives of different things; "right",
  // "unique", "start" and the German "Typ" (a plug type) each carried an edge or a bridge alone.
  'wirklich', 'welt', 'world', 'right', 'unique', 'start', 'typ',
  // Version words: "1st Gen" joined a games console to an earbud case, both first generation.
  'gen', 'generation', 'version', 'edition', 'step',
  // Themes on the real collection (WORKLOG 2026-11-04): how an ad says what state the thing is in
  // or how it changes hands. "OVP" pulled a trading-card booster into a computer theme through
  // twenty computer ads that are also boxed; "mit Etikett" named a theme of caps; "defekt" joined a
  // broken cassette recorder to a broken laptop; "goodbye" put a chip video into an agents theme.
  'ovp', 'originalverpackung', 'etikett', 'unbenutzt', 'ungetragen', 'neuwertig', 'neuwertiger', 'gebraucht', 'benutzt', 'kaum',
  'defekt', 'inkl', 'inklusive', 'versand', 'abholung', 'abzugeben', 'sealed', 'unused', 'boxed', 'goodbye',
  // Open tabs in a shopping week (graph 1.5.3): how a page SELLS, not what it sells. "Black
  // Friday" in the titles of a camera deal, a filament bundle and a rucksack made one theme of
  // them; every deal portal's title says "Deal", "Angebot", "Bestpreis" or "statt".
  'black', 'friday', 'cyber', 'monday', 'singles', 'deal', 'angebot', 'aktion', 'sale', 'rabatt', 'gutschein', 'coupon',
  'bestpreis', 'tiefstpreis', 'tiefpreis', 'preis', 'statt', 'sparen', 'schnaeppchen', 'preisfehler', 'versandkostenfrei',
  'guenstig', 'guenstiger', 'reduziert', 'eur', 'euro', 'cheap', 'discount', 'offer', 'price', 'lowest',
].map((t) => termKey(t)))

/** Ordinals ("1st", "2nd", "3rd", "4th"; German "2te", "3ter") say which one, never what. */
const ORDINAL = /^\p{N}+(st|nd|rd|th|te|ter|tes|ten)$/u

/** A relate term that is not a subject: WEAK_TERMS or an ordinal. */
export function isWeakTerm(t) {
  return WEAK_TERMS.has(t) || ORDINAL.test(t)
}

/**
 * A measure or model number: a term that starts with a digit and has at most three letters —
 * "512gb", "20x30", "12cm", "5nm", "1tb". tokenize() already drops all-digit tokens; these
 * survive it, and on the real collection sizes and capacities became concepts. Two laptops with
 * "512gb" share a size, not a subject: a measure is never a concept or a theme word and never relates two items on its own, though it still adds to a text score
 * that other words carry. "mp3", "e27" and "usb4" start with a letter and are names.
 */
export function isMeasureTerm(t) {
  return /^\p{N}/u.test(t) && (String(t).match(/\p{L}/gu)?.length ?? 0) <= 3 && !NOT_MEASURES.has(t)
}

/**
 * Digit-first names that the measure rule would otherwise take for a size: a video format, a
 * mobile standard, a handheld console. They say what a thing is, not how big it is.
 */
const NOT_MEASURES = new Set(['4k', '8k', '5k', '2k', '3g', '4g', '5g', '3ds', '2ds'])

/**
 * Words that say what FORM a thing comes in — a film, an official video, a trailer, a review —
 * not what it is about. Across sources they are no subject: a documentary and a prop box from a
 * film share "film", and on the owner's collection all 28 cross-source connections that rested on
 * such a word were wrong but one (graph 1.4). Within one source they stay ordinary words.
 * Relate keys (termKey).
 */
export const MEDIUM_TERMS = new Set(['film', 'documentary', 'official', 'video', 'trailer', 'episode', 'full', 'review',
  'tutorial', 'short'].map((t) => termKey(t)))

/**
 * Words that say WHICH model of a line a thing is — "Pro", "Max", "Mini", "Air" — and are written
 * like names. Beside the line's name they help ("Mic Mini"); alone they join a laptop to a phone
 * ("M2 Max" and "Pro Max"), and "Air" a laptop to an air filter (graph 1.5, owner's collection).
 * Never one word's worth of connection on their own. Relate keys (termKey).
 *
 * In a PHRASE both titles write the same way ("Feeder Lite" in both) a tier word does count, as
 * the second word of a product's name (graph 1.5.1): on the owner's collection every pair between
 * ads for a printer's "Lite" feeder unit and models made for it was lost while the tier word was
 * dropped there too, because the unit's own name is an acronym nobody writes as a name.
 */
export const TIER_TERMS = new Set(['pro', 'max', 'mini', 'plus', 'ultra', 'lite', 'air'].map((t) => termKey(t)))

/**
 * The key a word is RELATED by: folded, and an English/German plural "s" taken off, so a hotend
 * rack and an ad for hotends, or a flower pot and a video about flower pots, share their word.
 * Deliberately crude — one rule, no dictionary — and kept out of tokenize(), which is the
 * openbrowsertabs parity port. "-ss", "-us", "-is", "-os" are not plurals (glass, lotus, chassis).
 */
export function termKey(t) {
  const f = foldTerm(t)
  return f.length >= 4 && f.endsWith('s') && !/(ss|us|is|os)$/.test(f) && !SINGULAR_S.has(f) ? f.slice(0, -1) : f
}

/** tokenize(), then termKey(), without weak terms: the terms the graph relates items by. */
export function relateTokens(text) {
  return tokenize(text).map(termKey).filter((t) => !isWeakTerm(t))
}

/**
 * German letters first, the way German writes them without umlauts (ä→ae, ö→oe, ü→ue, ß→ss);
 * then every other accent dropped (å→a, é→e, ø stays), so one product name spelt with and without
 * its accent is one word. On the owner's collection a pegboard system's name was two terms, with
 * and without its Nordic ring, and 18 cross-source connections depended on which spelling won.
 */
export function foldTerm(t) {
  const s = String(t).replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  // ASCII needs no decomposition; most words are, and this runs on every token.
  return /^[\x00-\x7f]*$/.test(s) ? s : s.normalize('NFKD').replace(/\p{M}/gu, '')
}

/** Lowercase, split on anything that is not a letter or digit, keep ≥3 chars, drop stopwords. */
export function tokenize(text) {
  const out = []
  for (const raw of String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue
    if (/^\p{N}+$/u.test(raw)) continue
    const t = foldTerm(raw)
    if (FOLDED_STOPWORDS.has(t)) continue
    out.push(t)
  }
  return out
}

/**
 * The text an item is related by: what it is called, what it says, what it is tagged. FACETS
 * ONLY — never `ext`, which is connector-private and replaced wholesale between acquisition
 * paths, and never `user`, which is the human's and is used as assertion, not text.
 *
 * Category and creator are deliberately NOT text. Each has its own edge type (shares_topic,
 * same_creator); in the text too, "same channel" turned up a second time as "similar text" —
 * one fact counted twice, which is the single-score mistake typed edges exist to avoid.
 */
export function textOf(item, { boilerplate = new Set() } = {}) {
  // boilerplateOf() keys on the trimmed summary, so look it up trimmed too: a footer with a
  // trailing newline is still the same footer.
  const trimmed = typeof item.summary === 'string' ? item.summary.trim() : ''
  const summary = boilerplate.has(trimmed) ? '' : (item.summary ?? '')
  return [
    item.title, item.title,              // the title says the most, so it counts twice
    summary,
    ...(item.tags ?? []),
  ].filter((s) => typeof s === 'string' && s).join(' ')
}

/**
 * Terms that are a SOURCE's boilerplate: present in more than `fraction` of one source's items
 * (with at least `minItems` of them). A site suffix on every title, a seller's template word,
 * "Synthetik" on every fixture ad — they relate a source to itself and nothing else.
 *
 * @returns {Map<string, Set<string>>} source → terms to ignore for that source's items
 */
export function sourceBoilerplateTerms(items, { fraction = 0.5, minItems = 5 } = {}) {
  const bySource = new Map()
  for (const it of items) {
    if (!bySource.has(it.source)) bySource.set(it.source, [])
    bySource.get(it.source).push(new Set(tokenize(textOf(it))))
  }
  const out = new Map()
  for (const [source, docs] of bySource) {
    if (docs.length < minItems) continue
    const df = new Map()
    for (const d of docs) for (const t of d) df.set(t, (df.get(t) ?? 0) + 1)
    out.set(source, new Set([...df].filter(([, n]) => n / docs.length > fraction).map(([t]) => t)))
  }
  return out
}

/**
 * Terms that are a CREATOR's boilerplate: in the descriptions of more than `fraction` of one
 * creator's items (with at least `minItems` of them). On the real collection a designer's
 * licence and membership footer, worded a little differently each time so boilerplateOf() did
 * not catch it, made unrelated models of that designer "similar text" — the authorship that
 * same_creator already states, said again as content.
 *
 * Descriptions only, and the caller keeps a term the item's title or tags carry: a designer who
 * makes only lamps has "lamp" in every model, and that is what the models are.
 *
 * @param {(item) => string|null} creatorOf  the creator key, or null for an item without one
 * @returns {Map<string, Set<string>>} creator → relate terms (termKey) to drop from descriptions
 */
export function creatorBoilerplateTerms(items, creatorOf, { fraction = 0.5, minItems = 3 } = {}) {
  const byCreator = new Map()
  for (const it of items) {
    const c = creatorOf(it)
    if (!c || typeof it.summary !== 'string') continue
    if (!byCreator.has(c)) byCreator.set(c, [])
    byCreator.get(c).push(new Set(relateTokens(it.summary)))
  }
  const out = new Map()
  for (const [c, docs] of byCreator) {
    if (docs.length < minItems) continue
    const df = new Map()
    for (const d of docs) for (const t of d) df.set(t, (df.get(t) ?? 0) + 1)
    const terms = new Set([...df].filter(([, n]) => n / docs.length > fraction).map(([t]) => t))
    if (terms.size) out.set(c, terms)
  }
  return out
}

/** Summaries that appear on 2+ items verbatim: a site's boilerplate, not content. */
export function boilerplateOf(items) {
  const seen = new Map()
  for (const it of items) {
    const s = typeof it.summary === 'string' ? it.summary.trim() : ''
    if (s.length < 20) continue
    seen.set(s, (seen.get(s) ?? 0) + 1)
  }
  return new Set([...seen].filter(([, n]) => n >= 2).map(([s]) => s))
}

/**
 * TF-IDF vectors for a corpus. `docs` is [{id, text}]. Returns {vectors: Map<id, Map<term, w>>,
 * df: Map<term, n>, n}. Vectors are L2-normalised; an item with no usable tokens gets an empty
 * map and relates to nothing — empty beats fabricated.
 */
export function tfidf(docs, { tokenizer = tokenize } = {}) {
  const tokens = docs.map((d) => (d.ignore ? tokenizer(d.text).filter((t) => !d.ignore.has(t)) : tokenizer(d.text)))
  const n = docs.length
  const df = new Map()
  for (const toks of tokens) for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1)
  const vectors = new Map()
  docs.forEach((d, i) => {
    const tf = new Map()
    for (const t of tokens[i]) tf.set(t, (tf.get(t) ?? 0) + 1)
    const v = new Map()
    let norm = 0
    for (const [t, c] of tf) {
      const w = c * (Math.log((n + 1) / (df.get(t) + 1)) + 1)
      v.set(t, w)
      norm += w * w
    }
    norm = Math.sqrt(norm)
    if (norm > 0) for (const [t, w] of v) v.set(t, w / norm)
    vectors.set(d.id, v)
  })
  return { vectors, df, n }
}

export function cosine(a, b) {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a]
  let s = 0
  for (const [t, w] of small) {
    const x = big.get(t)
    if (x !== undefined) s += w * x
  }
  return s
}

/**
 * The terms two vectors share, by contribution to their cosine, largest first. `keep` limits them
 * to the terms a score was actually made of, so an explanation never names a word the score left out.
 */
export function sharedTerms(a, b, max = 5, keep = null) {
  const out = []
  for (const [t, w] of a) {
    const x = b.get(t)
    if (x !== undefined && (!keep || keep(t))) out.push([t, w * x])
  }
  return out.sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1)).slice(0, max).map(([t]) => t)
}

/**
 * openbrowsertabs' `topRelated`, for parity: [] for a corpus under 2, a missing target or a
 * target with no tokens; otherwise the top `k` other docs by cosine at or above `minScore`.
 */
export function topRelated(docs, targetId, { k = 3, minScore = 0.08 } = {}) {
  if (docs.length < 2) return []
  const { vectors } = tfidf(docs)
  const target = vectors.get(targetId)
  if (!target || target.size === 0) return []
  const out = []
  for (const d of docs) {
    if (d.id === targetId) continue
    const s = cosine(target, vectors.get(d.id))
    if (s >= minScore) out.push({ id: d.id, score: s })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, k)
}

/**
 * A model or product name: letters AND digits that are not a measure — "k90", "z50", "v8x",
 * "vexo360". Names a thing, never a word used in passing (isMeasureTerm keeps sizes out).
 */
export function isModelTerm(t) {
  return /\p{N}/u.test(t) && /\p{L}/u.test(t) && !isMeasureTerm(t) && !ORDINAL.test(t)
}

/**
 * A name a title writes in two pieces — a word and a number, "Vexa 360" — where another item of the
 * collection writes it as one ("Vexa360"), gains that one word, for relating only. On
 * the owner's collection a camera ad wrote its brand split in the title and joined in the
 * description, and lost its pair with an adapter named by the joined brand (graph 1.5.1). Only a
 * spelling the collection already uses joined is made: "Sub 250" stays two words unless something
 * is called "sub250". Titles only; the item itself is never changed (a shallow copy where needed).
 *
 * The joined spellings come from titles and summaries, NOT tags: a holder tagged with next
 * year's phone models taught the collection "phone18", which turned a film credited "Shot on
 * Phone 18" into a product match (graph 1.5.2). Tags are where uploaders spam future models.
 *
 * @returns {object[]} the items, with such titles joined
 */
export function joinSplitNames(items) {
  const joined = new Set()
  for (const it of items) {
    for (const t of tokenize([it.title ?? '', typeof it.summary === 'string' ? it.summary : ''].join(' '))) {
      if (/\p{L}/u.test(t) && /\p{N}/u.test(t)) joined.add(t)
    }
  }
  if (!joined.size) return items
  const SPLIT = /(?<![\p{L}\p{N}])(\p{L}{3,})[ -](\p{N}{2,4})(?![\p{L}\p{N}])/gu
  return items.map((it) => {
    if (typeof it.title !== 'string' || !SPLIT.test(it.title)) return it
    SPLIT.lastIndex = 0
    // The word stays as well: "iPhone 18" still shares "iphone" with every other iPhone item.
    const title = it.title.replace(SPLIT, (m, w, d) => (joined.has(foldTerm(`${w}${d}`.toLowerCase())) ? `${w}${d} ${w}` : m))
    return title === it.title ? it : { ...it, title }
  })
}

/**
 * A title's adjacent word pairs, by relate key ("lite feeder" → "feeder lite" is another pair).
 * Every word counts here, short ones too: a phrase is read as written.
 */
export function titleBigrams(title) {
  const ws = String(title ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(termKey)
  const out = new Set()
  for (let i = 1; i < ws.length; i += 1) out.add(`${ws[i - 1]} ${ws[i]}`)
  return out
}

/**
 * German function words. A segment that has one is German, and German capitalises every noun, so
 * its capitals say nothing about which words are names.
 */
const GERMAN_MARKERS = new Set(['der', 'die', 'das', 'und', 'mit', 'fuer', 'ist', 'ein', 'eine', 'nicht', 'auch', 'auf', 'aus',
  'bei', 'den', 'dem', 'des', 'zum', 'zur', 'von', 'wird', 'sind', 'oder', 'sich', 'wie', 'nach', 'noch'])
const SEGMENT = /[.!?\n\r|•·:;()[\]{}]+|\s[-–—]\s/

/**
 * How each relate term is WRITTEN where capitals carry information: in a sentence or title that is
 * mostly lower case and not German, a word written Capitalised or camelCase ("Quillo", "VexoCam",
 * "eWidget") anywhere but first is used as a name; written lower case it is an ordinary word. Title
 * Case, ALL CAPS and German segments say nothing, and an all-caps word (DIY, USB, NAS) is an
 * acronym by convention whether it names a brand or not — none of them count.
 *
 * On the owner's collection (graph 1.5) the wrong cross-source links were common nouns in two
 * senses — phone, star, fly, case, house — written lower case in hundreds of descriptions, and the
 * right ones brand and product names written capitalised there; YouTube titles alone had no such
 * evidence. Tags are not read: they are lower case by habit.
 *
 * @returns {Map<string, {cap: number, low: number}>} relate key → informative occurrences
 */
export function nameEvidence(items) {
  const out = new Map()
  for (const it of items) {
    const segs = [it.title ?? '', ...(typeof it.summary === 'string' ? it.summary.split(SEGMENT) : [])]
    for (const seg of segs) {
      const words = String(seg).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && /\p{L}/u.test(w))
      if (words.length < 3) continue
      const rest = words.slice(1)
      if (rest.filter((w) => /^\p{Lu}/u.test(w)).length * 2 >= rest.length) continue
      // In German a capital says nothing, but lower case still says "not a name": "grau" is a
      // colour there and a brand in an English sentence.
      const german = words.some((w) => GERMAN_MARKERS.has(foldTerm(w.toLowerCase())))
      for (const w of rest) {
        if (!/\p{Ll}/u.test(w)) continue   // ALL CAPS: an acronym, no evidence
        const capital = /^\p{Lu}/u.test(w) || /\p{Ll}\p{Lu}/u.test(w)
        if (german && capital) continue
        const k = termKey(w.toLowerCase())
        if (!out.has(k)) out.set(k, { cap: 0, low: 0 })
        if (capital) out.get(k).cap += 1
        else out.get(k).low += 1
      }
    }
  }
  return out
}

/**
 * The camelCase spellings an item uses for each relate term: "MiRa" (a radio standard) and "MiRA"
 * (a fine-tuning method) are one term to tokenize() and two things to anyone who reads them. Two
 * items that both write a term camelCase, in different spellings, do not share it.
 *
 * @returns {Map<string, Set<string>>} relate key → camelCase spellings in this item
 */
export function camelForms(item) {
  const out = new Map()
  const text = [item.title ?? '', typeof item.summary === 'string' ? item.summary : '', ...(item.tags ?? [])].join(' ')
  for (const w of text.split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 3 || !/\p{Ll}\p{Lu}/u.test(w)) continue
    const k = termKey(w.toLowerCase())
    if (!out.has(k)) out.set(k, new Set())
    out.get(k).add(w.replace(/s$/, ''))   // "MiRAs" is still "MiRA"
  }
  return out
}

/** The strongest `max` terms of a vector — an item's concepts. Ties broken alphabetically. */
export function topTerms(vector, max = 5) {
  return [...vector].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, max).map(([t]) => t)
}
