// OCR coherence milestone: exact fused-owner regressions plus bounded synthetic
// geometry. Isolated store only; no live runtime, network, wall or Discord.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-coh-'));
const { Store } = await import('../src/store.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { extractHeadlineCandidates } = await import('../src/headline.mjs');

const H = 135;
function line(text, x0, y0, x1, y1, conf = 90) {
  return { text, confidence: conf, bbox: { x0, y0, x1, y1 }, wordCount: text.split(/\s+/).filter(Boolean).length, meanWordConf: conf };
}
function make() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.llm.enabled = false;
  cfg.publicSources = { enabled: false };
  const store = new Store(path.join(process.env.INTEL_DATA_ROOT, Math.random() + '.sqlite'));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  return { cfg, store, outbox, pipeline: new Pipeline(cfg, store, null, outbox, () => {}) };
}
function candidates(lines, channel = 'sky-news') {
  const r = extractHeadlineCandidates({ lines, channel, cropHeight: H, cropWidth: 956 });
  return (r.candidates || []).map((c) => c.text);
}

test('independent parallel lanes are separate candidates and never concatenated', () => {
  const texts = candidates([
    line('Federal Reserve holds interest rates steady', 10, 20, 420, 52),
    line('Major earthquake strikes northern Japan coast', 540, 20, 940, 52),
  ]);
  assert.deepEqual(texts, [
    'Federal Reserve holds interest rates steady',
    'Major earthquake strikes northern Japan coast',
  ]);
});

test('adjacent vertically aligned lines belonging to one lower-third story merge exactly once', () => {
  const texts = candidates([
    line('HOUTHI ATTACK ON SAUDI ARABIA', 12, 12, 480, 40),
    line('Strike on Kingdom Tower in Riyadh injures at least 13 people', 12, 43, 780, 72),
  ], 'al-jazeera');
  assert.deepEqual(texts, ['HOUTHI ATTACK ON SAUDI ARABIA Strike on Kingdom Tower in Riyadh injures at least 13 people']);
});

test('vertically separated independent headlines become separate candidates, not one fused story', () => {
  const texts = candidates([
    line('Central bank holds rates steady', 20, 8, 500, 38),
    line('Port closed after container ship collision', 20, 78, 560, 108),
  ]);
  assert.equal(texts.length, 2);
  assert.ok(texts.includes('Central bank holds rates steady'));
  assert.ok(texts.includes('Port closed after container ship collision'));
});

test('clock currency and stock panel text is rejected even when geometrically inside the banner', () => {
  const r = extractHeadlineCandidates({ lines: [
    line('LONDON 14:30  £1=€1.20  FTSE 7,821.44 +0.4%', 20, 20, 850, 48),
  ], channel: 'sky-news', cropHeight: H, cropWidth: 956 });
  assert.equal((r.candidates || []).length, 0);
  assert.match(r.reason || '', /panel|clock|market|no-coherent/);
});

test('low-confidence candidate fails closed', () => {
  const texts = candidates([line('Federal Reserve holds interest rates steady', 10, 20, 500, 55, 38)]);
  assert.equal(texts.length, 0);
});

test('smaller presenter caption or subtitle is geometrically separated from the dominant headline', () => {
  const r = extractHeadlineCandidates({ lines: [
    line('Federal Reserve holds interest rates steady', 10, 15, 540, 49),
    line('Jane Smith Chief economics correspondent', 12, 54, 420, 68),
  ], channel: 'bbc-news', cropHeight: H, cropWidth: 956 });
  assert.deepEqual((r.candidates || []).map((c) => c.text), ['Federal Reserve holds interest rates steady']);
  assert.ok((r.rejected || []).some((x) => x.why === 'subtitle-or-presenter-graphic-scale'));
});

test('ambiguous small horizontal gaps fail closed rather than guessing continuation or separation', () => {
  const r = extractHeadlineCandidates({ lines: [
    line('Federal Reserve holds interest rates steady', 10, 15, 390, 49),
    line('Major earthquake strikes northern Japan coast', 410, 15, 850, 49),
  ], channel: 'bbc-news', cropHeight: H, cropWidth: 956 });
  assert.equal((r.candidates || []).length, 0);
  assert.ok((r.rejected || []).some((x) => x.why === 'uncertain-horizontal-separation'));
});

test('missing bounding boxes fail closed instead of assuming banner geometry', () => {
  const r = extractHeadlineCandidates({ lines: [
    { text: 'Federal Reserve holds interest rates steady', confidence: 92, bbox: null, wordCount: 6, meanWordConf: 92 },
  ], channel: 'bbc-news', cropHeight: H, cropWidth: 956 });
  assert.equal((r.candidates || []).length, 0);
  assert.equal(r.reason, 'no-coherent-candidate');
  assert.ok((r.rejected || []).some((x) => x.why === 'missing-bbox'));
});

test('mixed-language OCR fragment fails closed rather than being interpreted as English news', () => {
  const texts = candidates([line('Κεντρική τράπεζα  holds rates steady', 10, 20, 620, 55)]);
  assert.equal(texts.length, 0);
});

test('truncated clauses at crop boundaries are rejected without completion', () => {
  for (const fragment of [
    'eral and three others have been killed in a car bomb explosion in Ukrair',
    "ictions heighten famine risk in Yemen's Taiz",
    "4 arrested in drone attack on Colombia's pres",
  ]) {
    const r = extractHeadlineCandidates({ lines: [line(fragment, 10, 20, 850, 55)], channel: 'cgtn', cropHeight: H, cropWidth: 956 });
    assert.equal((r.candidates || []).length, 0, fragment);
    assert.ok((r.rejected || []).some((x) => /truncated|incomplete/.test(x.why || '')), JSON.stringify(r.rejected));
  }
});

const ID1846 = '[QE TIIAR Economy unexpectedly recorded no growth in October sky @&IE 14:30 £1=€120 eral and three others have been killed in a car bomb explosion in Ukrair';

test('exact id1846 fused in one bounding box cannot alert or be split by guesswork', async () => {
  const ex = extractHeadlineCandidates({ lines: [line(ID1846, 5, 15, 950, 50)], channel: 'sky-news', cropHeight: H, cropWidth: 956 });
  assert.equal((ex.candidates || []).length, 0);
  const { pipeline, store } = make();
  const r = await pipeline.ingest(0, 'sky-news', ID1846, 92, false, new Date().toISOString(), [line(ID1846, 5, 15, 950, 50)]);
  assert.notEqual(r.disposition, 'new-event');
  assert.equal(store.counts().events, 0);
  assert.equal(store.counts().outbox, 0);
  store.close();
});

test('exact id1846 geometry-separated economy clause is preserved without UK inference or fused attack text', async () => {
  const lines = [
    line('[QE TIIAR', 4, 15, 78, 48, 52),
    line('Economy unexpectedly recorded no growth in October', 96, 15, 535, 48),
    line('sky @&IE 14:30 £1=€120', 585, 15, 790, 48),
    line('eral and three others have been killed in a car bomb explosion in Ukrair', 815, 15, 950, 48),
  ];
  const ex = extractHeadlineCandidates({ lines, channel: 'sky-news', cropHeight: H, cropWidth: 956 });
  const texts = (ex.candidates || []).map((c) => c.text);
  assert.deepEqual(texts, ['Economy unexpectedly recorded no growth in October']);
  const { pipeline, store } = make();
  const r = await pipeline.ingest(0, 'sky-news', ID1846, 92, false, new Date().toISOString(), lines);
  assert.notEqual(r.disposition, 'new-event', 'source/country uncertainty must not become a macro alert');
  assert.equal(store.counts().events, 0);
  assert.equal(store.counts().outbox, 0);
  const rows = store.ocrCandidatesForObservation(r.obsId);
  assert.equal(rows.length >= 1, true);
  assert.ok(rows.some((c) => c.text === 'Economy unexpectedly recorded no growth in October'));
  assert.equal(rows.some((c) => /Ukrair|car bomb|€1\.20/.test(c.text) && c.status !== 'rejected'), false);
  const oc = pipeline.stats.ocrCoherence.bySource['sky-news'];
  assert.equal(oc.rawFrames, 1);
  assert.equal(oc.eligible, 1);
  assert.equal(oc.rejected >= 3, true);
  assert.equal(typeof pipeline.stats.ocrCoherence.reasons['market-data-panel'], 'number');
  store.close();
});

test('exact Yemen and Colombia fused captures remain malformed even with geometry present', async () => {
  const samples = [
    "<7 03:03 LONDON ictions heighten famine risk in Yemen's Taiz 4 arrested in drone attack on Colombia's pres",
    "07:24 NAIROBI fk in Yemen's Taiz 4 arrested in drone attack on Colombia's president Magnitude",
  ];
  for (const raw of samples) {
    const { pipeline, store } = make();
    const r = await pipeline.ingest(0, 'cgtn', raw, 92, false, new Date().toISOString(), [line(raw, 5, 15, 950, 50)]);
    assert.notEqual(r.disposition, 'new-event');
    assert.equal(store.counts().events, 0);
    store.close();
  }
});

test('multiple independent headlines in one raw frame create distinct events once and share one raw observation', async () => {
  const { pipeline, store } = make();
  const a = 'Federal Reserve hikes interest rates by half a point';
  const b = 'Major refinery shutdown halts fuel output after fire';
  const lines = [
    line(a, 10, 18, 430, 52),
    line(b, 535, 18, 945, 52),
  ];
  const raw = `${a}   ${b}`;
  const now = new Date().toISOString();
  const first = await pipeline.ingest(0, 'bbc-news', raw, 94, false, now, lines);
  assert.equal(first.obsId != null, true);
  assert.equal(store.counts().events, 2, JSON.stringify(first));
  assert.equal(store.counts().observations, 1);
  const rows = store.ocrCandidatesForObservation(first.obsId).filter((c) => c.status !== 'rejected');
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((c) => c.eventId)).size, 2);
  const repeat = await pipeline.ingest(0, 'bbc-news', raw, 94, false, new Date(Date.now() + 1000).toISOString(), lines);
  assert.equal(repeat.disposition, 'suppressed-repeat');
  assert.equal(store.counts().events, 2);
  assert.equal(store.counts().observations, 1);
  store.close();
});
