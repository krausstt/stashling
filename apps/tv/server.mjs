#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stashling TV: serves the television page and the channel list it plays. Zero dependencies.
 *
 *   node server.mjs --data /var/lib/stashling [--host 127.0.0.1] [--port 8750] [--allow-host name]
 *   node server.mjs --items wl.jsonl [--graph graph/view.json] [--state dir]   follow a collect output
 *   node server.mjs --data <dir> --export <outDir>                              a static copy, then exit
 *
 * INPUTS. Either the box (`--data`: exports/latest.jsonl and graph/view.json), or any jsonl of
 * YouTube items (`--items`), typically the file `stashling collect <Watch Later> --every 10`
 * keeps replacing. Whichever it is, the channel list is rebuilt when the file changes on disk,
 * and the page polls for it: add a video to Watch Later and it is on television one read later.
 *
 * STATE (`--state`, default <data>/tv or next to --items): two small files this server writes.
 *   seen.json     when each video was first seen, so channel 2 can show what is new (the dates
 *                 stay here; the channel list does not carry them)
 *   likes.jsonl   every like and unlike from the remote, appended: {v, liked, at}
 *   votes.jsonl   every channel vote from the guide, appended: {channel, kind, name, v, vote, at}
 *                 (vote 1 "passt", -1 "passt nicht", 0 withdrawn). A -1 takes the video off that
 *                 theme channel at the next build; the whole file is the labelled data a better
 *                 grouping is to be measured and tuned against.
 *
 * WHY ITS OWN SERVER. The explorer is reached through an SSH tunnel and serves the whole
 * collection. A television cannot tunnel, so this server may be bound to the LAN — and
 * therefore serves the least it can: per video the id, the title, the channel name and the
 * length. No other source's items, no sightings, no user zone. Whoever can reach this port can
 * read your Watch Later titles, and like or unlike them in Stashling — and that is all.
 *
 *   - Bound to 127.0.0.1 by default. For a stick: --host 0.0.0.0 --allow-host <the name or
 *     address the stick types>. The Host header is checked either way (DNS rebinding).
 *   - GET and HEAD, plus exactly two POSTs: /api/like and /api/vote. Each must come from this
 *     page (Origin equal to the Host), carry JSON of at most 1 KB, and name a video that is on
 *     this television (a vote also a theme channel). Each appends one line to its file; neither
 *     can change anything else or fetch anything.
 *   - CSP: scripts and styles from here only; frames only from YouTube's embed hosts; thumbnails
 *     only from i.ytimg.com. The page drives the player by postMessage and loads no remote script.
 *   - A referrer IS sent (origin only): YouTube's embedded player refuses to play without one.
 */

import { createServer } from 'node:http'
import { appendFileSync, cpSync, createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buildChannels, freshSet, remember, VOTABLE, voteKey } from './public/lib/channels.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(HERE, 'public')
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const MAX_BODY = 1024

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
}

/** Keep in step with the <meta> copy in public/index.html, which is what a static export has. */
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' https://i.ytimg.com data:",
  "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

function within(root, p) {
  const r = path.resolve(root)
  const f = path.resolve(p)
  return f === r || f.startsWith(r + path.sep)
}

/** A file's YouTube item lines. A torn or foreign line is skipped, not fatal. */
function readItems(file) {
  const out = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const rec = JSON.parse(line)
      if (rec?.source === 'youtube' && rec.sourceId) out.push(rec)
    } catch { /* skip */ }
  }
  return out
}

const mtime = (f) => (f && existsSync(f) ? statSync(f).mtimeMs : 0)

/** Where the inputs and the state are, from the command line's choices. */
export function resolveInputs({ dataDir = null, itemsFile = null, graphFile = null, stateDir = null } = {}) {
  const items = itemsFile ?? (dataDir ? path.join(dataDir, 'exports', 'latest.jsonl') : null)
  let graph = graphFile
  if (!graph && dataDir) {
    const view = path.join(dataDir, 'graph', 'view.json')
    graph = existsSync(view) ? view : path.join(dataDir, 'graph', 'graph.json')
  }
  const state = stateDir ?? (dataDir ? path.join(dataDir, 'tv') : items ? path.join(path.dirname(items), 'stashling-tv') : null)
  return { items, graph, state }
}

/**
 * The channel list, rebuilt when the items or the graph change on disk.
 * @returns {() => ({ body: string, data: object } | null)} null when there is no items file yet
 */
export function channelSource(inputs, { now = () => Date.now() } = {}) {
  const { items, graph, state } = resolveInputs(inputs)
  const seenFile = state ? path.join(state, 'seen.json') : null
  const votesFile = state ? path.join(state, 'votes.jsonl') : null
  let seen = new Map()
  try { if (seenFile && existsSync(seenFile)) seen = new Map(Object.entries(JSON.parse(readFileSync(seenFile, 'utf8')))) } catch { seen = new Map() }
  let cache = null
  return () => {
    if (!items || !existsSync(items)) return null
    // The day is part of the stamp: "new" expires by date even if no file changes.
    // Votes are part of it too; their size as well as their time, as two votes may share a millisecond.
    const votesSize = votesFile && existsSync(votesFile) ? statSync(votesFile).size : 0
    const stamp = `${mtime(items)}|${mtime(graph)}|${mtime(votesFile)}:${votesSize}|${Math.floor(now() / 86_400_000)}`
    if (cache?.stamp === stamp) return cache
    let g = null
    try { g = graph && existsSync(graph) ? JSON.parse(readFileSync(graph, 'utf8')) : null } catch { g = null }
    const list = readItems(items)
    const ids = buildChannels(list, null).channels[0]?.videos.map((x) => x.v) ?? []
    seen = remember(seen, ids, now())
    if (seenFile) {
      try {
        mkdirSync(state, { recursive: true })
        writeFileSync(`${seenFile}.tmp`, JSON.stringify(Object.fromEntries(seen)))
        renameSync(`${seenFile}.tmp`, seenFile)
      } catch { /* a convenience: without it "new" restarts with the server */ }
    }
    const built = buildChannels(list, g, { fresh: freshSet(seen, now()), votes: readVotes(votesFile) })
    const data = { ...built, builtAt: now() }
    cache = { stamp, data, body: JSON.stringify(data) }
    return cache
  }
}

/** The likes as they stand: replay of likes.jsonl, the last word per video wins. */
export function readLikes(file) {
  const liked = new Map()
  if (!file || !existsSync(file)) return liked
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const r = JSON.parse(line)
      if (VIDEO_ID.test(r?.v ?? '')) liked.set(r.v, Boolean(r.liked))
    } catch { /* a torn last line */ }
  }
  return liked
}

/** The channel votes as they stand: replay of votes.jsonl, the last word per channel and video wins. */
export function readVotes(file) {
  const votes = new Map()
  if (!file || !existsSync(file)) return votes
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const r = JSON.parse(line)
      if (!VIDEO_ID.test(r?.v ?? '') || typeof r.channel !== 'string') continue
      const k = voteKey(r.channel, r.v)
      if (r.vote === 1 || r.vote === -1) votes.set(k, r.vote); else votes.delete(k)
    } catch { /* a torn last line */ }
  }
  return votes
}

export function createHandler({ dataDir = null, itemsFile = null, graphFile = null, stateDir = null, port = 8750, host = '127.0.0.1', allowHosts = [], now = () => Date.now() }) {
  const allowed = new Set([
    `localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`,
    ...(host === '0.0.0.0' || host === '::' ? [] : [`${host}:${port}`]),
    ...allowHosts.map((h) => (h.includes(':') && !h.startsWith('[') ? h : `${h}:${port}`)),
  ].map((h) => h.toLowerCase()))
  const inputs = { dataDir, itemsFile, graphFile, stateDir }
  const channels = channelSource(inputs, { now })
  const { state } = resolveInputs(inputs)
  const likesFile = state ? path.join(state, 'likes.jsonl') : null
  const votesFile = state ? path.join(state, 'votes.jsonl') : null

  const baseHeaders = {
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    // Origin only, and only because the embedded player needs to know who embeds it.
    'referrer-policy': 'strict-origin-when-cross-origin',
    'cross-origin-resource-policy': 'same-origin',
  }
  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'content-type': type, ...baseHeaders, ...extra })
    res.end(body)
  }
  const json = (res, status, obj) => send(res, status, JSON.stringify(obj), TYPES['.json'], { 'cache-control': 'no-store' })

  /** A POST from this page: same origin, JSON, at most 1 KB — see the header comment. */
  const postJson = (req, res, hostHeader, handle) => {
    if (req.headers.origin !== `http://${hostHeader}` && req.headers.origin !== `https://${hostHeader}`) {
      return json(res, 403, { error: 'only this page may post' })
    }
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return json(res, 415, { error: 'json only' })
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) { req.resume(); return json(res, 413, { error: 'too large' }) }
    let body = ''
    let tooBig = false
    req.setEncoding('utf8')
    // Past the limit the rest is read and dropped, never kept, and answered with 413.
    req.on('data', (c) => { if (tooBig) return; body += c; if (body.length > MAX_BODY) { tooBig = true; body = '' } })
    req.on('end', () => {
      if (tooBig) return json(res, 413, { error: 'too large' })
      let msg
      try { msg = JSON.parse(body) } catch { return json(res, 400, { error: 'bad json' }) }
      return handle(msg)
    })
    req.on('error', () => {})
  }
  const append = (res, file, rec) => {
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      appendFileSync(file, `${JSON.stringify(rec)}\n`)
      return true
    } catch (err) {
      json(res, 500, { error: `cannot write: ${err.code ?? err.message}` })
      return false
    }
  }

  /** POST /api/like {v, liked?} — no "liked" toggles. */
  const like = (req, res, hostHeader) => postJson(req, res, hostHeader, (msg) => {
    const v = String(msg?.v ?? '')
    const c = channels()
    const known = c?.data.channels[0]?.videos.some((x) => x.v === v)
    if (!VIDEO_ID.test(v) || !known) return json(res, 404, { error: 'not a video on this television' })
    if (!likesFile) return json(res, 503, { error: 'no state directory' })
    const liked = msg.liked === undefined ? !readLikes(likesFile).get(v) : Boolean(msg.liked)
    if (append(res, likesFile, { type: 'stashling-tv-like', v, liked, at: now() })) json(res, 200, { v, liked })
  })

  /**
   * POST /api/vote {channel, v, vote: 1 | -1 | 0}. The channel must be a theme channel of this
   * build and the video on it — or, to take back a "passt nicht", voted off it before.
   */
  const vote = (req, res, hostHeader) => postJson(req, res, hostHeader, (msg) => {
    const v = String(msg?.v ?? '')
    const id = String(msg?.channel ?? '')
    const value = msg?.vote
    if (![1, -1, 0].includes(value)) return json(res, 400, { error: 'vote is 1, -1 or 0' })
    const data = channels()?.data
    const ch = data?.channels.find((c) => c.id === id)
    if (!ch) return json(res, 404, { error: 'no such channel' })
    if (!VOTABLE.has(ch.kind)) return json(res, 422, { error: 'only theme channels are voted on' })
    const onIt = ch.videos.some((x) => x.v === v)
    const wasOff = readVotes(votesFile).get(voteKey(id, v)) === -1 && data.channels[0]?.videos.some((x) => x.v === v)
    if (!VIDEO_ID.test(v) || !(onIt || wasOff)) return json(res, 404, { error: 'not a video on this channel' })
    if (!votesFile) return json(res, 503, { error: 'no state directory' })
    if (append(res, votesFile, { type: 'stashling-tv-vote', channel: id, kind: ch.kind, name: ch.name, v, vote: value, at: now() })) {
      json(res, 200, { channel: id, v, vote: value })
    }
  })

  return (req, res) => {
    const hostHeader = String(req.headers.host ?? '').toLowerCase()
    if (!allowed.has(hostHeader)) {
      return send(res, 421, 'unknown host — start the server with --allow-host for this name')
    }
    let pathname
    // decodeURI leaves an encoded slash encoded; `within` below is what keeps a path inside public/.
    try { pathname = decodeURI(new URL(req.url, 'http://x').pathname) } catch { return send(res, 400, 'bad url') }

    if (pathname === '/api/like' || pathname === '/api/vote') {
      if (req.method !== 'POST') return send(res, 405, 'method not allowed', undefined, { allow: 'POST' })
      return (pathname === '/api/like' ? like : vote)(req, res, hostHeader)
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', undefined, { allow: 'GET, HEAD' })

    if (pathname === '/data/channels.json') {
      const c = channels()
      return c
        ? send(res, 200, c.body, TYPES['.json'], { 'cache-control': 'no-store' })
        : send(res, 404, 'no items yet — has a sweep (or `stashling collect --every`) written the file?')
    }
    if (pathname === '/data/votes.json') {
      const votes = [...readVotes(votesFile)].map(([k, value]) => {
        const i = k.lastIndexOf('|')
        return { channel: k.slice(0, i), v: k.slice(i + 1), vote: value }
      })
      return json(res, 200, { votes })
    }
    if (pathname === '/data/likes.json') {
      const liked = [...readLikes(likesFile)].filter(([, on]) => on).map(([v]) => v)
      return json(res, 200, { liked })
    }

    const rel = pathname === '/' ? 'index.html' : pathname.slice(1)
    const file = path.join(PUBLIC, rel)
    if (!within(PUBLIC, file) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, 'not found')
    const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    res.writeHead(200, { 'content-type': type, 'content-length': statSync(file).size, 'cache-control': 'no-cache', ...baseHeaders })
    return createReadStream(file).pipe(res)
  }
}

/**
 * A static copy: the page plus data/channels.json, for any file server (a Raspberry Pi Zero W
 * with `python3 -m http.server`, where Node is not at home). Stale until exported again; it
 * takes no likes (a file server answers a POST with an error, and the page says so).
 */
export function exportStatic(inputs, outDir) {
  const c = channelSource(typeof inputs === 'string' ? { dataDir: inputs } : inputs)()
  if (!c) throw new Error('no items file — no exports/latest.jsonl (or --items) to export')
  mkdirSync(path.join(outDir, 'data'), { recursive: true })
  cpSync(PUBLIC, outDir, { recursive: true })
  writeFileSync(path.join(outDir, 'data', 'channels.json'), c.body)
  return c.data
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      data: { type: 'string' },
      items: { type: 'string' },
      graph: { type: 'string' },
      state: { type: 'string' },
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '8750' },
      'allow-host': { type: 'string', multiple: true, default: [] },
      export: { type: 'string' },
    },
  })
  const inputs = {
    dataDir: values.data ?? (values.items ? null : '/var/lib/stashling'),
    itemsFile: values.items ?? null,
    graphFile: values.graph ?? null,
    stateDir: values.state ?? null,
  }
  if (values.export) {
    const built = exportStatic(inputs, values.export)
    console.log(`stashling tv: wrote ${values.export} (${built.channels.length} channels, ${built.videos} videos)`)
    return
  }
  const port = Number.parseInt(values.port, 10)
  const handler = createHandler({ ...inputs, port, host: values.host, allowHosts: values['allow-host'] })
  const r = resolveInputs(inputs)
  createServer(handler).listen(port, values.host, () => {
    console.log(`stashling tv on http://${values.host}:${port}/`)
    console.log(`  items: ${r.items}${r.graph ? `\n  graph: ${r.graph}` : ''}\n  state: ${r.state}`)
    if (values.host !== '127.0.0.1' && values.host !== 'localhost') {
      console.log('  Not bound to localhost: anyone on this network can read your Watch Later titles and like them in Stashling.')
      if (!values['allow-host'].length) console.log('  No --allow-host given: only localhost names are answered. Add the address the TV uses.')
    }
  })
}

const invokedDirectly = () => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
}
if (invokedDirectly()) main(process.argv.slice(2))
