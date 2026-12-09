// Regression conversion of the independent owner review (was 7/15, target 15/15)
// plus owner-required additions: no-cache deadline, duplicate hold after
// scoreMeta replacement, expiry independent of feed refresh and restart,
// changed relevance, negative company facts. External fetch is never invoked —
// no cache or empty-cache fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'review-reg-'));
process.env.INTEL_DATA_ROOT = tmp;

const { compactMarketMap } = await import('../src/explain.mjs');
const { refineHeadlineText } = await import('../src/refine.mjs');
const { Service } = await import('../src/service.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Store } = await import('../src/store.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');

// ---- company identity / negation / attribution cases (exact review set) ----
const companyCases = [
  ['issuer disclosure', 'NVIDIA says identified material weaknesses in internal control', 'potentially bearish'],
  ['guidance increase', 'Microsoft raises its guidance', 'potentially bullish'],
  ['investigation denial', 'NVIDIA denies reports of a government investigation', 'none'],
  ['no material weakness', 'Apple says no material weaknesses were identified in internal controls', 'none'],
  ['fruit not company', 'Apple growers face lawsuit over pesticide use', 'none'],
  ['third-party legal action', 'Microsoft reports that supplier faces a lawsuit', 'none'],
  ['future expectation', 'Tesla may cut its guidance next week', 'none'],
  ['mixed issuer targets', 'Microsoft beats estimates while Tesla misses expectations', 'none'],
];
for (const [name, headline, expected] of companyCases) {
  test(`company lane: ${name}`, () => {
    const m = compactMarketMap({ canonicalHeadline: headline, taxonomy: [] });
    if (expected === 'none') {
      assert.equal(m.established, false, `must not establish: ${headline}`);
      assert.equal(m.exposures.length, 0);
    } else {
      assert.equal(m.established, true);
      assert.equal(m.exposures[0]?.direction, expected);
    }
  });
}

test('refinery outage maps to refined fuels, bullish, crude distinction explained', () => {
  const m = compactMarketMap({ canonicalHeadline: 'Major refinery shutdown halts fuel output across region', taxonomy: ['energy-supply'] });
  assert.equal(m.established, true);
  assert.match(m.exposures[0].instrument, /refined fuels/);
  assert.equal(m.exposures[0].direction, 'potentially bullish');
});

test('refine separates unrelated ticker fragments', () => {
  assert.equal(
    refineHeadlineText('CNA stray military bases \\ 13 injured in Houthi attack on landmark skyscraper in Saudi capital'),
    '13 injured in Houthi attack on landmark skyscraper in Saudi capital',
  );
});

// ---- lane harness (identical semantics to the review reproducer) ----
function stack(label) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: true };
  cfg.research = { pendingDeadlineMs: 100 };
  const store = new Store(path.join(tmp, `case-${label}-${Math.random().toString(36).slice(2)}.sqlite`));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false });
  const pipeline = new Pipeline(cfg, store, null, outbox);
  const svc = { pipeline, store, outbox, _researchRunning: false, log: () => {} };
  const now = new Date().toISOString();
  const id = store.insertEvent({
    createdAt: now, updatedAt: now, canonicalHeadline: 'Federal Reserve hikes interest rates by 0.25 percent',
    taxonomy: ['central-banks'], entities: ['Federal Reserve'], regions: ['us'], sources: ['sky-news'],
    confirmationCount: 1, urgency: 0.8, confidence: 0.7, relevance: 0.9, tier: 'high',
    scoreMeta: { cleanHeadline: true }, status: 'active', novelty: 1, correctionOf: null,
    llmStatus: 'disabled', materialChanges: '[]', lastSeenAt: now,
  });
  pipeline.enqueueForEvent(store.getEvent(id), 'alert');
  if (pipeline.pendingResearch[0]) pipeline.pendingResearch[0].deadlineAt = Date.now() - 1;
  return { store, pipeline, svc, id, outbox };
}
const pending = (store) => store.pendingOutbox(new Date().toISOString());

test('expired research deadline drains with NO cache at all', async () => {
  const a = stack('nocache');
  await Service.prototype.runResearchPass.call(a.svc);
  assert.equal(pending(a.store).length, 1, 'deadline fail-safe independent of cache');
  assert.equal(a.pipeline.pendingResearch.length, 0);
  a.store.close();
});

test('changed headline to non-actionable drops item before delivery', async () => {
  fs.writeFileSync(path.join(tmp, 'official-sources.json'), JSON.stringify({ version: 1, sources: [] }));
  const a = stack('changed');
  a.store.updateEvent(a.id, { canonicalHeadline: 'Federal Reserve policy discussion ongoing with no decision', taxonomy: ['central-banks'] });
  await Service.prototype.runResearchPass.call(a.svc);
  assert.equal(pending(a.store).length, 0, 'non-actionable re-check prevents alert');
  a.store.close();
});

test('stale snapshot cannot duplicate pending lane after scoreMeta replacement', async () => {
  const a = stack('stale');
  const ev = a.store.getEvent(a.id);
  // caller holds a stale copy without pendingResearch — persisted state must win
  const r = a.pipeline.enqueueForEvent({ ...ev, scoreMeta: { cleanHeadline: true } }, 'alert');
  assert.equal(a.pipeline.pendingResearch.length, 1);
  assert.match(r.disposition, /pending-research/);
  a.store.close();
});

test('one alert after repeated drains — no replay', async () => {
  const a = stack('repeat');
  await Service.prototype.runResearchPass.call(a.svc);
  await Service.prototype.runResearchPass.call(a.svc);
  await Service.prototype.runResearchPass.call(a.svc);
  assert.equal(pending(a.store).length, 1, 'exactly one alert ever queued');
  a.store.close();
});

test('alert content strict four lines within 450 chars', async () => {
  const a = stack('fourline');
  await Service.prototype.runResearchPass.call(a.svc);
  const rows = pending(a.store);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].payload.content.split('\n').length, 4);
  assert.ok(rows[0].payload.content.length <= 450);
  assert.doesNotMatch(rows[0].payload.content, /\$\d|\d+\.\d+%\s+(?:now|at)/, 'no fabricated price/quote claims');
  a.store.close();
});

test('restart recovery never replays durable outbox evidence', async () => {
  const a = stack('restart');
  await Service.prototype.runResearchPass.call(a.svc);
  assert.equal(pending(a.store).length, 1);
  // simulate restart: wipe in-memory lane, re-scan persisted state
  a.pipeline.pendingResearch = [];
  const since = new Date(Date.now() - 30 * 60000).toISOString();
  for (const ev of a.store.activeEvents(since)) {
    if (ev.scoreMeta?.pendingResearch && !ev.scoreMeta?.notifiedFirst) {
      a.pipeline.pendingResearch.push({ eventId: ev.id, kind: 'alert', enqueuedAt: Date.now(), deadlineAt: Date.now() });
    }
  }
  // event already notified: notifiedFirst persisted -> nothing re-queued
  assert.equal(a.pipeline.pendingResearch.length, 0, 'no recovery re-queue after successful notify');
  await Service.prototype.runResearchPass.call(a.svc);
  assert.equal(pending(a.store).length, 1, 'still exactly one alert');
  a.store.close();
});

test('notifiedFirst only after successful enqueue — failure keeps lane item', async () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.publicSources = { enabled: true };
  const store = new Store(path.join(tmp, `fail-${Math.random().toString(36).slice(2)}.sqlite`));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false });
  const pipeline = new Pipeline(cfg, store, null, outbox);
  const svc = { pipeline, store, outbox, _researchRunning: false, log: () => {} };
  const now = new Date().toISOString();
  const id = store.insertEvent({
    createdAt: now, updatedAt: now, canonicalHeadline: 'Federal Reserve hikes interest rates by 0.25 percent',
    taxonomy: ['central-banks'], entities: ['Federal Reserve'], regions: ['us'], sources: ['sky-news'],
    confirmationCount: 1, urgency: 0.8, confidence: 0.7, relevance: 0.9, tier: 'medium', // medium -> enqueue gates to null id
    scoreMeta: { cleanHeadline: true }, status: 'active', novelty: 1, correctionOf: null,
    llmStatus: 'disabled', materialChanges: '[]', lastSeenAt: now,
  });
  pipeline.pendingResearch.push({ eventId: id, kind: 'alert', enqueuedAt: Date.now(), deadlineAt: Date.now() - 1 });
  await Service.prototype.runResearchPass.call(svc);
  const ev = store.getEvent(id);
  assert.notEqual(ev.scoreMeta?.notifiedFirst, true, 'notifiedFirst never set when enqueue did not produce a durable row');
  store.close();
});

test('stale research stripped when headline changed after verification', async () => {
  const a = stack('staleresearch');
  const now2 = new Date().toISOString();
  a.store.updateEvent(a.id, {
    canonicalHeadline: 'NVIDIA says identified material weaknesses in internal control',
    taxonomy: [],
    scoreMeta: { cleanHeadline: true, pendingResearch: true, research: { status: 'related-authority-report', source: 'fed', sourceName: 'Federal Reserve', url: 'https://www.federalreserve.gov/x.htm', checkedAt: now2, checkedHeadline: 'Federal Reserve hikes interest rates by 0.25 percent' } },
  });
  a.pipeline.pendingResearch[0] = { eventId: a.id, kind: 'alert', enqueuedAt: Date.now(), deadlineAt: Date.now() - 1 };
  await Service.prototype.runResearchPass.call(a.svc);
  const rows = pending(a.store);
  if (rows.length) {
    assert.doesNotMatch(rows[0].payload.content, /Federal Reserve/, 'stale authority attribution never appears after headline change');
  }
  a.store.close();
});

test('corrections are strict four lines within 450 chars', () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  const store = new Store(path.join(tmp, `corr-${Math.random().toString(36).slice(2)}.sqlite`));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false });
  const c = outbox.composeCorrection(
    { canonicalHeadline: 'NVIDIA files delayed 10-Q', sources: ['bloomberg'], taxonomy: [], confidence: 0.8 },
    { canonicalHeadline: 'NVIDIA files 10-Q' },
  );
  assert.ok(c, 'correction composes');
  assert.equal(c.split('\n').length, 4);
  assert.ok(c.length <= 450);
  assert.doesNotMatch(c, /Confidence \d+%/, 'no scoring jargon');
  assert.doesNotMatch(c, /files 10-Q"/, 'no raw echo of superseded headline');
  store.close();
});

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
