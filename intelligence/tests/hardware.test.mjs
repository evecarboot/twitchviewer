// Hardware verification: genuine capture + OCR + optional model inference on
// the real machine, quantifying latency/RAM. These tests SKIP gracefully when
// the wall window or the model is absent — they exist to verify the real
// pipeline on the real hardware, not CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-test-hw-'));

const { Capture } = await import('../src/capture.mjs');
const { OcrEngine } = await import('../src/ocr.mjs');
const { LlmLayer, parseExtraction } = await import('../src/llm.mjs');
const { loadConfig } = await import('../src/config.mjs');

const { config } = loadConfig();
// tests run against the real deployed capture helper + tessdata — the point
// is verifying the actual hardware path, so the exe/lang paths are the real
// D: deployment, not the isolated test data root.
const cap = new Capture(config);
cap.exe = 'D:/TwitchViewerIntelligence/bin/capture.exe';
const helperPresent = fs.existsSync(cap.exe);

test('real capture cycle against the live wall window (skips if absent)', { timeout: 30000 }, async () => {
  if (!helperPresent) {
    console.log('    [skip] capture helper not deployed');
    return;
  }
  const t = Date.now();
  const r = await cap.captureCycle();
  if (!r.ok) {
    console.log(`    [skip] wall window not capturable right now: ${r.reason}`);
    return;
  }
  const ms = Date.now() - t;
  console.log(`    capture cycle: ${ms}ms, ${r.tiles.filter((x) => x.ok).length} tile crops, window ${r.window.w}x${r.window.h}`);
  assert.ok(ms < 5000, `capture should be fast, got ${ms}ms`);
  assert.ok(r.tiles.some((x) => x.ok), 'at least one tile crop');
  assert.equal(r.window.w, 3840, 'native 4K width');
  for (const tile of r.tiles) if (tile.png) tile.png = null;
});

test('real OCR on a genuine wall crop: bounded latency, some text out', { timeout: 60000 }, async () => {
  if (!helperPresent) {
    console.log('    [skip] capture helper not deployed');
    return;
  }
  const r = await cap.captureCycle();
  if (!r.ok || !r.tiles.some((x) => x.ok)) {
    console.log(`    [skip] wall window not capturable: ${r.reason}`);
    return;
  }
  const ocr = new OcrEngine(config);
  await ocr.init();
  const rssBefore = process.memoryUsage().rss / 1048576;
  const tile = r.tiles.find((x) => x.ok);
  const t = Date.now();
  const res = await ocr.recognize(tile.png);
  const ms = Date.now() - t;
  const rssAfter = process.memoryUsage().rss / 1048576;
  console.log(`    OCR: ${ms}ms, conf ${res?.confidence}, rss delta ${(rssAfter - rssBefore).toFixed(0)} MiB`);
  console.log(`    text sample: ${(res?.text || '').replace(/\n/g, ' | ').slice(0, 100)}`);
  assert.ok(res, 'OCR produced a result');
  assert.ok(ms < 5000, `OCR latency bounded, got ${ms}ms`);
  assert.ok((rssAfter - rssBefore) < 400, 'OCR memory bounded');
  assert.ok(Array.isArray(res.lines) && res.lines.length >= 1, 'line geometry populated (verified on real crop: bbox+confidence per line)');
  assert.ok(res.lines.every((l) => l.bbox && typeof l.meanWordConf === 'number' && typeof l.text === 'string'), 'lines serializable — no circular tesseract objects');
  await ocr.terminate();
});

test('real small-model inference: schema-valid extraction or honest fallback', { timeout: 180000 }, async () => {
  const cfg = structuredClone(config);
  cfg.llm.maxInvocationsPerHour = 100;
  const llm = new LlmLayer(cfg);
  if (!llm.available()) {
    console.log('    [skip] model or runtime not deployed — deterministic-only mode');
    return;
  }
  const memBefore = os.freemem() / 1073741824;
  const t = Date.now();
  const res = await llm.extract(['Federal Reserve holds interest rates steady citing inflation uncertainty Powell']);
  const ms = Date.now() - t;
  const memAfter = os.freemem() / 1073741824;
  console.log(`    model extraction: ${(ms / 1000).toFixed(1)}s end-to-end (incl. model load), status ${res.status}`);
  console.log(`    free mem before ${memBefore.toFixed(2)} GiB, after ${memAfter.toFixed(2)} GiB`);
  if (res.status === 'ok') {
    console.log(`    extraction: ${JSON.stringify(res.extraction).slice(0, 200)}`);
    assert.ok(res.extraction.headline.length > 5);
    assert.ok(Array.isArray(res.extraction.taxonomy));
  } else {
    console.log(`    fallback reason: ${res.reason} — deterministic pipeline unaffected`);
  }
  // either ok or honest fallback — never garbage
  assert.ok(['ok', 'fallback', 'skipped'].includes(res.status));
});
