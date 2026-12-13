// OCR worker management: single tesseract.js worker (WASM, fully offline —
// core ships in the npm package, language data vendored in the tessdata dir).
// Bounded FIFO queue; overload drops work rather than building backlog.
//
// The worker is deliberately recyclable. Tesseract/WASM allocators can retain
// image-sized high-water memory even after JavaScript references are dropped,
// so worker replacement is the only bounded in-process recovery primitive.
// Recycling happens only at an idle boundary, uses a generation guard to avoid
// init/terminate races, and always settles queued promises.
import { createWorker } from 'tesseract.js';

const TERMINATE_SETTLE_MS = 5000;

function errText(err) {
  return String(err?.message || err || 'unknown').slice(0, 160);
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
    this.queue = [];
    this.busy = false;
    this.stopped = false;
    this.generation = 0;
    this.pumpPromise = null;
    this.recyclePromise = null;
    this.maxQueue = 8;
    this.stats = {
      recognized: 0, dropped: 0, errors: 0, totalMs: 0,
      initFailures: 0, recycles: 0, recycleFailures: 0, queueSettled: 0,
      activeAtTerminate: 0,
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

  async init() {
    if (this.stopped) throw new Error('ocr-engine-stopped');
    if (this.worker) return this.worker;
    if (this.initPromise) return this.initPromise;
    const generation = this.generation;
    this.initPromise = (async () => {
      // worker.terminate() can resolve while the WASM/thread allocator is
      // still releasing native pages. A short bounded quiet period avoids
      // transient old+new worker overlap when a capture immediately follows a
      // memory-recovery recycle; normal cadence is far longer than this.
      const waitMs = this.nextInitAt - Date.now();
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const w = await this.makeWorker();
      // A terminate/recycle may have happened while creation was in flight.
      // Never adopt a worker from an older generation; terminate it instead.
      if (this.stopped || generation !== this.generation) {
        try { await w.terminate(); } catch {}
        throw new Error('ocr-worker-init-superseded');
      }
      this.worker = w;
      return w;
    })();
    try {
      return await this.initPromise;
    } catch (err) {
      if (generation === this.generation) {
        this.stats.initFailures++;
        this.lastError = errText(err);
      }
      throw err;
    } finally {
      // A failed init must not poison every later recognition attempt forever.
      if (generation === this.generation) this.initPromise = null;
    }
  }

  // Enqueue OCR of an in-memory PNG buffer. Resolves {text, confidence, ms}
  // or null if the queue is full, OCR fails, or the engine is shut down.
  recognize(pngBuffer) {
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
          if (this.stopped || generation !== this.generation) throw new Error('ocr-worker-superseded');
          const t = Date.now();
          const { data } = await worker.recognize(job.pngBuffer);
          // Release the caller-visible reference before building geometry; the
          // worker may retain its own decoded copy, which recycling bounds.
          job.pngBuffer = null;
          if (this.stopped || generation !== this.generation) throw new Error('ocr-worker-superseded');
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

  async terminateWorkerOnly() {
    this.generation++;
    this.settleQueue();
    const initPromise = this.initPromise;
    const worker = this.worker;
    this.worker = null;
    this.initPromise = null;
    if (worker) {
      try { await worker.terminate(); } catch {}
    }
    if (initPromise) {
      // Do not let a slow or hung createWorker block shutdown forever. If it
      // resolves later, the generation guard above terminates that worker.
      await Promise.race([
        initPromise.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, this.settleMs)),
      ]);
    }
  }

  idle() {
    return !this.busy && !this.queue.length && !this.pumpPromise;
  }

  // Replace the WASM worker only when no recognition or queue is active. The
  // caller owns threshold/hysteresis policy; this method is race-safe but does
  // not itself decide whether recycling is desirable.
  async recycleIfIdle(reason = 'memory-recovery') {
    if (this.stopped) return { recycled: false, reason: 'stopped' };
    if (this.recyclePromise) return this.recyclePromise;
    if (!this.idle()) return { recycled: false, reason: 'busy' };
    if (!this.worker && !this.initPromise) return { recycled: false, reason: 'worker-not-running' };
    this.recyclePromise = (async () => {
      // Re-check inside the serialized recycle operation: a new recognition
      // can legally arrive after the first idle check.
      if (!this.idle()) return { recycled: false, reason: 'busy' };
      try {
        await this.terminateWorkerOnly();
        this.nextInitAt = Date.now() + this.reinitDelayMs;
        this.stats.recycles++;
        return { recycled: true, reason };
      } catch (err) {
        this.stats.recycleFailures++;
        this.lastError = errText(err);
        return { recycled: false, reason: 'recycle-failed', error: this.lastError };
      } finally {
        this.recyclePromise = null;
      }
    })();
    return this.recyclePromise;
  }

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
    await this.terminateWorkerOnly();
    const pump = this.pumpPromise;
    if (pump) {
      await Promise.race([
        pump.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, this.settleMs)),
      ]);
    }
  }
}
