/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { prng } from '../src/index.js'
import { createItem } from '../../core/src/index.js'
/** A synthetic collection with topical structure: 60 topics, each with its own vocabulary. */
export function syntheticCollection(n, seed = 1) {
  const rand = prng(seed)
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]
  const syll = ['ka', 'ro', 'mi', 'ten', 'vul', 'sor', 'pa', 'lix', 'dre', 'quo', 'ban', 'zet', 'nor', 'fi', 'gal']
  const word = () => Array.from({ length: 2 + Math.floor(rand() * 2) }, () => pick(syll)).join('')
  const topics = Array.from({ length: 60 }, () => Array.from({ length: 12 }, word))
  const sources = ['youtube', 'makerworld', 'kleinanzeigen', 'openbrowsertabs']
  return Array.from({ length: n }, (_, i) => {
    const t = topics[i % topics.length]
    const source = sources[i % sources.length]
    return createItem({
      source, sourceId: `s${i}`, kind: source === 'openbrowsertabs' ? 'link' : 'video',
      title: `${pick(t)} ${pick(t)} ${pick(t)} ${word()}`,
      summary: Array.from({ length: 10 }, () => (rand() < 0.7 ? pick(t) : word())).join(' '),
      tags: [pick(t), pick(t)], url: `https://site${i % 40}.example/${i}`, lists: ['l'],
      byline: { name: `creator${i % 300}` },
    })
  })
}

