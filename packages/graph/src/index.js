/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @stashling/graph — the knowledge graph over a Stashling collection.
 *
 * Pure, deterministic, dependency-free, and model-free: it runs in Node on the edge box, in a
 * browser and in an MV3 worker, and needs neither an LLM nor embeddings. See
 * docs/decisions/0008-knowledge-graph.md for what it is and what it deliberately is not.
 */

export { GRAPH_VERSION, DEFAULTS, DEFAULT_WEIGHTS, buildGraph, featuresOf, orgOf, headTerms, adjacency, related, explain } from './graph.js'
export { STOPWORDS, tokenize, textOf, tfidf, cosine, sharedTerms, topRelated, topTerms, boilerplateOf, foldTerm,
  WEAK_TERMS, MEDIUM_TERMS, TIER_TERMS, isWeakTerm, isMeasureTerm, isModelTerm, nameEvidence, camelForms, termKey, relateTokens,
  creatorBoilerplateTerms, joinSplitNames, titleBigrams } from './text.js'
export { byTag, communities, communityIndex, themeOf, MISC, CLUSTER } from './cluster.js'
export { pickStack, stackScore, stackItemOf, relevance, HALF_LIFE_DAYS } from './triage.js'
export { contextOnSight, newConnections, bridges, mmr, edgeSimilarity, serendipity, emergingConcepts, digest } from './discover.js'
export { prng, goldenScore, hiddenTagRecovery, coverage, judgmentScore } from './evaluate.js'
export { toSidecar, fromSidecar, toJsonLd, toMarkdown } from './serialize.js'
