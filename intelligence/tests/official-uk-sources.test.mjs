// Bounded official UK economic source milestone. Synthetic ONS payloads and
// mock fetch only; no live network, runtime, wall, database, or Discord.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'uk-official-'));
const {
  SCHEDULE, parseOnsCpiYoY, validateOnsCpiParsed, onsCpiApiUrl,
  ukCpiReleaseInstant, refreshReleaseResults, readReleaseResults,
} = await import('../src/calendar.mjs');
const {
  analyzeUkCpiReleaseHeadline, matchUkCpiRelease, actualEvidenceFromUkCpi,
  headlineMatchesUkCpiAssessment,
} = await import('../src/release-surprise.mjs');
const { buildEventIdentity, identitiesCompatible } = await import('../src/event-identity.mjs');
const { ingestVerifiedUkCpiReleases, ONS_SOURCE_CHANNEL } = await import('../src/official-uk-sources.mjs');
const { Store } = await import('../src/store.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { sealConsensusEntry } = await import('../src/consensus-inputs.mjs');

const release = SCHEDULE.find((x) => x.id === 'uk-cpi-yoy-2026-11');
const MONTH_ROWS = [
  { date: '2026 OCT', year: '2026', month: 'OCT', value: '3.7', updateDate: '2026-11-18' },
  { date: '2026 NOV', year: '2026', month: 'NOV', value: '3.6', updateDate: '2026-12-16' },
];
function payload(mutate = null) {
  const p = {
    description: {
      title: 'CPI ANNUAL RATE 00: ALL ITEMS 2015=100',
      cdid: 'D7G7', datasetId: 'MM23', unit: '%', preUnit: '%',
      releaseDate: '2026-12-16', nextRelease: '20 January 2027',
    },
    months: structuredClone(MONTH_ROWS),
    quarters: [], years: [],
  };
  if (mutate) mutate(p);
  return p;
}
function responseJson(obj, status = 200) {
  return { ok: status >= 200 && status < 300, status, body: null, async text() { return JSON.stringify(obj); }, json: async () => obj };
}
// calendar.boundedText expects a web stream body in production; mock through a
// small Response-compatible adapter at the fetch boundary.
function fetchPayload(obj, status = 200) {
  return async () => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}
function resultStatus(parsedOverride = {}) {
  const parsed = { value: 3.6, preciseValue: 3.6, seriesId: 'D7G7', datasetId: 'MM23', referencePeriod: '2026-11', derivation: 'official-published-annual-rate', observationUpdateDate: '2026-12-16', ...parsedOverride };
  return { result: parsed, url: onsCpiApiUrl('2026-11'), fetchedAt: '2026-12-16T07:08:00Z', firstObservedAt: '2026-12-16T07:08:00Z', expiresAt: '2026-12-17T07:08:00Z', cacheFresh: true };
}
function results(parsedOverride = {}) {
  const st = resultStatus(parsedOverride);
  return { [release.id]: { parsed: st.result, url: st.url, fetchedAt: st.fetchedAt, firstObservedAt: st.firstObservedAt, expiresAt: st.expiresAt } };
}
function stack(label) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.llm.enabled = false;
  cfg.publicSources = { enabled: true };
  cfg.research = { pendingDeadlineMs: 1000 };
  cfg.discord.dryRunSpoolDir = path.join(process.env.INTEL_DATA_ROOT, 'spool-' + label);
  const store = new Store(path.join(process.env.INTEL_DATA_ROOT, String(label).replace(/[^A-Za-z0-9_.-]/g, '_') + '-' + Math.random() + '.sqlite'));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const pipeline = new Pipeline(cfg, store, null, outbox, () => {});
  return { cfg, store, outbox, pipeline };
}
function consensus(value = 3.5) {
  const input = {
    schema: 'consensus-snapshot/v1', provider: 'owner-entered', permissionBasis: 'owner-entered',
    releaseId: release.id, currency: 'GBP', region: 'UK', indicator: release.indicator,
    releaseAt: release.releaseAt, unit: 'percent', measure: 'yoy-percent-change', frequency: 'monthly',
    referencePeriod: '2026-11', seriesId: 'D7G7', datasetId: 'MM23', value,
    capturedAt: '2026-12-16T06:30:00Z', sourceName: 'owner snapshot', sourceUrl: null,
  };
  return [sealConsensusEntry(input, { recordedAt: '2026-12-16T06:31:00Z', previousHash: 'genesis' })];
}

test('verified ONS schedule uses exact confirmed release instants and London DST conversion', () => {
  assert.equal(release.releaseAt, '2026-12-16T07:00:00.000Z');
  assert.equal(release.referencePeriod, '2026-11');
  assert.equal(release.seriesId, 'D7G7');
  assert.equal(release.datasetId, 'MM23');
  assert.equal(ukCpiReleaseInstant('2026-06-17').toISOString(), '2026-06-17T06:00:00.000Z');
  assert.equal(ukCpiReleaseInstant('2026-12-16').toISOString(), '2026-12-16T07:00:00.000Z');
});

test('ONS parser accepts exact D7G7 MM23 annual-rate structure without inventing publication time', () => {
  const p = parseOnsCpiYoY(payload(), '2026-11');
  assert.equal(p.value, 3.6);
  assert.equal(p.seriesId, 'D7G7');
  assert.equal(p.datasetId, 'MM23');
  assert.equal(p.referencePeriod, '2026-11');
  assert.equal(p.derivation, 'official-published-annual-rate');
  assert.equal(p.publishedAt, undefined);
  assert.deepEqual(validateOnsCpiParsed(p, '2026-11'), []);
});

test('ONS parser rejects wrong series dataset measure reference missing malformed duplicate and contradicted rows', () => {
  for (const mutate of [
    (p) => { p.description.cdid = 'L55O'; },              // CPIH, not headline CPI
    (p) => { p.description.datasetId = 'CPIH01'; },
    (p) => { p.description.title = 'CPIH ANNUAL RATE 00: ALL ITEMS 2015=100'; },
    (p) => { p.description.unit = 'index'; },
    (p) => { p.months[1].value = ''; },
    (p) => { p.months[1].value = 'not-a-number'; },
    (p) => { p.months.push({ date: '2026 NOV', year: '2026', month: 'NOV', value: '3.7', updateDate: '2026-12-17' }); },
    (p) => { p.months = p.months.filter((r) => r.date !== '2026 NOV'); },
  ]) {
    assert.equal(parseOnsCpiYoY(payload(mutate), '2026-11'), null);
  }
  assert.equal(parseOnsCpiYoY(payload(), '2026-10').value, 3.7);
});

test('mock refresh success timeout stale negative-cache and revision handling are bounded', async () => {
  const file = path.join(process.env.INTEL_DATA_ROOT, 'release-results.json');
  fs.rmSync(file, { force: true });
  const now = new Date('2026-12-16T07:08:00Z');
  const r1 = await refreshReleaseResults(fetchPayload(payload()), now);
  assert.equal(r1[release.id].parsed.value, 3.6);
  assert.equal(r1[release.id].firstObservedAt, now.toISOString());
  assert.equal(r1[release.id].error, null);
  // Immediate refetch uses the fresh cache rather than another request.
  let calls = 0;
  const counting = async (...a) => { if (String(a[0]).includes('/d7g7/')) calls++; return fetchPayload(payload())(...a); };
  await refreshReleaseResults(counting, new Date('2026-12-16T07:20:00Z'));
  assert.equal(calls, 0);
  // Timeout preserves the prior actual rather than erasing it.
  const timeout = async () => { throw new Error('timeout'); };
  const r2 = await refreshReleaseResults(timeout, new Date('2026-12-17T08:00:00Z'));
  assert.equal(r2[release.id].parsed.value, 3.6);
  assert.match(r2[release.id].error, /timeout/);
  // A material revision is detected and never silently conflated with the old value.
  const revisedPayload = payload((p) => { p.months[1].value = '3.7'; p.months[1].updateDate = '2026-12-17'; });
  const r3 = await refreshReleaseResults(fetchPayload(revisedPayload), new Date('2026-12-17T08:02:00Z'));
  assert.equal(r3[release.id].parsed.value, 3.7);
  assert.equal(r3[release.id].revisionDetected, true);
  assert.equal(r3[release.id].revisedFrom, 3.6);
  assert.equal(r3[release.id].firstObservedAt, now.toISOString());
});

test('strict actual evidence rejects wrong series reference malformed provenance stale cache and conflated timing', () => {
  const good = actualEvidenceFromUkCpi(release, resultStatus());
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.equal(good.evidence.value, 3.6);
  assert.equal(good.evidence.publishedAt, null);
  assert.equal(good.evidence.publicationTimeBasis, 'first-official-api-observation-upper-bound');
  for (const mutate of [
    (s) => { s.result.seriesId = 'L55O'; },
    (s) => { s.result.datasetId = 'CPIH01'; },
    (s) => { s.result.referencePeriod = '2026-10'; },
    (s) => { s.result.derivation = 'derived-index-yoy'; },
    (s) => { s.result.publishedAt = '2026-12-16T07:00:00Z'; },
    (s) => { s.url = 'https://www.ons.gov.uk/economy/inflationandpriceindices/timeseries/d7g7/'; },
    (s) => { s.firstObservedAt = null; },
    (s) => { s.cacheFresh = false; },
    (s) => { s.result.observationUpdateDate = '2026-12-17'; },
    (s) => { s.result.observationUpdateDate = '2026-11-18'; },
    (s) => { s.result.observationUpdateDate = '2999-01-01T00:00:00.000Z'; },
  ]) {
    const st = resultStatus();
    mutate(st);
    assert.equal(actualEvidenceFromUkCpi(release, st).ok, false);
  }
});

test('UK CPI headline parser and exact matcher bind measure region month value and timing', () => {
  const now = new Date('2026-12-16T07:20:00Z');
  const seen = '2026-12-16T07:10:00Z';
  const positive = 'UK CPI inflation was 3.6% year-on-year in November';
  const info = analyzeUkCpiReleaseHeadline(positive);
  assert.equal(info.actual, true);
  assert.equal(info.value, 3.6);
  assert.equal(info.referenceMonth, 11);
  assert.equal(matchUkCpiRelease(positive, seen, results(), now).matched, true);
  for (const h of [
    'UK CPIH inflation was 3.6% year-on-year in November',
    'UK core CPI was 3.6% year-on-year in November',
    'UK RPI inflation was 3.6% year-on-year in November',
    'UK CPI monthly change was 3.6% in November',
    'US CPI inflation was 3.6% year-on-year in November',
    'UK CPI inflation was 3.7% year-on-year in November',
    'UK CPI inflation was 3.6% year-on-year in October',
    'UK CPI inflation was 3.6% year-on-year in November after prior 3.5%',
    'UK CPI inflation expected to be 3.6% year-on-year in November',
  ]) assert.equal(matchUkCpiRelease(h, seen, results(), now).matched, false, h);
});

test('durable semantic identity is shared between native and TV wording but distinct for revised values', () => {
  const native = buildEventIdentity({ canonicalHeadline: 'UK CPI inflation was 3.6% year-on-year in November', taxonomy: ['macro-releases'], createdAt: '2026-12-16T07:08:00Z' });
  const tv = buildEventIdentity({ canonicalHeadline: 'UK inflation rises to 3.6 percent in November CPI data', taxonomy: ['macro-releases'], createdAt: '2026-12-16T07:15:00Z' });
  const revised = buildEventIdentity({ canonicalHeadline: 'UK CPI inflation was 3.7% year-on-year in November', taxonomy: ['macro-releases'], createdAt: '2026-12-16T08:00:00Z' });
  assert.equal(native.type, 'uk-cpi-yoy-release');
  assert.equal(identitiesCompatible(native, tv), true);
  assert.equal(identitiesCompatible(native, revised), false);
});

test('source-native verified release reaches pipeline and outbox with exact provenance and no invented direction', async () => {
  const st = stack('native-positive');
  const now = new Date('2026-12-16T07:20:00Z');
  const out = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: results(), consensusEntries: consensus(3.5), now });
  assert.equal(out.length, 1);
  const ev = st.store.getEvent(out[0].eventId);
  assert.equal(ev.sources.includes(ONS_SOURCE_CHANNEL), true);
  assert.equal(ev.scoreMeta.sourceNative.official, true);
  assert.equal(ev.scoreMeta.releaseSurprise.status, 'hawkish');
  assert.equal(ev.scoreMeta.releaseSurprise.diffBp, 10);
  assert.equal(ev.scoreMeta.research.status, 'related-authority-report');
  assert.equal(ev.scoreMeta.research.source, 'ons-official-timeseries');
  assert.equal(st.pipeline.pendingResearch.length, 0, 'official-native evidence is already terminal');
  const rows = st.store.pendingOutbox(new Date(now).toISOString());
  assert.equal(rows.length, 1);
  const content = rows[0].payload.content;
  assert.equal(content.split('\n').length, 4);
  assert.ok(content.length <= 450);
  assert.match(content, /official actual 3\.6%, forecast 3\.5%, actual-minus-forecast \+0\.1pt/);
  assert.match(content, /GBPUSD indicative|GBP\/USD|GBP/);
  assert.match(content, /consensus is not market pricing/);
  assert.doesNotMatch(content, /broker|tradable|will rise|will fall/i);
  st.store.close();
});

test('native missing consensus remains conditional unknown and malformed or revised evidence does not alert', async () => {
  for (const [label, res, expectEvent] of [
    ['missing-consensus', results(), true],
    ['wrong-series', results({ seriesId: 'L55O' }), false],
    ['stale-cache', { ...results(), [release.id]: { ...results()[release.id], expiresAt: '2026-12-16T07:00:00Z' } }, false],
    ['revision-conflict', { ...results(), [release.id]: { ...results()[release.id], revisionDetected: true, revisedFrom: 3.5 } }, false],
  ]) {
    const st = stack(label);
    const out = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: res, consensusEntries: [], now: new Date('2026-12-16T07:20:00Z') });
    assert.equal(out.length, expectEvent ? 1 : 0, label);
    assert.equal(st.store.pendingOutbox(new Date().toISOString()).length, expectEvent ? 1 : 0, label);
    if (expectEvent) {
      const ev = st.store.getEvent(out[0].eventId);
      assert.equal(ev.scoreMeta.releaseSurprise.status, 'missing-consensus');
      const content = st.store.pendingOutbox(new Date().toISOString())[0].payload.content;
      assert.match(content, /forecast unknown|no validated pre-release forecast/i);
      assert.match(content, /unknown/i);
    }
    st.store.close();
  }
});

test('startup historical flood and late first observation are suppressed', async () => {
  for (const now of [new Date('2026-12-16T14:01:00Z'), new Date('2026-12-17T07:20:00Z')]) {
    const st = stack('late-' + now.toISOString());
    const lateResults = { ...results(), [release.id]: { ...results()[release.id], firstObservedAt: now.toISOString(), fetchedAt: now.toISOString() } };
    const out = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: lateResults, consensusEntries: consensus(), now });
    assert.equal(out.length, 0);
    assert.equal(st.store.counts().events, 0);
    st.store.close();
  }
});

test('restart repeat and later TV observation do not duplicate native alert or digest identity', async () => {
  const st = stack('dedup');
  const now = new Date('2026-12-16T07:20:00Z');
  const first = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: results(), consensusEntries: consensus(), now });
  assert.equal(first.length, 1);
  const second = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: results(), consensusEntries: consensus(), now: new Date('2026-12-16T07:25:00Z') });
  assert.equal(second.length, 0);
  const tv = await st.pipeline.ingest(0, 'bbc-news', 'UK inflation rises to 3.6 percent in November CPI data', 94, false, '2026-12-16T07:30:00Z', [{ text: 'UK inflation rises to 3.6 percent in November CPI data', confidence: 94, meanWordConf: 94, wordCount: 11, bbox: { x0: 10, y0: 10, x1: 850, y1: 45 } }]);
  assert.equal(tv.eventId, first[0].eventId);
  assert.equal(st.store.counts().events, 1);
  assert.equal(st.store.pendingOutbox(new Date().toISOString()).length, 1);
  st.store.close();
});
