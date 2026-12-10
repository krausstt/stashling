/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hand-labelled pairs over the synthetic cross-source corpus (corpus.js): what a person would say
 * belongs together, and — just as important — what must NOT be suggested together.
 *
 * Pairs are given by selector (source + title pattern), not by id, because openbrowsertabs ids
 * are URL hashes nobody can read. Adding a pair is how a "this suggestion was wrong" report turns
 * into a regression test: docs/SDLC.md, "When the graph is wrong".
 */

export const GOLDEN = [
  // The same thing, reached from two sources.
  { a: ['kleinanzeigen', /^Synthetik Drucker X Pro mit/], b: ['openbrowsertabs', /^Synthetik Drucker X Pro$/], related: true, why: 'same ad, shared from the phone' },
  { a: ['makerworld', /^Hex Bit Caddy$/], b: ['openbrowsertabs', /^Hex Bit Caddy \|/], related: true, why: 'same model, German-locale link' },
  { a: ['youtube', /^Bench Vise From Scratch$/], b: ['openbrowsertabs', /^Bench Vise From Scratch$/], related: true, why: 'same video, youtu.be share' },
  // The same subject, across sources.
  { a: ['youtube', /^Filament Drying, Tested$/], b: ['openbrowsertabs', /^How to dry filament properly/], related: true, why: 'a test video and a guide on one subject' },
  // (A filament clip and the same drying guide: GIVEN_UP below since graph 1.5.)
  { a: ['openbrowsertabs', /^synthorg\/klipper-macros/], b: ['openbrowsertabs', /^synthorg\/voron-mods$/], related: true, why: 'same printer ecosystem, same organisation' },
  { a: ['openbrowsertabs', /^synthlab\/whisper-tiny-de$/], b: ['openbrowsertabs', /^Speech recognition moves on-device$/], related: true, why: 'a speech model and news about speech models' },
  // Must never be suggested together.
  { a: ['openbrowsertabs', /^Saftiger Schokoladenkuchen$/], b: ['makerworld', /^Hex Bit Caddy$/], related: false, why: 'a cake recipe is not a tool holder' },
  { a: ['openbrowsertabs', /^Saftiger Schokoladenkuchen$/], b: ['kleinanzeigen', /^Synthetik Drucker X Pro mit/], related: false, why: 'a cake recipe is not a printer' },
  { a: ['openbrowsertabs', /^synthlab\/whisper-tiny-de$/], b: ['openbrowsertabs', /^synthorg\/klipper-macros/], related: false, why: 'speech recognition is not printer firmware' },
  { a: ['kleinanzeigen', /^Synthetik Konsole 5$/], b: ['makerworld', /^Hex Bit Caddy$/], related: false, why: 'a games console is not a tool holder' },
  { a: ['youtube', /^The Long Format Interview$/], b: ['openbrowsertabs', /^How to dry filament properly/], related: false, why: 'an interview is not a drying guide' },
  // The shapes the owner judged on the real collection (judged.js; WORKLOG 2026-11-02).
  { a: ['kleinanzeigen', /^Werkzeug Lochplatte/], b: ['youtube', /^Laborchefin zeigt/], related: false, why: 'a pegboard ad and AI news share only the verb "zeigt"' },
  { a: ['makerworld', /^Spiral Pendant Shade$/], b: ['youtube', /^Managed Agent Runtimes/], related: false, why: 'a lamp and an agents tutorial share only "managed"' },
  { a: ['kleinanzeigen', /^Actioncam SX-4/], b: ['makerworld', /^Dumper Truck Rear Bed$/], related: false, why: '"pickup" is collection in one and a truck in the other' },
  { a: ['makerworld', /^Twisted Ribbon Vase$/], b: ['makerworld', /^Cable Clip Mini$/], related: false, why: 'two designers\' licence footers are not a topic' },
  // (The grinder and the recycling video: GIVEN_UP below since graph 1.5.)
  { a: ['kleinanzeigen', /^Synthbot Q2 Hotends/], b: ['makerworld', /^Synthbot Q2 Hotend Rack/], related: true, why: 'hotends for a printer and a rack for that printer\'s hotends' },
  { a: ['makerworld', /^Quick Flower Pot$/], b: ['youtube', /^Printing Flower Pots/], related: true, why: 'a flower pot and a video about printing flower pots' },
  // Graph 1.4 (judged.js (8)–(11); WORKLOG 2026-11-06).
  { a: ['makerworld', /^Moonhowl Party Game Box/], b: ['youtube', /^SIMPLICITY: Official Synthflix/], related: false, why: 'a service name and "film" in where-it-comes-from parentheses are not a subject' },
  { a: ['makerworld', /^Project Box for Breadboards$/], b: ['youtube', /^Project Nightfall/], related: false, why: '"project" is a word people use in passing, not what either is' },
  { a: ['makerworld', /^Skårvik Pegboard Shelf$/], b: ['kleinanzeigen', /^Skarvik Lochwand/], related: true, why: 'one product, with and without its Nordic letter' },
  { a: ['kleinanzeigen', /^Synthrode Mic Mini Funkmikrofon/], b: ['makerworld', /^Synthrode Mic Mini 2 Magnetic Cover$/], related: true, why: 'an ad for a microphone and a cover for that very microphone' },
  // Graph 1.5 (judged.js, third round; WORKLOG 2026-11-06): one common word, two senses.
  { a: ['kleinanzeigen', /^Nimbus Kleindrohne Fly/], b: ['makerworld', /^Trout Fly Wallet$/], related: false, why: '"fly": a drone\'s flying kit and fishing flies' },
  { a: ['makerworld', /^Pixel Star Badge$/], b: ['youtube', /^How a Star Collapses$/], related: false, why: '"star": a game badge and a sun' },
  { a: ['makerworld', /^Sensor Case Slim$/], b: ['youtube', /^Plywood PC Case Build$/], related: false, why: '"case": an enclosure and a computer case' },
  { a: ['kleinanzeigen', /^Laufrad rot/], b: ['youtube', /^Why Long Prompts Rot$/], related: false, why: '"rot": a German colour and decay' },
  { a: ['makerworld', /^MiRa Node Shell$/], b: ['youtube', /^Train a MiRA/], related: false, why: '"MiRa" is a radio, "MiRA" a fine-tuning method' },
  { a: ['youtube', /^Synthcorp Solved/], b: ['youtube', /^Gamecorp Solved/], related: false, why: 'a headline verb is not a subject' },
  { a: ['youtube', /^I Solved My Cable Mess$/], b: ['youtube', /^Who Solved the Moon Clock$/], related: false, why: 'a headline verb is not a subject' },
  { a: ['kleinanzeigen', /^Vexo K90 Actioncam/], b: ['makerworld', /^K90 Lens Guard$/], related: true, why: 'one model number: a camera and a guard for it' },
  { a: ['kleinanzeigen', /^Garden Hose Trommel/], b: ['makerworld', /^Garden Hose Guide Peg$/], related: true, why: 'two everyday words both name, side by side: a phrase is evidence (the owner\'s verdicts)' },
  { a: ['kleinanzeigen', /^Quillo Fahrradcomputer/], b: ['makerworld', /^Quillo Handlebar Mount$/], related: true, why: 'one brand name: a bike computer and a mount for it' },
  // Graph 1.5.1 (judged.js (21)–(23)): headline clichés, a tier word in a product's name, a name
  // written split.
  { a: ['youtube', /^A Billion Dollar Bet on/], b: ['youtube', /^Why a Billion Dollar Bridge/], related: false, why: 'a money cliché in two headlines is not a subject' },
  { a: ['youtube', /^This Tiny Kelp Farm Changes/], b: ['youtube', /^Why Cheap Paint Changes/], related: false, why: 'a promise in two headlines is not a subject' },
  { a: ['youtube', /^Synthdot Engine Beginner/], b: ['youtube', /^Synthcad Beginner Tutorial/], related: false, why: 'beginner tutorials for two unrelated tools' },
  { a: ['youtube', /^Voxel Splatting Explained$/], b: ['youtube', /^Voxel Splatting at Scale$/], related: true, why: 'a phrase no prose uses as everyday words is a technique: one subject' },
  { a: ['kleinanzeigen', /^Synthbot Q1 mit QMS Lite/], b: ['makerworld', /^QMS Lite Spool Stand$/], related: true, why: 'a feeder unit and a stand for it: "Lite" is part of the name both write' },
  { a: ['kleinanzeigen', /^Vexa 360 X4 Kamera/], b: ['makerworld', /^Tripod Adapter for vexa360/], related: true, why: 'one camera name, written split in the ad and as one word in the model' },
]

/**
 * Pairs a person judged right that rest on ONE common word with no second word in common, which
 * graph 1.5 gives up on purpose: a word like that is as often two senses as one subject (see the
 * negatives above), and on the owner's collection the rule that drops them removed far more wrong
 * pairs than right ones (WORKLOG 2026-11-06). Scored and reported apart, so the loss stays visible
 * and a later version that finds them again without the wrong ones shows it.
 */
export const GIVEN_UP = [
  { a: ['makerworld', /^Filament Clip$/], b: ['openbrowsertabs', /^How to dry filament properly/], related: true, why: 'a title-only part and a guide, one word "filament"' },
  { a: ['makerworld', /^Purge Waste Grinder$/], b: ['youtube', /^Recycle Old Boxes/], related: true, why: 'a tag and a headline, one word "recycle"' },
]

/**
 * Headline clichés that must never be a theme: a coherent community whose theme words are all
 * among one entry's `words` (relate keys) is a headline habit, not a subject (judged.js, third
 * round and graph 1.5.1). One headline verb, and phrases of everyday words over unrelated videos.
 */
export const NOT_THEMES = [
  { words: ['solved'], why: 'five channels\' headlines share the verb, nothing else' },
  { words: ['billion', 'dollar'], why: 'three channels\' headlines share a money cliché: batteries, a bridge, chess' },
  { words: ['change', 'everything'], why: 'two headlines share a promise: kelp and paint' },
  { words: ['beginner', 'tutorial'], why: 'three beginner tutorials for three unrelated tools' },
]

/** Share of NOT_THEMES that no coherent community (of two or more) is made of (1 = none). */
export function themeScore(comms, list = NOT_THEMES) {
  const bad = list.filter(({ words }) => comms.some((c) => c.coherent !== false && c.size >= 2 && c.terms?.length
    && c.terms.every((t) => words.includes(t))))
  return { free: list.length ? Math.round((1 - bad.length / list.length) * 1e4) / 1e4 : null, themes: bad.map((x) => x.words.join(' ')) }
}

/**
 * Resolve selectors against a corpus. Throws when a selector matches nothing or several, and on a
 * pair of the wrong shape: without `related: true|false`, evaluate() would score it as a negative.
 */
export function resolveGolden(items, pairs = GOLDEN) {
  for (const p of pairs) {
    for (const side of [p.a, p.b]) {
      if (!Array.isArray(side) || typeof side[0] !== 'string' || !(side[1] instanceof RegExp)) {
        throw new TypeError(`golden pair selector must be [source, RegExp], got ${String(side)} (why: ${p.why})`)
      }
    }
    if (typeof p.related !== 'boolean') throw new TypeError(`golden pair needs related: true|false, got ${p.related} (why: ${p.why})`)
  }
  const find = ([source, re]) => {
    const hits = items.filter((i) => i.source === source && re.test(i.title ?? ''))
    if (hits.length !== 1) throw new Error(`golden selector ${source} ${re} matched ${hits.length} items`)
    return hits[0].id
  }
  return pairs.map((p) => ({ a: find(p.a), b: find(p.b), related: p.related, why: p.why }))
}
