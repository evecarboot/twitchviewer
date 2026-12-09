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
