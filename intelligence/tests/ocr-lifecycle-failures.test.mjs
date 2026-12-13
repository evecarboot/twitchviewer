// Exact independent lifecycle blockers from the memory review: termination
// failure/hang and late-init completion must never be reported as a successful
// recycle or race a replacement WASM worker. Uses only mock workers.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-test-ocr-lifecycle-'));

const { OcrEngine } = await import('../src/ocr.mjs');
const { Service } = await import('../src/service.mjs');

const cfg = { ocr: { lang: 'eng', langPath: 'unused' } };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('mock termination failure is explicit, quarantined, and blocks replacement', async () => {
  let created = 0;
  const ocr = new OcrEngine(cfg, {
    settleMs: 20,
    reinitDelayMs: 0,
    workerFactory: async () => {
      created++;
      return {
        terminate: async () => { throw Error('mock termination failed'); },
        recognize: async () => ({ data: { text: 'test', confidence: 90, lines: [] } }),
      };
    },
  });
  await ocr.init();
  const result = await ocr.recycleIfIdle();
  assert.equal(result.recycled, false);
  assert.equal(result.reason, 'termination-failed');
  assert.match(result.error || '', /mock termination failed/);
  assert.equal(ocr.stats.recycles, 0);
  assert.equal(ocr.stats.recycleFailures, 1);
  assert.ok(ocr.quarantine, 'failed generation is quarantined');
  const quarantine = ocr.quarantine;
  const retry = await ocr.recycleIfIdle();
  assert.equal(retry.reason, 'worker-quarantined');
  assert.equal(ocr.quarantine, quarantine, 'repeat failure cannot overwrite original quarantine');
  assert.equal(await ocr.recognize(Buffer.alloc(8)), null);
  await sleep(5);
  assert.equal(created, 1, 'no replacement may start while the old worker may remain alive');
  await ocr.terminate();
});

test('hung worker termination is bounded, quarantined, and not reported recycled', async () => {
  const ocr = new OcrEngine(cfg, {
    settleMs: 20,
    reinitDelayMs: 0,
    workerFactory: async () => ({
      terminate: () => new Promise(() => {}),
      recognize: async () => ({ data: { text: 'test', confidence: 90, lines: [] } }),
    }),
  });
  await ocr.init();
  const raced = await Promise.race([
    ocr.recycleIfIdle(),
    sleep(200).then(() => 'still pending after 200ms'),
  ]);
  assert.notEqual(raced, 'still pending after 200ms');
  assert.equal(raced.recycled, false);
  assert.equal(raced.reason, 'termination-timeout');
  assert.equal(ocr.stats.recycles, 0);
  assert.equal(ocr.stats.recycleFailures, 1);
  assert.ok(ocr.quarantine);
  await ocr.terminate();
});

test('late-init hang times bounded recovery and late completion cannot clear quarantine', async () => {
  let finishCreate;
  let created = 0;
  let terminatedLate = 0;
  const createPromise = new Promise((resolve) => {
    finishCreate = () => resolve({
      terminate: async () => { terminatedLate++; },
      recognize: async () => ({ data: { text: 'late', confidence: 90, lines: [] } }),
    });
  });
  const ocr = new OcrEngine(cfg, {
    settleMs: 20,
    reinitDelayMs: 0,
    workerFactory: () => { created++; return createPromise; },
  });
  const initResult = ocr.init().then(() => 'initialized', (err) => err);
  await tick();
  const result = await ocr.recycleIfIdle();
  assert.equal(result.recycled, false);
  assert.equal(result.reason, 'init-timeout');
  assert.equal(ocr.stats.recycleFailures, 1);
  const quarantine = ocr.quarantine;
  assert.ok(quarantine);

  finishCreate();
  const initOutcome = await initResult;
  assert.ok(initOutcome instanceof Error, 'stale late init is not adopted');
  await sleep(35);
  assert.equal(terminatedLate, 1, 'late worker is given one bounded disposal attempt');
  assert.equal(ocr.quarantine, quarantine, 'late completion cannot overwrite or clear quarantine');
  assert.equal(ocr.worker, null);
  assert.equal(await ocr.recognize(Buffer.alloc(8)), null);
  assert.equal(created, 1, 'no overlapping replacement init');
  await ocr.terminate();
});

test('shutdown itself remains bounded when worker termination hangs', async () => {
  const ocr = new OcrEngine(cfg, {
    settleMs: 20,
    reinitDelayMs: 0,
    workerFactory: async () => ({
      terminate: () => new Promise(() => {}),
      recognize: async () => ({ data: { text: 'test', confidence: 90, lines: [] } }),
    }),
  });
  await ocr.init();
  const raced = await Promise.race([
    ocr.terminate(),
    sleep(200).then(() => 'shutdown still pending after 200ms'),
  ]);
  assert.notEqual(raced, 'shutdown still pending after 200ms');
  assert.equal(raced.ok, false);
  assert.equal(raced.reason, 'termination-timeout');
  assert.ok(ocr.quarantine);
});

test('shutdown itself remains bounded when initialization hangs', async () => {
  const ocr = new OcrEngine(cfg, {
    settleMs: 20,
    reinitDelayMs: 0,
    workerFactory: () => new Promise(() => {}),
  });
  const initOutcome = ocr.init().then(() => 'initialized', (err) => err);
  await tick();
  const raced = await Promise.race([
    ocr.terminate(),
    sleep(200).then(() => 'shutdown still pending after 200ms'),
  ]);
  assert.notEqual(raced, 'shutdown still pending after 200ms');
  assert.equal(raced.ok, false);
  assert.equal(raced.reason, 'init-timeout');
  assert.ok(ocr.quarantine);
  // Even though the deliberately hung vendor creation never settles, the
  // external init waiter is interruptible and must settle during shutdown.
  assert.ok((await initOutcome) instanceof Error);
});

test('service recovery accounting escalates lifecycle failure and restart remains disabled by default', async () => {
  let exitCode = null;
  const svc = new Service({ logToConsole: false, exitProcess: (code) => { exitCode = code; } });
  svc.memoryRecovery.cfg.startRssMiB = 100;
  svc.memoryRecovery.cfg.clearRssMiB = 50;
  svc.memoryRecovery.cfg.cooldownMs = 0;
  svc.memoryRecovery.cfg.failureCooldownMs = 0;
  svc.memoryRecovery.cfg.maxFailedRecyclesPerHour = 2;
  const failure = { recycled: false, reason: 'termination-failed', error: 'mock termination failed' };
  svc.ocr.recycleIfIdle = async () => failure;

  let decision = await svc.checkMemoryRecovery({ rss: 101 });
  assert.equal(decision.action, 'recycle-requested');
  assert.equal(svc.memoryRecovery.failureTimes.length, 1);
  decision = await svc.checkMemoryRecovery({ rss: 101 });
  assert.equal(decision.action, 'recycle-requested');
  assert.equal(svc.memoryRecovery.failureTimes.length, 2);
  decision = await svc.checkMemoryRecovery({ rss: 101 });
  assert.equal(decision.action, 'restart-required');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(exitCode, null, 'restart is still disabled by default');
  assert.ok(svc.logLines.some((line) => line.includes('controlled restart unavailable: disabled by configuration')));
  await svc.stop();
});

after(() => {
  try { fs.rmSync(process.env.INTEL_DATA_ROOT, { recursive: true, force: true }); } catch {}
});
