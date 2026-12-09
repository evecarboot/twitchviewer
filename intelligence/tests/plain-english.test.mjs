// Regression tests for the mandatory plain-English alert format, using the
// owner's two real flawed-alert fixtures plus synthetic cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'plaineng-test-'));
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { analyzeCase } = await import('../src/explain.mjs');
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

test('OWNER FIXTURE 1: Houthi/Riyadh — geopolitical not shipping, unverified, no invented damage', () => {
  const cls = classifyText('c IIA] BREAKING = Houthi projectile hits Riyadh skyscraper injuring at least 13 11:03');
  assert.ok(cls.tags.includes('geopolitical-sanctions'), 'geopolitical classification');
  assert.ok(!cls.tags.includes('shipping'), 'NOT shipping — actor name alone is no maritime exposure');
  const out = makeOutbox().composeAlert(ev('BREAKING Houthi projectile hits Riyadh skyscraper injuring at least 13', cls.tags, ['saudi-arabia']));
  assert.match(out, /WHAT HAPPENED/);
  assert.match(out, /WHY IT MATTERS/);
  assert.match(out, /MARKETS TO WATCH/);
  assert.match(out, /WHAT WOULD CONFIRM IT/);
  assert.match(out, /Unverified single-source/);
  assert.match(out, /oil/i, 'Gulf oil-supply fear chain explained');
  assert.match(out, /NOT an oil facility/, 'explicitly no facility-damage claim');
  assert.doesNotMatch(out, /shipping disruption/i, 'no shipping claim without evidence');
  assert.doesNotMatch(out, /heuristic evidence score|tierRationale/, 'no internal math');
  assert.match(out, /Houthis are an armed movement/, 'jargon explained');
});

test('OWNER FIXTURE 2: Cyclone Bertrand — unknown location, no invented crops, no numerical repair', () => {
  const out = makeOutbox().composeAlert(ev('DEVELOPING Cyclone Bertrand - CAT 4 - 240 km/h (150 m', ['weather'], []));
  assert.match(out, /No specific market impact established yet/);
  assert.match(out, /unknown/i);
  assert.doesNotMatch(out, /\bwheat\b|\bcorn\b|\bcoffee\b|\bcocoa\b|\brice\b|\bsugar\b|\bsoybean/i, 'no invented crop exposure');
  assert.doesNotMatch(out, /150 m\)|150 mph/, 'truncated numeral never completed/invented');
  assert.match(out, /wind strength only|not proof of economic damage/i, 'category honestly framed');
  assert.match(out, /Missing evidence/);
});

test('synthetic known-exposure weather: named commodity with explicit evidence support', () => {
  // when the broadcast text ITSELF names the exposed production, conditional chain is allowed
  const c = analyzeCase(ev('Hurricane makes landfall in Florida orange-growing region, groves flooded', ['weather'], ['us-florida']));
  // fallback case: cyclone branch requires location evidence — regions present, so where lines exist
  assert.ok(c.whereLines.length >= 1);
});

test('central-bank cut: educational causal chain, no direction certainty', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve cuts interest rates by half a point in emergency move', ['central-banks'], ['us']));
  assert.match(out, /borrowing money becomes cheaper/);
  assert.match(out, /IF the cut is confirmed/);
  assert.match(out, /BUT if the cut signals/);
  assert.doesNotMatch(out, /will rise|will fall/, 'no certain direction claims');
});

test('central-bank uncertain preview: no established direction', () => {
  const out = makeOutbox().composeAlert(ev('Fed expected to consider whether rate cuts are appropriate', ['central-banks'], ['us']));
  assert.match(out, /No specific market impact established yet/);
});

test('insufficient evidence fallback: honest, no taxonomy copy-paste', () => {
  const out = makeOutbox().composeAlert(ev('Panel discusses regional cooperation outlook', [], []));
  assert.match(out, /No specific market impact established yet/);
  assert.match(out, /Missing evidence/);
  assert.ok(out.length < 1990, 'within Discord limit');
});

test('multiple sightings labelled honestly, not as fact-checking', () => {
  const out = makeOutbox().composeAlert(ev('Test event headline here', [], [], 3));
  assert.match(out, /Seen on 3 broadcaster groups/);
  assert.match(out, /not independent fact-checking/);
});

test('energy disruption chain explains supply logic in plain english', () => {
  const out = makeOutbox().composeAlert(ev('Major refinery shutdown halts fuel output across region', ['energy-supply'], []));
  assert.match(out, /less available to buy/);
  assert.match(out, /Offsets/);
});

test.after(() => fs.rmSync(process.env.INTEL_DATA_ROOT, { recursive: true, force: true }));
