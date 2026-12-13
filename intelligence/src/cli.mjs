// Owner CLI: status, setup, enable/disable, secret management, stop.
// All local-only — reads the status file / config / lock; never network.
//
// usage:
//   node src/cli.mjs status              — health/status summary
//   node src/cli.mjs setup               — first-time setup (dirs, config, provenance checks)
//   node src/cli.mjs enable              — enable capture/inference (observation-only)
//   node src/cli.mjs disable             — disable capture/inference
//   node src/cli.mjs setup-discord       — interactive webhook secret setup (DPAPI)
//   node src/cli.mjs remove-discord      — delete stored webhook secret
//   node src/cli.mjs delivery-on         — enable LIVE delivery (requires secret; explicit)
//   node src/cli.mjs delivery-off        — return to dry-run spooling
//   node src/cli.mjs stop                — ask a running service to stop (removes lock if dead)
//   node src/cli.mjs events [n]          — show recent events summary
//   node src/cli.mjs consensus-template  — print typed pre-release consensus input shape
//   node src/cli.mjs consensus-add file  — immutable-append one validated local consensus snapshot
//   node src/cli.mjs consensus-list      — list local consensus ledger integrity and entries
//   node src/cli.mjs doctor              — verify runtime prerequisites honestly
import fs from 'node:fs';
import readline from 'node:readline';
import { paths, ensureDirs } from './paths.mjs';
import { loadConfig, writeDefaultConfig, DEFAULT_CONFIG } from './config.mjs';
import { Secrets } from './secrets.mjs';
import { Store } from './store.mjs';
import { londonNow } from './clock.mjs';
import { appendConsensusInput, consensusInputTemplate, readConsensusInputs } from './consensus-inputs.mjs';

const cmd = process.argv[2] || 'status';

function readConfigFile() {
  if (!fs.existsSync(paths.config)) return null;
  try { return JSON.parse(fs.readFileSync(paths.config, 'utf8')); } catch { return null; }
}

function writeConfigFile(obj) {
  fs.writeFileSync(paths.config, JSON.stringify(obj, null, 2) + '\n');
}

async function main() {
  ensureDirs();
  switch (cmd) {
    case 'setup': {
      const created = writeDefaultConfig();
      console.log(created ? `wrote default config to ${paths.config}` : `config already exists at ${paths.config}`);
      console.log('data root:', paths.root);
      console.log('\nNext steps:');
      console.log('  node src/cli.mjs doctor       — verify capture/OCR/model prerequisites');
      console.log('  node src/cli.mjs enable       — enable observation-only capture');
      console.log('  node src/cli.mjs setup-discord — (optional, later) configure webhook for delivery');
      break;
    }

    case 'doctor': {
      await doctor();
      break;
    }

    case 'status': {
      if (!fs.existsSync(paths.status)) {
        console.log('no status file — service has not run (or not written status yet)');
        console.log('config:', fs.existsSync(paths.config) ? 'present' : 'missing (run setup)');
        break;
      }
      const st = JSON.parse(fs.readFileSync(paths.status, 'utf8'));
      console.log(`service running: ${st.running}  enabled: ${st.enabled}  mode: ${st.deliveryMode}`);
      console.log(`llm: ${st.llmMode}`);
      console.log(`cycles: ${st.cycles}  last cycle: ${st.lastCycleAt}  capture: ${st.lastCaptureOk}  cadence: ${st.cadenceMs}ms`);
      console.log(`governor: paused=${st.governor.paused} cpu=${st.governor.metrics.sustainedCpuPct}% freeMem=${st.governor.metrics.systemFreeGiB}GiB rss=${st.governor.metrics.ownRssMiB}MiB`);
      if (st.governor.reasons?.length) console.log('  pause reasons:', st.governor.reasons.join('; '));
      if (st.memory?.current) console.log(`memory: rss=${st.memory.current.rss}MiB heap=${st.memory.current.heapUsed}/${st.memory.current.heapTotal}MiB external=${st.memory.current.external}MiB arrayBuffers=${st.memory.current.arrayBuffers}MiB peak=${st.memory.peakRssMiB}MiB delta=${st.memory.deltaSinceFirstSampleMiB}MiB`);
      if (st.memoryRecovery) console.log(`memory recovery: action=${st.memoryRecovery.lastDecision?.action || 'none'} recycled=${st.ocr?.recycles || 0} failures=${st.ocr?.recycleFailures || 0} cooldown=${st.memoryRecovery.cooldownUntil || 'none'}`);
      console.log(`pipeline: ${JSON.stringify(st.pipeline)}`);
      console.log(`ocr: ${JSON.stringify(st.ocr)}`);
      console.log(`llm: ${JSON.stringify(st.llm)}`);
      console.log(`outbox: ${JSON.stringify(st.outbox)}`);
      console.log(`store: ${JSON.stringify(st.store)}`);
      console.log(`status as of ${st.now} (${st.london})`);
      break;
    }

    case 'enable': {
      const cfg = readConfigFile() || structuredClone(DEFAULT_CONFIG);
      cfg.enabled = true;
      writeConfigFile(cfg);
      console.log('capture/inference ENABLED (observation-only). Delivery remains dry-run unless separately configured.');
      console.log('restart the service for the change to take effect if it is already running.');
      break;
    }

    case 'disable': {
      const cfg = readConfigFile() || structuredClone(DEFAULT_CONFIG);
      cfg.enabled = false;
      writeConfigFile(cfg);
      console.log('capture/inference DISABLED. The service will idle without capturing.');
      break;
    }

    case 'setup-discord': {
      const secrets = new Secrets();
      if (secrets.hasWebhook()) {
        console.log('a webhook secret already exists. Run remove-discord first to replace it.');
        break;
      }
      const url = await promptHidden('Paste Discord webhook URL (input hidden, stored DPAPI-encrypted, never logged): ');
      if (!url) { console.log('aborted — empty input'); break; }
      try {
        await secrets.storeWebhook(url.trim());
        const ok = await secrets.verify();
        if (!ok) throw new Error('verification-after-store failed');
        const cfg = readConfigFile() || structuredClone(DEFAULT_CONFIG);
        cfg.discord.webhookConfigured = true;
        writeConfigFile(cfg);
        console.log('webhook stored DPAPI-encrypted and verified decryptable. Delivery is STILL dry-run.');
        console.log('To enable real delivery later: node src/cli.mjs delivery-on');
      } catch (err) {
        console.log('setup failed:', err.message);
      }
      break;
    }

    case 'remove-discord': {
      new Secrets().removeWebhook();
      const cfg = readConfigFile() || structuredClone(DEFAULT_CONFIG);
      cfg.discord.webhookConfigured = false;
      cfg.discord.deliveryEnabled = false;
      writeConfigFile(cfg);
      console.log('webhook secret removed; delivery disabled and returned to dry-run.');
      break;
    }

    case 'delivery-on': {
      const secrets = new Secrets();
      const cfg = readConfigFile() || structuredClone(DEFAULT_CONFIG);
      if (!secrets.hasWebhook() || !cfg.discord.webhookConfigured) {
        console.log('refusing: no verified webhook secret. Run setup-discord first.');
        break;
      }
      if (!(await secrets.verify())) {
        console.log('refusing: webhook secret failed decryption verification.');
        break;
      }
      cfg.discord.deliveryEnabled = true;
      writeConfigFile(cfg);
      console.log('LIVE DELIVERY ENABLED. High/critical alerts and digests will post to Discord.');
      console.log('Restart the service if running. delivery-off returns to dry-run.');
      break;
    }

    case 'delivery-off': {
      const cfg = readConfigFile() || structuredClone(DEFAULT_CONFIG);
      cfg.discord.deliveryEnabled = false;
      writeConfigFile(cfg);
      console.log('delivery disabled — back to dry-run spooling.');
      break;
    }

    case 'stop': {
      if (!fs.existsSync(paths.lock)) {
        console.log('no lock file — service not running');
        break;
      }
      try {
        const lock = JSON.parse(fs.readFileSync(paths.lock, 'utf8'));
        if (lock.pid) {
          try {
            process.kill(lock.pid, 'SIGTERM');
            console.log(`sent stop signal to pid ${lock.pid}`);
          } catch (err) {
            console.log(`pid ${lock.pid} not reachable (${err.code || err.message}); removing stale lock`);
            fs.unlinkSync(paths.lock);
          }
        }
      } catch {
        fs.unlinkSync(paths.lock);
        console.log('removed unreadable lock file');
      }
      break;
    }

    case 'events': {
      const n = parseInt(process.argv[3] || '10', 10);
      const store = new Store();
      const since = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
      const events = store.recentEvents(since, n);
      if (!events.length) console.log('no events in the last 48h');
      for (const ev of events) {
        console.log(`#${ev.id} [${ev.tier}/${ev.urgency}] conf=${(ev.confidence * 100).toFixed(0)}% src=${ev.sources.join('+')} x${ev.confirmationCount} ${ev.status}`);
        console.log(`   ${ev.canonicalHeadline.slice(0, 120)}`);
        console.log(`   ${ev.taxonomy.join(',') || '-'} · updated ${ev.updatedAt}`);
      }
      store.close();
      break;
    }

    case 'consensus-template': {
      console.log(JSON.stringify(consensusInputTemplate(), null, 2));
      console.log('\nSave one completed object as JSON, then: node src/cli.mjs consensus-add <file>');
      console.log('The interface assigns recordedAt and a hash chain itself; both capture and record must predate the release.');
      break;
    }

    case 'consensus-add': {
      const file = process.argv[3];
      if (!file) {
        console.log('usage: node src/cli.mjs consensus-add <json-file>');
        process.exit(2);
      }
      let input;
      try {
        input = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        console.log('failed to read JSON input:', err.message);
        process.exit(2);
      }
      const r = appendConsensusInput(input);
      if (!r.ok) {
        console.log('consensus input rejected:', r.errors.join(', '));
        process.exit(2);
      }
      console.log(`consensus snapshot immutable-appended for ${r.entry.releaseId} at ${r.entry.recordedAt}`);
      console.log(`ledger: ${r.file}`);
      break;
    }

    case 'consensus-list': {
      const ledger = readConsensusInputs();
      console.log(`ledger integrity: ${ledger.ledgerValid ? 'valid' : 'INVALID — all automatic use fails closed'}`);
      if (!ledger.entries.length) console.log('no consensus snapshots recorded');
      for (const e of ledger.entries) {
        console.log(`${e.releaseId} ${e.currency} ${e.indicator} value=${e.value}${e.unit === 'percent' ? '%' : ''} captured=${e.capturedAt} recorded=${e.recordedAt} provider=${e.provider} basis=${e.permissionBasis}`);
      }
      break;
    }

    default:
      console.log(`unknown command: ${cmd}`);
      process.exit(2);
  }
}

async function doctor() {
  const checks = [];
  const ok = (name, pass, detail) => {
    checks.push({ name, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  };

  // capture helper
  const capExe = paths.bin + '/capture.exe';
  ok('capture helper present', fs.existsSync(capExe), capExe);

  // tessdata
  const tess = paths.tessdata + '/eng.traineddata.gz';
  ok('tessdata eng vendored (gz)', fs.existsSync(tess), tess);

  // llama runtime
  const { config } = loadConfig();
  ok('llama-cli present', fs.existsSync(config.llm.exePath), config.llm.exePath);
  ok('model present', fs.existsSync(config.llm.modelPath), config.llm.modelPath);

  // disk space on D:
  try {
    const st = fs.statfsSync ? fs.statfsSync('D:/') : null;
    if (st) ok('D: free space > 5 GiB', st.bavail * st.bsize > 5 * 1073741824, `${(st.bavail * st.bsize / 1073741824).toFixed(1)} GiB free`);
  } catch {}

  // config
  ok('config file present', fs.existsSync(paths.config), paths.config);

  // delivery state honesty
  const secrets = new Secrets();
  console.log(`\nwebhook secret: ${secrets.hasWebhook() ? 'present' : 'absent (delivery impossible — dry-run only)'}`);
  console.log(`delivery enabled: ${config.discord.deliveryEnabled}  webhookConfigured: ${config.discord.webhookConfigured}`);
  console.log(`capture enabled: ${config.enabled}`);
}

function promptHidden(query) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    // mute output after printing the query
    const origWrite = rl._writeToOutput;
    rl._writeToOutput = function (s) {
      if (s.includes(query)) origWrite.call(rl, s);
      else origWrite.call(rl, '*');
    };
    rl.question(query, (answer) => {
      rl.close();
      console.log();
      resolve(answer);
    });
  });
}

main().catch((err) => {
  console.error('cli error:', err.message);
  process.exit(1);
});
