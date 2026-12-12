const chr10=String.fromCharCode(10);
// Discord webhook outbox. DRY-RUN BY DEFAULT: nothing is ever sent over the
// network unless BOTH a DPAPI-protected webhook secret exists AND the owner
// explicitly enables delivery in config. In dry-run, every would-be message is
// written to the local spool dir (with secrets redacted, though no secret is
// even decrypted in dry-run).
import fs from 'node:fs';
import {relatedOfficialRelease, publicSourceStatus} from './public-sources.mjs';
import {analyzeCase, explainTerms, verificationLabel, compactMarketMap} from './explain.mjs';
import {headlineMatchesRateAssessment,headlineMatchesCpiAssessment,headlineMatchesUkCpiAssessment} from './release-surprise.mjs';
import path from 'node:path';
import { utcNow, londonNow } from './clock.mjs';
import { redactSecret } from './util.mjs';
import { buildEventIdentity, identitiesCompatible, identityStrength, materialEvidenceVersion } from './event-identity.mjs';
import { sessionsForText, compactSessionNote } from './market-sessions.mjs';
import { researchEvidenceCompatible } from './research-compat.mjs';

const TIER_RANK = { low: 0, medium: 1, high: 2, critical: 3 };

function fmtPct(v) {
  if (!Number.isFinite(v)) return null;
  return `${+v.toFixed(3)}%`;
}

// Compact numeric provenance for the headline line. It is derived only from an
// exact same-release assessment already attached to the event — never from a
// generic "latest Fed release" note, which could be stale or unrelated.
export function releaseNumbersTag(rs, headline) {
  if (!rs?.applicable || !rs.exactIdentity || !rs.officialActual || !Number.isFinite(rs.actualValue)) return null;
  const actual = fmtPct(rs.actualValue);
  if(rs.indicator==='cpi-all-items-yoy'){
    if(rs.currency==='GBP'||rs.region==='UK'){if(!headlineMatchesUkCpiAssessment(rs,headline))return null}else if(!headlineMatchesCpiAssessment(rs,headline))return null;
    const pts=Number.isFinite(rs.diffBp)?((rs.diffBp>0?'+':'')+(Math.round((rs.diffBp/100)*100)/100)+'pt'):null;
    const mon=rs.referencePeriod?new Date(Date.UTC(Number(rs.referencePeriod.slice(0,4)),Number(rs.referencePeriod.slice(5,7))-1,1)).toLocaleString('en',{month:'short',timeZone:'UTC'})+' '+rs.referencePeriod.slice(0,4):null;
    return ['official actual '+actual,Number.isFinite(rs.forecastValue)?'forecast '+fmtPct(rs.forecastValue):'forecast unknown',pts?'actual-minus-forecast '+pts:null,mon].filter(Boolean).join(', ');
  }
  if (!headlineMatchesRateAssessment(rs, headline)) return null;
  const parts = [`official actual ${actual}`];
  parts.push(Number.isFinite(rs.forecastValue) ? `forecast ${fmtPct(rs.forecastValue)}` : 'forecast unknown');
  if (Number.isFinite(rs.previousValue)) parts.push(`prior ${fmtPct(rs.previousValue)}`);
  const basis = rs.rateBasis === 'target-range-midpoint' ? ' — midpoint' : '';
  return parts.join(', ') + basis;
}

export class Outbox {
  constructor(cfg, store, secrets, log = () => {}) {
    this.cfg = cfg;
    this.store = store;
    this.secrets = secrets;
    this.log = log;
    this.stats = { spooled: 0, sent: 0, failed: 0, suppressedRate: 0, suppressedTier: 0, retries: 0 };
  }

  deliveryActive() {
    return !!(this.cfg.discord.deliveryEnabled && this.cfg.discord.webhookConfigured && this.secrets.hasWebhook());
  }

  // Compose the owner-facing alert in the mandatory compact four-field format:
  // **Alert** / **Why it matters** / **Exposure** / **Direction** — target
  // 600-800 characters, conditional direction per instrument, no score jargon,
  // no repetitive caveats, uncertainty retained, no live price claims.
  composeAlert(ev) {
    return this.compactBlock(ev, true);
  }

  // STRICT owner-mandated layout: exactly four visible lines —
  //   **Headline:** clean specific headline; severity + brief source/unverified
  //                 marker on same line; optional ONE <url> inline if it fits
  //   **Meaning:**  ONE short plain-English causal sentence (mechanism+effect+why)
  //   **Assets:**   only actually relevant names/tickers, max 3
  //   **Direction:** each asset aligned with ↑/↓/↔/? — always conditional,
  //                  never observed moves, never a trade signal
  // Aim 200-350 chars; hard cap 450 including any provenance link. No footer
  // line, no scoring, no repeated caveats. Never cut a number, essential
  // condition, or asset/direction pair — drop whole assets or suppress instead.
  compactBlock(ev, withSeverity = false, opts = {}) {
    const mm = compactMarketMap(ev);
    const headline = String(ev.canonicalHeadline || '').replace(/[\r\n]+/g, ' ').replace(/\s*\([^()]*$/, '').trim();
    if (!headline || headline.length > 160) return null;
    const short = (s, n) => {
      s = String(s || '').trim();
      if (s.length <= n) return s;
      const cut = s.slice(0, n - 1);
      return cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 22)).trimEnd() + '…';
    };
    const label = (s) => s.replace(/^the /i, '').replace('British pound', 'GBP').replace('US dollar', 'USD').replace(/^euro$/, 'EUR').replace('US government bonds (Treasuries)', 'Treasuries').replace('UK government bonds (gilts)', 'gilts').replace('euro-area government bonds', 'euro-area bonds').replace('crude oil (Brent/WTI)', 'Brent/WTI oil');
    const arrow = (d) => d === 'potentially bullish' || d === 'reported higher' ? '↑' : d === 'potentially bearish' || d === 'reported lower' ? '↓' : d === 'mixed' ? '↔' : '?';
    const exposure = mm.exposures.filter((x) => !/shipping insurance\/freight/.test(x.instrument)).slice(0, 3);
    const sessionAsOf = opts.asOf || new Date();
    const sessionKeysText = [headline, ...exposure.map((x) => x.instrument)].join(' ');
    const sessionNote = exposure.some((x) => String(x.direction).startsWith('reported')) ? '' : compactSessionNote(sessionsForText(sessionKeysText, sessionAsOf), { max: 52 });
    const sev = withSeverity ? (ev.tier === 'critical' ? '🔴 ' : ev.tier === 'high' ? '🟠 ' : '') : '';
    const research = researchEvidenceCompatible(ev, ev.scoreMeta?.research) ? ev.scoreMeta.research : null;
    const nativeOfficial = ev.scoreMeta?.sourceNative?.official === true;
    const marker = nativeOfficial && research?.status === 'related-authority-report'
      ? (research.source === 'boe-official-iadb' ? 'official BoE evidence' : research.source === 'ons-official-timeseries' ? 'official ONS evidence' : 'official source-native evidence')
      : research?.status === 'related-authority-report'
      ? `related to ${research.sourceName || research.source}; unverified`
      : research?.status === 'corroborated-by-broadcaster'
        ? `consistent with ${research.sourceName || research.source} reporting — not independent`
        : (ev.confirmationCount || 1) > 1 ? 'reported, multiple sightings — unverified' : 'reported, unverified';
    // meaning: exactly one sentence — first sentence of the causal chain
    let meaning = '';
    if (mm.established) {
      const sentences = String(mm.causal || '').split(/(?<=[.])\s/).filter(Boolean);
      meaning = sentences.find((x) => /expect|surprise|because|since|fear|if\b/i.test(x)) || sentences[0] || '';
    }
    if (!meaning || meaning.length < 25) meaning = mm.unknownReason ? 'Economic impact unclear — ' + mm.unknownReason + '.' : 'Economic impact unclear from current evidence.';
    // verified exact-release numbers: brief inline tag only when phase-2
    // identity validation attached official actual evidence to THIS event.
    const resTag = releaseNumbersTag(ev.scoreMeta?.releaseSurprise, headline);
    let related = null;
    if (this.cfg.publicSources?.enabled) { try { related = relatedOfficialRelease(headline); } catch {} }
    const source = (ev.sources || [])[0] || 'unknown';

    const releaseExtra = resTag && resTag.length <= 85 ? ` (${resTag})` : '';
    // budget assembly: exact-release numbers are reserved before assets; reduce
    // asset count before ever cutting inside a pair
    for (let keep = exposure.length; keep >= (exposure.length ? 1 : 0); keep--) {
      const names = exposure.slice(0, keep).map((x) => label(x.instrument));
      const dirs = exposure.slice(0, keep).map((x) => `${label(x.instrument)} ${arrow(x.direction)}${String(x.direction).startsWith('reported') ? ' reported' : ''}`);
      const hLine = `**Headline:** ${sev}${opts.headlinePrefix || ''}${headline} (${source}, ${marker})`;
      const mLine = `**Meaning:** ${meaning}`;
      const aLine = `**Assets:** ${names.length ? names.join(', ') : 'none established'}`;
      const sessionSuffix = sessionNote ? `; ${sessionNote}` : '';
      const moveSession = research?.claimSupport?.marketMove?.sessionContext;
      const allReported = dirs.length && dirs.every((x) => x.includes(' reported'));
      const moveSessionTail = allReported ? { 'after-hours': ' — reported after-hours, not advice', 'pre-market': ' — reported pre-market, not advice', 'opening-auction': ' — reported in opening auction, not advice', 'closing-auction': ' — reported in closing auction, not advice', 'regular-intraday-indicative': ' — reported intraday, not advice' }[moveSession] || null : null;
      const dLine = `**Direction:** ${dirs.length ? dirs.join(' · ') + (moveSessionTail || ' — conditional, not advice') + sessionSuffix : '? unknown — insufficient evidence, not advice' + sessionSuffix}`;
      let lines = [hLine, mLine, aLine, dLine];
      let total = lines.join('\n').length + releaseExtra.length;
      // optional inline provenance extras, only while they fit
      const extras = [];
      if (releaseExtra) extras.push({text: releaseExtra, line: 0});
      const linkUrl = ["related-authority-report","corroborated-by-broadcaster"].includes(research?.status) ? research.url : related?.url;
      if (linkUrl) extras.push({text: ` <${linkUrl}>`, line: 0});
      for (const ex of extras) {
        if (ex.text === releaseExtra) {
          lines[ex.line] += ex.text;
        } else if (total + ex.text.length <= 445) {
          lines[ex.line] += ex.text;
          total += ex.text.length;
        }
      }
      if (total <= 450) return lines.join('\n');
      if (keep === 0) {
        // even bare structure does not fit — shorten meaning once, never mid-number
        // Do not cut a causal condition to make a message fit.
        return null; // suppress rather than truncate essential content
      }
    }
    return null;
  }

  composeCorrection(ev, original) {
    // strict four-line correction, same budget discipline as alerts:
    // no scoring jargon, no raw OCR echo, truncated numerals never propagated
    const headline = String(ev.canonicalHeadline || '').replace(/[(‘’“”][^)s]*s*d[^)s]*s*$/,'').slice(0, 110);
    const mm = compactMarketMap(ev);
    const assets = mm.established && mm.exposures.length
      ? mm.exposures.slice(0, 3).map((x) => x.instrument.split(' (')[0]).join(', ')
      : 'none established';
    const dir = mm.established && mm.exposures.length
      ? mm.exposures.slice(0, 3).map((x) => {
          const arrow = x.direction.includes('bearish') ? '↓' : x.direction.includes('bullish') ? '↑' : x.direction === 'mixed' ? '↔' : '?';
          return `${x.instrument.split(' (')[0]} ${arrow}`;
        }).join(' · ') + ' — conditional, not advice'
      : '? unknown — conditional, not advice';
    const lines = [
      `**Correction:** ${headline}`,
      `**Meaning:** This replaces an earlier alert — the broadcaster corrected its report. Treat the earlier version as withdrawn.`,
      `**Assets:** ${assets}`,
      `**Direction:** ${dir}`,
    ];
    let content = lines.join('\n');
    if (content.length > 450) {
      content = [lines[0].slice(0, 160), lines[1], '**Assets:** none established', '**Direction:** ? unknown — conditional, not advice'].join('\n');
      if (content.length > 450) return null;
    }
    return content;
  }

  composeDigest(items) {
    return this.composeDigestDetailed(items).content;
  }

  composeDigestDetailed(items) {
    return this.composeReadableSummaryDetailed(items, 'Market awareness digest', 'Since the previous digest', 'digest');
  }

  composeBriefing(events, windowLabel) {
    return this.composeBriefingDetailed(events, windowLabel).content;
  }

  composeBriefingDetailed(events, windowLabel) {
    return this.composeReadableSummaryDetailed(events, '05:00 Morning briefing', windowLabel, 'briefing');
  }

  composeReadableSummary(events, heading, windowLabel) {
    return this.composeReadableSummaryDetailed(events, heading, windowLabel, /briefing/i.test(heading) ? 'briefing' : 'digest').content;
  }

  // Semantic grouping happens inside every summary and again against durable
  // delivery identity. Malformed legacy rows stay in the event table as owner
  // history, but they are not selectable as market items.
  composeReadableSummaryDetailed(events, heading, windowLabel, summaryKind = 'digest') {
    const header = '**' + heading + '** · ' + londonNow();
    const maxItems = Math.min(3, this.cfg.discord.digestMaxItems || 3);
    const prepared = [];
    for (const ev of events || []) {
      if (ev.scoreMeta?.cleanHeadline !== true || ev.status === 'corrected' || ev.tier === 'low') continue;
      const h = String(ev.canonicalHeadline || '').trim();
      if (h.length < 18 || h.length > 220 || /[|~^\[\]{}]/.test(h)) continue;
      const mm = compactMarketMap(ev);
      if (!mm.established || !mm.exposures.length) continue;
      const identity = ev.eventIdentity || buildEventIdentity(ev);
      if (identity.malformed) continue;
      prepared.push({ ev, identity, strength: identityStrength(identity, ev) + (TIER_RANK[ev.tier] || 0) * 20 + (ev.relevance || 0) });
    }
    prepared.sort((a, b) => b.strength - a.strength);
    const groups = [];
    for (const item of prepared) {
      const group = groups.find((g) => identitiesCompatible(g.identity, item.identity));
      if (!group) groups.push(item);
      else if (item.strength > group.strength) Object.assign(group, item);
    }
    const blocks = [];
    const identities = [];
    for (const item of groups) {
      if (blocks.length >= maxItems) break;
      const since = new Date(Date.now() - 45 * 86400000).toISOString();
      const priorAlertOrDigest = typeof this.store.compatibleIdentityDelivery === 'function'
        ? this.store.compatibleIdentityDelivery(item.identity, ['alert', 'digest'], since)
        : null;
      // Periodic digests do not recap the same unchanged occurrence every 3h.
      // The owner-enabled morning briefing may recap, but must label it as earlier news.
      if (summaryKind === 'digest' && priorAlertOrDigest) continue;
      const priorAny = typeof this.store.compatibleIdentityDelivery === 'function'
        ? this.store.compatibleIdentityDelivery(item.identity, ['alert', 'digest', 'briefing'], since)
        : null;
      const prefix = summaryKind === 'briefing' && priorAny ? 'earlier news — ' : '';
      const block = this.compactBlock(item.ev, false, { headlinePrefix: prefix });
      if (block == null || block.length > 450) continue;
      if ((header + '\n\n' + [...blocks, block].join('\n\n')).length > 1850) continue;
      blocks.push(block);
      identities.push({ identity: item.identity, eventId: item.ev.id ?? null, evidenceVersion: item.ev.evidenceVersion || materialEvidenceVersion(item.identity) });
    }
    return {
      content: header + '\n\n' + (blocks.length ? blocks.join('\n\n') : 'No qualifying events with a clear market connection.') + '\n\n_Conditional analysis; not investment advice._',
      identities,
    };
  }

  // Queue an item. Tier policy per milestone: high/critical -> immediate;
  // medium -> digested periodically (NOT individually delivered); low ->
  // local store only (never leaves the machine even when enabled).
  enqueue(kind, tier, eventId, content, now = new Date(), identityRecords = [], kvEntries = [], digestUpdates = null) {
    if (tier === 'low' && (kind === 'alert' || kind === 'correction')) {
      this.stats.suppressedTier++;
      return { id: null, disposition: 'local-only' };
    }
    if ((kind === 'alert' || kind === 'correction') && TIER_RANK[tier] < TIER_RANK[this.cfg.discord.immediateMinTier]) {
      // medium items are covered by the periodic digest of medium events —
      // no individual outbox entry, regardless of delivery mode
      this.stats.suppressedTier++;
      return { id: null, disposition: 'digest-deferred' };
    }
    let eventIdentityRecord = null;
    if ((kind === 'alert' || kind === 'correction') && eventId != null && typeof this.store.getEvent === 'function') {
      const ev = this.store.getEvent(eventId);
      const identity = ev?.eventIdentity || (ev ? buildEventIdentity(ev) : null);
      if (kind === 'alert' && identity && typeof this.store.compatibleIdentityDelivery === 'function') {
        const since = new Date(Date.now() - 45 * 86400000).toISOString();
        const prior = this.store.compatibleIdentityDelivery(identity, ['alert', 'digest', 'briefing'], since);
        if (prior) return { id: null, disposition: 'duplicate-identity-suppressed', duplicateOf: prior.id };
      }
      if (identity) {
        eventIdentityRecord = {
          identity,
          evidenceVersion: ev.evidenceVersion || materialEvidenceVersion(identity),
          eventId,
        };
      }
    }
    const records = [];
    if (eventIdentityRecord) records.push({ ...eventIdentityRecord, kind });
    for (const rec of identityRecords || []) {
      if (rec?.identity) records.push({ ...rec, kind, evidenceVersion: rec.evidenceVersion || materialEvidenceVersion(rec.identity) });
    }
    const item = {
      createdAt: now.toISOString(), kind, tier, eventId,
      payload: { content, disposition: 'immediate' }, status: 'pending',
    };
    const id = typeof this.store.insertOutboxWithIdentity === 'function'
      ? this.store.insertOutboxWithIdentityAndKv(item, records, kvEntries, digestUpdates)
      : this.store.insertOutbox(item);
    return { id, disposition: 'immediate' };
  }

  // Process pending outbox items. In dry-run (default) writes spool files.
  // Network sending happens ONLY when delivery is fully enabled and configured.
  async process({ transport } = {}) {
    const now = new Date().toISOString();
    const items = this.store.pendingOutbox(now, 10);
    const results = [];
    for (const item of items) {
      // rate limiting (counts both spooled and sent — honest budget)
      const hourAgo = new Date(Date.now() - 3600000).toISOString();
      const recentCount = this.store.outboxCountSince(['sent', 'spooled'], hourAgo);
      if (recentCount >= this.cfg.discord.rateLimitPerHour) {
        this.stats.suppressedRate++;
        this.store.updateOutbox(item.id, { status: 'suppressed', lastError: 'rate-limit' });
        results.push({ id: item.id, action: 'suppressed-rate' });
        continue;
      }
      if (!this.deliveryActive()) {
        // DRY RUN: write spool file, never network.
        const file = this.writeSpool(item);
        this.store.updateOutbox(item.id, { status: 'spooled', sentAt: now });
        if (typeof this.store.updateIdentityDeliveryStatus === 'function') this.store.updateIdentityDeliveryStatus(item.id, 'spooled');
        this.stats.spooled++;
        results.push({ id: item.id, action: 'spooled', file });
      } else {
        const res = await this.send(item, transport);
        results.push({ id: item.id, action: res.ok ? 'sent' : 'failed', error: res.error });
      }
    }
    return results;
  }

  writeSpool(item) {
    const dir = this.cfg.discord.dryRunSpoolDir;
    fs.mkdirSync(dir, { recursive: true });
    const name = `${item.created_at.replace(/[:.]/g, '-')}-${item.kind}-${item.id}.txt`;
    const file = path.join(dir, name);
    const body = [
      `DRY-RUN SPOOL — no network delivery was attempted`,
      `created: ${item.created_at}  kind: ${item.kind}  tier: ${item.tier}`,
      ``,
      item.payload.content,
      ``,
    ].join('\n');
    fs.writeFileSync(file, body);
    return file;
  }

  // Real network send. transport injectable for tests (mock). Webhook secret is
  // decrypted at send-time only and redacted from every log/error path.
  async send(item, transport) {
    const webhook = await this.secrets.decryptWebhook();
    if (!webhook) {
      this.store.updateOutbox(item.id, { status: 'failed', lastError: 'webhook-secret-missing', attempts: item.attempts + 1 });
      return { ok: false, error: 'webhook-secret-missing' };
    }
    // strict webhook validation at send time: https, discord host, webhook path.
    // Never send to an arbitrary URL even if the secret store were tampered with.
    if (!validWebhookUrl(webhook)) {
      this.store.updateOutbox(item.id, { status: 'dead', lastError: 'webhook-url-invalid', attempts: item.attempts + 1 });
      return { ok: false, error: 'webhook-url-invalid' };
    }
    const doSend = transport || defaultTransport;
    try {
      // allowed_mentions parse-empty: alerts never ping users/roles/everyone
      // even if OCR text happens to contain @-like tokens.
      const res = await doSend(webhook, { content: discordNoPreview(item.payload.content), allowed_mentions: { parse: [] }, flags: 4 });
      if (res.ok) {
        this.store.updateOutbox(item.id, { status: 'sent', sentAt: new Date().toISOString(), attempts: item.attempts + 1 });
        this.stats.sent++;
        return { ok: true };
      }
      // retryable: 429 and 5xx with bounded backoff; cap attempts at 5
      const retryable = res.status === 429 || (res.status >= 500 && res.status < 600);
      const attempts = item.attempts + 1;
      if (retryable && attempts < 5) {
        const retryAfterMs = res.retryAfterMs || Math.min(60000 * 2 ** attempts, 15 * 60000);
        const next = new Date(Date.now() + retryAfterMs).toISOString();
        this.store.updateOutbox(item.id, { status: 'failed', attempts, nextRetryAt: next, lastError: redactSecret(`http ${res.status}`, webhook) });
        this.stats.retries++;
        return { ok: false, error: `http ${res.status}`, retry: true };
      }
      this.store.updateOutbox(item.id, { status: 'dead', attempts, lastError: redactSecret(`http ${res.status}`, webhook) });
      this.stats.failed++;
      return { ok: false, error: `http ${res.status}` };
    } catch (err) {
      const attempts = item.attempts + 1;
      const safeMsg = redactSecret(String(err.message || err).slice(0, 120), webhook);
      if (attempts < 5) {
        const next = new Date(Date.now() + Math.min(60000 * 2 ** attempts, 15 * 60000)).toISOString();
        this.store.updateOutbox(item.id, { status: 'failed', attempts, nextRetryAt: next, lastError: safeMsg });
        this.stats.retries++;
      } else {
        this.store.updateOutbox(item.id, { status: 'dead', attempts, lastError: safeMsg });
        this.stats.failed++;
      }
      return { ok: false, error: safeMsg };
    }
  }
}

// Strip truncation artifacts from evidence echo: unbalanced-open brackets to
// end, and dangling partial numeric tokens at the tail. Never completes or
// repairs numerals — uncertain fragments are simply omitted.
export function echoSafe(headline) {
  let s = String(headline || '').slice(0, 180);
  const open = s.lastIndexOf('(');
  if (open > s.lastIndexOf(')')) s = s.slice(0, open);
  s = s.replace(/[\s\-–—:;,]+\d{0,4}\s*$/, '').replace(/\s+\S{1,2}$/, (m) => (/\d/.test(m) ? '' : m));
  return s.trimEnd();
}

export function discordNoPreview(content) {
  const wrapped = String(content ?? '').replace(/<https?:\/\/[^\s<>]+>|https?:\/\/[^\s<>]+/gi, value => {
    if (value.startsWith('<')) return value;
    const url = value.replace(/[.,;!?]+$/, '');
    return '<' + url + '>' + value.slice(url.length);
  });
  if (wrapped.length <= 1990) return wrapped;
  let end = wrapped.slice(0, 1989);
  const open = end.lastIndexOf('<');
  if (open > end.lastIndexOf('>') && /^<https?:\/\//i.test(end.slice(open))) end = end.slice(0, open);
  return end.trimEnd() + '…';
}

export function validWebhookUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (!/^(canary\.|ptb\.)?(discord|discordapp)\.com$/.test(u.hostname)) return false;
    if (!/^\/api\/webhooks\/\d+\/[\w-]+/.test(u.pathname)) return false;
    return true;
  } catch { return false; }
}

// Default HTTPS transport — used only when delivery is genuinely enabled.
// redirect:'error' — a webhook must never be silently redirected elsewhere.
async function defaultTransport(webhookUrl, body) {
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  let retryAfterMs = null;
  if (res.status === 429) {
    const ra = res.headers.get('retry-after');
    if (ra) retryAfterMs = Math.min(parseFloat(ra) * 1000 || 5000, 15 * 60000);
    try {
      const j = await res.json();
      if (j.retry_after) retryAfterMs = Math.min(j.retry_after * 1000, 15 * 60000);
    } catch {}
  }
  return { ok: res.status >= 200 && res.status < 300, status: res.status, retryAfterMs };
}

