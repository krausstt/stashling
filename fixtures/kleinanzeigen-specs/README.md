# Kleinanzeigen specs fixture

Invented ad texts for the spec extractor in
`packages/connectors/src/plugins/kleinanzeigen-specs.js`, read by
`packages/connectors/test/kleinanzeigen-specs.test.js`. Read
[`docs/FIXTURES.md`](../../docs/FIXTURES.md) first; its rules apply here unchanged, and
[`docs/MARKET-SPECS.md`](../../docs/MARKET-SPECS.md) says what the extractor promises.

**Every text is invented.** Each case is one ad (`title`, `description`, `descriptionKind`,
optional `attributes`) written to exercise one rule or trap; every title starts with
"Beispiel". Product names (MacBook, Mac mini, M1 Pro) are public model names, not anyone's
listing, and no text is a near-copy of a real one: a real case is described by its rule, then
written anew with other values, words and order. `expect.fields` gives a value that must be
extracted, or `null` for a field that must stay absent; `conflicts`, `warnings`, `productKey`, `multiItem` and `complete` are checked when
present.

| Case | Encodes |
|---|---|
| `labelled-title` | everything labelled in the title; the canonical product key |
| `foreign-storage-in-description` | a USB stick and an external disk are not the machine's storage |
| `accessory-title` | a case "für MacBook Pro … M1 Max" is an accessory with no chip |
| `compatibility-phrase` | "passt auch zum M1 Modell mit 16 GB" is not the item's spec |
| `ranges-and-bounds` | "erweiterbar auf", "bis zu", "8-16 GB" |
| `statt` | "32 GB statt 16 GB" |
| `conflict-title-vs-description` | 16 GB in the title, 32 GB in the text: absent, both reported |
| `tier-refined-by-description` | "M1" in the title, "M1 Pro" in the text |
| `max-is-the-chip-not-a-bound` | "M2 Max 64GB" is not "max. 64GB" |
| `shorthand-and-a-date` | "16/1" is RAM/SSD (1 TB), "11/23" is a date |
| `slashes-between-fields` | "M2 Pro/16 GB/512 GB SSD/A1999" |
| `truncated-snippet` | "Apple M3…" may be a cut "M3 Max" |
| `several-items` | two Mac lines in one title: no product key |
| `model-year-vs-purchase-year` | "Modell Ende 2021, gekauft im März 2023" |
| `battery-not-the-rated-cycles` | 134 cycles, not the 1000 the battery is rated for |
| `damage-negated`, `damage-stated` | "frei von Streifen im Bild und Druckstellen" vs "Displayschaden" |
| `keyboard-and-colour`, `layout-refined` | layout and Apple colour names; "ENG" refined by "US" |
| `condition-conflict`, `condition-agrees` | the attribute table against the text |
| `marketing-capacity` | "1000GB" is the 1 TB model |
| `intel-mac`, `other-laptop` | CPU instead of chip; a non-Apple laptop's key |
| `other-category-is-strict` | outside a device category an unlabelled "825 GB" is not read |
| `m2-slot-is-not-a-chip` | "M2 NVMe" |
| `line-kept-from-title` | a description naming another Mac is a reported conflict, title kept |
| `ram-not-offered-warning` | 36 GB with an untiered M3: kept, warned |
| `lone-bare-capacity` | "M4 256GB": storage, and RAM stays unknown |
| `english-phrasing` | "15 inch", "8GB memory", "For sale", "Compatible with M1" |
| `long-title-is-not-cut` | 62 characters is below the site's 65: the last word ("Silber") counts |
| `title-at-the-limit-keeps-a-whole-last-word`, `…-damage-word` | at the limit, a whole last word ("GPU", "Displayschaden") still counts |
| `snippet-cut-once` | "… Sturz vom Tisch, … neuwertig…": the words before a snippet's cut count |
| `very-good-is-not-good`, `zustand-sehr-gut` | "very good condition", "Zustand: sehr gut" are not "good" |
| `bare-neu-in-the-title`, `neu-of-a-part-is-not-the-item` | "… Neu" is new; "Akku neu", "neuer Lüfter" are not |
| `cores-for-cpu-and-gpu`, `cores-cpu-slash-gpu` | "10-Core CPU und GPU", "8-Core CPU/GPU" fill both counts |
| `purchase-quarter`, `purchase-month-after-aus` | "Rechnung ca. vom 2. Quartal 2023", "aus Juni 2025" are purchase years |
| `run-together-year` | "Oktober 2023Akku" (a pasted text without line breaks) |
| `colour-in-the-description` | "in Gold" |
| `mac-and-ipad`, `ipad-only-compared` | a Mac and an iPad for sale are several items; "für iPad-Nutzer" is not |
| `negation-ends-at-the-noun` | "ohne SSD 8GB RAM": the RAM stays |
| `computer-key`, `nas-drive-count`, `pc-monitor-is-not-a-computer` | the `computer` category: brand, model, CPU, RAM, storage; "2x 4TB" are drives |
