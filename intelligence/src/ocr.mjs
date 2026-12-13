// OCR worker management: single tesseract.js worker (WASM, fully offline —
// core ships in the npm package, language data vendored in the tessdata dir).
// Bounded FIFO queue; overload drops work rather than building backlog.
//
// Worker recycling is deliberately conservative. If termination fails, hangs,
// or an initialization completion arrives late, the old generation may still
// be alive. That generation is quarantined and no replacement is started in
// the same process: overlapping WASM workers would defeat the memory bound.
// Recovery then escalates through the service's bounded restart policy.
import { createWorker } from 'tesseract.js';

const TERMINATE_SETTLE_MS = 5000;

function errText(err) {
  return String(err?.message || err || 'unknown').slice(0, 160);
}

function observed(promise) {
  return Promise.resolve(promise).then(
    (value) => ({ settled: true, ok: true, value }),
    (error) => ({ settled: true, ok: false, error }),
  );
}

async function withTimeout(promise, timeoutMs) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ settled: false, timeout: true }), timeoutMs);
  });
  const result = await Promise.race([observed(promise), timeout]);
  clearTimeout(timer);
  return result;
}

async function boundedTerminate(worker, timeoutMs) {
  if (!worker) return { ok: true };
  if (typeof worker.terminate !== 'function') return { ok: false, reason: 'termination-unavailable', error: 'worker exposes no terminate control' };
  let termination;
  try {
    termination = worker.terminate();
  } catch (err) {
    return { ok: false, reason: 'termination-failed', error: errText(err) };
  }
  const result = await withTimeout(termination, timeoutMs);
  if (result.timeout) return { ok: false, reason: 'termination-timeout', error: `termination exceeded ${timeoutMs}ms` };
  if (!result.ok) return { ok: false, reason: 'termination-failed', error: errText(result.error) };
  return { ok: true };
}

export class OcrEngine {
  constructor(cfg, { workerFactory = null, settleMs = TERMINATE_SETTLE_MS, reinitDelayMs = 250 } = {}) {
    this.cfg = cfg;
    this.workerFactory = workerFactory;
    this.settleMs = settleMs;
    this.reinitDelayMs = reinitDelayMs;
    this.nextInitAt = 0;
    this.worker = null;
    this.initPromise = null;
    this.initRawPromise = null;
    this.initInterrupt = null;
    this.queue = [];
    this.busy = false;
    this.stopped = false;
    this.generation = 0;
    this.pumpPromise = null;
    this.recyclePromise = null;
    this.activeJob = null;
    this.quarantine = null;
    this.maxQueue = 8;
    this.stats = {
      recognized: 0, dropped: 0, errors: 0, totalMs: 0,
      initFailures: 0, recycles: 0, recycleFailures: 0, queueSettled: 0,
      activeAtTerminate: 0, quarantined: 0, quarantineDrops: 0,
    };
    this.lastError = null;
  }

  makeWorker() {
    if (this.workerFactory) return this.workerFactory();
    return createWorker(this.cfg.ocr.lang, 1, {
      langPath: this.cfg.ocr.langPath,
      cacheMethod: 'none',
      gzip: true,
    });
  }

  recordQuarantine(generation, reason, error = null) {
    // The first uncertain generation is authoritative. A later successful or
    // failed stale completion must never clear it or overwrite current state.
    if (this.quarantine) return this.quarantine;
    this.quarantine = {
      generation,
      reason,
      error: error ? errText(error) : null,
      at: new Date().toISOString(),
    };
    this.stats.quarantined++;
    this.lastError = this.quarantine.error || reason;
    return this.quarantine;
  }

  async disposeSupersededWorker(worker, generation) {
    const result = await boundedTerminate(worker, this.settleMs);
    if (!result.ok) this.recordQuarantine(generation, result.reason, result.error);
    return result;
  }

  async init() {
    if (this.stopped) throw new Error('ocr-engine-stopped');
    if (this.quarantine) throw new Error('ocr-worker-quarantined');
    if (this.worker) return this.worker;
    if (this.initPromise) return this.initPromise;
    const generation = this.generation;
    const rawPromise = (async () => {
      // worker.terminate() can resolve while the WASM/thread allocator is
      // still releasing native pages. A short bounded quiet period avoids
      // transient old+new worker overlap after a successful recycle.
      const waitMs = this.nextInitAt - Date.now();
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const w = await this.makeWorker();
      // A terminate/recycle/quarantine may have happened while creation was in
      // flight. Never adopt a worker from an old generation; dispose of it with
      // the same bounded termination rules, then fail this initialization.
      if (this.stopped || generation !== this.generation || this.quarantine) {
        await this.disposeSupersededWorker(w, generation);
        throw new Error('ocr-worker-init-superseded');
      }
      this.worker = w;
      return w;
    })();
    // The raw creation promise tracks the uncertain vendor worker lifecycle.
    // The externally returned promise is additionally interruptible so shutdown
    // or quarantine settles init waiters even if the vendor creation promise
    // itself never resolves. Late raw completion is still disposed below.
    let interruptReject = null;
    const interruption = new Promise((_, reject) => { interruptReject = reject; });
    const promise = Promise.race([rawPromise, interruption]);
    this.initPromise = promise;
    this.initRawPromise = rawPromise;
    this.initInterrupt = interruptReject;
    try {
      return await promise;
    } catch (err) {
      if (generation === this.generation && !this.quarantine) {
        this.stats.initFailures++;
        this.lastError = errText(err);
      }
      throw err;
    } finally {
      // A failed init must not poison every later recognition attempt forever —
      // but a quarantined uncertain worker is permanent for this process.
      if (generation === this.generation && this.initPromise === promise) {
        this.initPromise = null;
        this.initRawPromise = null;
        this.initInterrupt = null;
      }
    }
  }

  // Enqueue OCR of an in-memory PNG buffer. Resolves {text, confidence, ms}
  // or null if the queue is full, OCR fails, the engine is quarantined, or the
  // engine is shut down.
  recognize(pngBuffer) {
    if (this.quarantine) {
      this.stats.quarantineDrops++;
      return Promise.resolve(null);
    }
    if (this.stopped || this.recyclePromise || this.queue.length >= this.maxQueue) {
      this.stats.dropped++;
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.queue.push({ pngBuffer, resolve });
      void this.pump();
    });
  }

  pump() {
    if (this.pumpPromise) return this.pumpPromise;
    this.pumpPromise = this.pumpLoop().finally(() => {
      this.pumpPromise = null;
      // A job can arrive after the loop drains but before this promise-reference
      // cleanup runs. Re-check after clearing so that interleaving cannot
      // strand a queued recognition behind an already-finished pump.
      if (!this.stopped && this.queue.length) void this.pump();
    });
    return this.pumpPromise;
  }

  async pumpLoop() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.stopped && this.queue.length) {
        const job = this.queue.shift();
        this.activeJob = job;
        const generation = this.generation;
        try {
          const worker = await this.init();
          if (this.stopped || generation !== this.generation || this.quarantine) throw new Error('ocr-worker-superseded');
          const t = Date.now();
          const { data } = await worker.recognize(job.pngBuffer);
          // Release the caller-visible reference before building geometry; the
          // worker may retain its own decoded copy, which recycling bounds.
          job.pngBuffer = null;
          if (this.stopped || generation !== this.generation || this.quarantine) throw new Error('ocr-worker-superseded');
          const ms = Date.now() - t;
          this.stats.recognized++;
          this.stats.totalMs += ms;
          // Geometry-aware line extraction: keep only serializable fields —
          // tesseract line objects are circular (line.paragraph.block...).
          const lines = Array.isArray(data.lines) ? data.lines.map((l) => ({
            text: String(l.text || '').trim(),
            confidence: l.confidence ?? 0,
            bbox: l.bbox ? { x0: l.bbox.x0, y0: l.bbox.y0, x1: l.bbox.x1, y1: l.bbox.y1 } : null,
            wordCount: Array.isArray(l.words) ? l.words.filter((w) => String(w.text || '').trim()).length : 0,
            meanWordConf: Array.isArray(l.words) && l.words.length
              ? l.words.reduce((a, w) => a + (w.confidence ?? 0), 0) / l.words.length
              : (l.confidence ?? 0),
          })).filter((l) => l.text) : null;
          job.resolve({ text: data.text, confidence: data.confidence, ms, lines });
        } catch (err) {
          this.stats.errors++;
          this.lastError = errText(err);
          job.pngBuffer = null;
          job.resolve(null);
        } finally {
          if (this.activeJob === job) this.activeJob = null;
        }
      }
    } finally {
      this.busy = false;
      // Work queued while the loop was finishing must not be stranded.
      if (!this.stopped && this.queue.length) void this.pump();
    }
  }

  settleQueue() {
    const jobs = this.queue.splice(0);
    for (const job of jobs) {
      job.pngBuffer = null;
      this.stats.queueSettled++;
      job.resolve(null);
    }
    return jobs.length;
  }

  // Detach and terminate the current generation with hard time bounds. A
  // failure is uncertain rather than assumed fatal or assumed successful: the
  // generation is quarantined and no replacement is allowed in this process.
  async terminateWorkerOnly() {
    const generation = ++this.generation;
    this.settleQueue();
    const initPromise = this.initPromise;
    const rawInitPromise = this.initRawPromise;
    const initInterrupt = this.initInterrupt;
    const worker = this.worker;
    this.worker = null;
    this.initPromise = null;
    this.initRawPromise = null;
    this.initInterrupt = null;
    if (initInterrupt) initInterrupt(new Error('ocr-worker-init-interrupted'));
    const priorQuarantine = this.quarantine;
    const problems = [];

    if (worker) {
      const result = await boundedTerminate(worker, this.settleMs);
      if (!result.ok) problems.push({ phase: 'worker', ...result });
    }

    const initWait = rawInitPromise || initPromise;
    if (initWait) {
      const result = await withTimeout(initWait, this.settleMs);
      if (result.timeout) {
        problems.push({ phase: 'init', ok: false, reason: 'init-timeout', error: `initialization exceeded ${this.settleMs}ms` });
      }
      // A settled init is not itself successful disposal proof. If creation
      // completed late, the stale-init path performs bounded disposal. Failure
      // of that disposal records quarantine; creation failure produces no live
      // worker handle and is already reflected in init statistics.
      if (!priorQuarantine && this.quarantine && !problems.some((p) => p.reason === this.quarantine.reason)) {
        problems.push({ phase: 'late-init', ok: false, reason: this.quarantine.reason, error: this.quarantine.error });
      }
    }

    if (problems.length) {
      const first = problems[0];
      this.recordQuarantine(generation, first.reason, first.error);
      return {
        ok: false,
        reason: first.reason,
        error: first.error,
        phase: first.phase,
        problems: problems.map((p) => ({ phase: p.phase, reason: p.reason, error: p.error || null })),
      };
    }
    return { ok: true };
  }

  idle() {
    return !this.busy && !this.queue.length && !this.pumpPromise;
  }

  // Replace the WASM worker only when no recognition or queue is active. The
  // caller owns threshold/hysteresis policy. Any uncertain termination outcome
  // quarantines the generation and is explicitly reported as failure.
  async recycleIfIdle(reason = 'memory-recovery') {
    if (this.stopped) return { recycled: false, reason: 'stopped' };
    if (this.quarantine) {
      this.stats.recycleFailures++;
      return { recycled: false, reason: 'worker-quarantined', error: this.quarantine.error || this.quarantine.reason };
    }
    if (this.recyclePromise) return this.recyclePromise;
    if (!this.idle()) return { recycled: false, reason: 'busy' };
    if (!this.worker && !this.initPromise) return { recycled: false, reason: 'worker-not-running' };
    this.recyclePromise = (async () => {
      // Re-check inside the serialized recycle operation: a new recognition
      // can legally arrive after the first idle check.
      if (!this.idle()) return { recycled: false, reason: 'busy' };
      const outcome = await this.terminateWorkerOnly();
      if (!outcome.ok) {
        this.stats.recycleFailures++;
        this.lastError = outcome.error || outcome.reason;
        return {
          recycled: false,
          reason: outcome.reason,
          error: outcome.error,
          phase: outcome.phase,
          problems: outcome.problems,
        };
      }
      this.nextInitAt = Date.now() + this.reinitDelayMs;
      this.stats.recycles++;
      return { recycled: true, reason };
    })().finally(() => {
      this.recyclePromise = null;
    });
    return this.recyclePromise;
  }

  // Bounded shutdown. Active and queued callers are settled immediately; worker
  // termination and in-flight initialization each get only settleMs. A hung or
  // failed termination leaves the generation quarantined, but shutdown itself
  // returns so a supervised process exit can proceed if configured.
  async terminate() {
    this.stopped = true;
    const activeWasBusy = !!this.activeJob || this.queue.length > 0;
    if (activeWasBusy) this.stats.activeAtTerminate++;
    if (this.activeJob) {
      this.activeJob.pngBuffer = null;
      this.stats.queueSettled++;
      this.activeJob.resolve(null);
      this.activeJob = null;
    }
    const outcome = await this.terminateWorkerOnly();
    const pump = this.pumpPromise;
    if (pump) {
      await Promise.race([
        pump.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, this.settleMs)),
      ]);
    }
    return outcome;
  }
}
