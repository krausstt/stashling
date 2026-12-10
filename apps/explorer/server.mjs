#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serves the explorer and the box's data to a browser. Zero dependencies, read-only.
 *
 *   node server.mjs --data /var/lib/stashling [--host 127.0.0.1] [--port 8740] [--allow-host name]
 *
 * It serves six things the edge-linux driver writes and nothing else:
 *   /data/items          exports/latest.jsonl      the collection (slim interchange)
 *   /data/events         history/events-*.jsonl    what changed, oldest first
 *   /data/graph          graph/graph.json          the knowledge graph sidecar (derived, optional)
 *   /data/market         market/market.json        the Kleinanzeigen market sidecar (derived, optional)
 *   /data/thumbs-index   thumbs/<source>/          picture counts per cached source (no file names)
 *   /thumbs/S/ID         thumbs/S/ID.{webp,jpg,…}  the picture cache
 *
 * THE THREAT MODEL IS THE BOX ITSELF. It holds every session cookie you have, and it runs a
 * Chrome that visits whatever your lists link to. So:
 *
 *   - Bound to 127.0.0.1 by default and reached through the same SSH tunnel as VNC.
 *   - The Host header is checked, not just the bind address. A page in that Chrome can point a
 *     domain it controls at 127.0.0.1 (DNS rebinding) and read a localhost server as if it were
 *     same-origin. Only the names this server was told about are answered.
 *   - GET and HEAD only; no directory listings; every path resolved and checked against its
 *     root; a strict Content-Security-Policy so a hostile title cannot run script even if a
 *     rendering bug let it into the page.
 */

import { createServer } from 'node:http'
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(HERE, 'public')

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.avif': 'image/avif',
}
const THUMB_EXTS = ['webp', 'jpg', 'png', 'gif', 'avif']

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  // Remote https images are the fallback for an uncached thumbnail; data: for the inline SVG chart.
  "img-src 'self' https: data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

/** Same rule as hosts/edge-linux/driver/thumbs.mjs, which wrote the files. Keep them in step. */
const safe = (s) => String(s ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)

function within(root, p) {
  const r = path.resolve(root)
  const f = path.resolve(p)
  return f === r || f.startsWith(r + path.sep)
}

/**
 * @param {object} opts `{ dataDir, port, host, allowHosts }`
 * @returns {(req, res) => void}
 */
export function createHandler({ dataDir, port = 8740, host = '127.0.0.1', allowHosts = [] }) {
  const allowed = new Set([
    `localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `${host}:${port}`,
    ...allowHosts.map((h) => (h.includes(':') && !h.startsWith('[') ? h : `${h}:${port}`)),
  ].map((h) => h.toLowerCase()))

  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'content-type': type, ...baseHeaders, ...extra })
    res.end(body)
  }
  const baseHeaders = {
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
  }

  const sendFile = (res, file, extra = {}) => {
    const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
    res.writeHead(200, { 'content-type': type, 'content-length': statSync(file).size, ...baseHeaders, ...extra })
    createReadStream(file).pipe(res)
  }

  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', undefined, { allow: 'GET, HEAD' })
    if (!allowed.has(String(req.headers.host ?? '').toLowerCase())) {
      return send(res, 421, 'unknown host — start the server with --allow-host for this name')
    }

    let pathname
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname) } catch { return send(res, 400, 'bad url') }

    if (pathname === '/data/items') {
      const file = path.join(dataDir, 'exports', 'latest.jsonl')
      return existsSync(file)
        ? sendFile(res, file, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' })
        : send(res, 404, 'no exports/latest.jsonl yet — has a sweep run?')
    }

    if (pathname === '/data/graph') {
      // The knowledge graph sidecar the box rebuilds after every sweep. Optional: without it the
      // explorer still works, it just has no connections to show.
      // The slim view when the box wrote one (graphstep.mjs viewOf), else the full sidecar.
      const view = path.join(dataDir, 'graph', 'view.json')
      const file = existsSync(view) ? view : path.join(dataDir, 'graph', 'graph.json')
      return existsSync(file)
        ? sendFile(res, file, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        : send(res, 404, 'no graph/graph.json yet')
    }

    if (pathname === '/data/market') {
      // The Kleinanzeigen market sidecar: product groups, scores, ratings, alerts. Optional like the
      // graph: without it the explorer shows the collection, minus the market view.
      const file = path.join(dataDir, 'market', 'market.json')
      return existsSync(file)
        ? sendFile(res, file, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        : send(res, 404, 'no market/market.json yet')
    }

    if (pathname === '/data/events') {
      const dir = path.join(dataDir, 'history')
      const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^events-\d{4}-\d{2}\.jsonl$/.test(f)).sort() : []
      const body = files.map((f) => readFileSync(path.join(dir, f), 'utf8')).join('')
      return send(res, 200, body, 'application/x-ndjson; charset=utf-8', { 'cache-control': 'no-store' })
    }

    if (pathname === '/data/thumbs-index') {
      // Which sources the picture cache holds, and how many pictures each: counts only, never a
      // file name, so the page can skip the cache for a source it does not cover (one 404 per
      // card otherwise).
      const root = path.join(dataDir, 'thumbs')
      const sources = {}
      if (existsSync(root)) {
        for (const d of readdirSync(root, { withFileTypes: true })) {
          if (!d.isDirectory() || safe(d.name) !== d.name) continue
          const n = readdirSync(path.join(root, d.name)).filter((f) => THUMB_EXTS.includes(path.extname(f).slice(1).toLowerCase())).length
          if (n) sources[d.name] = n
        }
      }
      return send(res, 200, JSON.stringify({ type: 'stashling-thumbs-index', version: 1, sources }), 'application/json; charset=utf-8', { 'cache-control': 'no-store' })
    }

    const thumb = /^\/thumbs\/([^/]+)\/([^/]+)$/.exec(pathname)
    if (thumb) {
      const base = path.join(dataDir, 'thumbs', safe(thumb[1]), safe(thumb[2]))
      for (const ext of THUMB_EXTS) {
        const f = `${base}.${ext}`
        if (within(path.join(dataDir, 'thumbs'), f) && existsSync(f)) return sendFile(res, f, { 'cache-control': 'max-age=86400' })
      }
      return send(res, 404, 'not cached')
    }

    const rel = pathname === '/' ? 'index.html' : pathname.slice(1)
    const file = path.join(PUBLIC, rel)
    if (!within(PUBLIC, file) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, 'not found')
    return sendFile(res, file, { 'cache-control': 'no-cache' })
  }
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      data: { type: 'string', default: '/var/lib/stashling' },
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '8740' },
      'allow-host': { type: 'string', multiple: true, default: [] },
    },
  })
  const port = Number.parseInt(values.port, 10)
  const handler = createHandler({ dataDir: values.data, port, host: values.host, allowHosts: values['allow-host'] })
  createServer(handler).listen(port, values.host, () => {
    console.log(`stashling explorer on http://${values.host}:${port}/  (data: ${values.data})`)
    if (values.host !== '127.0.0.1' && values.host !== 'localhost') {
      console.log('  WARNING: not bound to localhost. Anyone who can reach this address can read your collection.')
    }
  })
}

// Resolved real paths: a symlinked install compared as strings would never run, and exit 0.
const invokedDirectly = () => {
  try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
}
if (invokedDirectly()) main(process.argv.slice(2))
