// Phase-2 release-surprise engine tests. Pure fixtures/mock provider evidence
// only: no network, no live calendar database, no Discord. The temp data root
// is set before any module import, exactly as in the service isolation tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'release-surprise-test-'));

const { SCHEDULE, parseFomcDecision } = await import('../src/calendar.mjs');
const {
  actualEvidenceFromFomc,
  assessBroadcastEvent,
  assessRateSurprise,
  consensusEvidenceForRelease,
  matchFomcRelease,
  parseTargetRangePercent,
  validateConsensusSnapshot,
} = await import('../src/release-surprise.mjs');
const {
  appendConsensusInput,
  consensusInputTemplate,
  readConsensusInputs,
  sealConsensusEntry,
} = await import('../src/consensus-inputs.mjs');

const release = SCHEDULE.find((r) => r.id === 'fomc-20261209');
const now = new Date('2026-12-09T19:30:00Z');
const fixture = fs.readFileSync(new URL('./fixtures/fed-statement-20261209.txt', import.meta.url), 'utf8');
const parsed = parseFomcDecision(fixture);
const officialStatus = { result: parsed, url: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm', fetchedAt: '2026-12-09T19:05:00Z' };
const officialActual = actualEvidenceFromFomc(release, officialStatus).evidence;
const officialResults = { [release.id]: { parsed, url: officialStatus.url, fetchedAt: officialStatus.fetchedAt } };

function snapshot(value, overrides = {}) {
  return {
    schema: 'consensus-snapshot/v1',
    provider: 'mock-provider',
    permissionBasis: 'explicitly-permitted',
    releaseId: release.id,
    currency: 'USD',
    region: 'US',
    indicator: release.indicator,
    releaseAt: release.releaseAt,
    unit: 'percent',
    measure: 'rate-level',
    frequency: 'point-in-time',
    rateBasis: 'target-range-midpoint',
    value,
    capturedAt: '2026-12-09T18:00:00.000Z',
    recordedAt: '2026-12-09T18:05:00.000Z',
    sourceName: 'mock consensus source',
    sourceUrl: 'https://example.test/consensus',
    previousValue: null,
    revisedPreviousValue: null,
    ...overrides,
  };
}

function actualRate(value, previousValue, outcome, magnitudePctPoints, overrides = {}) {
  return {
    ...officialActual,
    value,
    previousValue,
    revisedPreviousValue: null,
    outcome,
    magnitudePctPoints,
    targetRange: { lower: value - 0.125, upper: value + 0.125, midpoint: value },
    ...overrides,
  };
}

function assessCutLike(actualValue, forecastValue, outcome = 'cut', previousValue = 4.5, magnitude = 0.5) {
  return assessRateSurprise({
    release,
    actual: actualRate(actualValue, previousValue, outcome, magnitude),
    consensusEntries: [snapshot(forecastValue)],
    now,
  });
}

test('official FOMC statement becomes typed midpoint actual evidence with previous separated', () => {
  assert.equal(parsed.outcome, 'hike');
  assert.equal(officialActual.value, 4.125);
  assert.equal(officialActual.previousValue, 3.875);
  assert.equal(officialActual.revisedPreviousValue, null);
  assert.deepEqual(officialActual.targetRange, { lower: 4, upper: 4.25, midpoint: 4.125 });
  assert.equal(officialActual.rateBasis, 'target-range-midpoint');
});

test('target range parser handles decimal, fraction and negative ranges explicitly', () => {
  assert.deepEqual(parseTargetRangePercent('4 to 4-1/4 percent'), { lower: 4, upper: 4.25, midpoint: 4.125 });
  assert.deepEqual(parseTargetRangePercent('3.5 to 3.75 percent'), { lower: 3.5, upper: 3.75, midpoint: 3.625 });
  assert.deepEqual(parseTargetRangePercent('-0.5 to -0.25 percent'), { lower: -0.5, upper: -0.25, midpoint: -0.375 });
  assert.equal(parseTargetRangePercent('around four percent'), null);
});

test('smaller-than-expected cut is hawkish: actual rate higher than forecast', () => {
  const r = assessCutLike(4.0, 3.75);
  assert.equal(r.status, 'hawkish');
  assert.equal(r.diffBp, 25);
  assert.equal(r.outcome, 'cut');
});

test('larger-than-expected cut is dovish: actual rate lower than forecast', () => {
  const r = assessCutLike(3.5, 3.75);
  assert.equal(r.status, 'dovish');
  assert.equal(r.diffBp, -25);
});

test('larger and smaller hikes use the sign of the post-decision rate difference', () => {
  const larger = assessRateSurprise({ release, actual: actualRate(4.5, 4.0, 'hike', 0.5), consensusEntries: [snapshot(4.25)], now });
  assert.equal(larger.status, 'hawkish');
  assert.equal(larger.diffBp, 25);
  const smaller = assessRateSurprise({ release, actual: actualRate(4.25, 4.0, 'hike', 0.25), consensusEntries: [snapshot(4.5)], now });
  assert.equal(smaller.status, 'dovish');
  assert.equal(smaller.diffBp, -25);
});

test('in-line cut, hike and hold produce no automatic surprise direction', () => {
  for (const [actualValue, forecast, outcome, previous, magnitude] of [
    [4.0, 4.0, 'cut', 4.25, 0.25],
    [4.25, 4.25, 'hike', 4.0, 0.25],
    [4.0, 4.0, 'hold', 4.0, 0],
  ]) {
    const r = assessRateSurprise({ release, actual: actualRate(actualValue, previous, outcome, magnitude), consensusEntries: [snapshot(forecast)], now });
    assert.equal(r.status, 'in-line', `${outcome} should be in line`);
    assert.equal(r.diffBp, 0);
  }
});

test('zero and negative rate levels are valid numeric inputs, never coerced away', () => {
  const zero = assessRateSurprise({ release, actual: actualRate(0, 0.25, 'cut', 0.25), consensusEntries: [snapshot(-0.25)], now });
  assert.equal(zero.status, 'hawkish');
  assert.equal(zero.diffBp, 25);
  const negative = assessRateSurprise({ release, actual: actualRate(-0.5, -0.25, 'cut', 0.25), consensusEntries: [snapshot(-0.5)], now });
  assert.equal(negative.status, 'in-line');
});

test('previous and revised-previous are never used as a fallback forecast', () => {
  const r = assessRateSurprise({
    release,
    actual: actualRate(4.0, 3.75, 'cut', 0.25, { revisedPreviousValue: 3.875 }),
    consensusEntries: [],
    now,
  });
  assert.equal(r.status, 'missing-consensus');
  assert.equal(r.forecastValue, null);
  assert.equal(r.diffBp, null);
});

test('multiple agreeing evidence sources validate; conflicting sources fail closed', () => {
  const agreeing = consensusEvidenceForRelease([
    snapshot(4.0, { provider: 'mock-a', sourceName: 'A' }),
    snapshot(4.0, { provider: 'mock-b', sourceName: 'B', capturedAt: '2026-12-09T18:10:00Z', recordedAt: '2026-12-09T18:15:00Z' }),
  ], release, { now });
  assert.equal(agreeing.status, 'ok');
  assert.equal(agreeing.sourceCount, 2);
  const conflicting = assessRateSurprise({
    release,
    actual: actualRate(4.0, 4.25, 'cut', 0.25),
    consensusEntries: [snapshot(4.0, { provider: 'mock-a' }), snapshot(4.25, { provider: 'mock-b' })],
    now,
  });
  assert.equal(conflicting.status, 'conflicting-consensus');
  assert.equal(conflicting.diffBp, null);
});

test('identity validation rejects wrong event, region, unit, measure and frequency', () => {
  for (const [name, override, expected] of [
    ['wrong event', { releaseId: 'fomc-20261028' }, 'releaseId-mismatch'],
    ['wrong region', { region: 'UK' }, 'region-mismatch'],
    ['wrong unit', { unit: 'basis-points' }, 'unit-mismatch'],
    ['change rather than level', { measure: 'rate-change' }, 'measure-mismatch'],
    ['wrong frequency', { frequency: 'monthly' }, 'frequency-mismatch'],
    ['ambiguous midpoint basis', { rateBasis: 'target-range-upper-bound' }, 'rateBasis-mismatch'],
  ]) {
    const v = validateConsensusSnapshot(snapshot(4.0, override), release, { now });
    assert.equal(v.ok, false, name);
    assert.ok(v.errors.includes(expected), `${name}: ${v.errors}`);
  }
});

test('mismatched actual evidence cannot claim exact release identity', () => {
  const wrongRelease = { ...actualRate(4.125, 3.875, 'hike', 0.25), releaseId: 'fomc-20261028' };
  const r = assessRateSurprise({ release, actual: wrongRelease, consensusEntries: [snapshot(4.0)], now });
  assert.equal(r.status, 'missing-actual');
  assert.equal(r.exactIdentity, false);
  assert.equal(r.officialActual, false);
  assert.ok(r.reasons.includes('releaseId-mismatch'));
});

test('timing validation rejects after-release, stale, missing and inconsistent snapshots', () => {
  for (const [name, override, expected] of [
    ['captured after release', { capturedAt: '2026-12-09T19:00:00Z' }, 'after-release-capture'],
    ['recorded after release', { recordedAt: '2026-12-09T19:01:00Z' }, 'after-release-record'],
    ['stale snapshot', { capturedAt: '2026-12-06T17:59:00Z', recordedAt: '2026-12-06T18:00:00Z' }, 'stale-prerelease-snapshot'],
    ['missing capture time', { capturedAt: undefined }, 'capturedAt-missing-or-invalid'],
    ['record before capture inconsistency', { capturedAt: '2026-12-09T18:50:00Z', recordedAt: '2026-12-09T18:00:00Z' }, 'capture-after-record-inconsistent'],
  ]) {
    const v = validateConsensusSnapshot(snapshot(4.0, override), release, { now });
    assert.equal(v.ok, false, name);
    assert.ok(v.errors.includes(expected), `${name}: ${v.errors}`);
  }
});

test('exact broadcast matching requires action, magnitude, region and tight occurrence window', () => {
  const seenAt = '2026-12-09T19:20:00Z';
  const match = matchFomcRelease('Federal Reserve raises interest rates by 0.25 percentage points', seenAt, officialResults, now);
  assert.equal(match.matched, true);
  assert.equal(match.release.id, release.id);
  assert.equal(match.actual.value, 4.125);

  for (const [name, headline, when, reason] of [
    ['wrong region', 'Bank of England raises interest rates by 0.25 percentage points', seenAt, 'wrong-region-or-central-bank'],
    ['wrong magnitude', 'Federal Reserve raises interest rates by 0.50 percentage points', seenAt, 'decision-magnitude-mismatch'],
    ['wrong action', 'Federal Reserve cuts interest rates by 0.25 percentage points', seenAt, 'decision-action-mismatch'],
    ['stale report', 'Federal Reserve raises interest rates by 0.25 percentage points', '2026-12-10T02:00:00Z', 'outside-release-time-window'],
    ['speculation', 'Federal Reserve may raise interest rates by 0.25 percentage points', seenAt, 'speculative-or-preview-not-actual-decision'],
    ['mixed action history', 'Federal Reserve holds interest rates steady after rate cut', seenAt, 'decision-action-not-established'],
  ]) {
    const m = matchFomcRelease(headline, when, officialResults, now);
    assert.equal(m.matched, false, name);
    assert.equal(m.reason, reason, `${name}: ${m.reason}`);
  }
});

test('assessBroadcastEvent combines exact official actual with mock pre-release consensus', () => {
  const ev = {
    canonicalHeadline: 'Federal Reserve raises interest rates by 0.25 percentage points',
    taxonomy: ['central-banks'],
    createdAt: '2026-12-09T19:20:00Z',
  };
  const r = assessBroadcastEvent(ev, { results: officialResults, consensusEntries: [snapshot(4.0)], now });
  assert.equal(r.applicable, true);
  assert.equal(r.status, 'hawkish');
  assert.equal(r.diffBp, 12.5);
  assert.equal(r.forecastValue, 4.0);
  assert.equal(r.actualValue, 4.125);
});

test('no official numeric parse means no surprise calculation from a mere headline mention', () => {
  const badStatus = { result: { ...parsed, rangeText: null }, url: officialStatus.url, fetchedAt: officialStatus.fetchedAt };
  const m = matchFomcRelease('Federal Reserve raises interest rates by 0.25 percentage points', '2026-12-09T19:20:00Z', { [release.id]: { parsed: badStatus.result, url: badStatus.url, fetchedAt: badStatus.fetchedAt } }, now);
  assert.equal(m.matched, false);
  assert.equal(m.reason, 'target-range-unparsed');
});

test('typed ledger append assigns immutable timing/hash and rejects post-release input', () => {
  const input = consensusInputTemplate();
  input.capturedAt = '2026-12-09T18:00:00Z';
  const r = appendConsensusInput(input, { now: new Date('2026-12-09T18:30:00Z') });
  assert.equal(r.ok, true, r.errors?.join(','));
  assert.equal(r.entry.recordedAt, '2026-12-09T18:30:00.000Z');
  assert.ok(r.entry.integrityHash);
  const ledger = readConsensusInputs();
  assert.equal(ledger.ledgerValid, true);
  assert.equal(ledger.entries.length, 1);

  const late = appendConsensusInput(input, { now: new Date('2026-12-09T19:00:00Z') });
  assert.equal(late.ok, false);
  assert.ok(late.errors.includes('post-release-consensus-entry-rejected'));

  const postReleaseCapture = appendConsensusInput(
    { ...input, capturedAt: '2026-12-09T19:01:00Z' },
    { now: new Date('2026-12-09T18:58:00Z') },
  );
  assert.equal(postReleaseCapture.ok, false);
  assert.ok(postReleaseCapture.errors.includes('capturedAt-after-release-rejected'));
});

test('ledger mutation invalidates integrity and automatic use fails closed', () => {
  const input = consensusInputTemplate();
  input.capturedAt = '2026-12-09T18:00:00Z';
  const r = appendConsensusInput(input, { now: new Date('2026-12-09T18:31:00Z') });
  assert.equal(r.ok, true);
  const file = r.file;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.entries[data.entries.length - 1].value = 9.99;
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  const ledger = readConsensusInputs();
  assert.equal(ledger.ledgerValid, false);
});

test('sealed mock-provider snapshots satisfy validation without fabricating a live provider', () => {
  const input = snapshot(4.0);
  delete input.recordedAt;
  const sealed = sealConsensusEntry(input, { recordedAt: '2026-12-09T18:05:00.000Z', previousHash: 'genesis' });
  const v = validateConsensusSnapshot(sealed, release, { now });
  assert.equal(v.ok, true, v.errors?.join(','));
});

test.after(() => {
  try { fs.rmSync(process.env.INTEL_DATA_ROOT, { recursive: true, force: true }); } catch {}
});
