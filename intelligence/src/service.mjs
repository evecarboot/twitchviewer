// The long-running sidecar service. Observation-only by design: captures the
// exact wall window, OCRs tile banners, feeds the event pipeline, maintains
// the outbox (dry-run spool unless delivery is explicitly enabled+configured).
//
// Governance: 10-15s capture cadence with adaptive backoff, hash/change gate,
// round-robin OCR budget, single OCR worker, low priority encouraged via
// scheduled-task settings, bounded queues, pause on resource pressure.
import fs from 'node:fs';
import { compactMarketMap } from './explain.mjs';
import {researchEventVerification} from "./research.mjs";
import {parseMarketMoveHeadline,parseIssuerPolicyHeadline} from "./market-evidence.mjs";
import {parseWeatherHeadline} from "./weather-evidence.mjs";
import {analyzeRateHeadline} from "./rate-evidence.mjs";
import {refreshPublicSources, publicSourceStatus, readSourceCache} from './public-sources.mjs';
import {refreshReleaseResults, readReleaseResults} from './calendar.mjs';
import {readConsensusInputs} from './consensus-inputs.mjs';
import {assessBroadcastEvent, expectationEvidenceText, looksLikeFomcRateDecision, looksLikeUsCpiRelease} from './release-surprise.mjs';
import { paths, ensureDirs } from './paths.mjs';
import { loadConfig } from './config.mjs';
import { utcNow, londonNow, msUntilLondonTime } from './clock.mjs';
import { Capture } from './capture.mjs';
import { OcrEngine } from './ocr.mjs';
import { Governor } from './governor.mjs';
import { Store } from './store.mjs';
import { Pipeline } from './pipeline.mjs';
import { LlmLayer } from './llm.mjs';
import { Outbox } from './outbox.mjs';
import { marketSessionCoverage } from './market-sessions.mjs';
import { Secrets } from './secrets.mjs';


function researchLaneOf(headline){
  if(parseWeatherHeadline(headline).isWeather)return'weather';
  const mv=parseMarketMoveHeadline(headline);
  if(mv.isMarketMove&&!mv.forecastOnly)return'market-move';
  if(parseIssuerPolicyHeadline(headline)?.isIssuerPolicy)return'issuer-policy';
  if(analyzeRateHeadline(headline).isDecision)return'central-bank';
  return'other';
}
function recordResearchCoverage(svc,headline,research,eventId=null){
  const lane=researchLaneOf(headline);let reason=research?.status==='related-authority-report'||research?.status==='corroborated-by-broadcaster'?'matched':(research?.failureReason||research?.status||'pipeline-error');
  const fp=String(eventId??headline);
  svc.researchCoverageSeen=svc.researchCoverageSeen||new Set();
  if(reason==='duplicate'){
    const dupSentinel=fp+'|duplicate-counted';
    if(svc.researchCoverageSeen.has(dupSentinel))return;
    svc.researchCoverageSeen.add(dupSentinel);
  } else if(reason!=='pending-timeout'&&svc.researchCoverageSeen.has(fp)){
    reason='duplicate';
    const dupSentinel=fp+'|duplicate-counted';
    if(svc.researchCoverageSeen.has(dupSentinel))return;
    svc.researchCoverageSeen.add(dupSentinel);
  } else {
    svc.researchCoverageSeen.add(fp);
  }
  svc.researchCoverage=svc.researchCoverage||{};svc.researchCoverage[lane]=svc.researchCoverage[lane]||{};svc.researchCoverage[lane][reason]=(svc.researchCoverage[lane][reason]||0)+1;
}

export class Service {
  constructor({ logToConsole = true } = {}) {
    ensureDirs();
    const { config, error } = loadConfig();
    this.cfg = config;
    this.configError = error;
    this.logLines = [];
    this.log = (msg) => {
      const line = `${utcNow()} ${msg}`;
      this.logLines.push(line);
      if (this.logLines.length > 200) this.logLines.shift();
      if (logToConsole) console.log(line);
    };
    this.store = new Store();
    this.capture = new Capture(this.cfg);
    this.ocr = new OcrEngine(this.cfg);
    this.governor = new Governor(this.cfg.governor);
    this.llm = new LlmLayer(this.cfg, this.log);
    this.secrets = new Secrets();
    this.outbox = new Outbox(this.cfg, this.store, this.secrets, this.log);
    this.pipeline = new Pipeline(this.cfg, this.store, this.llm, this.outbox, this.log);
    this.running = false;
    this.cycleCount = 0;
    this.lastCycleAt = null;
    this.lastCaptureOk = null;
    this.consecutiveFailures = 0;
    this.currentCadenceMs = this.cfg.capture.cadenceMs;
    this.digestTimer = null;
    this.briefingTimer = null;
    this.cycleTimer = null;
    this.startedAt = null;
    this.retentionCounter = 0;
    // Indirection keeps prototype-bound research-pass tests fully offline: only
    // the real service instance performs the bounded official-statement probe.
    this.releaseResultRefresher = refreshReleaseResults;
    this.researchCoverage = {};
    this.researchCoverageSeen = new Set();
  }

  status() {
    const govEval = this.governor.evaluate(process.memoryUsage().rss / 1048576);
    return {
      service: 'twitchviewer-intelligence',
      running: this.running,
      enabled: this.cfg.enabled,
      startedAt: this.startedAt,
      now: utcNow(),
      london: londonNow(),
      configError: this.configError,
      cycles: this.cycleCount,
      lastCycleAt: this.lastCycleAt,
      lastCaptureOk: this.lastCaptureOk,
      consecutiveFailures: this.consecutiveFailures,
      cadenceMs: this.currentCadenceMs,
      governor: govEval,
      ocr: this.ocr.stats,
      llm: { available: this.llm.available(), ...this.llm.stats },
      pipeline: this.pipeline.stats,
      outbox: { deliveryActive: this.outbox.deliveryActive(), ...this.outbox.stats },
      store: this.store.counts(),
      publicSources: this.cfg.publicSources?.enabled ? publicSourceStatus() : [],
      researchCoverage: this.researchCoverage || {},
      marketSessions: marketSessionCoverage(new Date()),
      llmMode: this.llm.available() ? 'small-model enhancement available (deterministic primary)' : 'deterministic-only (model disabled or unavailable)',
      deliveryMode: this.outbox.deliveryActive() ? 'LIVE DELIVERY ENABLED' : 'dry-run (spool only, no network)',
      recentLog: this.logLines.slice(-30),
    };
  }

  writeStatus() {
    try {
      const tmp = paths.status + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.status(), null, 2));
      fs.renameSync(tmp, paths.status);
    } catch {}
  }

  async start() {
    if (this.running) return;
    // singleton guard: lock file with pid; refuse to start if a live pid holds it
    if (!this.acquireLock()) {
      this.log('another service instance is already running (lock held) — exiting');
      process.exit(3);
    }
    this.running = true;
    this.startedAt = utcNow();
    this.log(`service starting; enabled=${this.cfg.enabled}; delivery=${this.outbox.deliveryActive() ? 'LIVE' : 'dry-run'}`);
    this.log(`llm available: ${this.llm.available()}`);
    this.scheduleDigest();
    this.scheduleBriefing();
    if(this.cfg.publicSources?.enabled){
      const refresh=()=>refreshPublicSources().then(()=>this.runResearchPass()).catch(()=>this.log('Official source refresh failed; cached items remain unverified'));
      void refresh();
      this.publicSourceTimer=setInterval(refresh,5*60*1000);
      // Independent of feed refresh, including refresh failures.
      this.pendingResearchTimer=setInterval(()=>{if(this.running && this.pipeline.pendingResearch.length)void this.runResearchPass();},15000);
      // verified release results: bounded official-statement probes for due releases
      const refreshResults=()=>refreshReleaseResults().catch(()=>this.log('Release result refresh failed; results remain unknown'));
      void refreshResults();
      this.releaseResultTimer=setInterval(refreshResults,15*60*1000);
      // restart recovery: events held for research when the service stopped
      // would otherwise never notify — re-queue them with an immediate deadline
      // so the very next pass delivers them (with research if it completes fast)
      const since = new Date(Date.now() - 30 * 60000).toISOString();
      for (const ev of this.pipeline.store.activeEvents(since)) {
        if (ev.scoreMeta?.pendingResearch && !ev.scoreMeta?.notifiedFirst) {
          this.pipeline.pendingResearch.push({ eventId: ev.id, kind: 'alert', enqueuedAt: Date.now(), deadlineAt: Date.now() });
        }
      }
    }
    this.loop();
  }

  // Resolve exact official release + pre-release consensus evidence for central
  // bank events before the first-notification lane drains. Strictly local typed
  // consensus input only; automatic provider collection remains disabled. Any
  // nonexact/stale match removes prior releaseSurprise metadata instead of
  // reusing it. This method never throws and never blocks the deadline drain.
  async refreshReleaseSurpriseEvidence(lane = []) {
    const cfg = this.cfg || this.pipeline?.cfg || {};
    if (cfg.economicCalendar?.releaseSurprise?.enabled === false) return;
    try {
      const laneEvents = [];
      for (const item of lane) {
        const ev = this.pipeline.store.getEvent(item.eventId);
        if (ev?.status === 'active') laneEvents.push(ev);
      }
      const needsOfficial = laneEvents.some((ev) => looksLikeFomcRateDecision(ev.canonicalHeadline)||looksLikeUsCpiRelease(ev.canonicalHeadline));
      if (needsOfficial && typeof this.releaseResultRefresher === 'function') {
        try { await this.releaseResultRefresher(); } catch { /* unknown remains honest */ }
      }
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const byId = new Map();
      for (const ev of laneEvents) byId.set(ev.id, ev);
      for (const ev of this.pipeline.store.activeEvents(since)) {
        if ((ev.taxonomy || []).includes('central-banks')||(ev.taxonomy||[]).includes('macro-releases')) byId.set(ev.id, ev);
      }
      if (!byId.size) return;
      const results = readReleaseResults();
      const ledger = readConsensusInputs();
      const consensusEntries = ledger.ledgerValid ? ledger.entries : [];
      const now = new Date();
      const maxPreReleaseAgeHours = cfg.economicCalendar?.consensus?.maxPreReleaseAgeHours || 72;
      const postReleaseMatchHours = cfg.economicCalendar?.releaseSurprise?.postReleaseMatchHours || 6;
      for (const ev of byId.values()) {
        const assessment = assessBroadcastEvent(ev, { results, consensusEntries, now, maxPreReleaseAgeHours, postReleaseMatchHours });
        const current = this.pipeline.store.getEvent(ev.id);
        if (!current || current.status !== 'active' || current.canonicalHeadline !== ev.canonicalHeadline) continue;
        const meta = { ...(current.scoreMeta || {}) };
        const before = JSON.stringify(meta.releaseSurprise || null);
        if (assessment.applicable) {
          meta.releaseSurprise = assessment;
          meta.expectationEvidence = expectationEvidenceText(assessment);
        } else {
          delete meta.releaseSurprise;
          if ((current.taxonomy || []).includes('central-banks')) meta.expectationEvidence = 'unknown — no exact verified release match';
        }
        const after = JSON.stringify(meta.releaseSurprise || null);
        if (before !== after || current.scoreMeta?.expectationEvidence !== meta.expectationEvidence) {
          this.pipeline.store.updateEvent(ev.id, { scoreMeta: meta });
        }
      }
    } catch { /* evidence failure must never delay or corrupt the alert lane */ }
  }

  // Bounded background research: verify recent high-value unverified events
  // against approved-source articles. Max 2 per pass, one at a time — never
  // blocks capture, never invents; unmatched/mismatch are recorded honestly.
  // Then drain the pending-research lane: events held for first-notification
  // verification are re-read fresh (race-safe), composed with whatever
  // verification state they reached, and sent — deadline guarantees delivery.
  async runResearchPass() {
    if (this._researchRunning) return;
    this._researchRunning = true;
    try {
      const cache = readSourceCache();
      const lane = this.pipeline.pendingResearch || [];
      await Service.prototype.refreshReleaseSurpriseEvidence.call(this, lane);
      // research fetches require the source cache — but the DEADLINE DRAIN below
      // must never depend on it (absence of cache must not delay notification)
      if (cache) {
      // prioritize lane events: research them first so verification can land
      // before the first notification (bounded: 2 fetches per pass total)
      let fetches = 0;
      for (const item of lane) {
        if (fetches >= 2) break;
        const ev = this.pipeline.store.getEvent(item.eventId);
        if (ev?.status === 'active' && ev.scoreMeta?.research) { recordResearchCoverage(this, ev.canonicalHeadline, {status:'duplicate',failureReason:'duplicate'}, ev.id); continue; }
        if (!ev || ev.status !== 'active') continue;
        try {
          const research = await researchEventVerification(ev.canonicalHeadline, cache, fetch, ev);
          research.checkedHeadline = ev.canonicalHeadline;
          recordResearchCoverage(this, ev.canonicalHeadline, research, ev.id);
          fetches++;
          const current = this.pipeline.store.getEvent(item.eventId);
          if (!current || current.status !== 'active' || current.canonicalHeadline !== ev.canonicalHeadline) continue;
          this.pipeline.store.updateEvent(item.eventId, { scoreMeta: { ...(current.scoreMeta || {}), research } });
        } catch { /* individual verification failure must never crash the pass */ }
      }
      // non-lane backlog: recent unverified high/critical events plus typed
      // medium market/policy reports for later digest/briefing revalidation
      const since = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
      const candidates = this.pipeline.store.activeEvents(since)
        .filter((ev) => ((ev.tier === 'high' || ev.tier === 'critical') || (ev.tier === 'medium' && researchLaneOf(ev.canonicalHeadline) !== 'other')) && !ev.scoreMeta?.research && ev.scoreMeta?.cleanHeadline === true)
        .slice(0, Math.max(0, 2 - fetches));
      for (const ev of candidates) {
        try {
          const research = await researchEventVerification(ev.canonicalHeadline, cache, fetch, ev);
          research.checkedHeadline = ev.canonicalHeadline;
          recordResearchCoverage(this, ev.canonicalHeadline, research, ev.id);
          const current = this.pipeline.store.getEvent(ev.id);
          if (!current || current.status !== "active" || current.canonicalHeadline !== ev.canonicalHeadline) continue;
          const scoreMeta = {...(current.scoreMeta || {}), research};
          this.pipeline.store.updateEvent(ev.id, {scoreMeta});
          if (research.status === 'related-authority-report' || research.status === 'corroborated-by-broadcaster') {
            this.log(`research: ${ev.canonicalHeadline?.slice(0, 60)} -> ${research.status} (${research.source})`);
          }
        } catch { /* individual verification failure must never crash the pass */ }
      }
      }
      // drain the lane: deadline fail-safe, research-complete, or exact verified
      // release evidence (actual known even if consensus is missing) -> notify now.
      // Independent of cache/feed state. Before sending, re-validate the FRESH
      // event: still active, still high/critical, still clean, still actionable
      // (compactMarketMap) — a headline change to non-actionable content drops
      // the item without any notification. Stale research (verified against a
      // different headline) is stripped. Durable outbox evidence blocks replay.
      const now = Date.now();
      const remaining = [];
      for (const item of lane) {
        const ev = this.pipeline.store.getEvent(item.eventId);
        if (!ev || ev.status !== 'active' || ev.scoreMeta?.notifiedFirst) continue;
        if (this.pipeline.store.hasOutboxFor(item.eventId, item.kind)) {
          this.pipeline.store.updateEvent(item.eventId, { scoreMeta: { ...(ev.scoreMeta || {}), pendingResearch: false } });
          continue; // durable evidence of prior queue — never replay
        }
        const rs = ev.scoreMeta?.releaseSurprise;
        const releaseEvidenceReady = rs?.applicable === true && rs.exactIdentity === true && rs.officialActual === true;
        const ready = ev.scoreMeta?.research || releaseEvidenceReady || now >= item.deadlineAt;
        if(!ev.scoreMeta?.research && !releaseEvidenceReady && now >= item.deadlineAt) recordResearchCoverage(this, ev.canonicalHeadline, {status:'pending-timeout',failureReason:'pending-timeout'}, ev.id);
        if (!ready) { remaining.push(item); continue; }
        // re-validate actionable/tier/clean state at send time, not hold time
        const actionable = (ev.tier === 'high' || ev.tier === 'critical')
          && ev.scoreMeta?.cleanHeadline === true
          && compactMarketMap(ev).established;
        if (!actionable) {
          this.pipeline.store.updateEvent(item.eventId, { scoreMeta: { ...(ev.scoreMeta || {}), pendingResearch: false } });
          this.log(`pending-research dropped (no longer actionable): ${ev.canonicalHeadline?.slice(0, 60)}`);
          continue;
        }
        // strip stale research verified against a different headline
        const meta = { ...(ev.scoreMeta || {}), pendingResearch: false };
        if (meta.research?.checkedHeadline && meta.research.checkedHeadline !== ev.canonicalHeadline) delete meta.research;
        const fresh = {...ev,scoreMeta:meta};
        const content = this.outbox.composeAlert(fresh);
        if (content != null) {
          const queued = this.outbox.enqueue(item.kind, fresh.tier, fresh.id, content);
          // notifiedFirst strictly AFTER the enqueue actually succeeds
          if (queued?.id != null) {
            this.pipeline.store.updateEvent(ev.id, { scoreMeta: { ...meta, notifiedFirst: true } });
            this.log(`pending-research notification: ${fresh.canonicalHeadline?.slice(0, 60)} (${fresh.scoreMeta?.research?.status || 'unverified-deadline'})`);
          } else {
            remaining.push(item); // keep the persisted pending flag until a durable queue entry exists
          }
        } else {
          this.pipeline.store.updateEvent(ev.id, {scoreMeta:meta});
        }
      }
      this.pipeline.pendingResearch = remaining;
    } catch (e) {
      this.log(`research pass failed; events remain unverified (${String(e?.message || e).slice(0, 120)})`);
    } finally {
      this._researchRunning = false;
    }
  }

  acquireLock() {
    try {
      if (fs.existsSync(paths.lock)) {
        const prev = JSON.parse(fs.readFileSync(paths.lock, 'utf8'));
        if (prev.pid && processAlive(prev.pid)) {
          return false;
        }
      }
    } catch {}
    fs.writeFileSync(paths.lock, JSON.stringify({ pid: process.pid, at: utcNow() }));
    return true;
  }

  releaseLock() {
    try { fs.unlinkSync(paths.lock); } catch {}
  }

  scheduleDigest() {
    const interval = this.cfg.discord.digestIntervalMs;
    this.digestTimer = setInterval(() => this.flushDigest(), interval);
  }

  scheduleBriefing() {
    if (!this.cfg.discord.briefingEnabled) return;
    const ms = msUntilLondonTime(this.cfg.discord.briefingHourLondon, 0);
    this.log(`next 05:00 Europe/London briefing in ${(ms / 3600000).toFixed(2)}h`);
    this.briefingTimer = setTimeout(() => {
      this.emitBriefing();
      // Recalculate the next London-local 05:00 after every run (DST safe).
      this.scheduleBriefing();
    }, ms);
  }

  emitBriefing() {
    try {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const events = this.store.recentEvents(since, 100).filter((e) => e.tier !== 'low');
      const detail = this.outbox.composeBriefingDetailed(events, 'events observed in the last 24h');
      this.outbox.enqueue('briefing', 'high', null, detail.content, new Date(), detail.identities);
      this.log(`briefing queued (${detail.identities.length} qualifying event identities from ${events.length} events)`);
    } catch (err) {
      this.log(`briefing error: ${err.message}`);
    }
  }

  flushDigest() {
    try {
      // digest covers medium-tier events updated since the PREVIOUS digest —
      // a kv checkpoint prevents re-digesting the same events every interval
      const lastCheckpoint = this.store.kvGet('digestCheckpoint') || new Date(0).toISOString();
      const events = this.store.recentEvents(lastCheckpoint, 50).filter((e) => e.tier === 'medium');
      this.store.kvSet('digestCheckpoint', utcNow());
      if (!events.length) return;
      const detail = this.outbox.composeDigestDetailed(events);
      // An all-duplicate window must not become an empty/spam digest merely
      // because stale medium rows still fall inside the checkpoint window.
      if (!detail.identities.length) return;
      const queued = this.outbox.enqueue('digest', 'medium', null, detail.content, new Date(), detail.identities);
      this.log(`digest queued id=${queued.id} (${detail.identities.length} event identities from ${events.length} medium items)`);
    } catch (err) {
      this.log(`digest error: ${err.message}`);
    }
  }

  async loop() {
    if (!this.running) return;
    const tick = async () => {
      if (!this.running) return;
      try {
        await this.cycle();
      } catch (err) {
        this.log(`cycle error: ${err.message}`);
      }
      this.writeStatus();
      this.cycleTimer = setTimeout(tick, this.currentCadenceMs);
    };
    tick();
  }

  async cycle() {
    // 1. master switch
    if (!this.cfg.enabled) {
      this.lastCaptureOk = 'disabled';
      return;
    }

    // 2. resource governance
    const gov = this.governor.evaluate(process.memoryUsage().rss / 1048576);
    if (gov.paused) {
      this.lastCaptureOk = 'governor-paused';
      if (this.cycleCount % 10 === 0) this.log(`governor paused: ${gov.reasons.join('; ')}`);
      return;
    }

    this.cycleCount++;
    this.lastCycleAt = utcNow();

    // 3. capture (fail-closed)
    const cap = await this.capture.captureCycle();
    if (!cap.ok) {
      this.consecutiveFailures++;
      this.lastCaptureOk = cap.reason;
      // adaptive backoff on persistent failure — capture uncertainty must
      // never spin hot
      if (this.consecutiveFailures >= 5) {
        this.currentCadenceMs = Math.min(this.currentCadenceMs * 1.5, this.cfg.capture.maxCadenceMs);
        if (this.consecutiveFailures === 5) this.log(`backing off to ${this.currentCadenceMs}ms after repeated capture failures (${cap.reason})`);
      }
      if (this.consecutiveFailures === 1) this.log(`capture fail-closed: ${cap.reason}${cap.detail ? ' — ' + cap.detail : ''}`);
      await this.processOutbox();
      return;
    }

    // success path
    if (this.consecutiveFailures >= 5) this.log('capture recovered');
    this.consecutiveFailures = 0;
    this.currentCadenceMs = this.cfg.capture.cadenceMs;
    this.lastCaptureOk = 'ok';

    // 4. OCR + ingest (round-robin tiles; hash gate inside capture results)
    for (const tile of cap.tiles) {
      if (!tile.ok) continue;
      if (tile.pixelUnchanged) {
        // hash/change gate: identical pixels -> identical text, skip OCR cost
        continue;
      }
      const res = await this.ocr.recognize(tile.png);
      tile.png = null; // drop pixel data immediately — no screenshots retained
      if (!res) continue;
      const channel = tile.channel;
      if (!channel || channel === '-') continue;
      await this.pipeline.ingest(tile.idx, channel, res.text, res.confidence, false, undefined, res.lines || []);
    }

    // 5. delivery processing (spool in dry-run)
    await this.processOutbox();

    // 6. periodic retention (every ~30 min worth of cycles)
    this.retentionCounter++;
    if (this.retentionCounter >= 150) {
      this.retentionCounter = 0;
      const r = this.store.enforceRetention(this.cfg);
      if (r.observations || r.events || r.outbox) {
        this.log(`retention: purged ${r.observations} observations, ${r.events} events, ${r.outbox} outbox`);
      }
    }
  }

  async processOutbox() {
    try {
      const results = await this.outbox.process({});
      for (const r of results) {
        if (r.action === 'spooled') this.log(`outbox #${r.id} spooled (dry-run)`);
        else if (r.action === 'sent') this.log(`outbox #${r.id} SENT`);
        else if (r.action === 'failed') this.log(`outbox #${r.id} failed: ${r.error}`);
      }
    } catch (err) {
      this.log(`outbox processing error: ${err.message}`);
    }
  }

  async stop() {
    this.running = false;
    clearTimeout(this.cycleTimer);
    clearInterval(this.digestTimer);
    clearTimeout(this.briefingTimer);
    clearInterval(this.publicSourceTimer);
    clearInterval(this.pendingResearchTimer);
    clearInterval(this.releaseResultTimer);
    await this.ocr.terminate();
    this.writeStatus();
    this.releaseLock();
    this.store.close();
    this.log('service stopped');
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// direct execution entry
if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  const svc = new Service();
  process.on('SIGINT', async () => { await svc.stop(); process.exit(0); });
  process.on('SIGTERM', async () => { await svc.stop(); process.exit(0); });
  svc.start();
}
