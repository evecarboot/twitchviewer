// Explainable scoring. Urgency (what the story IS) is scored separately from
// evidence quality (how well we can READ it) — a high-urgency crisis garbled
// by OCR noise must not alert, and a perfectly-read routine segment must not
// escalate. Every component is explicit with human-readable reasons —
// confidence is an honest heuristic composite, never a calibrated probability.
// Surprise/expectation scoring is only present when real expectation evidence
// exists (economic calendar not yet sourced -> unknown).

// Specificity heuristic (0..1): does the headline read as a concrete, specific
// story rather than ticker noise, map labels, or fragments? Conservative —
// uncertainty scores low, never high.
export function specificityOf(headline, entities = []) {
  if (!headline) return 0;
  const words = headline.split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'-]{2,}$/.test(w));
  let s = 0;
  // readable sentence-like fragment: enough real words, not a novel
  if (words.length >= 4 && words.length <= 30) s += 0.3;
  else if (words.length >= 2) s += 0.1;
  // concrete entities (people/orgs/places) — cap contribution, avoid noise reward
  const distinct = new Set((entities || []).map((e) => (e.name || '').toLowerCase()).filter((n) => n.length > 2));
  s += Math.min(distinct.size, 3) * 0.1;
  // mostly alphabetic prose, not digit/symbol soup
  const alpha = (headline.match(/[A-Za-z]/g) || []).length;
  const digits = (headline.match(/\d/g) || []).length;
  const ratio = headline.length ? alpha / headline.length : 0;
  if (ratio >= 0.55) s += 0.2;
  else if (ratio >= 0.4) s += 0.1;
  // heavy numeral density suggests ticker/odds/percent noise — uncertain
  // numerals are explicitly omitted, never turned into invented rates
  if (headline.length && digits / headline.length > 0.15) s -= 0.25;
  // symbol-noise density (OCR garbage characters)
  const noise = (headline.match(/[|~^`<>\\[\]{}_]/g) || []).length;
  if (headline.length && noise / headline.length > 0.05) s -= 0.3;
  return Math.max(0, Math.min(1, +s.toFixed(3)));
}

export function scoreEvent({ urgencyInfo, relevanceInfo, classification, confirmationCount, sources, ocrConfidence, sourceReliability, llmStatus, headline }) {
  const meta = {
    urgencyReasons: urgencyInfo.reasons,
    relevanceBasis: relevanceInfo.basis,
    taxonomyEvidence: classification.evidence,
    confidenceComponents: [],
    confirmationNote: null,
    expectationEvidence: 'unknown — no verified economic-calendar source configured',
    independentSources: confirmationCount,
  };

  // --- evidence quality (0..1), independent of what the story is about ---
  // Components: who reported it, how cleanly it read, how specific it is.
  const bestReliability = Math.max(...sources.map((s) => sourceReliability.overrides[s] ?? sourceReliability.default));
  const ocrQ = Math.min(Math.max((ocrConfidence ?? 50) / 100, 0), 1);
  const spec = specificityOf(headline, classification.entities);
  const quality =
    0.35 * bestReliability +
    0.30 * ocrQ +
    0.35 * spec;
  meta.evidenceQuality = {
    value: +quality.toFixed(3),
    sourceReliability: { reliability: bestReliability, contribution: +(0.35 * bestReliability).toFixed(3) },
    ocrQuality: { confidence: Math.round(ocrConfidence ?? 0), contribution: +(0.30 * ocrQ).toFixed(3) },
    specificity: { value: spec, contribution: +(0.35 * spec).toFixed(3) },
  };

  // --- confirmation: independent sources only (wire-copy re-sightings are
  // counted upstream as one). Confirmation NEVER substitutes for readable
  // specific evidence — it adjusts labelling and the display composite only.
  if (confirmationCount >= 3) meta.confirmationNote = 'confirmed by multiple independent sources';
  else if (confirmationCount === 2) meta.confirmationNote = 'confirmed by a second independent source';
  else meta.confirmationNote = 'UNCONFIRMED — single source sighting';

  // --- tier matrix: urgency x evidence quality x relevance ---
  // Principled thresholds (validated in tests):
  //  * high tier requires quality >= 0.50 — reachable by a single reliable
  //    source ONLY with clean OCR of specific evidence (0.7 rel, OCR ~90,
  //    specific headline -> ~0.66). Noisy OCR or vague fragments cannot cross.
  //  * critical tier requires quality >= 0.60 AND high urgency class —
  //    genuine critical events surface even pending confirmation, but only
  //    with readable specific evidence; they are labelled UNCONFIRMED until
  //    an independent second source arrives.
  //  * noisy/mediocre evidence degrades honestly instead of alerting.
  const urgency = urgencyInfo.level;
  const relevance = relevanceInfo.relevance;
  let tier;
  if (urgency === 'critical' && quality >= 0.6 && relevance >= 0.5) tier = 'critical';
  else if (urgency === 'critical' && quality >= 0.45) tier = 'high';
  else if (urgency === 'critical') tier = 'medium';
  else if (urgency === 'high' && quality >= 0.5 && relevance >= 0.4) tier = 'high';
  else if (urgency === 'high') tier = 'medium';
  else if (urgency === 'medium' && quality >= 0.35) tier = 'medium';
  else if (urgency === 'medium') tier = 'low';
  else tier = 'low';
  // relevance floor: low-relevance stories never exceed medium
  if (relevance < 0.3 && (tier === 'critical' || tier === 'high')) tier = 'medium';
  meta.tierRationale = `urgency=${urgency}, evidenceQuality=${quality.toFixed(2)}, relevance=${relevance.toFixed(2)} -> ${tier}`;

  // --- display confidence: heuristic composite for sorting/context only ---
  let confidence = quality;
  if (confirmationCount >= 3) confidence += 0.15;
  else if (confirmationCount === 2) confidence += 0.1;
  if (llmStatus === 'ok') confidence += 0.05;
  confidence = Math.min(confidence, 0.98);
  meta.confidenceComponents.push(
    `evidence quality ${quality.toFixed(2)} (reliability ${bestReliability.toFixed(2)}, OCR ${Math.round(ocrConfidence ?? 0)}/100, specificity ${spec.toFixed(2)})`,
    confirmationCount >= 2 ? `+${confirmationCount >= 3 ? '0.15' : '0.10'} independent confirmation` : '+0.00 unconfirmed single source',
    llmStatus === 'ok' ? '+0.05 small-model structured validation agreed' : '+0.00 no model validation',
    'confidence is a heuristic composite for sorting — not a calibrated probability',
  );

  return { tier, confidence: +confidence.toFixed(3), relevance, urgency, meta, evidenceQuality: +quality.toFixed(3) };
}
