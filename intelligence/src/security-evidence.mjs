// Conservative evidence extraction for security incidents that may affect
// energy supply or energy transport. A regional place name or attack word is
// never enough: the target itself must be maritime energy transport or energy
// infrastructure, and corroboration must bind the same target/place/action in
// one affirmative actual-event clause.
export const SECURITY_THREAT_EVIDENCE_VERSION = 2;

function norm(s) {
  return ' ' + String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/[!?;,:]+/g, '.').replace(/[^a-z0-9%$.\s/-]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}

const ATTACK_RE = /\b(strike|struck|attack|attacked|airstrike|projectile|missile|drone)\b/;
const NEGATED_RE = /\b(no attack|not attacked|denies|denied|false report|foiled|thwarted|arrested|court|judge|death sentence|speculation|could|may|might|threatened|expected|forecast|historical|anniversary)\b/;
const CHOKEPOINTS = [
  [/\bstrait of hormuz\b|\bhormuz\b/, 'strait-of-hormuz'],
  [/\bred sea\b/, 'red-sea'],
  [/\bgulf of aden\b/, 'gulf-of-aden'],
];
const TARGETS = [
  [/\btanker\b/, 'tanker', 'maritime-transport'],
  [/\bvessels?\b/, 'vessel', 'maritime-transport'],
  [/\bcargo ships?\b|\bships?\b/, 'ship', 'maritime-transport'],
  [/\b(?:oil|gas|lng|crude|fuel)?\s*pipelines?\b/, 'pipeline', 'energy-infrastructure'],
  [/\brefineries\b|\brefinery\b/, 'refinery', 'energy-infrastructure'],
  [/\boilfields?\b|\boil fields?\b|\bgas fields?\b/, 'oil-gas-field', 'energy-infrastructure'],
  [/\b(?:oil|crude|lng|gas|export)\s+(?:export\s+)?terminals?\b/, 'energy-terminal', 'energy-infrastructure'],
  [/\bprisons?\b/, 'prison', 'civil-facility'],
  [/\bcoast guards?\b/, 'coast-guard', 'security-force'],
  [/\bskyscrapers?\b|\btowers?\b/, 'building', 'civil-facility'],
];
const PLACES = [
  [/\bsaada\b|\bssada\b/, 'saada'],
  [/\baden\b/, 'aden'],
  [/\byemen\b/, 'yemen'],
  [/\briyadh\b/, 'riyadh'],
  [/\bsaudi(?: arabia)?\b/, 'saudi-arabia'],
  [/\buae\b|\bunited arab emirates\b/, 'uae'],
  [/\bqatar\b/, 'qatar'],
  [/\bkuwait\b/, 'kuwait'],
  [/\biran\b/, 'iran'],
];

export function parseSecurityIncidentHeadline(headline) {
  const h = norm(headline);
  const out = {
    isSecurityIncident: false,
    isEnergyTransportThreat: false,
    targetKey: null,
    targetClass: null,
    locationKey: null,
    actionClass: null,
    casualtyUpdate: false,
    negatedOrSpeculative: false,
    explicitMarketLinkage: false,
    facilityKey: null,
    reason: null,
  };
  if (!ATTACK_RE.test(h)) { out.reason = 'attack-action-not-established'; return out; }
  out.negatedOrSpeculative = NEGATED_RE.test(h) || /\b(?:downed|intercepted)\b.{0,35}\bdrone\b/.test(h);
  const target = TARGETS.find(([re]) => re.test(h));
  if (!target) { out.reason = 'relevant-target-not-established'; return out; }
  out.targetKey = target[1];
  out.targetClass = target[2];
  const chokepoint = CHOKEPOINTS.find(([re]) => re.test(h));
  const place = PLACES.find(([re]) => re.test(h));
  // For local civil/security incidents, use country-level location only. City
  // tokens can be absent or OCR-corrupted; casualty updates must not become
  // fresh occurrences merely because one variant omitted Saada. Energy and
  // maritime threats require an explicit target location; an actor name is not
  // evidence of where the target was attacked.
  const houthiYemenFallback = /\bhouthi\b/.test(h) ? 'yemen' : null;
  out.locationKey = chokepoint?.[1] || (out.targetClass === 'maritime-transport' || out.targetClass === 'energy-infrastructure' ? place?.[1] || null : (place?.[1] === 'saada' || place?.[1] === 'aden' ? 'yemen' : place?.[1] || houthiYemenFallback));
  out.casualtyUpdate = /\b(death toll|killed|kiled|fatalities|casualties|climbs? to)\b/.test(h);
  out.actionClass = out.casualtyUpdate ? 'attack-casualty-update' : /\b(struck|strike|airstrike|attack|attacked)\b/.test(h) ? 'observed-attack' : 'projectile-or-threat';
  out.isSecurityIncident = !!out.targetKey && !out.negatedOrSpeculative;
  const energyQualifiedCarrier = /\b(?:oil|crude|fuel)\s+(?:tanker|vessels?|ships?|pipelines?)\b/.test(h);
  const gasOnlyInfrastructure = !energyQualifiedCarrier && /\b(?:gas|lng|natural gas)\b/.test(h) && ['pipeline', 'oil-gas-field', 'energy-terminal'].includes(out.targetKey);
  const targetEnergyRelevant = out.targetClass === 'maritime-transport'
    ? out.targetKey === 'tanker' || energyQualifiedCarrier
    : out.targetClass === 'energy-infrastructure'
      ? (out.targetKey !== 'pipeline' || energyQualifiedCarrier) && !gasOnlyInfrastructure
      : false;
  const maritimeEnergyRoute = out.targetClass === 'maritime-transport' && ['strait-of-hormuz', 'red-sea'].includes(out.locationKey);
  const energyInfrastructure = out.targetClass === 'energy-infrastructure' && !!out.locationKey;
  out.explicitMarketLinkage = targetEnergyRelevant && (maritimeEnergyRoute || energyInfrastructure);
  out.isEnergyTransportThreat = out.isSecurityIncident && out.explicitMarketLinkage && out.actionClass !== 'attack-casualty-update';
  out.facilityKey = out.targetKey && out.locationKey ? out.targetKey + '|' + out.locationKey : null;
  if (!out.isSecurityIncident) out.reason = out.negatedOrSpeculative ? 'negated-speculative-or-noncurrent-incident' : 'security-incident-not-established';
  else if (!out.isEnergyTransportThreat) out.reason = targetEnergyRelevant ? 'target-is-not-energy-supply-or-energy-transport' : 'generic-target-not-explicit-energy-transport';
  return out;
}

function targetSource(targetKey) {
  if (targetKey === 'tanker') return '\\btanker\\b';
  if (targetKey === 'vessel') return '\\bvessels?\\b';
  if (targetKey === 'ship') return '\\b(?:cargo\\s+)?ships?\\b';
  if (targetKey === 'pipeline') return '\\bpipelines?\\b';
  if (targetKey === 'refinery') return '\\brefiner(?:y|ies)\\b';
  if (targetKey === 'oil-gas-field') return '\\b(?:oilfields?|oil fields?|gas fields?)\\b';
  return '\\bterminals?\\b';
}

function clausesOf(normalizedArticle) {
  return normalizedArticle.split(/\.+/)
    .flatMap((sentence) => sentence.split(/\s+(?:but|however|whereas|while|meanwhile|separately|and then|and)\s+/))
    .map((x) => x.trim())
    .filter(Boolean);
}

function nonActualReason(clause, eventYear) {
  if (/\b(could|may|might|would|tomorrow|expected|set to|threatens? to|poised to|potentially|possibly|forecast|will)\b/.test(clause)) return 'modal-or-future-not-actual';
  if (/\b(?:was|were|is|are|has|have|had)?\s*not\s+(?:struck|hit|hits|attacked)\b|\bnever\s+(?:struck|hit|attacked)\b|\bdid\s+not\s+(?:strike|hit|attack)\b|\bno\s+(?:projectile|missile|drone)\s+(?:struck|hit|attacked)\b|\bno\s+(?:tanker|vessel|ship|pipeline|refinery|terminal)\s+(?:attack|strike|projectile)\s+(?:was\s+)?(?:confirmed|reported)\b|\bwithout\s+being\s+(?:struck|hit|attacked)\b|\b(denies|denied|false report|foiled|thwarted|intercepted|downed)\b/.test(clause)) return 'negated-or-denied';
  if (/\blast\s+(?:year|month|week|night)\b|\byesterday\b|\b(?:years?|months?|weeks?)\s+ago\b|\bpreviously\b|\bhistoric(?:al)?\b|\banniversary\b|\bearlier this year\b/.test(clause)) return 'retrospective-not-current-occurrence';
  const years = clause.match(/\b(?:19|20)\d{2}\b/g) || [];
  if (eventYear && years.some((y) => y !== eventYear)) return 'retrospective-not-current-occurrence';
  return null;
}

// Same-event article support for the bounded energy/transport threat lane. It
// distinguishes the observed attack from disruption and actual lost supply:
// corroborating the strike does not corroborate either of those stronger claims.
export function securityThreatClaimSupport(headline, articleText, publishedAt = null, eventObservedAt = null) {
  const target = parseSecurityIncidentHeadline(headline);
  if (!target.isEnergyTransportThreat) return null;
  const a = norm(articleText);
  const targetSrc = targetSource(target.targetKey);
  const targetRe = new RegExp(targetSrc);
  const placeSrc = target.locationKey === 'strait-of-hormuz' ? '\\bhormuz\\b'
    : target.locationKey === 'red-sea' ? '\\bred\\s+sea\\b'
    : '\\b' + target.locationKey.replace(/-/g, '\\s+') + '\\b';
  const placeRe = new RegExp(placeSrc);
  const affirmativePatterns = [
    new RegExp(targetSrc + '(?:\\s+(?!was\\b|were\\b|has\\b|have\\b|had\\b|could\\b|may\\b|might\\b|would\\b|will\\b|when\\b|after\\b|before\\b|that\\b|which\\b|who\\b|while\\b|during\\b|following\\b|reported\\b|reports\\b|said\\b|according\\b|inspected\\b|denied\\b|confirmed\\b|as\\b|if\\b|because\\b|struck\\b|hit\\b|hits\\b|attacked\\b)[a-z0-9/-]+){0,8}\\s+(?:(?:was|were|has|have|had)(?:\\s+been)?\\s+)?(?:struck|hit|hits|attacked)\\b'),
    new RegExp(targetSrc + '\\s+(?:came|comes)\\s+under\\s+attack\\b'),
    new RegExp('\\b(?:projectile|missile|drone|airstrike)s?\\s+(?:struck|hit|hits|attacked)\\s+(?:a|an|the)\\s+' + targetSrc),
    new RegExp('\\b(?:attack|strike|airstrike)s?\\s+on\\s+(?:a|an|the)\\s+' + targetSrc),
  ];
  const eventDay = String(eventObservedAt || '').slice(0, 10);
  const evidenceDay = String(publishedAt || '').slice(0, 10);
  const eventYear = String(eventObservedAt || '').slice(0, 4);
  const dateConsistency = !!(eventDay && evidenceDay && eventDay === evidenceDay);
  let targetOk = false;
  let placeOk = false;
  let affirmativeGrammar = false;
  let validActualClause = false;
  let contradictory = false;
  let invalidReason = null;

  for (const clause of clausesOf(a)) {
    const hasTarget = targetRe.test(clause);
    const hasPlace = placeRe.test(clause);
    if (hasTarget) targetOk = true;
    const preliminaryReason = hasTarget ? nonActualReason(clause, eventYear) : null;
    if (hasTarget && preliminaryReason === 'negated-or-denied') contradictory = true;
    if (!hasTarget || !hasPlace) continue;
    placeOk = true;
    const affirmative = affirmativePatterns.some((re) => re.test(clause));
    if (affirmative) affirmativeGrammar = true;
    const reason = preliminaryReason;
    if (reason) {
      invalidReason ||= reason;
      if (reason === 'negated-or-denied') contradictory = true;
    } else if (affirmative) {
      validActualClause = true;
    }
  }

  const supportedActual = validActualClause && !contradictory && dateConsistency;
  return {
    supportedActual,
    targetOk,
    placeOk,
    attackOk: affirmativeGrammar,
    actualEventClause: validActualClause,
    contradictory,
    dateConsistency,
    modalOrFuture: invalidReason === 'modal-or-future-not-actual',
    retrospective: invalidReason === 'retrospective-not-current-occurrence',
    incidentClass: 'observed-energy-transport-threat',
    disruptionEstablished: false,
    supplyLossEstablished: false,
    targetKey: target.targetKey,
    locationKey: target.locationKey,
    evidenceSemanticsVersion: SECURITY_THREAT_EVIDENCE_VERSION,
    supportReason: supportedActual
      ? 'same affirmative actual target place and attack clause corroborated; disruption and supply loss remain unestablished'
      : !targetOk ? 'same energy-transport target missing'
      : !placeOk ? 'same-clause energy-transport location missing'
      : invalidReason || (!affirmativeGrammar ? 'same affirmative actual attack clause missing' : 'typed security claim not corroborated'),
  };
}
