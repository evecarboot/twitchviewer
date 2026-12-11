// Conservative typed weather/exposure evidence. Claims are bound at clause
// level: storm, facility/asset, action, place, causality, temporal status and
// negation must belong to the same coherent claim. Topic co-occurrence anywhere
// in an article is deliberately insufficient.

const PLACE_RE = /\b(houston|new orleans|singapore|texas|louisiana|florida|gulf coast|madagascar|philippines|japan|australia|india|bangladesh|caribbean|mexico)\b/g;
const STORM_RE = /\b(cyclone|hurricane|typhoon|tropical storm)\s+([a-z]{3,})/;
const MODAL_RE = /\b(could|may|might|forecast|expected|expect|projected|watch|warning|tomorrow|approaching|possible|potential|threatens?)\b/;
const PAST_RE = /\b(last year|years ago|previously|historic|historical|anniversary)\b/;

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleWords(s) {
  return norm(s).split(' ').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function placesIn(text) {
  return [...new Set(norm(text).match(PLACE_RE) || [])];
}

function firstPlace(text) {
  return placesIn(text)[0] || null;
}

function portFacility(text) {
  const t = norm(text);
  if (!/\bport\b|\bharbour\b|\bharbor\b|\bterminal\b/.test(t)) return null;
  const direct = t.match(/\bport of ([a-z]+(?:\s+[a-z]+){0,2})/) || t.match(/\b([a-z]+(?:\s+[a-z]+){0,2})\s+port\b/);
  if (direct) {
    const phrase = direct[1];
    const known = firstPlace(phrase);
    if (known) return 'port:' + known;
    const words = phrase.split(' ').filter((w) => !/^(could|may|might|be|been|was|were|is|are|to|the|closed|closure|shut|suspended|reopened|reopening|after|during|for|and|operations?)$/.test(w));
    if (words.length) return 'port:' + words.slice(0, 2).join(' ');
  }
  const nearby = firstPlace(t);
  return nearby ? 'port:' + nearby : 'port:unknown';
}

function cropAsset(text) {
  const t = norm(text);
  const crop = (t.match(/\b(rice|wheat|cocoa|coffee|sugar|cotton|crops?)\b/) || [])[1];
  return crop ? crop.replace(/s$/, '') : null;
}

export function parseWeatherHeadline(headline) {
  const h = norm(headline);
  const storm = h.match(STORM_RE);
  const stormType = storm?.[1] || (/\b(flood|drought)\b/.test(h) ? h.match(/\b(flood|drought)\b/)[1] : null);
  const out = {
    isWeather: !!stormType,
    stormType,
    stormName: storm?.[2] || null,
    locations: placesIn(h),
    forecast: MODAL_RE.test(h),
    past: PAST_RE.test(h),
    exposureType: null,
    actionState: null,
    facilityKey: null,
    assetKey: null,
    negated: false,
  };
  if (!out.isWeather) return out;

  const port = portFacility(h);
  const closureNegated = /\bnot\s+(?:closed|closing|shut|shutting|suspended)\b|\bremains? open\b|\bno closure\b/.test(h);
  if (port && /\b(closes?|closed|closing|shut|shuts|shutting|suspended|suspends?)\b/.test(h)) {
    out.exposureType = 'port-closure'; out.actionState = 'closure'; out.facilityKey = port; out.negated = closureNegated;
  } else if (port && /\b(reopens?|reopened|reopening|resumes?|resumed|resuming)\b/.test(h)) {
    out.exposureType = 'port-reopening'; out.actionState = 'reopening'; out.facilityKey = port;
  } else if (/\b(oil production|oil output|crude production|offshore production)\b/.test(h) && /\b(interrupts?|interrupted|shut|shuts|halted|halts|suspended|curtailed)\b/.test(h)) {
    out.exposureType = 'oil-production-interruption'; out.actionState = 'interruption'; out.facilityKey = 'place:' + (firstPlace(h) || 'unknown'); out.assetKey = 'crude-oil';
  } else if (/\brefiner(?:y|ies)\b/.test(h) && /\b(disrupts?|disrupted|shut|shuts|halted|closed|damaged|damages)\b/.test(h)) {
    out.exposureType = 'refinery-disruption'; out.actionState = 'disruption'; out.facilityKey = 'refinery:' + (firstPlace(h) || 'unknown'); out.assetKey = 'refined-fuels';
  } else if (cropAsset(h) && /\b(destroys?|destroyed|damages?|damaged|ruined|losses?|lost)\b/.test(h)) {
    out.exposureType = 'crop-loss'; out.actionState = 'loss'; out.facilityKey = 'crop-region:' + (firstPlace(h) || 'unknown'); out.assetKey = cropAsset(h);
  }
  return out;
}

function splitClauses(text) {
  return String(text || '')
    .split(/[.!?\n;]+/)
    .map((x) => norm(x))
    .filter((x) => x.length > 12)
    .slice(0, 80);
}

function actionInClause(clause, type) {
  if (type === 'port-closure') return /\b(closed|closure|shut|suspended|closes|closing)\b/.test(clause) && !/\breopened\b/.test(clause);
  if (type === 'port-reopening') return /\b(reopened|reopening|reopens|resumed|resumes|resuming)\b/.test(clause);
  if (type === 'oil-production-interruption') return /\b(oil production|oil output|crude production|offshore production)\b/.test(clause) && /\b(shut|shuts|halted|halts|interrupted|interrupts|suspended|suspends|curtailed)\b/.test(clause);
  if (type === 'refinery-disruption') return /\brefiner(?:y|ies)\b/.test(clause) && /\b(shut|shuts|halted|halts|closed|closes|disrupted|disrupts|damaged|damages)\b/.test(clause);
  if (type === 'crop-loss') return cropAsset(clause) && /\b(destroyed|destroys|damaged|damages|lost|loses|losses|ruined|ruins)\b/.test(clause);
  return false;
}

function negatedAction(clause, type) {
  if (type === 'port-closure') {
    return /\b(?:was|were|is|has been|are|not)\s+not\s+(?:closed|shut|suspended)\b|\bnot\s+(?:closed|shut|suspended)\b|\bremained open\b|\bremains open\b|\bno closure\b|\boperations unaffected\b/.test(clause);
  }
  if (type === 'port-reopening') return /\bnot\s+(?:reopened|resumed)\b|\bremained closed\b/.test(clause);
  return /\bno\s+(?:damage|disruption|interruption|loss)\b|\bnot\s+(?:damaged|shut|interrupted|destroyed)\b|\boperations unaffected\b/.test(clause);
}

function unrelatedCause(clause, stormName) {
  return /\bunrelated to (?:the )?(?:storm|hurricane|cyclone|typhoon)\b/.test(clause)
    || (stormName && new RegExp('\\bunrelated to\\b').test(clause) && new RegExp('\\b' + stormName + '\\b').test(clause))
    || /\bscheduled maintenance\b|\bmaintenance unrelated\b|\bafter a fire\b|\bfire unrelated\b|\bnot caused by\b/.test(clause);
}

function directActiveCausality(clause, target) {
  if (!target.stormName) return false;
  const name = target.stormName;
  const active = /(?:closes?|shuts?|interrupts?|disrupts?|damages?|destroys?|reopens?|forces?|forced)\b/;
  const idxName = clause.indexOf(name);
  const action = clause.match(active);
  return idxName >= 0 && action && Math.abs(action.index - idxName) < 80 && idxName < action.index + 20;
}

function causalBinding(clause, target, previousClause = '') {
  if (unrelatedCause(clause, target.stormName)) return false;
  const name = target.stormName;
  const mentionsNamedStorm = !!(name && clause.includes(name));
  const genericStorm = /\b(storm|hurricane|cyclone|typhoon)\b/.test(clause);
  const priorNamedStorm = !!(name && previousClause.includes(name));
  const causalMarker = /\b(because of|due to|as a result of|caused by|forced by|force[sd]?|during(?: the)?(?: storm| hurricane| cyclone| typhoon)?|from(?: the)? storm|after (?:the )?(?:storm|hurricane|cyclone|typhoon)|as (?:the )?(?:storm|hurricane|cyclone|typhoon))\b/.test(clause);
  if (directActiveCausality(clause, target)) return true;
  // Passive constructions need an explicit causal/temporal binding. A generic
  // "the storm" is acceptable only when the immediately preceding clause named
  // the same storm, preserving a bounded cross-sentence reference.
  if (causalMarker && (mentionsNamedStorm || (genericStorm && priorNamedStorm))) return true;
  return false;
}

function analyzeCandidate(clause, type, target, previousClause) {
  if (!actionInClause(clause, type)) return null;
  const facilityKey = type.startsWith('port') ? portFacility(clause)
    : type === 'refinery-disruption' ? 'refinery:' + (firstPlace(clause) || target.facilityKey?.split(':')[1] || 'unknown')
    : type === 'crop-loss' ? 'crop-region:' + (firstPlace(clause) || target.facilityKey?.split(':')[1] || 'unknown')
    : 'place:' + (firstPlace(clause) || target.facilityKey?.split(':')[1] || 'unknown');
  const modal = MODAL_RE.test(clause);
  const past = PAST_RE.test(clause);
  const negated = negatedAction(clause, type);
  const unrelated = unrelatedCause(clause, target.stormName);
  const causal = causalBinding(clause, target, previousClause);
  return {
    type,
    clause,
    facilityKey,
    actionState: target.actionState,
    modal,
    past,
    negated,
    unrelated,
    causal,
    stormMentioned: !!(target.stormName && clause.includes(target.stormName)),
    location: firstPlace(clause),
    assetKey: type === 'crop-loss' ? cropAsset(clause) : target.assetKey,
  };
}

const TYPES = ['port-closure', 'port-reopening', 'oil-production-interruption', 'refinery-disruption', 'crop-loss'];

export function analyzeWeatherEvidence(headline, articleText = '') {
  const target = parseWeatherHeadline(headline);
  const article = norm(articleText);
  const result = {
    target,
    isWeather: target.isWeather,
    sameNamedStorm: !!(target.stormName && article.includes(target.stormName)),
    candidates: [],
    matchedCandidates: [],
    wrongFacility: false,
    forecastOnly: false,
    denied: false,
    unrelatedCause: false,
    contradictory: false,
    supportedActual: false,
    supportedForecast: false,
    supportReason: null,
  };
  if (!target.isWeather) return result;
  const clauses = splitClauses(articleText);
  for (let i = 0; i < clauses.length; i++) {
    for (const type of TYPES) {
      const c = analyzeCandidate(clauses[i], type, target, clauses[i - 1] || '');
      if (c) result.candidates.push(c);
    }
  }
  if (!target.exposureType) {
    result.supportReason = 'no explicit economic exposure claim in headline';
    return result;
  }
  const sameType = result.candidates.filter((c) => c.type === target.exposureType);
  const facilityKnown = target.facilityKey && !target.facilityKey.endsWith(':unknown');
  const sameFacility = sameType.filter((c) => {
    if (!facilityKnown) return false;
    if (!c.facilityKey || c.facilityKey.endsWith(':unknown')) return false;
    return c.facilityKey === target.facilityKey;
  });
  result.wrongFacility = sameType.length > 0 && sameFacility.length === 0;
  result.matchedCandidates = sameFacility;
  const positiveActual = sameFacility.filter((c) => c.causal && !c.negated && !c.modal && !c.past && !c.unrelated);
  const negativeActual = sameFacility.filter((c) => c.negated || c.unrelated);
  const modalOnly = sameFacility.filter((c) => !c.negated && !c.unrelated && (c.modal || c.past));
  result.supportedActual = positiveActual.length > 0;
  result.supportedForecast = !result.supportedActual && modalOnly.some((c) => c.causal);
  result.denied = negativeActual.some((c) => c.negated);
  result.unrelatedCause = negativeActual.some((c) => c.unrelated);
  result.forecastOnly = result.supportedForecast;
  result.contradictory = positiveActual.length > 0 && negativeActual.length > 0;

  // A different facility is never corroboration. Unrelated maintenance/fire,
  // denial, conditional future closure and historical references all fail closed.
  if (result.contradictory) {
    result.supportedActual = false;
    result.supportReason = 'contradictory same-event exposure evidence';
  } else if (result.supportedActual) {
    result.supportReason = 'same-event causal exposure corroborated';
  } else if (result.denied) {
    result.supportReason = 'exposure explicitly denied or unaffected';
  } else if (result.unrelatedCause) {
    result.supportReason = 'exposure attributed to an unrelated cause';
  } else if (result.wrongFacility) {
    result.supportReason = 'exposure belongs to a different facility/location';
  } else if (result.forecastOnly) {
    result.supportReason = 'conditional forecast exposure, not an actual disruption';
  } else if (!result.sameNamedStorm) {
    result.supportReason = 'same named storm not established in evidence';
  } else {
    result.supportReason = 'no clause-bound same-event causal exposure evidence';
  }
  return result;
}

// Compatibility wrapper used by research. Publication/observation dates are
// freshness metadata only — never proof of causality or occurrence time.
export function weatherClaimSupport(headline, articleText, publishedAt = null, eventObservedAt = null) {
  const a = analyzeWeatherEvidence(headline, articleText);
  if (!a.isWeather) return null;
  const eventDay = String(eventObservedAt || '').slice(0, 10);
  const evidenceDay = String(publishedAt || '').slice(0, 10);
  const best = a.matchedCandidates.find((c) => c.causal) || a.matchedCandidates[0] || null;
  return {
    sameNamedStorm: a.sameNamedStorm,
    sameLocation: !a.target.locations.length || a.target.locations.some((x) => articleText.toLowerCase().includes(x)),
    sameFacility: a.matchedCandidates.length > 0,
    causalBinding: a.supportedActual,
    supportedActual: a.supportedActual,
    supportedForecast: a.supportedForecast,
    temporalStatus: a.supportedActual ? 'actual' : a.supportedForecast ? 'forecast' : a.denied ? 'denied' : a.unrelatedCause ? 'unrelated' : 'unknown',
    dateConsistency: !!(eventDay && evidenceDay && eventDay === evidenceDay),
    occurrenceDate: eventDay && evidenceDay && eventDay === evidenceDay ? evidenceDay : null,
    publicationNotObservationTime: true,
    forecastNotActual: !a.supportedActual,
    contradictory: a.contradictory,
    exposureType: a.supportedActual ? a.target.exposureType : null,
    claimedExposureType: a.target.exposureType,
    facilityKey: best?.facilityKey || a.target.facilityKey,
    assetKey: best?.assetKey || a.target.assetKey,
    noImpact: a.denied,
    unrelatedCause: a.unrelatedCause,
    wrongFacility: a.wrongFacility,
    restoration: a.target.exposureType === 'port-reopening',
    locations: a.target.locations,
    supportReason: a.supportReason,
  };
}
