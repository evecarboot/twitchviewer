/*
 * Genuine live-wall measurement helper. It loads real catalog streams in a
 * headless browser, then combines direct <video> currentTime progress with
 * screenshot pixel-change analysis for cross-origin iframe players.
 * Usage: node .dev-test/live-wall-verify.mjs [count] [settleSeconds]
 */
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = require('../financial-channels.json');
const COUNT = Math.max(1, Number(process.argv[2] || 16));
const SETTLE = Math.max(5, Number(process.argv[3] || 18));
const MEASURE_SECONDS = 14;
const SOAK_MINUTES = Math.max(0, Number(process.env.WALL_SOAK_MINUTES || 0));
const SOAK_SAMPLE_SECONDS = Math.max(20, Number(process.env.WALL_SOAK_SAMPLE_SECONDS || 300));
const INTERRUPT_SOAK = process.env.WALL_INTERRUPT === '1';
const SERVER_PORT = 35500 + Math.floor(Math.random() * 700);
const CDP_PORT = 20500 + Math.floor(Math.random() * 1000);
const WIDTH = Math.max(640, Number(process.env.WALL_WIDTH || 1920));
const HEIGHT = Math.max(360, Number(process.env.WALL_HEIGHT || 1080));
const HEADED = process.env.WALL_HEADED === '1';
const browserCandidates = process.env.WALL_BROWSER === 'edge'
  ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe']
  : [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/microsoft-edge',
];
const browserPath = browserCandidates.find((p) => fs.existsSync(p));
if (!browserPath) throw new Error('Chrome or Edge is required');

// HLS and YouTube sources are deliberately interleaved so the wall is a
// realistic mixed global wall rather than a best-case synthetic workload.
const CANDIDATE_IDS = [
  'bloomberg-tv', 'yahoo-finance', 'sky-news', 'gb-news',
  'bbc-news', 'abc-news-live', 'dw-news', 'nbc-news-now',
  'france-24', 'fox-weather', 'cbs-news', 'nasa-live',
  'livenow-fox', 'al-jazeera', 'cna', 'wion',
  'nhk-world', 'abc-australia', 'trt-world', 'earthcam-times-square',
  'i24news', 'qvc-uk', 'cnbc-tv18', 'cbc-news',
  'ndtv-profit', 'flightradar24-lhr', 'india-today', 'food-network-live',
  'arirang-news', 'travel-channel-live', 'tagesschau24', 'africanews',
  'al-arabiya', 'mirror-now', 'weathernation', 'times-now',
  'ndtv-24x7', 'cnn-news18', 'nasa-spaceflight', 'hsn-live',
  'republic-world', 'qvc-us', 'channels-tv', 'arise-news',
  'tvc-news-nigeria', 'schwab-network',
];

function channelFromCatalog(c) {
  const p = c.playback;
  return {
    id: c.id,
    name: c.name,
    category: c.category,
    type: p.type,
    url: p.url,
    handle: p.handle,
    livePath: p.livePath,
    videoId: p.videoId,
    officialUrl: c.officialUrl,
    availability: c.availability,
    favorite: false,
    custom: false,
    transcode: false,
  };
}
const overrideIds = (process.env.WALL_IDS || '').split(',').map((x) => x.trim()).filter(Boolean);
const preferred = (overrideIds.length ? overrideIds : CANDIDATE_IDS)
  .map((id) => catalog.channels.find((c) => c.id === id && c.playback))
  .filter(Boolean);
const extras = overrideIds.length ? [] : catalog.channels.filter((c) => c.availability === 'verified' && c.playback && !preferred.includes(c));
const selected = [...preferred, ...extras]
  .slice(0, COUNT)
  .map(channelFromCatalog);
if (selected.length < COUNT)
  throw new Error(`Only ${selected.length} playable candidates available`);

function spawnServer() {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, SESSION_FILE_PATH: fs.mkdtempSync(path.join(os.tmpdir(), 'tv-sess-')), PORT: String(SERVER_PORT), USE_HTTP: 'true', TWITCH_PLAYBACK: 'proxy' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return { child, output: () => out };
}
async function waitFor(fn, timeout, label) {
  const start = Date.now();
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}
class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    const rejectPending = (reason) => {
      for (const { reject } of this.pending.values()) reject(new Error(reason));
      this.pending.clear();
    };
    this.ws.addEventListener('close', () => rejectPending('CDP browser connection closed'));
    this.ws.addEventListener('error', () => rejectPending('CDP browser connection error'));
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') this.exceptions.push(msg.params);
    });
  }
  async send(method, params = {}) {
    await this.opened;
    const id = ++this.id;
    const response = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    try {
      this.ws.send(JSON.stringify({ id, method, params }));
    } catch (e) {
      this.pending.delete(id);
      throw e;
    }
    return response;
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error('Evaluation failed: ' + JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}
async function navigate(cdp, url) {
  const loaded = new Promise((resolve) => {
    const original = cdp.ws.addEventListener('message', function listener(ev) {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === 'Page.loadEventFired') {
        cdp.ws.removeEventListener('message', listener);
        resolve();
      }
    });
    return original;
  });
  await cdp.send('Page.navigate', { url });
  await Promise.race([loaded, new Promise((r) => setTimeout(r, 10000))]);
}
function powerShell(script) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 10000 }, (err, stdout) => {
      resolve(err ? null : stdout.trim());
    });
  });
}
async function browserMetrics(profileToken) {
  const script = `$procs=Get-CimInstance Win32_Process -Filter "name='chrome.exe' or name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profileToken}*' }; $mem=[double](($procs | Measure-Object WorkingSetSize -Sum).Sum); $cpu=[double](($procs | Measure-Object KernelModeTime -Sum).Sum) + [double](($procs | Measure-Object UserModeTime -Sum).Sum); [pscustomobject]@{mem=[double]$mem; cpu100ns=[double]$cpu; count=@($procs).Count; pids=[string](($procs | Select-Object -ExpandProperty ProcessId) -join ',')} | ConvertTo-Json -Compress`;
  const out = await powerShell(script);
  if (!out) return null;
  try {
    const x = JSON.parse(out);
    return { memMB: (x.mem || 0) / 1048576, cpuSeconds: (x.cpu100ns || 0) / 1e7, processes: x.count || 0, pids: String(x.pids || '') };
  } catch { return null; }
}
async function networkBytes() {
  const out = await powerShell("(Get-NetAdapterStatistics | Measure-Object ReceivedBytes -Sum).Sum");
  const n = Number(out);
  return Number.isFinite(n) ? n : null;
}
const GPU_PS1 = path.join(ROOT, '.dev-test', 'ps1', 'gpu-process-metrics.ps1');
/* GPU counters isolated to the measurement browser's processes (the engine and
   process-memory instance names embed the owning pid), plus system-wide adapter
   dedicated-memory usage for context against the hardware VRAM budget. */
async function gpuMetrics(pids) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', GPU_PS1];
  if (pids) args.push('-pids', pids);
  const out = await new Promise((resolve) => {
    execFile('powershell.exe', args, { timeout: 15000 }, (err, stdout) => resolve(err ? null : stdout.trim()));
  });
  if (!out) return null;
  try {
    const x = JSON.parse(out.split('\n').pop());
    return {
      videoDecodePercent: x.videoDecodePercent ?? null,
      gpu3dPercent: x.gpu3dPercent ?? null,
      vramMB: x.vramMB ?? null,
      adapterVramMBMax: x.adapterVramMBMax ?? null,
    };
  } catch { return null; }
}
function aggregateGpu(samples) {
  const nums = (k) => samples.map((s) => s?.[k]).filter((v) => typeof v === 'number');
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const round = (v) => (v === null ? null : Number(v.toFixed(1)));
  const dec = nums('videoDecodePercent'), d3 = nums('gpu3dPercent'), vram = nums('vramMB'), adap = nums('adapterVramMBMax');
  return {
    gpuVideoDecodePercentAvg: round(avg(dec)),
    gpuVideoDecodePercentPeak: dec.length ? round(Math.max(...dec)) : null,
    gpu3dPercentAvg: round(avg(d3)),
    gpu3dPercentPeak: d3.length ? round(Math.max(...d3)) : null,
    browserVramMBAvg: round(avg(vram)),
    browserVramMBPeak: vram.length ? round(Math.max(...vram)) : null,
    systemAdapterVramMBMax: adap.length ? round(Math.max(...adap)) : null,
    gpuSamples: samples.length,
  };
}
async function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], () => resolve());
    setTimeout(resolve, 2500);
  });
}
function stateFor(channels) {
  const layout = { 9: '9', 16: '16', 25: '25', 36: '36', 49: '49', 64: '64' }[channels.length] || 'adaptive';
  return {
    channels,
    customChannels: [],
    favourites: [],
    priority: [],
    customPresets: [],
    gridLayout: layout,
    customGridColumns: 6,
    customGridRows: 6,
    quality: 'low',
    toolbarCollapsed: true,
    volumes: {},
    muted: Object.fromEntries(channels.map((c) => [c.id, true])),
    customSeq: 1,
  };
}
async function videoSnapshot(cdp) {
  return cdp.eval(`[...document.querySelectorAll('.financial-cell')].map((cell) => {
    const v=cell.querySelector('video');
    const r=cell.getBoundingClientRect();
    return {id:cell.dataset.channelId,label:cell.querySelector('.financial-cell-label')?.textContent||'',hasVideo:!!v,time:v?.currentTime||0,paused:v?.paused??null,decodeWidth:v?.videoWidth||0,decodeHeight:v?.videoHeight||0,readyState:v?.readyState??null,droppedFrames:v?.getVideoPlaybackQuality?.().droppedVideoFrames??null,totalFrames:v?.getVideoPlaybackQuality?.().totalVideoFrames??null,hasIframe:!!cell.querySelector('iframe'),offline:!!cell.querySelector('.financial-offline'),status:cell.querySelector('.financial-status')?.textContent||'',rect:{x:r.x,y:r.y,width:r.width,height:r.height},inBounds:r.right<=window.innerWidth+1&&r.bottom<=window.innerHeight+1&&r.left>=-1&&r.top>=-1};
  })`);
}
async function viewportInfo(cdp) {
  return cdp.eval('({width:window.innerWidth,height:window.innerHeight,devicePixelRatio:window.devicePixelRatio,screenWidth:window.screen.width,screenHeight:window.screen.height})');
}
async function screenshot(cdp) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  return r.data;
}
async function visualDiff(cdp, a, b, rects) {
  return cdp.eval(`(async () => {
    const load=(data)=>new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=reject;img.src='data:image/png;base64,'+data});
    const [ia,ib]=await Promise.all([load(${JSON.stringify(a)}),load(${JSON.stringify(b)})]);
    const ca=document.createElement('canvas'),cb=document.createElement('canvas');
    ca.width=cb.width=ia.width;ca.height=cb.height=ia.height;
    const xa=ca.getContext('2d',{willReadFrequently:true}),xb=cb.getContext('2d',{willReadFrequently:true});
    xa.drawImage(ia,0,0);xb.drawImage(ib,0,0);
    const scale=ia.width/window.innerWidth;
    return ${JSON.stringify(rects)}.map((rect,index)=>{
      const x=Math.max(0,Math.floor(rect.x*scale)),y=Math.max(0,Math.floor(rect.y*scale));
      const w=Math.max(1,Math.min(ia.width-x,Math.floor(rect.width*scale))),h=Math.max(1,Math.min(ia.height-y,Math.floor(rect.height*scale)));
      const da=xa.getImageData(x,y,w,h).data,db=xb.getImageData(x,y,w,h).data;
      let changed=0,total=0,sum=0;
      for(let i=0;i<da.length;i+=16){const d=Math.abs(da[i]-db[i])+Math.abs(da[i+1]-db[i+1])+Math.abs(da[i+2]-db[i+2]);sum+=d;total++;if(d>28)changed++}
      return {index,changedRatio:changed/Math.max(1,total),meanDiff:sum/Math.max(1,total)/3};
    });
  })()`);
}
async function main() {
  const server = spawnServer();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-wall-measure-'));
  const profileToken = path.basename(profile);
  let browser, cdp;
  try {
    await waitFor(() => server.output().includes('Twitch viewer ('), 15000, 'server');
    const browserStartMs = Date.now();
    browser = spawn(browserPath, [
      ...(HEADED ? [] : ['--headless=new', '--disable-gpu']),
      '--no-first-run', '--disable-extensions', '--mute-audio',
      `--window-size=${WIDTH},${HEIGHT}`, `--user-data-dir=${profile}`, `--remote-debugging-port=${CDP_PORT}`, 'about:blank',
    ], { stdio: 'ignore' });
    await waitFor(async () => (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok, 15000, 'CDP');
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    cdp = new CDP(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    const url = `http://127.0.0.1:${SERVER_PORT}/financial`;
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.getElementById("toolbar-meta")?.textContent.length > 0'), 10000, 'application init');
    await cdp.eval(`localStorage.setItem('twitchviewer:financial:v1', ${JSON.stringify(JSON.stringify(stateFor(selected)))})`);
    await navigate(cdp, url);
    await waitFor(() => cdp.eval(`document.querySelectorAll('.financial-cell').length === ${COUNT}`), 15000, 'wall cells');
    const startupMs = Date.now() - browserStartMs;
    const viewport = await viewportInfo(cdp);
    console.log(`measuring ${COUNT} genuine live streams at ${WIDTH}x${HEIGHT} window (viewport ${viewport.width}x${viewport.height} dpr ${viewport.devicePixelRatio}, ${HEADED?"headed":"headless"}): settling ${SETTLE}s, then comparing ${MEASURE_SECONDS}s`);
    await new Promise((r) => setTimeout(r, SETTLE * 1000));
    const metrics0 = await browserMetrics(profileToken);
    const net0 = await networkBytes();
    const gpuSamples = [];
    let sampling = true;
    const sampler = (async () => {
      let pids = metrics0?.pids || '';
      for (let n = 0; sampling; n++) {
        if (n % 5 === 0) {
          const m = await browserMetrics(profileToken);
          if (m?.pids) pids = m.pids;
        }
        const s = await gpuMetrics(pids);
        if (s) gpuSamples.push(s);
        await new Promise((r) => setTimeout(r, 1500));
      }
    })();
    const snap0 = await videoSnapshot(cdp);
    const shot0 = await screenshot(cdp);
    await new Promise((r) => setTimeout(r, MEASURE_SECONDS * 1000));
    sampling = false;
    await sampler.catch(() => {});
    const snap1 = await videoSnapshot(cdp);
    const shot1 = await screenshot(cdp);
    const metrics1 = await browserMetrics(profileToken);
    const net1 = await networkBytes();
    const finalGpu = await gpuMetrics(metrics1?.pids || '');
    if (finalGpu) gpuSamples.push(finalGpu);
    const gpuAgg = aggregateGpu(gpuSamples);
    const diffs = await visualDiff(cdp, shot0, shot1, snap0.map((x) => x.rect));
    const rows = snap0.map((a, i) => {
      const b = snap1[i] || a, d = diffs.find((x) => x.index === i) || { changedRatio: 0, meanDiff: 0 };
      const timeAdvance = a.hasVideo && b.time > a.time + 0.25;
      const visualAdvance = d.changedRatio > 0.004 || d.meanDiff > 1.2;
      return {
        id: a.id,
        label: a.label,
        type: a.hasVideo ? 'hls' : a.hasIframe ? 'youtube' : 'none',
        timeAdvance,
        visualAdvance,
        advancing: !!(timeAdvance || visualAdvance),
        changedRatio: Number(d.changedRatio.toFixed(4)),
        meanDiff: Number(d.meanDiff.toFixed(2)),
        decodeWidth: b.decodeWidth || a.decodeWidth || 0,
        decodeHeight: b.decodeHeight || a.decodeHeight || 0,
        droppedFramesDelta: typeof a.droppedFrames === 'number' && typeof b.droppedFrames === 'number' ? Math.max(0, b.droppedFrames - a.droppedFrames) : null,
        totalFramesDelta: typeof a.totalFrames === 'number' && typeof b.totalFrames === 'number' ? Math.max(0, b.totalFrames - a.totalFrames) : null,
        droppedRatio: typeof a.droppedFrames === 'number' && typeof b.droppedFrames === 'number' && b.totalFrames > a.totalFrames ? Number(((b.droppedFrames - a.droppedFrames) / (b.totalFrames - a.totalFrames)).toFixed(4)) : null,
        offline: b.offline,
        status: b.status,
        inBounds: b.inBounds !== false,
      };
    });
    const cpuCores = metrics0 && metrics1 ? Math.max(0, metrics1.cpuSeconds - metrics0.cpuSeconds) / MEASURE_SECONDS : null;
    const netMBs = net0 !== null && net1 !== null ? Math.max(0, (net1 - net0) / 1048576 / MEASURE_SECONDS) : null;
    const report = {
      count: COUNT,
      viewport: `${WIDTH}x${HEIGHT}`,
      headed: HEADED,
      startupMs,
      genuineLiveBroadcasts: true,
      hls: rows.filter((x) => x.type === 'hls').length,
      youtube: rows.filter((x) => x.type === 'youtube').length,
      advancing: rows.filter((x) => x.advancing).length,
      hlsAdvancing: rows.filter((x) => x.type === 'hls' && x.advancing).length,
      youtubeAdvancing: rows.filter((x) => x.type === 'youtube' && x.advancing).length,
      offlineTiles: rows.filter((x) => x.offline).length,
      tilesOutsideViewport: rows.filter((x) => !x.inBounds).length,
      droppedFramesDelta: rows.reduce((n, x) => n + (x.droppedFramesDelta || 0), 0),
      totalFramesDelta: rows.reduce((n, x) => n + (x.totalFramesDelta || 0), 0),
      exceptions: cdp.exceptions.length,
      memoryMB: metrics1?.memMB ?? null,
      browserProcesses: metrics1?.processes ?? null,
      cpuCoresAverage: cpuCores === null ? null : Number(cpuCores.toFixed(2)),
      cpuSecondsStart: metrics0?.cpuSeconds ?? null,
      cpuSecondsEnd: metrics1?.cpuSeconds ?? null,
      networkMBpsApproxSystem: netMBs === null ? null : Number(netMBs.toFixed(2)),
      ...gpuAgg,
      gpuMeasurementScope: 'Windows GPU engine/process-memory counters filtered to measurement-browser PIDs; adapter total is system-wide',
      networkMeasurementScope: 'system-wide adapter receive bytes, not isolated to the browser',
      actualViewport: viewport,
      rows,
    };
    if (SOAK_MINUTES > 0) {
      const sampleCount = Math.max(1, Math.floor((SOAK_MINUTES * 60) / SOAK_SAMPLE_SECONDS));
      const soakSamples = [{
        sample: 1,
        seconds: MEASURE_SECONDS,
        advancing: report.advancing,
        offlineTiles: report.offlineTiles,
        memoryMB: report.memoryMB,
        cpuCoresAverage: report.cpuCoresAverage,
        networkMBpsApproxSystem: report.networkMBpsApproxSystem,
        notAdvancing: rows.filter((x) => !x.advancing).map((x) => x.id),
      }];
      let prevSnap = snap1, prevShot = shot1, prevMetrics = metrics1, prevNet = net1;
      for (let sample = 2; sample <= sampleCount; sample++) {
        if (INTERRUPT_SOAK && sample === 2) {
          await cdp.send('Network.enable');
          await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
          await new Promise((r) => setTimeout(r, 20000));
          await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
          await new Promise((r) => setTimeout(r, (SOAK_SAMPLE_SECONDS - 20) * 1000));
        } else {
          await new Promise((r) => setTimeout(r, SOAK_SAMPLE_SECONDS * 1000));
        }
        const curSnap = await videoSnapshot(cdp);
        const curShot = await screenshot(cdp);
        const curMetrics = await browserMetrics(profileToken);
        const curNet = await networkBytes();
        const curDiffs = await visualDiff(cdp, prevShot, curShot, prevSnap.map((x) => x.rect));
        const curRows = prevSnap.map((a, i) => {
          const b = curSnap[i] || a, d = curDiffs.find((x) => x.index === i) || { changedRatio: 0, meanDiff: 0 };
          const timeAdvance = a.hasVideo && b.time > a.time + 0.25;
          const visualAdvance = d.changedRatio > 0.004 || d.meanDiff > 1.2;
          return { id: a.id, type: a.hasVideo ? 'hls' : a.hasIframe ? 'youtube' : 'none', advancing: !!(timeAdvance || visualAdvance), offline: b.offline, status: b.status };
        });
        const cpu = prevMetrics && curMetrics ? Math.max(0, curMetrics.cpuSeconds - prevMetrics.cpuSeconds) / SOAK_SAMPLE_SECONDS : null;
        const net = prevNet !== null && curNet !== null ? Math.max(0, (curNet - prevNet) / 1048576 / SOAK_SAMPLE_SECONDS) : null;
        soakSamples.push({
          sample,
          seconds: SOAK_SAMPLE_SECONDS,
          advancing: curRows.filter((x) => x.advancing).length,
          offlineTiles: curRows.filter((x) => x.offline).length,
          memoryMB: curMetrics?.memMB ?? null,
          cpuCoresAverage: cpu === null ? null : Number(cpu.toFixed(2)),
          networkMBpsApproxSystem: net === null ? null : Number(net.toFixed(2)),
          notAdvancing: curRows.filter((x) => !x.advancing).map((x) => x.id),
        });
        prevSnap = curSnap; prevShot = curShot; prevMetrics = curMetrics; prevNet = curNet;
      }
      const memories = soakSamples.map((x) => x.memoryMB).filter((x) => typeof x === 'number');
      report.soak = {
        requestedMinutes: SOAK_MINUTES,
        sampleIntervalSeconds: SOAK_SAMPLE_SECONDS,
        controlledOfflineInterruption: INTERRUPT_SOAK ? '20 seconds during sample 2 (browser-scoped CDP network emulation)' : null,
        samples: soakSamples,
        sampleCount: soakSamples.length,
        minimumAdvancing: Math.min(...soakSamples.map((x) => x.advancing)),
        maximumOfflineTiles: Math.max(...soakSamples.map((x) => x.offlineTiles)),
        memoryGrowthMB: memories.length > 1 ? Number((memories[memories.length - 1] - memories[0]).toFixed(1)) : null,
        stallCounts: Object.fromEntries(selected.map((ch, i) => [ch.id, soakSamples.filter((s) => s.notAdvancing.includes(ch.id)).length]).filter(([, n]) => n > 0)),
      };
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    try { if (cdp) await cdp.send('Browser.close'); } catch {}
    await new Promise((r) => setTimeout(r, 1200));
    await killProcessTree(browser);
    server.child.kill('SIGKILL');
    cdp?.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
