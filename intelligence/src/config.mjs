// Owner-editable configuration. Lives in D:/TwitchViewerIntelligence/config.json,
// NOT in git. Defaults are conservative: observation-only, no delivery.
import fs from 'node:fs';
import { paths } from './paths.mjs';

export const DEFAULT_CONFIG = {
  // Master switch for the capture/inference service. Delivery has its own
  // separate switches — nothing is ever sent anywhere by default.
  enabled: false,

  capture: {
    windowTitle: 'Global Video Wall',
    cadenceMs: 12000,          // within the approved 10–15s band
    maxCadenceMs: 30000,       // adaptive backoff ceiling
    bannerFraction: 0.25,      // bottom fraction of each tile OCRed for headlines
    maxTilesPerCycle: 6,       // round-robin OCR budget per cycle
    tiles: {
      // 4x4 grid, row-major. Static mapping: the wall layout is owner-fixed
      // (kiosk). If the wall layout is rearranged, update this file — see README.
      columns: 4,
      rows: 4,
      order: [
        'cgtn', 'cna', 'cnbc-africa', 'earthwatch',
        'ndtv-profit', 'dw', 'nhk-world', 'fox-weather',
        'al-jazeera', 'cnbc-international', 'abc-australia', 'abc-news-live',
        'sky-news', 'bloomberg', 'schwab-network', 'bbc-news',
      ],
      // cnbc-international may actually show France 24 (wall fallback).
      fallbacks: { 'cnbc-international': 'france-24' },
    },
  },

  ocr: {
    langPath: 'D:/TwitchViewerIntelligence/tessdata',
    lang: 'eng',
  },

  governor: {
    maxOwnRssMiB: 768,          // node + OCR worker budget (excludes llama child)
    minSystemFreeGiB: 2.0,      // pause if system free memory drops below
    cpuPausePercent: 85,        // pause if sustained system CPU above this
    cpuSampleWindowMs: 15000,
    llmMaxRssMiB: 2048,
  },

  memoryRecovery: {
    enabled: true,
    // Start OCR-worker recovery below the hard 768 MiB governor budget. The
    // lower clear threshold is hysteresis: falling a few MiB below the start
    // threshold does not immediately erase a high-memory episode.
    startRssMiB: 704,
    clearRssMiB: 640,
    cooldownMs: 10 * 60000,
    failureCooldownMs: 2 * 60000,
    maxRecyclesPerHour: 3,
    maxFailedRecyclesPerHour: 2,
    controlledRestart: {
      // Safe by default: a restart design exists, but the service never exits
      // itself unless explicitly configured AND launched by a supervisor that
      // sets INTEL_SUPERVISED=1. No scheduled-task behavior is changed here.
      enabled: false,
      requireSupervised: true,
      maxPerHour: 2,
      exitCode: 42,
    },
  },

  llm: {
    enabled: true,              // master switch for the OPTIONAL model layer;
                                // deterministic fallback always operates
    exePath: 'D:/TwitchViewerIntelligence/llama/llama-cli.exe',
    modelPath: 'D:/TwitchViewerIntelligence/models/qwen3-1.7b-q4km.gguf',
    threads: 2,
    maxTokens: 220,
    timeoutMs: 90000,
    maxInvocationsPerHour: 30,
    maxQueueDepth: 1,           // fire-and-forget: at most one pending extraction; without this the bound never engaged
  },

  store: {
    observationRetentionDays: 7,
    eventRetentionDays: 90,
    outboxRetentionDays: 30,
  },

  discord: {
    deliveryEnabled: false,     // requires BOTH this flag and a configured secret
    webhookConfigured: false,   // set true by interactive setup only
    dryRunSpoolDir: 'D:/TwitchViewerIntelligence/outbox-spool',
    immediateMinTier: 'high',   // high/critical send immediately when enabled
    digestIntervalMs: 10800000, // 3h
    digestMaxItems: 8,
    rateLimitPerHour: 12,
    briefingEnabled: true,
    briefingHourLondon: 5,
  },

  economicCalendar: {
    // No legitimate free automated consensus source verified yet — explicitly
    // unknown. The typed local input ledger is owner-entered/explicitly
    // permitted evidence only; automatic collection is disabled by default.
    source: null,
    consensus: {
      automaticCollection: false,
      provider: null,
      maxPreReleaseAgeHours: 72,
    },
    releaseSurprise: {
      enabled: true,
      pendingDeadlineMs: 6 * 60000,
      postReleaseMatchHours: 6,
    },
  },

  officialUkSources: {
    // Bounded source-native lane for exact official UK series evidence. This
    // is independent of OCR; delivery remains governed by the ordinary event,
    // research, identity, outbox, tier and dry-run gates. Network access is
    // limited to the verified official structured endpoint when the service is enabled.
    enabled: true,
    pollIntervalMs: 15 * 60 * 1000,
    postReleaseActivationHours: 6,
  },

  sourceReliability: {
    // Owner-adjustable 0..1 editorial reliability weights used in confidence.
    default: 0.7,
    overrides: { 'ons-official-api': 0.95, 'boe-official-iadb': 0.95 },
  },
};

export function loadConfig() {
  let user = {};
  const exists = fs.existsSync(paths.config);
  if (exists) {
    try {
      user = JSON.parse(fs.readFileSync(paths.config, 'utf8'));
    } catch (err) {
      // Malformed config must not crash-loop the service; run with defaults
      // and surface the error through status reporting.
      return { config: structuredClone(DEFAULT_CONFIG), error: `config parse error: ${err.message}`, userFile: true };
    }
  }
  return { config: mergeDeep(structuredClone(DEFAULT_CONFIG), user), error: null, userFile: exists };
}

export function writeDefaultConfig() {
  if (!fs.existsSync(paths.config)) {
    fs.writeFileSync(paths.config, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n');
    return true;
  }
  return false;
}

function mergeDeep(base, override) {
  for (const [k, v] of Object.entries(override || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      mergeDeep(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}
