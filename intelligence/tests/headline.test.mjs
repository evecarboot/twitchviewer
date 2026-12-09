// Geometry-aware extraction tests: line fixtures replicate the owner's real
// flawed-alert scenarios plus ticker/banner/map structural cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractHeadline, hasTruncationArtifact } from '../src/headline.mjs';

const H = 135; // 4K tile banner crop height (540 * 0.25)
function line(text, y0, height, conf = 80, words = null) {
  return {
    text, confidence: conf,
    bbox: { x0: 5, y0, x1: 900, y1: y0 + height },
    wordCount: words ?? text.split(/\s+/).length,
    meanWordConf: conf,
  };
}

test('news banner separated from bottom ticker: only headline extracted', () => {
  const lines = [
    line('Federal Reserve pressured by White House to cut rates sharply', 20, 34, 88),
    line('Markets react as investors weigh policy outlook', 62, 24, 82),
    line('NZD/USD 0.5417 CAD/CNY 4.6835 EUR/USD 1.0932 +0.12%', 118, 14, 90),
    line('FTSE 7,821.44 +0.4% DAX 18,223 +0.2%', 122, 13, 85),
  ];
  const r = extractHeadline({ lines, channel: 'bbc-news', cropHeight: H });
  assert.ok(r.headline, 'headline extracted');
  assert.match(r.headline, /Federal Reserve pressured/);
  assert.doesNotMatch(r.headline, /NZD|FTSE|DAX/, 'ticker never in headline');
  assert.ok(r.rejected.some((x) => x.why === 'ticker-zone'), 'ticker rejected by zone');
});

test('ticker-only financial crop yields no event headline', () => {
  const lines = [
    line('AAPL 1909.00 +1.90 MSFT 410.2 -0.4%', 118, 13, 88),
    line('EUR/USD 1.0932 GBP/USD 1.2721', 124, 12, 85),
  ];
  const r = extractHeadline({ lines, channel: 'bloomberg', cropHeight: H });
  assert.equal(r.headline, null);
});

test('earthwatch map noise: scattered fragments never become a headline', () => {
  const lines = [
    line('ht hadnt ywthwest of Accjutia', 15, 12, 44),
    line('Salvador bout S Nour 9g shake', 44, 11, 41),
    line('Twn rest lass 37 0 Pate bories', 78, 10, 38),
    line('IME sn Shad eter', 102, 10, 35),
  ];
  const r = extractHeadline({ lines, channel: 'earthwatch', cropHeight: H });
  assert.equal(r.headline, null, 'map garbage cannot produce a headline');
  assert.match(r.reason, /map|noise|no-coherent/);
});

test('earthwatch genuine strong banner still passes when coherent', () => {
  const lines = [
    line('Major earthquake strikes coastal region of northern Japan', 25, 30, 90),
    line('sporadic map label noise', 90, 9, 30),
  ];
  const r = extractHeadline({ lines, channel: 'earthwatch', cropHeight: H });
  assert.ok(r.headline);
  assert.match(r.headline, /Major earthquake/);
  assert.doesNotMatch(r.headline, /sporadic/);
});

test('OWNER FIXTURE: truncated cyclone numerals rejected, never completed', () => {
  assert.equal(hasTruncationArtifact('DEVELOPING Cyclone Bertrand - CAT 4 - 240 km/h (150 m'), true);
  const lines = [
    line('DEVELOPING Cyclone Bertrand - CAT 4 - 240 km/h (150 m', 22, 30, 86),
  ];
  const r = extractHeadline({ lines, channel: 'earthwatch', cropHeight: H });
  assert.equal(r.headline, null, 'truncated headline rejected rather than alerting on partial numerals');
  assert.ok(r.rejected.some((x) => x.why === 'truncated-numeral' || x.why === 'truncated'));
});

test('unrelated adjacent story below gap never merges into headline', () => {
  const lines = [
    line('Strike on Kingdom Tower in Riyadh injures at least 13 people', 18, 32, 84),
    line('Protesters demanding prime ministers resignation face police in Tirana', 95, 26, 80),
  ];
  const r = extractHeadline({ lines, channel: 'al-jazeera', cropHeight: H });
  assert.ok(r.headline);
  assert.match(r.headline, /Kingdom Tower/);
  assert.doesNotMatch(r.headline, /Protesters/, 'second unrelated story stays out');
});

test('vertically contiguous title+subtitle block merges coherently', () => {
  const lines = [
    line('HOUTHI ATTACK ON SAUDI ARABIA', 14, 26, 88),
    line('Strike on Kingdom Tower in Riyadh injures at least 13 people', 44, 28, 85),
  ];
  const r = extractHeadline({ lines, channel: 'al-jazeera', cropHeight: H });
  assert.match(r.headline, /HOUTHI ATTACK ON SAUDI ARABIA Strike on Kingdom Tower/);
});

test('pure symbol noise lines rejected with reason', () => {
  const lines = [
    line('¥ on - ,—_ Ro Nd Ea = PF a aml pr', 20, 22, 48),
    line('AA 4 — A oN J i - ays several', 60, 20, 44),
  ];
  const r = extractHeadline({ lines, channel: 'dw', cropHeight: H });
  assert.equal(r.headline, null);
});

test('truncation artifact detection cases', () => {
  assert.equal(hasTruncationArtifact('Winds of 240 km/h (150 mph) recorded'), false, 'balanced parens fine');
  assert.equal(hasTruncationArtifact('CAT 4 - 240 km/h (150 m'), true, 'unbalanced trailing paren');
  assert.equal(hasTruncationArtifact('Federal Reserve cuts rates by half a point'), false);
});
