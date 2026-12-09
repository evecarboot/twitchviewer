/*
 * Browser regression for viewing-priority tiers, bottom-first arrangement,
 * non-destructive reordering, preset tier/layout application, and duplication
 * warnings. Uses local (intentionally unavailable) or library streams so no
 * third-party network availability is needed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PORT = 34884;
const CDP_PORT = 21333 + Math.floor(Math.random() * 1000);
const chromeCandidates = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/microsoft-edge',
];
const browserPath = chromeCandidates.find((p) => fs.existsSync(p));

function spawnServer(port) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, SESSION_FILE_PATH: fs.mkdtempSync(path.join(os.tmpdir(), 'tv-sess-')), PORT: String(port), USE_HTTP: 'true', TWITCH_PLAYBACK: 'proxy' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return { child, output: () => out };
}

async function waitFor(fn, timeout = 15000, label = 'condition') {
  const start = Date.now();
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* retry until timeout */
    }
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.exceptions = [];
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') this.exceptions.push(msg.params);
      for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
    });
  }
  async send(method, params = {}) {
    await this.opened;
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  once(method) {
    return new Promise((resolve) => {
      const list = this.listeners.get(method) || [];
      const fn = (params) => {
        this.listeners.set(method, list.filter((x) => x !== fn));
        resolve(params);
      };
      list.push(fn);
      this.listeners.set(method, list);
    });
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
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function navigate(cdp, url) {
  const loaded = cdp.once('Page.loadEventFired');
  await cdp.send('Page.navigate', { url });
  await loaded;
}

test('priority tiers, bottom-first arrangement, non-destructive reorder, preset application, duplication warnings', { skip: !browserPath, timeout: 120000 }, async () => {
  let server = spawnServer(SERVER_PORT);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-arrange-chrome-'));
  let browser;
  let cdp;
  try {
    await waitFor(() => server.output().includes('Twitch viewer ('), 20000, 'server startup');
    const browserArgs = [
      '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--mute-audio',
      `--user-data-dir=${profile}`, `--remote-debugging-port=${CDP_PORT}`, 'about:blank',
    ];
    browser = spawn(browserPath, browserArgs, { stdio: 'ignore' });
    await waitFor(async () => (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok, 15000, 'Chrome CDP');
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page');
    assert.ok(page, 'browser page target exists');
    cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const url = `http://127.0.0.1:${SERVER_PORT}/financial`;
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.getElementById("toolbar-meta")?.textContent.length > 0'), 5000, 'application initialisation');

    // Seed a 4-channel wall with tier assignments and bottom-first arrangement
    // enabled. The persisted manual order deliberately differs from the
    // tier-sorted arrangement so the arrangement effect is visible. HLS URLs
    // are deliberately local/unavailable — arrangement logic is independent
    // of stream success.
    await cdp.eval(`(() => {
      const mk=(id,name,tier)=>({id,name,category:'Test',type:'hls',url:'http://127.0.0.1:${SERVER_PORT}/not-found-'+id+'.m3u8',favorite:false,custom:true,transcode:false,...(tier?{tier}:{})});
      const state={
        channels:[mk('b-beta','Beta',1),mk('d-delta','Delta',3),mk('a-alpha','Alpha',4),mk('c-gamma','Gamma',2)],
        customChannels:[mk('b-beta','Beta',1),mk('d-delta','Delta',3),mk('a-alpha','Alpha',4),mk('c-gamma','Gamma',2)],
        favourites:[],priority:[],customPresets:[],gridLayout:'4',customGridColumns:6,customGridRows:6,
        quality:'auto',toolbarCollapsed:false,autoArrange:true,volumes:{},muted:{},customSeq:5,
      };
      localStorage.setItem('twitchviewer:financial:v1', JSON.stringify(state));
    })()`);
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 4'), 8000, 'seeded cells');

    // Bottom-first arrangement: tier 4 fills the top, tier 1 sits last (bottom
    // row of a wall mounted above eye level) — regardless of the manual order.
    const domOrder = async () => cdp.eval('[...document.querySelectorAll(".financial-cell")].map((x) => x.dataset.channelId)');
    assert.deepEqual(await domOrder(), ['a-alpha', 'd-delta', 'c-gamma', 'b-beta'], 'tier 4 top … tier 1 bottom');

    // Reordering by drag-and-drop must not reinitialise streams: the media
    // element object identity is preserved across the reorder.
    await cdp.eval(`(() => {
      const v=document.querySelector('.financial-cell video')||document.querySelector('.financial-cell iframe')||document.querySelector('.financial-cell');
      window.__orderProbe = document.querySelectorAll('.financial-cell')[0];
      window.__orderMedia = new WeakMap();
      [...document.querySelectorAll('.financial-cell')].forEach((cell)=>window.__orderMedia.set(cell, cell.querySelector('video,iframe')||null));
    })()`);
    await cdp.eval(`(() => {
      const cells=[...document.querySelectorAll('.financial-cell')];
      const dt=new DataTransfer();
      cells[0].querySelector('.financial-drag').dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
      cells[1].dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));
    })()`);
    await new Promise((r) => setTimeout(r, 400));
    const preserved = await cdp.eval(`(() => {
      const cells=[...document.querySelectorAll('.financial-cell')];
      return cells.every((cell) => {
        const before = window.__orderMedia.get(cell);
        // The cell object itself must be the same DOM node — proof no rebuild happened.
        return before !== undefined && (cell.querySelector('video,iframe')||null) === before;
      });
    })()`);
    assert.equal(preserved, true, 'drag reorder must not reinitialise any tile media');

    // The cross-tier drag adopted the target tier so automatic arrangement did
    // not undo the drop: Alpha (was tier 4) dropped onto Delta (tier 3) becomes tier 3.
    const afterDrag = await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1"))');
    const alpha = afterDrag.channels.find((c) => c.id === 'a-alpha');
    assert.equal(alpha.tier, 3, 'cross-tier drag adopts the target tier in bottom-first mode');
    assert.deepEqual(await domOrder(), ['d-delta', 'a-alpha', 'c-gamma', 'b-beta'], 'visual order persists within tiers');

    // Tier reassignment through the tile selector rearranges without remounting:
    // demoting Gamma (tier 2 → 4) moves it to the very top of the wall.
    await cdp.eval(`(() => {
      const cell=[...document.querySelectorAll('.financial-cell')].find((x)=>x.dataset.channelId==='c-gamma');
      const sel=cell.querySelector('.financial-tier');
      sel.value='4'; sel.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await domOrder(), ['c-gamma', 'd-delta', 'a-alpha', 'b-beta'], 'demoted tile jumps to the top row');
    assert.equal(await cdp.eval('document.querySelectorAll(".financial-cell video, .financial-cell iframe").length'), 4, 'all tiles still mounted after tier change');
    const stillPreserved = await cdp.eval(`(() => {
      return [...document.querySelectorAll('.financial-cell')].every((cell) => {
        const before = window.__orderMedia.get(cell);
        return before !== undefined && (cell.querySelector('video,iframe')||null) === before;
      });
    })()`);
    assert.equal(stillPreserved, true, 'tier reassignment must not reinitialise media either');

    // Turning bottom-first off restores the exact manual order.
    await cdp.eval(`(() => {
      const t=document.getElementById('auto-arrange'); t.checked=false; t.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    const manualOrder = await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.map((c) => c.id)');
    assert.deepEqual(await domOrder(), manualOrder, 'manual mode uses the persisted order exactly');
    assert.deepEqual(manualOrder, ['d-delta', 'a-alpha', 'c-gamma', 'b-beta'], 'manual order is the drag-written sequence');

    // Arrangement, tiers and the toggle survive a full reload.
    await cdp.eval(`(() => {
      const t=document.getElementById('auto-arrange'); t.checked=true; t.dispatchEvent(new Event('change'));
    })()`);
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 4'), 8000, 'cells after reload');
    assert.deepEqual(await domOrder(), ['c-gamma', 'd-delta', 'a-alpha', 'b-beta'], 'arrangement persisted across reload');
    assert.equal(await cdp.eval('document.getElementById("auto-arrange").checked'), true, 'bottom-first toggle persisted');

    // ---- Captions (CC All) ----
    // Default is OFF for a wall that has never opted in.
    assert.equal(await cdp.eval('document.getElementById("cc-all").checked'), false, 'captions default off');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).captions ?? false'), false, 'caption default persists as off');

    // Toggling on persists immediately.
    await cdp.eval(`(() => {
      const t=document.getElementById('cc-all'); t.checked=true; t.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).captions'), true, 'caption toggle persists');

    // A caption track arriving late on an existing video (live manifests often
    // publish subtitle renditions seconds into playback) is conformed to the
    // enabled state; a second track never double-renders.
    await cdp.eval(`(() => {
      const v=document.querySelector('.financial-cell video');
      window.__ccVideo=v;
      v.addTextTrack('captions','English','en');
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await cdp.eval('window.__ccVideo.textTracks[0].mode'), 'showing', 'late-arriving first caption track shows when captions on');
    await cdp.eval('window.__ccVideo.addTextTrack("subtitles","German","de")');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await cdp.eval('window.__ccVideo.textTracks[1].mode'), 'disabled', 'only one caption track renders at a time');

    // Captions are audio-independent: muting state is untouched by the toggle.
    const mutedBefore = await cdp.eval('window.__ccVideo.muted');
    assert.equal(mutedBefore, true, 'wall starts muted; caption toggle must not change that');

    // Toggling off disables every track.
    await cdp.eval(`(() => {
      const t=document.getElementById('cc-all'); t.checked=false; t.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await cdp.eval('window.__ccVideo.textTracks[0].mode'), 'disabled', 'caption track disabled when toggled off');
    assert.equal(await cdp.eval('window.__ccVideo.muted'), true, 'mute state independent of captions');

    // Reconnect conformance: refreshing a tile remounts a fresh video element,
    // and the persistent caption state applies to it without any further input.
    await cdp.eval(`(() => {
      const t=document.getElementById('cc-all'); t.checked=true; t.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 200));
    await cdp.eval(`(() => {
      const cell=[...document.querySelectorAll('.financial-cell')].find((x)=>x.querySelector('video')===window.__ccVideo)
        || document.querySelector('.financial-cell');
      window.__ccCell=cell;
      [...cell.querySelectorAll('button')].find((b)=>b.title==='Refresh channel')?.click();
    })()`);
    await waitFor(() => cdp.eval('Boolean(window.__ccCell.querySelector("video")) && window.__ccCell.querySelector("video") !== window.__ccVideo'), 8000, 'tile remount with fresh video element');
    await cdp.eval(`(() => {
      window.__ccVideo2=window.__ccCell.querySelector('video');
      window.__ccVideo2.addTextTrack('captions','English','en');
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await cdp.eval('window.__ccVideo2.textTracks[0].mode'), 'showing', 'reconnected tile conforms to persistent caption state');

    // Caption persistence survives a full reload.
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 4'), 8000, 'cells after caption reload');
    assert.equal(await cdp.eval('document.getElementById("cc-all").checked'), true, 'caption toggle persisted across reload');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).captions'), true, 'caption state persisted across reload');

    // Apply the curated preset: layout, arrangement and tiers come with it.
    await cdp.eval(`(() => {
      const p=document.getElementById('preset-select'); p.value='builtin:global-news-16'; p.dispatchEvent(new Event('change'));
      document.getElementById('apply-preset').click();
    })()`);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 16'), 10000, 'curated preset cells');
    const applied = await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1"))');
    assert.equal(applied.gridLayout, '16', 'curated preset selects the 16 layout');
    assert.equal(applied.autoArrange, true, 'curated preset enables bottom-first arrangement');
    assert.equal(applied.channels.length, 16);
    assert.equal(new Set(applied.channels.map((c) => c.id)).size, 16, 'all 16 slots unique');
    assert.equal(applied.channels.find((c) => c.id === 'sky-news')?.tier, 1, 'Sky News is highest tier');
    assert.equal(applied.channels.find((c) => c.id === 'bloomberg-tv')?.tier, 1, 'Bloomberg is highest tier');
    assert.equal(applied.channels.find((c) => c.id === 'schwab-network')?.tier, 1, 'Schwab is highest tier');
    assert.equal(applied.channels.find((c) => c.id === 'bbc-news')?.tier, 1, 'BBC is highest tier');
    assert.equal(applied.channels.find((c) => c.id === 'al-jazeera')?.tier, 2, 'Al Jazeera moved to the third row');
    assert.equal(applied.channels.find((c) => c.id === 'abc-australia')?.tier, 2, 'ABC News Australia fills the third row');
    assert.equal(applied.channels.some((c) => c.id === 'yahoo-finance'), false, 'Yahoo Finance removed per owner direction');
    // Exactly the channels mapped P1 are the owner-specified four.
    assert.deepEqual(
      applied.channels.filter((c) => c.tier === 1).map((c) => c.id),
      ['sky-news', 'bloomberg-tv', 'schwab-network', 'bbc-news'],
      'P1 tier mapping is exactly Sky, Bloomberg, Schwab, BBC',
    );
    const presetDom = await domOrder();
    assert.deepEqual(presetDom.slice(0, 4), ['euronews', 'cna', 'africanews', 'eumetsat-europe'], 'top row is the tier-4 breadth row');
    assert.deepEqual(presetDom.slice(4, 8), ['india-today', 'dw-news', 'nhk-world', 'fox-weather'], 'second row preserved');
    assert.deepEqual(presetDom.slice(8, 12), ['al-jazeera', 'france-24', 'abc-australia', 'abc-news-live'], 'third row is Al Jazeera, France 24, ABC Australia, ABC News Live');
    assert.deepEqual(presetDom.slice(12), ['sky-news', 'bloomberg-tv', 'schwab-network', 'bbc-news'], 'bottom row left-to-right is exactly Sky News, Bloomberg Television, Schwab Network, BBC News');
    assert.equal(presetDom.includes('earthcam-times-square'), false, 'no camera content in the curated preset');
    assert.equal(presetDom.includes('qvc-uk'), false, 'no shopping content in the curated preset');
    assert.equal(presetDom.includes('nasa-live'), false, 'no space content in the curated preset');

    // Built-in curated presets suppress routine soft editorial-overlap notes:
    // mild overlap in a deliberately curated composition is by design. Hard
    // warnings would still surface, but this curated wall has none, so the
    // applied-preset message must not be displaced by overlap noise.
    const metaAfterPreset = await cdp.eval('document.getElementById("toolbar-meta").textContent');
    assert.equal(metaAfterPreset.includes('editorial overlap'), false, 'built-in preset application does not raise routine overlap notes');

    // Cross-origin player behavior is honest and non-fatal: with captions
    // enabled, YouTube embeds mount with the documented cc_load_policy
    // contract, and toggling captions with embeds present never throws.
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).captions'), true, 'captions still on from earlier section');
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell iframe").length > 0'), 15000, 'YouTube embeds mounted');
    const iframeSrcs = await cdp.eval('[...document.querySelectorAll(".financial-cell iframe")].map((f) => f.src)');
    assert.ok(iframeSrcs.length > 0, 'preset wall includes YouTube embeds');
    assert.ok(iframeSrcs.every((s) => s.includes('cc_load_policy=1')), 'all YouTube embeds mount with cc_load_policy=1 when captions enabled');
    await cdp.eval(`(() => {
      const t=document.getElementById('cc-all'); t.checked=false; t.dispatchEvent(new Event('change'));
      t.checked=true; t.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    const ccMeta = await cdp.eval('document.getElementById("toolbar-meta").textContent');
    assert.equal(ccMeta.includes('not guaranteed'), true, 'caption messaging is truthful about partial cross-origin support');

    // Pinning must remain independent of tiers and must not remount tiles.
    const beforePin = await cdp.eval('[...document.querySelectorAll(".financial-cell")].map((x) => x.dataset.channelId).join(",")');
    await cdp.eval(`(() => {
      const cell=[...document.querySelectorAll('.financial-cell')].find((x)=>x.dataset.channelId==='sky-news');
      cell.querySelector('[data-pin-for]').click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).priority'), ['sky-news']);
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.find((c) => c.id === "sky-news").tier'), 1, 'pin does not change tier');
    const afterPinOrder = await cdp.eval('[...document.querySelectorAll(".financial-cell")].map((x) => x.dataset.channelId).join(",")');
    assert.equal(afterPinOrder, beforePin, 'pin does not rearrange and does not rebuild tiles');

    // Duplication warnings: a custom channel reusing an existing catalog endpoint
    // produces an exact-duplicate warning without removing anything.
    await cdp.eval(`(async () => {
      const catalog = await fetch('/financial-channels.json').then((r) => r.json());
      const sky = catalog.channels.find((x) => x.id === 'sky-news');
      document.getElementById('add-custom').click();
      document.getElementById('custom-name').value='Sky duplicate';
      document.getElementById('custom-url').value=sky.playback.url;
      document.getElementById('custom-form').requestSubmit();
    })()`);
    await waitFor(() => cdp.eval('document.getElementById("toolbar-meta").textContent.includes("exact duplicate")'), 8000, 'exact duplicate warning');
    assert.equal(await cdp.eval('document.querySelectorAll(".financial-cell").length'), 17, 'duplicates are never auto-removed');
    assert.equal(await cdp.eval('document.getElementById("toolbar-meta").textContent.includes("Nothing was removed")'), true);

    // YouTube /channel/UC…/live URLs are accepted and stored in livePath form.
    await cdp.eval(`(() => {
      document.getElementById('add-custom').click();
      document.getElementById('custom-name').value='Channel live form';
      document.getElementById('custom-url').value='https://www.youtube.com/channel/UCabcdefghij1234567890ab/live';
      document.getElementById('custom-form').requestSubmit();
    })()`);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 18'), 8000, 'channel/live custom channel added');
    const savedCustom = await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.find((c) => c.name === "Channel live form")');
    assert.equal(savedCustom.type, 'youtube-live', 'channel/live URL detects as youtube-live');
    assert.equal(savedCustom.livePath, 'channel/UCabcdefghij1234567890ab/live', 'channel/live URL stores the livePath form');

    // Fallback duplication: pointing a tile fallback at a feed already visible
    // warns but never blocks the selection.
    await cdp.eval(`(() => {
      const cell=[...document.querySelectorAll('.financial-cell')].find((x)=>x.dataset.channelId==='cna');
      const f=cell.querySelector('.financial-fallback');
      f.value='dw-news'; f.dispatchEvent(new Event('change'));
    })()`);
    await waitFor(() => cdp.eval('document.getElementById("toolbar-meta").textContent.includes("duplicates the already visible tile")'), 5000, 'fallback duplication warning');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.find((c) => c.id === "cna").fallbackId'), 'dw-news', 'fallback choice is still honoured');

    // Manual diagnostics retain soft editorial-overlap notes: adding GB News
    // alongside Sky News (both UK English general-news voices, genuinely
    // distinct feeds) warns as overlap only — never as a duplicate.
    await cdp.eval('document.getElementById("open-library").click()');
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-library-item").length > 0'), 8000, 'library rows for overlap test');
    await cdp.eval(`(() => {
      const row=[...document.querySelectorAll('.financial-library-item')].find((x)=>x.textContent.includes('GB News'));
      if(!row) throw new Error('GB News row missing');
      [...row.querySelectorAll('button')].find((b)=>b.textContent==='Add')?.click();
    })()`);
    await waitFor(() => cdp.eval('document.getElementById("toolbar-meta").textContent.includes("editorial overlap")'), 8000, 'manual add surfaces editorial overlap notes');
    assert.equal(await cdp.eval('document.getElementById("toolbar-meta").textContent.includes("Nothing was removed")'), true, 'overlap warnings never remove anything');
    await cdp.eval('document.querySelector("[data-close=\\"library\\"]")?.click()').catch(() => {});

    // Catalog-refresh tier preservation (regression: refreshCatalogChannels
    // rebuilt catalog channel objects and dropped tier metadata on every
    // load). The preset's catalog tiers and any user-set tiers must survive a
    // full reload INCLUDING the async catalog refresh that follows it.
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length >= 16'), 10000, 'cells after tier-preservation reload');
    // the catalog fetch + refresh is async; give it time to run, then read state
    await new Promise((r) => setTimeout(r, 900));
    const tiersAfterRefresh = await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.filter((c) => c.tier != null).map((c) => c.id + ":P" + c.tier).sort()');
    assert.ok(tiersAfterRefresh.length >= 4, `catalog tiers survive catalog refresh (got ${tiersAfterRefresh.length})`);
    const p1AfterRefresh = tiersAfterRefresh.filter((x) => x.endsWith(':P1'));
    assert.deepEqual(p1AfterRefresh, ['bbc-news:P1', 'bloomberg-tv:P1', 'schwab-network:P1', 'sky-news:P1'], 'bottom-row P1 tiers intact after refresh');
    // and the rendered tier selectors reflect them (not just storage)
    const skyTierUi = await cdp.eval(`(() => {
      const cell=[...document.querySelectorAll('.financial-cell')].find((x)=>x.dataset.channelId==='sky-news');
      return cell?.querySelector('.financial-tier')?.value ?? 'missing';
    })()`);
    assert.equal(skyTierUi, '1', 'tier selector UI reflects preserved tier after reload+refresh');

    // Classic mode isolation is unaffected by the new state fields.
    await navigate(cdp, `http://127.0.0.1:${SERVER_PORT}/`);
    assert.equal(await cdp.eval('localStorage.getItem("twitchviewer:v1")'), null, 'Classic storage namespace untouched');

    assert.deepEqual(cdp.exceptions, [], 'no uncaught browser exceptions');
  } finally {
    // bounded, ownership-verified cleanup — never orphans a process tree,
    // never touches browsers using other profiles (live wall, owner Chrome)
    const { cleanupOwnedBrowser } = await import('./browser-cleanup.mjs');
    const r = await cleanupOwnedBrowser({ browser, cdp, profileDir: profile });
    if (!r.verified) console.error('WARNING: browser cleanup incomplete', r);
    try { cdp?.close(); } catch { /* ignore */ }
    try { server.child.kill('SIGKILL'); } catch { /* ignore */ }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
