// The observation->event pipeline: sanitized OCR text becomes observations;
// observations are classified, clustered, scored; events feed the outbox.
// Every step is deterministic-first with the optional LLM as an enhancement
// layer that can never degrade correctness (fallback = deterministic result).
import { utcNow } from './clock.mjs';
import os from 'node:os';
import { sha256, normalizeText, sanitizeOcrText, significantTokens } from './util.mjs';
import { classifyText, urgencyOf, relevanceOf, horizonOf } from './classify.mjs';
import { relateObservation, chooseCanonical, isCorrectionText, independentOf } from './cluster.mjs';
import { scoreEvent } from './score.mjs';
import { compactMarketMap } from './explain.mjs';
import { extractHeadline } from './headline.mjs';
import { refineHeadlineText } from './refine.mjs';
import { looksLikeFomcRateDecision, looksLikeUsCpiRelease } from './release-surprise.mjs';
import { analyzeRateHeadline, hasUnreliableMixedStory, isDiagnosticTestMessage } from './rate-evidence.mjs';
import { buildEventIdentity, identitiesCompatible, identityStrength } from './event-identity.mjs';
import { isAmbiguousMixedNarrative } from './narrative-coherence.mjs';
import { parseWeatherHeadline } from './weather-evidence.mjs';
import { parseMarketMoveHeadline, parseIssuerPolicyHeadline } from './market-evidence.mjs';

const REPEAT_WINDOW_MS = 6 * 3600 * 1000;   // same-hash suppression window per channel
const ACTIVE_WINDOW_MS = 8 * 3600 * 1000;   // how long events stay matchable
const MIN_MEANINGFUL_LEN = 18;              // shorter OCR noise never creates events

export class Pipeline {
  constructor(cfg, store, llm, outbox, log = () => {}) {
    this.cfg = cfg;
    this.store = store;
    this.llm = llm;
    this.outbox = outbox;
    this.log = log;
    this.pendingResearch = [];
    this.stats = {
      observations: 0, suppressedRepeat: 0, noise: 0,
      newEvents: 0, updates: 0, corrections: 0, crossSource: 0, repeats: 0,
    };
  }

  // Ingest one OCR result for one tile. Fully synchronous except the optional
  // async LLM enhancement, which is fire-and-forget bounded internally.
  async ingest(tileIndex, channel, rawOcrText, ocrConfidence, pixelUnchanged, capturedAt = utcNow(), ocrLines = null) {
    const ocrText = sanitizeOcrText(rawOcrText);

    // Geometry-aware extraction gate: when line geometry is present (always
    // in production), ONLY the coherent banner headline may proceed — ticker
    // lines, map noise, truncated numerals and unrelated adjacent stories are
    // rejected here and can never become events. Raw OCR is still stored
    // untouched in the observation record for provenance.
    let extractedHeadline = null;
    if (ocrLines) {
      const cropH = Math.round((2160 / (this.cfg.capture.tiles.rows || 4)) * (this.cfg.capture.bannerFraction || 0.25));
      const ex = extractHeadline({ lines: ocrLines, channel, cropHeight: cropH });
      if (!ex.headline) {
        this.stats.noise++;
        return { disposition: 'extraction-rejected', reason: ex.reason };
      }
      extractedHeadline = ex.headline;
    }
    // strip the channel's own brand tokens — OCR repeatedly reads the channel
    // logo/watermark, which is constant noise that inflates within-channel
    // similarity and pollutes signatures
    const brandRe = brandTokens(channel);
    const debranded = brandRe ? ocrText.replace(brandRe, ' ') : ocrText;

    // identity refinement: strip branding artifacts, split fused multi-story
    // fragments only where a reliable separator exists, and drop detached
    // trailing noise — removal only, never invention. This now applies to the
    // raw fallback path as well as geometry-extracted headlines; previously a
    // trailing fragment such as ': W' survived whenever line geometry was absent.
    const geometryExtracted = !!extractedHeadline;
    const candidateText = extractedHeadline || debranded;
    const mixedCandidate = hasUnreliableMixedStory(candidateText);
    const refinedInput = refineHeadlineText(candidateText);
    if (!refinedInput) {
      this.stats.noise++;
      return {
        disposition: mixedCandidate ? 'malformed-headline' : extractedHeadline ? 'extraction-rejected' : 'noise',
        reason: mixedCandidate ? 'unreliable-mixed-story-fragment' : 'identity-refinement-empty',
      };
    }
    if (refinedInput) extractedHeadline = refinedInput;
    // when extraction succeeded, classification/signatures work on the clean
    // headline only — not the ticker/noise full text
    const workingText = extractedHeadline || debranded;
    const cleanedText = normalizeText(workingText);
    if (!cleanedText || cleanedText.length < MIN_MEANINGFUL_LEN) {
      this.stats.noise++;
      return { disposition: 'noise' };
    }
    const textHash = sha256(cleanedText);

    // exact-repeat suppression: same normalized text on the same channel within
    // the window never re-enters the pipeline (stale tickers / repeated banners)
    const repeatSince = new Date(Date.now() - REPEAT_WINDOW_MS).toISOString();
    if (this.store.hasObservationWithHash(channel, textHash, repeatSince)) {
      this.stats.suppressedRepeat++;
      return { disposition: 'suppressed-repeat' };
    }

    const obsId = this.store.insertObservation({
      capturedAt, tileIndex, channel, ocrText, cleanedText, textHash,
      ocrConfidence, pixelUnchanged,
    });
    this.stats.observations++;

    // Semantic fail-closed gate after the observation is durably recorded:
    // diagnostics, unresolved mixed-story fragments, incomplete rate action/value
    // fragments and conflicting actions may remain in audit history but must
    // never become standalone events or notifications.
    const rateEvidence = analyzeRateHeadline(workingText);
    if (isAmbiguousMixedNarrative(workingText)) {
      this.stats.noise++;
      return { disposition: 'malformed-headline', obsId, reason: 'ambiguous-mixed-narrative' };
    }
    if (isDiagnosticTestMessage(workingText)) {
      return { disposition: 'diagnostic-test', obsId, reason: 'owner-diagnostic-not-news' };
    }
    if (rateEvidence.malformedReason) {
      this.stats.noise++;
      return { disposition: 'malformed-headline', obsId, reason: rateEvidence.malformedReason };
    }

    // classification + urgency + relevance (deterministic, always computed).
    // When extraction succeeded these run on the clean extracted headline —
    // ticker noise can no longer inject spurious taxonomy or urgency.
    const classifyInput = extractedHeadline || ocrText;
    const classification = classifyText(classifyInput);
    const urgencyInfo = urgencyOf(classifyInput, classification);
    const relevanceInfo = relevanceOf(classification.tags);
    const horizonInfo = horizonOf(classifyInput, classification.tags);

    // noise floor: nothing taxonomy-relevant AND not urgent -> never an event
    if (classification.score === 0 && urgencyInfo.level === 'low') {
      return { disposition: 'observation-only', obsId, reason: 'no-taxonomy-no-urgency' };
    }

    const activeSince = new Date(Date.now() - ACTIVE_WINDOW_MS).toISOString();
    const activeEvents = this.store.activeEvents(activeSince).filter(ev => !geometryExtracted || ev.scoreMeta?.cleanHeadline === true);
    const relation = relateObservation({ channel, cleanedText }, activeEvents);

    const now = capturedAt;
    switch (relation.type) {
      case 'noise':
        this.stats.noise++;
        return { disposition: 'noise', obsId };

      case 'new-event': {
        const ev = await this.buildEvent({ channel, ocrText, classification, urgencyInfo, relevanceInfo, horizonInfo, ocrConfidence, now, extractedHeadline, cleanHeadline: geometryExtracted });
        // Semantic occurrence merge: cross-source wording can differ so much
        // that token Jaccard cannot join it, but it is still the same decision.
        // Merge only typed compatible identity; never unrelated entities, dates,
        // actions or conflicting figures. No second first-alert is enqueued.
        const newIdentity = buildEventIdentity(ev);
        const identitySince = activeSince;
        const candidates = this.store.activeEvents(identitySince);
        // Generic token-hash fallback is not a safe 48h identity: exact cluster
        // logic already owns that short-window behavior. Long-window semantic
        // merging is reserved for typed actor/action/figure identities.
        const match = !['central-bank-rate-decision', 'asset-market-reaction', 'weather-impact-event', 'market-move-report', 'issuer-sector-policy', 'us-cpi-yoy-release'].includes(newIdentity.type) ? null
          : candidates.find((candidate) => identitiesCompatible(newIdentity, candidate.eventIdentity || buildEventIdentity(candidate)));
        if (match) {
          const oldIdentity = match.eventIdentity || buildEventIdentity(match);
          const useNewHeadline = identityStrength(newIdentity, ev) > identityStrength(oldIdentity, match)
            && !newIdentity.malformed && ev.canonicalHeadline.length <= 160;
          const sources = match.sources.includes(channel) ? match.sources : [...match.sources, channel];
          const confirmationCount = countIndependent(sources);
          this.store.updateEvent(match.id, {
            updatedAt: now,
            canonicalHeadline: useNewHeadline ? ev.canonicalHeadline : match.canonicalHeadline,
            sources,
            confirmationCount,
            lastSeenAt: now,
            scoreMeta: { ...(match.scoreMeta || {}), identityMerged: true, ...(useNewHeadline ? ev.scoreMeta || {} : {}) },
          });
          this.store.linkObservation(match.id, obsId, now);
          const independent = independentOf(channel, match.sources[0] || channel) && !match.sources.includes(channel);
          if (independent) this.stats.crossSource++; else this.stats.repeats++;
          return { disposition: independent ? 'cross-source-confirmation' : 'identity-repeat', obsId, eventId: match.id, identityMerged: true };
        }
        ev.id = this.store.insertEvent(ev);
        this.store.linkObservation(ev.id, obsId, now);
        this.stats.newEvents++;
        this.enqueueForEvent(ev, 'alert');
        this.maybeLlmEnhance(ev.id, [ocrText]);
        return { disposition: 'new-event', obsId, eventId: ev.id, tier: ev.tier };
      }

      case 'correction': {
        const ev = relation.event;
        const corrected = await this.buildEvent({
          channel, ocrText, classification, urgencyInfo, relevanceInfo, ocrConfidence, now,
          correctionOf: ev.id, extractedHeadline, cleanHeadline: geometryExtracted, horizonInfo,
        });
        corrected.id = this.store.insertEvent(corrected);
        this.store.linkObservation(corrected.id, obsId, now);
        this.store.updateEvent(ev.id, { status: 'corrected', updatedAt: now });
        this.stats.corrections++;
        const original = ev;
        this.enqueueCorrection(corrected, original);
        return { disposition: 'correction', obsId, eventId: corrected.id, corrects: ev.id };
      }

      case 'update': {
        const ev = relation.event;
        const newHeadline = extractedHeadline || chooseCanonical(ev.canonicalHeadline, ocrText);
        const sources = ev.sources.includes(channel) ? ev.sources : [...ev.sources, channel];
        const confirmationCount = countIndependent(sources);
        const score = scoreEvent({
          urgencyInfo, relevanceInfo, classification, confirmationCount, sources,
          ocrConfidence, sourceReliability: this.cfg.sourceReliability, llmStatus: ev.llmStatus,
          headline: newHeadline,
        });
        if (geometryExtracted) score.meta.cleanHeadline = true;
        if (horizonInfo?.horizon) score.meta.horizon = horizonInfo.horizon;
        this.store.updateEvent(ev.id, {
          updatedAt: now, canonicalHeadline: newHeadline, sources,
          confirmationCount, urgency: score.urgency, confidence: score.confidence,
          relevance: score.relevance, tier: score.tier, scoreMeta: { ...score.meta, pendingResearch: ev.scoreMeta?.pendingResearch === true, notifiedFirst: ev.scoreMeta?.notifiedFirst === true, ...(newHeadline === ev.canonicalHeadline && ev.scoreMeta?.research ? {research:ev.scoreMeta.research} : {}) },
          novelty: 'update', materialChanges: ev.materialChanges + 1, lastSeenAt: now,
        });
        this.store.linkObservation(ev.id, obsId, now);
        this.stats.updates++;
        // material updates on high/critical events re-alert
        if ((score.tier === 'critical' || score.tier === 'high') && relation.materiality >= 0.4) {
          this.enqueueForEvent({ ...ev, canonicalHeadline: newHeadline, tier: score.tier, confirmationCount, confidence: score.confidence, taxonomy: classification.tags.length ? classification.tags : ev.taxonomy, regions: classification.regions.length ? classification.regions : ev.regions, sources, scoreMeta: score.meta }, 'alert');
        }
        this.maybeLlmEnhance(ev.id, [ocrText]);
        return { disposition: 'update', obsId, eventId: ev.id, materiality: relation.materiality };
      }

      case 'cross-source': {
        const ev = relation.event;
        if (!relation.independent) {
          // same-network restatement: update last-seen only, no confirmation credit
          this.store.updateEvent(ev.id, { lastSeenAt: now, updatedAt: now });
          this.store.linkObservation(ev.id, obsId, now);
          this.stats.repeats++;
          return { disposition: 'same-network-restate', obsId, eventId: ev.id };
        }
        const sources = [...ev.sources, channel];
        const confirmationCount = countIndependent(sources);
        const score = scoreEvent({
          urgencyInfo, relevanceInfo, classification, confirmationCount, sources,
          ocrConfidence, sourceReliability: this.cfg.sourceReliability, llmStatus: ev.llmStatus,
          headline: ev.canonicalHeadline,
        });
        if (ev.scoreMeta?.cleanHeadline === true) score.meta.cleanHeadline = true;
        if (ev.scoreMeta?.horizon) score.meta.horizon = ev.scoreMeta.horizon;
        const tierBefore = ev.tier;
        this.store.updateEvent(ev.id, {
          updatedAt: now, sources, confirmationCount,
          urgency: score.urgency, confidence: score.confidence, relevance: score.relevance,
          tier: score.tier, scoreMeta: { ...score.meta, pendingResearch: ev.scoreMeta?.pendingResearch === true, notifiedFirst: ev.scoreMeta?.notifiedFirst === true, ...(ev.scoreMeta?.research ? {research:ev.scoreMeta.research} : {}) }, lastSeenAt: now,
        });
        this.store.linkObservation(ev.id, obsId, now);
        this.stats.crossSource++;
        // escalation alert when confirmation upgrades the tier materially
        if (tierBefore !== score.tier && (score.tier === 'high' || score.tier === 'critical')) {
          this.enqueueForEvent({ ...ev, sources, confirmationCount, tier: score.tier, confidence: score.confidence, scoreMeta: score.meta }, 'alert');
        }
        return { disposition: 'cross-source-confirmation', obsId, eventId: ev.id, confirmations: confirmationCount };
      }

      case 'repeat':
      default: {
        const ev = relation.event;
        if (ev) {
          this.store.updateEvent(ev.id, { lastSeenAt: now });
          this.store.linkObservation(ev.id, obsId, now);
        }
        this.stats.repeats++;
        return { disposition: 'repeat', obsId, eventId: ev?.id };
      }
    }
  }

  async buildEvent({ channel, ocrText, classification, urgencyInfo, relevanceInfo, horizonInfo, ocrConfidence, now, correctionOf = null, extractedHeadline = null, cleanHeadline = false }) {
    const sources = [channel];
    const confirmationCount = 1;
    // canonical headline: first line-ish fragment, trimmed — the raw sanitized
    // OCR capped honestly; LLM may later refine it (marked in llm_status).
    // Computed before scoring because evidence specificity depends on it.
    const canonicalHeadline = extractedHeadline || headlineFrom(ocrText);
    const score = scoreEvent({
      urgencyInfo, relevanceInfo, classification, confirmationCount, sources,
      ocrConfidence, sourceReliability: this.cfg.sourceReliability, llmStatus: 'none',
      headline: canonicalHeadline,
    });
    if (cleanHeadline) score.meta.cleanHeadline = true;
    // time-horizon framing reaches alerts via scoreMeta (was computed but never stored)
    if (horizonInfo?.horizon) {
      score.meta.horizon = horizonInfo.horizon;
      score.meta.horizonBasis = horizonInfo.basis;
    }
    return {
      createdAt: now, updatedAt: now,
      canonicalHeadline,
      taxonomy: classification.tags,
      entities: classification.entities,
      regions: classification.regions,
      status: 'active',
      sources,
      confirmationCount,
      urgency: score.urgency,
      confidence: score.confidence,
      relevance: score.relevance,
      tier: score.tier,
      scoreMeta: score.meta,
      novelty: 'new',
      correctionOf,
      llmStatus: 'none',
      materialChanges: 0,
      lastSeenAt: now,
    };
  }

  enqueueForEvent(ev, kind) {
    const initialMap = compactMarketMap(ev);
    const parsedWeather = parseWeatherHeadline(ev.canonicalHeadline);
    const parsedMarketMove = parseMarketMoveHeadline(ev.canonicalHeadline);
    const parsedIssuerPolicy = parseIssuerPolicyHeadline(ev.canonicalHeadline);
    const researchDependentTypedEvent = (parsedWeather.isWeather && !!parsedWeather.exposureType)
      || (parsedMarketMove.isMarketMove && !parsedMarketMove.forecastOnly)
      || parsedIssuerPolicy?.isIssuerPolicy === true;
    const typedAwaitingResearch = researchDependentTypedEvent
      && this.cfg.publicSources?.enabled === true
      && ev.scoreMeta?.cleanHeadline === true
      && !ev.scoreMeta?.research
      && !initialMap.established;
    // Typed weather/market/policy claims have no unverified fallback: unknown
    // exposure may wait for bounded research, but must never fall through into
    // broad commodity, energy, geopolitical or market mappings.
    const isResearchDependentEvent = researchDependentTypedEvent;
    if ((isResearchDependentEvent && !initialMap.established && !typedAwaitingResearch)
      || (ev.scoreMeta?.cleanHeadline === true && !initialMap.established && !typedAwaitingResearch)) {
      this.outbox.stats.suppressedTier++;
      return { id: null, disposition: 'insufficient-market-evidence' };
    }
    // pending research lane: high/critical clean events are held briefly so
    // verification can inform the FIRST notification. Public-source research
    // covers all such events when enabled; exact FOMC rate decisions are also
    // held for release-surprise evidence even when that research is disabled.
    // Deadline fail-safe in the service guarantees delivery (unverified) even
    // if research never completes.
    // lane decisions use PERSISTED state — a stale caller snapshot must never
    // bypass the dedup flags, and durable outbox evidence blocks replay even
    // across upgrade/restart where scoreMeta may have been regenerated
    const persisted = ev.id != null ? this.store.getEvent(ev.id) : null;
    const meta = persisted?.scoreMeta || ev.scoreMeta || {};
    const alreadyQueued = ev.id != null && this.store.hasOutboxFor(ev.id, kind);
    const releaseEvidenceHold = (looksLikeFomcRateDecision(ev.canonicalHeadline)||looksLikeUsCpiRelease(ev.canonicalHeadline))
      && this.cfg.economicCalendar?.releaseSurprise?.enabled !== false;
    if (
      (this.cfg.publicSources?.enabled || releaseEvidenceHold) &&
      (ev.tier === 'high' || ev.tier === 'critical') &&
      meta.cleanHeadline === true &&
      !meta.research &&
      !meta.notifiedFirst &&
      !alreadyQueued &&
      (meta.pendingResearch || this.pendingResearch.some(i=>i.eventId===ev.id) || this.pendingResearch.length < 32)
    ) {
      if (meta.pendingResearch || this.pendingResearch.some((i) => i.eventId === ev.id)) {
        // already held: suppress this update — the drain composes FRESH content
        // at notification time, so interim updates are never lost
        return { id: null, disposition: 'pending-research-held' };
      }
      const deadlineMs = releaseEvidenceHold
        ? (this.cfg.economicCalendar?.releaseSurprise?.pendingDeadlineMs || 6 * 60000)
        : (this.cfg.research?.pendingDeadlineMs || 4 * 60000);
      this.pendingResearch.push({ eventId: ev.id, kind, headline: ev.canonicalHeadline, enqueuedAt: Date.now(), deadlineAt: Date.now() + deadlineMs });
      const scoreMeta = { ...meta, pendingResearch: true };
      this.store.updateEvent(ev.id, { scoreMeta });
      return { id: null, disposition: 'pending-research' };
    }
    if (alreadyQueued) return { id: null, disposition: 'already-queued' };
    const content = this.outbox.composeAlert(ev);
    if (content == null) { this.outbox.stats.suppressedTier++; return { id: null, disposition: 'overbudget-suppressed' }; }
    const queued = this.outbox.enqueue(kind, ev.tier, ev.id ?? null, content);
    // notifiedFirst strictly AFTER successful enqueue — never before
    if (queued?.id != null && !meta.notifiedFirst) this.store.updateEvent(ev.id, { scoreMeta: { ...meta, notifiedFirst: true } });
    return queued;
  }

  enqueueCorrection(corrected, original) {
    const content = this.outbox.composeCorrection(corrected, original);
    if (content == null) { this.outbox.stats.suppressedTier++; return { id: null, disposition: 'overbudget-suppressed' }; }
    return this.outbox.enqueue('correction', corrected.tier, corrected.id ?? null, content);
  }

  // Optional LLM enhancement: bounded, validated, fallback-honest. The result
  // may refine the headline/entities but never replaces deterministic scoring
  // inputs wholesale; taxonomy from LLM only ever narrows/validates.
  maybeLlmEnhance(eventId, evidenceLines) {
    if (!this.llm || !this.llm.available()) return;
    // invoke the expensive model layer only where it can matter: events with
    // at least medium tier potential. Noise/evergreen stays deterministic-only.
    const evNow = this.store.getEvent(eventId);
    if (!evNow || (evNow.tier !== 'medium' && evNow.tier !== 'high' && evNow.tier !== 'critical')) return;
    // memory gate: the small model peaks ~1.5-2 GiB; never start it when tight
    if (os.freemem() / 1073741824 < 3.5) {  // extraction is heavyweight on this machine (measured multi-GiB RSS); only run in genuinely idle windows
      try { this.store.updateEvent(eventId, { llmStatus: 'skipped' }); } catch {}
      return;
    }
    this.llm.extract(evidenceLines).then((res) => {
      const ev = this.store.getEvent(eventId);
      if (!ev) return;
      if (res.status !== 'ok') {
        this.store.updateEvent(eventId, { llmStatus: res.status === 'skipped' ? 'skipped' : 'fallback' });
        return;
      }
      const x = res.extraction;
      // accept only non-destructive refinements
      const fields = { llmStatus: 'ok' };
      if (x.eventType === 'evergreen-feature' || x.eventType === 'unclear') {
        // LLM disagrees on newsworthiness: do not delete the event, but record
        // the disagreement honestly in score meta
        fields.scoreMeta = { ...ev.scoreMeta, llmDisagreement: `model read as ${x.eventType}` };
      }
      if (x.headline && x.headline.length >= 15 && significantTokens(x.headline).length >= 3) {
        // use the cleaner model headline only when it overlaps the evidence —
        // guards against hallucinated replacements
        const overlap = significantTokens(x.headline).filter((t) => significantTokens(ev.canonicalHeadline).includes(t));
        if (overlap.length >= 2) {
          fields.canonicalHeadline = x.headline;
        }
      }
      if (x.isCorrection && ev.scoreMeta) {
        fields.scoreMeta = { ...(fields.scoreMeta || ev.scoreMeta), llmCorrectionSignal: true };
      }
      this.store.updateEvent(eventId, fields);
    }).catch(() => {
      try { this.store.updateEvent(eventId, { llmStatus: 'fallback' }); } catch {}
    });
  }
}

// Count independent sources: same-network channels don't stack confirmation.
function countIndependent(sources) {
  let count = 0;
  const used = [];
  for (const s of sources) {
    if (used.every((u) => independentOf(u, s))) {
      count++;
      used.push(s);
    }
  }
  return Math.max(count, 1);
}

// Honest canonical headline extraction: pick the most text-like fragment, not
// merely the longest — OCR noise fragments are symbol/digit-dense while real
// headlines are word-dense. No invention: the fragment is verbatim OCR.
function headlineFrom(ocrText) {
  const fragments = ocrText.split(/[|•]|\s{2,}/).map((f) => f.trim()).filter((f) => f.length > 8);
  if (!fragments.length) return ocrText.slice(0, 140);
  const quality = (f) => {
    const words = f.match(/[a-zA-Z]{3,}/g) || [];
    const letters = (f.match(/[a-zA-Z]/g) || []).length;
    const ratio = letters / Math.max(f.length, 1);
    // word count weighted, penalized by low alphabetic density and digit runs
    const digitPenalty = (f.match(/\d{3,}/g) || []).length * 0.5;
    return words.length * (0.4 + ratio) - digitPenalty;
  };
  fragments.sort((a, b) => quality(b) - quality(a));
  return fragments[0].slice(0, 160);
}

// Brand-token stripping: channel id parts of length<=4 (cna, cgtn, dw, nhk,
// bbc, abc, cnn, cnbc) plus a few explicit brands. Longer everyday words
// (sky, fox, profit) are NOT stripped — they are real vocabulary.
const BRAND_CACHE = new Map();
function brandTokens(channel) {
  if (BRAND_CACHE.has(channel)) return BRAND_CACHE.get(channel);
  const parts = String(channel).split('-').filter((p) => p.length <= 4 && /^[a-z]+$/.test(p));
  const extras = { 'al-jazeera': ['aljazeera', 'jazeera'], 'cnbc-international': ['cnbc'], 'cnbc-africa': ['cnbc'], 'nhk-world': ['nhk'], 'bbc-news': ['bbc'], 'sky-news': ['sky news'] };
  const all = [...parts, ...(extras[channel] || [])];
  const re = all.length ? new RegExp(`\\b(${all.map((p) => p.replace(/ /g, '\\s+')).join('|')})\\b`, 'gi') : null;
  BRAND_CACHE.set(channel, re);
  return re;
}

export { countIndependent, headlineFrom, isCorrectionText, brandTokens };
