// Separately bounded BoE MPC adapter tests. Mock transport only; no live network,
// runtime, wall, database, or Discord.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'boe-official-'));
const { SCHEDULE, parseBoeBankRateDecisionCsv, validateBoeBankRateParsed, boeBankRateCsvUrl, refreshReleaseResults } = await import('../src/calendar.mjs');
const { actualEvidenceFromBoeRate, matchBoeRateRelease, assessBroadcastEvent } = await import('../src/release-surprise.mjs');
const { ingestVerifiedUkCpiReleases } = await import('../src/official-uk-sources.mjs');
const { Store } = await import('../src/store.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { sealConsensusEntry } = await import('../src/consensus-inputs.mjs');

const release = SCHEDULE.find((x) => x.id === 'boe-bank-rate-2026-12-17');
function csv(cut = true) {
  const decision = cut ? '3.75' : '4';
  return `SERIES,DESCRIPTION\r\nIUDBEDR,Official Bank Rate\r\n\r\nDATE,IUDBEDR\r\n01 Dec 2026,4\r\n02 Dec 2026,4\r\n03 Dec 2026,4\r\n04 Dec 2026,4\r\n07 Dec 2026,4\r\n08 Dec 2026,4\r\n09 Dec 2026,4\r\n10 Dec 2026,4\r\n11 Dec 2026,4\r\n14 Dec 2026,4\r\n15 Dec 2026,4\r\n16 Dec 2026,4\r\n17 Dec 2026,${decision}\r\n`;
}
function status(mutate = null) {
  const st = {
    result: parseBoeBankRateDecisionCsv(csv(true), '2026-12-17'),
    url: boeBankRateCsvUrl('2026-12-17'),
    fetchedAt: '2026-12-17T12:10:00Z', firstObservedAt: '2026-12-17T12:10:00Z',
    expiresAt: '2026-12-18T12:10:00Z', cacheFresh: true,
  };
  if (mutate) mutate(st);
  return st;
}
function results(mutate = null) {
  const st = status(mutate);
  return { [release.id]: { parsed: st.result, url: st.url, fetchedAt: st.fetchedAt, firstObservedAt: st.firstObservedAt, expiresAt: st.expiresAt } };
}
function stack(label) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.llm.enabled = false; cfg.publicSources = { enabled: true };
  cfg.discord.dryRunSpoolDir = path.join(process.env.INTEL_DATA_ROOT, 'spool-' + label);
  const store = new Store(path.join(process.env.INTEL_DATA_ROOT, String(label).replace(/[^A-Za-z0-9_.-]/g, '_') + '-' + Math.random() + '.sqlite'));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  return { cfg, store, outbox, pipeline: new Pipeline(cfg, store, null, outbox, () => {}) };
}
function consensus(value = 4) {
  return [sealConsensusEntry({
    schema: 'consensus-snapshot/v1', provider: 'owner-entered', permissionBasis: 'owner-entered',
    releaseId: release.id, currency: 'GBP', region: 'UK', indicator: release.indicator,
    releaseAt: release.releaseAt, unit: 'percent', measure: 'rate-level', frequency: 'point-in-time',
    rateBasis: 'official-bank-rate-level', referencePeriod: '2026-12-17', seriesId: 'IUDBEDR', value,
    capturedAt: '2026-12-17T11:30:00Z', sourceName: 'owner snapshot', sourceUrl: null,
  }, { recordedAt: '2026-12-17T11:31:00Z', previousHash: 'genesis' })];
}

test('BoE schedule identity release instant parser and validator are exact', () => {
  assert.equal(release.releaseAt, '2026-12-17T12:00:00.000Z');
  assert.equal(release.seriesId, 'IUDBEDR');
  assert.equal(release.rateBasis, 'official-bank-rate-level');
  const p = parseBoeBankRateDecisionCsv(csv(true), '2026-12-17');
  assert.equal(p.outcome, 'cut');
  assert.equal(p.value, 3.75);
  assert.equal(p.previousValue, 4);
  assert.equal(p.magnitudePctPoints, 0.25);
  assert.equal(p.publishedAt, undefined);
  assert.deepEqual(validateBoeBankRateParsed(p, '2026-12-17'), []);
  // CSV carry-forward cannot prove a hold: exact current MPC publication
  // evidence would be required, so this lane fails closed.
  assert.equal(parseBoeBankRateDecisionCsv(csv(false), '2026-12-17'), null);
});

test('BoE parser rejects wrong series missing decision malformed contradictory duplicate and nonnumeric rows', () => {
  const variants = [
    csv(true).replace('DATE,IUDBEDR', 'DATE,IUDSOIA'),
    csv(true).replace('17 Dec 2026,3.75', '17 Dec 2026,x'),
    csv(true).replace('\r\n17 Dec 2026,3.75', ''),
    csv(true).replace('17 Dec 2026,3.75', '17 Dec 2026,3.75\r\n17 Dec 2026,4'),
    csv(true).replace('SERIES,DESCRIPTION\r\nIUDBEDR,Official Bank Rate', 'SERIES,DESCRIPTION\r\nIUDSOIA,SONIA'),
  ];
  for (const text of variants) assert.equal(parseBoeBankRateDecisionCsv(text, '2026-12-17'), null);
  assert.equal(parseBoeBankRateDecisionCsv(csv(true), '2026-12-18'), null);
  // Exact owner blocker: the parser must not reach back to 1 January and
  // manufacture a 17 December cut. The comparison row must be the exact prior
  // business day, strictly parsed without Date.UTC rollover.
  const sparse = 'SERIES,DESCRIPTION\nIUDBEDR,Official Bank Rate\nDATE,IUDBEDR\n01 Jan 2026,4.25\n17 Dec 2026,4.00';
  assert.equal(parseBoeBankRateDecisionCsv(sparse, '2026-12-17'), null);
  assert.equal(parseBoeBankRateDecisionCsv(csv(true).replace('16 Dec 2026,4', '32 Dec 2026,4'), '2026-12-17'), null);
  assert.equal(parseBoeBankRateDecisionCsv(csv(true).replace('16 Dec 2026,4', '13 Dec 2026,4'), '2026-12-17'), null, 'weekend/carry-forward gap is not a verified prior business day');
  const malformedPrecise = { ...parseBoeBankRateDecisionCsv(csv(true), '2026-12-17'), preciseValue: NaN };
  assert.ok(validateBoeBankRateParsed(malformedPrecise, '2026-12-17').includes('precise-rate-invalid'));
  const wrongPriorDate = { ...parseBoeBankRateDecisionCsv(csv(true), '2026-12-17'), previousObservationDate: '2026-01-01' };
  assert.ok(validateBoeBankRateParsed(wrongPriorDate, '2026-12-17').includes('previous-observation-date-invalid'));
});

test('BoE actual evidence enforces fresh exact provenance upper-bound timing and identity', () => {
  const good = actualEvidenceFromBoeRate(release, status());
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.equal(good.evidence.outcome, 'cut');
  assert.equal(good.evidence.publishedAt, null);
  for (const mutate of [
    (s) => { s.result.seriesId = 'IUDSOIA'; },
    (s) => { s.result.referencePeriod = '2026-12-16'; },
    (s) => { s.result.publishedAt = '2026-12-17T12:00:00Z'; },
    (s) => { s.url = 'https://www.bankofengland.co.uk/boeapps/database/bank-rate.asp'; },
    (s) => { s.firstObservedAt = '2026-12-17T11:59:00Z'; },
    (s) => { s.cacheFresh = false; },
  ]) {
    const st = status(); mutate(st);
    assert.equal(actualEvidenceFromBoeRate(release, st).ok, false);
  }
});

test('BoE exact matcher binds action magnitude timing and rejects wrong or stale evidence', () => {
  const now = new Date('2026-12-17T12:30:00Z');
  const seen = '2026-12-17T12:12:00Z';
  const h = 'Bank of England cuts interest rates by 0.25 percentage points to 3.75%';
  const match = matchBoeRateRelease(h, seen, results(), now);
  assert.equal(match.matched, true, match.reason);
  assert.equal(match.actual.outcome, 'cut');
  for (const bad of [
    'Bank of England holds interest rates at 4%',
    'Bank of England cuts interest rates by 0.5 percentage points to 3.5%',
    'Bank of England expected to cut interest rates by 0.25 percentage points',
    'Federal Reserve cuts interest rates by 0.25 percentage points',
  ]) assert.equal(matchBoeRateRelease(bad, seen, results(), now).matched, false, bad);
  assert.equal(matchBoeRateRelease(h, '2026-12-17T19:00:00Z', results(), now).matched, false);
  const assessment = assessBroadcastEvent({ canonicalHeadline: h, createdAt: seen, taxonomy: ['central-banks'] }, { results: results(), consensusEntries: consensus(4), now });
  assert.equal(assessment.status, 'dovish');
  assert.equal(assessment.diffBp, -25);
});

test('source-native BoE decision reaches existing pipeline and outbox with conditional GBP/USD evidence', async () => {
  const st = stack('boe-native');
  const out = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: results(), consensusEntries: consensus(4), now: new Date('2026-12-17T12:30:00Z') });
  assert.equal(out.length, 1);
  assert.equal(out[0].releaseId, release.id);
  const ev = st.store.getEvent(out[0].eventId);
  assert.equal(ev.scoreMeta.releaseSurprise.status, 'dovish');
  assert.equal(ev.scoreMeta.releaseSurprise.diffBp, -25);
  assert.equal(ev.scoreMeta.sourceNative.source, 'boe-official-iadb');
  assert.equal(st.pipeline.pendingResearch.length, 0);
  const rows = st.store.pendingOutbox(new Date().toISOString());
  assert.equal(rows.length, 1);
  const content = rows[0].payload.content;
  assert.equal(content.split('\n').length, 4);
  assert.ok(content.length <= 450);
  assert.match(content, /official actual 3\.75%, forecast 4%, prior 4%/);
  assert.match(content, /GBP\/USD indicative ↓/);
  assert.match(content, /consensus is not market pricing/);
  assert.doesNotMatch(content, /broker|tradable|will rise|will fall/i);
  st.store.close();
});

test('BoE restart duplicate TV duplicate late observation and revision conflict fail closed', async () => {
  const st = stack('boe-dedup');
  const now = new Date('2026-12-17T12:30:00Z');
  const first = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: results(), consensusEntries: consensus(), now });
  assert.equal(first.length, 1);
  const second = await ingestVerifiedUkCpiReleases({ pipeline: st.pipeline, store: st.store, outbox: st.outbox, results: results(), consensusEntries: consensus(), now: new Date('2026-12-17T12:35:00Z') });
  assert.equal(second.length, 0);
  const tv = await st.pipeline.ingest(0, 'sky-news', 'Bank of England cuts interest rates by 0.25 percentage points to 3.75%', 94, false, '2026-12-17T12:40:00Z', [{ text: 'Bank of England cuts interest rates by 0.25 percentage points to 3.75%', confidence: 94, meanWordConf: 94, wordCount: 12, bbox: { x0: 10, y0: 10, x1: 880, y1: 45 } }]);
  assert.equal(tv.eventId, first[0].eventId);
  assert.equal(st.store.counts().events, 1);
  assert.equal(st.store.pendingOutbox(new Date().toISOString()).length, 1);
  st.store.close();

  for (const [label, mutate, at] of [
    ['late', (r) => { r[release.id].firstObservedAt = '2026-12-17T18:05:00Z'; r[release.id].fetchedAt = '2026-12-17T18:05:00Z'; }, new Date('2026-12-17T18:05:00Z')],
    ['revision', (r) => { r[release.id].revisionDetected = true; r[release.id].revisedFrom = 4; }, new Date('2026-12-17T12:30:00Z')],
  ]) {
    const x = stack('boe-' + label);
    const rr = results(); mutate(rr);
    const out = await ingestVerifiedUkCpiReleases({ pipeline: x.pipeline, store: x.store, outbox: x.outbox, results: rr, consensusEntries: consensus(), now: at });
    assert.equal(out.length, 0, label);
    assert.equal(x.store.counts().events, 0, label);
    x.store.close();
  }
});

test('mock BoE refresh success timeout and revision are bounded without deleting prior evidence', async () => {
  fs.rmSync(path.join(process.env.INTEL_DATA_ROOT, 'release-results.json'), { force: true });
  const now = new Date('2026-12-17T12:10:00Z');
  const fetchCsv = async () => new Response(csv(true), { status: 200, headers: { 'content-type': 'text/csv' } });
  const r1 = await refreshReleaseResults(fetchCsv, now);
  assert.equal(r1[release.id].parsed.outcome, 'cut');
  assert.equal(r1[release.id].firstObservedAt, now.toISOString());
  const timeout = async () => { throw new Error('timeout'); };
  const r2 = await refreshReleaseResults(timeout, new Date('2026-12-18T12:11:00Z'));
  assert.equal(r2[release.id].parsed.outcome, 'cut');
  assert.match(r2[release.id].error, /timeout/);
  const revised = csv(true).replace('17 Dec 2026,3.75', '17 Dec 2026,3.5');
  const r3 = await refreshReleaseResults(async () => new Response(revised, { status: 200 }), new Date('2026-12-18T12:13:00Z'));
  assert.equal(r3[release.id].parsed.value, 3.5);
  assert.equal(r3[release.id].revisionDetected, true);
  assert.equal(r3[release.id].revisedFrom, 3.75);
});
