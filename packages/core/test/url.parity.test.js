/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * URL identity parity with openbrowsertabs.
 *
 * Every pair below is copied verbatim from openbrowsertabs
 * core/src/test/kotlin/.../UrlNormalizerTest.kt (df3d8ba), whose expected values were produced by
 * that repo's Python pipeline. canonicalUrl is how the knowledge graph knows that a video shared
 * into openbrowsertabs and the same video on Watch Later are ONE thing — so if these drift, the
 * graph silently splits one node into two.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalizeUrl } from '../src/url.js'

const KOTLIN_VECTORS = [
  ['strips tracking params, lowercases host, drops www and trailing slash',
    'http://www.Example.COM/Some/Path/?utm_source=x&utm_medium=y&id=42', 'https://example.com/Some/Path?id=42'],
  ['unwraps ampproject cache via ampshare fragment param',
    'https://www-example-org.cdn.ampproject.org/v/s/www.example.org/news/story.amp?amp_gsa=1&usqp=x#amp_tf=a&ampshare=https%3A%2F%2Fwww.example.org%2Fnews%2Fstory',
    'https://example.org/news/story'],
  ['unwraps ampproject cache via v-s path fallback',
    'https://www-foo-io.cdn.ampproject.org/v/s/www.foo.io/post/abc.amp?amp_js_v=a9', 'https://foo.io/post/abc'],
  ['unwraps google amp-s wrapper',
    'https://www.google.com/amp/s/www.example.net/2026/01/article/', 'https://example.net/2026/01/article'],
  ['youtube keeps only the v param',
    'https://www.youtube.com/watch?v=abc123&si=trackme&t=42s', 'https://youtube.com/watch?v=abc123'],
  ['youtu-be short link drops si tracking param', 'https://youtu.be/abc123?si=xyz', 'https://youtu.be/abc123'],
  ['exact-name tracking params are stripped but size survives',
    'https://shop.example.de/product?size=10&sh=1&gclid=g123&PROVID=99', 'https://shop.example.de/product?size=10'],
  ['google search query is re-encoded stably',
    'https://www.google.com/search?q=esp32+audio+board&client=ms-android&oq=esp32',
    'https://google.com/search?q=esp32+audio+board&client=ms-android&oq=esp32'],
  ['multiple trailing slashes collapse', 'https://example.com/a/b///', 'https://example.com/a/b'],
  ['already-canonical urls pass through unchanged', 'https://github.com/someorg/somerepo', 'https://github.com/someorg/somerepo'],
  ['path case is preserved while host is lowercased',
    'https://Medium.COM/@author/some-post-1a2b3c', 'https://medium.com/@author/some-post-1a2b3c'],
  ['bare host normalizes to root path', 'https://www.example.com', 'https://example.com/'],
  ['unwraps google url click-tracking wrapper with encoded target',
    'https://www.google.com/url?q=https%3A%2F%2Fwww.example.org%2Fnews%2Fstory%3Fid%3D7&sa=D&source=editors',
    'https://example.org/news/story?id=7'],
  ['unwraps google url click-tracking wrapper with plain target',
    'https://www.google.com/url?q=https://example.net/a/b&usg=xyz', 'https://example.net/a/b'],
]

for (const [name, input, expected] of KOTLIN_VECTORS) {
  test(`[vision:core-url-parity-table] openbrowsertabs parity: ${name}`, () => {
    assert.equal(canonicalizeUrl(input), expected)
  })
}

test('[vision:core-url-parity-table] /amp/s/ strips EVERY .amp, as Kotlin and Python do', () => {
  // Found by the 2026-10-30 recon: a non-global replace kept the second match.
  assert.equal(canonicalizeUrl('https://www.google.com/amp/s/a.example/x.amp?y=z.amp'), 'https://a.example/x?y=z')
})

test('[vision:core-cross-source-same-node] a shared YouTube link and a Watch Later row are one URL', () => {
  // The same video, reached as a Watch Later row (list/index params) and as a phone share
  // (si= tracking): one canonicalUrl, so the graph gives it one identity.
  const fromWatchLater = canonicalizeUrl('https://www.youtube.com/watch?v=gPW_mitgosw&list=WL&index=1')
  const fromShare = canonicalizeUrl('https://youtube.com/watch?v=gPW_mitgosw&si=Xy12trackme')
  assert.equal(fromWatchLater, fromShare)
  assert.equal(fromShare, 'https://youtube.com/watch?v=gPW_mitgosw')
})
