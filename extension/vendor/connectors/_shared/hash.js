/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * FNV-1a, twice with different offset bases, concatenated to 64 bits.
 *
 * For `raw.hash`, whose only job is letting a re-import skip an unchanged item. It is NOT a
 * security boundary and must never be used as one. Synchronous on purpose: a connector's
 * `normalize()` is synchronous and also runs in an MV3 service worker, where `node:crypto` does
 * not exist and WebCrypto's digest is async. Two 32-bit passes because one 32-bit space collides
 * at roughly 1-in-10^4 across a 1,000-item collection, which is the size these reach.
 *
 * Identical to the copy in makerworld.js, which predates this module.
 */
export function fnv1a64(s) {
  let a = 0x811c9dc5
  let b = 0x01000193
  const str = String(s ?? '')
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}
