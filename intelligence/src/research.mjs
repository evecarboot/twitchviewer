// Bounded evidence retrieval: fetch a linked article from an already-approved
// feed item, under strict resource and safety limits. Fetched content is
// UNTRUSTED inert data — it is never executed, never treated as instructions,
// and only plain extracted text with provenance is returned.
//
// Hard bounds (all non-configurable by fetched content):
//  - hosts: exactly the hosts of the fixed source allowlist — nothing else
//  - https only, no userinfo, no non-default ports
//  - redirects: 'error' — never followed (a redirect to an unverifiable host
//    would defeat the allowlist; same-host redirects are rare enough to skip)
//  - timeout 8s, body cap 256 KiB, one in-flight fetch per host at a time
//  - results cached 30 minutes keyed by URL; failures cached 5 minutes
//  - HTML stripped to text; script/style/noscript contents removed entirely
import fs from 'node:fs';
import path from 'node:path';
import {paths} from './paths.mjs';
import {SOURCES} from './public-sources.mjs';
import {analyzeRateHeadline} from './rate-evidence.mjs';
import {weatherClaimSupport} from './weather-evidence.mjs';
import {parseMarketMoveHeadline,marketMoveClaimSupport,issuerPolicyClaimSupport} from './market-evidence.mjs';
import {eventSessionTiming} from './market-sessions.mjs';
import {securityThreatClaimSupport} from './security-evidence.mjs';

const ALLOWED_HOSTS = new Set(SOURCES.flatMap((s) => [s.host,...(s.articleHosts||[])]));
const BODY_CAP = 256 * 1024;
const TIMEOUT_MS = 8000;
const CACHE_TTL = 30 * 60000;
const FAIL_TTL = 5 * 60000;

const cacheFile = () => path.join(paths.root, 'research-cache.json');

function readCache() {
  try {
    const v = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    return v.version === 1 && typeof v.entries === 'object' ? v : {version: 1, entries: {}};
  } catch {
    return {version: 1, entries: {}};
  }
}
function writeCache(c) {
  try {
    fs.mkdirSync(paths.root, {recursive: true});
    const tmp = cacheFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(c));
    fs.renameSync(tmp, cacheFile());
  } catch { /* cache is best-effort */ }
}

// Validate a candidate URL against the allowlist. Returns normalized href or null.
export function allowedArticleUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!ALLOWED_HOSTS.has(u.hostname)) return null;
    if (u.href.length > 500) return null;
    return u.href;
  } catch {
    return null;
  }
}

// Strip HTML to inert plain text. Scripts/styles/noscript removed wholesale;
// all tags dropped; entities decoded; control characters removed. The result
// is DATA — callers must never interpret it as instructions.
export function htmlToText(html) {
  const ctrl = /[\u0000-\u001f\u007f]/g;
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (x, e) => ({amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' '})[e] || ' ')
    .replace(ctrl, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);
}

const inFlightPerHost = new Set();

// Fetch one allowlisted article with all bounds enforced.
// Returns {ok, url, host, fetchedAt, text?, chars?, error?, fromCache}.
export async function fetchArticle(rawUrl, fetcher = fetch) {
  const url = allowedArticleUrl(rawUrl);
  if (!url) return {ok: false, url: String(rawUrl).slice(0, 120), error: 'url-not-allowlisted'};
  const host = new URL(url).hostname;
  const cache = readCache();
  const hit = cache.entries[url];
  const now = Date.now();
  if (hit && now - hit.at < (hit.ok ? CACHE_TTL : FAIL_TTL)) return {...hit.result, fromCache: true};
  if (inFlightPerHost.has(host)) return {ok: false, url, error: 'host-busy'};
  inFlightPerHost.add(host);
  let result;
  try {
    const res = await fetcher(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {'User-Agent': 'TwitchViewerIntelligence/1.0 (local reader)', 'Accept': 'text/html,*/*'},
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const reader = res.body.getReader();
    const chunks = [];
    let n = 0;
    try {
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        n += value.length;
        if (n > BODY_CAP) throw new Error('body-cap-exceeded');
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const text = htmlToText(Buffer.concat(chunks).toString('utf8'));
    if (text.length < 200) throw new Error('insufficient-text');
    result = {ok: true, url, host, fetchedAt: new Date().toISOString(), text, chars: text.length};
  } catch (e) {
    result = {ok: false, url, host, fetchedAt: new Date().toISOString(), error: String(e && e.message || e).slice(0, 120)};
  } finally {
    inFlightPerHost.delete(host);
  }
  cache.entries[url] = {at: now, ok: result.ok, result};
  // bound cache growth: keep newest 200 entries
  const keys = Object.keys(cache.entries);
  if (keys.length > 200) {
    const sorted = keys.sort((a, b) => cache.entries[b].at - cache.entries[a].at);
    for (const k of sorted.slice(200)) delete cache.entries[k];
  }
  writeCache(cache);
  return result;
}

// ---------------------------------------------------------------------------
// Production wiring: verify broadcast events against approved-source articles.
// Identity-first: the article must actually mention the same actor/action/place
// tokens as the event headline. Broadcasters can only corroborate (wire-copy
// risk); official/disaster sources can genuinely verify. Never sends anything
// outbound except the fixed allowlisted GET; text is inert data.

const stopWords = new Set('the and for from with that this will says said news after before more than today into about over under amid against during breaking watch live update as on in to by of at it its'.split(' '));
// Canonicalisation is only a candidate-retrieval aid. Typed claim validation
// below still has to prove asset/action/actor; aliases never corroborate by themselves.
const tokenAlias = new Map(Object.entries({
  stocks:'equity',stock:'equity',equities:'equity',shares:'equity',share:'equity',
  bonds:'bond',treasuries:'bond',treasury:'bond',gilts:'bond',gilt:'bond',
  plunge:'down-move',plunges:'down-move',plunged:'down-move',falls:'down-move',fall:'down-move',fell:'down-move',drops:'down-move',drop:'down-move',dropped:'down-move',slump:'down-move',slumps:'down-move',slumped:'down-move',tumble:'down-move',tumbles:'down-move',tumbled:'down-move',
  rally:'up-move',rallies:'up-move',rallied:'up-move',rises:'up-move',rise:'up-move',rose:'up-move',gains:'up-move',gain:'up-move',gained:'up-move',surge:'up-move',surges:'up-move',surged:'up-move',jump:'up-move',jumps:'up-move',jumped:'up-move',
  concerns:'concern',concern:'concern',mount:'concern-mount',mounted:'concern-mount',mounting:'concern-mount',worries:'concern',worry:'concern',fears:'concern',fear:'concern',
  artificial:'ai',intelligence:'ai',ai:'ai',
}));
const sigTokens = (s) => [...new Set((String(s).toLowerCase().match(/[a-z]{2,}/g) || [])
  .filter((w) => !stopWords.has(w))
  .map((w) => tokenAlias.get(w) || w))];
const tokenSignature = (s) => sigTokens(s).sort().join(' ');

// Match an event headline to the best approved-feed item by typed/token overlap.
// Detailed diagnostics distinguish missing fresh evidence, stale dates, ambiguous
// candidates and genuine absence of corroboration instead of one opaque unmatched.
export function matchEventToFeedItemDetailed(headline, cache, matchEventObservedAt = null) {
  const hTokens = sigTokens(headline);
  if (hTokens.length < 4 && !parseMarketMoveHeadline(headline).isMarketMove) return {match: null, reason: 'missing-asset'};
  let best = null, bestScore = 0, secondDistinct = null, secondScore = 0, sawFreshSource = false, sawCurrentItem = false;
  for (const src of cache?.sources || []) {
    if (!src.ok || !src.items?.length) continue;
    const age = Date.now() - Date.parse(src.successAt);
    if (!Number.isFinite(age) || age < 0 || age > 20 * 60000) continue;
    sawFreshSource = true;
    for (const item of src.items.slice(0, 25)) {
      const p = Date.parse(item.publishedAt);
      if (!Number.isFinite(p) || p > Date.now() || Date.now() - p > 36 * 3600000) continue;
      sawCurrentItem = true;
      const iTokens = sigTokens(item.title);
      const overlap = hTokens.filter((w) => iTokens.includes(w)).length;
      const score = overlap / Math.max(hTokens.length, 5);
      const shortTypedExact = parseMarketMoveHeadline(headline).isMarketMove && overlap >= 2 && overlap === hTokens.length;
      if ((overlap >= 4 && score >= 0.5) || shortTypedExact) {
        const candidate = {item: {...item, eventObservedAt: item.eventObservedAt || matchEventObservedAt}, source: src, score};
        if (score > bestScore + 0.001) {
          if (best && tokenSignature(best.item.title) !== tokenSignature(item.title)) { secondDistinct = best; secondScore = bestScore; }
          best = candidate; bestScore = score;
        } else if (best && Math.abs(score - bestScore) <= 0.03 && tokenSignature(best.item.title) !== tokenSignature(item.title)) {
          secondDistinct = candidate; secondScore = score;
        }
      }
    }
  }
  if (!best) {
    return {match: null, reason: !sawFreshSource ? 'no-fresh-source-cache' : !sawCurrentItem ? 'missing-current-date' : 'no-corroboration'};
  }
  if (secondDistinct && bestScore - secondScore <= 0.03) return {match: null, reason: 'ambiguity', candidates: [best.item.title, secondDistinct.item.title].slice(0,2)};
  return {match: best, reason: 'matched'};
}

export function matchEventToFeedItem(headline, cache, matchEventObservedAt = null) {
  return matchEventToFeedItemDetailed(headline, cache, matchEventObservedAt).match;
}

// Identity verification inside fetched article text: the same significant
// headline tokens must appear — guards against topical-but-unrelated articles.
export function articleConfirmsIdentity(articleText, headline) {
  const hTokens = sigTokens(headline).slice(0, 10);
  if (!hTokens.length) return false;
  const articleTokens = sigTokens(articleText);
  const present = hTokens.filter((w) => articleTokens.includes(w)).length;
  return present / hTokens.length >= 0.6;
}

function actorTokensOrTrue(rd, text) {
  if (!rd.isDecision && !rd.marketReaction) return true;
  const xs = {fed:['federal reserve','fed'],boe:['bank of england','boe'],ecb:['european central bank','ecb'],boj:['bank of japan','boj']}[rd.institution] || [];
  return !xs.length || xs.some((x) => text.includes(x));
}
function actionVerbOrTrue(rd, text) {
  if (!rd.action) return true;
  const xs = {hike:['raise','raised','raises','hike','hiked'],cut:['cut','cuts','lowered','reduced'],hold:['hold','held','unchanged','steady']}[rd.action] || [];
  return xs.some((x) => text.includes(x));
}

// Full verification pass for one event. Returns a compact provenance record —
// never throws, never blocks long, never invents.
export async function researchEventVerification(headline, cache, fetcher = fetch, event = null) {
  const marketSessionTiming = eventSessionTiming({...(event || {}), canonicalHeadline: headline}, new Date());
  const matchDetail = matchEventToFeedItemDetailed(headline, cache, event?.createdAt || event?.lastSeenAt || null);
  const match = matchDetail.match;
  if (!match) return {status: 'unmatched', failureReason: matchDetail.reason, checkedAt: new Date().toISOString(), checkedHeadline: headline, evidenceVersion: event?.evidenceVersion || null, marketSessionTiming};
  const {item, source} = match;
  const art = await fetchArticle(item.url, fetcher);
  if (!art.ok) return {status: 'fetch-failed', failureReason: art.error || 'fetch-failed', source: source.id, url: item.url, checkedAt: new Date().toISOString(), checkedHeadline: headline, evidenceVersion: event?.evidenceVersion || null, marketSessionTiming};
  if (!articleConfirmsIdentity(art.text, headline)) {
    return {status: 'identity-mismatch', failureReason: 'unrelated-article-match', source: source.id, url: item.url, checkedAt: new Date().toISOString(), checkedHeadline: headline, evidenceVersion: event?.evidenceVersion || null, marketSessionTiming};
  }
  const status = source.kind === 'official' || source.kind === 'disaster' ? 'related-authority-report' : 'corroborated-by-broadcaster';
  // Typed claim support: topical overlap is not enough. Record which concrete
  // claims the article actually contains, separating event date from broadcast time.
  const rd = analyzeRateHeadline(headline);
  const text = String(art.text || '').toLowerCase();
  const claimSupport = {
    actorAction: true,
    actionMagnitude: null,
    targetRange: null,
    occurrenceDate: null,
    location: null,
  };
  if (rd.isDecision) {
    const actorTokens = {fed:['federal reserve','fed'],boe:['bank of england','boe'],ecb:['european central bank','ecb'],boj:['bank of japan','boj']}[rd.institution] || [];
    const actionVerb = {hike:['raise','raised','raises','hike','hiked'],cut:['cut','cuts','lowered','reduced'],hold:['hold','held','unchanged','steady']}[rd.action] || [];
    claimSupport.actorAction = actorTokens.some((x) => text.includes(x)) && actionVerb.some((x) => text.includes(x));
    if (rd.magnitudePctPoints != null) {
      const bp = Math.round(rd.magnitudePctPoints * 100);
      const pct = String(rd.magnitudePctPoints).replace(/\.0+$/, '');
      claimSupport.actionMagnitude = text.includes(bp + ' basis point') || text.includes(bp + 'bp') || text.includes(pct + ' percentage point');
    }
    if (rd.targetRange) {
      claimSupport.targetRange = text.includes(String(rd.targetRange.lower)) && text.includes(String(rd.targetRange.upper));
    }
  }
  if (rd.marketReaction && /\bgold\b/.test(String(headline).toLowerCase())) {
    const hl = String(headline).toLowerCase();
    const down = /\b(falls?|fell|drops?|dropped|slips?|slipped|declines?|declined)\b/.test(hl);
    const up = /\b(rises?|rose|gains?|gained|climbs?|climbed|jumps?|jumped)\b/.test(hl);
    const asset = /\bgold\b/.test(text);
    const downInArticle = /\b(falls?|fell|drops?|dropped|slips?|slipped|declines?|declined)\b/.test(text);
    const upInArticle = /\b(rises?|rose|gains?|gained|climbs?|climbed|jumps?|jumped)\b/.test(text);
    claimSupport.assetDirection = asset && ((down && downInArticle && !upInArticle) || (up && upInArticle && !downInArticle));
    claimSupport.actorAction = actorTokensOrTrue(rd, text) && actionVerbOrTrue(rd, text);
  }
  const marketMove = marketMoveClaimSupport(headline, text, item.publishedAt, item.eventObservedAt);
  if (marketMove) {
    claimSupport.marketMove = marketMove;
    if (!marketMove.supportedActual || marketMove.contradictory || marketMove.forecastOnly || marketMove.dateConsistency === false) claimSupport.actorAction = false;
  }
  const issuerPolicy = issuerPolicyClaimSupport(headline, text);
  if (issuerPolicy) {
    claimSupport.issuerPolicy = issuerPolicy;
    if (!issuerPolicy.supportedActual) claimSupport.actorAction = false;
  }
  const securityThreat = securityThreatClaimSupport(headline, text, item.publishedAt, item.eventObservedAt);
  if (securityThreat) {
    claimSupport.securityThreat = securityThreat;
    if (!securityThreat.supportedActual || securityThreat.contradictory || securityThreat.dateConsistency === false) claimSupport.actorAction = false;
  }
  const weather = weatherClaimSupport(headline, text, item.publishedAt, item.eventObservedAt);
  if (weather) {
    claimSupport.weather = weather;
    if (!weather.sameNamedStorm || weather.contradictory || weather.dateConsistency === false || (weather.claimedExposureType && !weather.supportedActual)) claimSupport.actorAction = false;
  }
  const placeTerms=[...new Set((String(headline).toLowerCase().match(/\b(riyadh|saudi|yemen|taiz|colombia|nairobi|iran|iraq|ukraine|russia|israel|gaza|syria|lebanon|texas|singapore|madagascar|houston|gulf)\b/g)||[]))];
  if(placeTerms.length) claimSupport.location=placeTerms.some((x)=>text.includes(x));
  const eventDay = String(item.eventObservedAt || '').slice(0, 10);
  const evidenceDay = String(item.publishedAt || '').slice(0, 10);
  claimSupport.occurrenceDate = eventDay && evidenceDay && eventDay === evidenceDay ? evidenceDay : null;
  const supported = Object.values(claimSupport).every((v) => v !== false);
  if (!claimSupport.actorAction || !supported) {
    const typedReason = claimSupport.marketMove?.contradictory ? 'contradictory' : claimSupport.securityThreat?.contradictory ? 'contradictory' : claimSupport.marketMove?.sessionMismatch ? 'missing-or-mismatched-session-evidence' : claimSupport.marketMove?.dateConsistency === false ? 'missing-current-date' : claimSupport.weather?.dateConsistency === false ? 'missing-current-date' : claimSupport.securityThreat?.dateConsistency === false ? 'missing-current-date' : claimSupport.securityThreat && !claimSupport.securityThreat.supportedActual ? 'missing-security-target' : claimSupport.marketMove && !claimSupport.marketMove.supportedActual ? 'missing-asset' : claimSupport.issuerPolicy?.forecastOnly ? 'future-or-proposed' : claimSupport.issuerPolicy && !claimSupport.issuerPolicy.supportedActual ? 'missing-actor-action' : null;
    return {status: 'claim-mismatch', failureReason: typedReason || claimSupport.weather?.supportReason || claimSupport.marketMove?.supportReason || claimSupport.issuerPolicy?.supportReason || 'typed-claim-not-corroborated', source: source.id, url: item.url, publishedAt: item.publishedAt, checkedAt: new Date().toISOString(), checkedHeadline: headline, evidenceVersion: event?.evidenceVersion || null, claimSupport, marketSessionTiming};
  }
  return {
    status, source: source.id, sourceName: source.name, url: item.url, publishedAt: item.publishedAt,
    checkedAt: new Date().toISOString(), checkedHeadline: headline, evidenceVersion: event?.evidenceVersion || null, claimSupport,
    occurrenceDate: claimSupport.occurrenceDate,
    actor: rd.institution || null, action: rd.action || null,
    magnitudePctPoints: rd.magnitudePctPoints ?? null,
    targetRange: rd.targetRange || null,
    sameDate: !!claimSupport.occurrenceDate,
    broadcastObservationTimeDistinct: true,
    marketSessionTiming,
  };
}
