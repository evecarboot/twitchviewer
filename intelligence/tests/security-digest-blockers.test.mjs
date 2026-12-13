// Exact owner real-digest regression fixtures. Synthetic text only — these are
// parser/pipeline fixtures, not verified news claims. No live DB/network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'security-digest-'));
const { compactMarketMap } = await import('../src/explain.mjs');
const { parseSecurityIncidentHeadline, securityThreatClaimSupport, SECURITY_THREAT_EVIDENCE_VERSION } = await import('../src/security-evidence.mjs');
const { buildEventIdentity, identitiesCompatible } = await import('../src/event-identity.mjs');
const { Store } = await import('../src/store.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { Service } = await import('../src/service.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { researchEventVerification } = await import('../src/research.mjs');

const OWNER_NEGATIVES = [
  'YEMEN-SAUDI ARABIA = Death toll from strike on Houthi-run prison climbs to 57 wl',
  '0%: 12 BELING re than 50 kiled = airstrike on prison in Saada, north Yemen Belgian gov',
  'Th) BENG oup says more than 50 killed in airstrike on prison in Ssada, north Yemen',
  'YEMEN-SAUDI ARABIA » Yemen authorities say four killed in Houthi attack on Aden coast guards =',
];
const HORMUZ = 'STRAIT OF HORMUZ = Tanker struck by unknown projectile near Strait of Hormuz, UKMTO says =';
const CLEAN_HORMUZ = 'Tanker struck by unknown projectile near Strait of Hormuz UKMTO says';
function baseEv(h, research = null) {
  const now = new Date().toISOString();
  return { canonicalHeadline: h, taxonomy: ['geopolitical-sanctions', 'shipping'], entities: [], regions: [], status: 'active', sources: ['fixture'], confirmationCount: 1, urgency: 'high', confidence: .8, relevance: .8, tier: 'high', scoreMeta: { cleanHeadline: true, ...(research ? { research } : {}) }, createdAt: now, lastSeenAt: now };
}
function genericProof(h) {
  const now = new Date().toISOString();
  return { status: 'related-authority-report', source: 'legacy-generic', url: 'https://www.bbc.co.uk/news/legacy-generic', publishedAt: now, checkedAt: now, checkedHeadline: h, occurrenceDate: now.slice(0, 10), claimSupport: { actorAction: true, occurrenceDate: now.slice(0, 10) } };
}
function insertLegacy(store, h, research = null) {
  const now = new Date().toISOString();
  const id = store.insertEvent({ createdAt: now, updatedAt: now, canonicalHeadline: h, taxonomy: ['geopolitical-sanctions', 'shipping'], entities: [], regions: [], status: 'active', sources: ['legacy'], confirmationCount: 1, urgency: 'high', confidence: .8, relevance: .8, tier: 'high', scoreMeta: { cleanHeadline: true }, novelty: 'new', correctionOf: null, llmStatus: 'none', materialChanges: 0, lastSeenAt: now });
  if (research) {
    const ev = store.getEvent(id);
    store.updateEvent(id, { scoreMeta: { ...ev.scoreMeta, research: { ...research, evidenceVersion: ev.evidenceVersion } } });
  }
  return store.getEvent(id);
}
test('exact owner prison casualty and Aden fixtures never create unsupported market exposure even with legacy generic proofs', () => {
  const root = process.env.INTEL_DATA_ROOT;
  const cfg = structuredClone(DEFAULT_CONFIG); cfg.llm.enabled = false;
  const store = new Store(path.join(root, 'legacy-security.sqlite'));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const events = OWNER_NEGATIVES.map((h) => insertLegacy(store, h, genericProof(h)));
  for (const ev of events) {
    const mm = compactMarketMap(ev);
    assert.equal(mm.established, false, ev.canonicalHeadline + ' => ' + JSON.stringify(mm));
    assert.equal(mm.exposures.length, 0);
    const alert = outbox.composeAlert(ev);
    if (alert) {
      assert.match(alert, /none established|unknown/);
      assert.doesNotMatch(alert, /crude oil|Gulf-region equities|potentially bullish|potentially bearish/i);
    }
  }
  for (const detail of [outbox.composeDigestDetailed(events), outbox.composeBriefingDetailed(events, 'real digest regression')]) {
    assert.equal(detail.identities.length, 0);
    assert.match(detail.content, /No qualifying events/);
    assert.doesNotMatch(detail.content, /crude oil|Gulf-region equities|potentially bullish|potentially bearish/i);
  }
  const refineryEv = { ...baseEv('Major refinery shutdown halts fuel output'), taxonomy: ['energy-supply'] };
  const mixedBriefing = outbox.composeBriefingDetailed([events[0], refineryEv], 'mixed morning briefing');
  assert.match(mixedBriefing.content, /refinery/i);
  assert.doesNotMatch(mixedBriefing.content, /prison|death toll|Houthi-run/i, 'repeated prison incident is omitted rather than resurfacing in a mixed briefing');
  store.close();
});
test('persisted old typed positive security proofs without current semantics stay suppressed everywhere', () => {
  const root = process.env.INTEL_DATA_ROOT;
  const cfg = structuredClone(DEFAULT_CONFIG); cfg.llm.enabled = false;
  const store = new Store(path.join(root, 'legacy-typed-security.sqlite'));
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const now = new Date().toISOString();
  const research = {
    ...genericProof(HORMUZ),
    status: 'corroborated-by-broadcaster',
    checkedAt: now,
    publishedAt: now,
    claimSupport: {
      actorAction: true,
      securityThreat: {
        supportedActual: true,
        targetOk: true,
        placeOk: true,
        attackOk: true,
        contradictory: false,
        dateConsistency: true,
        targetKey: 'tanker',
        locationKey: 'strait-of-hormuz',
      },
    },
  };
  const ev = insertLegacy(store, HORMUZ, research);
  const mm = compactMarketMap(ev);
  assert.equal(mm.established, false);
  assert.equal(mm.exposures.length, 0);
  const alert = outbox.composeAlert(ev);
  if (alert) assert.doesNotMatch(alert, /crude oil|Brent\/WTI oil ↑|potentially bullish/i);
  for (const detail of [outbox.composeDigestDetailed([ev]), outbox.composeBriefingDetailed([ev], 'legacy typed proof')]) {
    assert.equal(detail.identities.length, 0);
    assert.doesNotMatch(detail.content, /crude oil|Brent\/WTI oil ↑|potentially bullish/i);
  }
  store.close();
});
test('security parser distinguishes local incidents from energy transport threat evidence', () => {
  for (const h of OWNER_NEGATIVES.concat(['Houthi projectile fired toward Riyadh Saudi Arabia', 'Houthi projectile hits Riyadh skyscraper injuring at least 13', 'Houthi missile strikes oil refinery'])) {
    assert.equal(parseSecurityIncidentHeadline(h).isEnergyTransportThreat, false, h);
    assert.equal(compactMarketMap(baseEv(h)).established, false, h);
  }
  const positive = parseSecurityIncidentHeadline(HORMUZ);
  assert.equal(positive.isEnergyTransportThreat, true);
  assert.equal(positive.targetKey, 'tanker');
  assert.equal(positive.locationKey, 'strait-of-hormuz');
  assert.equal(positive.disruptionEstablished, undefined, 'parser does not manufacture disruption state');
  const uncorroborated = compactMarketMap(baseEv(HORMUZ, genericProof(HORMUZ)));
  assert.equal(uncorroborated.established, false, 'generic or absent proof cannot establish the typed lane');
  assert.match(uncorroborated.unknownReason, /same-event corroboration/);
  const now = new Date().toISOString();
  const legacyTyped = {
    ...genericProof(HORMUZ),
    status: 'corroborated-by-broadcaster',
    claimSupport: {
      actorAction: true,
      securityThreat: {
        supportedActual: true,
        targetOk: true,
        placeOk: true,
        attackOk: true,
        contradictory: false,
        dateConsistency: true,
        targetKey: 'tanker',
        locationKey: 'strait-of-hormuz',
      },
    },
    checkedAt: now,
    publishedAt: now,
  };
  assert.equal(compactMarketMap(baseEv(HORMUZ, legacyTyped)).established, false, 'old typed proofs without current affirmative-clause semantics cannot bypass binding');
  for (const generic of ['Ship struck by projectile near Strait of Hormuz', 'Vessel struck by projectile near Strait of Hormuz', 'Pipeline struck in Saudi Arabia']) {
    assert.equal(parseSecurityIncidentHeadline(generic).isEnergyTransportThreat, false, generic);
  }
  assert.equal(parseSecurityIncidentHeadline('Oil ship struck by projectile near Strait of Hormuz').isEnergyTransportThreat, true);
  assert.equal(parseSecurityIncidentHeadline('Oil pipeline struck in Saudi Arabia').isEnergyTransportThreat, true);
});
test('typed security claim support requires same target place action and current date', () => {
  const now = new Date().toISOString();
  const good = securityThreatClaimSupport(CLEAN_HORMUZ, 'A tanker was struck by a projectile near the Strait of Hormuz, UKMTO said.', now, now);
  assert.equal(good.supportedActual, true);
  assert.equal(good.disruptionEstablished, false);
  assert.equal(good.supplyLossEstablished, false);
  for (const article of [
    'A vessel was reported near the Strait of Hormuz without any attack.',
    'A tanker was struck elsewhere in the Indian Ocean.',
    'A container terminal was struck by a projectile near the Strait of Hormuz.',
    'A tanker was reported near the Strait of Hormuz for routine maintenance. ' + 'Additional unrelated regional context. '.repeat(5) + 'A projectile was tested elsewhere.',
    'A tanker near the Strait of Hormuz could be struck by a projectile tomorrow.',
    'A tanker near the Strait of Hormuz was not struck by a projectile.',
    'A tanker near the Strait of Hormuz was inspected. A missile struck a prison in Yemen.',
    'A tanker near the Strait of Hormuz was struck by a projectile last year.',
    'A tanker near the Strait of Hormuz was inspected after reports that a projectile struck a vessel.',
    'A tanker near the Strait of Hormuz when a projectile struck a prison.',
  ]) assert.notEqual(securityThreatClaimSupport(CLEAN_HORMUZ, article, now, now).supportedActual, true, article);
  assert.equal(securityThreatClaimSupport(CLEAN_HORMUZ, 'A tanker near the Strait of Hormuz could be struck by a projectile tomorrow.', now, now).supportReason, 'modal-or-future-not-actual');
  assert.equal(securityThreatClaimSupport(CLEAN_HORMUZ, 'A tanker near the Strait of Hormuz was not struck by a projectile.', now, now).contradictory, true);
  assert.equal(securityThreatClaimSupport(CLEAN_HORMUZ, 'A tanker near the Strait of Hormuz was struck by a projectile last year.', now, now).supportReason, 'retrospective-not-current-occurrence');
  const mixed = securityThreatClaimSupport(CLEAN_HORMUZ, 'A tanker was struck by a projectile near the Strait of Hormuz. Separately, officials denied reports of a drone attack in Yemen.', now, now);
  assert.equal(mixed.supportedActual, true, 'an unrelated denial does not negate a valid affirmative same-event clause');
  const relatedDenial = securityThreatClaimSupport(CLEAN_HORMUZ, 'A tanker was struck by a projectile near the Strait of Hormuz. Officials said no tanker attack was confirmed.', now, now);
  assert.equal(relatedDenial.supportedActual, false, 'a same-target denial makes mixed evidence fail closed');
  assert.equal(relatedDenial.contradictory, true);
  assert.equal(securityThreatClaimSupport(CLEAN_HORMUZ, 'A tanker was struck by a projectile near the Strait of Hormuz.', '2026-12-10T12:00:00Z', now).supportedActual, false);
  const refineryHeadline = 'Oil refinery struck in Saudi Arabia';
  assert.equal(securityThreatClaimSupport(refineryHeadline, 'An oil refinery was struck in Saudi Arabia.', now, now).supportedActual, true, 'exact energy-infrastructure grammar remains supported');
  assert.equal(securityThreatClaimSupport(refineryHeadline, 'An oil refinery was inspected in Saudi Arabia. A missile struck a prison in Yemen.', now, now).supportedActual, false);
});
test('casualty updates share durable occurrence identity while distinct local incidents do not', () => {
  const mk = (h, at = '2026-12-12T02:00:00Z') => buildEventIdentity({ canonicalHeadline: h, taxonomy: ['geopolitical-sanctions'], createdAt: at });
  const a = mk('Death toll from strike on Houthi-run prison climbs to 57');
  const b = mk('More than 50 killed in airstrike on prison in Saada north Yemen', '2026-12-12T03:00:00Z');
  const c = mk('Yemen authorities say four killed in Houthi attack on Aden coast guards', '2026-12-12T04:00:00Z');
  assert.equal(identitiesCompatible(a, b), true, 'OCR wording/toll update is the same occurrence');
  assert.equal(identitiesCompatible(a, c), false, 'coast guard incident is distinct');
});
function response(text) {
  const b = Buffer.from('<html><body>' + text + '</body></html>');
  return { ok: true, status: 200, body: { getReader() { let done = false; return { async read() { if (done) return { done: true }; done = true; return { done: false, value: new Uint8Array(b) }; }, async cancel() {} }; } } };
}
function feedCache(title, slug, now) {
  return { version: 1, sources: [{ id: 'bbc-business', kind: 'broadcaster', name: 'BBC News Business', ok: true, successAt: now, items: [{ source: 'bbc-business', title, publishedAt: now, url: 'https://www.bbc.co.uk/news/articles/' + slug }] }] };
}
function geometry(h) { return [{ text: h, confidence: 95, meanWordConf: 95, wordCount: h.split(/\s+/).length, bbox: { x0: 10, y0: 10, x1: 880, y1: 45 } }]; }
async function pipelineStack(label) {
  const root = process.env.INTEL_DATA_ROOT;
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.llm.enabled = false;
  cfg.publicSources = { enabled: true };
  cfg.research = { pendingDeadlineMs: 3000 };
  cfg.discord.dryRunSpoolDir = path.join(root, 'spool-' + label);
  const db = path.join(root, label + '-' + Math.random() + '.sqlite');
  const store = new Store(db);
  const outbox = new Outbox(cfg, store, { hasWebhook: () => false }, () => {});
  const pipeline = new Pipeline(cfg, store, null, outbox, () => {});
  return { cfg, store, outbox, pipeline, db, svc: { pipeline, store, outbox, _researchRunning: false, log: () => {}, researchCoverage: {} } };
}
test('mock pipeline requires same-event corroboration before Hormuz direction and then deduplicates cross-source reports', async () => {
  const a = await pipelineStack('hormuz-positive');
  const now = new Date().toISOString();
  const ing = await a.pipeline.ingest(0, 'sky-news', CLEAN_HORMUZ, 95, false, now, geometry(CLEAN_HORMUZ));
  assert.equal(ing.disposition, 'new-event');
  assert.equal(a.pipeline.pendingResearch.length, 1, 'typed threat waits for research');
  assert.equal(a.store.pendingOutbox(new Date().toISOString()).length, 0, 'no unverified directional alert');
  fs.writeFileSync(path.join(process.env.INTEL_DATA_ROOT, 'official-sources.json'), JSON.stringify(feedCache(CLEAN_HORMUZ, 'hormuz-positive-' + Date.now(), now)));
  const article = (CLEAN_HORMUZ + '. A tanker was struck by a projectile near the Strait of Hormuz, UKMTO said. ').repeat(8);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => response(article);
  try { await Service.prototype.runResearchPass.call(a.svc); } finally { globalThis.fetch = oldFetch; }
  const ev = a.store.getEvent(ing.eventId);
  assert.equal(ev.scoreMeta.research.status, 'corroborated-by-broadcaster');
  assert.equal(ev.scoreMeta.research.claimSupport.securityThreat.supportedActual, true);
  assert.equal(ev.scoreMeta.research.claimSupport.securityThreat.actualEventClause, true);
  assert.equal(ev.scoreMeta.research.claimSupport.securityThreat.evidenceSemanticsVersion, SECURITY_THREAT_EVIDENCE_VERSION);
  assert.equal(ev.scoreMeta.research.claimSupport.securityThreat.disruptionEstablished, false);
  assert.equal(ev.scoreMeta.research.claimSupport.securityThreat.supplyLossEstablished, false);
  const rows = a.store.pendingOutbox(new Date().toISOString());
  assert.equal(rows.length, 1, 'exactly one corroborated first alert');
  const content = rows[0].payload.content;
  assert.equal(content.split('\n').length, 4);
  assert.ok(content.length <= 450);
  assert.match(content, /Brent\/WTI oil ↑/);
  assert.match(content, /not proof of disruption or actual supply loss/);
  assert.doesNotMatch(content, /supply loss established|shipping disruption established/i);
  const variant = 'UKMTO says tanker struck by projectile in Strait of Hormuz';
  const ing2 = await a.pipeline.ingest(1, 'bbc-news', variant, 95, false, new Date().toISOString(), geometry(variant));
  assert.equal(ing2.eventId, ing.eventId, 'cross-source wording is the same typed occurrence');
  assert.equal(a.store.counts().events, 1);
  assert.equal(a.store.pendingOutbox(new Date().toISOString()).length, 1, 'no duplicate alert');
  a.store.close();
});
test('mock pipeline suppresses Hormuz alert when article misses same target and keeps non-market prison news as local deduplicated history', async () => {
  const a = await pipelineStack('hormuz-negative');
  const now = new Date().toISOString();
  const ing = await a.pipeline.ingest(0, 'sky-news', CLEAN_HORMUZ, 95, false, now, geometry(CLEAN_HORMUZ));
  assert.equal(a.pipeline.pendingResearch.length, 1);
  fs.writeFileSync(path.join(process.env.INTEL_DATA_ROOT, 'official-sources.json'), JSON.stringify(feedCache(CLEAN_HORMUZ, 'hormuz-negative-' + Date.now(), now)));
  const wrong = (CLEAN_HORMUZ + '. A container terminal was struck elsewhere; no tanker attack was confirmed. ').repeat(8);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => response(wrong);
  try { await Service.prototype.runResearchPass.call(a.svc); } finally { globalThis.fetch = oldFetch; }
  assert.equal(a.store.pendingOutbox(new Date().toISOString()).length, 0);
  const negativeResearch = a.store.getEvent(ing.eventId).scoreMeta.research;
  assert.notEqual(negativeResearch.status, 'corroborated-by-broadcaster');
  assert.equal(negativeResearch.failureReason, 'contradictory');
  assert.equal(a.store.researchTask(ing.eventId).terminal_reason, 'contradictory');
  a.store.close();

  const b = await pipelineStack('prison-history');
  const h1 = 'Death toll from strike on Houthi-run prison climbs to 57';
  const h2 = 'More than 50 killed in airstrike on prison in Saada north Yemen';
  const first = await b.pipeline.ingest(0, 'cgtn', h1, 95, false, now, geometry(h1));
  const second = await b.pipeline.ingest(0, 'bbc-news', h2, 95, false, now, geometry(h2));
  assert.equal(first.disposition, 'new-event');
  assert.equal(second.eventId, first.eventId, 'casualty update does not create a fresh occurrence');
  assert.equal(b.store.counts().events, 1, 'clean relevant non-market news remains local history');
  assert.equal(b.store.pendingOutbox(new Date().toISOString()).length, 0, 'no alert for unsupported exposure');
  b.store.close();
});
