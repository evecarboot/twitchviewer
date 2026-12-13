// Strict four-line format tests per owner mandate 2026-12-09:
// exact 4 lines, hard cap 450, arrows aligned with assets, unknowns honest,
// no previews/scoring/footer, anti-invention fixtures preserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fourline-test-'));
process.env.INTEL_DATA_ROOT = tmp;
const { Outbox } = await import('../src/outbox.mjs');
const { compactMarketMap } = await import('../src/explain.mjs');
const { classifyText } = await import('../src/classify.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');

function makeOutbox() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  return new Outbox(cfg, { db: { prepare: () => ({ get: () => null, all: () => [] }) }, updateOutbox: () => {} }, { hasWebhook: () => false }, () => {});
}
const ev = (headline, tags = [], regions = [], extra = {}) => ({
  canonicalHeadline: headline, taxonomy: tags, regions, entities: [],
  sources: ['sky-news'], confirmationCount: 1, tier: 'high',
  scoreMeta: {cleanHeadline: true}, lastSeenAt: new Date().toISOString(), ...extra,
});

function assertFourLines(out) {
  assert.ok(out, 'block not suppressed');
  const lines = out.split('\n');
  assert.equal(lines.length, 4, 'exactly four visible lines');
  assert.match(lines[0], /^\*\*Headline:\*\* /);
  assert.match(lines[1], /^\*\*Meaning:\*\* /);
  assert.match(lines[2], /^\*\*Assets:\*\* /);
  assert.match(lines[3], /^\*\*Direction:\*\* /);
  assert.ok(out.length <= 450, `hard cap 450, got ${out.length}`);
  assert.doesNotMatch(out, /score|relevance|urgency|confidence|0\.\d/i, 'no scoring jargon');
  assert.doesNotMatch(out, /not investment advice\._|^\s*_/, 'no standalone italic footer line');
  return lines;
}

test('exactly four lines, correct labels, hard cap, no scoring or footer', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve warns inflation remains too high', ['central-banks'], ['us']));
  assertFourLines(out);
});

test('arrows present, aligned with asset order, conditional marker', () => {
  const out = makeOutbox().composeAlert(ev('Microsoft raises its guidance', ['tech'], []));
  const lines = assertFourLines(out);
  const assets = lines[2].replace('**Assets:** ', '').split(/,\s*/);
  const arrows = (lines[3].match(/[↑↓↔]/g) || []).length;
  assert.equal(arrows, assets.length, 'every asset has exactly one aligned direction arrow');
  assert.match(lines[3], /[↑↓↔?]/, 'arrow glyphs used');
  assert.match(lines[3], /conditional/, 'always conditional');
  assert.doesNotMatch(out, /will rise|will fall|price will/i, 'never actual observed moves');
});

test('cut decision without proven consensus states forecast unknown and uses ? directions', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve cuts interest rates by half a point in emergency move', ['central-banks'], ['us']));
  assert.match(out, /forecast unknown/);
  assert.match(out, /USD \?/);
  assert.doesNotMatch(out, /surprise rate|USD ↑|USD ↓/, 'no assumed surprise or directional FX signal');
});

test('inflation warning: conditional upside for USD, no certainty', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve chair says inflation remains too high', ['central-banks']));
  assertFourLines(out);
  assert.match(out, /USD ↑/);
  assert.match(out, /delay rate cuts/);
});

test('unknown direction honestly uses ? — never forced arrows', () => {
  const out = makeOutbox().composeAlert(ev('UK inflation rises to 4.2 percent in November CPI data ONS', ['macro-releases'], ['uk']));
  const lines = assertFourLines(out);
  assert.match(lines[3], /\?/, 'unknown direction marked with ?');
  assert.match(out, /forecasts|expected/, 'expectations framing retained');
});

test('OWNER FIXTURE 1: Houthi/Riyadh — geopolitical not shipping and no oil exposure without energy/transport evidence', () => {
  const txt = 'BREAKING Houthi projectile hits Riyadh skyscraper injuring at least 13';
  const cls = classifyText(txt);
  assert.ok(cls.tags.includes('geopolitical-sanctions'));
  assert.ok(!cls.tags.includes('shipping'), 'actor name alone is not maritime exposure');
  const out = makeOutbox().composeAlert(ev(txt, cls.tags, ['saudi-arabia']));
  const lines = assertFourLines(out);
  assert.match(out, /Assets:\*\* none established/, 'city-only attack has no market asset');
  assert.doesNotMatch(out, /Brent\/WTI oil ↑|potentially bullish/i, 'no unsupported oil fear premium');
  assert.doesNotMatch(out, /shipping|freight|facility damage|output cut/i, 'no invented supply damage or shipping');
});

test('city attack never lists shipping insurance/freight as asset', () => {
  const out = makeOutbox().composeAlert(ev('Houthi projectile hits Riyadh skyscraper', ['geopolitical-sanctions']));
  assert.doesNotMatch(out, /shipping insurance|freight/);
});

test('energy disruption: supply logic with offsets in meaning', () => {
  const out = makeOutbox().composeAlert(ev('Major refinery shutdown halts fuel output across region', ['energy-supply'], []));
  assertFourLines(out);
  assert.match(out, /↑/);
  assert.match(out, /stockpiles|spare capacity|offset/i);
});

test('severity marker on headline line; unverified inline on same line', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve warns inflation remains too high', ['central-banks'], ['us']));
  const lines = assertFourLines(out);
  assert.match(lines[0], /🟠/);
  assert.match(lines[0], /unverified/, 'uncertainty marked on headline line');
});

test('no unsupported case: insufficient evidence yields honest unknown structure or suppression', () => {
  const mm = compactMarketMap(ev('Something vague happened somewhere today', ['general']));
  assert.equal(mm.established, false);
});

test('unknown central bank does not default to USD', () => {
  const mm = compactMarketMap(ev('Central bank cuts interest rates in emergency meeting', ['central-banks']));
  assert.equal(mm.established, false);
  assert.equal(mm.exposures.length, 0);
});

test('numbers never cut mid-pair: long content reduces assets instead', () => {
  const long = 'Emergency central bank intervention in major economy currency markets triggers widespread volatility across all asset classes worldwide';
  const out = makeOutbox().composeAlert(ev('Federal Reserve cuts interest rates by half a point in emergency move ' + long, ['central-banks'], ['us'], {}));
  if (out) {
    assert.ok(out.length <= 450);
    assert.doesNotMatch(out, /\d…|\d$|↑…|↓…/m, 'no numbers or pairs cut mid-way');
    // every arrow in direction has its asset named on the assets line
    const lines = out.split('\n');
    const arrows = (lines[3].match(/[↑↓↔]/g) || []).length;
    const assets = lines[2].replace('**Assets:** ', '').split(/,\s*/).filter((a) => a !== 'none established').length;
    assert.equal(arrows <= assets, true, 'arrows never exceed listed assets');
  }
});

test('OWNER FIXTURE 2: Cyclone Bertrand — no invented crops, no completed numerals', () => {
  const txt = 'Cyclone Bertrand described as Category 4 with sustained winds (150 m';
  const mm = compactMarketMap(ev(txt, ['weather'], []));
  assert.equal(mm.established, false, 'unknown location = not established');
  const out = makeOutbox().composeAlert(ev(txt, ['weather'], []));
  if (out) {
    assert.doesNotMatch(out, /cocoa|coffee|rice|wheat/i, 'no invented crops');
    assert.doesNotMatch(out, /150 m(?![\w/])/, 'truncated numeral never repeated raw');
  }
});

test('anti-spam: digest reuses same blocks, max 3, dedup repeated stories', () => {
  const outbox = makeOutbox();
  const e1 = ev('Federal Reserve warns inflation remains too high', ['central-banks'], ['us']);
  const e2 = ev('Major refinery shutdown halts fuel output across region', ['energy-supply'], []);
  const dup = {...e1, sources: ['bbc']};
  const digest = outbox.composeDigest([e1, dup, e2]);
  const headlineCount = (digest.match(/\*\*Headline:\*\*/g) || []).length;
  assert.ok(headlineCount <= 3, 'max 3 stories');
  assert.equal((digest.match(/inflation remains too high/g) || []).length, 1, 'duplicate story appears once');
  assert.ok(digest.length <= 2000, 'within discord limits');
});

test('no link previews: urls only inside <> when present', () => {
  const out = makeOutbox().composeAlert(ev('Federal Reserve warns inflation remains too high', ['central-banks'], ['us']));
  const urls = out.match(/https?:\/\/[^\s>]+/g) || [];
  for (const u of urls) assert.ok(out.includes('<' + u), 'any url is angle-wrapped');
});

test.after(() => fs.rmSync(process.env.INTEL_DATA_ROOT, {recursive: true, force: true}));
