// OCR worker management: single tesseract.js worker (WASM, fully offline —
// core ships in the npm package, language data vendored in the D: tessdata
// dir). Bounded FIFO queue; overload drops work rather than building backlog.
import { createWorker } from 'tesseract.js';

export class OcrEngine {
  constructor(cfg) {
    this.cfg = cfg;
    this.worker = null;
    this.initPromise = null;
    this.queue = [];
    this.busy = false;
    this.maxQueue = 8;
    this.stats = { recognized: 0, dropped: 0, errors: 0, totalMs: 0 };
  }

  async init() {
    if (!this.initPromise) {
      this.initPromise = createWorker(this.cfg.ocr.lang, 1, {
        langPath: this.cfg.ocr.langPath,
        cacheMethod: 'none',
        gzip: true,
      }).then((w) => { this.worker = w; return w; });
    }
    return this.initPromise;
  }

  // Enqueue OCR of an in-memory PNG buffer. Resolves {text, confidence, ms}
  // or null if the queue is full (drop, honestly counted).
  recognize(pngBuffer) {
    if (this.queue.length >= this.maxQueue) {
      this.stats.dropped++;
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.queue.push({ pngBuffer, resolve });
      this.pump();
    });
  }

  async pump() {
    if (this.busy) return;
    const job = this.queue.shift();
    if (!job) return;
    this.busy = true;
    try {
      await this.init();
      const t = Date.now();
      const { data } = await this.worker.recognize(job.pngBuffer);
      const ms = Date.now() - t;
      this.stats.recognized++;
      this.stats.totalMs += ms;
      job.resolve({ text: data.text, confidence: data.confidence, ms });
    } catch (err) {
      this.stats.errors++;
      job.resolve(null);
    } finally {
      this.busy = false;
      if (this.queue.length) this.pump();
    }
  }

  async terminate() {
    this.queue.length = 0;
    if (this.worker) {
      try { await this.worker.terminate(); } catch {}
      this.worker = null;
      this.initPromise = null;
    }
  }
}
