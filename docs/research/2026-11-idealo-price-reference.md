# idealo as a new-price reference — research, 2026-11-04

Evidence behind [ADR-0009](../decisions/0009-price-reference-connector.md) (proposed). The owner
asked for a price reference for the Kleinanzeigen market ("Preisvergleich"), and brought a plan
from a conversation with another AI. This file checks that plan against what can be sourced
today, states the terms-of-use position, and names alternatives. It is research, not legal
advice.

**Revised 2026-11-04 (same day) — read this before §1.** The owner has **no idealo account and
no Merkzettel**, and asked for idealo to be treated as a highly restrictive source, like
MakerWorld. The plan this file checks (a weekly read of the owner's signed-in Merkzettel) is
therefore **withdrawn**; §1's Merkzettel rows and §3 stay as the record of why it was checked,
not as a design. ADR-0009 now describes an owner-click flow: the explorer offers a plain idealo
search link built from an ad's extracted spec, the owner picks the product page in the owner's
own browser, and one click of the Stashling extension stores five visible values. §5 below
checks that flow with the same lens.

**Limits of this research — read first.**

- **No idealo.de page was read.** The fetch tool used here refuses `www.idealo.de`, `www.idealo.at`
  and `web.archive.org`. So idealo's **current** Nutzungsbedingungen, its `robots.txt`, its help
  pages and the Merkzettel page itself were **not seen**. Everything below about idealo comes from
  third-party pages, each cited. Where only an old source exists, its date is given.
- No real idealo page is in hand, so nothing here describes idealo's DOM. ADR-0009 forbids writing
  a parser until a structural probe (counts only) has run on the owner's own page.
- Sources are marked **[verified]** when the cited page was opened and says it, **[secondary]**
  when it is a third party describing idealo, **[unverified]** when no source was found.

---

## 1. What idealo offers to a signed-in consumer

| Claim in the owner's plan | What the sources say | Status |
|---|---|---|
| A Merkzettel (watch list) exists, products added by a heart | Yes; with an idealo account it syncs between web and app [S1]; several lists possible [S2] | secondary, 2020 and 2022 articles |
| The Merkzettel needs an account | Sync needs an account [S1]. Whether the web Merkzettel works signed out (cookie only) is not stated anywhere found | **unverified** |
| The Merkzettel shows, per article, the current price **and the historical lowest price** | The app listing says it keeps the best offers and the price development in view, and that you can see whether a product is "so günstig wie lange nicht mehr" [S3] — the strongest hint, but not a historical-low field on a Merkzettel row; a 2020 article says the same and describes the price history as a separate view on the product page [S1]. **No source says the Merkzettel row shows a historical low** | **unverified — the plan's central assumption** |
| Product pages carry a price-history chart | Yes. "most products", 90 days, plotting the lowest price (GIGA, **2016**) [S4]; views of 3 months, 6 months and 1 year (Octoparse, page dated 2025-12-18 — a scraping vendor's blog) [S5]; "up to one year" (a consumer-finance guide, finanztip.de, via search snippet only) [S6]. A 2026 test uses the history to judge whether a price is really low [S7] | secondary; window length **unverified** for today |
| Preiswecker: set a target price, get told when a shop meets it | Yes; target with or without shipping; triggered when reached or undercut [S1][S7] | secondary |
| Preiswecker channels | App push and/or e-mail; on the **website only e-mail** (2020) [S1]; "per App oder E-Mail" (Aug 2026) [S7]; the e-mail must be confirmed first (2016) [S4] | secondary |
| Free, no consumer API | The app is free [S3]. No consumer or publisher price-data API was found (§2.3) | consistent with everything found |
| Laptops, household lamps and trading cards in one catalogue | idealo is a general catalogue (55.1 M offers from 7,400 shops, per an affiliate listing [S12]). Coverage of trading cards specifically: **unverified** | partly |

**Accuracy of the reference itself.** A Aug-2026 test of 150 Amazon promotion products found an
idealo price for 137; Amazon's promotion price was lower in 95 of them (69.3 %) [S7]. Its sampling
method is not described. Consequence for the design: an idealo best price is *a* new-price
reference, not *the* lowest new price, and must be labelled with its source and date.

## 2. Terms of use, robots.txt, sanctioned routes

### 2.1 The consumer terms

- **2020 version (Stand 01.12.2020)**, as summarised by a terms-review site [S8] — the original was
  not read: automated reading of idealo's database and web pages, explicitly including scraping,
  and framing are **not permitted without idealo's consent**; the service may be used only for
  the individual comparison of offers for one's own needs; registration is free, for adults; idealo
  may terminate the user contract at any time in text form, and may block accounts that endanger
  the portal's functioning [S8]. **[secondary]**
- **A newer version dated 12.06.2025** exists according to the same site [S8]; its text was **not
  seen**. Whether the automation clause changed is **unknown**.
- The app links the current terms at `idealo.de/legal/agb` [S9] — not reachable from here.

### 2.2 Partner (merchant) terms

Search results quote idealo's partner GTC §6.4 and a 2016 partner AGB as forbidding copying or
reading out third-party content, naming scraping and crawling [S10]. Opening both failed (the
GTC page rendered only a header; the 2016 PDF is 404). These bind shops, not consumers, and are
listed only to show that the prohibition is a consistent idealo position. **[unverified]**

### 2.3 Is there a sanctioned data route?

- **Merchant offer API (Partner Web Service 2.0)**: shops push *their own* offers to idealo,
  with client credentials [S11] (where those come from is not sourced; the partner FAQ now
  redirects to an empty page). It does not read other shops' prices. **Not a route** (plausible;
  rests on a snippet and a secondary source).
- **Affiliate / publisher programmes**: FlexOffers lists idealo affiliate programmes [S12]; the
  Awin profile returned 404 on 2026-11-04, and Partnerize lists idealo as a "Comparison" partner
  without describing links, widgets or a feed [S12]; one listing mentions a widget and text-link
  generator, with figures it could not confirm [S13]. **No price-data feed for publishers was found.** Even if one
  existed, it would be a commercial publisher relationship, not something a private collection
  should depend on.
- **Asking idealo for consent** — the 2020 terms make consent the exception that permits
  automated reading [S8]. Nobody has asked. This is the only route that would turn "forbidden"
  into "allowed".

### 2.4 robots.txt

**Not read** (domain refused by the fetch tool; no copy found by search). So it is **unknown**
whether it disallows Merkzettel or account paths. Note that robots.txt addresses crawlers; a
person's own signed-in session is governed by the terms in §2.1 more than by robots.txt.

### 2.5 The legal backdrop, briefly (not advice)

BGH, 30.04.2014, I ZR 224/12 (Ryanair v. a flight portal): screen scraping was held **not unfair
competition per se**; a terms checkbox forbidding it is not a technical protection measure, and
ignoring the refusal alone does not make it unfair; caveats were that it must not measurably slow
the site or mislead [S14][S15]. That case is competition law between businesses. It does **not**
say that a consumer may breach the contract they accepted; it is cited only because it is the
German reference point everyone quotes, and because its two caveats (no load, no circumvention of
a technical measure) are exactly the plan's own rules. Database-right questions (§87b UrhG) were
not researched.

### 2.6 Verdict on the terms

| Question | Answer | Certainty |
|---|---|---|
| Is automated reading of idealo pages allowed without consent? | **No** — the 2020 consumer terms forbid it [S8]. Caveat: the same terms reserve uses where "eine gesetzliche Schranke eingreift" (a statutory exception); whether that touches the scraping clause or only the IP clause was not determined — a question for a lawyer | **low-medium**: second-hand wording of a version marked "nicht mehr aktuell"; the 12.06.2025 text unread |
| Does reading *my own* Merkzettel in *my own* signed-in Chrome, slowly, change that? | It changes the **load and the ethics**, not the wording. A CDP-driven `stashling collect` run is still "automated reading" on any plain reading of that clause | medium |
| Is a page the owner opens and captures **by a click** (the extension's `dom-active-tab`) "automated reading"? | Arguably closer to saving a page one is looking at; still unclear | **unclear** |
| Personal use | Fits the "individual comparison for own needs" clause [S8]; does not cure the automation clause | medium |
| Realistic consequence | Contract-side: idealo may terminate the user contract at any time in text form, and block an account on grounds (endangering the portal, crimes) [S8]; the Merkzettel would be lost (so the local copy matters). Anything beyond that was not researched | low-medium |
| Sanctioned API or feed for this use | **None found** | medium-high |

**In one line:** every automated variant of the plan, however polite, sits against idealo's terms
as last seen in 2020; the owner would be accepting a contractual risk (account loss), not
operating inside a permission. The cleanest options are (a) ask idealo for consent, or (b) keep
acquisition owner-initiated, one page, low cadence, and accept the remaining risk knowingly.

**After the revision** (no account): the "account loss" consequence no longer applies — there is
no account. The question that remains is only whether an owner-clicked capture of the page the
owner is viewing is "automated reading" (row 3 above: **unclear**). ADR-0009 chose option (b) in
its most manual form.

## 3. The owner's plan, point by point

| Point | Verdict |
|---|---|
| Fixed list of known pages, no search, no category pages | **Right.** Better still: **one** page, the Merkzettel, instead of ~50 product pages — 50 loads a week is 50× the footprint of one |
| The Merkzettel gives current price + historical low | **Unproven** (§1). If the row shows only the current best price, the local series still works from current prices; the *displayed* low would need product pages, which ADR-0009 keeps out of v1 |
| Weekly is enough; daily only as a real, sequential session | **Right on load**, and matches the edge host's politeness rules (`betweenTargetsMs`). It does not change the terms position (§2.6) |
| Abort the day on a captcha | **Right**, and stricter than `stashling collect` today, which *waits* up to 300 s on a wall for the human and re-navigates every 15 s while waiting — extra page loads (`packages/cli/src/cmd-collect.js`, `readyOrWait`). `--wait-login 0` already skips the wait, so idealo needs a per-connector default of 0, not a new branch. **Expect a wall:** a search snippet (scrapfly.io, unverified) reports idealo.de behind Akamai bot management, and on 2026-11-04 MakerWorld's Cloudflare challenged the CDP-driven Stashling Chrome within a few page opens — the probe must record whether a challenge appears. For idealo a challenge must end the run, and a challenge rendered in place (no URL change) must be caught by the row gate, not only by `blockedUrlPatterns` |
| Store only what is visibly shown: date, URL, best price, displayed low | **Right** — it is the project's "empty beats fabricated" rule. Add: the low's window *as displayed* (e.g. "90 Tage"), or the number is uninterpretable |
| Build the curve yourself by appending periodically | **Already exists**: the box change log writes a `metric` event for every numeric metric change (`hosts/edge-linux/driver/history.mjs:76`) — the same mechanism as the Kleinanzeigen price history |
| Preiswecker e-mail as the trigger, so no polling | **Sound idea, not buildable without new credential handling.** Stashling reads no mailbox; reading one means IMAP credentials or a mail OAuth grant — a new class of secret this project does not hold. Push goes to the idealo app and is not readable at all. Kept as an owner-side signal (the owner gets the mail and runs `collect`), not an input |
| Session-bound, not headless, no rotating IPs, no captcha bypass | **Right**, and already the project's line (ADR-0007; `cmd-collect.js:21`). It is risk reduction, not permission |
| idealo covers laptops, lamps and trading cards alike | Plausible for new goods; **a new-price reference is meaningless for used, vintage or one-off items** (a vintage hi-fi device, a long out-of-print collectible). Those get no reference — which the local mapping makes explicit |

## 4. Alternatives, with the same lens

| Source | What it offers | Automated access | Status |
|---|---|---|---|
| **Geizhals** (also `preisvergleich.heise.de`) | Preisalarm incl. shipping [S16], a per-product price history page (`phist` parameter) [S17] | `robots.txt` disallows `/*?*phist=` (the price history) for all agents [S18] (no alert/alarm parameter is listed); terms of use **not found** | robots.txt verified 2026-11-04; terms **unverified** |
| **Keepa** (Amazon only) | Amazon price history, official **paid API with a key** [S19] | The API is the sanctioned route; its terms were not read; third-party scrapers exist (an Apify listing) and are not a route [S19] | secondary |
| **Owner's own anchor** (`marketAnchorsFile`) | A hand-entered euro value per group, already supported (`kleinanzeigen-market.js:689`) | none needed | in the code today |
| idealo **merchant API**, **affiliate programmes** | not a consumer price source (§2.3) | — | — |

The owner's own anchor file is the zero-risk baseline: a number the owner typed after looking at
any comparison site by hand. ADR-0009 keeps it and adds the idealo line beside it, never in its
place.

## 5. The revised flow (owner click, no account), checked with the same lens

### 5.1 What "highly restrictive" rests on — measured vs expected

| Claim | Kind | Basis |
|---|---|---|
| MakerWorld's Cloudflare challenged Stashling's Chrome profile when it was driven over CDP, after a few page opens | **measured**, 2026-11-04, one session | owner's run of `stashling collect` (`--remote-debugging-port=0`, `packages/cli/src/cmd-collect.js:63`) |
| The same profile without a debugging port opened the owner's MakerWorld Likes page fine | **measured**, once | `collect --login` mode, which starts Chrome with no port (`cmd-collect.js:16-18`) |
| The owner's ordinary Chrome always passes MakerWorld | owner's report | — |
| The debugging port / CDP attachment is the trigger | **inferred**, not isolated | the CDP run also opened several pages quickly; the two factors were not separated |
| idealo behaves the same way | **expected** | idealo.de not tried; Akamai report is an unverified search snippet |

Consequence for the design: a source that challenged a CDP-driven browser gets **no** CDP-driven
access and no schedule, and the evidence is not strong enough to say that removing CDP alone
would make scheduled access safe. Owner-initiated, one page, in the owner's own browser, is the
only variant the evidence supports.

### 5.2 Why the spec is the hard part, not the price

The used-market question "what does this cost new?" has a correct answer only for the exact
variant. In the categories where a new-price reference matters most (laptops, phones, cameras),
one model line spans variants whose new prices differ several-fold, and the deciding fields
(chip variant, RAM, storage) are often only in the ad's free text or in a photo of a spec sheet
or system dialog. So the idealo step depends on the spec extraction (`kleinanzeigen-specs`,
built separately) for a `productKey` and a completeness verdict, and it is **gated** on
completeness: an incomplete spec gets no search link. Two decisions keep a wrong match from
becoming a stored fact: the owner picks the product page, and the owner confirms the mapping.

### 5.3 Each step against the terms and the "never fetch" line

| Step | Who acts | idealo requests made by Stashling | Terms reading (2020 text, second-hand) |
|---|---|---|---|
| Explorer shows "idealo-Preis nachsehen" | Stashling renders a link | **none** (no prefetch, no check) | not a use of idealo at all |
| Search opens | the owner clicks | none — the owner's browser loads it | ordinary use, "individual comparison for own needs" |
| Owner picks the product page | the owner | none | ordinary use |
| Extension captures the visible values | the owner clicks; the content script reads the open page's DOM | **none** — no network request; it reads what is already rendered | **unclear** whether this is "automated reading"; it is the least automated form there is |
| Reference shown with its age | Stashling, from the store | none | — |
| Refresh | only the owner, by looking again | none | — |

No scheduled refresh, no background `fetch`, no `detail-fetch`, no search crawling — so the
footprint on idealo is exactly the owner's own browsing.

### 5.4 What is still unknown

- idealo's search-URL format and product-URL id format (idealo.de could not be read from here;
  both are to be copied from the owner's browser, not guessed).
- Whether the product page shows a single "current lowest price" value plainly enough to read
  (a saved page and a counts-only probe decide that, ADR-0009 §8).
- The 12.06.2025 terms text.
- Whether a consent banner on first visit hides the values until answered (the owner answers it;
  Stashling never does).

## Sources

Accessed 2026-11-04. "Opened" = the page was fetched and read; otherwise a search snippet.

- [S1] DealDoktor, "idealo App: Mit Merkzettel und Preiswecker zum besten Deal", 08.06.2020 — opened. https://www.dealdoktor.de/magazin/idealo-app-merkzettel-preiswecker/
- [S2] DealDoktor, "Mit diesen idealo Tricks am Black Friday 2022…", 05.11.2022 — opened. https://www.dealdoktor.de/magazin/idealo-tricks-black-friday/
- [S3] idealo app, Apple App Store (DE), version 26.41.0 — opened. https://apps.apple.com/DE/app/id454415640
- [S4] GIGA, "Idealo Preisvergleich: Mehr sparen mit allen Funktionen der Seite", 01.06.2016 — opened. https://www.giga.de/ratgeber/tipps/idealo-preisvergleich-mehr-sparen-mit-allen-funktionen-der-seite/
- [S5] Octoparse (scraping vendor), page dated 2025-12-18 — opened. https://www.octoparse.de/blog/preisvergleichssoftware
- [S6] finanztip.de, Preisvergleich — snippet. https://finanztip.de/preisvergleich/
- [S7] MonsterDealz, "idealo im Test 2026", 18.08.2026 — opened. https://www.monsterdealz.de/magazin/idealo-test
- [S8] wikimarks, AGB-Check idealo.de, terms "Stand 01.12.2020", page notes a newer version of 12.06.2025 — opened. https://wikimarks.de/review/1103/idealo-internet-gmbh-allgemeine-nutzungsbedingungen-fuer-den-dienst-dieser-webseiten-1-12-2020
- [S9] idealo app, Apple App Store (LU, de-DE) — snippet. https://apps.apple.com/lu/app/idealo-preisvergleich-online/id454415640?l=de-DE
- [S10] idealo partner GTC — snippet; page rendered header only. https://solutions.idealo.com/de/gtc ; 2016 partner AGB (404 on 2026-11-04) https://partner.idealo.com/dam/jcr:7198ed5c-6e81-4f56-a2dc-7618086e889e/idealo%20AGB%20Deutsch_Version2016.pdf
- [S11] idealo partner FAQ "Technical integration" — snippet. https://partner.idealo.com/uk/learning-center/faq-technical-integration ; Productsup, "idealo Partner API v2.0 export" https://help.productsup.com/en/29544-30186-add-idealo-partner-api-v2-0-export.html
- [S12] FlexOffers, idealo affiliate programmes — snippet. https://www.flexoffers.com/affiliate-programs/idealo-fr-affiliate-program ; Awin https://ui.awin.com/merchant-profile/7705 (404 on 2026-11-04) ; Partnerize https://partnerize.com/resources/partners/idealo (opened: lists idealo as a "Comparison" partner)
- [S13] affi.io, idealo — snippet, figures unconfirmed. https://affi.io/m/idealo
- [S14] LTO, "BGH hält Screen Scraping für zulässig" — snippet. https://www.lto.de/recht/hintergruende/h/bgh-urteil-izr22412-screen-scraping-flugdaten-automatisiert-auslesen-ryanair-reiseportal
- [S15] Otto Schmidt, "Zur Frage der Zulässigkeit des sogenannten Screen Scraping", 30.04.2014 — snippet. https://www.otto-schmidt.de/news/wirtschaftsrecht/zur-frage-der-zulassigkeit-des-sogenannten-screen-scraping-2014-04-30.html
- [S16] Geizhals app, Apple App Store (AT) — snippet. https://apps.apple.com/at/app/geizhals-deals-preisvergleich/id440214693
- [S17] `geizhals` on PyPI 0.0.9 — snippet. https://pypi.org/project/geizhals/0.0.9/
- [S18] geizhals.de robots.txt — opened. https://geizhals.de/robots.txt
- [S19] Nexscope, Keepa API guide — snippet. https://www.nexscope.ai/blog/keepa-api-guide ; Apify Keepa scraper (third party) https://apify.com/silentflow/keepa-scraper

*Written by a coding agent on 2026-11-04, revised the same day after the owner said there is no
idealo account. Not legal advice. The two facts that would most change this file — idealo's
current terms text and what a product page visibly shows — both need the owner's browser.*
