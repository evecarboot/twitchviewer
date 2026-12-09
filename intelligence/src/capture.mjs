// Capture orchestration: invokes the compiled capture helper against the exact
// wall window, fail-closed. Never captures any other window or the desktop.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { paths } from './paths.mjs';
import { tileRects, bannerCrop } from './geometry.mjs';
import { sha256 } from './util.mjs';

const execFileP = promisify(execFile);

export class Capture {
  constructor(cfg) {
    this.cfg = cfg;
    this.exe = path.join(paths.bin, 'capture.exe');
    // per-tile state: last pixel hash, consecutive unchanged count
    this.tileState = new Map();
    // round-robin cursor: spreads OCR load across cycles
    this.rrCursor = 0;
  }

  // One capture cycle: captures the window once, writes per-tile banner crops
  // for the tiles due this cycle, returns per-tile results.
  // Fail-closed: any window uncertainty -> {ok:false, reason}, no OCR input.
  async captureCycle() {
    if (!fs.existsSync(this.exe)) {
      return { ok: false, reason: 'capture-helper-missing', tiles: [] };
    }
    // crop outputs land here and are deleted immediately after reading
    fs.mkdirSync(paths.tmp, { recursive: true });
    const tilesCfg = this.cfg.capture.tiles;
    const cols = tilesCfg.columns, rows = tilesCfg.rows;
    const order = tilesCfg.order;
    const nTiles = Math.min(order.length, cols * rows);

    // Geometry: the window is the kiosk fullscreen at primary display res.
    // The capture helper reports actual dimensions; we compute crops from the
    // expected fullscreen grid. Rather than guess, capture once with no crops
    // to read dimensions is wasteful — instead compute from configured grid and
    // let the helper clamp. We need real dims though: capture helper prints
    // "window WxH" — so do a single combined invocation with all crops for the
    // tiles due this cycle, dims unknown beforehand. Chicken-and-egg solved by
    // assuming fullscreen-native dims first and validating the reported dims
    // afterwards: if the window size differs materially, results are dropped.
    const expectedW = 3840, expectedH = 2160;
    const rects = tileRects(expectedW, expectedH, cols, rows);

    // round-robin selection of tiles due this cycle
    const due = [];
    const perCycle = Math.max(1, Math.min(this.cfg.capture.maxTilesPerCycle, nTiles));
    for (let i = 0; i < perCycle; i++) {
      const idx = (this.rrCursor + i) % nTiles;
      due.push(idx);
    }
    this.rrCursor = (this.rrCursor + perCycle) % nTiles;

    const args = ['--title', this.cfg.capture.windowTitle];
    const jobs = [];
    for (const idx of due) {
      const rect = rects[idx];
      const crop = bannerCrop(rect, this.cfg.capture.bannerFraction);
      const out = path.join(paths.tmp, `tile-${idx}.png`);
      args.push('--crop', `${crop.x},${crop.y},${crop.w},${crop.h},${out}`);
      jobs.push({ idx, out, channel: order[idx] });
    }

    let stdout = '', stderr = '';
    try {
      const res = await execFileP(this.exe, args, { timeout: 15000, windowsHide: true });
      stdout = res.stdout; stderr = res.stderr;
    } catch (err) {
      // capture.exe uses nonzero exits for fail-closed window states
      stderr = (err.stderr || '') + (err.message || '');
      stdout = err.stdout || '';
      const reason = /window-not-found/.test(stderr) ? 'window-not-found'
        : /window-not-visible/.test(stderr) ? 'window-not-visible'
        : /window-minimized/.test(stderr) ? 'window-minimized'
        : /capture-failed/.test(stderr) ? 'capture-failed'
        : 'capture-error';
      return { ok: false, reason, detail: stderr.trim().slice(0, 200), tiles: [] };
    }

    const dimMatch = stdout.match(/window (\d+)x(\d+)/);
    const winW = dimMatch ? +dimMatch[1] : 0;
    const winH = dimMatch ? +dimMatch[2] : 0;
    // Dimension sanity: kiosk fullscreen at 4K. A materially different size
    // means the display/window state changed — fail closed rather than OCR the
    // wrong regions.
    if (Math.abs(winW - expectedW) > 8 || Math.abs(winH - expectedH) > 8) {
      return { ok: false, reason: 'window-geometry-changed', detail: `${winW}x${winH}`, tiles: [] };
    }
    if (/capture-mostly-black/.test(stdout)) {
      return { ok: false, reason: 'capture-mostly-black', tiles: [] };
    }

    const tiles = [];
    for (const job of jobs) {
      if (!fs.existsSync(job.out)) {
        tiles.push({ ...job, ok: false, reason: 'crop-missing' });
        continue;
      }
      const buf = fs.readFileSync(job.out);
      fs.unlinkSync(job.out); // no screenshots retained — delete immediately after reading
      const hash = sha256(buf);
      const prev = this.tileState.get(job.idx);
      const unchanged = prev && prev.hash === hash;
      this.tileState.set(job.idx, { hash, at: Date.now() });
      tiles.push({ ...job, ok: true, hash, pixelUnchanged: !!unchanged, png: buf });
    }
    return { ok: true, tiles, window: { w: winW, h: winH } };
  }
}
