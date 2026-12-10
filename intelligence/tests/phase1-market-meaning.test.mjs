import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'phase1-market-'));
process.env.INTEL_DATA_ROOT = tmp;

const { compactMarketMap } = await import('../src/explain.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');

const ev = (headline, tags = []) => ({
  canonicalHeadline: headline,
  taxonomy: tags,
  regions: [],
  entities: [],
  sources: ['sky-news'],
  confirmationCount: 1,
  tier: 'high',
  scoreMeta: { cleanHeadline: true },
  lastSeenAt: new Date().toISOString(),
});

function makeOutbox() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  return new Outbox(cfg, { db: { prepare: () => ({ get: () => null, all: () => [] }) }, updateOutbox: () => {} }, { hasWebhook: () => false }, () => {});
}

test('oil production restoration is current recovery: explicit crude, conditional downside', () => {
  const m = compactMarketMap(ev('Oil production resumes after shutdown repairs', ['energy-supply']));
  assert.equal(m.established, true);
  assert.equal(m.exposures[0]?.instrument, 'crude oil');
  assert.equal(m.exposures[0]?.direction, 'potentially bearish');
  assert.match(m.causal, /meaningful supply returns/);
  assert.match(m.causal, /push crude prices down/);
  assert.doesNotMatch(m.causal + m.exposures[0]?.instrument, /natural gas/i, 'explicit oil must not become generic gas');
});

test('reverse-worded restoration after a past shutdown is also recovery', () => {
  const m = compactMarketMap(ev('After pipeline shutdown, oil production resumes', ['energy-supply']));
  assert.equal(m.established, true);
  assert.equal(m.exposures[0]?.instrument, 'crude oil');
  assert.equal(m.exposures[0]?.direction, 'potentially bearish');
});

test('energy speculation, explicit non-loss and denial never trigger bullish supply shock', () => {
  for (const [headline, reason] of [
    ['Oil export terminal may be closed next week', /possible or future disruption/],
    ['Oil output unaffected after planned pipeline shutdown', /no actual loss/],
    ['No oil output loss after pipeline shutdown', /no actual loss/],
    ['Oil company denies reports of output cut', /denial or disputed report/],
  ]) {
    const m = compactMarketMap(ev(headline, ['energy-supply']));
    assert.equal(m.established, false, headline);
    assert.match(m.unknownReason, reason);
    assert.equal(m.exposures.length, 0);
  }
});

test('future oil restoration is not treated as current returning supply', () => {
  for (const headline of [
    'Oil production may resume next week',
    'Oil production will resume next week',
    'Oil output is due to restart next week',
    'Oil production is expected to resume next week',
  ]) {
    const m = compactMarketMap(ev(headline, ['energy-supply']));
    assert.equal(m.established, false, headline);
    assert.match(m.unknownReason, /possible or future restoration/);
    assert.equal(m.exposures.length, 0);
  }
});

test('mixed restoration plus continuing closure has no net direction', () => {
  const m = compactMarketMap(ev('Oil production resumes while export terminal remains closed', ['energy-supply']));
  assert.equal(m.established, false);
  assert.match(m.unknownReason, /mixed restoration/);
});

test('energy commodity identity is explicit: gas is gas, unidentified pipeline is unknown', () => {
  const gas = compactMarketMap(ev('Natural gas pipeline shutdown cuts supply to Europe', ['energy-supply']));
  assert.equal(gas.established, true);
  assert.equal(gas.exposures[0]?.instrument, 'natural gas');
  assert.equal(gas.exposures[0]?.direction, 'potentially bullish');

  const generic = compactMarketMap(ev('Pipeline shutdown hits energy supplies', ['energy-supply']));
  assert.equal(generic.established, false);
  assert.match(generic.unknownReason, /commodity affected is not identified/);
});

test('quantified actual oil output cut remains a positive supply-shock case', () => {
  const m = compactMarketMap(ev('Oil output cut by 500,000 barrels per day', ['energy-supply']));
  assert.equal(m.established, true);
  assert.equal(m.exposures[0]?.instrument, 'crude oil');
  assert.equal(m.exposures[0]?.direction, 'potentially bullish');
});

test('CPI/inflation previews and speculative future reports are not released results', () => {
  for (const headline of [
    'US inflation report due tomorrow',
    'US CPI data due later today',
    'US inflation may rise tomorrow',
    'US inflation preview: what to expect',
  ]) {
    const m = compactMarketMap(ev(headline, ['macro-releases']));
    assert.equal(m.established, false, headline);
    assert.match(m.unknownReason, /scheduled preview|upcoming release/);
  }
});

test('inflation forecasts require an actual numeric released reading, not a mere mention', () => {
  for (const headline of [
    'US inflation expected to rise',
    'US inflation is forecast to rise',
    'US CPI projected to increase',
  ]) {
    const m = compactMarketMap(ev(headline, ['macro-releases']));
    assert.equal(m.established, false, headline);
    assert.match(m.unknownReason, /scheduled preview or forecast/);
  }
  for (const headline of [
    'US inflation in focus after Fed comments',
    'US inflation rises',
  ]) {
    const m = compactMarketMap(ev(headline, ['macro-releases']));
    assert.equal(m.established, false, headline);
    assert.match(m.unknownReason, /no actual released numeric reading/);
  }
});

test('actual inflation release is established but non-directional while forecast is unknown', () => {
  const m = compactMarketMap(ev('US inflation rises to 3.5 percent', ['macro-releases']));
  assert.equal(m.established, true);
  assert.ok(m.exposures.length >= 2);
  assert.ok(m.exposures.every((x) => x.direction === 'unknown'));
  assert.match(m.causal, /traders may price higher interest rates/);
  assert.match(m.causal, /dollar deposits become relatively more attractive/);
  assert.match(m.causal, /forecast unknown/);
});

test('central bank rate decisions without proven consensus use unknown directions, never assumed surprise', () => {
  for (const headline of [
    'Federal Reserve raises interest rates by 0.25 percentage points',
    'Bank of England cuts interest rates by 0.25 percentage points',
    'ECB raises interest rates by 0.25 percentage points',
    'Federal Reserve cuts interest rates by 0.25 percentage points as expected',
  ]) {
    const m = compactMarketMap(ev(headline, ['central-banks']));
    assert.equal(m.established, true, headline);
    assert.ok(m.exposures.length >= 2, headline);
    assert.ok(m.exposures.every((x) => x.direction === 'unknown'), headline);
    assert.match(m.causal, /forecast unknown/);
    assert.doesNotMatch(m.causal, /surprise/i);
  }
});

test('future or expected rate moves remain speculation, not decisions', () => {
  for (const headline of [
    'Federal Reserve expected to cut interest rates next month',
    'Federal Reserve rate cut expected next month',
    'Bank of England may cut interest rates next month',
  ]) {
    const m = compactMarketMap(ev(headline, ['central-banks']));
    assert.equal(m.established, false, headline);
    assert.equal(m.exposures.length, 0);
  }
});

test('rate-cut alert explains concrete currency mechanism and never points GBP down without consensus', () => {
  const out = makeOutbox().composeAlert(ev('Bank of England cuts interest rates by 0.25 percentage points', ['central-banks']));
  assert.ok(out, 'alert composes');
  const lines = out.split('\n');
  assert.equal(lines.length, 4);
  assert.ok(out.length <= 450, `within hard cap: ${out.length}`);
  assert.match(lines[1], /selling GBP for foreign currencies/);
  assert.match(lines[1], /weakening GBP/);
  assert.match(lines[1], /forecast unknown/);
  assert.match(lines[3], /GBP \?/);
  assert.doesNotMatch(lines[3], /GBP [↑↓]/);
});

test('company guidance means revised earnings expectations, not assumed demand', () => {
  const up = compactMarketMap(ev('Microsoft raises its guidance', ['tech']));
  assert.equal(up.established, true);
  assert.equal(up.exposures[0]?.direction, 'potentially bullish');
  assert.match(up.causal, /expected future earnings/);
  assert.doesNotMatch(up.causal, /demand/i);

  const down = compactMarketMap(ev('Tesla cuts its guidance', ['tech']));
  assert.equal(down.established, true);
  assert.equal(down.exposures[0]?.direction, 'potentially bearish');
  assert.match(down.causal, /expected future earnings/);
  assert.doesNotMatch(down.causal, /demand|margins are worse/i);
});

test('correction direction for unknown-consensus decisions is ?, never sideways', () => {
  const correction = makeOutbox().composeCorrection(
    ev('Federal Reserve cuts interest rates by 0.25 percentage points', ['central-banks']),
    { canonicalHeadline: 'Federal Reserve holds rates' },
  );
  assert.ok(correction, 'correction composes');
  assert.match(correction, /the US dollar \?|USD \?/);
  assert.doesNotMatch(correction, /the US dollar ↔|USD ↔/);
});

test('phase 1 alert outputs stay four lines, within cap, and omit unsupported generic FX links', () => {
  for (const [headline, tags] of [
    ['Oil production resumes after shutdown repairs', ['energy-supply']],
    ['Major refinery shutdown halts fuel output', ['energy-supply']],
    ['US inflation rises to 3.5 percent', ['macro-releases']],
  ]) {
    const out = makeOutbox().composeAlert(ev(headline, tags));
    assert.ok(out, headline);
    assert.equal(out.split('\n').length, 4, headline);
    assert.ok(out.length <= 450, `${headline}: ${out.length}`);
    assert.doesNotMatch(out, /energy-importing economies|natural gas \(as relevant\)/i);
  }
});

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
