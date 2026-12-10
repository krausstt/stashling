/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The SHAPES of connections the owner judged on the first real collection (WORKLOG 2026-11-02),
 * rebuilt from invented items. Nothing here is real data: the titles, sellers, channels and
 * designers are made up; only the shape of each case is kept — which word the two items shared,
 * where in each item it sat, and what kind of item each one was.
 *
 *   WRONG  a pegboard ad ↔ a German AI-news video, joined by a German verb ("zeigt")
 *   WRONG  a lamp model ↔ an AI-agents tutorial, joined by an English verb ("managed")
 *   WRONG  an action-camera ad ↔ a toy truck model, joined by "pickup" (collection vs. truck)
 *   RIGHT  a purge-waste grinder ↔ a recycling video: one term both are ABOUT ("recycle")
 *   RIGHT  a hotends ad ↔ a hotend rack for that printer: two specific terms
 *   RIGHT  a flower-pot model ↔ a video about printing flower pots: two terms
 *   WRONG  two designers' models joined by their licence/membership footers
 *
 * Second round (graph 1.4, WORKLOG 2026-11-06):
 *
 *   WRONG  a prop box from a streaming film ↔ a documentary of that service: the service's name and
 *          "film", both in the parenthesis that says where each comes from, and format words
 *   WRONG  one everyday word in two titles in two senses, a word people mostly use in passing
 *   RIGHT  one product name with and without its accent
 *   RIGHT  an ad for a small microphone ↔ a cover for that very microphone (a favourite bridge)
 *
 * The wrong ones share their word INCIDENTALLY — in one item's description, in passing — while
 * the right ones carry the shared term where an item says what it is: its title or its tags.
 *
 * Third round (graph 1.5, WORKLOG 2026-11-06, an independent verifier's sample on the owner's
 * collection): most wrong cross-source pairs shared ONE common word that both items name, in two
 * senses — and videos with nothing but a headline gathered into themes around one headline verb.
 *
 *   WRONG  a small drone's flying kit ↔ a wallet for fishing flies ("fly")
 *   WRONG  a badge from a platform game ↔ a video about a collapsing sun ("star")
 *   WRONG  a sensor enclosure ↔ a plywood computer case ("case")
 *   WRONG  a red children's balance bike (German "rot") ↔ a video on prompts that decay ("rot")
 *   WRONG  a long-range radio node ("MiRa") ↔ fine-tuning an image model ("MiRA")
 *   WRONG  five unrelated videos whose titles share one headline verb ("Solved") — no theme
 *   RIGHT  an action camera ad ↔ a lens guard for that model: one model number
 *   RIGHT  a bike computer ad ↔ a handlebar mount for that brand: one brand name, written as a
 *          name in the model's description, as real brand names are
 *
 * The owner's own verdicts from the For-You feed (graph 1.5) add one kind: bridges on two everyday
 * words that both items name together — a phrase on both sides — are RIGHT, even where a verifier
 * had called one of them wrong. The owner wins.
 *
 *   RIGHT  a garden-hose reel ad ↔ a garden-hose guide peg: two common words, one phrase
 *
 * Fourth round (graph 1.5.1, an independent check of 1.5 on the owner's collection):
 *
 *   WRONG  videos of unrelated subjects whose headlines share a cliché of everyday words ("billion
 *          dollar", "changes everything", "beginner tutorial" over three unrelated tools)
 *   RIGHT  two videos on one technique whose name no prose uses as everyday words
 *   RIGHT  a feeder unit ad ↔ a stand for that unit: an acronym and a tier word, one name
 *   RIGHT  a camera ad that writes its brand split ↔ an adapter that writes it as one word
 */

import { createItem } from '../../core/src/index.js'

const AT = 1761800000000
const ad = (sourceId, title, summary) => createItem({ source: 'kleinanzeigen', sourceId, kind: 'listing', title, summary,
  url: `https://www.kleinanzeigen.de/s-anzeige/x/${sourceId}`, lists: ['watchlist'], times: { firstSeenAt: AT } })
const video = (sourceId, title, channel) => createItem({ source: 'youtube', sourceId, kind: 'video', title,
  url: `https://www.youtube.com/watch?v=${sourceId}`, byline: { name: channel }, lists: ['watch-later'], times: { firstSeenAt: AT } })
const model = (sourceId, title, tags, summary, designer, categories = []) => createItem({ source: 'makerworld', sourceId, kind: 'model',
  title, tags, summary, categories, url: `https://makerworld.com/en/models/${sourceId}`, byline: { id: designer.toLowerCase().replace(/\W/g, ''), name: designer },
  lists: ['likes'], times: { firstSeenAt: AT } })

// A designer's standard footer, the same words under every model — never verbatim the whole
// summary, so the verbatim-boilerplate rule does not catch it.
const footerA = 'Commercial licence available through my Patreon membership. Members get early access to every new release.'
const footerB = 'Want a commercial licence? Join the Patreon membership tier and get early access to new releases.'

export function judgedItems() {
  return [
    // (1) WRONG — "zeigt" is in passing in the ad's text and the verb of the video's headline.
    ad('3100000001', 'Werkzeug Lochplatte Stahl 60x40', 'Lochplatte aus Stahl, kaum benutzt. Auf dem zweiten Bild zeigt sich die Montage mit Duebeln. Abholung in Synthstadt.'),
    video('jdgVidAAAA1', 'Laborchefin zeigt drei neue Sprachmodelle | Synth KI-Wochenschau', 'Synth KI Kanal'),
    // (2) WRONG — "managed" is how a designer told a story, and the product name of a tutorial.
    model('9100001', 'Spiral Pendant Shade', ['lamp', 'pendant', 'decor'], 'After a long weekend of sketching I finally managed to print the spiral shade for our hallway. Prints without supports in vase mode.', 'Lumen Tinker', ['Decor']),
    video('jdgVidBBBB2', 'Managed Agent Runtimes - Getting Started', 'Synth Agents Lab'),
    // (3) WRONG — "pickup" is collection in one, a kind of truck in the other; both in passing.
    ad('3100000002', 'Actioncam SX-4 mit Unterwassergehaeuse', 'Top Zustand, 32GB Karte dabei. Pickup in Synthstadt possible.'),
    model('9100002', 'Dumper Truck Rear Bed', ['truck', 'rc'], 'Swaps the flat bed for a dumper look instead of the stock pickup bed. Fits the synthetic chassis kit.', 'Brick Wrangler', ['Toys']),
    // (4) RIGHT — the grinder is tagged with what it is for; the video says it in its title.
    model('9100003', 'Purge Waste Grinder', ['recycle', 'purge', 'grinder', 'recycle waste'], 'Grinds purge blobs into flakes with a cordless drill. Mount it on the bench and empty the bin into the mould.', 'Flake Works', ['3D Printer Accessories']),
    video('jdgVidCCCC3', 'Recycle Old Boxes into Printable Pulp', 'Synth Maker Garage'),
    // (5) RIGHT — two specific terms in both: the printer's name and the part.
    ad('3100000003', 'Synthbot Q2 Hotends + Duese', 'Biete zwei unbenutzte Hotends fuer den Synthbot Q2 an. Versand moeglich.'),
    model('9100004', 'Synthbot Q2 Hotend Rack (3-Slot) - Pegboard', ['Q2', 'hotend', 'pegboard', 'organizer'], 'Keep your Synthbot Q2 hotends organized and within reach on the pegboard.', 'Rack Smith', ['Organizers']),
    // (6) RIGHT — the model is tagged flower pot; the video's title is about printing them.
    model('9100005', 'Quick Flower Pot', ['flower pot', 'garden', 'planter', 'pot'], 'A simple pot that prints fast in vase mode, with a tray that fits under it.', 'Green Spool', ['Garden']),
    video('jdgVidDDDD4', 'Printing Flower Pots for a Sunny Balcony', 'Synth Garden Prints'),
    // (7) WRONG — two designers, each with three models and a licence footer under all of them.
    model('9100011', 'Twisted Ribbon Vase', ['vase', 'twisted'], `A tall vase with a ribbon twist, prints in spiral mode. ${footerA}`, 'Atelier Synth', ['Decor']),
    model('9100012', 'Desk Tray With Pen Slot', ['desk', 'tray'], `Holds pens and a phone on a cluttered desk. ${footerA}`, 'Atelier Synth', ['Office']),
    model('9100013', 'Wall Hook Trio', ['hook', 'wall'], `Three screw-on hooks for keys and bags. ${footerA}`, 'Atelier Synth', ['Household']),
    model('9100021', 'Cable Clip Mini', ['cable', 'clip'], `Clips a charging cable to the edge of a table. ${footerB}`, 'Forge Synth', ['Office']),
    model('9100022', 'Spice Jar Lid', ['spice', 'jar'], `A shaker lid for a standard spice jar. ${footerB}`, 'Forge Synth', ['Kitchen']),
    model('9100023', 'Plant Label Stake', ['label', 'stake'], `A stake to write a seedling's name on. ${footerB}`, 'Forge Synth', ['Garden']),
    // Graph 1.4 (WORKLOG 2026-11-06), the second round of the owner's flags.
    // (8) WRONG — a prop box for a party game from a streaming film ↔ a documentary of that
    // streaming service: they share the service's name and "film", both in the parenthesis that
    // says where each comes from, and a format word ("Official", "Entire Film") on the video.
    model('9100031', 'Moonhowl Party Game Box (Synthflix Film Prop)', ['board game', 'box', 'party'], 'A storage box for the party game shown in the Synthflix film. Lid with a moon relief.', 'Prop Bench', ['Toys']),
    video('jdgVidEEEE5', 'SIMPLICITY: Official Synthflix Documentary (Entire Film)', 'Synth Docs'),
    // (9) WRONG — one everyday word in two titles, in two senses; elsewhere it is the word people
    // use in passing ("my weekend project"), far more often than anything is called by it.
    model('9100032', 'Project Box for Breadboards', ['electronics', 'enclosure'], 'Snap-fit enclosure with a lid for a half-size breadboard.', 'Volt Nest', ['Electronics']),
    video('jdgVidFFFF6', 'Project Nightfall: the Mission Explained', 'Synth Space Talk'),
    ad('3100000011', 'Werkbank Buche massiv', 'Stabile Werkbank, war mein Winter project, jetzt zu gross fuer die Wohnung.'),
    ad('3100000012', 'Gartenschlauch Trommel', 'Trommel mit 20 m Schlauch. Das letzte project im Garten ist fertig.'),
    model('9100033', 'Bird House Roof Clip', ['bird', 'garden'], 'A clip that holds the roof on. Started as a weekend project with my kids.', 'Wren Works', ['Garden']),
    model('9100034', 'Drawer Label Holder', ['drawer', 'label holder'], 'Clips onto a drawer front. A small side project between bigger prints.', 'Tidy Hub', ['Organizers']),
    model('9100035', 'Pencil Cup Hex', ['pencil', 'desk'], 'Hex pencil cup for the desk. My first project in vase mode.', 'Hexa Folk', ['Office']),
    // (10) RIGHT — one product, spelt with and without its Nordic letter: the same word.
    // Graph 1.5: the brand is written as a name in prose, as the real one is in hundreds of
    // descriptions; one shared word connects across sources only when it is such a name.
    model('9100036', 'Skårvik Pegboard Shelf', ['skårvik', 'shelf'], 'A shelf that hangs on the Skårvik pegboard. It fits both Skårvik sizes, and the Skårvik hooks still fit beside it.', 'Peg Smith', ['Organizers']),
    ad('3100000013', 'Skarvik Lochwand weiss mit Zubehoer', 'Lochwand, wenig genutzt, Zubehoer dabei.'),
    // (11) RIGHT, must keep — an ad for a small microphone and a cover for that very microphone:
    // the favourite kind of bridge, a small exact pair.
    ad('3100000014', 'Synthrode Mic Mini Funkmikrofon Set', 'Zwei Sender und ein Empfaenger, kaum genutzt.'),
    model('9100037', 'Synthrode Mic Mini 2 Magnetic Cover', ['synthrode', 'microphone', 'cover'], 'A snap-on cover for the Synthrode Mic Mini 2 transmitter.', 'Mic Cases', ['Gadgets']),
    // Graph 1.5 (WORKLOG 2026-11-06, third round). (12)–(16) WRONG: one common word both items
    // name, in two senses.
    ad('3100000021', 'Nimbus Kleindrohne Fly Bundle', 'Mit drei Akkus und Tasche, kaum geflogen.'),
    model('9100041', 'Trout Fly Wallet', ['fishing', 'fly', 'wallet'], 'A slim wallet for dry flies, with a foam insert.', 'Reel Folk', ['Outdoor']),
    model('9100042', 'Pixel Star Badge', ['badge', 'pixel', 'star'], 'A badge from an old platform game, printed in two colours.', 'Badge Barn', ['Toys']),
    video('jdgVidGGGG7', 'How a Star Collapses', 'Synth Sky'),
    model('9100043', 'Sensor Case Slim', ['sensor', 'case', 'enclosure'], 'A slim case for a temperature sensor board.', 'Volt Nest', ['Electronics']),
    video('jdgVidHHHH8', 'Plywood PC Case Build', 'Synth Wood'),
    ad('3100000022', 'Laufrad rot 12 Zoll', 'Kinderlaufrad, Farbe rot, wenig gefahren.'),
    video('jdgVidIIII9', 'Why Long Prompts Rot', 'Synth Prompting'),
    model('9100044', 'MiRa Node Shell', ['mira', 'node', 'radio'], 'A shell for a MiRa radio node with a short antenna.', 'Mesh Smith', ['Electronics']),
    video('jdgVidJJJJ0', 'Train a MiRA on Your Sketches', 'Synth Diffusion'),
    // (17) WRONG: five videos from five channels, nothing but a headline each, one headline verb.
    video('jdgVidKKKK1', 'Synthcorp Solved Its Memory Leak', 'Synth Bytes'),
    video('jdgVidLLLL2', 'I Solved My Cable Mess', 'Synth Tidy'),
    video('jdgVidMMMM3', 'Gamecorp Solved Cloth Physics', 'Synth Engines'),
    video('jdgVidNNNN4', 'This Startup Solved Rain Forecasts', 'Synth Weather'),
    video('jdgVidOOOO5', 'Who Solved the Moon Clock', 'Synth Mysteries'),
    // (18)–(19) RIGHT: one shared word that names one thing — a model number, a brand.
    ad('3100000023', 'Vexo K90 Actioncam mit Zubehoer', 'Kamera mit zwei Akkus, Halterungen dabei.'),
    model('9100045', 'K90 Lens Guard', ['lens', 'guard'], 'A snap-on guard for the K90 lens.', 'Cam Bits', ['Gadgets']),
    ad('3100000024', 'Quillo Fahrradcomputer mit Halter', 'Fahrradcomputer, Akku haelt lange.'),
    model('9100046', 'Quillo Handlebar Mount', ['bike', 'mount'], 'Holds a Quillo bike computer on the stem. Every Quillo unit clicks in, and the Quillo strap still fits.', 'Spoke Shop', ['Bike']),
    // (20) RIGHT, the owner's own verdict in kind: two everyday words that both items name, side by
    // side — a phrase, not a coincidence. Neither word is a name or a model; together they are.
    ad('3100000025', 'Garden Hose Trommel 25 m', 'Schlauchtrommel mit Kurbel, kaum benutzt.'),
    model('9100047', 'Garden Hose Guide Peg', ['hose', 'garden', 'peg'], 'Keeps the hose off the flower bed when you pull it round a corner.', 'Yard Bits', ['Garden']),
    // Graph 1.5.1 (an independent check of 1.5 on the owner's collection). (21) WRONG: videos of
    // unrelated subjects, from different channels, whose headlines share a cliché made of everyday
    // words; the collection's prose writes those words in lower case, as everyday words are.
    video('jdgVidPPPP1', 'A Billion Dollar Bet on Tiny Batteries', 'Synth Volt'),
    video('jdgVidQQQQ2', 'Why a Billion Dollar Bridge Sank', 'Synth Spans'),
    video('jdgVidRRRR3', 'A Billion Dollar Mistake in Chess Engines', 'Synth Chess'),
    video('jdgVidSSSS4', 'This Tiny Kelp Farm Changes Everything', 'Synth Sea'),
    video('jdgVidTTTT5', 'Why Cheap Paint Changes Everything', 'Synth Walls'),
    video('jdgVidUUUU6', 'Synthdot Engine Beginner Tutorial', 'Synth Games'),
    video('jdgVidVVVV7', 'Synthcad Beginner Tutorial, Part One', 'Synth Cad'),
    video('jdgVidWWWW8', 'Synthpaint Beginner Tutorial for Tablets', 'Synth Art'),
    model('9100051', 'Coin Bank Tower', ['coin', 'bank'], 'Not a billion dollar idea, just a coin bank that a beginner can print in one go.', 'Penny Prints', ['Household']),
    model('9100052', 'Battery Caddy AA', ['battery', 'caddy'], 'Holds a dozen cells. A small print that changes everything about a messy drawer, and a good first print for a beginner.', 'Cell Shelf', ['Organizers']),
    // RIGHT: a phrase no prose in the collection writes in lower case is a technique's name.
    video('jdgVidXXXX9', 'Voxel Splatting Explained', 'Synth Render'),
    video('jdgVidYYYY0', 'Voxel Splatting at Scale', 'Synth Graphics'),
    // (22) RIGHT: a feeder unit and a stand made for it. Its name is an acronym and a tier word
    // ("QMS Lite"), neither a name alone; written side by side in both titles they are one name.
    ad('3100000031', 'Synthbot Q1 mit QMS Lite', 'Drucker mit Zufuehrung, laeuft einwandfrei.'),
    model('9100053', 'QMS Lite Spool Stand', ['qms', 'lite', 'spool'], 'Raises the feeder so the spools unwind straight.', 'Spool Yard', ['3D Printer Accessories']),
    // (23) RIGHT: a camera ad that writes its brand split ("Vexa 360"), and an adapter that writes it
    // as one word, as the brand does.
    ad('3100000032', 'Vexa 360 X4 Kamera', 'Mit Ladegeraet und Schutzhuelle.'),
    model('9100054', 'Tripod Adapter for vexa360 Cams', ['tripod', 'adapter'], 'A reinforced quarter-inch adapter for every vexa360 body.', 'Mount Lab', ['Gadgets']),
  ]
}
