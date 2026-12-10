---
name: A promise is not kept
about: A module does not do what its vision says, or a criterion is missing from the registry
title: '[vision] '
labels: vision-gap
---

## Which promise

- **Criterion id** (from `npm run vision`, or "none — it is missing"):
- **Module:**

[docs/VISION.md](../../docs/VISION.md) says what each module promises and how the scorecard
checks it.

## What happens instead

What did you do, what did you expect, what happened? Numbers beat adjectives: rows seen vs
rows kept, coverage percentages, the reason the box logged (`parsed-short`, `needs-human`, …).

## Can a test show it?

- [ ] Yes, offline — describe the synthetic input that shows it
- [ ] Only on a real page, a real browser or the box — say what you ran, **without** attaching
      the page or any personal data

## Proposed criterion (if one is missing)

```json
{ "id": "", "status": "open", "criterion": "" }
```
