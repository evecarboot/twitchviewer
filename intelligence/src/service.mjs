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
import {refreshPublicSources, publicSourceStatus, readSourceCache} from './public-sources.mjs';
import {refreshReleaseResults, readReleaseResults} from './calendar.mjs';
import {readConsensusInputs} from './consensus-inputs.mjs';
import {assessBroadcastEvent, expectationEvidenceText, looksLikeFomcRateDecision, looksLikeUsCpiRelease, looksLikeUkCpiRelease, looksLikeBoeRateDecision} from './release-surprise.mjs';
import {ingestVerifiedUkCpiReleases} from './official-uk-sources.mjs';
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
import { researchEvidenceBound, researchEvidenceCompatible, researchLaneOfHeadline } from './research-compat.mjs';
import { identitiesCompatible } from './event-identity.mjs';
import { Secrets } from './secrets.mjs';
import { MemoryMonitor, MemoryRecovery, memoryUsageMiB } from './memory.mjs';


function researchLaneOf(headline){
  return researchLaneOfHeadline(headline);
}
function boundedSeenAdd(set, key, max = 4096) {
  if (set.has(key)) return;
  set.add(key);
  // Process-local coverage diagnostics must never become an unbounded lifetime
  // set. Evict oldest insertion-order entries in batches; durable research and
  // delivery correctness do not depend on this diagnostic cache.
  if (set.size > max) {
    const drop = Math.ceil(max / 2);
    let i = 0;
    for (const old of set) {
      set.delete(old);
      if (++i >= drop) break;
    }
  }
}
function recordResearchCoverage(svc,headline,research,eventId=null){
  const lane=researchLaneOf(headline);let reason=research?.status==='related-authority-report'||research?.status==='corroborated-by-broadcaster'?'matched':(research?.failureReason||research?.status||'pipeline-error');
  const fp=String(eventId??headline);
  svc.researchCoverageSeen=svc.researchCoverageSeen||new Set();
  if(reason==='duplicate'){
    const dupSentinel=fp+'|duplicate-counted';
    if(svc.researchCoverageSeen.has(dupSentinel))return;
    boundedSeenAdd(svc.researchCoverageSeen, dupSentinel);
  } else if(reason!=='pending-timeout'&&svc.researchCoverageSeen.has(fp)){
    reason='duplicate';
    const dupSentinel=fp+'|duplicate-counted';
    if(svc.researchCoverageSeen.has(dupSentinel))return;
    boundedSeenAdd(svc.researchCoverageSeen, dupSentinel);
  } else {
    boundedSeenAdd(svc.researchCoverageSeen, fp);
  }
  svc.researchCoverage=svc.researchCoverage||{};svc.researchCoverage[lane]=svc.researchCoverage[lane]||{};svc.researchCoverage[lane][reason]=(svc.researchCoverage[lane][reason]||0)+1;
}

function recordResearchPipeline(svc, reason) {
  svc.researchPipelineCounts = svc.researchPipelineCounts || {};
  svc.researchPipelineCounts[reason] = (svc.researchPipelineCounts[reason] || 0) + 1;
}
function researchSuccessful(research) {
  return research?.status === 'related-authority-report' || research?.status === 'corroborated-by-broadcaster';
}
function researchTerminalContradiction(research) {
  return research?.failureReason === 'contradictory';
}
function ensureResearchTasks(svc, nowIso) {
  const since = new Date(Date.now() - 12 * 3600000).toISOString();
  for (const ev of svc.pipeline.store.activeEvents(since)) {
    if (ev.scoreMeta?.cleanHeadline !== true) continue;
    const lane = researchLaneOf(ev.canonicalHeadline);
    const eligible = ev.tier === 'high' || ev.tier === 'critical' || (ev.tier === 'medium' && lane !== 'other');
    if (!eligible) continue;
    const up = svc.pipeline.store.upsertResearchTask({
      eventId: ev.id, lane, tier: ev.tier, headline: ev.canonicalHeadline,
      evidenceVersion: ev.evidenceVersion, nowIso, freshnessAt: ev.lastSeenAt || ev.createdAt || nowIso,
    });
    if (up.action === 'created' || up.action === 'reset') recordResearchPipeline(svc, 'eligible');
    const existingResearch = ev.scoreMeta?.research;
    const compatible = researchEvidenceCompatible(ev, existingResearch);
    if (compatible && researchSuccessful(existingResearch)) svc.pipeline.store.finishResearchTask(ev.id, 'verified', nowIso, 'verified');
    else if (compatible && researchTerminalContradiction(existingResearch)) svc.pipeline.store.finishResearchTask(ev.id, 'contradictory', nowIso, 'contradictory');
  }
}
function selectResearchWork(svc, classes, slots = 2) {
  const laneTasks = [...(classes.laneTasks || [])];
  const highTasks = [...(classes.highTasks || [])];
  const mediumTasks = [...(classes.mediumTasks || [])];
  const all = [...laneTasks, ...highTasks, ...mediumTasks];
  const uniqueAll = [...new Map(all.map((t) => [t.event_id, t])).values()];
  const selected = [];
  const seen = new Set();
  const push = (task) => {
    if (!task || seen.has(task.event_id) || selected.length >= slots) return false;
    seen.add(task.event_id);
    selected.push(task);
    return true;
  };
  // One slot is reserved for the time-sensitive first-alert lane whenever it
  // has due work. The remaining slot is weighted between backlog classes, so a
  // full lane or a >100 high-priority backlog cannot permanently starve typed media.
  push(laneTasks.shift());
  while (selected.length < slots) {
    const hasHigh = highTasks.length > 0;
    const hasMedium = mediumTasks.length > 0;
    if (!hasHigh && !hasMedium) break;
    let cls;
    if (hasHigh && hasMedium) {
      const preferMedium = svc._researchFairnessTurn !== 'high';
      svc._researchFairnessTurn = preferMedium ? 'high' : 'medium';
      cls = preferMedium ? 'medium' : 'high';
    } else cls = hasMedium ? 'medium' : 'high';
    push((cls === 'medium' ? mediumTasks : highTasks).shift());
  }
  // Additional lane entries may use spare capacity only when neither backlog
  // class can use it; deadline fail-safe still applies independently.
  for (const task of laneTasks) {
    if (selected.length >= slots) break;
    push(task);
  }
  return { selected, deferred: uniqueAll.filter((t) => !seen.has(t.event_id)) };
}


function digestEligibility(outbox, ev) {
  if (!ev || ev.status !== 'active' || ev.tier !== 'medium') return { status: 'deferred', reason: 'not-medium-active' };
  const h = String(ev.canonicalHeadline || '').trim();
  if (ev.scoreMeta?.cleanHeadline !== true || h.length < 18 || h.length > 220 || /[|~^[]{}]/.test(h)) return { status: 'deferred', reason: 'headline-not-clean' };
  const mm = compactMarketMap(ev);
  if (!mm.established || !mm.exposures.length) return { status: 'deferred', reason: mm.unknownReason || 'market-evidence-not-established' };
  const identity = ev.eventIdentity;
  if (!identity?.key || identity.malformed) return { status: 'deferred', reason: 'malformed-identity' };
  const block = outbox.compactBlock(ev, false);
  if (block == null || block.length > 450) return { status: 'deferred', reason: 'uncomposeable-block' };
  return { status: 'pending', reason: null };
}

export class Service {
  constructor({ logToConsole = true, exitProcess = null } = {}) {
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
    this.researchPipelineCounts = {};
    this.memoryMonitor = new MemoryMonitor();
    this.memoryRecovery = new MemoryRecovery(this.cfg.memoryRecovery || {});
    this.controlledRestartInProgress = false;
    this.restartUnavailableLogged = false;
    this.exitProcess = exitProcess;
    this.stopPromise = null;
    this._researchPassPromise = null;
    this._researchPassResolve = null;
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
      memory: this.memoryMonitor.diagnostics(),
      memoryRecovery: this.memoryRecovery.status(),
      ocr: { ...this.ocr.stats, queueDepth: this.ocr.queue.length, busy: this.ocr.busy, generation: this.ocr.generation, lastError: this.ocr.lastError },
      llm: { available: this.llm.available(), ...this.llm.stats },
      pipeline: this.pipeline.stats,
      outbox: { deliveryActive: this.outbox.deliveryActive(), ...this.outbox.stats },
      store: this.store.counts(),
      publicSources: this.cfg.publicSources?.enabled ? publicSourceStatus() : [],
      researchCoverage: this.researchCoverage || {},
      researchPipeline: this.researchPipelineCounts || {},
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

  // Interval callbacks are serialized per class. Network fetches have their own
  // timeouts, but this guard ensures a slow official/source refresh can never
  // stack overlapping promise chains or retain duplicate article/result arrays
  // when the next interval fires.
  runExclusive(flag, fn) {
    if (this[flag]) return Promise.resolve(false);
    this[flag] = true;
    return Promise.resolve()
      .then(fn)
      .finally(() => { this[flag] = false; });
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
    if(this.cfg.officialUkSources?.enabled && !this.cfg.publicSources?.enabled){
      const refreshOfficialUk=()=>this.runExclusive('_releaseRefreshRunning',()=>refreshReleaseResults()
        .catch(()=>this.log('Release result refresh failed; cached results remain unknown'))
        .then(()=>this.refreshOfficialUkNativeReleases())
        .catch(()=>this.log('Official UK release ingestion failed; existing evidence remains unchanged')));
      void refreshOfficialUk();
      this.releaseResultTimer=setInterval(refreshOfficialUk,this.cfg.officialUkSources?.pollIntervalMs||15*60*1000);
    }
    if(this.cfg.publicSources?.enabled){
      const refresh=()=>this.runExclusive('_publicSourceRefreshRunning',()=>refreshPublicSources().then(()=>this.runResearchPass()).catch(()=>this.log('Official source refresh failed; cached items remain unverified')));
      void refresh();
      this.publicSourceTimer=setInterval(refresh,5*60*1000);
      // Independent of feed refresh, including refresh failures.
      this.pendingResearchTimer=setInterval(()=>{if(this.running && this.pipeline.pendingResearch.length)void this.runResearchPass();},15000);
      // verified release results: bounded official-statement/series probes for due releases
      const refreshResults=()=>this.runExclusive('_releaseRefreshRunning',()=>refreshReleaseResults()
        .catch(()=>this.log('Release result refresh failed; cached results remain unknown'))
        .then(()=>this.refreshOfficialUkNativeReleases())
        .catch(()=>this.log('Official UK release ingestion failed; existing evidence remains unchanged')));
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
  // Source-native UK official releases are ingested only after the exact
  // structured ONS series evidence has already validated. Cached failure or
  // absence simply means no event; nothing falls back to RSS/title inference.
  async refreshOfficialUkNativeReleases(now = new Date()) {
    if (this.cfg.officialUkSources?.enabled === false) return [];
    const results = readReleaseResults();
    const ledger = readConsensusInputs();
    return ingestVerifiedUkCpiReleases({
      pipeline: this.pipeline,
      store: this.pipeline.store,
      outbox: this.outbox,
      results,
      consensusEntries: ledger.ledgerValid ? ledger.entries : [],
      now,
      postReleaseActivationHours: this.cfg.officialUkSources?.postReleaseActivationHours || 6,
    });
  }

  async refreshReleaseSurpriseEvidence(lane = []) {
    const cfg = this.cfg || this.pipeline?.cfg || {};
    if (cfg.economicCalendar?.releaseSurprise?.enabled === false) return;
    try {
      const laneEvents = [];
      for (const item of lane) {
        const ev = this.pipeline.store.getEvent(item.eventId);
        if (ev?.status === 'active') laneEvents.push(ev);
      }
      const needsOfficial = laneEvents.some((ev) => looksLikeFomcRateDecision(ev.canonicalHeadline)||looksLikeUsCpiRelease(ev.canonicalHeadline)||looksLikeUkCpiRelease(ev.canonicalHeadline)||looksLikeBoeRateDecision(ev.canonicalHeadline));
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
    if (this._researchRunning) return this._researchPassPromise;
    this._researchRunning = true;
    this._researchPassPromise = new Promise((resolve) => { this._researchPassResolve = resolve; });
    try {
      const cache = readSourceCache();
      const lane = this.pipeline.pendingResearch || [];
      await Service.prototype.refreshReleaseSurpriseEvidence.call(this, lane);
      // research fetches require the source cache — but the DEADLINE DRAIN below
      // must never depend on it (absence of cache must not delay notification)
      if (cache) {
      const nowIso = new Date().toISOString();
      ensureResearchTasks(this, nowIso);
      for (const item of lane) {
        const ev = this.pipeline.store.getEvent(item.eventId);
        if (ev?.status === 'active' && researchEvidenceCompatible(ev, ev.scoreMeta?.research) && (researchSuccessful(ev.scoreMeta?.research) || researchTerminalContradiction(ev.scoreMeta?.research))) {
          recordResearchCoverage(this, ev.canonicalHeadline, {status:'duplicate',failureReason:'duplicate'}, ev.id);
          recordResearchPipeline(this, 'duplicate');
        }
      }
      const expired = this.pipeline.store.expireResearchTasks(nowIso);
      for (let i = 0; i < expired; i++) recordResearchPipeline(this, 'expired');
      const laneEventIds = (lane || []).map((item) => item.eventId);
      const laneTasks = this.pipeline.store.dueResearchTasksForEvents(nowIso, laneEventIds);
      const highTasks = this.pipeline.store.dueResearchTasksByTiers(nowIso, ['critical', 'high'], 100);
      const mediumTasks = this.pipeline.store.dueResearchTasksByTiers(nowIso, ['medium'], 100);
      const { selected, deferred } = selectResearchWork(this, { laneTasks, highTasks, mediumTasks }, 2);
      for (let i = 0; i < deferred.length; i++) recordResearchPipeline(this, 'deferred');
      const laneIds = new Set((lane || []).map((item) => item.eventId));
      for (const task of selected) {
        const ev = this.pipeline.store.getEvent(task.event_id);
        if (!ev || ev.status !== 'active' || ev.scoreMeta?.cleanHeadline !== true) {
          this.pipeline.store.finishResearchTask(task.event_id, 'rejected', nowIso, 'ineligible');
          recordResearchPipeline(this, 'rejected');
          continue;
        }
        const prior = ev.scoreMeta?.research;
        if (researchEvidenceCompatible(ev, prior) && (researchSuccessful(prior) || researchTerminalContradiction(prior))) {
          this.pipeline.store.finishResearchTask(ev.id, researchSuccessful(prior) ? 'verified' : 'contradictory', nowIso);
          recordResearchCoverage(this, ev.canonicalHeadline, {status:'duplicate',failureReason:'duplicate'}, ev.id);
          recordResearchPipeline(this, 'duplicate');
          continue;
        }
        try {
          recordResearchPipeline(this, 'attempted');
          const research = await researchEventVerification(ev.canonicalHeadline, cache, fetch, ev);
          research.checkedHeadline = ev.canonicalHeadline;
          recordResearchCoverage(this, ev.canonicalHeadline, research, ev.id);
          const result = this.pipeline.store.recordResearchResult(ev.id, research, nowIso);
          if (researchSuccessful(research)) {
            this.log(`research: ${ev.canonicalHeadline?.slice(0, 60)} -> ${research.status} (${research.source})`);
          } else if (result?.terminal) {
            recordResearchPipeline(this, result.terminal_reason === 'expired' ? 'expired' : 'rejected');
          } else {
            recordResearchPipeline(this, 'retry');
          }
          const current = this.pipeline.store.getEvent(ev.id);
          if (!current || current.status !== 'active' || current.canonicalHeadline !== ev.canonicalHeadline) continue;
          const scoreMeta = { ...(current.scoreMeta || {}), research };
          this.pipeline.store.updateEvent(ev.id, { scoreMeta });
          // Delayed corroboration may arrive after the first-alert hold has
          // expired. For fresh typed market/weather/policy events, queue that
          // first alert once verification makes the truth gate actionable. The
          // durable identity/outbox ledger remains the single-delivery guard.
          const laneType = researchLaneOf(ev.canonicalHeadline);
          const fresh = this.pipeline.store.getEvent(ev.id);
          if (researchSuccessful(research) && !laneIds.has(ev.id) && ['market-move','weather','issuer-policy','security-energy-threat'].includes(laneType)
            && (fresh.tier === 'high' || fresh.tier === 'critical') && fresh.scoreMeta?.cleanHeadline === true
            && !fresh.scoreMeta?.notifiedFirst && !this.pipeline.store.hasOutboxFor(ev.id, 'alert') && compactMarketMap(fresh).established) {
            const content = this.outbox.composeAlert(fresh);
            const queued = content == null ? null : this.outbox.enqueue('alert', fresh.tier, fresh.id, content);
            if (queued?.id != null) {
              this.pipeline.store.updateEvent(ev.id, { scoreMeta: { ...(fresh.scoreMeta || {}), pendingResearch: false, notifiedFirst: true } });
              recordResearchPipeline(this, 'outbox');
            }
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
        const usableResearch = researchEvidenceCompatible(ev, ev.scoreMeta?.research) ? ev.scoreMeta.research : null;
        const currentResearchRecord = researchEvidenceBound(ev, ev.scoreMeta?.research) ? ev.scoreMeta.research : null;
        const ready = usableResearch || currentResearchRecord || releaseEvidenceReady || now >= item.deadlineAt;
        if(!usableResearch && !currentResearchRecord && !releaseEvidenceReady && now >= item.deadlineAt) recordResearchCoverage(this, ev.canonicalHeadline, {status:'pending-timeout',failureReason:'pending-timeout'}, ev.id);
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
      if (this._researchPassResolve) this._researchPassResolve();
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
      const nowIso = utcNow();
      // One-time bounded reconciliation for rows scanned by the pre-queue
      // cursor implementation. Duplicate deliveries are still suppressed by the
      // durable identity ledger; the 24h cap prevents an upgrade flood.
      const hasPreQueueCursor = this.store.kvGet('digestCursorRevision') != null || this.store.kvGet('digestCheckpoint') != null;
      if (!this.store.kvGet('digestQueueReconciled') && hasPreQueueCursor) {
        const oldCheckpoint = this.store.kvGet('digestCheckpoint');
        const target = Number(this.store.kvGet('digestCursorRevision'))
          || (oldCheckpoint ? this.store.digestRevisionAtOrBefore(oldCheckpoint) : 0);
        let reconcileCursor = Number(this.store.kvGet('digestReconcileCursor'));
        if (!Number.isFinite(reconcileCursor) || reconcileCursor < 0) {
          const first = this.store.firstDigestRevisionSince(new Date(Date.now() - 24 * 3600000).toISOString());
          reconcileCursor = first == null ? target : first - 1;
        }
        const reconcileRows = target > reconcileCursor ? this.store.digestEventsThroughRevision(reconcileCursor, target, 500) : [];
        for (const ev of reconcileRows.filter((e) => e.tier === 'medium')) {
          const eligibility = digestEligibility(this.outbox, ev);
          this.store.upsertDigestItem({ event: ev, status: eligibility.status, reason: eligibility.reason, nowIso });
        }
        if (reconcileRows.length) {
          const reached = reconcileRows[reconcileRows.length - 1].digestRevision;
          this.store.kvSet('digestReconcileCursor', String(reached));
          if (reached >= target || reconcileRows.length < 500) this.store.kvSet('digestQueueReconciled', '1');
        } else {
          this.store.kvSet('digestQueueReconciled', '1');
        }
      } else if (!hasPreQueueCursor) {
        this.store.kvSet('digestQueueReconciled', '1');
      }

      // Discovery cursor: scan at most 500 revisions per flush, upserting
      // idempotent eligibility rows before advancing the cursor. A crash before
      // completion simply rescans; a crash after completion cannot lose items.
      const rawCursor = this.store.kvGet('digestCursorRevision');
      let cursor = rawCursor == null ? NaN : Number(rawCursor);
      if (!Number.isFinite(cursor) || cursor < 0) {
        const oldCheckpoint = this.store.kvGet('digestCheckpoint');
        if (oldCheckpoint) cursor = this.store.digestRevisionAtOrBefore(oldCheckpoint);
        else {
          const first = this.store.firstDigestRevisionSince(new Date(Date.now() - 24 * 3600000).toISOString());
          cursor = first == null ? this.store.maxDigestRevision() : first - 1;
        }
      }
      const rows = this.store.digestEventsAfterRevision(cursor, 500);
      if (rows.length) {
        for (const ev of rows.filter((e) => e.tier === 'medium')) {
          const eligibility = digestEligibility(this.outbox, ev);
          this.store.upsertDigestItem({ event: ev, status: eligibility.status, reason: eligibility.reason, nowIso });
        }
        this.store.kvSet('digestCursorRevision', String(rows[rows.length - 1].digestRevision));
      }

      // Selection is separate from scanning. Pending rows are durable overflow:
      // at most one digest (and the composer's own item cap) leaves per flush,
      // while unscanned/new rows continue to be discovered independently.
      const pending = this.store.pendingDigestItems(20);
      if (!pending.length) return;
      const entries = pending.map((item) => ({ item, ev: this.store.getEvent(item.event_id) })).filter((x) => x.ev);
      const detail = this.outbox.composeDigestDetailed(entries.map((x) => x.ev));
      const selectedIds = new Set(detail.identities.map((rec) => rec.eventId));
      const selectedIdentities = detail.identities.map((rec) => rec.identity);
      const duplicateIds = [];
      const deferredIds = [];
      const since45 = new Date(Date.now() - 45 * 86400000).toISOString();
      for (const entry of entries) {
        const identity = entry.ev.eventIdentity || JSON.parse(entry.item.identity_json || 'null');
        if (selectedIds.has(entry.ev.id)) continue;
        if (identity && selectedIdentities.some((selected) => identitiesCompatible(identity, selected))) {
          duplicateIds.push(entry.ev.id);
          continue;
        }
        const prior = identity ? this.store.compatibleIdentityDelivery(identity, ['alert', 'digest', 'briefing'], since45) : null;
        if (prior) {
          duplicateIds.push(entry.ev.id);
          continue;
        }
        const eligibility = digestEligibility(this.outbox, entry.ev);
        if (eligibility.status !== 'pending') deferredIds.push(entry.ev.id);
      }

      if (!detail.identities.length) {
        this.store.updateDigestItemsStatus(duplicateIds, 'duplicate', 'compatible-identity-delivered', null, nowIso);
        this.store.updateDigestItemsStatus(deferredIds, 'deferred', 'not-currently-eligible', null, nowIso);
        return;
      }
      const digestUpdates = {
        queuedIds: detail.identities.map((rec) => rec.eventId).filter((id) => id != null),
        duplicateIds,
        deferredIds,
        deferredReason: 'not-currently-eligible',
        nowIso,
      };
      const queued = this.outbox.enqueue('digest', 'medium', null, detail.content, new Date(), detail.identities,
        [{ key: 'digestCursorRevision', value: String(this.store.kvGet('digestCursorRevision') || 0) }], digestUpdates);
      if (queued?.id == null) throw new Error('digest enqueue returned no durable outbox id');
      this.log(`digest queued id=${queued.id} (${detail.identities.length} event identities; pending backlog ${this.store.digestItemCounts().pending || 0})`);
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
    const memSample = this.memoryMonitor.sample(memoryUsageMiB());
    await this.checkMemoryRecovery(memSample);
    // A memory-exhausted controlled restart stops input and closes durable
    // state inside the recovery path. Never continue the same capture cycle
    // against a closed store after that boundary.
    if (!this.running) return;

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

  // Memory recovery runs even when the governor has paused capture: pausing
  // prevents new work, but cannot by itself release memory already retained by
  // the WASM OCR worker. Recovery never bypasses CPU/system-free pauses; those
  // checks still decide whether capture resumes afterwards.
  async checkMemoryRecovery(sample = null) {
    const usage = sample || this.memoryMonitor.sample(memoryUsageMiB());
    const decision = this.memoryRecovery.evaluate(usage);
    if (decision.action === 'recycle-requested') {
      this.log(`memory recovery: RSS ${usage.rss} MiB crossed ${this.memoryRecovery.cfg.startRssMiB} MiB; requesting idle OCR recycle`);
      const result = await this.ocr.recycleIfIdle('rss-threshold');
      const post = this.memoryMonitor.sample(memoryUsageMiB());
      const outcome = this.memoryRecovery.recordRecycleResult(result, post);
      if (result.recycled) this.memoryMonitor.noteRecycle('rss-threshold');
      this.log(`memory recovery: ${outcome.result}; post RSS ${post.rss} MiB, cooldown until ${outcome.cooldownUntil}`);
    } else if (decision.action === 'restart-required') {
      await this.attemptControlledRestart(decision, usage);
    }
    return decision;
  }

  controlledRestartTimes(nowMs = Date.now()) {
    try {
      const arr = JSON.parse(this.store.kvGet('controlledRestartTimes') || '[]');
      return Array.isArray(arr) ? arr.filter((t) => Number.isFinite(t) && t > nowMs - 3600000) : [];
    } catch { return []; }
  }

  // Bounded controlled-restart design. The service records the bounded attempt
  // durably before exiting, drains currently processable durable outbox work,
  // stops input/timers/OCR, then exits only when explicitly configured and a
  // supervisor contract is present. Without INTEL_SUPERVISED=1 it writes/logs
  // the need but does not exit, preventing an unmanaged crash/restart loop.
  async attemptControlledRestart(decision, usage) {
    if (this.controlledRestartInProgress) return false;
    const rcfg = this.cfg.memoryRecovery?.controlledRestart || {};
    const unavailable = (why) => {
      this.memoryRecovery.suppressRestart(Date.now(), 3600000);
      if (!this.restartUnavailableLogged) {
        this.restartUnavailableLogged = true;
        this.log(`memory recovery exhausted but controlled restart unavailable: ${why}`);
      }
      return false;
    };
    if (!rcfg.enabled) return unavailable('disabled by configuration');
    if (rcfg.requireSupervised !== false && process.env.INTEL_SUPERVISED !== '1') return unavailable('INTEL_SUPERVISED=1 not present');
    const nowMs = Date.now();
    const times = this.controlledRestartTimes(nowMs);
    if (times.length >= (rcfg.maxPerHour || 2)) return unavailable('bounded restart budget exhausted');
    times.push(nowMs);
    this.store.kvSet('controlledRestartTimes', JSON.stringify(times));
    this.controlledRestartInProgress = true;
    this.log(`memory recovery exhausted after bounded OCR recycles; controlled supervisor restart requested at RSS ${usage?.rss} MiB`);
    // Input is stopped before delivery draining. Events, digest items, identity
    // deliveries and retryable outbox rows are durable in SQLite; unprocessed
    // pending rows therefore survive the supervisor restart rather than being
    // acknowledged in memory only.
    this.running = false;
    // Stop interval producers before draining. In-flight research is given a
    // bounded chance to finish so it can enqueue durably before shutdown; if it
    // does not finish, its durable event/task state still survives and the next
    // supervised process can resume without duplicate identity delivery.
    this.clearServiceTimers();
    if (this._researchPassPromise) {
      await Promise.race([
        this._researchPassPromise.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    try { await this.processOutbox(); } catch {}
    await this.stop();
    const exit = this.exitProcess || ((code) => process.exit(code));
    setImmediate(() => exit(rcfg.exitCode ?? 42));
    return true;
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

  clearServiceTimers() {
    clearTimeout(this.cycleTimer);
    clearInterval(this.digestTimer);
    clearTimeout(this.briefingTimer);
    clearInterval(this.publicSourceTimer);
    clearInterval(this.pendingResearchTimer);
    clearInterval(this.releaseResultTimer);
  }

  // Shutdown is idempotent because SIGTERM/SIGINT and memory-controlled restart
  // can race. Only the first invocation closes OCR/status/lock/store; later
  // callers await the same boundary rather than double-closing SQLite.
  async stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      this.running = false;
      this.clearServiceTimers();
      try {
        await this.ocr.terminate();
      } catch (err) {
        this.log(`ocr shutdown error: ${String(err?.message || err).slice(0, 120)}`);
      }
      // Status is written before closing SQLite. Cleanup errors are logged but
      // must not prevent lock release, database close, or a controlled exit.
      this.writeStatus();
      this.releaseLock();
      try {
        this.store.close();
      } catch (err) {
        this.log(`store close error: ${String(err?.message || err).slice(0, 120)}`);
      }
      this.log('service stopped');
    })();
    return this.stopPromise;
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
