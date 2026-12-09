// Resource governor: pauses capture/inference under sustained pressure.
// Implements the milestone constraints: bounded RAM, leave >=2 GiB free,
// back off on sustained CPU pressure, honest status reporting.
import os from 'node:os';

export class Governor {
  constructor(cfg) {
    this.cfg = cfg;
    this.lastCpuTimes = null;
    this.cpuSamples = []; // {t, pct} rolling window
    this.paused = false;
    this.pauseReasons = [];
  }

  // System CPU utilization (0-100) computed from os.cpus() time deltas.
  // os.loadavg() is useless on Windows — this is the correct cross-platform way.
  sampleCpu() {
    const cpus = os.cpus();
    const now = Date.now();
    let idle = 0, total = 0;
    for (const c of cpus) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    const cur = { idle, total, t: now };
    if (this.lastCpuTimes) {
      const dTotal = cur.total - this.lastCpuTimes.total;
      const dIdle = cur.idle - this.lastCpuTimes.idle;
      if (dTotal > 0) {
        const pct = (1 - dIdle / dTotal) * 100;
        this.cpuSamples.push({ t: now, pct });
      }
    }
    this.lastCpuTimes = cur;
    // trim rolling window
    const cutoff = now - this.cfg.cpuSampleWindowMs;
    while (this.cpuSamples.length && this.cpuSamples[0].t < cutoff) this.cpuSamples.shift();
  }

  sustainedCpu() {
    if (!this.cpuSamples.length) return 0;
    const sum = this.cpuSamples.reduce((a, s) => a + s.pct, 0);
    return sum / this.cpuSamples.length;
  }

  // Evaluate constraints; returns {paused, reasons[], metrics}
  evaluate(ownRssMiB) {
    this.sampleCpu();
    const freeGiB = os.freemem() / 1073741824;
    const cpu = this.sustainedCpu();
    const reasons = [];
    if (freeGiB < this.cfg.minSystemFreeGiB) {
      reasons.push(`system free memory ${freeGiB.toFixed(2)} GiB < ${this.cfg.minSystemFreeGiB} GiB floor`);
    }
    if (this.cpuSamples.length >= 3 && cpu > this.cfg.cpuPausePercent) {
      reasons.push(`sustained system CPU ${cpu.toFixed(0)}% > ${this.cfg.cpuPausePercent}%`);
    }
    if (ownRssMiB != null && ownRssMiB > this.cfg.maxOwnRssMiB) {
      reasons.push(`own RSS ${ownRssMiB.toFixed(0)} MiB > ${this.cfg.maxOwnRssMiB} MiB budget`);
    }
    this.paused = reasons.length > 0;
    this.pauseReasons = reasons;
    return {
      paused: this.paused,
      reasons,
      metrics: {
        systemFreeGiB: +freeGiB.toFixed(2),
        sustainedCpuPct: +cpu.toFixed(1),
        ownRssMiB: ownRssMiB != null ? +ownRssMiB.toFixed(0) : null,
      },
    };
  }
}
