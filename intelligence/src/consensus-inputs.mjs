// Local typed consensus-input interface. This is deliberately NOT an automatic
// collector: entries are appended only through this module (normally the owner
// CLI or an explicitly permitted future adapter). Snapshots are hash-chained so
// accidental/local mutation is detected and the whole ledger fails closed.
// No Forex Factory data is collected or stored by this code.
// MQL5 exposes a documented in-terminal economic-calendar API including
// forecast_value/actual_value, but use requires a locally installed/connected
// MetaTrader terminal and trade-server session; no permissioned standalone
// export/storage interface was validated. Therefore no automatic adapter is
// claimed here. This ledger is the provider-neutral import contract.
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';
import { sha256 } from './util.mjs';

export const CONSENSUS_SCHEMA = 'consensus-snapshot/v1';
export const PERMISSION_BASES = new Set(['owner-entered', 'explicitly-permitted']);
const GENESIS = 'genesis';

export const consensusFile = () => path.join(paths.root, 'consensus-inputs.json');

const cleanText = (v, max = 160) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const isoMs = (v) => Date.parse(v);

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function unsignedEntry(entry) {
  const copy = { ...entry };
  delete copy.previousHash;
  delete copy.integrityHash;
  return copy;
}

export function consensusEntryHash(entry, previousHash = GENESIS) {
  return sha256(previousHash + ':' + canonicalJson(unsignedEntry(entry)));
}

export function sealConsensusEntry(input, { recordedAt, previousHash = GENESIS } = {}) {
  const base = { ...input, recordedAt };
  delete base.previousHash;
  delete base.integrityHash;
  const integrityHash = consensusEntryHash(base, previousHash);
  return { ...base, previousHash, integrityHash };
}

// Structural validation only. Exact release identity/unit/timing validation is
// deliberately repeated against a specific release in release-surprise.mjs so
// wrong-event, wrong-unit or stale evidence can never become usable by accident.
export function structuralConsensusErrors(input) {
  const errors = [];
  const x = input && typeof input === 'object' ? input : {};
  const needStrings = ['schema', 'provider', 'permissionBasis', 'releaseId', 'currency', 'region', 'indicator', 'releaseAt', 'unit', 'measure', 'frequency', 'capturedAt', 'sourceName'];
  for (const k of needStrings) {
    if (typeof x[k] !== 'string' || !x[k].trim()) errors.push(`missing-${k}`);
  }
  if (x.schema !== CONSENSUS_SCHEMA) errors.push('wrong-schema');
  if (!PERMISSION_BASES.has(x.permissionBasis)) errors.push('permission-not-owner-entered-or-explicitly-permitted');
  if (!Number.isFinite(x.value)) errors.push('missing-or-nonnumeric-value');
  if (Math.abs(x.value) > 1e12) errors.push('implausible-value-magnitude');
  if (!Number.isFinite(isoMs(x.releaseAt))) errors.push('invalid-releaseAt');
  if (!Number.isFinite(isoMs(x.capturedAt))) errors.push('invalid-capturedAt');
  if (x.recordedAt != null && !Number.isFinite(isoMs(x.recordedAt))) errors.push('invalid-recordedAt');
  if (x.previousValue != null && !Number.isFinite(x.previousValue)) errors.push('invalid-previousValue');
  if (x.revisedPreviousValue != null && !Number.isFinite(x.revisedPreviousValue)) errors.push('invalid-revisedPreviousValue');
  if (x.measure === 'rate-level' && typeof x.rateBasis !== 'string') errors.push('missing-rateBasis');
  if (x.sourceUrl != null && x.sourceUrl !== '') {
    try {
      const u = new URL(x.sourceUrl);
      if (u.protocol !== 'https:' || u.username || u.password) errors.push('sourceUrl-not-clean-https');
    } catch { errors.push('invalid-sourceUrl'); }
  }
  return errors;
}

function normalizeInput(input) {
  const out = { ...input };
  for (const k of ['schema', 'provider', 'permissionBasis', 'releaseId', 'currency', 'region', 'indicator', 'unit', 'measure', 'frequency', 'rateBasis', 'referencePeriod', 'seriesId', 'sourceName', 'sourceUrl', 'notes']) {
    if (out[k] != null) out[k] = cleanText(out[k], k === 'notes' ? 300 : 160);
  }
  out.currency = out.currency?.toUpperCase();
  out.region = out.region?.toUpperCase();
  if (out.sourceUrl === '') delete out.sourceUrl;
  if (out.notes === '') delete out.notes;
  if (out.previousValue === undefined) out.previousValue = null;
  if (out.revisedPreviousValue === undefined) out.revisedPreviousValue = null;
  return out;
}

export function verifyConsensusLedger(entries) {
  let previousHash = GENESIS;
  let ledgerValid = true;
  const checked = [];
  for (const raw of entries) {
    const expected = consensusEntryHash(raw, raw?.previousHash || GENESIS);
    const valid = !!raw && raw.previousHash === previousHash && raw.integrityHash === expected;
    if (!valid) ledgerValid = false;
    checked.push({ ...raw, integrityValid: valid });
    previousHash = raw?.integrityHash || previousHash;
  }
  return { entries: checked, ledgerValid: entries.length > 0 ? ledgerValid : true };
}

export function readConsensusInputs() {
  try {
    const v = JSON.parse(fs.readFileSync(consensusFile(), 'utf8'));
    if (v.version !== 1 || !Array.isArray(v.entries)) return { entries: [], ledgerValid: false, errors: ['wrong-file-version'] };
    const checked = verifyConsensusLedger(v.entries);
    return { ...checked, errors: [] };
  } catch (e) {
    if (e?.code === 'ENOENT') return { entries: [], ledgerValid: true, errors: [] };
    return { entries: [], ledgerValid: false, errors: ['unparseable-consensus-file'] };
  }
}

function writeConsensusEntries(entries) {
  fs.mkdirSync(paths.root, { recursive: true });
  const tmp = consensusFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2) + '\n');
  fs.renameSync(tmp, consensusFile());
}

// Append one snapshot. recordedAt/previousHash/integrityHash are always assigned
// here — caller-supplied timing/hash fields are rejected so post-release entries
// cannot be backdated through the supported interface. The release-time rule is
// enforced again at calculation time; rejecting here prevents useless clutter.
export function appendConsensusInput(input, { now = new Date(), enforcePreRelease = true } = {}) {
  const errors = structuralConsensusErrors(input);
  if (input?.recordedAt != null || input?.previousHash != null || input?.integrityHash != null) {
    errors.push('recordedAt-and-integrity-fields-are-interface-assigned');
  }
  const clean = normalizeInput(input);
  const nowMs = now.getTime();
  const capturedMs = Date.parse(clean.capturedAt);
  const releaseMs = Date.parse(clean.releaseAt);
  if (Number.isFinite(capturedMs) && capturedMs > nowMs + 5 * 60000) errors.push('capturedAt-in-future');
  if (enforcePreRelease && Number.isFinite(releaseMs) && releaseMs <= nowMs) errors.push('post-release-consensus-entry-rejected');
  if (enforcePreRelease && Number.isFinite(releaseMs) && Number.isFinite(capturedMs) && capturedMs >= releaseMs) errors.push('capturedAt-after-release-rejected');
  if (errors.length) return { ok: false, errors };

  const existing = readConsensusInputs();
  if (!existing.ledgerValid) return { ok: false, errors: ['existing-ledger-integrity-invalid'] };
  const previousHash = existing.entries.length ? existing.entries[existing.entries.length - 1].integrityHash : GENESIS;
  const sealed = sealConsensusEntry(clean, { recordedAt: now.toISOString(), previousHash });
  writeConsensusEntries([...existing.entries.map(({ integrityValid, ...e }) => e), sealed]);
  return { ok: true, entry: sealed, file: consensusFile() };
}

// Shape printed by the CLI. Values are examples only; the interface never
// supplies a consensus value itself.
export function consensusInputTemplate() {
  return {
    schema: CONSENSUS_SCHEMA,
    provider: 'owner-entered',
    permissionBasis: 'owner-entered',
    releaseId: 'fomc-20261209',
    currency: 'USD',
    region: 'US',
    indicator: 'federal-funds-target-range-midpoint',
    releaseAt: '2026-12-09T19:00:00.000Z',
    unit: 'percent',
    measure: 'rate-level',
    frequency: 'point-in-time',
    rateBasis: 'target-range-midpoint',
    value: 4.0,
    capturedAt: '2026-12-09T18:30:00.000Z',
    sourceName: 'owner-entered pre-release note',
    sourceUrl: null,
    previousValue: null,
    revisedPreviousValue: null,
    notes: 'optional local provenance note',
  };
}
