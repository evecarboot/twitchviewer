// Source-native official UK economic release ingestion. This module uses only
// already-validated structured ONS series evidence from the release-results
// cache. It never treats a search result, RSS title, prior value, or inferred
// direction as an actual release.
import { SCHEDULE, releaseResultStatus } from './calendar.mjs';
import { actualEvidenceFromUkCpi, actualEvidenceFromBoeRate, assessReleaseSurprise } from './release-surprise.mjs';

export const ONS_SOURCE_CHANNEL = 'ons-official-api';
const HOUR = 3600000;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function monthName(referencePeriod) {
  const m = Number(String(referencePeriod || '').slice(5, 7));
  return MONTH_NAMES[m - 1] || 'reference month unknown';
}
function formatPercent(v) {
  // Preserve the exact published decimal up to 4dp; never round 3.75 to 3.8.
  const n = Number(Number(v).toFixed(4));
  return Number.isFinite(n) ? String(n) : String(v);
}

// Ingest verified fresh UK CPI actual releases into the ordinary event,
// identity, scoring, dedup and outbox path. The first native activation window
// is deliberately the same bounded post-release window used for TV matching;
// a worker that was offline beyond that window leaves history unnotified rather
// than manufacturing a startup flood.
export async function ingestVerifiedUkCpiReleases({
  pipeline,
  store,
  outbox,
  results = {},
  consensusEntries = [],
  now = new Date(),
  postReleaseActivationHours = 6,
} = {}) {
  if (!pipeline || !store || !outbox) return [];
  const created = [];
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  for (const release of SCHEDULE.filter((r) => r.id.startsWith('uk-cpi-yoy-'))) {
    const releaseAt = Date.parse(release.releaseAt);
    const activationEnd = releaseAt + postReleaseActivationHours * HOUR;
    if (!Number.isFinite(nowMs) || nowMs < releaseAt || nowMs > activationEnd) continue;
    const st = releaseResultStatus(release, results, now);
    if (!st?.result) continue;
    const actual = actualEvidenceFromUkCpi(release, st);
    if (!actual.ok) continue;
    // A changed value after a prior cached observation is a correction event,
    // not silently interchangeable evidence. Automatic native notification is
    // fail-closed here; the prior observation and revision audit remain intact.
    if (st.revisionDetected === true || st.revisedFrom != null) continue;
    const firstObserved = Date.parse(st.firstObservedAt || '');
    if (!Number.isFinite(firstObserved) || firstObserved > activationEnd) continue;

    const value = formatPercent(actual.evidence.value);
    const month = monthName(release.referencePeriod);
    // Neutral wording: no rise/fall direction is inferred without an explicitly
    // validated prior release value, and no forecast direction is inferred at all.
    const headline = `UK CPI inflation was ${value}% year-on-year in ${month}`;
    const assessment = assessReleaseSurprise({
      release,
      actual: actual.evidence,
      consensusEntries,
      now,
    });
    const sourceNative = {
      verified: true,
      source: 'ons-official-timeseries',
      releaseId: release.id,
      actualEvidence: actual.evidence,
      releaseSurprise: assessment,
    };
    const res = await pipeline.ingest(
      -1,
      ONS_SOURCE_CHANNEL,
      headline,
      null,
      false,
      st.firstObservedAt,
      null,
      null,
      sourceNative,
    );
    if (!res?.eventId) continue;
    const ev = store.getEvent(res.eventId);
    if (!ev) continue;
    // Complete exact research compatibility binding after the event's durable
    // semantic evidence version exists. The alert composition already carried
    // exact release evidence; this update is for restart-safe research reuse.
    if (ev.scoreMeta?.research && !ev.scoreMeta.research.evidenceVersion) {
      store.updateEvent(ev.id, {
        scoreMeta: {
          ...ev.scoreMeta,
          research: { ...ev.scoreMeta.research, evidenceVersion: ev.evidenceVersion },
        },
      });
    }
    created.push({ eventId: ev.id, releaseId: release.id, headline, assessment });
  }
  // Bounded BoE MPC lane: exact IUDBEDR decision-day level change only. The
  // generated wording is an actual decision because the official series itself
  // changed/held on the scheduled decision date; it is not a forecast or title inference.
  for (const release of SCHEDULE.filter((r) => r.id.startsWith('boe-bank-rate-'))) {
    const releaseAt = Date.parse(release.releaseAt);
    const activationEnd = releaseAt + postReleaseActivationHours * HOUR;
    if (!Number.isFinite(nowMs) || nowMs < releaseAt || nowMs > activationEnd) continue;
    const st = releaseResultStatus(release, results, now);
    if (!st?.result) continue;
    const actual = actualEvidenceFromBoeRate(release, st);
    if (!actual.ok) continue;
    if (st.revisionDetected === true || st.revisedFrom != null) continue;
    const firstObserved = Date.parse(st.firstObservedAt || '');
    if (!Number.isFinite(firstObserved) || firstObserved > activationEnd) continue;
    const p = st.result;
    const level = formatPercent(p.value);
    const mag = formatPercent(p.magnitudePctPoints);
    const headline = p.outcome === 'hold'
      ? 'Bank of England holds Bank Rate at ' + level + '%'
      : 'Bank of England ' + (p.outcome === 'cut' ? 'cuts' : 'raises') + ' Bank Rate by ' + mag + ' percentage points to ' + level + '%';
    const assessment = assessReleaseSurprise({ release, actual: actual.evidence, consensusEntries, now });
    const res = await pipeline.ingest(
      -1,
      'boe-official-iadb',
      headline,
      null,
      false,
      st.firstObservedAt,
      null,
      null,
      { verified: true, source: 'boe-official-iadb', releaseId: release.id, actualEvidence: actual.evidence, releaseSurprise: assessment },
    );
    if (!res?.eventId) continue;
    const ev = store.getEvent(res.eventId);
    if (!ev) continue;
    if (ev.scoreMeta?.research && !ev.scoreMeta.research.evidenceVersion) {
      store.updateEvent(ev.id, { scoreMeta: { ...ev.scoreMeta, research: { ...ev.scoreMeta.research, evidenceVersion: ev.evidenceVersion } } });
    }
    created.push({ eventId: ev.id, releaseId: release.id, headline, assessment });
  }
  return created;
}
