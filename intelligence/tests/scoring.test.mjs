import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreEvent, specificityOf } from '../src/score.mjs';

const rel = { default: 0.7, overrides: {} };
const highUrgency = { level: 'high', reasons: ['test'] };
const critUrgency = { level: 'critical', reasons: ['test'] };
const medUrgency = { level: 'medium', reasons: ['test'] };
const relevanceInfo = { relevance: 0.6, basis: 'test' };
const specific = 'Federal Reserve pressured by White House to cut rates sharply';
const classification = { tags: ['central-banks'], regions: ['us'], evidence: [], entities: [{ name: 'Federal Reserve', kind: 'org' }] };

test('specific readable single-source high urgency reaches high tier', () => {
  const r = scoreEvent({ urgencyInfo: highUrgency, relevanceInfo, classification, confirmationCount: 1, sources: ['bbc-news'], ocrConfidence: 90, sourceReliability: rel, llmStatus: 'none', headline: specific });
  assert.equal(r.tier, 'high');
  assert.match(r.meta.confirmationNote, /UNCONFIRMED/);
});

test('noisy OCR of the same story cannot reach high tier', () => {
  const r = scoreEvent({ urgencyInfo: highUrgency, relevanceInfo, classification, confirmationCount: 1, sources: ['bbc-news'], ocrConfidence: 35, sourceReliability: rel, llmStatus: 'none', headline: 'Pl0g |l ht Rt “IN WT X [isa ~~~' });
  assert.equal(r.tier, 'medium');
});

test('critical urgency with readable specific evidence surfaces as critical even unconfirmed', () => {
  const r = scoreEvent({ urgencyInfo: critUrgency, relevanceInfo, classification, confirmationCount: 1, sources: ['sky-news'], ocrConfidence: 92, sourceReliability: rel, llmStatus: 'none', headline: 'Massive explosion rocks central Tehran, casualties reported' });
  assert.equal(r.tier, 'critical');
  assert.match(r.meta.confirmationNote, /UNCONFIRMED/);
});

test('critical urgency with garbled evidence degrades, never alerts as critical', () => {
  const r = scoreEvent({ urgencyInfo: critUrgency, relevanceInfo, classification, confirmationCount: 1, sources: ['sky-news'], ocrConfidence: 30, sourceReliability: rel, llmStatus: 'none', headline: 'x|~` 3xpl0s <Teh> ~~' });
  assert.ok(r.tier === 'medium' || r.tier === 'high', `got ${r.tier}`);
  assert.notEqual(r.tier, 'critical');
});

test('ticker-style numeral noise scores low specificity', () => {
  const t = specificityOf('NZD/USD 0.5417 CAD/CNY 4.6835 EUR 1.09 +0.77%', []);
  assert.ok(t < 0.3, `ticker specificity ${t}`);
  const h = specificityOf(specific, classification.entities);
  assert.ok(h >= 0.6, `headline specificity ${h}`);
});

test('misread numeral fragment is not treated as rate evidence', () => {
  const s = specificityOf('Al 77% rt cut Fed 2%', []);
  assert.ok(s < 0.5, `numeral-noise specificity ${s}`);
});

test('independent confirmation raises display confidence but never substitutes for evidence', () => {
  const garbled = scoreEvent({ urgencyInfo: highUrgency, relevanceInfo, classification, confirmationCount: 3, sources: ['a', 'b', 'c'], ocrConfidence: 30, sourceReliability: rel, llmStatus: 'none', headline: '|~~ xzz 44% ````' });
  assert.equal(garbled.tier, 'medium', 'even 3-source confirmation cannot rescue unreadable evidence');
  const clean = scoreEvent({ urgencyInfo: highUrgency, relevanceInfo, classification, confirmationCount: 2, sources: ['a', 'b'], ocrConfidence: 90, sourceReliability: rel, llmStatus: 'none', headline: specific });
  assert.equal(clean.tier, 'high');
  assert.match(clean.meta.confirmationNote, /second independent source/);
});

test('routine talk with perfect OCR stays medium at most', () => {
  const r = scoreEvent({ urgencyInfo: medUrgency, relevanceInfo, classification, confirmationCount: 1, sources: ['cna'], ocrConfidence: 95, sourceReliability: rel, llmStatus: 'none', headline: 'Panel discusses outlook for regional trade cooperation' });
  assert.ok(r.tier === 'medium' || r.tier === 'low');
});

test('confidence documented as heuristic, not calibrated probability', () => {
  const r = scoreEvent({ urgencyInfo: highUrgency, relevanceInfo, classification, confirmationCount: 1, sources: ['bbc-news'], ocrConfidence: 90, sourceReliability: rel, llmStatus: 'none', headline: specific });
  assert.ok(r.meta.confidenceComponents.some((c) => /not a calibrated probability/.test(c)));
  assert.ok(r.evidenceQuality > 0 && r.evidenceQuality < 1);
});
