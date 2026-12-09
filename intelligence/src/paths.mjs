// Data-path resolution for the intelligence sidecar.
// Everything lives under D:/TwitchViewerIntelligence — never in the source
// checkout, never on C: beyond what Node itself uses.
import fs from 'node:fs';
import path from 'node:path';

export const DATA_ROOT = process.env.INTEL_DATA_ROOT || 'D:/TwitchViewerIntelligence';

export const paths = {
  root: DATA_ROOT,
  config: path.join(DATA_ROOT, 'config.json'),
  db: path.join(DATA_ROOT, 'data', 'intelligence.sqlite'),
  tmp: path.join(DATA_ROOT, 'tmp'),
  bin: path.join(DATA_ROOT, 'bin'),
  tessdata: path.join(DATA_ROOT, 'tessdata'),
  models: path.join(DATA_ROOT, 'models'),
  llama: path.join(DATA_ROOT, 'llama'),
  secrets: path.join(DATA_ROOT, 'secrets'),
  outboxSpool: path.join(DATA_ROOT, 'outbox-spool'),
  logs: path.join(DATA_ROOT, 'logs'),
  status: path.join(DATA_ROOT, 'status.json'),
  lock: path.join(DATA_ROOT, 'service.lock'),
};

export function ensureDirs() {
  for (const key of ['root', 'tmp', 'bin', 'tessdata', 'models', 'llama', 'secrets', 'outboxSpool', 'logs']) {
    fs.mkdirSync(paths[key] === paths.root ? paths.root : paths[key], { recursive: true });
  }
  fs.mkdirSync(path.dirname(paths.db), { recursive: true });
}
