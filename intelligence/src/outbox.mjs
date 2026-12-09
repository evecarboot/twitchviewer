// Discord webhook outbox. DRY-RUN BY DEFAULT: nothing is ever sent over the
// network unless BOTH a DPAPI-protected webhook secret exists AND the owner
// explicitly enables delivery in config. In dry-run, every would-be message is
// written to the local spool dir (with secrets redacted, though no secret is
// even decrypted in dry-run).
import fs from 'node:fs';
import {relatedOfficialRelease, publicSourceStatus} from './public-sources.mjs';
import {analyzeCase, explainTerms, verificationLabel, compactMarketMap} from './explain.mjs';
import {calendarNote} from './calendar.mjs';
import path from 'node:path';
import { utcNow, londonNow } from './clock.mjs';
import { redactSecret } from './util.mjs';

const TIER_RANK = { low: 0, medium: 1, high: 2, critical: 3 };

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
    let related = null;
    if (this.cfg.publicSources?.enabled) {
      try { related = relatedOfficialRelease(ev.canonicalHeadline); } catch {}
    }
    const mm = compactMarketMap(ev);
    const tierTag = ev.tier === 'critical' ? '🔴' : ev.tier === 'high' ? '🟠' : ev.tier === 'medium' ? '🟡' : '⚪';
    const verifShort = related
      ? 'matches official publication'
      : (ev.confirmationCount || 1) >= 2
        ? `multiple sightings, not fact-checked`
        : 'unverified single source';
    const lines = [];
    lines.push(`${tierTag} **Alert:** ${String(ev.canonicalHeadline || '').slice(0, 160)}`);
    // why it matters: 1-2 plain-English causal sentences, or honest unknown
    if (mm.established && mm.causal) {
      lines.push(`**Why it matters:** ${mm.causal}`);
    } else {
      lines.push(`**Why it matters:** Not established yet — ${mm.unknownReason || 'no verified economic connection in the evidence'}.`);
    }
    // exposure: specific instruments or honest none
    if (mm.exposures.length) {
      lines.push(`**Exposure:** ${mm.exposures.map((x) => x.instrument).join('; ')}`);
      lines.push(`**Direction:** ${mm.exposures.map((x) => `${x.instrument} ${x.direction} (${x.why})`).join('; ')} — conditional on verification, not a recommendation.`);
    } else {
      lines.push(`**Exposure:** none established — no specific instrument honestly linked.`);
      lines.push(`**Direction:** unknown — ${mm.unknownReason || 'insufficient verified evidence'} — not a recommendation.`);
    }
    // provenance footer: observed/published time, verification, source links <>
    const obsTime = ev.lastSeenAt || ev.updatedAt || ev.createdAt;
    let footer = `📺 ${(ev.sources || []).join(', ') || 'unknown'} · observed ${obsTime ? obsTime.slice(0, 16) + 'Z' : 'unknown'} · ${verifShort}`;
    if (related) footer += ` · ${related.name} <${related.url}> published ${related.publishedAt.slice(0, 16)}Z`;
    // economic-release calendar context: only when the event is macro/central-bank
    // relevant, and only when it fits the compact budget without truncation.
    const macroRelevant = (ev.taxonomy || []).some((t) => /central-bank|macro-release|inflation/.test(t));
    const calNote = macroRelevant ? calendarNote() : null;
    const bodySoFar = lines.join('\n');
    if (calNote && (bodySoFar + '\n' + calNote + '\n' + footer).length <= 880) lines.push(calNote);
    lines.push(footer);
    return lines.join('\n');
  }

  composeCorrection(ev, original) {
    return [
      `**✏️ CORRECTION**  ${ev.canonicalHeadline}`,
      `🕒 ${londonNow()}`,
      `📺 ${ev.sources.join(', ')} — corrects earlier observation: "${String(original?.canonicalHeadline || '').slice(0, 120)}"`,
      `_Confidence ${(ev.confidence * 100).toFixed(0)}% — not investment advice_`,
    ].join('\n');
  }

  composeDigest(items) {
    return this.composeReadableSummary(items, 'Market awareness digest', 'Since the previous digest');
  }

  composeBriefing(events, windowLabel) {
    return this.composeReadableSummary(events, '05:00 Morning briefing', windowLabel);
  }

  composeReadableSummary(events, heading, windowLabel) {
    const header = '**' + heading + '**\n' + londonNow() + '\n' + windowLabel;
    const footer = '\n\n_Broadcast reports are unverified. Market effects are conditional; no live prices connected. not investment advice._';
    const seen = new Set();
    const candidates = [];
    for (const ev of events) {
      if (ev.scoreMeta?.cleanHeadline !== true || ev.status === 'corrected' || ev.tier === 'low') continue;
      const headline = String(ev.canonicalHeadline || '').trim();
      if (headline.length < 18 || headline.length > 220 || /[|~^\[\]{}]/.test(headline)) continue;
      const key = headline.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seen.has(key)) continue;
      const c = analyzeCase(ev);
      if ((c.noMarketEstablished || !c.marketLines.length) && ev.tier === 'medium') continue;
      seen.add(key);
      candidates.push({ev, headline, c});
    }
    candidates.sort((a,b) => (TIER_RANK[b.ev.tier] || 0) - (TIER_RANK[a.ev.tier] || 0) || (b.ev.relevance || 0) - (a.ev.relevance || 0));
    const blocks = [];
    const limit = Math.min(3, this.cfg.discord.digestMaxItems || 3);
    for (const {ev, headline, c} of candidates) {
      if (blocks.length >= limit) break;
      const source = (ev.sources || []).join(', ') || 'source unknown';
      const observed = ev.lastSeenAt || ev.updatedAt || ev.createdAt;
      const verification = (ev.confirmationCount || 1) > 1 ? 'multiple sightings, unverified' : 'single-source, unverified';
      const explanation = c.noMarketEstablished || !c.marketLines.length ? 'No specific market impact established yet. Missing: ' + (c.missing.join('; ') || 'verified economic exposure') + '.' : c.marketLines.slice(0, 3).join(' ');
      const next = c.confirmLines[0] || 'Further reliable reporting.';
      const block = '**' + (blocks.length + 1) + '. ' + headline + '**\nSource: ' + source + ' (' + verification + ')' + (observed ? ', ' + observed.slice(0,16) + 'Z' : '') + '\nWhy it matters: ' + explanation + '\nWatch next: ' + next;
      if ((header + '\n\n' + [...blocks,block].join('\n\n') + footer).length > 1800) continue;
      blocks.push(block);
    }
    const body = blocks.length ? blocks.join('\n\n') : 'No qualifying events with readable evidence and a useful market connection. This does not mean markets are quiet; reports may have been excluded for insufficient evidence.';
    const omitted = events.length - blocks.length;
    return header + '\n\n' + body + (omitted > 0 ? '\n\n' + omitted + ' other observations omitted (unclear, repetitive, insufficient economic relevance or space limit).' : '') + footer;
  }

  // Queue an item. Tier policy per milestone: high/critical -> immediate;
  // medium -> digested periodically (NOT individually delivered); low ->
  // local store only (never leaves the machine even when enabled).
  enqueue(kind, tier, eventId, content, now = new Date()) {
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
    const id = this.store.insertOutbox({
      createdAt: now.toISOString(),
      kind,
      tier,
      eventId,
      payload: { content, disposition: 'immediate' },
      status: 'pending',
    });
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

