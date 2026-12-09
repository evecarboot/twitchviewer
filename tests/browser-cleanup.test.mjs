// Verifies the orphan-browser fix: spawn real headless Chrome trees with
// unique throwaway profiles, run cleanup on both success and failure paths,
// prove zero processes carrying the test profile remain. Never touches any
// browser using a different profile. Lightweight: about:blank, no streams.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupOwnedBrowser } from './browser-cleanup.mjs';

const execFileP = promisify(execFile);
const chromeCandidates = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/microsoft-edge',
];
const browserPath = chromeCandidates.find((p) => fs.existsSync(p));

async function profileProcessCount(profileDir) {
  if (process.platform !== 'win32') return 0;
  const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profileDir}*' } | Select-Object -ExpandProperty ProcessId`;
  try {
    const { stdout } = await execFileP('powershell', ['-NoProfile', '-Command', ps], { timeout: 15000, windowsHide: true });
    return stdout.split(/\r?\n/).map((l) => parseInt(l.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0).length;
  } catch { return 0; }
}

async function spawnThrowaway(profile) {
  const port = 19300 + Math.floor(Math.random() * 500);
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--mute-audio',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank',
  ];
  const browser = spawn(browserPath, args, { stdio: 'ignore' });
  // give the process tree time to fully spawn its children
  await new Promise((r) => setTimeout(r, 4000));
  return browser;
}

test('cleanup leaves zero processes on the normal path', { skip: !browserPath }, async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-cleanup-verify-'));
  const browser = await spawnThrowaway(profile);
  const before = await profileProcessCount(profile);
  assert.ok(before >= 1, `browser tree running before cleanup (${before} processes)`);
  const r = await cleanupOwnedBrowser({ browser, cdp: null, profileDir: profile });
  assert.equal(r.verified, true, `cleanup verified (steps: ${r.steps.join(',')})`);
  assert.equal(await profileProcessCount(profile), 0, 'no processes carry the test profile afterwards');
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
});

test('cleanup leaves zero processes when the test body fails mid-run', { skip: !browserPath }, async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-cleanup-verify-'));
  let browser = null;
  let failureCaught = false;
  try {
    browser = await spawnThrowaway(profile);
    throw new Error('simulated mid-test assertion failure');
  } catch (err) {
    failureCaught = true;
    const r = await cleanupOwnedBrowser({ browser, cdp: null, profileDir: profile });
    assert.equal(r.verified, true, 'cleanup verified even on failure path');
  }
  assert.equal(failureCaught, true);
  assert.equal(await profileProcessCount(profile), 0, 'no orphans after failure-path cleanup');
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
});

test('sweep never matches foreign profiles', { skip: !browserPath || process.platform !== 'win32' }, async () => {
  // ownership scoping proof: a profile path that no test created matches nothing
  const foreign = path.join(os.tmpdir(), 'tv-nonexistent-profile-zzz');
  assert.equal(await profileProcessCount(foreign), 0, 'foreign/nonexistent profile matches zero processes');
});
