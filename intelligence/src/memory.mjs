// Bounded memory diagnostics and recovery policy. The monitor is intentionally
// cheap: one process.memoryUsage() snapshot per service cycle/status write and
// a fixed-size ring of recent samples. Recovery policy is separate from the
// OCR mechanism so thresholds, hysteresis and cooldowns can be tested without
// real OCR or a live capture device.

const MIB = 1048576;

export function memoryUsageMiB() {
  const m = process.memoryUsage();
  return {
    at: new Date().toISOString(),
    rss: +(m.rss / MIB).toFixed(1),
    heapUsed: +(m.heapUsed / MIB).toFixed(1),
    heapTotal: +(m.heapTotal / MIB).toFixed(1),
    external: +(m.external / MIB).toFixed(1),
    arrayBuffers: +(((m.arrayBuffers ?? 0) / MIB).toFixed(1)),
  };
}

export class MemoryMonitor {
  constructor({ maxSamples = 180 } = {}) {
    this.maxSamples = maxSamples;
    this.samples = [];
    this.recycles = [];
  }

  sample(usage = memoryUsageMiB()) {
    this.samples.push(usage);
    if (this.samples.length > this.maxSamples) this.samples.splice(0, this.samples.length - this.maxSamples);
    return usage;
  }

  noteRecycle(reason, at = new Date().toISOString()) {
    this.recycles.push({ at, reason: String(reason || 'memory-recovery').slice(0, 120) });
    if (this.recycles.length > 24) this.recycles.splice(0, this.recycles.length - 24);
  }

  diagnostics() {
    const first = this.samples[0] || null;
    const current = this.samples[this.samples.length - 1] || null;
    const peak = this.samples.reduce((a, x) => Math.max(a, x.rss), 0) || null;
    return {
      current,
      peakRssMiB: peak,
      deltaSinceFirstSampleMiB: first && current ? +(current.rss - first.rss).toFixed(1) : null,
      samples: this.samples.length,
      sampleWindow: this.maxSamples,
      // Bounded recent history only. Full values are small objects, but this is
      // still deliberately capped so status cannot become a memory sink.
      recent: this.samples.slice(-12),
      recentRecycles: this.recycles.slice(-8),
    };
  }
}

export class MemoryRecovery {
  constructor(cfg = {}) {
    this.cfg = {
      enabled: cfg.enabled !== false,
      startRssMiB: cfg.startRssMiB ?? 704,
      clearRssMiB: cfg.clearRssMiB ?? 640,
      cooldownMs: cfg.cooldownMs ?? 10 * 60000,
      failureCooldownMs: cfg.failureCooldownMs ?? 2 * 60000,
      maxRecyclesPerHour: cfg.maxRecyclesPerHour ?? 3,
      maxFailedRecyclesPerHour: cfg.maxFailedRecyclesPerHour ?? 2,
    };
    this.highSince = null;
    this.cooldownUntil = 0;
    this.restartSuppressedUntil = 0;
    this.recycleTimes = [];
    this.failureTimes = [];
    this.lastDecision = null;
    this.lastOutcome = null;
  }

  prune(nowMs) {
    const cutoff = nowMs - 3600000;
    this.recycleTimes = this.recycleTimes.filter((t) => t > cutoff);
    this.failureTimes = this.failureTimes.filter((t) => t > cutoff);
  }

  evaluate(usage, nowMs = Date.now()) {
    if (!this.cfg.enabled) return this.decision('disabled', usage, nowMs);
    this.prune(nowMs);
    const rss = usage?.rss;
    if (!Number.isFinite(rss)) return this.decision('memory-unknown', usage, nowMs);

    // Hysteresis: crossing below the start threshold alone is not recovery;
    // the process must fall below the lower clear threshold before the episode
    // is considered finished. Conversely, memory between the thresholds does
    // not start a new episode unless it later crosses the high threshold.
    if (rss < this.cfg.clearRssMiB) {
      this.highSince = null;
      return this.decision('within-hysteresis-clear', usage, nowMs);
    }
    if (rss < this.cfg.startRssMiB && this.highSince == null) {
      return this.decision('within-budget', usage, nowMs);
    }
    if (rss >= this.cfg.startRssMiB && this.highSince == null) this.highSince = nowMs;

    if (nowMs < this.restartSuppressedUntil) return this.decision('restart-suppressed-cooldown', usage, nowMs);
    if (nowMs < this.cooldownUntil) return this.decision('recycle-cooldown', usage, nowMs);
    if (this.failureTimes.length >= this.cfg.maxFailedRecyclesPerHour || this.recycleTimes.length >= this.cfg.maxRecyclesPerHour) {
      return this.decision('restart-required', usage, nowMs);
    }
    return this.decision('recycle-requested', usage, nowMs);
  }

  decision(action, usage, nowMs) {
    this.lastDecision = {
      action,
      rssMiB: usage?.rss ?? null,
      at: new Date(nowMs).toISOString(),
      highSince: this.highSince == null ? null : new Date(this.highSince).toISOString(),
      cooldownUntil: this.cooldownUntil ? new Date(this.cooldownUntil).toISOString() : null,
      recyclesLastHour: this.recycleTimes.length,
      failedRecyclesLastHour: this.failureTimes.length,
    };
    return this.lastDecision;
  }

  recordRecycleResult(result, postUsage, nowMs = Date.now()) {
    this.prune(nowMs);
    if (result?.recycled) {
      this.recycleTimes.push(nowMs);
      this.cooldownUntil = nowMs + this.cfg.cooldownMs;
    } else if (result?.reason === 'busy') {
      // Busy is a transient precondition, not a recovery failure. Back off
      // briefly without moving closer to restart escalation.
      this.cooldownUntil = nowMs + Math.min(30000, this.cfg.failureCooldownMs);
    } else if (result?.reason === 'stopped') {
      this.cooldownUntil = nowMs + this.cfg.failureCooldownMs;
    } else {
      // Both an actual termination failure and 'worker-not-running' while RSS
      // is excessive are ineffective recovery outcomes: if there is no worker
      // left to recycle, only a controlled process restart can reset the high
      // memory state. They therefore share the bounded failure budget.
      this.failureTimes.push(nowMs);
      this.cooldownUntil = nowMs + this.cfg.failureCooldownMs;
    }
    if (Number.isFinite(postUsage?.rss) && postUsage.rss < this.cfg.clearRssMiB) this.highSince = null;
    this.lastOutcome = {
      at: new Date(nowMs).toISOString(),
      result: result?.recycled ? 'recycled' : `not-recycled:${result?.reason || 'unknown'}`,
      postRssMiB: postUsage?.rss ?? null,
      cooldownUntil: new Date(this.cooldownUntil).toISOString(),
    };
    return this.lastOutcome;
  }

  suppressRestart(nowMs = Date.now(), durationMs = 3600000) {
    this.restartSuppressedUntil = nowMs + durationMs;
  }

  status() {
    return {
      enabled: this.cfg.enabled,
      thresholds: {
        startRssMiB: this.cfg.startRssMiB,
        clearRssMiB: this.cfg.clearRssMiB,
      },
      highSince: this.highSince == null ? null : new Date(this.highSince).toISOString(),
      cooldownUntil: this.cooldownUntil ? new Date(this.cooldownUntil).toISOString() : null,
      restartSuppressedUntil: this.restartSuppressedUntil ? new Date(this.restartSuppressedUntil).toISOString() : null,
      lastDecision: this.lastDecision,
      lastOutcome: this.lastOutcome,
    };
  }
}
