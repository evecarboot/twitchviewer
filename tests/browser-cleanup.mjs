// Bounded, ownership-verified browser cleanup for tests.
// Why this exists: browser.kill('SIGKILL') on Windows terminates only the
// direct child — Chrome's process tree (gpu/renderer/utility) survives, and
// the launcher often re-parents the real browser process. Repeated test runs
// orphaned 111 chrome processes on this machine.
//
// Strategy, in order:
//  1. graceful CDP Browser.close (the whole tree exits itself) — bounded wait
//  2. taskkill /T /F on the spawned pid (Windows tree kill) — bounded
//  3. profile-scoped sweep: kill ONLY processes whose command line contains
//     this test's unique --user-data-dir path. Ownership is exact: the live
//     wall browser, the owner's normal Chrome and any remote session use
//     different profile dirs and are never matched.
// Non-Windows: negative-pgid kill when detached, plain kill as fallback.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileP = promisify(execFile);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pidsUsingProfile(profileDir) {
  if (process.platform !== 'win32') return [];
  // backslashes are literal in PowerShell -like patterns; temp paths never
  // contain single quotes. Exact-match ownership: only this test's profile.
  const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profileDir}*' } | Select-Object -ExpandProperty ProcessId`;
  try {
    const { stdout } = await execFileP('powershell', ['-NoProfile', '-Command', ps], { timeout: 15000, windowsHide: true });
    return stdout.split(/\r?\n/).map((l) => parseInt(l.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0);
  } catch { return []; }
}

export async function cleanupOwnedBrowser({ browser = null, cdp = null, profileDir = null, graceMs = 5000 } = {}) {
  const steps = [];
  // 1. graceful shutdown via CDP — lets the browser tear down its own tree
  if (cdp) {
    try {
      const closeP = cdp.send ? cdp.send('Browser.close') : null;
      if (closeP) await Promise.race([closeP.catch(() => {}), sleep(2500)]);
      steps.push('cdp-close-sent');
    } catch { steps.push('cdp-close-failed'); }
    try { cdp.close?.(); } catch {}
  }
  // bounded wait for the tree to exit by itself
  const deadline = Date.now() + graceMs;
  if (browser?.pid) {
    while (Date.now() < deadline) {
      try { process.kill(browser.pid, 0); await sleep(200); }
      catch { break; } // ESRCH — process gone
    }
  }
  // 2. tree kill on the spawned pid (windows) / pgid kill elsewhere
  if (browser?.pid) {
    try {
      if (process.platform === 'win32') {
        await execFileP('taskkill', ['/pid', String(browser.pid), '/T', '/F'], { timeout: 8000, windowsHide: true });
        steps.push('taskkill-tree');
      } else {
        try { process.kill(-browser.pid, 'SIGKILL'); } catch { browser.kill('SIGKILL'); }
        steps.push('pgid-kill');
      }
    } catch { steps.push('kill-noop'); }
  }
  // 3. ownership-scoped sweep: only processes with this test's unique profile
  if (profileDir && process.platform === 'win32') {
    await sleep(400);
    const orphans = await pidsUsingProfile(profileDir);
    for (const pid of orphans) {
      try { await execFileP('taskkill', ['/pid', String(pid), '/T', '/F'], { timeout: 8000, windowsHide: true }); } catch {}
    }
    if (orphans.length) steps.push(`swept-${orphans.length}`);
    // verify: nothing carrying this profile may remain
    const remaining = await pidsUsingProfile(profileDir);
    return { steps, remainingCount: remaining.length, verified: remaining.length === 0 };
  }
  return { steps, remainingCount: 0, verified: true };
}
