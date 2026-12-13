// Provider-independent economic release surprise engine. The calculation layer
// is pure and deterministic: exact same-release identity + validated official
// actual evidence + validated pre-release consensus snapshots in, signed
// actual-minus-forecast out. It never guesses missing consensus, never converts
// between unlike units, and never treats a post-release snapshot as evidence.
import { SCHEDULE, releaseResultStatus, blsCpiApiUrl, validateBlsCpiParsed, onsCpiApiUrl, validateOnsCpiParsed, boeBankRateCsvUrl, validateBoeBankRateParsed } from './calendar.mjs';
import { analyzeRateHeadline, parseRateMoveMagnitude } from './rate-evidence.mjs';

const MINUTE = 60000;
const HOUR = 3600000;
const IDENTITY_KEYS = ['currency', 'region', 'indicator', 'unit', 'measure', 'frequency', 'rateBasis', 'referencePeriod', 'seriesId', 'datasetId'];
const round6 = (n) => Math.round(n * 1e6) / 1e6;
const round3 = (n) => Math.round(n * 1e3) / 1e3;
const ms = (v) => Date.parse(v);

function sameText(a, b, { upper = false } = {}) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return upper ? a.toUpperCase() === b.toUpperCase() : a === b;
}

export function releaseIdentityErrors(obj, release) {
  const errors = [];
  if (!sameText(obj?.releaseId, release?.id)) errors.push('releaseId-mismatch');
  for (const k of IDENTITY_KEYS) {
    if (release[k] == null) continue;
    const upper = k === 'currency' || k === 'region';
    if (!sameText(obj?.[k], release[k], { upper })) errors.push(`${k}-mismatch`);
  }
  if (!Number.isFinite(ms(obj?.releaseAt)) || ms(obj.releaseAt) !== ms(release.releaseAt)) errors.push('releaseAt-mismatch');
  return errors;
}

// Validate one typed pre-release consensus snapshot against one exact release.
// capturedAt is when the source evidence was observed; recordedAt is when the
// local supported interface immutable-appended it. BOTH must predate releaseAt.
export function validateConsensusSnapshot(input, release, {
  now = new Date(),
  maxPreReleaseAgeHours = 72,
} = {}) {
  const x = input && typeof input === 'object' ? input : {};
  const errors = releaseIdentityErrors(x, release);
  if (x.permissionBasis !== 'owner-entered' && x.permissionBasis !== 'explicitly-permitted') errors.push('permission-basis-invalid');
  if (!Number.isFinite(x.value)) errors.push('value-missing-or-nonnumeric');
  if (release.measure === 'rate-level' && Number.isFinite(x.value) && Math.abs(x.value) > 100) errors.push('rate-level-implausible');
  if (typeof x.provider !== 'string' || !x.provider) errors.push('provider-missing');
  if (typeof x.sourceName !== 'string' || !x.sourceName) errors.push('sourceName-missing');
  const captured = ms(x.capturedAt);
  const recorded = ms(x.recordedAt);
  const releaseAt = ms(release.releaseAt);
  if (!Number.isFinite(captured)) errors.push('capturedAt-missing-or-invalid');
  if (!Number.isFinite(recorded)) errors.push('recordedAt-missing-or-invalid');
  if (Number.isFinite(captured) && captured >= releaseAt) errors.push('after-release-capture');
  if (Number.isFinite(recorded) && recorded >= releaseAt) errors.push('after-release-record');
  if (Number.isFinite(captured) && Number.isFinite(recorded) && captured > recorded + 5 * MINUTE) errors.push('capture-after-record-inconsistent');
  if (Number.isFinite(captured) && releaseAt - captured > maxPreReleaseAgeHours * HOUR) errors.push('stale-prerelease-snapshot');
  const nowMs = now instanceof Date ? now.getTime() : ms(now);
  if (Number.isFinite(nowMs) && Number.isFinite(captured) && captured > nowMs + 5 * MINUTE) errors.push('capture-in-future');
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    snapshot: {
      provider: x.provider,
      permissionBasis: x.permissionBasis,
      sourceName: x.sourceName,
      sourceUrl: x.sourceUrl || null,
      releaseId: x.releaseId,
      currency: x.currency.toUpperCase(),
      region: x.region.toUpperCase(),
      indicator: x.indicator,
      releaseAt: new Date(releaseAt).toISOString(),
      unit: x.unit,
      measure: x.measure,
      frequency: x.frequency,
      rateBasis: x.rateBasis || null,
      referencePeriod: x.referencePeriod || null,
      seriesId: x.seriesId || null,
      value: x.value,
      capturedAt: new Date(captured).toISOString(),
      recordedAt: new Date(recorded).toISOString(),
      previousValue: x.previousValue ?? null,
      revisedPreviousValue: x.revisedPreviousValue ?? null,
    },
  };
}

// Validate official actual evidence. Published timing is the release evidence
// time, not the later local retrieval time; retrievedAt is provenance only.
export function validateActualEvidence(input, release) {
  const x = input && typeof input === 'object' ? input : {};
  const errors = releaseIdentityErrors(x, release);
  if (x.official !== true) errors.push('actual-not-official');
  if (!Number.isFinite(x.value)) errors.push('actual-value-missing-or-nonnumeric');
  if (release.measure === 'rate-level' && Number.isFinite(x.value) && Math.abs(x.value) > 100) errors.push('actual-rate-level-implausible');
  if (x.previousValue != null && !Number.isFinite(x.previousValue)) errors.push('previous-value-invalid');
  if (x.revisedPreviousValue != null && !Number.isFinite(x.revisedPreviousValue)) errors.push('revised-previous-value-invalid');
  const upperBoundObservation=x.publicationTimeBasis==='first-official-api-observation-upper-bound';
  const published = upperBoundObservation ? ms(x.firstObservedAt) : ms(x.publishedAt);
  const releaseAt = ms(release.releaseAt);
  if(upperBoundObservation&&x.publishedAt!=null)errors.push('publication-time-conflated-with-first-observation');
  if (!Number.isFinite(published)) errors.push(upperBoundObservation?'first-observation-missing-or-invalid':'publishedAt-missing-or-invalid');
  else {
    if (published < releaseAt - 5 * MINUTE) errors.push('published-before-release-window');
    if (published > releaseAt + 24 * HOUR) errors.push('published-outside-release-window');
  }
  if (typeof x.sourceUrl !== 'string' || !/^https:\/\//.test(x.sourceUrl)) errors.push('official-source-url-missing');
  if (errors.length) return { ok: false, errors };
  return { ok: true, actual: x };
}

function compactSnapshot(s) {
  return {
    provider: s.provider,
    permissionBasis: s.permissionBasis,
    sourceName: s.sourceName,
    sourceUrl: s.sourceUrl,
    value: s.value,
    capturedAt: s.capturedAt,
    recordedAt: s.recordedAt,
  };
}

// Multiple independent snapshots must agree within a small rounding tolerance.
// Conflicts fail closed; the newest agreeing snapshot is used. No averaging,
// interpolation, or fallback to previous values — those would fabricate consensus.
export function consensusEvidenceForRelease(entries, release, opts = {}) {
  const valid = [];
  const rejected = [];
  for (const entry of entries || []) {
    const v = validateConsensusSnapshot(entry, release, opts);
    if (v.ok) valid.push(v.snapshot);
    else rejected.push({ provider: entry?.provider || null, releaseId: entry?.releaseId || null, reasons: v.errors.slice(0, 6) });
  }
  if (!valid.length) return { status: 'missing-consensus', valid, rejected };
  valid.sort((a, b) => ms(a.capturedAt) - ms(b.capturedAt) || ms(a.recordedAt) - ms(b.recordedAt));
  const newest = valid[valid.length - 1];
  const toleranceBp = opts.consensusToleranceBp ?? 0.5;
  const values = [...new Set(valid.map((s) => round6(s.value)))];
  const conflicts = valid.filter((s) => Math.abs((s.value - newest.value) * 100) > toleranceBp);
  if (conflicts.length) {
    return { status: 'conflicting-consensus', valid, rejected, values, snapshots: valid.slice(-5).map(compactSnapshot) };
  }
  return {
    status: 'ok',
    value: newest.value,
    capturedAt: newest.capturedAt,
    recordedAt: newest.recordedAt,
    sourceCount: new Set(valid.map((s) => `${s.provider}:${s.sourceName}`)).size,
    snapshots: valid.slice(-5).map(compactSnapshot),
    valid,
    rejected,
  };
}

// Pure actual-minus-forecast calculation. For rate levels both values are in
// percent; multiplying by 100 yields basis points. Positive means the actual
// post-decision rate is higher than forecast (relatively hawkish), negative
// means lower (relatively dovish), regardless of whether the decision itself
// was a hike, cut or hold. This correctly makes a smaller-than-expected cut hawkish.
export function assessRateSurprise({ release, actual, consensusEntries = [], now = new Date(), maxPreReleaseAgeHours = 72 } = {}) {
  const identity = {
    releaseId: release?.id,
    currency: release?.currency,
    region: release?.region,
    indicator: release?.indicator,
    releaseAt: release?.releaseAt,
    unit: release?.unit,
    measure: release?.measure,
    frequency: release?.frequency,
    rateBasis: release?.rateBasis || null,
    referencePeriod: release?.referencePeriod || null,
    seriesId: release?.seriesId || null,
    datasetId: release?.datasetId || null,
  };
  const av = validateActualEvidence(actual, release);
  const exactIdentity = releaseIdentityErrors(actual, release).length === 0;
  if (!av.ok) {
    return {
      applicable: true, exactIdentity, officialActual: false,
      status: 'missing-actual', reasons: av.errors, ...identity,
    };
  }
  const consensus = consensusEvidenceForRelease(consensusEntries, release, { now, maxPreReleaseAgeHours });
  const common = {
    applicable: true,
    exactIdentity,
    officialActual: true,
    ...identity,
    outcome: av.actual.outcome || null,
    actualValue: av.actual.value,
    previousValue: av.actual.previousValue ?? null,
    revisedPreviousValue: av.actual.revisedPreviousValue ?? null,
    targetRange: av.actual.targetRange || null,
    magnitudePctPoints: av.actual.magnitudePctPoints ?? null,
    actualPublishedAt: av.actual.publishedAt,
    actualSourceUrl: av.actual.sourceUrl,
  };
  if (consensus.status !== 'ok') {
    return {
      ...common,
      status: consensus.status,
      forecastValue: null,
      diffBp: null,
      rejectedConsensus: consensus.rejected.slice(0, 5),
      consensusValues: consensus.values || [],
    };
  }
  const diffBp = round3((av.actual.value - consensus.value) * 100);
  const eps = 0.01;
  const status = diffBp > eps ? 'hawkish' : diffBp < -eps ? 'dovish' : 'in-line';
  return {
    ...common,
    status,
    forecastValue: consensus.value,
    diffBp,
    consensus: {
      value: consensus.value,
      capturedAt: consensus.capturedAt,
      recordedAt: consensus.recordedAt,
      sourceCount: consensus.sourceCount,
      snapshots: consensus.snapshots,
    },
    rejectedConsensus: consensus.rejected.slice(0, 5),
  };
}

// Parse one decimal/fraction/mixed-fraction percent token used in Fed target
// ranges: "4", "4.25", "1/4", "4-1/4". Negative simple values are accepted.
export function parsePercentToken(token) {
  const t = String(token || '').trim();
  let m = t.match(/^([+-]?\d+)-(\d+)\/(\d+)$/);
  if (m) {
    const whole = parseFloat(m[1]);
    const frac = parseInt(m[2], 10) / parseInt(m[3], 10);
    return whole < 0 ? whole - frac : whole + frac;
  }
  m = t.match(/^([+-]?\d+)\/(\d+)$/);
  if (m) return parseInt(m[1], 10) / parseInt(m[2], 10);
  m = t.match(/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/);
  if (m) return parseFloat(t);
  return null;
}

// Parse target-range text such as "4 to 4-1/4 percent" into explicit bounds
// and midpoint. Never treats a bound as a midpoint silently.
export function parseTargetRangePercent(text) {
  const m = String(text || '').toLowerCase().match(/([+\d/.-]+)\s+to\s+([+\d/.-]+)\s*percent/);
  if (!m) return null;
  const lower = parsePercentToken(m[1]);
  const upper = parsePercentToken(m[2]);
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper < lower) return null;
  return { lower, upper, midpoint: round6((lower + upper) / 2) };
}

// Convert the strict official FOMC parse into typed numeric actual evidence.
export function actualEvidenceFromFomc(release, resultStatus) {
  const parsed = resultStatus?.result;
  const range = parseTargetRangePercent(parsed?.rangeText);
  if (!range) return { ok: false, errors: ['target-range-unparsed'] };
  let magnitude = parsed?.magnitude;
  if (parsed?.outcome === 'hold') magnitude = 0;
  if (!Number.isFinite(magnitude)) return { ok: false, errors: ['decision-magnitude-unparsed'] };
  const midpoint = range.midpoint;
  const previousValue = parsed.outcome === 'hike'
    ? midpoint - magnitude
    : parsed.outcome === 'cut'
      ? midpoint + magnitude
      : midpoint;
  return {
    ok: true,
    evidence: {
      releaseId: release.id,
      currency: release.currency,
      region: release.region,
      indicator: release.indicator,
      releaseAt: release.releaseAt,
      unit: release.unit,
      measure: release.measure,
      frequency: release.frequency,
      rateBasis: release.rateBasis,
      value: midpoint,
      previousValue: round6(previousValue),
      revisedPreviousValue: null,
      outcome: parsed.outcome,
      magnitudePctPoints: magnitude,
      targetRange: range,
      publishedAt: release.releaseAt,
      retrievedAt: resultStatus.fetchedAt || null,
      sourceUrl: resultStatus.url,
      sourceName: 'Federal Reserve',
      official: true,
    },
  };
}

// Typed actual evidence for the BLS CPI YoY lane. firstObservedAt is the
// first bounded official-API observation after release — an upper-bound
// publication observation, not a pretend exact wire timestamp.
export function actualEvidenceFromCpi(release, resultStatus) {
  const p = resultStatus?.result;
  const errors = p ? validateBlsCpiParsed(p, release?.referencePeriod) : ['cpi-actual-unparsed'];
  const expectedUrl = blsCpiApiUrl(release?.referencePeriod || '');
  if (resultStatus?.url !== expectedUrl) errors.push('official-provenance-url-mismatch');
  const fetched = ms(resultStatus?.fetchedAt);
  const firstObserved = ms(resultStatus?.firstObservedAt);
  const expires = ms(resultStatus?.expiresAt);
  const releaseAt = ms(release?.releaseAt);
  if (!Number.isFinite(fetched) || fetched < releaseAt) errors.push('retrieval-time-invalid');
  if (!Number.isFinite(firstObserved) || firstObserved < releaseAt || firstObserved > fetched || firstObserved > releaseAt + 24 * HOUR) errors.push('first-observation-time-invalid');
  if (!Number.isFinite(expires) || expires <= fetched) errors.push('cache-expiry-invalid');
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    evidence: {
      releaseId: release.id,
      currency: release.currency,
      region: release.region,
      indicator: release.indicator,
      releaseAt: release.releaseAt,
      unit: release.unit,
      measure: release.measure,
      frequency: release.frequency,
      referencePeriod: release.referencePeriod,
      seriesId: p.seriesId,
      value: p.value,
      preciseValue: p.preciseValue,
      previousValue: null,
      revisedPreviousValue: null,
      revisionOfCurrentFrom: resultStatus.revisedFrom ?? null,
      publishedAt: null,
      firstObservedAt: resultStatus.firstObservedAt,
      publicationTimeBasis: 'first-official-api-observation-upper-bound',
      publicationTimeExact: false,
      retrievedAt: resultStatus.fetchedAt,
      cacheExpiresAt: resultStatus.expiresAt,
      cacheFresh: resultStatus.cacheFresh ?? null,
      sourceUrl: resultStatus.url,
      sourceName: 'US Bureau of Labor Statistics public API',
      official: true,
      indexValue: p.indexValue,
      baseIndexValue: p.baseIndexValue,
      derivation: p.derivation,
    },
  };
}

// Typed actual evidence for the ONS UK headline CPI annual-rate lane. The
// official structured series is the actual release evidence; because ONS exposes
// date-level observation updates rather than an exact timestamp, firstObservedAt
// is explicitly an upper-bound first official API observation.
export function actualEvidenceFromUkCpi(release, resultStatus) {
  const p = resultStatus?.result;
  const errors = p ? validateOnsCpiParsed(p, release?.referencePeriod) : ['uk-cpi-actual-unparsed'];
  if (resultStatus?.url !== onsCpiApiUrl(release?.referencePeriod || '')) errors.push('official-provenance-url-mismatch');
  const fetched = ms(resultStatus?.fetchedAt);
  const firstObserved = ms(resultStatus?.firstObservedAt);
  const expires = ms(resultStatus?.expiresAt);
  const releaseAt = ms(release?.releaseAt);
  if (!Number.isFinite(fetched) || fetched < releaseAt) errors.push('retrieval-time-invalid');
  if (!Number.isFinite(firstObserved) || firstObserved < releaseAt || firstObserved > fetched || firstObserved > releaseAt + 24 * HOUR) errors.push('first-observation-time-invalid');
  if (!Number.isFinite(expires) || expires <= fetched) errors.push('cache-expiry-invalid');
  if (resultStatus?.cacheFresh !== true) errors.push('official-cache-not-current');
  const updateDate = ms(p?.observationUpdateDate);
  if (!Number.isFinite(updateDate) || updateDate > firstObserved || updateDate > fetched || updateDate > releaseAt + 24 * HOUR || updateDate < releaseAt - 24 * HOUR) errors.push('observation-update-time-invalid');
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    evidence: {
      releaseId: release.id,
      currency: release.currency,
      region: release.region,
      indicator: release.indicator,
      releaseAt: release.releaseAt,
      unit: release.unit,
      measure: release.measure,
      frequency: release.frequency,
      referencePeriod: release.referencePeriod,
      seriesId: p.seriesId,
      datasetId: p.datasetId,
      value: p.value,
      preciseValue: p.preciseValue,
      previousValue: null,
      revisedPreviousValue: null,
      revisionOfCurrentFrom: resultStatus.revisedFrom ?? null,
      publishedAt: null,
      firstObservedAt: resultStatus.firstObservedAt,
      publicationTimeBasis: 'first-official-api-observation-upper-bound',
      publicationTimeExact: false,
      retrievedAt: resultStatus.fetchedAt,
      cacheExpiresAt: resultStatus.expiresAt,
      cacheFresh: resultStatus.cacheFresh,
      sourceUrl: resultStatus.url,
      sourceName: 'UK Office for National Statistics time series JSON',
      official: true,
      derivation: p.derivation,
      observationUpdateDate: p.observationUpdateDate,
    },
  };
}

// Typed actual evidence for a Bank of England Bank Rate decision. The IADB
// decision-day observation is official series evidence; exact publication time
// remains an upper-bound first observation rather than a fabricated timestamp.
export function actualEvidenceFromBoeRate(release, resultStatus) {
  const p = resultStatus?.result;
  const errors = p ? validateBoeBankRateParsed(p, release?.referencePeriod) : ['boe-rate-actual-unparsed'];
  if (resultStatus?.url !== boeBankRateCsvUrl(release?.referencePeriod || '')) errors.push('official-provenance-url-mismatch');
  const fetched = ms(resultStatus?.fetchedAt);
  const firstObserved = ms(resultStatus?.firstObservedAt);
  const expires = ms(resultStatus?.expiresAt);
  const releaseAt = ms(release?.releaseAt);
  if (!Number.isFinite(fetched) || fetched < releaseAt) errors.push('retrieval-time-invalid');
  if (!Number.isFinite(firstObserved) || firstObserved < releaseAt || firstObserved > fetched || firstObserved > releaseAt + 24 * HOUR) errors.push('first-observation-time-invalid');
  if (!Number.isFinite(expires) || expires <= fetched) errors.push('cache-expiry-invalid');
  if (resultStatus?.cacheFresh !== true) errors.push('official-cache-not-current');
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    evidence: {
      releaseId: release.id,
      currency: release.currency,
      region: release.region,
      indicator: release.indicator,
      releaseAt: release.releaseAt,
      unit: release.unit,
      measure: release.measure,
      frequency: release.frequency,
      rateBasis: release.rateBasis,
      referencePeriod: release.referencePeriod,
      seriesId: p.seriesId,
      value: p.value,
      preciseValue: p.preciseValue,
      previousValue: p.previousValue,
      revisedPreviousValue: null,
      outcome: p.outcome,
      magnitudePctPoints: p.magnitudePctPoints,
      publishedAt: null,
      firstObservedAt: resultStatus.firstObservedAt,
      publicationTimeBasis: 'first-official-api-observation-upper-bound',
      publicationTimeExact: false,
      retrievedAt: resultStatus.fetchedAt,
      cacheExpiresAt: resultStatus.expiresAt,
      cacheFresh: resultStatus.cacheFresh,
      sourceUrl: resultStatus.url,
      sourceName: 'Bank of England Interactive Database IUDBEDR',
      official: true,
      derivation: p.derivation,
      decisionDate: p.decisionDate,
      previousObservationDate: p.previousObservationDate,
    },
  };
}

// Generic percent-release assessment. The calculation is still strictly
// actual-minus-consensus in identical units; no causal or market direction is
// inferred here.
export function assessReleaseSurprise(args) {
  return assessRateSurprise(args);
}

const FED_RE = /\b(federal reserve|fomc|fed)\b/;
const OTHER_BANK_RE = /\b(bank of england|boe|ecb|european central bank|bank of japan|boj|pboc|rba)\b/;
const SPECULATIVE_RE = /\b(expected to|decision expected|rate (?:cut|hike) expected|forecast|could|may|might|whether|weighs|considers|calls for|urges|rumou?r|pressure|preview|unlikely|next week|next month|tomorrow)\b/;

export function detectRateAction(headline) {
  const rd = analyzeRateHeadline(headline);
  if (rd.speculative || rd.kind === 'preview') return { action: null, speculative: true, evidence: rd };
  if (rd.isDecision) return { action: rd.action, speculative: false, evidence: rd };
  return { action: null, speculative: false, evidence: rd };
}

// Guard against stale metadata being reused after a correction or against a
// nonexact headline. This is deliberately scoped to validated USD/FOMC rate
// decisions in this milestone.
export function headlineMatchesRateAssessment(assessment, headline) {
  const h = String(headline || '').toLowerCase();
  const boe = /\b(bank of england|boe)\b/.test(h);
  if (assessment?.currency === 'GBP' && assessment?.region === 'UK') {
    if (!boe) return false;
  } else if (assessment?.currency !== 'USD' || !FED_RE.test(h)) return false;
  const action = detectRateAction(h);
  return !action.speculative && action.action === assessment?.outcome;
}

export function parseHeadlineRateMagnitude(headline) {
  // Only an explicit move magnitude counts. Target-range levels such as the
  // real CNA text "between 4% and 4.25%" are rate levels, not a 4pp move.
  return parseRateMoveMagnitude(String(headline || '').toLowerCase());
}

export function looksLikeFomcRateDecision(headline) {
  const h = String(headline || '').toLowerCase();
  return FED_RE.test(h) && !!detectRateAction(h).action;
}

// Exact same-occurrence matcher. A result is usable only when the broadcast
// observation is inside a tight post-release window, the bank and action match,
// and any explicit headline magnitude agrees with the official statement.
export function matchFomcRelease(headline, seenAt, results = {}, now = new Date(), { postReleaseMatchHours = 6 } = {}) {
  const h = String(headline || '').toLowerCase();
  if (OTHER_BANK_RE.test(h) && !FED_RE.test(h)) return { matched: false, reason: 'wrong-region-or-central-bank' };
  if (!FED_RE.test(h)) return { matched: false, reason: 'federal-reserve-not-identified' };
  const actionInfo = detectRateAction(h);
  if (actionInfo.speculative) return { matched: false, reason: 'speculative-or-preview-not-actual-decision' };
  if (!actionInfo.action) return { matched: false, reason: 'decision-action-not-established' };
  const seen = ms(seenAt);
  if (!Number.isFinite(seen)) return { matched: false, reason: 'broadcast-time-missing' };
  let sawResult = false;
  let sawTiming = false;
  let sawAction = false;
  const releases = [...SCHEDULE].filter((r) => r.id.startsWith('fomc-')).sort((a, b) => ms(b.releaseAt) - ms(a.releaseAt));
  for (const release of releases) {
    const st = releaseResultStatus(release, results, now);
    if (!st.result) continue;
    sawResult = true;
    const at = ms(release.releaseAt);
    if (seen < at - 5 * MINUTE || seen > at + postReleaseMatchHours * HOUR) continue;
    sawTiming = true;
    if (st.result.outcome !== actionInfo.action) continue;
    sawAction = true;
    const headlineMag = parseHeadlineRateMagnitude(h);
    if (headlineMag != null && (!Number.isFinite(st.result.magnitude) || Math.abs(st.result.magnitude - headlineMag) > 0.001)) {
      return { matched: false, reason: 'decision-magnitude-mismatch' };
    }
    const actual = actualEvidenceFromFomc(release, st);
    if (!actual.ok) return { matched: false, reason: actual.errors[0] || 'actual-evidence-invalid' };
    return { matched: true, release, resultStatus: st, actual: actual.evidence, action: actionInfo.action };
  }
  if (!sawResult) return { matched: false, reason: 'official-result-not-verified' };
  if (!sawTiming) return { matched: false, reason: 'outside-release-time-window' };
  if (!sawAction) return { matched: false, reason: 'decision-action-mismatch' };
  return { matched: false, reason: 'exact-release-not-matched' };
}

export function looksLikeBoeRateDecision(headline) {
  const h = String(headline || '').toLowerCase();
  return /\b(bank of england|boe)\b/.test(h) && !!detectRateAction(h).action;
}

// Exact same-occurrence matcher for the bounded BoE Bank Rate lane. A fresh
// official IADB decision-day row, action, optional magnitude and tight timing
// must all agree; the series level alone is never a substitute for identity.
export function matchBoeRateRelease(headline, seenAt, results = {}, now = new Date(), { postReleaseMatchHours = 6 } = {}) {
  const h = String(headline || '').toLowerCase();
  if (!/\b(bank of england|boe)\b/.test(h)) return { matched: false, reason: 'bank-of-england-not-identified' };
  const actionInfo = detectRateAction(h);
  if (actionInfo.speculative) return { matched: false, reason: 'speculative-or-preview-not-actual-decision' };
  if (!actionInfo.action) return { matched: false, reason: 'decision-action-not-established' };
  const seen = ms(seenAt);
  if (!Number.isFinite(seen)) return { matched: false, reason: 'broadcast-time-missing' };
  let sawResult = false, sawTiming = false, sawAction = false;
  const releases = [...SCHEDULE].filter((r) => r.id.startsWith('boe-bank-rate-')).sort((a, b) => ms(b.releaseAt) - ms(a.releaseAt));
  for (const release of releases) {
    const st = releaseResultStatus(release, results, now);
    if (!st.result) continue;
    sawResult = true;
    const at = ms(release.releaseAt);
    if (seen < at - 5 * MINUTE || seen > at + postReleaseMatchHours * HOUR) continue;
    sawTiming = true;
    if (st.result.outcome !== actionInfo.action) continue;
    sawAction = true;
    const headlineMag = parseHeadlineRateMagnitude(h);
    if (headlineMag != null && (!Number.isFinite(st.result.magnitudePctPoints) || Math.abs(st.result.magnitudePctPoints - headlineMag) > 0.001)) {
      return { matched: false, reason: 'decision-magnitude-mismatch' };
    }
    const actual = actualEvidenceFromBoeRate(release, st);
    if (!actual.ok) return { matched: false, reason: actual.errors[0] || 'actual-evidence-invalid' };
    return { matched: true, release, resultStatus: st, actual: actual.evidence, action: actionInfo.action };
  }
  if (!sawResult) return { matched: false, reason: 'official-result-not-verified' };
  if (!sawTiming) return { matched: false, reason: 'outside-release-time-window' };
  if (!sawAction) return { matched: false, reason: 'decision-action-mismatch' };
  return { matched: false, reason: 'exact-release-not-matched' };
}

const CPI_TOPIC_RE=/\b(cpi|consumer price index|inflation)\b/;
const CPI_US_RE=/\b(us|u\.s\.|u s|united states|american|bls)\b/;
const CPI_OTHER_REGION_RE=/\b(uk|britain|british|united kingdom|ons|eurozone|euro area|japan|china|canada|australia)\b/;
const CPI_SPECULATIVE_RE=/\b(due|expected|forecast|could|may|might|preview|tomorrow|next week|next month|projected|likely to)\b/;
const CPI_MONTHLY_RE=/\b(month-on-month|month over month|mom\b|monthly change|monthly increase|monthly rise|monthly fall)\b/;
const CPI_MONTH_RE=/\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/;
const CPI_MONTH_INDEX={january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12};

// Bounded broadcast parser for the single implemented macro lane. A bare
// "US inflation is X%" report is treated as the standard annual CPI inflation
// rate only when no monthly/MoM qualifier is present; explicit MoM evidence is
// rejected rather than silently compared with the YoY official series.
export function analyzeUsCpiReleaseHeadline(headline){
 const h=' '+String(headline||'').toLowerCase().replace(/[’']/g,"'")+' ';
 const out={isUsCpiRelease:false,actual:false,speculative:false,value:null,referenceMonth:null,referenceYear:null,measureQualifier:null,reason:null};
 if(/\b(core|excluding food|ex-food|supercore|pce|personal consumption expenditures)\b/.test(h)){out.reason='wrong-inflation-measure';return out}
 if(!CPI_TOPIC_RE.test(h)){out.reason='cpi-topic-not-present';return out}
 if(CPI_OTHER_REGION_RE.test(h)){out.reason='foreign-or-mixed-region';return out}
 if(!CPI_US_RE.test(h)){out.reason='us-not-identified';return out}
 if(CPI_SPECULATIVE_RE.test(h)){out.speculative=true;out.reason='speculative-or-preview-not-release';return out}
 if(/\b(not|denies|denied|denial)\b/.test(h)){out.reason='denial-or-negation-not-release';return out}
 const nums=[...h.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:percent|%)/g)].map((m)=>Number(m[1]));
 const distinct=[...new Set(nums)];
 if(!distinct.length){out.reason='numeric-reading-missing';return out}
 if(distinct.length>1){out.reason='ambiguous-multiple-percent-values';return out}
 out.value=distinct[0];
 const monthMatches=[...h.matchAll(new RegExp(CPI_MONTH_RE.source,'g'))].map((m)=>m[1]);
 const distinctMonths=[...new Set(monthMatches)];
 if(distinctMonths.length>1){out.reason='ambiguous-multiple-reference-months';return out}
 if(distinctMonths.length===1)out.referenceMonth=CPI_MONTH_INDEX[distinctMonths[0]];
 const years=[...h.matchAll(/\b(20\d\d)\b/g)].map((m)=>Number(m[1]));
 const distinctYears=[...new Set(years)];
 if(distinctYears.length>1){out.reason='ambiguous-multiple-years';return out}
 if(distinctYears.length===1)out.referenceYear=distinctYears[0];
 if(CPI_MONTHLY_RE.test(h)||/\bannualized\b/.test(h)){out.measureQualifier='not-yoy';out.reason='monthly-or-annualized-reading-not-yoy';return out}
 if(/\b(year-on-year|year over year|y\/y|annual(?:ly)?)\b/.test(h))out.measureQualifier='explicit-yoy';
 else if(/\binflation\b/.test(h)&&out.referenceMonth)out.measureQualifier='reference-bound-standard-yoy';
 else{out.reason='unqualified-ambiguous-cpi-measure';return out}
 out.isUsCpiRelease=true;out.actual=true;return out;
}
export function looksLikeUsCpiRelease(headline){return analyzeUsCpiReleaseHeadline(headline).actual}

// Exact CPI matcher: timing identifies the scheduled release, while reference
// month and numeric actual evidence must also agree. Same-day unrelated macro
// releases cannot match because no typed US CPI actual number is present.
export function matchCpiRelease(headline,seenAt,results={},now=new Date(),{postReleaseMatchHours=6}={}){
 const info=analyzeUsCpiReleaseHeadline(headline);
 if(info.speculative)return{matched:false,reason:info.reason};
 if(!info.actual)return{matched:false,reason:info.reason||'not-us-cpi-release'};
 const seen=ms(seenAt);if(!Number.isFinite(seen))return{matched:false,reason:'broadcast-time-missing'};
 let sawResult=false,sawTiming=false,sawMonth=false;
 const releases=[...SCHEDULE].filter((r)=>r.id.startsWith('us-cpi-yoy-')).sort((a,b)=>ms(b.releaseAt)-ms(a.releaseAt));
 for(const release of releases){
  const st=releaseResultStatus(release,results,now);if(!st.result)continue;sawResult=true;
  const at=ms(release.releaseAt);if(seen<at-5*MINUTE||seen>at+postReleaseMatchHours*HOUR)continue;sawTiming=true;
  if(info.referenceMonth&&Number(release.referencePeriod.slice(5,7))!==info.referenceMonth)continue;sawMonth=true;
  if(info.referenceYear&&Number(release.referencePeriod.slice(0,4))!==info.referenceYear)continue;
  if(validateBlsCpiParsed(st.result,release.referencePeriod).length)return{matched:false,reason:'official-cache-malformed'};
  if(Math.abs(st.result.value-info.value)>0.051)return{matched:false,reason:'cpi-value-mismatch'};
  const actual=actualEvidenceFromCpi(release,st);if(!actual.ok)return{matched:false,reason:actual.errors[0]||'actual-evidence-invalid'};
  return{matched:true,release,resultStatus:st,actual:actual.evidence,headlineInfo:info};
 }
 if(!sawResult)return{matched:false,reason:'official-result-not-verified'};
 if(!sawTiming)return{matched:false,reason:'outside-release-time-window'};
 if(!sawMonth)return{matched:false,reason:'reference-month-mismatch'};
 return{matched:false,reason:'exact-release-not-matched'};
}
const UK_CPI_UK_RE=/\b(uk|u\.k\.|britain|british|united kingdom|ons)\b/;
const UK_CPI_FOREIGN_RE=/\b(us|u\.s\.|united states|american|bls|eurozone|euro area|japan|china|canada|australia)\b/;
const UK_CPI_WRONG_MEASURE_RE=/\b(cpih|core|excluding food|ex-food|rpi|retail prices? index|owner occupiers?|monthly change|month-on-month|month over month|mom)\b/;

// Bounded parser for headline UK CPI twelve-month rate only. A bare standard
// UK inflation/CPI reading is accepted only when explicit YoY wording or a
// single reference month binds it to the standard annual-rate interpretation.
export function analyzeUkCpiReleaseHeadline(headline){
 const h=' '+String(headline||'').toLowerCase().replace(/[’']/g,"'")+' ';
 const out={isUkCpiRelease:false,actual:false,speculative:false,value:null,referenceMonth:null,referenceYear:null,measureQualifier:null,reason:null};
 if(UK_CPI_WRONG_MEASURE_RE.test(h)){out.reason='wrong-inflation-measure';return out}
 if(!CPI_TOPIC_RE.test(h)){out.reason='cpi-topic-not-present';return out}
 if(UK_CPI_FOREIGN_RE.test(h)){out.reason='foreign-or-mixed-region';return out}
 if(!UK_CPI_UK_RE.test(h)){out.reason='uk-not-identified';return out}
 if(CPI_SPECULATIVE_RE.test(h)){out.speculative=true;out.reason='speculative-or-preview-not-release';return out}
 if(/\b(not|denies|denied|denial)\b/.test(h)){out.reason='denial-or-negation-not-release';return out}
 const nums=[...h.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:percent|%)/g)].map((m)=>Number(m[1]));
 const distinct=[...new Set(nums)];
 if(!distinct.length){out.reason='numeric-reading-missing';return out}
 if(distinct.length>1){out.reason='ambiguous-multiple-percent-values';return out}
 out.value=distinct[0];
 const monthMatches=[...h.matchAll(new RegExp(CPI_MONTH_RE.source,'g'))].map((m)=>m[1]);
 const distinctMonths=[...new Set(monthMatches)];
 if(distinctMonths.length>1){out.reason='ambiguous-multiple-reference-months';return out}
 if(distinctMonths.length===1)out.referenceMonth=CPI_MONTH_INDEX[distinctMonths[0]];
 const years=[...h.matchAll(/\b(20\d\d)\b/g)].map((m)=>Number(m[1]));
 const distinctYears=[...new Set(years)];
 if(distinctYears.length>1){out.reason='ambiguous-multiple-years';return out}
 if(distinctYears.length===1)out.referenceYear=distinctYears[0];
 if(/\b(year-on-year|year over year|y\/y|annual(?:ly)?|12-month|twelve-month)\b/.test(h))out.measureQualifier='explicit-yoy';
 else if(/\binflation\b/.test(h)&&out.referenceMonth)out.measureQualifier='reference-bound-standard-yoy';
 else{out.reason='unqualified-ambiguous-cpi-measure';return out}
 out.isUkCpiRelease=true;out.actual=true;return out;
}
export function looksLikeUkCpiRelease(headline){return analyzeUkCpiReleaseHeadline(headline).actual}

// Exact UK CPI matcher. Timing alone never suffices: the region, measure,
// reference period, numeric value, fresh validated cache and official provenance
// must all match the same scheduled D7G7/MM23 release.
export function matchUkCpiRelease(headline,seenAt,results={},now=new Date(),{postReleaseMatchHours=6}={}){
 const info=analyzeUkCpiReleaseHeadline(headline);
 if(info.speculative)return{matched:false,reason:info.reason};
 if(!info.actual)return{matched:false,reason:info.reason||'not-uk-cpi-release'};
 const seen=ms(seenAt);if(!Number.isFinite(seen))return{matched:false,reason:'broadcast-time-missing'};
 let sawResult=false,sawTiming=false,sawMonth=false;
 const releases=[...SCHEDULE].filter((r)=>r.id.startsWith('uk-cpi-yoy-')).sort((a,b)=>ms(b.releaseAt)-ms(a.releaseAt));
 for(const release of releases){
  const st=releaseResultStatus(release,results,now);if(!st.result)continue;sawResult=true;
  const at=ms(release.releaseAt);if(seen<at-5*MINUTE||seen>at+postReleaseMatchHours*HOUR)continue;sawTiming=true;
  if(info.referenceMonth&&Number(release.referencePeriod.slice(5,7))!==info.referenceMonth)continue;sawMonth=true;
  if(info.referenceYear&&Number(release.referencePeriod.slice(0,4))!==info.referenceYear)continue;
  if(validateOnsCpiParsed(st.result,release.referencePeriod).length)return{matched:false,reason:'official-cache-malformed'};
  if(Math.abs(st.result.value-info.value)>0.051)return{matched:false,reason:'cpi-value-mismatch'};
  const actual=actualEvidenceFromUkCpi(release,st);if(!actual.ok)return{matched:false,reason:actual.errors[0]||'actual-evidence-invalid'};
  return{matched:true,release,resultStatus:st,actual:actual.evidence,headlineInfo:info};
 }
 if(!sawResult)return{matched:false,reason:'official-result-not-verified'};
 if(!sawTiming)return{matched:false,reason:'outside-release-time-window'};
 if(!sawMonth)return{matched:false,reason:'reference-month-mismatch'};
 return{matched:false,reason:'exact-release-not-matched'};
}
export function headlineMatchesUkCpiAssessment(assessment,headline){
 const info=analyzeUkCpiReleaseHeadline(headline);
 if(assessment?.indicator!=='cpi-all-items-yoy'||assessment?.currency!=='GBP'||assessment?.region!=='UK'||!info.actual||!Number.isFinite(assessment.actualValue))return false;
 if(Math.abs(info.value-assessment.actualValue)>0.051)return false;
 if(info.referenceMonth&&Number(String(assessment.referencePeriod||'').slice(5,7))!==info.referenceMonth)return false;
 if(info.referenceYear&&Number(String(assessment.referencePeriod||'').slice(0,4))!==info.referenceYear)return false;
 return true;
}

export function headlineMatchesCpiAssessment(assessment,headline){
 const info=analyzeUsCpiReleaseHeadline(headline);
 if(assessment?.indicator!=='cpi-all-items-yoy'||!info.actual||!Number.isFinite(assessment.actualValue))return false;
 if(Math.abs(info.value-assessment.actualValue)>0.051)return false;
 if(info.referenceMonth&&Number(String(assessment.referencePeriod||'').slice(5,7))!==info.referenceMonth)return false;
 if(info.referenceYear&&Number(String(assessment.referencePeriod||'').slice(0,4))!==info.referenceYear)return false;
 return true;
}

// Resolve one broadcast event to an exact FOMC release and, where possible, a
// validated surprise assessment. Unsupported/nonmatching evidence returns
// applicable=false so callers can strip stale metadata rather than reuse it.
export function assessBroadcastEvent(ev, {
  results = {},
  consensusEntries = [],
  now = new Date(),
  maxPreReleaseAgeHours = 72,
  postReleaseMatchHours = 6,
} = {}) {
  const tags=ev?.taxonomy||[];
  if(tags.includes('central-banks')){
    const rd=analyzeRateHeadline(ev.canonicalHeadline);
    if(rd.institution==='boe'){
      const boe=matchBoeRateRelease(ev.canonicalHeadline,ev.createdAt||ev.lastSeenAt,results,now,{postReleaseMatchHours});
      if(!boe.matched)return{applicable:false,status:'unmatched-release',reason:boe.reason};
      return assessRateSurprise({release:boe.release,actual:boe.actual,consensusEntries,now,maxPreReleaseAgeHours});
    }
    const match = matchFomcRelease(ev.canonicalHeadline, ev.createdAt || ev.lastSeenAt, results, now, { postReleaseMatchHours });
    if (!match.matched) return { applicable: false, status: 'unmatched-release', reason: match.reason };
    return assessRateSurprise({release:match.release,actual:match.actual,consensusEntries,now,maxPreReleaseAgeHours});
  }
  if(tags.includes('macro-releases')){
    const ukInfo=analyzeUkCpiReleaseHeadline(ev.canonicalHeadline);
    if(ukInfo.actual||ukInfo.speculative){
      const uk=matchUkCpiRelease(ev.canonicalHeadline,ev.createdAt||ev.lastSeenAt,results,now,{postReleaseMatchHours});
      if(!uk.matched)return{applicable:false,status:'unmatched-release',reason:uk.reason};
      return assessReleaseSurprise({release:uk.release,actual:uk.actual,consensusEntries,now,maxPreReleaseAgeHours});
    }
    const match=matchCpiRelease(ev.canonicalHeadline,ev.createdAt||ev.lastSeenAt,results,now,{postReleaseMatchHours});
    if(!match.matched)return{applicable:false,status:'unmatched-release',reason:match.reason};
    return assessReleaseSurprise({release:match.release,actual:match.actual,consensusEntries,now,maxPreReleaseAgeHours});
  }
  return { applicable: false, status: 'unsupported-release-lane' };
}

export function expectationEvidenceText(assessment) {
  if (!assessment?.applicable) return 'unknown — no exact verified release match';
  if (assessment.status === 'hawkish' || assessment.status === 'dovish') {
    if(assessment.measure==='yoy-percent-change'){
      const pts=Math.round((assessment.diffBp/100)*1000)/1000;
      return `validated actual-minus-forecast ${assessment.diffBp > 0 ? '+' : ''}${pts} percentage points from ${assessment.consensus?.sourceCount || 1} pre-release source(s); consensus is not market pricing`;
    }
    return `validated actual-minus-forecast ${assessment.diffBp > 0 ? '+' : ''}${assessment.diffBp}bp from ${assessment.consensus?.sourceCount || 1} pre-release source(s); consensus is not market pricing`;
  }
  if (assessment.status === 'in-line') return 'validated actual matched the pre-release consensus; no automatic surprise direction';
  if (assessment.status === 'conflicting-consensus') return 'conflicting validated pre-release consensus snapshots — no direction';
  if (assessment.status === 'missing-consensus') return 'unknown — no validated pre-release consensus snapshot';
  return 'unknown — official numeric actual evidence unavailable';
}
