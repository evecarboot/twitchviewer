// Pending research lane tests: research informs the FIRST notification where
// feasible, deadline fail-safe guarantees delivery, no duplicates/replay,
// race-safe re-reads. Uses the real Service.runResearchPass method bound to a
// harness with real pipeline/store/outbox instances — the actual wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-test-'));
process.env.INTEL_DATA_ROOT = tmp;

const { Pipeline } = await import('../src/pipeline.mjs');
const { Store } = await import('../src/store.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { Service } = await import('../src/service.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');

function makeStack() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: true };
  cfg.research = { pendingDeadlineMs: 3000 };
  const store = new Store(path.join(tmp, `lane-${Math.random().toString(36).slice(2)}.sqlite`));
  const spool = [];
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const realEnqueue = outbox.enqueue.bind(outbox);
  outbox.enqueue = (kind, tier, eventId, content) => { spool.push({ kind, tier, eventId, content }); return realEnqueue(kind, tier, eventId, content); };
  const pipeline = new Pipeline(cfg, store, null, outbox, () => {});
  // minimal harness exposing exactly what runResearchPass touches
  const svc = {
    pipeline, outbox, store, _researchRunning: false,
    logLines: [],
    log(m) { this.logLines.push(m); },
  };
  return { cfg, store, outbox, pipeline, svc, spool };
}

const strongEvent = (store, overrides = {}) => {
  const now = new Date().toISOString();
  const id = store.insertEvent({
    createdAt: now, updatedAt: now,
    canonicalHeadline: 'Federal Reserve hikes interest rates by 0.25 percent',
    taxonomy: ['central-banks'], entities: ['Federal Reserve'], regions: ['us'], sources: ['sky-news'],
    confirmationCount: 1, urgency: 0.8, confidence: 0.7, relevance: 0.9, tier: 'high',
    scoreMeta: { cleanHeadline: true }, status: 'active', novelty: 1,
    correctionOf: null, llmStatus: 'disabled', materialChanges: '[]', lastSeenAt: now,
    ...overrides,
  });
  return id;
};

test('clean high-tier event is HELD in the pending lane, not immediately notified', () => {
  const { pipeline, store, spool } = makeStack();
  const id = strongEvent(store);
  const ev = store.getEvent(id);
  const r = pipeline.enqueueForEvent(ev, 'alert');
  assert.equal(r.disposition, 'pending-research');
  assert.equal(spool.length, 0, 'nothing enqueued yet');
  assert.equal(pipeline.pendingResearch.length, 1);
  assert.ok(store.getEvent(id).scoreMeta.pendingResearch, 'hold flag persisted');
});

test('no duplicate holds for the same event', () => {
  const { pipeline, store } = makeStack();
  const id = strongEvent(store);
  pipeline.enqueueForEvent(store.getEvent(id), 'alert');
  const r2 = pipeline.enqueueForEvent(store.getEvent(id), 'alert');
  assert.equal(pipeline.pendingResearch.length, 1, 'second hold suppressed by flag');
});

test('deadline fail-safe: notification goes out unverified when research never completes', async () => {
  const { pipeline, store, svc, spool } = makeStack();
  const id = strongEvent(store);
  pipeline.enqueueForEvent(store.getEvent(id), 'alert');
  // force deadline passage
  pipeline.pendingResearch[0].deadlineAt = Date.now() - 1;
  // no feed cache -> readSourceCache returns null -> pass returns early! seed empty cache
  fs.writeFileSync(path.join(tmp, 'official-sources.json'), JSON.stringify({ version: 1, sources: [] }));
  await Service.prototype.runResearchPass.call(svc);
  assert.equal(spool.length, 1, 'fail-safe delivery happened');
  assert.match(spool[0].content, /reported, unverified/, 'honestly unverified');
  assert.equal(store.getEvent(id).scoreMeta.notifiedFirst, true);
  assert.equal(pipeline.pendingResearch.length, 0, 'lane drained');
});

test('research completion before deadline enriches the FIRST notification', async () => {
  const { pipeline, store, svc, spool } = makeStack();
  const id = strongEvent(store);
  pipeline.enqueueForEvent(store.getEvent(id), 'alert');
  // seed a matching authority feed item + pre-set research result directly (bounded test:
  // network path itself is mock-tested in research.test.mjs — here we test the lane wiring)
  const ev = store.getEvent(id);
  const checkedAt = new Date().toISOString();
  store.updateEvent(id, { scoreMeta: { ...ev.scoreMeta, research: { status: 'related-authority-report', source: 'fed', sourceName: 'Federal Reserve', url: 'https://www.federalreserve.gov/x.htm', checkedHeadline: ev.canonicalHeadline, evidenceVersion: ev.evidenceVersion, checkedAt, publishedAt: checkedAt, occurrenceDate: checkedAt.slice(0, 10), claimSupport: { actorAction: true, occurrenceDate: checkedAt.slice(0, 10) } } } });
  fs.writeFileSync(path.join(tmp, 'official-sources.json'), JSON.stringify({ version: 1, sources: [] }));
  await Service.prototype.runResearchPass.call(svc);
  assert.equal(spool.length, 1, 'notified after research landed');
  assert.match(spool[0].content, /related to Federal Reserve/, 'first notification already carries verification');
  assert.ok(spool[0].content.length <= 450);
});

test('race safety: headline change after hold drops the lane item without notification', async () => {
  const { pipeline, store, svc, spool } = makeStack();
  const id = strongEvent(store);
  pipeline.enqueueForEvent(store.getEvent(id), 'alert');
  pipeline.pendingResearch[0].deadlineAt = Date.now() - 1;
  // simulate a correction replacing the event before the pass runs
  store.updateEvent(id, { status: 'corrected' });
  fs.writeFileSync(path.join(tmp, 'official-sources.json'), JSON.stringify({ version: 1, sources: [] }));
  await Service.prototype.runResearchPass.call(svc);
  assert.equal(spool.length, 0, 'corrected/inactive event never notified from stale lane');
});

test('no replay: notifiedFirst events are never re-notified by the lane', async () => {
  const { pipeline, store, svc, spool } = makeStack();
  const id = strongEvent(store, { scoreMeta: { cleanHeadline: true, notifiedFirst: true, research: { status: 'unmatched' } } });
  pipeline.pendingResearch.push({ eventId: id, kind: 'alert', enqueuedAt: Date.now(), deadlineAt: Date.now() - 1 });
  fs.writeFileSync(path.join(tmp, 'official-sources.json'), JSON.stringify({ version: 1, sources: [] }));
  await Service.prototype.runResearchPass.call(svc);
  assert.equal(spool.length, 0, 'already-notified never replayed');
});

test('publicSources off: ordinary events deliver immediately, while exact FOMC decisions still wait for release evidence', () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: false };
  const store = new Store(path.join(tmp, `laneoff-${Math.random().toString(36).slice(2)}.sqlite`));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const pipeline = new Pipeline(cfg, store, null, outbox, () => {});

  const ordinary = strongEvent(store, {
    canonicalHeadline: 'Major refinery shutdown halts fuel output',
    taxonomy: ['energy-supply'], entities: [], regions: [],
  });
  const rOrdinary = pipeline.enqueueForEvent(store.getEvent(ordinary), 'alert');
  assert.notEqual(rOrdinary.disposition, 'pending-research');
  assert.equal(pipeline.pendingResearch.length, 0);

  const fed = strongEvent(store);
  const rFed = pipeline.enqueueForEvent(store.getEvent(fed), 'alert');
  assert.equal(rFed.disposition, 'pending-research', 'release-surprise evidence hold is independent of public-source research');
  assert.equal(pipeline.pendingResearch.length, 1);

  const cfgOff = structuredClone(cfg);
  cfgOff.economicCalendar.releaseSurprise.enabled = false;
  const storeOff = new Store(path.join(tmp, `laneoff2-${Math.random().toString(36).slice(2)}.sqlite`));
  const pipelineOff = new Pipeline(cfgOff, storeOff, null, new Outbox(cfgOff, storeOff, { hasWebhook: () => false }, () => {}), () => {});
  const fedOff = strongEvent(storeOff);
  const rOff = pipelineOff.enqueueForEvent(storeOff.getEvent(fedOff), 'alert');
  assert.notEqual(rOff.disposition, 'pending-research');
  assert.equal(pipelineOff.pendingResearch.length, 0);
});

test('disabling release-surprise evidence also restores the ordinary research deadline', () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: true };
  cfg.research = { pendingDeadlineMs: 3000 };
  cfg.economicCalendar.releaseSurprise.enabled = false;
  const store = new Store(path.join(tmp, `lanedeadline-${Math.random().toString(36).slice(2)}.sqlite`));
  const pipeline = new Pipeline(cfg, store, null, new Outbox(cfg, store, { hasWebhook: () => false }, () => {}), () => {});
  const fed = strongEvent(store);
  const r = pipeline.enqueueForEvent(store.getEvent(fed), 'alert');
  assert.equal(r.disposition, 'pending-research');
  assert.equal(pipeline.pendingResearch[0].deadlineAt - pipeline.pendingResearch[0].enqueuedAt, 3000);
});

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
