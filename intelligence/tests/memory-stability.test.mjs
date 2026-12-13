// Memory-stability regression tests. OCR workers are faked for lifecycle/race
// coverage; no wall, screen capture, network, webhook, or live data root is used.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-test-memory-'));

const { OcrEngine } = await import('../src/ocr.mjs');
const { MemoryRecovery, MemoryMonitor } = await import('../src/memory.mjs');
const { Service } = await import('../src/service.mjs');
const { Store } = await import('../src/store.mjs');
const { paths } = await import('../src/paths.mjs');

const cfg = { ocr: { lang: 'eng', langPath: 'unused' } };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeWorkerFactory({ initFailures = 0, recognizeMs = 1 } = {}) {
  const state = { created: 0, terminated: 0, initFailures: 0, recognizes: 0 };
  const factory = async () => {
    if (state.initFailures < initFailures) {
      state.initFailures++;
      throw new Error('synthetic init failure');
    }
    state.created++;
    return {
      async recognize() {
        state.recognizes++;
        await new Promise((resolve) => setTimeout(resolve, recognizeMs));
        return { data: { text: 'Synthetic headline', confidence: 90, lines: [] } };
      },
      async terminate() { state.terminated++; },
    };
  };
  return { factory, state };
}

async function waitIdle(ocr) {
  for (let i = 0; i < 20; i++) {
    if (ocr.idle()) return;
    await tick();
  }
  assert.ok(ocr.idle(), 'ocr pump reaches idle state');
}

test('OCR init failure does not poison later initialization', async () => {
  const { factory, state } = fakeWorkerFactory({ initFailures: 1 });
  const ocr = new OcrEngine(cfg, { workerFactory: factory, settleMs: 20 });
  const first = await ocr.recognize(Buffer.from('one'));
  assert.equal(first, null);
  assert.equal(ocr.stats.initFailures, 1);
  const second = await ocr.recognize(Buffer.from('two'));
  assert.equal(second?.text, 'Synthetic headline');
  assert.equal(state.created, 1);
  assert.equal(ocr.stats.recognized, 1);
  await ocr.terminate();
});

test('OCR terminate settles pending and active recognition promises', async () => {
  let releaseRecognize;
  const recognizeGate = new Promise((resolve) => { releaseRecognize = resolve; });
  const state = { terminated: 0 };
  const ocr = new OcrEngine(cfg, {
    settleMs: 20,
    workerFactory: async () => ({
      async recognize() {
        await recognizeGate;
        return { data: { text: 'late', confidence: 1, lines: [] } };
      },
      async terminate() { state.terminated++; },
    }),
  });
  const active = ocr.recognize(Buffer.alloc(10));
  await tick();
  const queued = ocr.recognize(Buffer.alloc(10));
  await tick();
  const timeout = setTimeout(() => releaseRecognize(), 2000);
  await ocr.terminate();
  clearTimeout(timeout);
  assert.equal(await active, null);
  assert.equal(await queued, null);
  assert.equal(state.terminated, 1);
  assert.ok(ocr.stats.queueSettled >= 2, `settled count ${ocr.stats.queueSettled}`);
});

test('OCR recycle waits for idle boundary and replacement worker remains usable', async () => {
  const { factory, state } = fakeWorkerFactory();
  const ocr = new OcrEngine(cfg, { workerFactory: factory, settleMs: 20 });
  const first = await ocr.recognize(Buffer.alloc(10));
  assert.equal(first?.text, 'Synthetic headline');
  await waitIdle(ocr);
  const generation = ocr.generation;
  const recycled = await ocr.recycleIfIdle('test-threshold');
  assert.deepEqual(recycled, { recycled: true, reason: 'test-threshold' });
  assert.equal(state.terminated, 1);
  assert.ok(ocr.generation > generation);
  await waitIdle(ocr);
  const second = await ocr.recognize(Buffer.alloc(10));
  assert.equal(second?.text, 'Synthetic headline');
  assert.equal(state.created, 2, 'replacement worker initialized lazily');
  await ocr.terminate();
  assert.equal(state.terminated, 2);
});

test('OCR recycle refuses busy worker without dropping active work', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const state = { terminated: 0 };
  const ocr = new OcrEngine(cfg, {
    workerFactory: async () => ({
      async recognize() { await gate; return { data: { text: 'done', confidence: 80, lines: [] } }; },
      async terminate() { state.terminated++; },
    }),
  });
  const active = ocr.recognize(Buffer.alloc(10));
  await tick();
  const refused = await ocr.recycleIfIdle('busy-test');
  assert.equal(refused.recycled, false);
  assert.equal(refused.reason, 'busy');
  assert.equal(state.terminated, 0);
  release();
  assert.equal((await active)?.text, 'done');
  await ocr.terminate();
});

test('memory recovery threshold, hysteresis, cooldown, and restart escalation are bounded', () => {
  const r = new MemoryRecovery({
    startRssMiB: 100, clearRssMiB: 80, cooldownMs: 1000,
    failureCooldownMs: 200, maxRecyclesPerHour: 2, maxFailedRecyclesPerHour: 2,
  });
  const t0 = 100000;
  assert.equal(r.evaluate({ rss: 90 }, t0).action, 'within-budget');
  assert.equal(r.evaluate({ rss: 101 }, t0).action, 'recycle-requested');
  r.recordRecycleResult({ recycled: true }, { rss: 90 }, t0);
  assert.equal(r.evaluate({ rss: 90 }, t0 + 10).action, 'recycle-cooldown', 'hysteresis keeps episode active');
  assert.equal(r.evaluate({ rss: 79 }, t0 + 10).action, 'within-hysteresis-clear');

  const t1 = t0 + 2000;
  assert.equal(r.evaluate({ rss: 101 }, t1).action, 'recycle-requested');
  r.recordRecycleResult({ recycled: true }, { rss: 95 }, t1);
  const t2 = t1 + 2000;
  assert.equal(r.evaluate({ rss: 101 }, t2).action, 'restart-required', 'second recycle inside hour reaches bounded escalation');

  const f = new MemoryRecovery({ startRssMiB: 100, clearRssMiB: 80, failureCooldownMs: 500 });
  assert.equal(f.evaluate({ rss: 101 }, t0).action, 'recycle-requested');
  f.recordRecycleResult({ recycled: false, reason: 'recycle-failed' }, { rss: 101 }, t0);
  assert.equal(f.failureTimes.length, 1);
  assert.equal(f.evaluate({ rss: 101 }, t0 + 100).action, 'recycle-cooldown');
  f.recordRecycleResult({ recycled: false, reason: 'busy' }, { rss: 101 }, t0 + 600);
  assert.equal(f.failureTimes.length, 1, 'busy precondition is not counted as a recycle failure');
  f.recordRecycleResult({ recycled: false, reason: 'worker-not-running' }, { rss: 101 }, t0 + 1200);
  assert.equal(f.failureTimes.length, 2, 'no recyclable worker during excessive RSS is ineffective recovery');
});

test('memory monitor keeps bounded RSS/heap/external diagnostics', () => {
  const m = new MemoryMonitor({ maxSamples: 5 });
  for (let i = 0; i < 12; i++) m.sample({ at: String(i), rss: 100 + i, heapUsed: 1, heapTotal: 2, external: 3, arrayBuffers: 4 });
  const d = m.diagnostics();
  assert.equal(d.samples, 5);
  assert.equal(d.recent.length, 5);
  assert.equal(d.current.rss, 111);
  assert.equal(d.current.external, 3);
  assert.equal(d.current.arrayBuffers, 4);
});

test('controlled restart drains durable outbox, records bounded restart, and shuts down OCR', async () => {
  const svc = new Service({ logToConsole: false, exitProcess: () => { svc._exitCode = 42; } });
  const spool = path.join(process.env.INTEL_DATA_ROOT, 'spool');
  svc.cfg.discord.dryRunSpoolDir = spool;
  svc.cfg.memoryRecovery.controlledRestart = { enabled: true, requireSupervised: false, maxPerHour: 2, exitCode: 42 };
  const queued = svc.outbox.enqueue('alert', 'high', null, '**Headline:** restart durability test\n**Meaning:** test\n**Assets:** none established\n**Direction:** ? unknown — conditional, not advice');
  assert.ok(queued.id != null);
  const fakeOcrTerminate = svc.ocr.terminate.bind(svc.ocr);
  let ocrTerminated = false;
  svc.ocr.terminate = async () => { ocrTerminated = true; return fakeOcrTerminate(); };
  const ok = await svc.attemptControlledRestart({ action: 'restart-required' }, { rss: 800 });
  assert.equal(ok, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(svc._exitCode, 42);
  assert.equal(ocrTerminated, true);
  assert.equal(svc.running, false);

  const verify = new Store(paths.db);
  const row = verify.db.prepare('SELECT status FROM outbox WHERE id = ?').get(queued.id
);
  assert.equal(row.status, 'spooled', 'dry-run outbox was durably processed before exit');
  const restarts = JSON.parse(verify.kvGet('controlledRestartTimes') || '[]');
  assert.equal(restarts.length, 1);
  verify.close();
});

test('controlled restart remains disabled without explicit supervised opt-in', async () => {
  let exitCode = null;
  const svc = new Service({ logToConsole: false, exitProcess: (code) => { exitCode = code; } });
  const ok = await svc.attemptControlledRestart({ action: 'restart-required' }, { rss: 800 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ok, false);
  assert.equal(exitCode, null);
  assert.ok(svc.logLines.some((line) => line.includes('controlled restart unavailable: disabled by configuration')));
  svc.memoryMonitor.sample({ at: new Date().toISOString(), rss: 123, heapUsed: 10, heapTotal: 20, external: 2, arrayBuffers: 1 });
  const status = svc.status();
  assert.equal(status.memory.current.rss, 123);
  assert.equal(status.memory.current.arrayBuffers, 1);
  assert.equal(status.memoryRecovery.enabled, true);
  await svc.stop();
  await svc.stop(); // idempotent when signal-driven and controlled shutdown race
});

test('controlled restart and signal-style shutdown race share one durable close boundary', async () => {
  const svc = new Service({ logToConsole: false, exitProcess: () => {} });
  svc.cfg.discord.dryRunSpoolDir = path.join(process.env.INTEL_DATA_ROOT, 'race-spool');
  svc.cfg.memoryRecovery.controlledRestart = { enabled: true, requireSupervised: false, maxPerHour: 2, exitCode: 42 };
  const queued = svc.outbox.enqueue('alert', 'high', null, `**Headline:** shutdown race durability test
**Meaning:** test
**Assets:** none established
**Direction:** ? unknown — conditional, not advice`);
  assert.ok(queued.id != null);
  const restart = svc.attemptControlledRestart({ action: 'restart-required' }, { rss: 800 });
  const shutdown = svc.stop();
  await assert.doesNotReject(Promise.all([restart, shutdown]));
  const verify = new Store(paths.db);
  const row = verify.db.prepare('SELECT status FROM outbox WHERE id = ?').get(queued.id);
  assert.ok(['pending', 'spooled'].includes(row.status), 'outbox row remains durable either drained or pending for restart');
  verify.close();
});

after(() => {
  try { fs.rmSync(process.env.INTEL_DATA_ROOT, { recursive: true, force: true }); } catch {}
});
