// Conservative evidence extraction for security incidents that may affect
// energy supply or energy transport. A regional place name or attack word is
// never enough: the target itself must be maritime energy transport or energy
// infrastructure, and corroboration must bind the same target/place/action.
function norm(s) {
  return ' ' + String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9%$.\s/-]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}
function has(h, re) { return re.test(h); }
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
  [/\b(oil|gas|lng)?\s*pipelines?\b/, 'pipeline', 'energy-infrastructure'],
  [/\brefineries\b|\brefinery\b/, 'refinery', 'energy-infrastructure'],
  [/\boilfields?\b|\boil fields?\b|\bgas fields?\b/, 'oil-gas-field', 'energy-infrastructure'],
  [/\b(oil|crude|lng|gas|export)\s+(?:export\s+)?terminals?\b/, 'energy-terminal', 'energy-infrastructure'],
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
  // maritime threats use the precise chokepoint/place instead.
  const houthiYemenFallback = /\bhouthi\b/.test(h) ? 'yemen' : null;
  out.locationKey = chokepoint?.[1] || (out.targetClass === 'maritime-transport' || out.targetClass === 'energy-infrastructure' ? place?.[1] || null : (place?.[1] === 'saada' || place?.[1] === 'aden' ? 'yemen' : place?.[1] || houthiYemenFallback));
  out.casualtyUpdate = /\b(death toll|killed|kiled|fatalities|casualties|climbs? to)\b/.test(h);
  out.actionClass = out.casualtyUpdate ? 'attack-casualty-update' : /\b(struck|strike|airstrike|attack|attacked)\b/.test(h) ? 'observed-attack' : 'projectile-or-threat';
  out.isSecurityIncident = !!out.targetKey && !out.negatedOrSpeculative;
  const maritimeEnergyRoute = out.targetClass === 'maritime-transport' && ['strait-of-hormuz', 'red-sea'].includes(out.locationKey);
  const energyInfrastructure = out.targetClass === 'energy-infrastructure' && !!out.locationKey;
  out.explicitMarketLinkage = maritimeEnergyRoute || energyInfrastructure;
  out.isEnergyTransportThreat = out.isSecurityIncident && out.explicitMarketLinkage && out.actionClass !== 'attack-casualty-update';
  out.facilityKey = out.targetKey && out.locationKey ? out.targetKey + '|' + out.locationKey : null;
  if (!out.isSecurityIncident) out.reason = out.negatedOrSpeculative ? 'negated-speculative-or-noncurrent-incident' : 'security-incident-not-established';
  else if (!out.isEnergyTransportThreat) out.reason = 'target-is-not-energy-supply-or-energy-transport';
  return out;
}

// Same-event article support for the bounded energy/transport threat lane. It
// distinguishes the observed attack from disruption and actual lost supply:
// corroborating the strike does not corroborate either of those stronger claims.
export function securityThreatClaimSupport(headline, articleText, publishedAt = null, eventObservedAt = null) {
  const target = parseSecurityIncidentHeadline(headline);
  if (!target.isEnergyTransportThreat) return null;
  const a = norm(articleText);
  const targetRe = target.targetKey === 'tanker' ? /\btanker\b/g
    : target.targetKey === 'vessel' ? /\bvessels?\b/g
    : target.targetKey === 'ship' ? /\b(?:cargo\s+)?ships?\b/g
    : target.targetKey === 'pipeline' ? /\bpipelines?\b/g
    : target.targetKey === 'refinery' ? /\brefineries\b|\brefinery\b/g
    : target.targetKey === 'oil-gas-field' ? /\b(?:oilfields?|oil fields?|gas fields?)\b/g
    : /\bterminals?\b/g;
  const targetPositions = [...a.matchAll(targetRe)].map((m) => m.index);
  const targetOk = targetPositions.length > 0;
  const placeRe = target.locationKey === 'strait-of-hormuz' ? /\bhormuz\b/g
    : target.locationKey === 'red-sea' ? /\bred sea\b/g
    : target.locationKey ? new RegExp('\\b' + target.locationKey.replace(/-/g, '\\s+') + '\\b', 'g') : null;
  const placePositions = placeRe ? [...a.matchAll(placeRe)].map((m) => m.index) : [];
  const attackPositions = [...a.matchAll(new RegExp(ATTACK_RE.source, 'g'))].map((m) => m.index);
  const boundPositions = targetPositions.map((ti) => ({
    placeNear: !!placeRe && placePositions.some((pi) => Math.abs(pi - ti) <= 140),
    attackNear: attackPositions.some((ai) => Math.abs(ai - ti) <= 100),
  }));
  const placeOk = !!placeRe && boundPositions.some((x) => x.placeNear);
  const attackNearTarget = boundPositions.some((x) => x.attackNear);
  const explicitDenial = /\b(no attack|not attacked|denies|denied|false report|foiled|thwarted|no\s+(?:tanker|vessel|ship|pipeline|refinery|terminal)?\s*(?:attack|strike|projectile)\s+(?:was\s+)?(?:confirmed|reported))\b/.test(a);
  const attackOk = ATTACK_RE.test(a) && attackNearTarget && !explicitDenial;
  const eventDay = String(eventObservedAt || '').slice(0, 10);
  const evidenceDay = String(publishedAt || '').slice(0, 10);
  const dateConsistency = !!(eventDay && evidenceDay && eventDay === evidenceDay);
  const contradictory = explicitDenial || /\b(no attack|not attacked|denies|denied|false report)\b/.test(a);
  const supportedActual = targetOk && placeOk && attackOk && !contradictory && dateConsistency;
  return {
    supportedActual,
    targetOk,
    placeOk,
    attackOk,
    contradictory,
    dateConsistency,
    incidentClass: 'observed-energy-transport-threat',
    disruptionEstablished: false,
    supplyLossEstablished: false,
    targetKey: target.targetKey,
    locationKey: target.locationKey,
    supportReason: supportedActual
      ? 'same target place and attack corroborated; disruption and supply loss remain unestablished'
      : !targetOk ? 'same energy-transport target missing'
      : !placeOk ? 'same energy-transport location missing'
      : !attackOk ? 'same attack action missing or negated'
      : !dateConsistency ? 'missing-current-date'
      : 'typed security claim not corroborated',
  };
}
