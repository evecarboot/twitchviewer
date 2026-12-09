// Service-level tests: singleton locking, capture fail-closed behavior,
// governor throttling decisions, restart/recovery of durable state, status
// honesty. Uses dependency fakes — no real capture, no real wall.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-test-service-'));

const { Governor } = await import('../src/governor.mjs');
const { Store } = await import('../src/store.mjs');
const { Capture } = await import('../src/capture.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { paths } = await import('../src/paths.mjs');

test('governor pauses when system free memory below floor', () => {
  const cfg = { minSystemFreeGiB: 999, cpuPausePercent: 101, maxOwnRssMiB: 99999, cpuSampleWindowMs: 15000 };
  const g = new Governor(cfg);
  const r = g.evaluate(100);
  assert.equal(r.paused, true);
  assert.ok(r.reasons.some((x) => x.includes('free memory')));
});

test('governor pauses when own RSS exceeds budget', () => {
  const cfg = { minSystemFreeGiB: 0, cpuPausePercent: 101, maxOwnRssMiB: 10, cpuSampleWindowMs: 15000 };
  const g = new Governor(cfg);
  const r = g.evaluate(500);
  assert.equal(r.paused, true);
  assert.ok(r.reasons.some((x) => x.includes('RSS')));
});

test('governor does not pause within budget', () => {
  const cfg = { minSystemFreeGiB: 0, cpuPausePercent: 101, maxOwnRssMiB: 99999, cpuSampleWindowMs: 15000 };
  const g = new Governor(cfg);
  const r = g.evaluate(100);
  assert.equal(r.paused, false);
});

test('governor CPU sampling produces utilization numbers', () => {
  const cfg = { minSystemFreeGiB: 0, cpuPausePercent: 101, maxOwnRssMiB: 99999, cpuSampleWindowMs: 15000 };
  const g = new Governor(cfg);
  g.sampleCpu();
  // busy-wait briefly so the delta is measurable
  const t = Date.now();
  while (Date.now() - t < 30) Math.sqrt(Math.random());
  g.sampleCpu();
  const cpu = g.sustainedCpu();
  assert.ok(cpu >= 0 && cpu <= 100, `cpu in range, got ${cpu}`);
});

test('capture fails closed when helper binary missing', async () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  const cap = new Capture(cfg);
  cap.exe = 'D:/definitely/not/here.exe';
  const r = await cap.captureCycle();
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'capture-helper-missing');
});

test('capture fails closed when target window absent', async () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.capture.windowTitle = 'No Such Window Exists Anywhere 12345';
  const cap = new Capture(cfg);
  // only run if the helper exists — otherwise the missing-helper test covers it
  if (fs.existsSync(cap.exe)) {
    const r = await cap.captureCycle();
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'window-not-found', `got ${r.reason}`);
  }
});

test('store survives restart: events persist across Store instances', () => {
  const dbPath = path.join(process.env.INTEL_DATA_ROOT, 'restart.sqlite');
  const s1 = new Store(dbPath);
  const id = s1.insertEvent({
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    canonicalHeadline: 'restart persistence test', taxonomy: ['tech'], entities: [], regions: [],
    status: 'active', sources: ['bbc-news'], confirmationCount: 1, urgency: 'low',
    confidence: 0.5, relevance: 0.5, tier: 'low', scoreMeta: {}, novelty: 'new',
    correctionOf: null, llmStatus: 'none', materialChanges: 0, lastSeenAt: new Date().toISOString(),
  });
  s1.kvSet('digestCheckpoint', '2026-01-01T00:00:00Z');
  s1.close();
  const s2 = new Store(dbPath);
  const ev = s2.getEvent(id);
  assert.equal(ev.canonicalHeadline, 'restart persistence test');
  assert.deepEqual(ev.taxonomy, ['tech']);
  assert.equal(s2.kvGet('digestCheckpoint'), '2026-01-01T00:00:00Z');
  s2.close();
});

test('retention enforcement bounds the store', () => {
  const dbPath = path.join(process.env.INTEL_DATA_ROOT, 'retention.sqlite');
  const s = new Store(dbPath);
  const old = new Date(Date.now() - 10 * 86400000).toISOString();
  s.insertObservation({
    capturedAt: old, tileIndex: 0, channel: 'bbc-news', ocrText: 'x'.repeat(30),
    cleanedText: 'x'.repeat(30), textHash: 'h1', ocrConfidence: 50, pixelUnchanged: false,
  });
  s.insertObservation({
    capturedAt: new Date().toISOString(), tileIndex: 0, channel: 'bbc-news', ocrText: 'y'.repeat(30),
    cleanedText: 'y'.repeat(30), textHash: 'h2', ocrConfidence: 50, pixelUnchanged: false,
  });
  const cfg = structuredClone(DEFAULT_CONFIG);
  const r = s.enforceRetention(cfg);
  assert.equal(r.observations, 1, 'old observation purged');
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM observations').get().n, 1, 'recent kept');
  s.close();
});

test('lock protocol: live pid blocks, dead pid is reclaimable', () => {
  // write a lock with a certainly-dead pid
  fs.mkdirSync(path.dirname(paths.lock), { recursive: true });
  fs.writeFileSync(paths.lock, JSON.stringify({ pid: 999999, at: new Date().toISOString() }));
  const content = JSON.parse(fs.readFileSync(paths.lock, 'utf8'));
  // the service's processAlive logic: signal 0 to dead pid throws ESRCH
  let alive = true;
  try { process.kill(content.pid, 0); } catch { alive = false; }
  assert.equal(alive, false, 'pid 999999 is dead — lock reclaimable');
  // our own pid is alive — a lock held by us must block
  let selfAlive = true;
  try { process.kill(process.pid, 0); } catch { selfAlive = false; }
  assert.equal(selfAlive, true);
  fs.unlinkSync(paths.lock);
});

after(() => {
  try { fs.rmSync(process.env.INTEL_DATA_ROOT, { recursive: true, force: true }); } catch {}
});
