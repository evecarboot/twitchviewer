// Economic release calendar: before/at/after awareness for scheduled official
// events. Seeds are VERIFIED official dates with provenance — extracted from
// the official pages on 2026-12-09 (see per-source notes), never fabricated.
// Times: FOMC statements publish 14:00 US/Eastern on the second meeting day
// (long-standing documented practice); converted here to UTC honestly per
// US DST (EDT = UTC-4 summer, EST = UTC-5 winter). London display uses the
// existing clock utilities (Europe/London DST handled there).
//
// Status vocabulary is strict:
//  - 'upcoming'  : decision in the future, beyond the pre-release window
//  - 'imminent'  : within 24h before the expected release moment
//  - 'due-now'   : within the release window (release expected, not yet verified)
//  - 'unverified-post' : after the expected moment; actual outcome unknown
//                        unless a verified official release was matched
// Consensus/expectation is ALWAYS unknown — no lawful free consensus source
// verified on this PC (myfxbook access NOT verified as authorized; not used).
import { londonParts } from './clock.mjs';

// provenance: https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
// extracted from live official HTML on 2026-12-09 (statement URLs monetary<yyyymmdd>a.htm)
const FOMC_2026 = ['20260128', '20260318', '20260429', '20260617', '20260729', '20260916', '20261028', '20261209'];

function usEasternOffsetHours(dateUtc) {
  // US DST: second Sunday of March 02:00 local -> first Sunday of November.
  // Computed in UTC terms (07:00 UTC spring forward, 06:00 UTC fall back).
  const y = dateUtc.getUTCFullYear();
  const nthSunday = (month, n) => {
    const d = new Date(Date.UTC(y, month, 1));
    const first = 1 + ((7 - d.getUTCDay()) % 7);
    return first + (n - 1) * 7;
  };
  const start = Date.UTC(y, 2, nthSunday(2, 2), 7);   // March, 2nd Sunday 07:00Z
  const end = Date.UTC(y, 10, nthSunday(10, 1), 6);   // November, 1st Sunday 06:00Z
  const t = dateUtc.getTime();
  return t >= start && t < end ? 4 : 5;               // EDT=UTC-4, EST=UTC-5
}

function fomcReleaseInstant(yyyymmdd) {
  const y = +yyyymmdd.slice(0, 4), mo = +yyyymmdd.slice(4, 6) - 1, d = +yyyymmdd.slice(6, 8);
  // probe with noon UTC to decide the DST regime for that day
  const probe = new Date(Date.UTC(y, mo, d, 12));
  const off = usEasternOffsetHours(probe);
  return new Date(Date.UTC(y, mo, d, 14 + off, 0));   // 14:00 ET -> UTC
}

// The verified seed set. kind/classification drive context annotations.
export const SCHEDULE = [
  ...FOMC_2026.map((d) => ({
    id: `fomc-${d}`,
    kind: 'central-bank-decision',
    institution: 'Federal Reserve (FOMC)',
    releaseAt: fomcReleaseInstant(d).toISOString(),
    provenance: 'federalreserve.gov/monetarypolicy/fomccalendars.htm (fetched 2026-12-09)',
    verified: true,
  })),
];

const HOUR = 3600000;
export const WINDOWS = {
  imminentHours: 24,        // pre-release positioning window
  dueNowHours: 2,           // release moment +/- window where status is 'due-now'
  postHours: 48,            // after this a release is stale context, not news
};

// What scheduled releases are temporally relevant to `now` (or a given instant)?
// Returns entries annotated with status and honest display times.
export function releaseContext(now = new Date()) {
  const t = now.getTime();
  const out = [];
  for (const ev of SCHEDULE) {
    const at = Date.parse(ev.releaseAt);
    const delta = t - at;   // negative = future
    let status = null;
    if (delta < -WINDOWS.imminentHours * HOUR) status = 'upcoming';
    else if (delta < 0) status = 'imminent';
    else if (delta <= WINDOWS.dueNowHours * HOUR) status = 'due-now';
    else if (delta <= WINDOWS.postHours * HOUR) status = 'unverified-post';
    else continue;          // stale — never context for fresh alerts
    const lp = londonParts(new Date(at));
    out.push({
      ...ev, status,
      releaseAtUtc: ev.releaseAt,
      releaseAtLondon: `${lp.hour}:${String(lp.minute).padStart(2, '0')} London`,
      consensus: 'unknown — no verified lawful consensus source',
    });
  }
  return out.sort((a, b) => Date.parse(a.releaseAt) - Date.parse(b.releaseAt));
}

// Compact calendar annotation for alerts/briefings. Only genuinely relevant
// states produce text; consensus never invented; decision vs commentary
// distinction enforced by wording.
export function calendarNote(now = new Date()) {
  const rel = releaseContext(now).filter((r) => r.status !== 'upcoming');
  if (!rel.length) return null;
  const parts = rel.slice(0, 2).map((r) => {
    if (r.status === 'imminent') return `${r.institution} decision due ${r.releaseAtUtc.slice(11, 16)}Z today — pre-decision commentary is speculation, not policy`;
    if (r.status === 'due-now') return `${r.institution} decision window now — only the official statement is policy; press-conference remarks are commentary`;
    return `${r.institution} decision was due ${r.releaseAtUtc.slice(0, 16)}Z — outcome unverified here; consensus unknown`;
  });
  return '📅 ' + parts.join(' · ');
}

// Re-alert staleness guard: a broadcast sighting whose first observation is
// long after the release moment is likely stale repetition or commentary
// analysis, not the decision itself.
export function isLikelyStaleReleaseReport(firstSeenAt, now = new Date()) {
  const t = now.getTime();
  for (const ev of SCHEDULE) {
    const at = Date.parse(ev.releaseAt);
    const seen = Date.parse(firstSeenAt);
    if (Number.isFinite(seen) && seen - at > WINDOWS.postHours * HOUR && Math.abs(t - at) < 96 * HOUR) {
      return { stale: true, release: ev.id };
    }
  }
  return { stale: false };
}

// ---------------------------------------------------------------------------
// Production release-result integration. Outcomes are NEVER hardcoded: the
// official statement is fetched from the fixed official URL pattern and the
// decision sentence parsed with a strict parser. provenance recorded.
import fs from 'node:fs';
import path from 'node:path';
import {paths} from './paths.mjs';

// verified 2027 dates extracted from the same official page on 2026-12-09
// (table structure; statement links do not exist yet for future meetings)
const FOMC_2027 = ['20270127', '20270317', '20270428', '20270609', '20270728', '20270915', '20271027', '20271117'];
for (const d of FOMC_2027) {
  SCHEDULE.push({
    id: `fomc-${d}`,
    kind: 'central-bank-decision',
    institution: 'Federal Reserve (FOMC)',
    releaseAt: fomcReleaseInstant(d).toISOString(),
    provenance: 'federalreserve.gov/monetarypolicy/fomccalendars.htm (2027 table, fetched 2026-12-09)',
    verified: true,
  });
}

const resultsFile = () => path.join(paths.root, 'release-results.json');
export function readReleaseResults() {
  try {
    const v = JSON.parse(fs.readFileSync(resultsFile(), 'utf8'));
    return v.version === 1 && typeof v.results === 'object' ? v.results : {};
  } catch { return {}; }
}
function writeReleaseResults(r) {
  try {
    fs.mkdirSync(paths.root, {recursive: true});
    const tmp = resultsFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({version: 1, results: r}, null, 2));
    fs.renameSync(tmp, resultsFile());
  } catch { /* best-effort */ }
}

// Strict parser for FOMC statement decision sentences. Input: plain text of
// the official statement. Returns null unless an explicit decision sentence
// is present — absence of parse is result-unknown, never a guess.
export function parseFomcDecision(text) {
  const t = String(text || '').replace(/\s+/g, ' ');
  const m = t.match(/decided to (raise|lower|maintain) the target range for the federal funds rate(?:\s+by\s+([\d/]+)\s+percentage\s+point)?(?:\s+to\s+([\d][^.]{0,30}?percent))?/i);
  if (!m) return null;
  const action = m[1].toLowerCase();
  const outcome = action === 'raise' ? 'hike' : action === 'lower' ? 'cut' : 'hold';
  let magnitude = null;
  if (m[2]) {
    magnitude = m[2].includes('/') ? (parseInt(m[2].split('/')[0], 10) / parseInt(m[2].split('/')[1], 10)) : parseFloat(m[2]);
  }
  let rangeText = null;
  if (m[3]) rangeText = m[3].replace(/\s+/g, ' ').replace(/percent/i, 'percent').trim();
  else {
    const r2 = t.match(/target range (?:of|at)\s+([\d][^.]{0,30}?percent)/i);
    if (r2) rangeText = r2[1].trim();
  }
  return {outcome, magnitude, rangeText, decisionSentence: m[0].slice(0, 260)};
}

// The fixed official statement URL for an FOMC release id.
export function fomcStatementUrl(yyyymmdd) {
  return `https://www.federalreserve.gov/newsevents/pressreleases/monetary${yyyymmdd}a.htm`;
}

async function boundedText(res, cap = 512 * 1024) {
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      n += value.length;
      if (n > cap) throw new Error('cap-exceeded');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}

// For each past-due FOMC release without a cached result, fetch the official
// statement once and parse the decision. Read-only public probe; failures
// leave result unknown. Bounded: at most 2 fetches per invocation.
export async function refreshReleaseResults(fetcher = fetch, now = new Date()) {
  const results = readReleaseResults();
  let fetched = 0;
  for (const ev of SCHEDULE) {
    if (!ev.id.startsWith('fomc-')) continue;
    const at = Date.parse(ev.releaseAt);
    if (now.getTime() - at < 20 * 60000) continue;          // not yet 20min past release moment
    if (now.getTime() - at > 30 * 24 * 3600 * 1000) continue; // far past — one-shot history, skip
    if (results[ev.id]?.parsed) continue;
    if (fetched >= 2) break;
    const yyyymmdd = ev.id.slice(5);
    const url = fomcStatementUrl(yyyymmdd);
    fetched++;
    try {
      const res = await fetcher(url, {redirect: 'error', signal: AbortSignal.timeout(9000), headers: {'User-Agent': 'TwitchViewerIntelligence/1.0 (local reader)'}});
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const html = await boundedText(res);
      const text = html.replace(/<script[\s\S]*?<\/script\s*>/gi, ' ').replace(/<style[\s\S]*?<\/style\s*>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
      const parsed = parseFomcDecision(text);
      results[ev.id] = {
        fetchedAt: now.toISOString(), url, parsed,
        error: parsed ? null : 'decision-sentence-not-found',
      };
    } catch (e) {
      results[ev.id] = {fetchedAt: now.toISOString(), url, parsed: null, error: String(e?.message || e).slice(0, 120)};
    }
  }
  if (fetched) writeReleaseResults(results);
  return results;
}

// Status of a release including verified result when present.
export function releaseResultStatus(ev, results = readReleaseResults(), now = new Date()) {
  const at = Date.parse(ev.releaseAt);
  const t = now.getTime();
  if (t < at) return {state: t > at - 24 * 3600000 ? 'imminent' : 'upcoming'};
  const r = results[ev.id];
  if (r?.parsed) return {state: 'released-result-known', result: r.parsed, url: r.url, fetchedAt: r.fetchedAt};
  return {state: 'released-result-unknown'};
}

// Compact verified-result line for alerts — never claims more than parsed.
export function releaseResultNote(now = new Date(), results = readReleaseResults()) {
  for (const ev of SCHEDULE) {
    const st = releaseResultStatus(ev, results, now);
    if (st.state !== 'released-result-known') continue;
    const ageH = (now.getTime() - Date.parse(ev.releaseAt)) / 3600000;
    if (ageH > 72) continue;
    const r = st.result;
    const verb = r.outcome === 'hike' ? 'raised' : r.outcome === 'cut' ? 'cut' : 'held';
    const mag = r.magnitude != null ? ` by ${r.magnitude}pt` : '';
    const range = r.rangeText ? ` to ${r.rangeText}` : '';
    return `📋 Official ${ev.institution} decision (verified ${ev.releaseAt.slice(0, 10)}): ${verb}${mag}${range} — broadcast commentary is not the decision`;
  }
  return null;
}
