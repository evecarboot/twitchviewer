/*
 * Browser regression for Financial News Viewer. Runs the real application in
 * headless Chrome/Edge through CDP: library CRUD, persistence across reload,
 * layout preference, priority flag, toolbar state, and graceful invalid-HLS
 * handling. The stream URL is intentionally local/nonexistent so the test does
 * not depend on third-party network availability.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PORT = 34881;
const CDP_PORT = 19333 + Math.floor(Math.random() * 1000);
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

test('Financial News Viewer browser CRUD, persistence, and graceful failure', { skip: !browserPath, timeout: 90000 }, async () => {
  let server = spawnServer(SERVER_PORT);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-financial-chrome-'));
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
    assert.equal(await cdp.eval('document.title'), 'Global Video Wall');
    await waitFor(() => cdp.eval('document.getElementById("toolbar-meta")?.textContent.length > 0'), 5000, 'application initialisation');
    assert.equal(await cdp.eval('!document.getElementById("empty-state").hidden'), true);

    await cdp.eval('document.getElementById("open-library").click()');
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-library-item").length'), 10000, 'library rows');
    const rowCount = await cdp.eval('document.querySelectorAll(".financial-library-item").length');
    assert.ok(rowCount >= 35, `expected a substantial built-in library, got ${rowCount}`);

    // Add a built-in channel from the library.
    await cdp.eval(`(() => {
      const row=[...document.querySelectorAll('.financial-library-item')].find(x=>x.textContent.includes('Sky News'));
      if(!row) throw new Error('Sky News row missing');
      [...row.querySelectorAll('button')].find(b=>b.textContent==='Add')?.click();
    })()`);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length'), 5000, 'Sky cell');
    assert.equal(await cdp.eval('document.querySelectorAll(".financial-cell").length'), 1);
    assert.equal(await cdp.eval('getComputedStyle(document.getElementById("empty-state")).display'), 'none', 'empty state must not overlay live tiles');

    // Fixed layout persists.
    await cdp.eval(`(() => {
      const s=document.getElementById('layout-select'); s.value='4'; s.dispatchEvent(new Event('change'));
    })()`);
    assert.match(await cdp.eval('document.getElementById("grid").style.gridTemplateColumns'), /^repeat\(2,\s*minmax\(/);

    // High-density and custom layouts are exposed and persist without scrolling.
    for (const value of ['9', '16', '25', '36', '49', '64', 'custom'])
      assert.equal(await cdp.eval(`[...document.getElementById('layout-select').options].some(o=>o.value===${JSON.stringify(value)})`), true, `layout option ${value}`);
    await cdp.eval(`(() => {
      const s=document.getElementById('layout-select'); s.value='custom'; s.dispatchEvent(new Event('change'));
      const c=document.getElementById('custom-cols'); c.value='7'; c.dispatchEvent(new Event('change'));
      const r=document.getElementById('custom-rows'); r.value='5'; r.dispatchEvent(new Event('change'));
    })()`);
    assert.match(await cdp.eval('document.getElementById("grid").style.gridTemplateColumns'), /^repeat\(7,\s*minmax\(/);
    assert.match(await cdp.eval('document.getElementById("grid").style.gridTemplateRows'), /^repeat\(5,\s*minmax\(/);
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).gridLayout'), 'custom');
    assert.equal(await cdp.eval('document.getElementById("grid").scrollHeight <= document.getElementById("grid").clientHeight + 2'), true, 'grid must not scroll');

    // Restore the smaller persisted layout used by the rest of the regression.
    await cdp.eval(`(() => {
      const s=document.getElementById('layout-select'); s.value='4'; s.dispatchEvent(new Event('change'));
    })()`);

    // Pin/removal protection persists.
    await cdp.eval('document.querySelector(".financial-cell [data-pin-for]").click()');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).priority.length'), 1);

    // Pinned tiles are protected from accidental removal until they are unpinned.
    await cdp.eval('document.querySelector(".financial-cell [title=\\"Remove from grid\\"]").click()');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.length'), 1, 'pinned tile remains visible');

    // Optional fallback selection is per-tile, user-controlled, and persisted.
    assert.equal(await cdp.eval('document.querySelectorAll(".financial-fallback").length'), 1);
    await cdp.eval(`(() => {
      const f=document.querySelector('.financial-fallback');
      f.value='bbc-news'; f.dispatchEvent(new Event('change'));
    })()`);
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels[0].fallbackId'), 'bbc-news');

    // Favourite, quality, and custom-preset preferences persist.
    await cdp.eval(`(() => {
      const row=[...document.querySelectorAll('.financial-library-item')].find(x=>x.textContent.includes('Sky News'));
      [...row.querySelectorAll('button')].find(b=>b.title==='Favourite')?.click();
    })()`);
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).favourites.includes("sky-news")'), true);
    await cdp.eval(`(() => {
      const q=document.getElementById('quality-select'); q.value='low'; q.dispatchEvent(new Event('change'));
    })()`);
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).quality'), 'low');
    await cdp.eval('window.prompt=()=>"Acceptance preset"');
    await cdp.eval('document.getElementById("save-preset").click()');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).customPresets[0].name'), 'Acceptance preset');

    // Add a custom HLS channel. The URL is deliberately unavailable; the tile
    // must still be created and then show a reconnecting/offline state.
    await cdp.eval('document.getElementById("add-custom").click()');
    await cdp.eval(`(() => {
      document.getElementById('custom-name').value='Test HLS';
      document.getElementById('custom-url').value='http://127.0.0.1:${SERVER_PORT}/not-found.m3u8';
      document.getElementById('custom-category').value='Test Category';
      document.getElementById('custom-form').requestSubmit();
    })()`);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 2'), 5000, 'custom cell');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).customChannels.length'), 1);
    assert.equal(await cdp.eval('document.querySelector(".financial-cell video")?.muted'), true);

    // Per-channel volume/mute state persists.
    await cdp.eval(`(() => {
      const cell=[...document.querySelectorAll('.financial-cell')].find(x=>x.querySelector('.financial-cell-label')?.textContent==='Test HLS');
      const vol=cell.querySelector('.financial-volume'); vol.value='35'; vol.dispatchEvent(new Event('input'));
      cell.querySelector('[title="Mute/unmute"]').click();
    })()`);
    const customId = await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).customChannels[0].id');
    assert.equal(await cdp.eval(`JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).volumes[${JSON.stringify(customId)}]`), 0.35);
    assert.equal(await cdp.eval(`JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).muted[${JSON.stringify(customId)}]`), false);

    // Optional fallback activation is genuine: when the invalid primary HLS
    // source fails fatally, the tile temporarily mounts the user-selected fallback.
    await cdp.eval(`(() => {
      const cell=[...document.querySelectorAll('.financial-cell')].find(x=>x.querySelector('.financial-cell-label')?.textContent==='Test HLS');
      const f=cell.querySelector('.financial-fallback'); f.value='sky-news'; f.dispatchEvent(new Event('change'));
    })()`);
    await waitFor(
      () => cdp.eval('[...document.querySelectorAll(".financial-cell .financial-cell-label")].some(x=>x.textContent.includes("Test HLS →"))'),
      25000,
      'fallback activation',
    );
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.find((c) => c.custom).fallbackId'), 'sky-news');

    // Drag-and-drop ordering persists.
    await cdp.eval(`(() => {
      const cells=[...document.querySelectorAll('.financial-cell')];
      const dt=new DataTransfer();
      cells[0].querySelector('.financial-drag').dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
      cells[1].dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));
    })()`);
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels[0].name'), 'Test HLS');

    // Reload: selected built-in, custom definition, layout, priority, favourites,
    // quality, volume/mute, custom preset, and tile order survive.
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 2'), 8000, 'restored cells');
    const persisted = await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1"))');
    assert.equal(persisted.channels.length, 2);
    assert.equal(persisted.customChannels.length, 1);
    assert.equal(persisted.gridLayout, '4');
    assert.equal(persisted.channels.find((c) => c.id === 'sky-news').fallbackId, 'bbc-news');
    assert.deepEqual(persisted.priority, ['sky-news']);
    assert.deepEqual(persisted.favourites, ['sky-news']);
    assert.equal(persisted.quality, 'low');
    assert.equal(persisted.customPresets[0].name, 'Acceptance preset');
    assert.equal(persisted.channels[0].name, 'Test HLS');
    assert.equal(persisted.volumes[persisted.customChannels[0].id], 0.35);
    assert.equal(persisted.muted[persisted.customChannels[0].id], false);
    assert.equal(await cdp.eval('document.getElementById("layout-select").value'), '4');
    assert.equal(await cdp.eval('document.getElementById("quality-select").value'), 'low');

    // Close the whole browser and reopen the same profile: persistent state must survive.
    try { await cdp.send('Browser.close'); } catch { /* the connection may close first */ }
    await new Promise((resolve) => {
      browser.once('exit', resolve);
      setTimeout(resolve, 5000);
    });
    try { browser.kill('SIGKILL'); } catch { /* already closed */ }
    browser = spawn(browserPath, browserArgs, { stdio: 'ignore' });
    await waitFor(async () => (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok, 15000, 'Chrome CDP restart');
    const restartedTargets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    cdp = new CDP(restartedTargets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 2'), 8000, 'cells after browser restart');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.length'), 2);
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).quality'), 'low');

    // Terminate and restart the Node server: browser-local persistent state must
    // still restore the complete wall without any server-side database.
    server.child.kill('SIGKILL');
    await new Promise((resolve) => server.child.once('exit', resolve));
    server = spawnServer(SERVER_PORT);
    await waitFor(() => server.output().includes('Twitch viewer ('), 20000, 'server restart');
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 2'), 8000, 'cells after server restart');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.length'), 2);

    // Corrupted primary JSON falls back to the backup copy.
    await cdp.eval('localStorage.setItem("twitchviewer:financial:v1", "{corrupted-json")');
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.querySelectorAll(".financial-cell").length === 2'), 8000, 'cells after corruption recovery');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1:backup")).channels.length'), 2);

    // Edit the custom channel through the library UI.
    await cdp.eval('document.getElementById("open-library").click()');
    await waitFor(() => cdp.eval('[...document.querySelectorAll(".financial-library-item")].some(x=>x.textContent.includes("Test HLS"))'), 5000, 'custom library row');
    await cdp.eval(`(() => {
      const row=[...document.querySelectorAll('.financial-library-item')].find(x=>x.textContent.includes('Test HLS'));
      [...row.querySelectorAll('button')].find(b=>b.textContent==='Edit').click();
      document.getElementById('custom-name').value='Renamed HLS';
      document.getElementById('custom-form').requestSubmit();
    })()`);
    await waitFor(() => cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).customChannels[0].name === "Renamed HLS"'), 5000, 'custom rename');

    // Remove from the grid; the custom library definition must remain available.
    await cdp.eval('document.getElementById("open-library").click()');
    await waitFor(() => cdp.eval('[...document.querySelectorAll(".financial-library-item")].some(x=>x.textContent.includes("Renamed HLS"))'), 5000, 'renamed row');
    await cdp.eval(`(() => {
      const row=[...document.querySelectorAll('.financial-library-item')].find(x=>x.textContent.includes('Renamed HLS'));
      [...row.querySelectorAll('button')].find(b=>b.textContent==='Remove').click();
    })()`);
    await waitFor(() => cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).channels.length === 1'), 5000, 'custom removed from grid');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).customChannels.length'), 1, 'custom definition remains in library');

    // Delete the custom channel permanently.
    await cdp.eval('window.confirm=()=>true');
    await cdp.eval(`(() => {
      const row=[...document.querySelectorAll('.financial-library-item')].find(x=>x.textContent.includes('Renamed HLS'));
      [...row.querySelectorAll('button')].find(b=>b.textContent==='Delete').click();
    })()`);
    await waitFor(() => cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).customChannels.length === 0'), 5000, 'custom deletion');

    // Toolbar collapse persists across reload and can be restored.
    await cdp.eval("document.getElementById('library-modal').hidden=true");
    await cdp.eval('document.getElementById("toolbar-toggle").click()');
    assert.equal(await cdp.eval('JSON.parse(localStorage.getItem("twitchviewer:financial:v1")).toolbarCollapsed'), true);
    await navigate(cdp, url);
    await waitFor(() => cdp.eval('document.getElementById("toolbar")?.classList.contains("collapsed")'), 5000, 'toolbar collapsed after reload');
    assert.equal(await cdp.eval('document.getElementById("peek-tab").hidden'), false);
    await cdp.eval('document.getElementById("peek-tab").click()');
    assert.equal(await cdp.eval('document.getElementById("toolbar").classList.contains("collapsed")'), false);

    // Classic remains present, uses its separate original storage namespace,
    // and exposes the additive Financial News mode link.
    await navigate(cdp, `http://127.0.0.1:${SERVER_PORT}/`);
    assert.equal(await cdp.eval('document.title'), 'Twitch viewer');
    assert.equal(await cdp.eval('Boolean(document.getElementById("add-form"))'), true);
    assert.equal(await cdp.eval('document.getElementById("financial-link")?.getAttribute("href")'), '/financial');
    assert.equal(await cdp.eval('localStorage.getItem("twitchviewer:v1")'), null, 'financial usage must not create/rewrite Classic state');
    assert.ok((await cdp.eval('localStorage.getItem("twitchviewer:financial:v1")'))?.includes('sky-news'));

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
