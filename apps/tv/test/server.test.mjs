/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stashling TV's server: it may sit on the LAN, so what it serves — and to whom — is the test. */

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHandler, exportStatic, CSP } from '../server.mjs'

const vid = (n) => `vid${String(n).padStart(8, '0')}`
function box() {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-tv-'))
  mkdirSync(path.join(dir, 'exports'), { recursive: true })
  mkdirSync(path.join(dir, 'graph'), { recursive: true })
  const lines = [
    { type: 'stashling-interchange', version: 1 },
    ...[1, 2, 3].map((n) => ({ type: 'item', id: `youtube:${vid(n)}`, source: 'youtube', sourceId: vid(n), title: `Video ${n}`,
      byline: { name: 'Werkbank' }, metrics: { durationSec: 600, views: 12345 }, user: { notes: 'PRIVATE-NOTE' }, sightings: [{ at: 1 }] })),
    { type: 'item', id: 'kleinanzeigen:7', source: 'kleinanzeigen', sourceId: '7', title: 'PRIVATE-AD', metrics: { priceCents: 100 } },
  ]
  writeFileSync(path.join(dir, 'exports', 'latest.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n{torn')
  writeFileSync(path.join(dir, 'graph', 'view.json'), JSON.stringify({ communities: [
    { id: 'c1', label: 'werkstatt', coherent: true, members: [1, 2, 3].map((n) => `youtube:${vid(n)}`) }] }))
  return dir
}

/** node:http, not fetch: fetch silently drops a custom Host header. */
function get(port, pathname, { host = `localhost:${port}`, method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', path: pathname, method, headers: { host, ...headers } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { text += c })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }))
    })
    req.on('error', reject)
    if (body !== null) req.write(body)
    req.end()
  })
}

const likeReq = (port, body, { origin = `http://localhost:${port}`, type = 'application/json', host } = {}) =>
  get(port, '/api/like', { method: 'POST', host, headers: { ...(origin ? { origin } : {}), 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) })

async function withServer(opts, fn) {
  const dataDir = opts.dataDir === undefined ? box() : opts.dataDir
  const server = http.createServer((req, res) => createHandler({ ...opts, dataDir, port: server.address().port })(req, res))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try { await fn(server.address().port, dataDir) } finally {
    await new Promise((r) => server.close(r))
    if (opts.dataDir === undefined) rmSync(dataDir, { recursive: true, force: true })
  }
}

test('[vision:tv-serves-the-least] the channel list carries a video\'s id, title, creator and length — and nothing else of the collection', async () => {
  await withServer({}, async (port) => {
    const res = await get(port, '/data/channels.json')
    assert.equal(res.status, 200)
    assert.doesNotMatch(res.body, /PRIVATE|priceCents|sightings|views|notes|kleinanzeigen/, 'no other source, no user zone, no metrics beyond length')
    const data = JSON.parse(res.body)
    assert.equal(data.videos, 3)
    assert.deepEqual(data.channels.map((c) => c.kind), ['all', 'theme', 'length'])
    assert.deepEqual(data.channels[1].videos[0], { v: vid(1), t: 'Video 1', d: 600, c: 'Werkbank' })
    // The page itself last: a streamed file as a test's final request races temp-dir cleanup on Windows.
    assert.match((await get(port, '/')).body, /Stashling TV/)
    assert.equal((await get(port, '/data/channels.json')).status, 200)
  })
})

test('[vision:tv-server-hardening] a television on the LAN: foreign Host refused, GET only, nothing outside public/, frames only from YouTube', async () => {
  await withServer({ host: '0.0.0.0', allowHosts: ['wohnzimmer.box'] }, async (port) => {
    assert.equal((await get(port, '/data/channels.json', { host: `evil.example:${port}` })).status, 421, 'DNS rebinding: an unknown name gets nothing')
    assert.equal((await get(port, '/data/channels.json', { host: `0.0.0.0:${port}` })).status, 421, 'the wildcard bind address is not a name')
    assert.equal((await get(port, '/data/channels.json', { host: `wohnzimmer.box:${port}` })).status, 200)
    assert.equal((await get(port, '/', { method: 'POST' })).status, 405)
    for (const p of ['/../server.mjs', '/%2e%2e/server.mjs', '/..%5cserver.mjs', '/data/items', '/data/graph', '/thumbs/youtube/x']) {
      assert.equal((await get(port, p)).status, 404, p)
    }
    const res = await get(port, '/data/channels.json')
    assert.equal(res.headers['content-security-policy'], CSP)
    assert.match(CSP, /script-src 'self'(;|$)/, 'no remote script: the player is driven by postMessage')
    assert.match(CSP, /frame-src https:\/\/www\.youtube-nocookie\.com https:\/\/www\.youtube\.com(;|$)/)
    assert.equal(res.headers['referrer-policy'], 'strict-origin-when-cross-origin', 'origin only — the embedded player needs it')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
  })
  // The page's own copy of the policy (a static export has no headers) says the same about scripts and frames.
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  assert.match(html, /script-src 'self';/)
  assert.match(html, /frame-src https:\/\/www\.youtube-nocookie\.com https:\/\/www\.youtube\.com;/)
  assert.doesNotMatch(html, /<script[^>]+src="https?:/, 'no remote script tag')
})

test('[vision:tv-like] a like is the one write: only from this page, only JSON, small, only for a video on a channel; kept as an appended line', async () => {
  await withServer({}, async (port, dataDir) => {
    assert.equal((await likeReq(port, { v: vid(1) }, { origin: 'http://evil.example' })).status, 403, 'another page cannot like for you')
    assert.equal((await likeReq(port, { v: vid(1) }, { origin: null })).status, 403, 'no Origin, no like')
    assert.equal((await likeReq(port, `v=${vid(1)}`, { type: 'application/x-www-form-urlencoded' })).status, 415, 'a form post is not a like')
    assert.equal((await likeReq(port, JSON.stringify({ v: vid(1), pad: 'x'.repeat(2000) }))).status, 413)
    assert.equal((await likeReq(port, '{nope')).status, 400)
    assert.equal((await likeReq(port, { v: 'vidNOTONTV1' })).status, 404, 'only a video that is on a channel')
    assert.equal((await likeReq(port, { v: '../../etc' })).status, 404)
    assert.equal((await get(port, '/api/like')).status, 405, 'GET on the like route does nothing')

    const on = await likeReq(port, { v: vid(1) })
    assert.deepEqual([on.status, JSON.parse(on.body)], [200, { v: vid(1), liked: true }], 'no "liked" given: a toggle, here on')
    assert.deepEqual(JSON.parse((await likeReq(port, { v: vid(2), liked: true })).body), { v: vid(2), liked: true })
    assert.deepEqual(JSON.parse((await likeReq(port, { v: vid(1) })).body), { v: vid(1), liked: false }, 'again: off')
    assert.deepEqual(JSON.parse((await get(port, '/data/likes.json')).body), { liked: [vid(2)] })
    const lines = readFileSync(path.join(dataDir, 'tv', 'likes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(lines.map((l) => [l.type, l.v, l.liked]), [['stashling-tv-like', vid(1), true], ['stashling-tv-like', vid(2), true], ['stashling-tv-like', vid(1), false]])
    assert.ok(lines.every((l) => Number.isFinite(l.at)))
    assert.equal((await get(port, '/data/channels.json')).status, 200)
  })
  // A LAN name works when it is allowed and the page came from it.
  await withServer({ host: '0.0.0.0', allowHosts: ['wohnzimmer.box'] }, async (port) => {
    assert.equal((await likeReq(port, { v: vid(3) }, { host: `wohnzimmer.box:${port}`, origin: `http://wohnzimmer.box:${port}` })).status, 200)
    assert.equal((await likeReq(port, { v: vid(3) }, { host: `wohnzimmer.box:${port}`, origin: `http://localhost:${port}` })).status, 403, 'Origin must be the Host it was sent to')
    assert.equal((await get(port, '/data/channels.json')).status, 200)
  })
})

test('[vision:tv-live-sync] following a collect output: the list is rebuilt when the file changes, the first look calls nothing new, a later arrival is channel 2', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stashling-tv-items-'))
  const file = path.join(dir, 'wl.jsonl')
  const line = (n) => JSON.stringify({ type: 'item', id: `youtube:${vid(n)}`, source: 'youtube', sourceId: vid(n), title: `Video ${n}`, byline: { name: 'Werkbank' }, metrics: { durationSec: 300 } })
  writeFileSync(file, [line(1), line(2)].join('\n'))
  let clock = 20_000 * 86_400_000
  try {
    await withServer({ dataDir: null, itemsFile: file, now: () => clock }, async (port) => {
      const a = JSON.parse((await get(port, '/data/channels.json')).body)
      assert.deepEqual([a.videos, a.channels.map((c) => c.kind)], [2, ['all', 'length']])
      // The collector replaces the file: one added, one gone.
      writeFileSync(file, [line(2), line(3)].join('\n'))
      clock += 60_000
      const { utimesSync } = await import('node:fs')
      utimesSync(file, new Date(clock), new Date(clock))
      const b = JSON.parse((await get(port, '/data/channels.json')).body)
      assert.notEqual(b.stamp, a.stamp)
      assert.deepEqual(b.channels.map((c) => [c.n, c.kind, c.videos.map((x) => x.v)]).slice(0, 2), [[1, 'all', [vid(2), vid(3)]], [2, 'fresh', [vid(3)]]])
      assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'stashling-tv', 'seen.json'), 'utf8')), { [vid(1)]: 0, [vid(2)]: 0, [vid(3)]: clock },
        'state next to the items: first sightings, no titles; the one that left is remembered')
      assert.equal((await get(port, '/data/channels.json')).status, 200)
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('[vision:tv-static-export] --export writes the page and the channel list for any file server; no export yet is said, not served empty', async () => {
  const dir = box()
  const out = mkdtempSync(path.join(tmpdir(), 'stashling-tv-out-'))
  try {
    const built = exportStatic(dir, out)
    assert.equal(built.videos, 3)
    for (const f of ['index.html', 'tv.js', 'tv.css', 'lib/channels.js', 'data/channels.json']) assert.ok(existsSync(path.join(out, f)), f)
    assert.doesNotMatch(readFileSync(path.join(out, 'data', 'channels.json'), 'utf8'), /PRIVATE/)
    const empty = mkdtempSync(path.join(tmpdir(), 'stashling-tv-empty-'))
    assert.throws(() => exportStatic(empty, out), /no exports\/latest\.jsonl/)
    await withServer({ dataDir: empty }, async (port) => {
      assert.equal((await get(port, '/data/channels.json')).status, 404)
    })
    rmSync(empty, { recursive: true, force: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
  }
})

test('[vision:tv-channel-votes] a channel vote is a write like the like: only from this page, only a theme channel and its video; "passt nicht" rebuilds the channel without it, 0 takes it back', async () => {
  await withServer({}, async (port, dataDir) => {
    const voteReq = (body, opts = {}) => get(port, '/api/vote', { method: 'POST', headers: { origin: opts.origin ?? `http://localhost:${port}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const theme = () => get(port, '/data/channels.json').then((r) => JSON.parse(r.body).channels.find((c) => c.kind === 'theme'))
    const before = await theme()
    assert.equal(before.videos.length, 3)
    assert.equal((await voteReq({ channel: before.id, v: vid(1), vote: -1 }, { origin: 'http://evil.example' })).status, 403)
    assert.equal((await voteReq({ channel: before.id, v: vid(1), vote: 5 })).status, 400)
    assert.equal((await voteReq({ channel: 'theme:nope', v: vid(1), vote: -1 })).status, 404)
    assert.equal((await voteReq({ channel: 'length:short', v: vid(1), vote: -1 })).status, 422, 'a length channel is a fact, not a guess')
    assert.equal((await voteReq({ channel: before.id, v: 'vidNOTONTV1', vote: -1 })).status, 404)
    assert.equal((await get(port, '/api/vote')).status, 405)

    assert.deepEqual(JSON.parse((await voteReq({ channel: before.id, v: vid(2), vote: 1 })).body), { channel: before.id, v: vid(2), vote: 1 })
    assert.equal((await voteReq({ channel: before.id, v: vid(1), vote: -1 })).status, 200)
    const after = await theme()
    assert.deepEqual(after.videos.map((x) => x.v).sort(), [vid(2), vid(3)], 'voted off at the next build')
    assert.deepEqual(JSON.parse((await get(port, '/data/votes.json')).body).votes.map((x) => [x.channel, x.v, x.vote]).sort(),
      [[before.id, vid(1), -1], [before.id, vid(2), 1]])
    // Taken back: the video is no longer on the channel, and may still be voted on to undo it.
    assert.equal((await voteReq({ channel: before.id, v: vid(1), vote: 0 })).status, 200)
    assert.equal((await theme()).videos.length, 3, 'back on the channel')
    const lines = readFileSync(path.join(dataDir, 'tv', 'votes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(lines.map((l) => [l.type, l.kind, l.name, l.vote]), [
      ['stashling-tv-vote', 'theme', 'Werkstatt', 1], ['stashling-tv-vote', 'theme', 'Werkstatt', -1], ['stashling-tv-vote', 'theme', 'Werkstatt', 0]],
    'each line names the channel as the viewer saw it: labelled data that outlives a regrouping')
  })
})