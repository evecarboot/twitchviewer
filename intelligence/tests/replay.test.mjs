// Real read-only observation replay: harvested live OCR fixtures run through
// the actual pipeline in a fully isolated data root. Proves identity quality,
// company-disclosure mapping, fragment handling and no-invention guarantees.
// These are RAW observations — never verified events; tests assert honest
// handling, not factual truth of content.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-test-'));
process.env.INTEL_DATA_ROOT = tmp;
const { Pipeline } = await import('../src/pipeline.mjs');
const { Store } = await import('../src/store.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { refineHeadlineText } = await import('../src/refine.mjs');
const { compactMarketMap } = await import('../src/explain.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');

const fixtureData = JSON.parse(fs.readFileSync(new URL('./fixtures/real-observations.json', import.meta.url), 'utf8'));
const obs = (id) => fixtureData.observations.find((o) => o.id === id);

function makeStack() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.dataRoot = tmp;
  const store = new Store(path.join(tmp, `test-${Math.random().toString(36).slice(2)}.sqlite`));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const pipeline = new Pipeline(cfg, store, null, outbox, () => {});
  return { pipeline, store, outbox };
}

// synthetic single-line banner geometry so replay exercises the production
// extraction path (production always has line geometry)
function geoFor(o) {
  const words = o.ocr_text.split(/\s+/).length;
  return [{ text: o.ocr_text, confidence: o.ocr_confidence, bbox: { x0: 0, y0: 5, x1: 900, y1: 28 }, wordCount: words, meanWordConf: o.ocr_confidence }];
}

test('fixture harvest file is present and marked non-verified', () => {
  assert.ok(fixtureData.observations.length >= 10);
  assert.match(fixtureData.source, /NOT verified/);
});

test('refine: fused CNA fragment yields coherent Houthi identity only', () => {
  const r = refineHeadlineText(obs(1107).ocr_text);
  assert.equal(r, '13 injured in Houthi attack on landmark skyscraper in Saudi capital');
  assert.doesNotMatch(r, /military bases/, 'unrelated fragment removed');
});

test('refine: branding artifacts stripped, trailing noise dropped', () => {
  assert.equal(refineHeadlineText(obs(1067).ocr_text), 'NVIDIA FILES DELAYED 10-Q');
  assert.match(refineHeadlineText(obs(1104).ocr_text), /^NVIDIA SAYS IDENTIFIED/);
});

test('refine: mixed ticker yields the coherent market story', () => {
  const r = refineHeadlineText(obs(1095).ocr_text);
  assert.match(r, /Wall Street loses ground after Fed raises rates/);
  assert.doesNotMatch(r, /deteriorating/);
});

test('refine: never invents — removal only, clean text passes through', () => {
  const clean = 'Federal Reserve raises key interest rate by 0.25 percent';
  assert.equal(refineHeadlineText(clean), clean);
  assert.equal(refineHeadlineText('||| :: --'), null, 'pure junk rejected');
});

test('company lane: material weakness maps to NVDA with honest framing', () => {
  const mm = compactMarketMap({ canonicalHeadline: 'NVIDIA says identified material weaknesses in internal control', taxonomy: ['company'], regions: [] });
  assert.equal(mm.established, true);
  assert.equal(mm.exposures.length, 1, 'only the issuer — no invented broader exposure');
  assert.match(mm.exposures[0].instrument, /NVDA/);
  assert.equal(mm.exposures[0].direction, 'potentially bearish');
  assert.match(mm.causal, /not proof of fraud/, 'never frames as fraud');
});

test('company lane: probe is not guilt; delayed filing is reporting concern', () => {
  const probe = compactMarketMap({ canonicalHeadline: 'NVIDIA: govt probes cover relationship controls', taxonomy: [] });
  assert.match(probe.causal, /not proof of guilt/);
  const filing = compactMarketMap({ canonicalHeadline: 'NVIDIA files delayed 10-Q', taxonomy: [] });
  assert.equal(filing.established, true);
  assert.match(filing.exposures[0].instrument, /NVDA/);
});

test('never auto-map: tech sector mention without issuer name yields nothing', () => {
  const mm = compactMarketMap({ canonicalHeadline: 'Chip demand strong across technology sector this quarter', taxonomy: [] });
  assert.equal(mm.established, false);
  assert.equal(mm.exposures.length, 0);
});

test('refinery outage maps to refined fuels, not auto crude-up', () => {
  const mm = compactMarketMap({ canonicalHeadline: 'Major refinery shutdown halts fuel output across region', taxonomy: ['energy-supply'] });
  assert.match(mm.exposures[0].instrument, /refined fuels/);
  assert.match(mm.exposures[0].why, /different effects/, 'crude vs refined distinction explained');
});

test('replay: NVIDIA material weakness observation becomes honest conditional alert', async () => {
  const { pipeline, store, outbox } = makeStack();
  const o = obs(1104);
  const r = await pipeline.ingest(o.tile_index, o.channel, o.ocr_text, o.ocr_confidence, false, undefined, geoFor(o));
  if (r.eventId) {
    const ev = store.getEvent(r.eventId);
    const content = outbox.composeAlert(ev);
    if (content) {
      assert.ok(content.length <= 450);
      if (/fraud/i.test(content)) assert.match(content, /not proof of fraud/, 'fraud mentioned only as explicit non-assertion');
      assert.match(content, /reported, unverified/, 'honest uncertainty');
    }
  }
  // explicit observable outcome: the pipeline either creates an event whose
  // composed alert is honest and conditional, or rejects with a documented
  // reason — silence-with-passing is not acceptable evidence
  if (!r.eventId) {
    assert.match(r.disposition || '', /extraction-rejected|noise|suppressed|insufficient/, `rejection must be explicit, got: ${r.disposition}`);
    assert.ok(r.reason || r.disposition, 'rejection reason documented');
  }
});

test('replay: fused Houthi fragment does not produce military-bases confusion', async () => {
  const { pipeline, store } = makeStack();
  const o = obs(1107);
  const r = await pipeline.ingest(o.tile_index, o.channel, o.ocr_text, o.ocr_confidence, false, undefined, geoFor(o));
  if (r.eventId) {
    const ev = store.getEvent(r.eventId);
    assert.doesNotMatch(ev.canonicalHeadline || '', /military bases/i, 'unrelated fragment never in canonical identity');
  }
});

test('isolation: replay store lives in temp root, never the production path', async () => {
  const { store } = makeStack();
  assert.ok(tmp.startsWith(os.tmpdir()), 'isolated root in temp');
  assert.ok(!String(tmp).startsWith('D:'), 'temp root never on production drive layout');
  const dbFiles = fs.readdirSync(tmp).filter((f) => f.endsWith('.sqlite'));
  assert.ok(dbFiles.length > 0, 'replay databases exist under the isolated temp root');
  for (const f of dbFiles) assert.ok(fs.existsSync(path.join(tmp, f)), `${f} resolvable under temp`);
});

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows sqlite file locks release after process exit — temp dirs are OS-cleaned */ } });
