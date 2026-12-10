/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { readBundle, openSink, writeBundle } from './jsonl.js'
import { shouldAccept, mergeBundle } from '../../core/src/interchange.js'
import { plural, table } from './format.js'
import { UsageError, EXIT } from './errors.js'

/** The store `--into` names, or an empty one when it does not exist yet. */
export async function readStore(into) {
  return into && existsSync(into)
    ? readBundle(into)
    : { meta: null, items: [], attrs: [], signals: [] }
}

/**
 * Decide and merge, without writing: the one import path every command shares (`import`,
 * `tabs --into`). Returns `{ refused:true, … }` for a stale snapshot of this same store.
 */
export function planImport(store, incoming, { force = false } = {}) {
  const localGeneration = Number(store.meta?.generation) || 0
  const incomingGeneration = Number(incoming.meta?.generation) || 0
  if (!force && !shouldAccept({ generation: localGeneration, lineage: store.meta?.lineage }, incoming.meta)) {
    return { refused: true, localGeneration, incomingGeneration }
  }
  return {
    refused: false,
    localGeneration,
    incomingGeneration,
    // A store that has never been written adopts a lineage of its own, so that later snapshots
    // OF IT are recognisable as such. Files from elsewhere carry their own and merge freely.
    lineage: store.meta?.lineage ?? `store:${randomUUID()}`,
    generation: Math.max(localGeneration, incomingGeneration) + 1,
    merged: mergeBundle(store, incoming),
  }
}

/** Write a planned import to the store, atomically (jsonl.js rule 2). */
export async function writeStore(into, store, incoming, plan, io) {
  const sink = openSink(into, io)
  const written = await writeBundle(sink, {
    items: plan.merged.items,
    attrs: plan.merged.attrs,
    signals: [...(store.signals ?? []), ...(incoming.signals ?? [])],
    meta: { generation: plan.generation, lineage: plan.lineage },
  })
  await sink.end()
  return written
}

export default {
  name: 'import',
  summary: 'merge an interchange file into a store, without deleting anything',
  usage: 'stashling import <file.jsonl> [--into <store.jsonl>] [--force]',
  options: { into: { type: 'string' }, force: { type: 'boolean' }, json: { type: 'boolean' } },
  help: `IMPORT IS NOT DESTRUCTIVE. Items present in the store but absent from the incoming file
survive. This is the whole point: the one importer in the tools this design came from cleared its
store first, so importing a filtered export permanently deleted every record and annotation not
in that file, with no prompt and no undo.

Merge policy is the zone rule, not a new invention:
  facets / ext / raw   incoming replaces
  user                 incoming keys merge ON TOP of local ones, deleting nothing
  times.firstSeenAt    the EARLIER of the two wins
  sightings            the LARGER wins
  attrs                stamped source:"import", so they can never outrank the user

A payload whose generation is not newer than the store's is REFUSED, so a stale file cannot
silently roll your collection back. --force overrides that.`,

  async run({ values, positionals, io }) {
    const file = positionals[0]
    if (!file) throw new UsageError('an interchange file is required', { hint: 'usage: stashling import <file.jsonl>' })

    const incoming = await readBundle(file)
    if (!incoming.items.length && !incoming.attrs.length && incoming.errorCount) {
      throw new UsageError(`${file} does not look like an interchange file`, {
        hint: `${incoming.errorCount} of ${incoming.lines} lines failed to parse`,
      })
    }

    const store = await readStore(values.into)
    const plan = planImport(store, incoming, { force: values.force })

    if (plan.refused) {
      io.err('stashling: refusing a stale snapshot of this same store — incoming generation '
        + `${plan.incomingGeneration} is not newer than the store's ${plan.localGeneration}\n`)
      if (!incoming.meta?.lineage) {
        io.err('  (the incoming file declares no lineage, so it is read as possibly being a\n'
          + '   snapshot of this store rather than a separate collection)\n')
      }
      io.err('  pass --force to import it anyway\n')
      return EXIT.FAILURE
    }

    const { merged } = plan

    io.out(table(
      ['', 'items', 'attrs'],
      [
        ['store before', String(store.items.length), String(store.attrs.length)],
        ['incoming', String(incoming.items.length), String(incoming.attrs.length)],
        ['store after', String(merged.items.length), String(merged.attrs.length)],
      ],
      ['left', 'right', 'right'],
    ))
    io.out(`\n${merged.added} added, ${merged.merged} merged, `
      + `${store.items.length - merged.merged} untouched.\n`)

    if (incoming.errorCount) {
      io.err(`${incoming.errorCount} malformed ${plural(incoming.errorCount, 'line')} skipped `
        + `(first at line ${incoming.errors[0]?.line})\n`)
    }
    if (incoming.unknown.length) {
      io.out(`${incoming.unknown.length} record(s) of unknown type ignored by contract — `
        + 'that is how the format grows without breaking old readers.\n')
    }

    if (!values.into) {
      io.out('\n(dry run — pass --into <store.jsonl> to write the result)\n')
      return EXIT.OK
    }

    const written = await writeStore(values.into, store, incoming, plan, io)
    io.out(`wrote ${plural(written, 'record')} to ${values.into} (generation ${plan.generation})\n`)
    return EXIT.OK
  },
}
