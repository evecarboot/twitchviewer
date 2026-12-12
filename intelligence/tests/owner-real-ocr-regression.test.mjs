// Owner-provided real OCR regression fixtures (Dec 10-11, 2026). These tests
// use exact captured fragments and an isolated data root. No network, wall,
// live database, scheduler, Discord, or paid model is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-real-ocr-'));

const { Store } = await import('../src/store.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { compactMarketMap } = await import('../src/explain.mjs');
const { refineHeadlineText } = await import('../src/refine.mjs');
const { analyzeRateHeadline, parseRateTargetRange } = await import('../src/rate-evidence.mjs');
const { buildEventIdentity, identitiesCompatible, materialEvidenceVersion } = await import('../src/event-identity.mjs');
const { parseHeadlineRateMagnitude } = await import('../src/release-surprise.mjs');

const FUEL = "PMP Tran's govt shuts down for one day to conserve fuel SINEWS";
const FED_RANGE = 'US Fed hikes rates to between 4% and 4.25%, serious about reducing inflation: W';
const FUSED = 'A Woolworths working with govt agencies to investigate, respond to incident CNQ3 ‘youtube 6 cnaasiaftikiok LATESTNEWS: US Fed hikes rates to between';
const SCHWAB_A = 'SCHWAB: FOMC UNANIMOUSLY RAISES RATES 25BPS';
const SCHWAB_B = 'FOMC UNANIMOUSLY RAISES RATES 25BPS 4 2 MORNING';

function cfg() {
  const c = structuredClone(DEFAULT_CONFIG);
  c.enabled = true; c.llm.enabled = false;
  return c;
}
function stack(name) {
  const dbPath = path.join(process.env.INTEL_DATA_ROOT, `${name}-${Math.random().toString(36).slice(2)}.sqlite`);
  const store = new Store(dbPath);
  const outbox = new Outbox(cfg(), store, { hasWebhook: () => false }, () => {});
  const pipeline = new Pipeline(cfg(), store, outbox, { captureTile: async () => ({ lines: [], texts: [] }) });
  return { store, outbox, pipeline, dbPath };
}
function ev(store, headline, tier = 'high', extra = {}) {
  const now = new Date().toISOString();
  const id = store.insertEvent({
    createdAt: now, updatedAt: now, canonicalHeadline: headline,
    taxonomy: ['central-banks'], entities: [], regions: ['us'], status: 'active', sources: ['cna'],
    confirmationCount: 1, urgency: 'high', confidence: 0.8, relevance: 0.9, tier,
    scoreMeta: { cleanHeadline: true }, novelty: 'new', correctionOf: null, llmStatus: 'none', materialChanges: 0, lastSeenAt: now,
    ...extra,
  });
  return store.getEvent(id);
}

test('exact fuel-conservation OCR is not an energy supply-loss market alert', async () => {
  const clean = refineHeadlineText(FUEL);
  assert.equal(clean, "PMP Tran's govt shuts down for one day to conserve fuel", `got ${clean}`);
  const mm = compactMarketMap({ canonicalHeadline: clean, taxonomy: ['energy-supply'], scoreMeta: { cleanHeadline: true }, sources: ['abc-australia'], confirmationCount: 1 });
  assert.equal(mm.established, false);
  assert.match(mm.unknownReason, /demand-side|conservation|rationing|not proof of supply loss/i);
  const { pipeline, store } = stack('fuel');
  const r = await pipeline.ingest(0, 'abc-australia', FUEL, 85, false);
  if (r.eventId) {
    const e = store.getEvent(r.eventId);
    const eventMap = compactMarketMap(e);
    assert.equal(eventMap.established, false, 'event-level meaning must not be bullish supply loss');
  }
  store.close();
});

test('positive energy controls retain supply mechanisms while restoration is distinct', () => {
  const supply = compactMarketMap({ canonicalHeadline: 'Major refinery shutdown halts fuel output across region', taxonomy: ['energy-supply'], scoreMeta: { cleanHeadline: true }, sources: ['x'], confirmationCount: 1 });
  assert.equal(supply.established, true);
  assert.match(JSON.stringify(supply.exposures), /refined fuels/);
  const restore = compactMarketMap({ canonicalHeadline: 'Oil production resumes at major export terminal', taxonomy: ['energy-supply'], scoreMeta: { cleanHeadline: true }, sources: ['x'], confirmationCount: 1 });
  assert.equal(restore.established, true);
  assert.match(JSON.stringify(restore.exposures), /potentially bearish/);
});

test('exact Fed range is cleaned completely and never read as a four-point move', () => {
  const clean = refineHeadlineText(FED_RANGE);
  assert.equal(clean, 'US Fed hikes rates to between 4% and 4.25%, serious about reducing inflation');
  const rd = analyzeRateHeadline(clean);
  assert.equal(rd.isDecision, true);
  assert.equal(rd.action, 'hike');
  assert.deepEqual(rd.targetRange, { lower: 4, upper: 4.25, midpoint: 4.125 });
  assert.equal(parseRateTargetRange(clean).upper, 4.25);
  assert.equal(parseHeadlineRateMagnitude(clean), null, 'target levels are not move magnitudes');
});

test('fused Woolworths/Fed exact fragment is malformed and cannot create a Fed decision', async () => {
  assert.equal(refineHeadlineText(FUSED), null);
  const rd = analyzeRateHeadline(FUSED.toLowerCase());
  assert.equal(rd.isDecision, false);
  assert.equal(rd.mixedStory, true);
  assert.ok(rd.incomplete || rd.malformedReason, 'incomplete action/value or malformed boundary');
  const { pipeline, store } = stack('fused');
  const r = await pipeline.ingest(0, 'cna', FUSED, 90, false, [{ x0: 0, y0: 100, x1: 1000, y1: 140, text: FUSED }]);
  assert.equal(r.disposition, 'malformed-headline', `got ${r.disposition}`);
  assert.equal(store.counts().events, 0);
  store.close();
});

test('commentary/previews are not decisions and do not merge with the actual decision', () => {
  const trump = analyzeRateHeadline('TRUMP ACCUSES FED OF TRYING TO KILL US ECONOMY WITH RATE HIKE MORNING');
  assert.equal(trump.kind, 'commentary');
  assert.equal(trump.isDecision, false);
  const preview = analyzeRateHeadline('INFLATION REPORT DUE TODAY AFTER FED RAISES INTEREST RATES');
  assert.equal(preview.kind, 'preview');
  assert.equal(preview.isDecision, false);
  const actual = analyzeRateHeadline('US Fed hikes rates to between 4% and 4.25%, serious about reducing inflation');
  assert.equal(actual.isDecision, true);
  assert.equal(identitiesCompatible(
    buildEventIdentity({ canonicalHeadline: 'TRUMP ACCUSES FED OF TRYING TO KILL US ECONOMY WITH RATE HIKE', taxonomy: ['central-banks'] }),
    buildEventIdentity({ canonicalHeadline: 'US Fed hikes rates to between 4% and 4.25%, serious about reducing inflation', taxonomy: ['central-banks'] })
  ), false);
});

test('diagnostic TEST messages never become owner-visible news', async () => {
  const { pipeline, store } = stack('diagnostic');
  const msg = 'THIS IS A TEST.. DO NOT TAKE ANY ACTION.. ONLY A TEST. BLJNS3 BOE COMING UP MIDDAY TODAY: EXPECTED TO CUT INTEREST RATES';
  const r = await pipeline.ingest(0, 'sky-news', msg, 99, false);
  assert.equal(r.disposition, 'malformed-headline');
  assert.equal(store.counts().events, 0);
  store.close();
});

test('Schwab/FOMC OCR variants share one durable identity across restart; one alert only', () => {
  const { store, outbox } = stack('identity');
  const a = ev(store, SCHWAB_A);
  const first = outbox.enqueue('alert', 'high', a.id, outbox.composeAlert(a));
  assert.equal(first.disposition, 'immediate');
  assert.ok(first.id);
  // Simulate process restart with a new outbox object over the same durable store.
  const outbox2 = new Outbox(cfg(), store, { hasWebhook: () => false }, () => {});
  const b = ev(store, refineHeadlineText(SCHWAB_B) || SCHWAB_B);
  assert.equal(identitiesCompatible(a.eventIdentity, b.eventIdentity), true, `${a.eventIdentityKey} vs ${b.eventIdentityKey}`);
  const second = outbox2.enqueue('alert', 'high', b.id, outbox2.composeAlert(b));
  assert.equal(second.disposition, 'duplicate-identity-suppressed');
  assert.equal(store.identityDeliveryCount(), 1);
  store.close();
});

test('same decision appears once inside digest and unchanged decision is not redigested', () => {
  const { store, outbox } = stack('digest');
  const a = ev(store, SCHWAB_A, 'medium');
  const b = ev(store, 'FOMC UNANIMOUSLY RAISES RATES 25BPS', 'medium');
  const first = outbox.composeDigestDetailed([a, b]);
  assert.equal(first.identities.length, 1, 'semantic grouping inside the same digest');
  assert.equal((first.content.match(/FOMC UNANIMOUSLY/gi) || []).length, 1);
  outbox.enqueue('digest', 'medium', null, first.content, new Date(), first.identities);
  const second = outbox.composeDigestDetailed([a, b]);
  assert.equal(second.identities.length, 0, 'unchanged decision suppressed in a later digest');
  assert.match(second.content, /No qualifying events/);
  store.close();
});

test('different action or actual figures are never deduplicated as the same occurrence', () => {
  const now = new Date().toISOString();
  const hike25 = buildEventIdentity({ canonicalHeadline: SCHWAB_A, taxonomy: ['central-banks'], createdAt: now });
  const cut25 = buildEventIdentity({ canonicalHeadline: 'FOMC UNANIMOUSLY CUTS RATES 25BPS', taxonomy: ['central-banks'], createdAt: now });
  const hike50 = buildEventIdentity({ canonicalHeadline: 'FOMC UNANIMOUSLY RAISES RATES 50BPS', taxonomy: ['central-banks'], createdAt: now });
  assert.equal(identitiesCompatible(hike25, cut25), false);
  assert.equal(identitiesCompatible(hike25, hike50), false);
  assert.notEqual(materialEvidenceVersion(hike25), materialEvidenceVersion(hike50));
});

test('gold after Fed is suppressed without corroboration; corroborated report explains opportunity cost honestly', () => {
  const base = { canonicalHeadline: 'Gold falls after Fed raises interest rates', taxonomy: ['central-banks'], createdAt: '2026-12-10T15:10:00.000Z', scoreMeta: { cleanHeadline: true }, sources: ['cna'], confirmationCount: 1 };
  const uncorroborated = compactMarketMap(base);
  assert.equal(uncorroborated.established, false);
  assert.match(uncorroborated.unknownReason, /same-date corroborating evidence|no live quote/i);
  const corroborated = compactMarketMap({ ...base, scoreMeta: { cleanHeadline: true, research: { status: 'related-authority-report', source: 'fed', sourceName: 'Federal Reserve', url: 'https://www.federalreserve.gov/x.htm', checkedHeadline: base.canonicalHeadline, checkedAt: '2026-12-10T16:05:00.000Z', publishedAt: '2026-12-10T16:00:00.000Z', sameDate: true, claimSupport: { assetDirection: true, actorAction: true } } } });
  assert.equal(corroborated.established, true);
  assert.match(corroborated.causal, /pays no interest|opportunity cost/i);
  assert.match(corroborated.causal, /stronger dollar/i);
  assert.match(corroborated.exposures[0].why, /not a live quote/i);
  assert.equal(corroborated.exposures[0].direction, 'potentially bearish');
});

test('full-day duplicate replay: one alert, no repeated digests, one labeled morning recap after restart', async () => {
  const { store } = stack('fullday');
  let outbox = new Outbox(cfg(), store, { hasWebhook: () => false }, () => {});
  const day = '2026-12-10';
  const makeFed = (idTime, headline) => {
    const now = `${day}T${idTime}.000Z`;
    const id = store.insertEvent({
      createdAt: now, updatedAt: now, canonicalHeadline: headline,
      taxonomy: ['central-banks'], entities: [], regions: ['us'], status: 'active', sources: ['schwab'],
      confirmationCount: 1, urgency: 'high', confidence: 0.8, relevance: 0.9, tier: 'high',
      scoreMeta: { cleanHeadline: true }, novelty: 'new', correctionOf: null, llmStatus: 'none', materialChanges: 0, lastSeenAt: now,
    });
    return store.getEvent(id);
  };
  const first = makeFed('15:59:00', SCHWAB_A);
  const content = outbox.composeAlert(first);
  assert.ok(content, 'first decision composes');
  assert.equal(outbox.enqueue('alert', 'high', first.id, content, new Date(first.createdAt)).disposition, 'immediate');
  const spooled = await outbox.process();
  assert.equal(spooled.length, 1, 'actual durable outbox row processed once');
  assert.equal(spooled[0].action, 'spooled', 'dry-run spool, never Discord');
  const repeats = [
    makeFed('18:59:00', 'FOMC UNANIMOUSLY RAISES RATES 25BPS'),
    makeFed('21:59:00', 'FOMC UNANIMOUSLY RAISES RATES 25BPS MORNING'),
    makeFed('23:59:00', 'SCHWAB: FOMC UNANIMOUSLY RAISES RATES 25BPS 4 2'),
  ];
  for (const r of repeats) {
    assert.equal(outbox.enqueue('alert', 'high', r.id, outbox.composeAlert(r), new Date(r.createdAt)).disposition, 'duplicate-identity-suppressed');
  }
  // Simulate restart before the overnight and morning windows.
  outbox = new Outbox(cfg(), store, { hasWebhook: () => false }, () => {});
  for (const hour of ['18:59:00', '21:59:00', '23:59:00']) {
    const digestEvents = repeats.filter((e) => e.lastSeenAt <= `${day}T${hour}`);
    const detail = outbox.composeDigestDetailed(digestEvents);
    assert.equal(detail.identities.length, 0, `no unchanged 3h digest recap at ${hour}`);
    assert.match(detail.content, /No qualifying events/);
  }
  const briefing = outbox.composeBriefingDetailed(repeats, 'events observed in the last 24h');
  assert.equal(briefing.identities.length, 1, 'the decision is grouped once in the morning briefing');
  assert.match(briefing.content, /earlier news — /, 'recap explicitly labeled as earlier news');
  assert.equal((briefing.content.match(/FOMC UNANIMOUSLY/gi) || []).length, 1, 'at most one recap per briefing');
  assert.equal(store.identityDeliveryCount(), 1, 'one durable alert identity');
  store.close();
});

test('overnight same-facts are compatible, but occurrences days apart are not merged', () => {
  const a = buildEventIdentity({ canonicalHeadline: SCHWAB_A, taxonomy: ['central-banks'], createdAt: '2026-12-10T15:59:00.000Z' });
  const overnight = buildEventIdentity({ canonicalHeadline: 'FOMC UNANIMOUSLY RAISES RATES 25BPS', taxonomy: ['central-banks'], createdAt: '2026-12-11T00:59:00.000Z' });
  const daysLater = buildEventIdentity({ canonicalHeadline: 'FOMC UNANIMOUSLY RAISES RATES 25BPS', taxonomy: ['central-banks'], createdAt: '2026-12-14T15:59:00.000Z' });
  assert.equal(identitiesCompatible(a, overnight), true);
  assert.equal(identitiesCompatible(a, daysLater), false);
});

test('independent identity probes: missing magnitudes stay missing; facilities and gold direction stay distinct', () => {
  const at1 = '2026-12-10T15:00:00.000Z', at2 = '2026-12-10T22:00:00.000Z';
  const make = (h, tags = ['central-banks'], at = at1) => buildEventIdentity({ canonicalHeadline: h, taxonomy: tags, createdAt: at });
  assert.equal(identitiesCompatible(make('US Fed hikes rates to between 4% and 4.25%'), make('FOMC UNANIMOUSLY RAISES RATES 25BPS', ['central-banks'], at2)), true);
  assert.equal(identitiesCompatible(make('Fed raises rates'), make('FOMC UNANIMOUSLY RAISES RATES 25BPS', ['central-banks'], at2)), true);
  assert.equal(identitiesCompatible(make('Major refinery in Texas shuts down fuel output', ['energy-supply']), make('Major refinery in Singapore shuts down fuel output', ['energy-supply'], at2)), false);
  assert.equal(identitiesCompatible(make('Gold falls after Fed raises rates'), make('Gold rises after Fed raises rates', ['central-banks'], at2)), false);
});

test('digest-first durable identity suppresses later unchanged first alert after real store reopen', () => {
  const st = stack('digest-first');
  const a = ev(st.store, SCHWAB_A, 'medium');
  let outbox = new Outbox(cfg(), st.store, { hasWebhook: () => false }, () => {});
  const detail = outbox.composeDigestDetailed([a]);
  assert.equal(outbox.enqueue('digest', 'medium', null, detail.content, new Date(), detail.identities).disposition, 'immediate');
  st.store.close();
  const reopened = new Store(st.dbPath);
  const outbox2 = new Outbox(cfg(), reopened, { hasWebhook: () => false }, () => {});
  assert.equal(outbox2.enqueue('alert', 'high', a.id, outbox2.composeAlert(a)).disposition, 'duplicate-identity-suppressed');
  assert.equal(reopened.identityDeliveryCount(), 1);
  reopened.close();
});
test('same-date gold corroboration without explicit asset/direction claim remains suppressed', () => {
  const base = { canonicalHeadline: 'Gold falls after Fed raises interest rates', taxonomy: ['central-banks'], createdAt: '2026-12-10T15:10:00.000Z', scoreMeta: { cleanHeadline: true, research: { status: 'related-authority-report', publishedAt: '2026-12-10T16:00:00.000Z', sameDate: true } }, sources: ['cna'], confirmationCount: 1 };
  assert.equal(compactMarketMap(base).established, false);
});

test('migration backfills only directly attributable legacy alert/digest deliveries idempotently', () => {
  const st = stack('legacy-backfill');
  const a = ev(st.store, SCHWAB_A, 'high');
  const now = new Date().toISOString();
  st.store.insertOutbox({ createdAt: now, kind: 'alert', tier: 'high', eventId: a.id, payload: { content: 'legacy alert' }, status: 'spooled' });
  const content = `**Headline:** ${SCHWAB_A} (cna, reported, unverified)`;
  st.store.insertOutbox({ createdAt: now, kind: 'digest', tier: 'medium', eventId: null, payload: { content }, status: 'spooled' });
  st.store.close();
  const reopened = new Store(st.dbPath);
  assert.ok(reopened.identityDeliveryCount() >= 2, 'direct event id and exact digest headline backfilled');
  const n = reopened.identityDeliveryCount();
  reopened.close();
  const again = new Store(st.dbPath);
  assert.equal(again.identityDeliveryCount(), n, 'idempotent reopen');
  const outbox = new Outbox(cfg(), again, { hasWebhook: () => false }, () => {});
  assert.equal(outbox.enqueue('alert', 'high', a.id, outbox.composeAlert(a)).disposition, 'duplicate-identity-suppressed');
  again.close();
});
