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
