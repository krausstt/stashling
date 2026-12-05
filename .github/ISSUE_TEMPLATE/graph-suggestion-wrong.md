---
name: A connection is wrong, or one is missing
about: The second brain suggested something that makes no sense, or missed something obvious
title: '[graph] '
labels: graph-quality
---

## ⚠️ Please do not paste your real items

Your collection is what you watch, buy, read and want. Describe the two items by their
**shape** — invented titles that behave the same way — not by copying them. See
[docs/SDLC.md](../../docs/SDLC.md#when-the-graph-is-wrong).

## Which way is it wrong

- [ ] **Suggested, but unrelated** — a false connection (this is the worse kind)
- [ ] **Related, but not suggested** — a missed connection

## The two items, invented

| | Item A | Item B |
|---|---|---|
| source (youtube, makerworld, kleinanzeigen, openbrowsertabs) | | |
| title (invented, same shape) | | |
| tags / categories | | |
| creator / organisation, if any | | |

## What the explorer said

The "Verbindungen" panel says **why** for every connection. Paste the why line(s), for example
`gemeinsames Thema: filament, trocknen`:

```
```

## Why it is wrong

What do the two have in common that misled the graph, or what do they share that it did not
see? One sentence is enough — it usually names the fix.

## The golden pair

If you can, propose the pair for `packages/graph/bench/golden.js`, in its shape — a source and a
title pattern for each side, and whether they belong together:

```js
{ a: ['youtube', /^Invented title A$/], b: ['openbrowsertabs', /^Invented title B$/], related: true, why: 'one line' }
// related: false for a pair that must never be suggested
```

The two items must also exist in the synthetic corpus the bench reads (`packages/graph/bench/corpus.js`).
