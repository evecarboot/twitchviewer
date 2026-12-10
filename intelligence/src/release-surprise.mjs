// Provider-independent economic release surprise engine. The calculation layer
// is pure and deterministic: exact same-release identity + validated official
// actual evidence + validated pre-release consensus snapshots in, signed
// actual-minus-forecast out. It never guesses missing consensus, never converts
// between unlike units, and never treats a post-release snapshot as evidence.
import { SCHEDULE, releaseResultStatus } from './calendar.mjs';

const MINUTE = 60000;
const HOUR = 3600000;
const IDENTITY_KEYS = ['currency', 'region', 'indicator', 'unit', 'measure', 'frequency', 'rateBasis'];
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
  const published = ms(x.publishedAt);
  const releaseAt = ms(release.releaseAt);
  if (!Number.isFinite(published)) errors.push('publishedAt-missing-or-invalid');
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

const FED_RE = /\b(federal reserve|fomc|fed)\b/;
const OTHER_BANK_RE = /\b(bank of england|boe|ecb|european central bank|bank of japan|boj|pboc|rba)\b/;
const SPECULATIVE_RE = /\b(expected to|decision expected|rate (?:cut|hike) expected|forecast|could|may|might|whether|weighs|considers|calls for|urges|rumou?r|pressure|preview|unlikely|next week|next month|tomorrow)\b/;

export function detectRateAction(headline) {
  const h = String(headline || '').toLowerCase();
  const speculative = SPECULATIVE_RE.test(h) || h.includes('?');
  const cut = /\b(emergency (?:interest )?rate cut|cuts? (?:its |the |interest |policy |benchmark )*rates?|rate cut|lowers? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
  const hike = /\b(emergency (?:interest )?rate hike|rate hike|raises? (?:its |the |interest |policy |benchmark )*rates?|hikes? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
  const hold = /\b((?:holds?|keeps?|leaves?|maintains?) (?:its |the |interest |policy |benchmark )*rates?(?: steady| unchanged)?|rates? (?:held|kept|left|remain(?:ed)?) (?:steady|unchanged)|rate hold)\b/.test(h);
  if (speculative) return { action: null, speculative: true };
  const actionCount = [cut, hike, hold].filter(Boolean).length;
  if (actionCount !== 1) return { action: null, speculative: false };
  if (cut) return { action: 'cut', speculative: false };
  if (hike) return { action: 'hike', speculative: false };
  return { action: 'hold', speculative: false };
}

// Guard against stale metadata being reused after a correction or against a
// nonexact headline. This is deliberately scoped to validated USD/FOMC rate
// decisions in this milestone.
export function headlineMatchesRateAssessment(assessment, headline) {
  const h = String(headline || '').toLowerCase();
  if (assessment?.currency !== 'USD' || !FED_RE.test(h)) return false;
  const action = detectRateAction(h);
  return !action.speculative && action.action === assessment?.outcome;
}

export function parseHeadlineRateMagnitude(headline) {
  const h = String(headline || '').toLowerCase();
  let m = h.match(/\b(\d+(?:\.\d+)?)\s*(?:basis points?|bp)\b/);
  if (m) return parseFloat(m[1]) / 100;
  m = h.match(/\b(\d+(?:\.\d+)?)\s*percentage points?\b/);
  if (m) return parseFloat(m[1]);
  m = h.match(/\b(\d+(?:\.\d+)?)\s*percent(?:age)?\b/);
  if (m) return parseFloat(m[1]);
  if (/\bquarter[- ]point\b/.test(h)) return 0.25;
  if (/\bhalf[- ](?:a )?point\b|\bhalf a point\b/.test(h)) return 0.5;
  return null;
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
  if (!(ev?.taxonomy || []).includes('central-banks')) return { applicable: false, status: 'not-central-bank' };
  const match = matchFomcRelease(ev.canonicalHeadline, ev.createdAt || ev.lastSeenAt, results, now, { postReleaseMatchHours });
  if (!match.matched) return { applicable: false, status: 'unmatched-release', reason: match.reason };
  return assessRateSurprise({
    release: match.release,
    actual: match.actual,
    consensusEntries,
    now,
    maxPreReleaseAgeHours,
  });
}

export function expectationEvidenceText(assessment) {
  if (!assessment?.applicable) return 'unknown — no exact verified release match';
  if (assessment.status === 'hawkish' || assessment.status === 'dovish') {
    return `validated actual-minus-forecast ${assessment.diffBp > 0 ? '+' : ''}${assessment.diffBp}bp from ${assessment.consensus?.sourceCount || 1} pre-release source(s); consensus is not market pricing`;
  }
  if (assessment.status === 'in-line') return 'validated actual matched the pre-release consensus; no automatic surprise direction';
  if (assessment.status === 'conflicting-consensus') return 'conflicting validated pre-release consensus snapshots — no direction';
  if (assessment.status === 'missing-consensus') return 'unknown — no validated pre-release consensus snapshot';
  return 'unknown — official numeric actual evidence unavailable';
}
