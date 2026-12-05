/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Diese Seite merken": read what ANY page says about itself, in the tab the human is looking at,
 * at the moment they click. Needs no site permission: the popup was opened by a click, which
 * grants `activeTab` for this one tab.
 *
 * WHAT IS READ, AND ONLY THAT: the address, `<title>`, the `lang` attribute, the meta tags that
 * describe a page to others (og:*, twitter:*, description, product price/currency, published
 * time) and JSON-LD blocks. Never the page's text, form fields, cookies or anything typed into
 * it. The parsing is the openbrowsertabs connector's `pageFromHead`, pure and tested; this file
 * only collects.
 */

/** Injected into the page (ISOLATED world). Self-contained: it is serialised, not imported. */
export function readHead() {
  const KEYS = /^(og:|twitter:|product:|article:published_time|video:release_date|description$|date$|application-name$)/i
  const metas = []
  for (const m of document.querySelectorAll('meta[property], meta[name]')) {
    const key = m.getAttribute('property') || m.getAttribute('name') || ''
    const content = m.getAttribute('content') || ''
    if (KEYS.test(key) && content && metas.length < 200) metas.push({ key, content: content.slice(0, 2000) })
  }
  const ldjson = []
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    const t = s.textContent || ''
    if (t.length < 200_000 && ldjson.length < 20) ldjson.push(t)
  }
  return { url: location.href, title: document.title || '', lang: document.documentElement.lang || '', metas, ldjson }
}

/**
 * @returns {Promise<object|null>} the head, or null where a page cannot be read (chrome://,
 *   the Web Store, a PDF viewer): the caller then keeps just the address and title it has.
 */
export async function capturePage(tabId) {
  try {
    const api = globalThis.browser ?? globalThis.chrome
    const [r] = await api.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: readHead })
    return r?.result ?? null
  } catch {
    return null
  }
}
