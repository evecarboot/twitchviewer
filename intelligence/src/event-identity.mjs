// Durable semantic event identity. Identity is actor + occurrence + action +
// actual figures where evidence provides them — never merely the OCR string and
// never merely the broadcast observation timestamp. Observation time is only a
// conservative fallback disambiguator when the occurrence date is not yet known;
// explicit release dates/ids and conflicting figures always win.
import { sha256, normalizeText, significantTokens } from './util.mjs';
import { analyzeRateHeadline } from './rate-evidence.mjs';
import { analyzeEnergyEvidence } from './energy-evidence.mjs';
import { parseSecurityIncidentHeadline } from './security-evidence.mjs';
import { parseWeatherHeadline } from './weather-evidence.mjs';
import { parseMarketMoveHeadline, parseIssuerPolicyHeadline } from './market-evidence.mjs';
import { analyzeUsCpiReleaseHeadline, analyzeUkCpiReleaseHeadline } from './release-surprise.mjs';

const HOUR = 3600000;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const finite = (n) => (n === null || n === undefined || n === '') ? null : (Number.isFinite(Number(n)) ? Number(n) : null);

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])]));
  }
  return value;
}

function targetKey(t) {
  if (!t) return null;
  return `${round3(t.lower)}-${round3(t.upper)}`;
}

function firstTime(ev) {
  return ev?.createdAt || ev?.lastSeenAt || ev?.updatedAt || null;
}

function explicitHeadlineDate(h) {
  const iso = String(h || '').match(/\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (!iso) return null;
  const d = new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]));
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

export function buildEventIdentity(ev) {
  const headline = String(ev?.canonicalHeadline || '');
  const h = headline.toLowerCase();
  const tags = ev?.taxonomy || [];
  const observedAt = firstTime(ev);
  const base = { observedAt, malformed: false, invalidReason: null };

  if (tags.includes('central-banks')) {
    const rd = analyzeRateHeadline(headline);
    if (rd.malformedReason) {
      return {
        ...base,
        type: 'invalid-central-bank-fragment',
        actor: rd.institution || 'unknown-central-bank',
        invalidReason: rd.malformedReason,
        malformed: true,
        key: `invalid-rate|${normalizeText(headline).slice(0, 90)}`,
        strength: 0,
      };
    }
    if (rd.isDecision) {
      const rs = ev?.scoreMeta?.releaseSurprise;
      const exact = rs?.applicable && rs.exactIdentity && rs.officialActual;
      const occurrenceDate = exact && rs.releaseAt ? rs.releaseAt.slice(0, 10) : explicitHeadlineDate(h);
      const magnitude = finite(rd.magnitudePctPoints ?? rs?.magnitudePctPoints);
      const target = rd.targetRange || rs?.targetRange || null;
      const semantic = {
        type: 'central-bank-rate-decision',
        actor: rd.institution,
        occurrenceDate: occurrenceDate || null,
        releaseId: exact ? rs.releaseId : null,
        action: rd.action,
        magnitudePctPoints: magnitude,
        targetRange: target ? { lower: target.lower, upper: target.upper } : null,
      };
      const q = [targetKey(target) ? `target${targetKey(target)}` : null, magnitude != null ? `mag${round3(magnitude)}` : null].filter(Boolean).join('|') || 'figures-unknown';
      return {
        ...base,
        ...semantic,
        key: `rate|${semantic.actor}|${semantic.action}|${semantic.releaseId || semantic.occurrenceDate || 'undated'}|${q}`,
        strength: rd.strength + (occurrenceDate ? 10 : 0) + (target ? 8 : magnitude != null ? 4 : 0),
      };
    }
    if (rd.kind === 'market-reaction' && /\bgold\b/.test(h)) {
      const semantic = {
        type: 'asset-market-reaction',
        asset: 'gold',
        actor: rd.institution || 'unknown-macro-driver',
        occurrenceDate: explicitHeadlineDate(h),
        action: 'reported-move-after-rate-decision',
        moveDirection: /\bfall|fell|drop|slip|declin/.test(h) ? 'down' : /\bris|rose|gain|climb|jump/.test(h) ? 'up' : 'unknown',
      };
      return { ...base, ...semantic, key: `asset-reaction|gold|${semantic.actor}|${semantic.occurrenceDate || 'undated'}`, strength: 35 };
    }
    return {
      ...base,
      type: `central-bank-${rd.kind}`,
      actor: rd.institution || 'unknown-central-bank',
      occurrenceDate: explicitHeadlineDate(h),
      action: rd.action || null,
      key: `central-context|${rd.institution || 'unknown'}|${rd.kind}|${sha256(significantTokens(headline).join(' ')).slice(0, 16)}`,
      strength: 15,
    };
  }

  if ((tags.includes('geopolitical-sanctions') || tags.includes('shipping'))) {
    const sec = parseSecurityIncidentHeadline(headline);
    if (sec.isSecurityIncident) {
      const semantic = {
        type: 'security-incident', actor: 'security-incident', occurrenceDate: explicitHeadlineDate(h),
        action: sec.actionClass, targetKey: sec.targetKey, locationKey: sec.locationKey,
        casualtyUpdate: sec.casualtyUpdate,
      };
      return {
        ...base,
        ...semantic,
        key: 'security|' + (sec.facilityKey || sec.targetKey || 'unbound') + '|' + sec.actionClass + '|' + (semantic.occurrenceDate || 'undated'),
        strength: sec.isEnergyTransportThreat ? 56 : 28,
      };
    }
  }

  if (tags.includes('energy-supply')) {
    const ee = analyzeEnergyEvidence(headline);
    const semantic = {
      type: ee.demandReduction && !ee.supplyLoss ? 'energy-demand-measure' : 'energy-supply-event',
      actor: 'energy-infrastructure',
      occurrenceDate: explicitHeadlineDate(h),
      action: ee.status,
      commodity: ee.commodity.key,
      subjectKey: energySubjectKey(headline),
    };
    return {
      ...base,
      ...semantic,
      key: `${semantic.type}|${semantic.commodity || 'unknown'}|${semantic.action}|${semantic.occurrenceDate || 'undated'}`,
      strength: ee.supplyLoss || ee.restoration ? 65 : ee.demandReduction ? 30 : 10,
    };
  }

  const weather = parseWeatherHeadline(headline);
  if (weather.isWeather) {
    if (weather.exposureType) {
      // Impact identity is bound to the affected facility/asset and state, not
      // merely the storm. Unknown facilities use conservative content identity.
      const unknown = !weather.facilityKey || weather.facilityKey.endsWith(':unknown');
      const facilityKey = unknown
        ? 'unbound-content:' + significantTokens(headline).slice(0, 18).join(' ')
        : weather.facilityKey;
      const semantic = {
        type: 'weather-impact-event', actor: weather.stormName || 'unnamed-storm', stormType: weather.stormType,
        occurrenceDate: explicitHeadlineDate(h), exposureType: weather.exposureType,
        actionState: weather.actionState, facilityKey,
      };
      return { ...base, ...semantic, key: ['weather-impact', semantic.actor, semantic.exposureType, semantic.actionState, facilityKey, semantic.occurrenceDate || 'undated'].join('|'), strength: 62 };
    }
    const semantic = { type: 'weather-storm', actor: weather.stormName || 'unnamed-storm', occurrenceDate: explicitHeadlineDate(h), action: weather.stormType };
    return { ...base, ...semantic, key: 'weather|' + semantic.actor + '|' + semantic.action + '|' + (semantic.occurrenceDate || 'undated'), strength: 45 };
  }

  if (tags.includes('macro-releases')) {
    const ukCpi = analyzeUkCpiReleaseHeadline(headline);
    if (ukCpi.actual) {
      const semantic = {
        type: 'uk-cpi-yoy-release', actor: 'uk-ons', occurrenceDate: explicitHeadlineDate(h),
        action: 'reported-cpi-yoy-release', value: ukCpi.value, referenceMonth: ukCpi.referenceMonth, referenceYear: ukCpi.referenceYear,
        measureQualifier: ukCpi.measureQualifier,
      };
      return { ...base, ...semantic, key: ['uk-cpi-yoy', semantic.referenceMonth || 'month-unspecified', semantic.value].join('|'), strength: 58 };
    }
    const cpi = analyzeUsCpiReleaseHeadline(headline);
    if (cpi.actual) {
      const semantic = {
        type: 'us-cpi-yoy-release', actor: 'us-bls', occurrenceDate: explicitHeadlineDate(h),
        action: 'reported-cpi-yoy-release', value: cpi.value, referenceMonth: cpi.referenceMonth, referenceYear: cpi.referenceYear,
        measureQualifier: cpi.measureQualifier,
      };
      return { ...base, ...semantic, key: ['us-cpi-yoy', semantic.referenceMonth || 'month-unspecified', semantic.value].join('|'), strength: 58 };
    }
  }

  const move = parseMarketMoveHeadline(headline);
  if (move.isMarketMove) {
    const mv = move.moves.map((m) => m.asset + ':' + m.direction).sort().join(',') || 'unbound';
    const semantic = { type: 'market-move-report', actor: 'market', occurrenceDate: explicitHeadlineDate(h), action: move.forecastOnly ? 'forecasted-move' : 'reported-move', assets: mv, reasonKey: move.reason || 'unattributed', sessionContext: move.sessionContext || 'unspecified' };
    return { ...base, ...semantic, key: 'market-move|' + mv + '|' + semantic.reasonKey + '|' + semantic.sessionContext + '|' + (semantic.occurrenceDate || 'undated'), strength: 46 };
  }
  const policy = parseIssuerPolicyHeadline(headline);
  if (policy?.isIssuerPolicy) {
    const semantic = { type: 'issuer-sector-policy', actor: policy.actor, occurrenceDate: explicitHeadlineDate(h), action: policy.kind, actual: policy.actual };
    return { ...base, ...semantic, key: 'policy|' + semantic.actor + '|' + semantic.action + '|' + (semantic.occurrenceDate || 'undated'), strength: 48 };
  }

  // Fallback for other valid events: normalized significant content, but with
  // channel logos, times and punctuation already absent. This is deliberately
  // weaker than typed identity and is not used for central-bank decisions.
  const sig = significantTokens(headline).slice(0, 24).join(' ');
  return {
    ...base,
    type: 'generic-event',
    actor: null,
    occurrenceDate: explicitHeadlineDate(h),
    action: null,
    key: `generic|${sha256(sig).slice(0, 24)}`,
    strength: Math.min(50, significantTokens(headline).length * 4),
  };
}

function energySubjectKey(headline) {
  const original = String(headline || '');
  const m = original.match(/\b(?:in|at|near)\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)?)/);
  if (m) return 'place:' + m[1].toLowerCase();
  return 'content:' + significantTokens(original).slice(0, 18).join(' ');
}

function numbersConflict(a, b) {
  const am = finite(a?.magnitudePctPoints);
  const bm = finite(b?.magnitudePctPoints);
  if (am != null && bm != null && Math.abs(am - bm) > 0.011) return true;
  const at = a?.targetRange, bt = b?.targetRange;
  if (at && bt && (Math.abs(at.lower - bt.lower) > 0.011 || Math.abs(at.upper - bt.upper) > 0.011)) return true;
  return false;
}

function closeInTime(a, b, hours = 48) {
  const at = Date.parse(a?.observedAt || '');
  const bt = Date.parse(b?.observedAt || '');
  if (!Number.isFinite(at) || !Number.isFinite(bt)) return true;
  return Math.abs(at - bt) <= hours * HOUR;
}

export function identitiesCompatible(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  if (a.malformed || b.malformed) return false;
  if (a.type === 'central-bank-rate-decision') {
    if (a.actor !== b.actor || a.action !== b.action) return false;
    if (a.releaseId && b.releaseId && a.releaseId !== b.releaseId) return false;
    if (a.occurrenceDate && b.occurrenceDate && a.occurrenceDate !== b.occurrenceDate) return false;
    if (numbersConflict(a, b)) return false;
    if ((a.releaseId && a.releaseId === b.releaseId) || (a.occurrenceDate && a.occurrenceDate === b.occurrenceDate)) return true;
    // With no verified occurrence date, temporal proximity is only a fallback
    // disambiguator. It is deliberately not part of the durable identity key;
    // this lets an overnight recycled ticker remain the same occurrence.
    return closeInTime(a, b, 48);
  }
  if (a.type === 'security-incident') {
    if (a.targetKey !== b.targetKey || a.locationKey !== b.locationKey) return false;
    const attackish = (x) => x === 'observed-attack' || x === 'attack-casualty-update';
    if (!(a.action === b.action || (attackish(a.action) && attackish(b.action)))) return false;
    if (a.occurrenceDate && b.occurrenceDate && a.occurrenceDate !== b.occurrenceDate) return false;
    // Casualty totals are not material market figures for this lane; updated
    // tolls are the same underlying occurrence rather than fresh market events.
    return closeInTime(a, b, 72);
  }
  if (a.type === 'energy-supply-event' || a.type === 'energy-demand-measure') {
    if (a.commodity !== b.commodity || a.action !== b.action || a.subjectKey !== b.subjectKey) return false;
    if (a.occurrenceDate && b.occurrenceDate && a.occurrenceDate !== b.occurrenceDate) return false;
    return closeInTime(a, b, 48);
  }
  if (a.type === 'weather-storm') {
    if (a.actor !== b.actor || a.action !== b.action) return false;
    if (a.occurrenceDate && b.occurrenceDate && a.occurrenceDate !== b.occurrenceDate) return false;
    return closeInTime(a, b, 72);
  }
  if (a.type === 'weather-impact-event') {
    if (a.actor !== b.actor || a.stormType !== b.stormType || a.exposureType !== b.exposureType
      || a.actionState !== b.actionState || a.facilityKey !== b.facilityKey) return false;
    if (a.occurrenceDate && b.occurrenceDate && a.occurrenceDate !== b.occurrenceDate) return false;
    return closeInTime(a, b, 72);
  }
  if (a.type === 'uk-cpi-yoy-release') {
    if (a.actor !== b.actor || a.action !== b.action) return false;
    if (Number.isFinite(a.value) && Number.isFinite(b.value) && Math.abs(a.value - b.value) > 0.051) return false;
    if (a.referenceMonth && b.referenceMonth && a.referenceMonth !== b.referenceMonth) return false;
    if (a.referenceYear && b.referenceYear && a.referenceYear !== b.referenceYear) return false;
    return closeInTime(a, b, 24);
  }
  if (a.type === 'us-cpi-yoy-release') {
    if (a.actor !== b.actor || a.action !== b.action) return false;
    if (Number.isFinite(a.value) && Number.isFinite(b.value) && Math.abs(a.value - b.value) > 0.051) return false;
    if (a.referenceMonth && b.referenceMonth && a.referenceMonth !== b.referenceMonth) return false;
    if (a.referenceYear && b.referenceYear && a.referenceYear !== b.referenceYear) return false;
    return closeInTime(a, b, 24);
  }
  if (a.type === 'market-move-report' || a.type === 'issuer-sector-policy') {
    if (a.type !== b.type || a.actor !== b.actor || a.action !== b.action || a.assets !== b.assets || a.reasonKey !== b.reasonKey || (a.sessionContext || 'unspecified') !== (b.sessionContext || 'unspecified') || a.actual !== b.actual) return false;
    if (a.occurrenceDate && b.occurrenceDate && a.occurrenceDate !== b.occurrenceDate) return false;
    return closeInTime(a, b, 48);
  }
  if (a.type === 'asset-market-reaction') {
    if (a.asset !== b.asset || a.action !== b.action || a.actor !== b.actor || a.moveDirection !== b.moveDirection) return false;
    if (a.occurrenceDate && b.occurrenceDate && a.occurrenceDate !== b.occurrenceDate) return false;
    return closeInTime(a, b, 48);
  }
  return a.key === b.key;
}

// Semantic evidence version for audit. It excludes OCR spelling, branding and
// observation time. A stronger complete rendering of the same facts does not
// become a new event merely because punctuation or channel noise changed.
export function materialEvidenceVersion(identity) {
  if (!identity) return 'unknown';
  const clone = { ...identity };
  delete clone.key;
  delete clone.strength;
  delete clone.observedAt;
  delete clone.malformed;
  delete clone.invalidReason;
  return sha256(JSON.stringify(stable(clone))).slice(0, 24);
}

export function identityStrength(identity, ev = null) {
  if (!identity) return 0;
  let s = identity.strength || 0;
  if (ev?.scoreMeta?.releaseSurprise?.exactIdentity) s += 20;
  if (ev?.scoreMeta?.research?.status === 'related-authority-report') s += 10;
  return s;
}

export function strongerIdentityEvent(a, b) {
  return identityStrength(buildEventIdentity(a), a) >= identityStrength(buildEventIdentity(b), b) ? a : b;
}
