/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The injected reader behind "Diese Seite merken" reads the head's self-description, nothing else. */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readHead } from '../strategies/page-meta.js'

const el = (attrs, text = '') => ({ getAttribute: (k) => attrs[k] ?? null, textContent: text })

test('the reader keeps describing meta tags and JSON-LD, and drops everything else', () => {
  const saved = { document: globalThis.document, location: globalThis.location }
  globalThis.location = { href: 'https://page.example/a' }
  globalThis.document = {
    title: 'A page',
    documentElement: { lang: 'de' },
    body: { textContent: 'SECRET body text' },
    querySelectorAll(sel) {
      if (sel.startsWith('meta')) {
        return [
          el({ property: 'og:title', content: 'Title' }),
          el({ name: 'description', content: 'Desc' }),
          el({ name: 'csrf-token', content: 'SECRET-TOKEN' }),
          el({ name: 'viewport', content: 'width=device-width' }),
          el({ property: 'og:image', content: '' }),
        ]
      }
      if (sel.startsWith('script')) return [el({ type: 'application/ld+json' }, '{"@type":"Thing"}')]
      return []
    },
  }
  try {
    const r = readHead()
    assert.deepEqual(r.metas, [{ key: 'og:title', content: 'Title' }, { key: 'description', content: 'Desc' }])
    assert.deepEqual(r.ldjson, ['{"@type":"Thing"}'])
    assert.equal(r.url, 'https://page.example/a')
    assert.equal(r.lang, 'de')
    assert.doesNotMatch(JSON.stringify(r), /SECRET/)
  } finally {
    globalThis.document = saved.document
    globalThis.location = saved.location
  }
})

test('saving a page needs no site permission and the popup says what it reads', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'))
  assert.ok(manifest.permissions.includes('activeTab'))
  assert.ok(!(manifest.host_permissions ?? []).length, 'no standing access to every site')
  const popup = readFileSync(new URL('../popup.html', import.meta.url), 'utf8')
  assert.match(popup, /Diese Seite merken/)
  assert.match(popup, /nicht ihren Text/)
  assert.doesNotMatch(readHead.toString(), /chrome\.|browser\./, 'self-contained: it is serialised into the page')
})
