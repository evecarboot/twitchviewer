// DPAPI-protected webhook secret storage. The webhook URL is encrypted with
// Windows DPAPI (CurrentUser scope) via PowerShell — meaning it can only be
// decrypted by this user account on this machine. Never in git, never in CLI
// args (plaintext passes through stdin only), never in logs. Decryption
// happens at send-time only, in memory.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';

const SECRET_FILE = () => path.join(paths.secrets, 'discord-webhook.dpapi');

// Runs PowerShell with the given script; optional stdin payload keeps secrets
// out of the process command line entirely.
function runPowerShell(script, stdinText = null, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message || 'powershell error').slice(0, 200)));
        else resolve(String(stdout).trim());
      });
    if (stdinText != null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

export class Secrets {
  hasWebhook() {
    return fs.existsSync(SECRET_FILE());
  }

  // Interactive setup only: encrypt and store. The plaintext webhook passes
  // through stdin+memory only; never written unencrypted, never in argv.
  async storeWebhook(webhookUrl) {
    if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/.test(webhookUrl)) {
      throw new Error('webhook does not look like a Discord webhook URL — refusing to store');
    }
    fs.mkdirSync(paths.secrets, { recursive: true });
    const script = [
      '$ErrorActionPreference="Stop"',
      ' $plain=[Console]::In.ReadToEnd()',
      ' $in=[Text.Encoding]::UTF8.GetBytes($plain)',
      ' Add-Type -AssemblyName System.Security',
      ' $enc=[Security.Cryptography.ProtectedData]::Protect($in,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
      ' [Console]::Out.Write([Convert]::ToBase64String($enc))',
    ].join(';');
    const encB64 = await runPowerShell(script, webhookUrl);
    if (!encB64 || encB64.length < 40) throw new Error('DPAPI protect produced no output');
    const tmp = SECRET_FILE() + '.tmp';
    fs.writeFileSync(tmp, encB64, { mode: 0o600 });
    fs.renameSync(tmp, SECRET_FILE());
    return true;
  }

  // Decrypt in-memory. Returns null if absent/unreadable. NEVER log the result.
  // The encrypted blob in argv is not sensitive (it is ciphertext).
  async decryptWebhook() {
    if (!this.hasWebhook()) return null;
    try {
      const encB64 = fs.readFileSync(SECRET_FILE(), 'utf8').trim();
      const script = [
        '$ErrorActionPreference="Stop"',
        ` $enc=[Convert]::FromBase64String('${encB64}')`,
        ' Add-Type -AssemblyName System.Security',
        ' $dec=[Security.Cryptography.ProtectedData]::Unprotect($enc,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
        ' [Console]::Out.Write([Convert]::ToBase64String($dec))',
      ].join(';');
      const plainB64 = await runPowerShell(script);
      if (!plainB64) return null;
      return Buffer.from(plainB64, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }

  // Verify decryptability without exposing the value: returns boolean only.
  async verify() {
    const v = await this.decryptWebhook();
    return typeof v === 'string' && v.startsWith('https://');
  }

  removeWebhook() {
    try { fs.unlinkSync(SECRET_FILE()); } catch {}
  }
}
