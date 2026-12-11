// Cross-lane narrative coherence guards. These do not try to understand every
// story; they fail closed only when structural OCR evidence shows unrelated
// clauses were fused without a reliable boundary.
const PLACES = /\b(yemen|taiz|colombia|nairobi|london|riyadh|saudi|iran|iraq|uae|qatar|kuwait|hormuz|gulf|ukraine|russia|israel|gaza|syria|lebanon|venezuela|panama|mexico|singapore|texas)\b/gi;
const EVENT_VERBS = /\b(arrested|attack|attacked|strike|struck|drone|missile|famine|heighten|shut|shutdown|explosion|killed|raises|cuts|holds|resumes|disrupted)\b/gi;
const OVERLAY_OR_CLOCK = /(?:^|\s)(?:<?\d\s+)?\d{1,2}:\d{2}\s+[A-Z]{3,}\b|\b(?:latestnews|movers|morning|live)\b/i;

export function analyzeNarrativeCoherence(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const lower = t.toLowerCase();
  const places = [...new Set([...lower.matchAll(PLACES)].map((m) => m[1].toLowerCase()))];
  const verbs = [...new Set([...lower.matchAll(EVENT_VERBS)].map((m) => m[1].toLowerCase()))];
  const clockNoise = OVERLAY_OR_CLOCK.test(t);
  const numericBoundary = /\b[a-z]{3,}\s+\d\s+(?:arrested|attack|strike|killed|shut|raises|cuts|holds)\b/i.test(t);
  const incompleteTail = /\b(?:pres|magnitude|ictions|fk)\s*$/i.test(t) || /^\s*<?\d+\s+\d{1,2}:\d{2}\s+[A-Z]+\s+[a-z]{1,3}\b/.test(t);
  const reasons = [];
  if (clockNoise) reasons.push('world-clock-or-overlay-fragment');
  if (numericBoundary) reasons.push('numeric-ticker-clause-boundary');
  if (incompleteTail) reasons.push('incomplete-clause-fragment');
  // Multiple unrelated places or event verbs alone are not proof: legitimate
  // multi-country stories exist. Their combination with clock/numeric/incomplete
  // overlay evidence is structural ambiguity. Extremely disconnected geopolitical
  // places plus incompatible event verbs are also unsafe even without overlay text.
  const distantRegionPair = (places.includes('yemen') || places.includes('taiz') || places.includes('iran') || places.includes('saudi') || places.includes('riyadh'))
    && (places.includes('colombia') || places.includes('nairobi') || places.includes('venezuela') || places.includes('mexico'));
  if ((places.length >= 2 && verbs.length >= 2 && (clockNoise || numericBoundary || incompleteTail))
    || (distantRegionPair && verbs.includes('arrested') && (verbs.includes('famine') || verbs.includes('heighten')))) {
    reasons.push('multiple-locations-and-event-verbs-without-reliable-boundary');
  }
  return {
    ambiguous: reasons.includes('multiple-locations-and-event-verbs-without-reliable-boundary'),
    reasons,
    places,
    eventVerbs: verbs,
  };
}

export function isAmbiguousMixedNarrative(text) {
  return analyzeNarrativeCoherence(text).ambiguous;
}
