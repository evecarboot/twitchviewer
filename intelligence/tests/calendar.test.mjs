// Economic calendar tests: verified seed provenance, UTC/DST correctness,
// before/at/after awareness, decision-vs-commentary distinction, staleness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseContext, calendarNote, isLikelyStaleReleaseReport, SCHEDULE } from '../src/calendar.mjs';

test('seed is verified-official FOMC 2026 with provenance, 8 meetings', () => {
  assert.equal(SCHEDULE.length, 8);
  for (const ev of SCHEDULE) {
    assert.equal(ev.verified, true);
    assert.match(ev.provenance, /federalreserve\.gov/);
    assert.match(ev.releaseAt, /^2026-/);
  }
});

test('winter decision at 14:00 ET = 19:00 UTC (EST); summer = 18:00 UTC (EDT)', () => {
  const winter = SCHEDULE.find((e) => e.id === 'fomc-20261209');
  assert.equal(winter.releaseAt, '2026-12-09T19:00:00.000Z');
  const summer = SCHEDULE.find((e) => e.id === 'fomc-20260617');
  assert.equal(summer.releaseAt, '2026-06-17T18:00:00.000Z');
});

test('before release: imminent within 24h, upcoming beyond', () => {
  const before = releaseContext(new Date('2026-12-08T20:00:00Z'));
  assert.equal(before.find((r) => r.id === 'fomc-20261209')?.status, 'imminent');
  const far = releaseContext(new Date('2026-12-01T00:00:00Z'));
  assert.equal(far.find((r) => r.id === 'fomc-20261209')?.status, 'upcoming');
});

test('at release: due-now window; after: unverified-post, then drops out as stale', () => {
  const at = releaseContext(new Date('2026-12-09T19:30:00Z'));
  assert.equal(at.find((r) => r.id === 'fomc-20261209')?.status, 'due-now');
  const after = releaseContext(new Date('2026-12-10T12:00:00Z'));
  assert.equal(after.find((r) => r.id === 'fomc-20261209')?.status, 'unverified-post');
  const stale = releaseContext(new Date('2026-12-13T12:00:00Z'));
  assert.equal(stale.find((r) => r.id === 'fomc-20261209'), undefined, 'beyond 48h post window — never context');
});

test('consensus always honestly unknown', () => {
  const ctx = releaseContext(new Date('2026-12-09T19:30:00Z'));
  for (const r of ctx) assert.match(r.consensus, /unknown/);
});

test('calendarNote distinguishes commentary from decisions', () => {
  const noteImminent = calendarNote(new Date('2026-12-08T20:00:00Z'));
  assert.match(noteImminent, /commentary is speculation, not policy/);
  const noteDue = calendarNote(new Date('2026-12-09T19:30:00Z'));
  assert.match(noteDue, /only the official statement is policy/);
  assert.match(noteDue, /press-conference remarks are commentary/);
  const quiet = calendarNote(new Date('2026-12-20T12:00:00Z'));
  assert.equal(quiet, null, 'no note when nothing relevant');
});

test('stale re-alert guard: reports long after release flagged, fresh ones not', () => {
  const stale = isLikelyStaleReleaseReport('2026-12-13T10:00:00Z', new Date('2026-12-11T12:00:00Z'));
  // hmm: now must be within 96h of release — 12-11 is within 96h of 12-09. seen 12-13 is AFTER now though; test semantic: first-seen 3.5 days after release
  assert.equal(stale.stale, true);
  const fresh = isLikelyStaleReleaseReport('2026-12-09T19:15:00Z', new Date('2026-12-09T19:20:00Z'));
  assert.equal(fresh.stale, false);
});

test('London display time included', () => {
  const ctx = releaseContext(new Date('2026-12-09T19:30:00Z'));
  assert.match(ctx[0].releaseAtLondon, /London/);
});
