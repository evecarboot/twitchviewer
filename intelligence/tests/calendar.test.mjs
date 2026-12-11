// Economic calendar tests: verified seed provenance, UTC/DST correctness,
// before/at/after awareness, decision-vs-commentary distinction, staleness.
import test from 'node:test';
import fs0 from 'node:fs';
import os0 from 'node:os';
import path0 from 'node:path';
process.env.INTEL_DATA_ROOT = fs0.mkdtempSync(path0.join(os0.tmpdir(), 'cal-test-root-'));
const {releaseContext, calendarNote, isLikelyStaleReleaseReport, SCHEDULE, parseFomcDecision, releaseResultStatus, refreshReleaseResults, fomcStatementUrl, readReleaseResults} = await import('../src/calendar.mjs');
const {paths} = await import('../src/paths.mjs');
const SCHED2 = SCHEDULE;
import assert from 'node:assert/strict';


test('seed is verified-official FOMC 2026 with provenance, 8 meetings', () => {
  assert.equal(SCHEDULE.filter((e) => e.id.startsWith('fomc-') && e.releaseAt.startsWith('2026')).length, 8);
  for (const ev of SCHEDULE.filter((e) => e.id.startsWith('fomc-'))) {
    assert.equal(ev.verified, true);
    assert.match(ev.provenance, /federalreserve\.gov/);
    assert.match(ev.releaseAt, /^202[67]-/);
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

// --- production release-result integration ---

import fs2 from 'node:fs';
import os2 from 'node:os';
import path2 from 'node:path';

test('parser extracts real 2026-12-09 decision from official statement fixture (hike 0.25pt)', () => {
  const txt = fs2.readFileSync(new URL('./fixtures/fed-statement-20261209.txt', import.meta.url), 'utf8');
  const r = parseFomcDecision(txt);
  assert.equal(r.outcome, 'hike');
  assert.equal(r.magnitude, 0.25);
  assert.match(r.rangeText, /4-1\/4/);
});

test('parser never invents: commentary without decision sentence yields null', () => {
  assert.equal(parseFomcDecision('Analysts expect the Fed might consider cutting rates soon perhaps'), null);
  assert.equal(parseFomcDecision(''), null);
});

test('hold and cut parse correctly with magnitudes', () => {
  const hold = parseFomcDecision('The Committee decided to maintain the target range for the federal funds rate at 4 to 4-1/4 percent.');
  assert.equal(hold.outcome, 'hold');
  const cut = parseFomcDecision('The Committee decided to lower the target range for the federal funds rate by 1/2 percentage point to 3 to 3-1/4 percent.');
  assert.equal(cut.outcome, 'cut');
  assert.equal(cut.magnitude, 0.5);
  const decimal = parseFomcDecision('The Committee decided to raise the target range for the federal funds rate by 0.25 percentage point to 4 to 4-1/4 percent.');
  assert.equal(decimal.outcome, 'hike');
  assert.equal(decimal.magnitude, 0.25);
});

test('2027 dates now seeded with provenance', () => {
  const y27 = SCHED2.filter((e) => e.id.startsWith('fomc-') && e.releaseAt.startsWith('2027'));
  assert.equal(y27.length, 8);
  assert.match(y27[0].provenance, /federalreserve\.gov/);
});

test('release states: upcoming/imminent before, released-result-unknown without fetch, released-result-known with parsed cache', () => {
  const ev = SCHED2.find((e) => e.id === 'fomc-20261209');
  assert.equal(releaseResultStatus(ev, {}, new Date('2026-12-08T20:00:00Z')).state, 'imminent');
  assert.equal(releaseResultStatus(ev, {}, new Date('2026-12-01T00:00:00Z')).state, 'upcoming');
  assert.equal(releaseResultStatus(ev, {}, new Date('2026-12-09T20:00:00Z')).state, 'released-result-unknown');
  const withResult = {'fomc-20261209': {parsed: {outcome: 'hike', magnitude: 0.25}, url: 'https://www.federalreserve.gov/x'}};
  const st = releaseResultStatus(ev, withResult, new Date('2026-12-09T20:00:00Z'));
  assert.equal(st.state, 'released-result-known');
  assert.equal(st.result.outcome, 'hike');
});

test('refresh failure leaves result unknown, never guesses', async () => {
  fs2.rmSync(path2.join(paths.root, 'release-results.json'), {force: true});
  const results = await refreshReleaseResults(async () => { throw new Error('network down'); }, new Date('2026-12-09T21:00:00Z'));
  assert.equal(results['fomc-20261209'].parsed, null);
  assert.match(results['fomc-20261209'].error, /network/);
});

test('refreshReleaseResults fetches official statement, parses, caches — mock transport', async () => {
  fs2.rmSync(path2.join(paths.root, 'release-results.json'), {force: true});
  const fixture = fs2.readFileSync(new URL('./fixtures/fed-statement-20261209.txt', import.meta.url), 'utf8');
  const html = '<html><body><p>' + fixture + '</p></body></html>';
  const bytes = Buffer.from(html);
  const mockRes = {ok: true, status: 200, body: {getReader() { let sent = false; return {async read() { if (sent) return {done: true}; sent = true; return {done: false, value: new Uint8Array(bytes)}; }, async cancel() {}}; }}};
  const calls = [];
  const results = await refreshReleaseResults(async (url, opts) => { calls.push(url); assert.equal(opts.redirect, 'error'); return mockRes; }, new Date('2026-12-09T21:00:00Z'));
  assert.equal(calls.length, 1, 'exactly one due release fetched');
  assert.match(calls[0], /monetary20261209a\.htm/, 'fixed official statement URL');
  assert.equal(results['fomc-20261209'].parsed.outcome, 'hike', 'parsed from official text — never hardcoded');
  // second refresh must not refetch (cached)
  const again = await refreshReleaseResults(async () => { throw new Error('must not refetch'); }, new Date('2026-12-09T22:00:00Z'));
  assert.equal(again['fomc-20261209'].parsed.outcome, 'hike');
});
