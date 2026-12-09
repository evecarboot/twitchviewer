// Discord webhook outbox. DRY-RUN BY DEFAULT: nothing is ever sent over the
// network unless BOTH a DPAPI-protected webhook secret exists AND the owner
// explicitly enables delivery in config. In dry-run, every would-be message is
// written to the local spool dir (with secrets redacted, though no secret is
// even decrypted in dry-run).
import fs from 'node:fs';
import {relatedOfficialRelease, publicSourceStatus} from './public-sources.mjs';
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

  // Compose the owner-facing alert message for an event. Format per milestone:
  // headline, timestamp, sources, confirmed/unconfirmed, why it matters,
  // affected assets/sectors (as exposure, never invented prices/directions),
  // conditional mechanisms + counterforces, timeframe, what to watch next.
  composeAlert(ev) {
    const confLabel = ev.confirmationCount >= 2
      ? `MULTIPLE BROADCAST SIGHTINGS (${ev.confirmationCount} source groups; not independently fact-checked)`
      : 'UNCONFIRMED (single source)';
    const lines = [];
    const tierTag = ev.tier === 'critical' ? '🔴 CRITICAL' : ev.tier === 'high' ? '🟠 HIGH' : ev.tier === 'medium' ? '🟡 medium' : '⚪ low';
    lines.push(`**${tierTag}**  ${ev.canonicalHeadline}`);
    lines.push(`🕒 ${londonNow()} (${utcNow().slice(0, 19)}Z)`);
    lines.push(`📺 Observed on: ${ev.sources.join(', ')} — ${confLabel}`);
    lines.push(`🏷️ ${ev.taxonomy.join(', ') || 'unclassified'}${ev.regions.length ? ' · ' + ev.regions.join(', ') : ''}`);
    if (ev.lastSeenAt || ev.updatedAt || ev.createdAt) lines.push('Screen observation (UTC): '+(ev.lastSeenAt || ev.updatedAt || ev.createdAt)+'; broadcast event time not independently verified.');
    const why = whyItMatters(ev);
    if (why) lines.push(`💡 Why it matters: ${why}`);
    const exposure = exposureLine(ev);
    if (exposure) lines.push(`📊 Exposure: ${exposure}`);
    const mech = mechanismLine(ev);
    if (mech) lines.push(`⚖️ ${mech}`);
    const horizon = ev.scoreMeta?.horizon;
    if (horizon) lines.push(`⏳ Timeframe: ${horizon}`);
    if(this.cfg.publicSources?.enabled){
      const related=relatedOfficialRelease(ev.canonicalHeadline);
      if(related) lines.push('Related official publication (not confirmation): '+related.name+' — '+related.title+' — published '+related.publishedAt+' — '+related.url);
      else lines.push('Official-source check: no strong, recent matching release found; broadcast report remains unverified.');
    }
    lines.push('Live market quotes and consensus: not connected; potential effects are conditional.');
    lines.push('Watch: official statements, independent reporting and actual market data before treating as fact.');
    lines.push(`_Local OCR observation — heuristic evidence score ${(ev.confidence * 100).toFixed(0)}% (${ev.scoreMeta.tierRationale || 'deterministic'}) — not investment advice_`);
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
    const lines = [`**📋 Digest — ${items.length} notable items**  🕒 ${londonNow()}`];
    for (const ev of items.slice(0, this.cfg.discord.digestMaxItems)) {
      const conf = ev.confirmationCount >= 2 ? 'multiple broadcast sightings, unverified' : 'single-source, unverified';
      lines.push(`• **${ev.canonicalHeadline.slice(0, 110)}** — ${ev.taxonomy.slice(0, 2).join(', ') || 'general'} · ${ev.sources.join('/')} · ${conf}`);
    }
    lines.push('_Unverified broadcast OCR; publication/event times may differ. not investment advice._');
    return lines.join('\n');
  }

  composeBriefing(events, windowLabel) {
    const lines = [`**🌅 05:00 Briefing — overnight scan**  🕒 ${londonNow()}`];
    lines.push(`_${windowLabel}_`);
    if (!events.length) {
      lines.push('No qualifying events captured overnight. Either quiet news or the wall/capture was not running — check status CLI if unexpected.');
    } else {
      const byTier = { critical: [], high: [], medium: [], low: [] };
      for (const ev of events) (byTier[ev.tier] || byTier.low).push(ev);
      for (const tier of ['critical', 'high', 'medium']) {
        if (!byTier[tier].length) continue;
        lines.push(`**${tier.toUpperCase()}**`);
        for (const ev of byTier[tier].slice(0, 6)) {
          lines.push(`• ${ev.canonicalHeadline.slice(0, 110)} _(${ev.sources.join('/')}, ${ev.confirmationCount >= 2 ? 'multiple sightings, unverified' : 'unconfirmed'})_`);
        }
      }
      lines.push(`_${events.length} events total; details in local store_`);
    }
    lines.push('_Unverified broadcast OCR; publication/event times may differ. not investment advice._');
    return lines.join('\n');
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

// Strict Discord webhook shape: https only, discord host, /api/webhooks/ path.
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

function whyItMatters(ev) {
  const t = ev.taxonomy;
  if (t.includes('central-banks')) return 'central bank policy drives rates, FX and equity discount rates globally';
  if (t.includes('macro-releases')) return 'macro data reprices rate expectations and cyclical exposure';
  if (t.includes('geopolitical-sanctions')) return 'geopolitical escalation can hit risk appetite, energy routes and trade-exposed sectors';
  if (t.includes('energy-supply')) return 'energy supply shocks feed inflation, input costs and terms of trade';
  if (t.includes('shipping')) return 'shipping disruption raises freight costs and supply-chain risk';
  if (t.includes('corporate-banks')) return 'corporate/banking stress can signal credit tightening and contagion risk';
  if (t.includes('weather')) return 'severe weather can disrupt agriculture, energy demand, insurance and logistics';
  if (t.includes('agriculture')) return 'agricultural supply affects food inflation and related commodities';
  if (t.includes('infrastructure')) return 'infrastructure failure can halt economic activity in affected regions';
  if (t.includes('tech')) return 'tech sector events move concentrated index weights and AI-capex narratives';
  return null;
}

function exposureLine(ev) {
  // Exposure mapping is structural (sector/asset class linkage), NEVER a
  // price claim or direction instruction.
  const parts = [];
  const t = ev.taxonomy;
  if (t.includes('central-banks')) parts.push('rates, FX, duration-sensitive equities');
  if (t.includes('macro-releases')) parts.push('broad indices, rate expectations, USD pairs');
  if (t.includes('energy-supply')) parts.push('crude/gas complex, energy equities, importer-vs-exporter FX');
  if (t.includes('geopolitical-sanctions')) parts.push('region-exposed equities, defense/energy, safe havens');
  if (t.includes('shipping')) parts.push('freight rates, importers, insurers');
  if (t.includes('agriculture')) parts.push('grain/soft commodities, food producers');
  if (t.includes('weather')) parts.push('insurers, agriculture, local utilities');
  if (t.includes('corporate-banks')) parts.push('banking sector, credit spreads');
  if (t.includes('tech')) parts.push('megacap tech, semis, index concentration');
  return parts.length ? [...new Set(parts)].join('; ') : null;
}

function mechanismLine(ev) {
  // Conditional mechanisms + counterforces — honest two-sided framing.
  const t = ev.taxonomy;
  if (t.includes('central-banks')) {
    const h=String(ev.canonicalHeadline||'').toLowerCase();
    const cut=/\b(emergency (?:interest )?rate cut|cuts? (?:its |the |interest |policy |benchmark )*rates?|rate cut|lowers? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
    const hike=/\b(emergency (?:interest )?rate hike|rate hike|raises? (?:its |the |interest |policy |benchmark )*rates?|hikes? (?:its |the |interest |policy |benchmark )*rates?)\b/.test(h);
    const uncertain=/\b(expected|expects|forecast|could|may|might|whether|weighs|considers|calls for|urges|rumou?r|pressure|preview|no rate cut|not cut|unlikely)\b/.test(h)||h.includes('?');
    if(cut&&!hike&&!uncertain) return 'If the reported rate cut is accurate and surprises markets: local short-term yields and currency may fall; duration assets may benefit. If the cut signals financial stress, bank and broad equity prices may weaken instead.';
    if(hike&&!cut&&!uncertain) return 'If the reported hike is accurate and surprises markets: local short-term yields and currency may rise; rate-sensitive equities may weaken. Prior pricing and recession concerns can offset these moves.';
    return 'Policy direction or surprise is not established by this evidence. Check the official decision, guidance and expectations before inferring a market direction.';
  }
  if (t.includes('energy-supply')) {
    const h=String(ev.canonicalHeadline||'').toLowerCase();
    const disruption=/\b(shutdown|shuts|halted|disruption|outage|supply cut|output cut|embargo|blocked|closed)\b/.test(h);
    const recovery=/\b(resumes|resumed|reopens|reopened|restored|increases output|production rises|supply increase)\b/.test(h);
    if(disruption&&!recovery)return 'If the reported disruption materially cuts supply, relevant crude or gas prices may rise and importers may face higher costs. Spare capacity, inventories or weaker demand could offset this.';
    if(recovery&&!disruption)return 'If the reported recovery adds meaningful supply, relevant energy prices may face downward pressure. Demand, inventories and remaining disruptions could offset this.';
    return 'Energy markets may be exposed; net supply impact and market direction are not established by the headline.';
  }
  if (t.includes('geopolitical-sanctions')) return 'IF escalation -> risk-off, energy/defense bid; BUT diplomatic off-ramps frequently reverse moves fast';
  if (t.includes('macro-releases')) return 'Direction depends on actual-vs-expected — expectation evidence currently unknown';
  if (t.includes('weather')) return 'IF severe disruption -> localized supply/insurance impact; BUT macro impact usually limited unless energy/agriculture hubs hit';
  if (t.includes('corporate-banks')) return 'IF systemic -> credit tightening spiral risk; BUT idiosyncratic cases often stay contained';
  return null;
}
