// Explainable scoring. Every component is explicit with human-readable
// reasons — confidence is an honest composite weight, never a pseudo-calibrated
// probability. Surprise/expectation scoring is only present when real
// expectation evidence exists (economic calendar not yet sourced -> unknown).
export function scoreEvent({ urgencyInfo, relevanceInfo, classification, confirmationCount, sources, ocrConfidence, sourceReliability, llmStatus }) {
  const meta = {
    urgencyReasons: urgencyInfo.reasons,
    relevanceBasis: relevanceInfo.basis,
    taxonomyEvidence: classification.evidence,
    confidenceComponents: [],
    confirmationNote: null,
    expectationEvidence: 'unknown — no verified economic-calendar source configured',
    independentSources: sources.length,
  };

  // --- confidence composite (0..1) ---
  // Base: source reliability of the best reporting source.
  const bestReliability = Math.max(...sources.map((s) => sourceReliability.overrides[s] ?? sourceReliability.default));
  let confidence = bestReliability * 0.55;
  meta.confidenceComponents.push(`base source reliability ${bestReliability.toFixed(2)} x 0.55 = ${(bestReliability * 0.55).toFixed(2)}`);

  // Independent confirmation: +0.2 for 2 independent sources, +0.3 for 3+.
  if (confirmationCount >= 3) {
    confidence += 0.3;
    meta.confidenceComponents.push('+0.30 for 3+ independent sources');
    meta.confirmationNote = 'confirmed by multiple independent sources';
  } else if (confirmationCount === 2) {
    confidence += 0.2;
    meta.confidenceComponents.push('+0.20 for 2 independent sources');
    meta.confirmationNote = 'confirmed by a second independent source';
  } else {
    meta.confirmationNote = 'single source — unconfirmed';
  }

  // OCR quality contribution: cap influence, honest about noise.
  const ocrW = Math.min(Math.max((ocrConfidence ?? 50) / 100, 0), 1) * 0.15;
  confidence += ocrW;
  meta.confidenceComponents.push(`+${ocrW.toFixed(2)} OCR quality (${Math.round(ocrConfidence ?? 0)}/100)`);

  // LLM validation agreement: small positive when the structured layer agrees.
  if (llmStatus === 'ok') {
    confidence += 0.1;
    meta.confidenceComponents.push('+0.10 small-model structured validation agreed');
  } else if (llmStatus === 'fallback') {
    meta.confidenceComponents.push('+0.00 small-model unavailable/malformed — deterministic-only');
  }
  confidence = Math.min(confidence, 0.98);

  // --- tier matrix: urgency x confidence x relevance ---
  const urgency = urgencyInfo.level;
  const relevance = relevanceInfo.relevance;
  let tier;
  if (urgency === 'critical' && confidence >= 0.6 && relevance >= 0.5) tier = 'critical';
  else if (urgency === 'critical') tier = 'high'; // low-confidence critical still surfaces, honestly
  else if (urgency === 'high' && confidence >= 0.55 && relevance >= 0.4) tier = 'high';
  else if (urgency === 'high' || urgency === 'medium') tier = 'medium';
  else tier = 'low';
  // relevance floor: low-relevance stories never exceed medium
  if (relevance < 0.3 && (tier === 'critical' || tier === 'high')) tier = 'medium';
  meta.tierRationale = `urgency=${urgency}, confidence=${confidence.toFixed(2)}, relevance=${relevance.toFixed(2)} -> ${tier}`;

  return { tier, confidence: +confidence.toFixed(3), relevance, urgency, meta };
}
