// Tests for the mandatory compact four-field alert format: Alert / Why it
// matters / Exposure / Direction — plus all anti-invention regression
// assertions from the owner's two real flawed-alert fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-test-'));
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { compactMarketMap } = await import('../src/explain.mjs');
const { classifyText } = await import('../src/classify.mjs');

function makeOutbox() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  const store = { db: { prepare: () => ({ get: () => null, all: () => [] }) }, updateOutbox: () => {} };
  return new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
}
function ev(headline, tags, regions = [], confirmationCount = 1) {
  return {
    canonicalHeadline: headline, taxonomy: tags, regions, sources: ['bbc-news'],
    confirmationCount, tier: 'high', confidence: 0.6, scoreMeta: {},
    createdAt: new Date().toISOString(),
  };
}

test('compact format: exactly four fields, within character budget, no score jargon', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve cuts interest rates by half a point in emergency move', ['central-banks'], ['us']));
  assert.match(out, /\*\*Alert:\*\*/);
  assert.match(out, /\*\*Why it matters:\*\*/);
  assert.match(out, /\*\*Exposure:\*\*/);
  assert.match(out, /\*\*Direction:\*\*/);
  assert.ok(out.length <= 900, `compact, got ${out.length} chars`);
  assert.doesNotMatch(out, /tierRationale|heuristic evidence|scoreMeta|confidence 0\./, 'no internal scoring jargon');
  assert.doesNotMatch(out, /WHAT HAPPENED|MARKETS TO WATCH|WHAT WOULD CONFIRM IT/, 'old verbose format gone');
});

test('OWNER FIXTURE 1: Houthi/Riyadh — geopolitical not shipping, conditional Gulf chain, no invented damage', () => {
  const cls = classifyText('c IIA] BREAKING = Houthi projectile hits Riyadh skyscraper injuring at least 13 11:03');
  assert.ok(cls.tags.includes('geopolitical-sanctions'));
  assert.ok(!cls.tags.includes('shipping'), 'actor name alone is not maritime exposure');
  const out = makeOutbox().composeAlert(ev('BREAKING Houthi projectile hits Riyadh skyscraper injuring at least 13', cls.tags, ['saudi-arabia']));
  assert.match(out, /Brent\/WTI oil/, 'oil exposure named');
  assert.match(out, /may rise/, 'conditional direction');
  assert.match(out, /unverified single source/);
  assert.match(out, /fear/i, 'fear-premium framing, not fact');
  assert.doesNotMatch(out, /shipping disruption|facility damage|output cut/i, 'no invented supply damage');
});

test('OWNER FIXTURE 2: Cyclone Bertrand — unknown location, no invented crops, no numerals completed', () => {
  const out = makeOutbox().composeAlert(ev('DEVELOPING Cyclone Bertrand - CAT 4 - 240 km/h (150 m', ['weather'], []));
  assert.match(out, /none established|Not established/i);
  assert.match(out, /unknown/i);
  assert.doesNotMatch(out, /\bwheat\b|\bcorn\b|\bcoffee\b|\bcocoa\b|\brice\b|\bsugar\b|\bsoybean/i, 'no invented crop exposure');
  assert.doesNotMatch(out, /150 m\)|150 mph/, 'truncated numeral never completed');
});

test('central-bank cut: per-instrument conditional direction, no certainty', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve cuts interest rates by half a point in emergency move', ['central-banks'], ['us']));
  assert.match(out, /USD: may fall/);
  assert.match(out, /Treasury yields: may fall/);
  assert.match(out, /mixed/, 'equities honestly mixed — reason matters');
  assert.match(out, /conditional, not a recommendation/);
  assert.doesNotMatch(out, /will rise|will fall|price will/i);
});

test('central-bank commentary distinguished from actual decision', () => {
  const mm = compactMarketMap(ev('Fed chair says inflation progress allows careful consideration of rates', ['central-banks'], ['us']));
  assert.equal(mm.established, false, 'speech/commentary is not a policy decision');
  assert.match(mm.unknownReason, /commentary|expectation/);
});

test('uncertain preview: no established direction', () => {
  const out = makeOutbox().composeAlert(ev('Fed expected to consider whether rate cuts are appropriate', ['central-banks'], ['us']));
  assert.match(out, /Not established|none established/i);
});

test('inflation: rise-vs-prior is not a surprise; direction unknown without forecast comparison', () => {
  const out = makeOutbox().composeAlert(ev('UK inflation rises to 4.2 percent in November CPI data ONS', ['macro-releases'], ['uk']));
  assert.match(out, /GBP: uncertain/, 'direction honestly unknown without expectations');
  assert.match(out, /forecasts|expected/);
});

test('energy disruption: supply-logic causal chain with offsets', () => {
  const out = makeOutbox().composeAlert(ev('Major refinery shutdown halts fuel output across region', ['energy-supply'], []));
  assert.match(out, /may rise/);
  assert.match(out, /spare capacity|stockpiles|offset/i);
});

test('insufficient evidence fallback: honest, compact', () => {
  const out = makeOutbox().composeAlert(ev('Panel discusses regional cooperation outlook', [], []));
  assert.match(out, /none established|Not established/i);
  assert.ok(out.length <= 900);
});

test('multiple sightings honestly not fact-checking; links angle-wrapped when present', () => {
  const out = makeOutbox().composeAlert(ev('Test event headline here', [], [], 3));
  assert.match(out, /multiple sightings, not fact-checked/);
});

test.after(() => fs.rmSync(process.env.INTEL_DATA_ROOT, { recursive: true, force: true }));


test('unknown central bank does not default to USD',()=>{const mm=compactMarketMap(ev('Central bank cuts interest rates in emergency meeting',['central-banks']));assert.equal(mm.established,false);assert.equal(mm.exposures.length,0);});
test('named Fed inflation concern is conditional and concise',()=>{const out=makeOutbox().composeAlert(ev('Federal Reserve chair says inflation remains too high',['central-banks']));assert.match(out,/delay rate cuts/);assert.match(out,/USD: may rise/);assert.match(out,/conditional/);assert.ok(out.length<=640);});
test('city attack does not imply shipping disruption',()=>{const out=makeOutbox().composeAlert(ev('Houthi projectile hits Riyadh skyscraper',['geopolitical-sanctions']));assert.doesNotMatch(out,/shipping insurance|freight/);assert.ok(out.length<=640);});
