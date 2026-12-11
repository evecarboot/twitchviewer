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
// Consensus/expectation is unknown unless an exact typed pre-release snapshot
// exists in the separate local evidence ledger. There is still no verified
// automatic consensus provider on this PC; Forex Factory is not used.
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

// Canonical machine identity for a US federal funds target-range decision.
// Consensus/actual evidence must match every field exactly; target-range
// midpoint is explicit so a midpoint is never silently mixed with a bound,
// a percentage-point change, or another indicator.
export const FOMC_RATE_IDENTITY = Object.freeze({
  currency: 'USD',
  region: 'US',
  indicator: 'federal-funds-target-range-midpoint',
  unit: 'percent',
  measure: 'rate-level',
  frequency: 'point-in-time',
  rateBasis: 'target-range-midpoint',
});

export const US_CPI_YOY_IDENTITY = Object.freeze({
  currency: 'USD', region: 'US', indicator: 'cpi-all-items-yoy', unit: 'percent',
  measure: 'yoy-percent-change', frequency: 'monthly', seriesId: 'CUUR0000SA0',
});
function etReleaseInstant(dateIso,hour=8,minute=30){
 const [y,mo,d]=dateIso.split('-').map(Number);const probe=new Date(Date.UTC(y,mo-1,d,12));const off=usEasternOffsetHours(probe);return new Date(Date.UTC(y,mo-1,d,hour+off,minute));
}
const CPI_2026=[['2025-12','2026-01-13'],['2026-01','2026-02-13'],['2026-02','2026-03-11'],['2026-03','2026-04-10'],['2026-04','2026-05-12'],['2026-05','2026-06-10'],['2026-06','2026-07-14'],['2026-07','2026-08-12'],['2026-08','2026-09-11'],['2026-09','2026-10-14'],['2026-10','2026-11-10'],['2026-11','2026-12-10']];
const CPI_2027=[['2026-12','2027-01-13'],['2027-01','2027-02-11'],['2027-02','2027-03-10'],['2027-03','2027-04-13'],['2027-04','2027-05-12'],['2027-05','2027-06-10'],['2027-06','2027-07-14'],['2027-07','2027-08-11'],['2027-08','2027-09-14'],['2027-09','2027-10-14'],['2027-10','2027-11-10'],['2027-11','2027-12-10']];
const cpiEntry=([period,date])=>({id:'us-cpi-yoy-'+period,kind:'macro-release',institution:'US Bureau of Labor Statistics',releaseAt:etReleaseInstant(date).toISOString(),referencePeriod:period,scheduledReleaseTime:'08:30 US/Eastern',provenance:'bls.gov/schedule/news_release/cpi.htm and bls.gov/schedule/2026/home.htm (official schedule)',verified:true,...US_CPI_YOY_IDENTITY});
const fomcEntry = (d, provenance) => ({
  id: `fomc-${d}`,
  kind: 'central-bank-decision',
  institution: 'Federal Reserve (FOMC)',
  releaseAt: fomcReleaseInstant(d).toISOString(),
  provenance,
  verified: true,
  ...FOMC_RATE_IDENTITY,
});

// The verified seed set. kind/classification drive context annotations.
export const SCHEDULE = [
  ...FOMC_2026.map((d) => fomcEntry(d, 'federalreserve.gov/monetarypolicy/fomccalendars.htm (fetched 2026-12-09)')),
  ...CPI_2026.map(cpiEntry),
  ...CPI_2027.map(cpiEntry),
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
      consensus: 'unknown — no validated pre-release consensus evidence',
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
    const macro=r.kind==='macro-release';
    const noun=macro?'release':'decision';
    if (r.status === 'imminent') return macro ? `${r.institution} release due ${r.releaseAtUtc.slice(11, 16)}Z today — pre-release commentary is speculation, not an actual result` : `${r.institution} decision due ${r.releaseAtUtc.slice(11, 16)}Z today — pre-decision commentary is speculation, not policy`;
    if (r.status === 'due-now') return macro ? `${r.institution} release window now — only the official publication is an actual result` : `${r.institution} decision window now — only the official statement is policy; press-conference remarks are commentary`;
    return `${r.institution} ${noun} was due ${r.releaseAtUtc.slice(0, 16)}Z — outcome unverified here; consensus unknown`;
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
  SCHEDULE.push(fomcEntry(d, 'federalreserve.gov/monetarypolicy/fomccalendars.htm (2027 table, fetched 2026-12-09)'));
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
  const m = t.match(/decided to (raise|lower|maintain) the target range for the federal funds rate(?:\s+by\s+(\d+(?:\.\d+)?(?:\/\d+)?)\s+percentage\s+point)?(?:\s+to\s+([\d][^.]{0,30}?percent))?/i);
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

// BLS public API is an explicitly documented official interface. BLS terms
// permit secondary use with retrieval citation, while warning BLS cannot vouch
// for derived analyses after retrieval. We store only bounded typed values and
// retrieval provenance, never republish modified data as BLS content.
function strictPositiveNumber(v){
 if(typeof v==='number')return Number.isFinite(v)&&v>0?v:null;
 if(typeof v!=='string')return null;
 const t=v.trim();if(!t||t==='-')return null;
 const n=Number(t);return Number.isFinite(n)&&n>0?n:null;
}
function cpiRowMap(rows){
 const map=new Map();
 for(const r of rows){
  const key=String(r?.year||'')+':'+String(r?.period||'');const value=strictPositiveNumber(r?.value);
  if(!map.has(key)){map.set(key,{raw:r,value});continue}
  const prior=map.get(key);
  const sameRaw=String(prior.raw?.value)===String(r?.value);
  if(!sameRaw&&prior.value!==value)map.set(key,{raw:r,value:null,contradictory:true});
 }
 return map;
}
// Parse the exact unadjusted all-items index series. Nulls, blanks, dashes,
// nonpositive values and contradictory duplicate observations are missing or
// malformed evidence — never numeric zero.
export function parseBlsCpiYoY(json,referencePeriod){
 const series=json?.Results?.series?.find((x)=>x.seriesID==='CUUR0000SA0');
 const rows=series?.data;
 if(!Array.isArray(rows)||json?.status!=='REQUEST_SUCCEEDED')return null;
 const parts=String(referencePeriod||'').split('-').map(Number);const y=parts[0],m=parts[1];if(!Number.isFinite(y)||!Number.isFinite(m)||m<1||m>12)return null;
 const period='M'+String(m).padStart(2,'0');const map=cpiRowMap(rows);
 const cur=map.get(String(y)+':'+period),base=map.get(String(y-1)+':'+period);
 if(cur?.contradictory||base?.contradictory)return null;
 const cv=cur?.value,bv=base?.value;
 if(!Number.isFinite(cv)||!Number.isFinite(bv))return null;
 const precise=((cv/bv)-1)*100;
 return {value:Math.round(precise*10)/10,preciseValue:Math.round(precise*10000)/10000,indexValue:cv,baseIndexValue:bv,latest:cur.raw?.latest===true||cur.raw?.latest==='true',seriesId:'CUUR0000SA0',referencePeriod,derivation:'same-month-unadjusted-index-yoy'};
}
// Validate one parsed/cache actual row against the exact release identity and
// independently recalculate the rounded percent from positive index evidence.
export function validateBlsCpiParsed(parsed,referencePeriod){
 const errors=[];const p=parsed&&typeof parsed==='object'?parsed:{};
 if(p.seriesId!=='CUUR0000SA0')errors.push('seriesId-mismatch');
 if(p.referencePeriod!==referencePeriod)errors.push('referencePeriod-mismatch');
 if(p.derivation!=='same-month-unadjusted-index-yoy')errors.push('derivation-mismatch');
 if(p.publishedAt!=null)errors.push('exact-publication-time-not-established');
 const iv=strictPositiveNumber(p.indexValue),bv=strictPositiveNumber(p.baseIndexValue);
 if(!Number.isFinite(iv))errors.push('index-value-invalid');
 if(!Number.isFinite(bv))errors.push('base-index-value-invalid');
 if(!Number.isFinite(p.value))errors.push('percent-value-invalid');
 if(Number.isFinite(iv)&&Number.isFinite(bv)&&Number.isFinite(p.value)){
  const precise=((iv/bv)-1)*100;const rounded=Math.round(precise*10)/10;
  if(Math.abs(rounded-p.value)>0.001)errors.push('percent-recalculation-mismatch');
  if(Number.isFinite(p.preciseValue)&&Math.abs(p.preciseValue-Math.round(precise*10000)/10000)>0.0002)errors.push('precise-recalculation-mismatch');
 }
 return errors;
}
export function blsCpiApiUrl(referencePeriod){
 const y=Number(referencePeriod.slice(0,4));return 'https://api.bls.gov/publicAPI/v2/timeseries/data/CUUR0000SA0?startyear='+(y-1)+'&endyear='+y;
}
async function refreshCpiResult(ev,results,fetcher,now){
 const prior=results[ev.id];const priorFetched=Date.parse(prior?.fetchedAt||'');
 if(prior?.parsed&&Number.isFinite(priorFetched)&&now.getTime()-priorFetched<24*3600000)return false;
 if(prior?.error&&Number.isFinite(priorFetched)&&now.getTime()-priorFetched<60000)return false;
 const url=blsCpiApiUrl(ev.referencePeriod);
 try{
  const res=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(9000),headers:{'User-Agent':'TwitchViewerIntelligence/1.0 (local reader)','Accept':'application/json'}});
  if(!res.ok)throw new Error('HTTP '+res.status);
  const json=JSON.parse(await boundedText(res));const parsed=parseBlsCpiYoY(json,ev.referencePeriod);
  const firstObserved=prior?.firstObservedAt||(parsed?now.toISOString():null);
  const materiallyRevised=!!(prior?.parsed&&parsed&&['value','preciseValue','indexValue','baseIndexValue'].some((k)=>prior.parsed[k]!==parsed[k]));
  results[ev.id]={fetchedAt:now.toISOString(),url,parsed,firstObservedAt:firstObserved,expiresAt:new Date(now.getTime()+24*3600000).toISOString(),revisedFrom:materiallyRevised?prior.parsed.value:null,revisionDetected:materiallyRevised,error:parsed?null:'reference-period-not-found'};
 }catch(e){results[ev.id]={fetchedAt:now.toISOString(),url,parsed:prior?.parsed||null,firstObservedAt:prior?.firstObservedAt||null,expiresAt:new Date(now.getTime()+60000).toISOString(),error:String(e?.message||e).slice(0,120)}}
 return true;
}
// For each past-due FOMC release without a cached result, fetch the official
// statement once and parse the decision. Read-only public probe; failures
// leave result unknown. Bounded: at most 2 fetches per invocation.
export async function refreshReleaseResults(fetcher = fetch, now = new Date()) {
  const results = readReleaseResults();
  let fetched = 0;
  for (const ev of SCHEDULE) {
    if (!ev.id.startsWith('fomc-')&&!ev.id.startsWith('us-cpi-yoy-')) continue;
    const at = Date.parse(ev.releaseAt);
    if (now.getTime() - at < 2 * 60000) continue;           // allow the official statement a short publication grace
    const maxPastMs=ev.id.startsWith('us-cpi-yoy-')?7*24*3600*1000:30*24*3600*1000;
    if (now.getTime() - at > maxPastMs) continue; // far past — one-shot history, skip
    if (ev.id.startsWith('fomc-')&&results[ev.id]?.parsed) continue;
    const priorErrorAt = Date.parse(results[ev.id]?.fetchedAt || '');
    if (results[ev.id]?.error && Number.isFinite(priorErrorAt) && now.getTime() - priorErrorAt < 60000) continue; // negative-cache one minute
    if (fetched >= 2) break;
    if(ev.id.startsWith('us-cpi-yoy-')){if(await refreshCpiResult(ev,results,fetcher,now))fetched++;continue}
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
  if (r?.parsed) return {state: 'released-result-known', result: r.parsed, url: r.url, fetchedAt: r.fetchedAt, firstObservedAt: r.firstObservedAt || null, revisedFrom: r.revisedFrom ?? null, expiresAt: r.expiresAt || null, cacheFresh: Number.isFinite(Date.parse(r.expiresAt||'')) ? Date.parse(r.expiresAt) >= t : false};
  return {state: 'released-result-unknown'};
}
