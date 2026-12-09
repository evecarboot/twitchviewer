// Event clustering, cross-broadcast dedup, novelty/material-change detection,
// and correction handling. All deterministic and explainable.
//
// Key honesty constraints from the milestone:
//  - headlines may be delayed or repeated: repetition is NOT confirmation
//    unless it is freshly observed on an independent source
//  - tickers may be stale: repeated identical text never creates events
//  - sources must be independent: same-network channels don't confirm each other
//  - corrections are explicit: detected via correction language or material
//    rewrite of an existing headline on the same channel
import { significantTokens, jaccard, normalizeText } from './util.mjs';

// Channels that share editorial control — they cannot independently confirm
// each other. Best-effort, documented in score_meta.
const NETWORK_GROUPS = [
  ['cnbc-international', 'cnbc-africa'],
  ['abc-australia', 'abc-news-live'], // both ABC-branded, though different countries — conservative grouping
];

export function independentOf(a, b) {
  if (a === b) return false;
  for (const g of NETWORK_GROUPS) {
    if (g.includes(a) && g.includes(b)) return false;
  }
  return true;
}

const CORRECTION_RE = /\b(correction|corrected|clarification|clarifies|revises|revised|retraction|not .{1,30} but|update:)\b/;
const CLUSTER_THRESHOLD = 0.42;   // Jaccard on significant tokens — tuned for cross-channel headline rewording
const REPEAT_THRESHOLD = 0.75;    // near-identical restatement
const MATERIAL_NEW_TOKEN_RATIO = 0.34; // fraction of tokens not in cluster vocabulary => material change

export function isCorrectionText(text) {
  return CORRECTION_RE.test(' ' + normalizeText(text) + ' ');
}

// Decide how a new observation relates to the active event set.
// Returns {type: 'new-event'} |
//         {type: 'repeat', event} |
//         {type: 'update', event, materiality, newTokens} |
//         {type: 'correction', event}
export function relateObservation(obs, activeEvents) {
  const obsTokens = significantTokens(obs.cleanedText);
  if (!obsTokens.length) return { type: 'noise' };

  let best = null, bestSim = 0;
  for (const ev of activeEvents) {
    const evTokens = significantTokens(ev.canonicalHeadline);
    const sim = jaccard(obsTokens, evTokens);
    if (sim > bestSim) { bestSim = sim; best = ev; }
  }

  if (!best || bestSim < CLUSTER_THRESHOLD) {
    return { type: 'new-event', tokens: obsTokens };
  }

  const correction = isCorrectionText(obs.cleanedText);
  const evTokens = new Set(significantTokens(best.canonicalHeadline));
  const newTokens = obsTokens.filter((t) => !evTokens.has(t));
  const materiality = obsTokens.length ? newTokens.length / obsTokens.length : 0;

  if (correction && best.sources.includes(obs.channel)) {
    return { type: 'correction', event: best, similarity: bestSim };
  }

  // A sighting on a channel not yet in the source list is ALWAYS evaluated as
  // potential confirmation first — cross-broadcast restatement is meaningful
  // evidence even when worded near-identically (simulcast wires). Independence
  // is decided separately: same-network restates don't earn confirmation.
  const isNewSource = !best.sources.includes(obs.channel);

  if (materiality >= MATERIAL_NEW_TOKEN_RATIO) {
    return { type: 'update', event: best, materiality, newTokens, similarity: bestSim };
  }

  if (isNewSource) {
    return { type: 'cross-source', event: best, similarity: bestSim, independent: independentOf(obs.channel, best.sources[0]) };
  }

  if (bestSim >= REPEAT_THRESHOLD && newTokens.length === 0) {
    return { type: 'repeat', event: best, similarity: bestSim };
  }

  return { type: 'repeat', event: best, similarity: bestSim };
}

// Merge-new-info headline construction: prefer the longer/more informative of
// the existing canonical headline and the update text, keeping provenance
// visible in score_meta rather than silently rewriting.
export function chooseCanonical(existing, candidate) {
  const normE = existing.trim();
  const normC = candidate.trim();
  if (normC.length > normE.length * 1.25) return normC;
  return normE;
}

export { significantTokens, jaccard, normalizeText };
