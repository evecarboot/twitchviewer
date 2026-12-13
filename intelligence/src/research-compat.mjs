// Compatibility rules for reusing research evidence. A research object is not
// merely a status string: it is valid only for the exact current headline and
// event evidence revision it checked, with usable provenance and typed support.
import { parseMarketMoveHeadline, parseIssuerPolicyHeadline } from './market-evidence.mjs';
import { parseWeatherHeadline } from './weather-evidence.mjs';
import { analyzeRateHeadline } from './rate-evidence.mjs';
import { parseSecurityIncidentHeadline, SECURITY_THREAT_EVIDENCE_VERSION } from './security-evidence.mjs';

export function researchLaneOfHeadline(headline) {
  if (parseSecurityIncidentHeadline(headline).isEnergyTransportThreat) return 'security-energy-threat';
  if (parseWeatherHeadline(headline).isWeather) return 'weather';
  const rate = analyzeRateHeadline(headline);
  if (/\bgold\b/i.test(String(headline || '')) && rate.marketReaction) return 'gold-market-reaction';
  const mv = parseMarketMoveHeadline(headline);
  if (mv.isMarketMove && !mv.forecastOnly) return 'market-move';
  if (parseIssuerPolicyHeadline(headline)?.isIssuerPolicy) return 'issuer-policy';
  if (rate.isDecision) return 'central-bank';
  return 'other';
}

function successful(research) {
  return research?.status === 'related-authority-report' || research?.status === 'corroborated-by-broadcaster';
}

function typedSuccessCompatible(lane, claimSupport, research = null, ev = null) {
  if (lane === 'security-energy-threat') {
    const st = claimSupport?.securityThreat;
    return st?.supportedActual === true && st.contradictory !== true && st.dateConsistency === true
      && st.actualEventClause === true && st.evidenceSemanticsVersion === SECURITY_THREAT_EVIDENCE_VERSION;
  }
  if (lane === 'market-move') {
    const mm = claimSupport?.marketMove;
    return mm?.supportedActual === true && mm.contradictory !== true && mm.forecastOnly !== true
      && mm.dateConsistency === true && mm.sessionMismatch !== true;
  }
  if (lane === 'weather') {
    const w = claimSupport?.weather;
    return w?.sameNamedStorm === true && w.supportedActual === true && w.contradictory !== true && w.dateConsistency === true;
  }
  if (lane === 'issuer-policy') return claimSupport?.issuerPolicy?.supportedActual === true;
  if (lane === 'central-bank') {
    return claimSupport?.actorAction === true && claimSupport?.actionMagnitude !== false && claimSupport?.targetRange !== false
      && !!(claimSupport?.occurrenceDate || research?.occurrenceDate);
  }
  if (lane === 'gold-market-reaction') {
    const eventDay = String(ev?.createdAt || ev?.lastSeenAt || '').slice(0, 10);
    const evidenceDay = String(research?.publishedAt || '').slice(0, 10);
    const sameDate = research?.sameDate === true || (eventDay && evidenceDay && eventDay === evidenceDay);
    const typedMove = claimSupport?.marketMove?.supportedActual === true && claimSupport?.marketMove?.contradictory !== true
      && claimSupport?.marketMove?.dateConsistency === true && claimSupport?.marketMove?.sessionMismatch !== true;
    return (claimSupport?.assetDirection === true || typedMove) && claimSupport?.actorAction !== false && sameDate;
  }
  return true;
}

function typedContradictionCompatible(lane, claimSupport, research = null, ev = null) {
  if (lane === 'security-energy-threat') return claimSupport?.securityThreat?.contradictory === true && claimSupport?.securityThreat?.dateConsistency === true
    && claimSupport?.securityThreat?.evidenceSemanticsVersion === SECURITY_THREAT_EVIDENCE_VERSION;
  if (lane === 'market-move') return claimSupport?.marketMove?.contradictory === true && claimSupport?.marketMove?.dateConsistency === true;
  if (lane === 'weather') return claimSupport?.weather?.contradictory === true && claimSupport?.weather?.dateConsistency === true;
  if (lane === 'issuer-policy') return claimSupport?.issuerPolicy?.contradictory === true;
  if (lane === 'gold-market-reaction') {
    const eventDay = String(ev?.createdAt || ev?.lastSeenAt || '').slice(0, 10);
    const evidenceDay = String(research?.publishedAt || '').slice(0, 10);
    const sameDate = research?.sameDate === true || (eventDay && evidenceDay && eventDay === evidenceDay);
    return claimSupport?.marketMove?.contradictory === true && sameDate;
  }
  return true;
}

export function researchEvidenceBound(ev, research) {
  if (!ev || !research || typeof research !== 'object') return false;
  // Exact headline binding is mandatory even before deciding whether the
  // result is positive, negative, or merely a transient/inconclusive attempt.
  if (!research.checkedHeadline || research.checkedHeadline !== ev.canonicalHeadline) return false;
  // Store-backed events have durable evidence versions. Legacy rows whose
  // research predates this binding are not reusable; they must be reverified.
  if (ev.evidenceVersion && research.evidenceVersion !== ev.evidenceVersion) return false;
  return Number.isFinite(Date.parse(research.checkedAt || ''));
}

export function researchEvidenceCompatible(ev, research) {
  if (!researchEvidenceBound(ev, research)) return false;
  const lane = researchLaneOfHeadline(ev.canonicalHeadline || '');
  if (successful(research)) {
    if (!research.source || !research.url) return false;
    return typedSuccessCompatible(lane, research.claimSupport, research, ev);
  }
  if (research.failureReason === 'contradictory') {
    // A negative truth gate is strong evidence only when the typed contradiction
    // itself was recorded against this exact current event. A stale/generic
    // contradiction must never suppress a different or updated occurrence.
    return typedContradictionCompatible(lane, research.claimSupport, research, ev);
  }
  return false;
}
