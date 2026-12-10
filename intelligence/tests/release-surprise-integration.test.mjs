// Phase-2 first-alert integration tests: real pipeline/store/outbox/research-
// lane wiring with isolated files, mock official-result snapshots and mock
// consensus evidence. No network, no live provider, no real Discord delivery.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'release-integration-test-'));
const tmp = process.env.INTEL_DATA_ROOT;

const { Pipeline } = await import('../src/pipeline.mjs');
const { Store } = await import('../src/store.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { Service } = await import('../src/service.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { SCHEDULE, parseFomcDecision } = await import('../src/calendar.mjs');
const { sealConsensusEntry } = await import('../src/consensus-inputs.mjs');

const release = SCHEDULE.find((r) => r.id === 'fomc-20261209');
const fixture = fs.readFileSync(new URL('./fixtures/fed-statement-20261209.txt', import.meta.url), 'utf8');
const hikeParsed = parseFomcDecision(fixture);
const officialUrl = 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm';

function writeResults(parsed) {
  fs.writeFileSync(path.join(tmp, 'release-results.json'), JSON.stringify({
    version: 1,
    results: { [release.id]: { parsed, url: officialUrl, fetchedAt: '2026-12-09T19:05:00Z' } },
  }));
}

function consensus(value, overrides = {}) {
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
    sourceName: 'mock consensus source',
    sourceUrl: 'https://example.test/consensus',
    previousValue: null,
    revisedPreviousValue: null,
    ...overrides,
  };
}

function writeLedger(inputs) {
  let previousHash = 'genesis';
  const entries = [];
  for (const input of inputs) {
    const clean = { ...input };
    delete clean.recordedAt;
    const sealed = sealConsensusEntry(clean, { recordedAt: input.recordedAt || '2026-12-09T18:05:00.000Z', previousHash });
    previousHash = sealed.integrityHash;
    entries.push(sealed);
  }
  fs.writeFileSync(path.join(tmp, 'consensus-inputs.json'), JSON.stringify({ version: 1, entries }, null, 2));
}

function clearLedger() {
  fs.rmSync(path.join(tmp, 'consensus-inputs.json'), { force: true });
}

function makeStack() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: true };
  cfg.research = { pendingDeadlineMs: 3000 };
  cfg.discord.dryRunSpoolDir = path.join(tmp, 'spool');
  const store = new Store(path.join(tmp, `integration-${Math.random().toString(36).slice(2)}.sqlite`));
  const spool = [];
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const realEnqueue = outbox.enqueue.bind(outbox);
  outbox.enqueue = (kind, tier, eventId, content) => { spool.push({ kind, tier, eventId, content }); return realEnqueue(kind, tier, eventId, content); };
  const pipeline = new Pipeline(cfg, store, null, outbox, () => {});
  const svc = { pipeline, outbox, store, _researchRunning: false, logLines: [], log(m) { this.logLines.push(m); } };
  return { cfg, store, outbox, pipeline, svc, spool };
}

function insertDecisionEvent(store, headline, createdAt = '2026-12-09T19:20:00Z', scoreMeta = {}) {
  return store.insertEvent({
    createdAt, updatedAt: createdAt, canonicalHeadline: headline,
    taxonomy: ['central-banks'], entities: ['Federal Reserve'], regions: ['us'], sources: ['sky-news'],
    confirmationCount: 1, urgency: 0.8, confidence: 0.7, relevance: 0.9, tier: 'high',
    scoreMeta: { cleanHeadline: true, ...scoreMeta }, status: 'active', novelty: 1,
    correctionOf: null, llmStatus: 'disabled', materialChanges: '[]', lastSeenAt: createdAt,
  });
}

async function runFirstAlert(stack, id) {
  fs.writeFileSync(path.join(tmp, 'official-sources.json'), JSON.stringify({ version: 1, sources: [] }));
  const held = stack.pipeline.enqueueForEvent(stack.store.getEvent(id), 'alert');
  assert.equal(held.disposition, 'pending-research');
  assert.equal(stack.spool.length, 0, 'first notification is held for evidence');
  for (const item of stack.pipeline.pendingResearch) item.deadlineAt = Date.now() - 1;
  await Service.prototype.runResearchPass.call(stack.svc);
  return stack.spool;
}

function assertCompactAlert(content) {
  assert.ok(content, 'alert composed');
  assert.equal(content.split('\n').length, 4);
  assert.ok(content.length <= 450, `length ${content.length}`);
  assert.doesNotMatch(content, /you should|will rise|will fall|observed move/i);
}

test('hawkish exact FOMC surprise informs the FIRST notification with verified compact numbers', async () => {
  writeResults(hikeParsed);
  writeLedger([
    consensus(4.0, { provider: 'mock-a', sourceName: 'A' }),
    consensus(4.0, { provider: 'mock-b', sourceName: 'B', capturedAt: '2026-12-09T18:10:00.000Z', recordedAt: '2026-12-09T18:15:00.000Z' }),
  ]);
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  const content = spool[0].content;
  assertCompactAlert(content);
  assert.match(content, /beat consensus/);
  assert.match(content, /consensus is not market pricing/);
  assert.match(content, /USD ↑/);
  assert.match(content, /short Treasury yields ↑/);
  assert.match(content, /actual 4\.125%, forecast 4%, prior 3\.875%/);
  const meta = stack.store.getEvent(id).scoreMeta.releaseSurprise;
  assert.equal(meta.status, 'hawkish');
  assert.equal(meta.diffBp, 12.5);
  assert.equal(meta.consensus.sourceCount, 2);
});

test('first-alert lane invokes the bounded official-result refresh before composing', async () => {
  fs.rmSync(path.join(tmp, 'release-results.json'), { force: true });
  writeLedger([consensus(4.0)]);
  const stack = makeStack();
  let refreshCalls = 0;
  stack.svc.releaseResultRefresher = async () => {
    refreshCalls++;
    writeResults(hikeParsed);
  };
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  const spool = await runFirstAlert(stack, id);
  assert.equal(refreshCalls, 1, 'mock refresh invoked once before the deadline drain');
  assert.equal(spool.length, 1);
  assert.match(spool[0].content, /beat consensus/);
  assert.equal(stack.store.getEvent(id).scoreMeta.releaseSurprise.status, 'hawkish');
});

test('exact release evidence can complete the FIRST notification before the evidence deadline', async () => {
  writeResults(hikeParsed);
  writeLedger([consensus(4.0)]);
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  stack.pipeline.enqueueForEvent(stack.store.getEvent(id), 'alert');
  assert.ok(stack.pipeline.pendingResearch[0].deadlineAt > Date.now() + 5 * 60000, 'deadline deliberately not expired');
  fs.writeFileSync(path.join(tmp, 'official-sources.json'), JSON.stringify({ version: 1, sources: [] }));
  await Service.prototype.runResearchPass.call(stack.svc);
  assert.equal(stack.spool.length, 1, 'validated evidence made the lane ready without waiting six minutes');
  assert.equal(stack.pipeline.pendingResearch.length, 0);
  assert.match(stack.spool[0].content, /beat consensus/);
  assert.match(stack.spool[0].content, /official actual 4\.125%, forecast 4%, prior 3\.875%/);
});

test('a smaller-than-expected cut is correctly hawkish in integrated output', async () => {
  writeResults({ outcome: 'cut', magnitude: 0.25, rangeText: '4 to 4-1/4 percent', decisionSentence: 'mock cut decision' });
  writeLedger([consensus(3.875)]);
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve cuts interest rates by 0.25 percentage points');
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  assert.match(spool[0].content, /beat consensus/);
  assert.match(spool[0].content, /USD ↑/);
  assert.equal(stack.store.getEvent(id).scoreMeta.releaseSurprise.diffBp, 25);
});

test('a larger-than-expected cut is dovish with currency and short-yield downside', async () => {
  writeResults({ outcome: 'cut', magnitude: 0.5, rangeText: '3-1/2 to 3-3/4 percent', decisionSentence: 'mock larger cut decision' });
  writeLedger([consensus(3.875)]);
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve cuts interest rates by 0.50 percentage points');
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  assertCompactAlert(spool[0].content);
  assert.match(spool[0].content, /miss consensus/);
  assert.match(spool[0].content, /USD ↓/);
  assert.match(spool[0].content, /short Treasury yields ↓/);
  assert.equal(stack.store.getEvent(id).scoreMeta.releaseSurprise.diffBp, -25);
});

test('an in-line hold produces no automatic direction', async () => {
  writeResults({ outcome: 'hold', magnitude: 0, rangeText: '4 to 4-1/4 percent', decisionSentence: 'mock hold decision' });
  writeLedger([consensus(4.125)]);
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve holds interest rates steady');
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  assertCompactAlert(spool[0].content);
  assert.match(spool[0].content, /matched the pre-release consensus/);
  assert.match(spool[0].content, /no automatic currency or yield move/);
  assert.match(spool[0].content, /USD \?/);
  assert.doesNotMatch(spool[0].content, /USD ↑|USD ↓/);
});

test('missing consensus stays non-directional; official numbers never invent a forecast', async () => {
  writeResults(hikeParsed);
  clearLedger();
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  assert.match(spool[0].content, /no validated pre-release forecast exists|forecast unknown/);
  assert.match(spool[0].content, /USD \?/);
  assert.doesNotMatch(spool[0].content, /USD ↑|USD ↓/);
  assert.equal(stack.store.getEvent(id).scoreMeta.releaseSurprise.status, 'missing-consensus');
});

test('mutated consensus ledger is not used by the service integration', async () => {
  writeResults(hikeParsed);
  writeLedger([consensus(4.0)]);
  const file = path.join(tmp, 'consensus-inputs.json');
  const mutated = JSON.parse(fs.readFileSync(file, 'utf8'));
  mutated.entries[0].value = 3.5;
  fs.writeFileSync(file, JSON.stringify(mutated, null, 2));
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  assert.match(spool[0].content, /USD \?/);
  assert.doesNotMatch(spool[0].content, /USD ↑|USD ↓/);
  assert.equal(stack.store.getEvent(id).scoreMeta.releaseSurprise.status, 'missing-consensus');
});

test('conflicting validated consensus evidence fails closed with unknown direction', async () => {
  writeResults(hikeParsed);
  writeLedger([consensus(4.0, { provider: 'mock-a', sourceName: 'A' }), consensus(4.25, { provider: 'mock-b', sourceName: 'B' })]);
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  assert.match(spool[0].content, /forecasts conflict/);
  assert.match(spool[0].content, /USD \?/);
  assert.equal(stack.store.getEvent(id).scoreMeta.releaseSurprise.status, 'conflicting-consensus');
});

test('stale or nonexact release metadata is stripped rather than attached to an unrelated report', async () => {
  writeResults(hikeParsed);
  writeLedger([consensus(4.0)]);
  const stack = makeStack();
  const staleMeta = { applicable: true, exactIdentity: true, officialActual: true, status: 'hawkish', currency: 'USD', outcome: 'hike', actualValue: 4.125, forecastValue: 4.0, previousValue: 3.875, rateBasis: 'target-range-midpoint' };
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points', '2026-12-10T05:00:00Z', { releaseSurprise: staleMeta });
  const spool = await runFirstAlert(stack, id);
  assert.equal(spool.length, 1);
  assert.doesNotMatch(spool[0].content, /official actual/);
  assert.match(spool[0].content, /forecast unknown/);
  assert.equal(stack.store.getEvent(id).scoreMeta.releaseSurprise, undefined);
});

test('without exact scoreMeta evidence no generic latest-Fed note is attached', async () => {
  writeResults(hikeParsed);
  clearLedger();
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: true };
  const store = new Store(path.join(tmp, `direct-${Math.random().toString(36).slice(2)}.sqlite`));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const now = '2026-12-09T19:20:00Z';
  const ev = { canonicalHeadline: 'Federal Reserve raises interest rates by 0.25 percentage points', taxonomy: ['central-banks'], sources: ['sky-news'], confirmationCount: 1, tier: 'high', scoreMeta: { cleanHeadline: true }, createdAt: now, lastSeenAt: now };
  const content = outbox.composeAlert(ev);
  assert.ok(content);
  assert.doesNotMatch(content, /official actual|verified 2026/);
});

test('composer itself refuses exact-release numbers when headline action no longer matches metadata', async () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: true };
  const store = new Store(path.join(tmp, `stale-direct-${Math.random().toString(36).slice(2)}.sqlite`));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const now = '2026-12-09T19:20:00Z';
  const staleRs = { applicable: true, exactIdentity: true, officialActual: true, status: 'hawkish', currency: 'USD', outcome: 'hike', actualValue: 4.125, forecastValue: 4.0, previousValue: 3.875, rateBasis: 'target-range-midpoint' };
  const ev = { canonicalHeadline: 'Federal Reserve cuts interest rates by 0.25 percentage points', taxonomy: ['central-banks'], sources: ['sky-news'], confirmationCount: 1, tier: 'high', scoreMeta: { cleanHeadline: true, releaseSurprise: staleRs }, createdAt: now, lastSeenAt: now };
  const content = outbox.composeAlert(ev);
  assert.ok(content);
  assert.doesNotMatch(content, /official actual/);
  assert.match(content, /forecast unknown/);
});

test('correction output uses the same exact-surprise direction discipline within four lines', async () => {
  writeResults(hikeParsed);
  writeLedger([consensus(4.0)]);
  const stack = makeStack();
  const id = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  await runFirstAlert(stack, id);
  const ev = stack.store.getEvent(id);
  const correction = stack.outbox.composeCorrection({ ...ev, canonicalHeadline: 'Correction: Federal Reserve raises interest rates by 0.25 percentage points' }, ev);
  assert.ok(correction, 'correction composed');
  assert.ok(correction.length <= 450, `correction length ${correction.length}`);
  assert.equal(correction.split('\n').length, 4);
  assert.match(correction, /\*\*Correction:\*\*/);
  assert.match(correction, /the US dollar ↑|USD ↑/);
});

test('likely FOMC decisions receive the longer exact-evidence first-alert deadline', () => {
  const stack = makeStack();
  const fed = insertDecisionEvent(stack.store, 'Federal Reserve raises interest rates by 0.25 percentage points');
  const heldFed = stack.pipeline.enqueueForEvent(stack.store.getEvent(fed), 'alert');
  assert.equal(heldFed.disposition, 'pending-research');
  const fedItem = stack.pipeline.pendingResearch.find((x) => x.eventId === fed);
  assert.ok(fedItem.deadlineAt - fedItem.enqueuedAt >= 6 * 60000 - 100, 'six-minute official/consensus evidence window');

  const boe = insertDecisionEvent(stack.store, 'Bank of England raises interest rates by 0.25 percentage points');
  stack.pipeline.enqueueForEvent(stack.store.getEvent(boe), 'alert');
  const boeItem = stack.pipeline.pendingResearch.find((x) => x.eventId === boe);
  assert.ok(boeItem.deadlineAt - boeItem.enqueuedAt < 5 * 60000, 'non-FOMC lane keeps the ordinary bounded deadline');
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
