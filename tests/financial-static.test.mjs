/* Financial mode static/catalog/server regression tests. These avoid live
   third-party network dependency; real browser behavior is covered separately. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = require('../financial-channels.json');
const yt = require('../youtube-live.js');

test('financial channel catalog is valid, non-duplicated, and presets only use playable channels', () => {
  assert.ok(Array.isArray(catalog.channels));
  assert.ok(catalog.channels.length >= 70, 'substantial researched global library');
  for (const category of ['Weather', 'Science and Space', 'Travel and Aviation', 'Consumer and Entertainment', 'Technology and Events']) {
    assert.ok(catalog.categories.includes(category), `${category} category exists`);
    assert.ok(catalog.channels.some((ch) => ch.category === category && ch.playback), `${category} has playable channels`);
  }
  const ids = new Set();
  for (const ch of catalog.channels) {
    assert.ok(ch.id && !ids.has(ch.id), `unique id ${ch.id}`);
    ids.add(ch.id);
    assert.ok(ch.name, `${ch.id} has a display name`);
    assert.ok(catalog.categories.includes(ch.category), `${ch.id} has a known category`);
    assert.ok(['verified', 'scheduled', 'subscription', 'unavailable'].includes(ch.availability), `${ch.id} availability is explicit`);
    if (ch.playback) {
      assert.ok(['youtube-live', 'hls'].includes(ch.playback.type), `${ch.id} playback type`);
      if (ch.playback.type === 'hls') assert.match(ch.playback.url, /^https:\/\//, `${ch.id} uses HTTPS HLS`);
    }
    if (ch.availability === 'verified') assert.ok(ch.playback, `${ch.id} verified entries must be playable`);
    if (ch.officialUrl) assert.match(ch.officialUrl, /^https:\/\//, `${ch.id} official link is HTTPS`);
  }
  assert.ok(Array.isArray(catalog.presets));
  assert.ok(catalog.presets.length >= 4);
  for (const preset of catalog.presets) {
    assert.ok(preset.channels.length >= 4, `${preset.name} is useful`);
    for (const id of preset.channels) {
      const ch = catalog.channels.find((x) => x.id === id);
      assert.ok(ch, `${preset.name} references ${id}`);
      assert.ok(ch.playback, `${preset.name} must not include unavailable ${id}`);
      if (ch.availability === 'verified') continue;
      assert.equal(ch.availability, 'scheduled', `${preset.name} may include only verified or fallback-backed scheduled playback for ${id}`);
      const fallbackId = preset.fallbacks?.[id];
      assert.ok(fallbackId, `${preset.name} scheduled tile ${id} has a continuous fallback`);
      const fallback = catalog.channels.find((x) => x.id === fallbackId);
      assert.ok(fallback?.playback, `${preset.name} fallback ${fallbackId} is playable`);
      assert.equal(fallback.availability, 'verified', `${preset.name} fallback ${fallbackId} is continuously/frequently verified`);
    }
  }
  const recommended = catalog.presets.find((x) => x.id === 'recommended-global-36');
  assert.ok(recommended, 'curated recommended global-awareness preset exists');
  assert.equal(recommended.channels.length, 36);
  const recommendedChannels = recommended.channels.map((id) => catalog.channels.find((x) => x.id === id));
  const englishCount = recommendedChannels.filter((ch) => ch.languages?.includes('en')).length;
  assert.ok(englishCount / recommendedChannels.length >= 0.9, 'recommended collection is at least 90% English-language');
  assert.ok(recommendedChannels.every((ch) => ch.recommended), 'recommended preset channels are explicitly flagged');
  assert.ok(recommendedChannels.filter((ch) => ch.playback?.type === 'hls').length >= 18, 'recommended collection favours direct HLS where available');
  assert.ok(catalog.channels.filter((ch) => ch.sectors?.length).length >= 40, 'institutional and industry sources carry sector metadata');
  for (const ch of catalog.channels) {
    assert.ok(['continuous', 'frequent', 'occasional', 'restricted', 'unavailable'].includes(ch.broadcastType), `${ch.id} has an audited broadcast type`);
    if (ch.availability === 'verified') assert.ok(['continuous', 'frequent'].includes(ch.broadcastType), `${ch.id} verified broadcast type`);
    if (ch.availability === 'scheduled') assert.equal(ch.broadcastType, 'occasional', `${ch.id} scheduled broadcasts are occasional`);
  }
  for (const [id, size] of [['recommended-global-25', 25], ['recommended-global-49', 49], ['recommended-global-64', 64]]) {
    const preset = catalog.presets.find((x) => x.id === id);
    assert.ok(preset, `${id} exists`);
    assert.equal(preset.channels.length, size);
    const rows = preset.channels.map((x) => catalog.channels.find((ch) => ch.id === x));
    assert.ok(rows.filter((ch) => ch.languages?.includes('en')).length / rows.length >= 0.9, `${id} remains predominantly English-language`);
  }
});

test('catalog identity metadata is complete and no two entries share one endpoint', () => {
  // Canonical identity metadata powers duplicate/simulcast detection: every
  // entry carries broadcaster, content focus and editorial regions covered.
  for (const ch of catalog.channels) {
    assert.ok(typeof ch.broadcaster === 'string' && ch.broadcaster.length > 1, `${ch.id} has a canonical broadcaster identity`);
    assert.ok(Array.isArray(ch.contentFocus) && ch.contentFocus.length > 0, `${ch.id} has content focus tags`);
    assert.ok(Array.isArray(ch.regionsCovered) && ch.regionsCovered.length > 0, `${ch.id} has editorial regions covered`);
  }
  // No two catalog entries may share the exact same playback endpoint — that
  // would be an exact duplicate by construction. Simulcast feeds are linked
  // deliberately through a shared feedId instead.
  const seen = new Map();
  for (const ch of catalog.channels) {
    if (!ch.playback) continue;
    const p = ch.playback;
    const key = p.type === 'hls'
      ? 'hls:' + String(p.url || '').replace(/[?#].*$/, '').toLowerCase()
      : 'yt:' + String(p.videoId ? 'v:' + p.videoId : p.handle ? 'h:' + p.handle.toLowerCase() : 'p:' + String(p.livePath || '').toLowerCase());
    const prior = seen.get(key);
    assert.ok(!prior, `endpoint of ${ch.id} duplicates ${prior}`);
    seen.set(key, ch.id);
  }
  // feedId links, when present, must be shared by at least two entries
  // (a singleton feedId is a curation mistake).
  const feedCounts = new Map();
  for (const ch of catalog.channels) {
    if (!ch.feedId) continue;
    feedCounts.set(ch.feedId, (feedCounts.get(ch.feedId) || 0) + 1);
  }
  for (const [feedId, n] of feedCounts) {
    assert.ok(n > 1, `feedId ${feedId} links at least two entries`);
  }
});

test('curated Global News 16 preset is distinct, verified, tiered and bottom-first', () => {
  const preset = catalog.presets.find((x) => x.id === 'global-news-16');
  assert.ok(preset, 'curated preset exists');
  assert.equal(preset.channels.length, 16, 'exactly 16 permanent slots');
  assert.equal(new Set(preset.channels).size, 16, 'no repeated channels');
  assert.equal(preset.autoArrange, true, 'preset enables bottom-first arrangement');
  assert.equal(preset.layout, '16', 'preset selects the recommended 16-tile layout');
  // Owner exclusions: no cameras, shopping or space content in the default 16.
  for (const banned of ['earthcam-times-square', 'qvc-uk', 'qvc-us', 'nasa-live', 'nasa-spaceflight', 'hsn-live']) {
    assert.ok(!preset.channels.includes(banned), `${banned} stays out of the default 16`);
  }
  const rows = preset.channels.map((id) => catalog.channels.find((ch) => ch.id === id));
  for (const ch of rows) {
    assert.ok(ch, 'preset channel exists in catalog');
    assert.equal(ch.availability, 'verified', `${ch.id} is continuously/frequently verified — occasional channels stay out of permanent slots`);
    assert.ok(ch.playback, `${ch.id} playable`);
    assert.ok([1, 2, 3, 4].includes(preset.tiers?.[ch.id]), `${ch.id} has a valid viewing-priority tier`);
  }
  // English-first with visual-weather exceptions: every member is English or
  // language-neutral imagery.
  const englishOrNeutral = rows.filter((ch) => ch.languages?.includes('en') || (ch.languages || []).length === 0);
  assert.ok(englishOrNeutral.length / rows.length >= 0.9, 'predominantly English or language-neutral');
  // Exactly one North America weather slot.
  const naWeather = rows.filter((ch) => ch.contentFocus?.includes('weather') && (ch.regionsCovered || []).includes('us'));
  assert.equal(naWeather.length, 1, 'exactly one North America weather slot');
  // Highest-priority bottom row: the owner's exact left-to-right order —
  // Sky News, Bloomberg Television, Schwab Network, BBC News — and nothing else.
  const bottomRow = preset.channels.filter((id) => preset.tiers[id] === 1);
  assert.deepEqual(bottomRow, ['sky-news', 'bloomberg-tv', 'schwab-network', 'bbc-news'], 'bottom row is exactly Sky, Bloomberg, Schwab, BBC left-to-right');
  assert.equal(bottomRow.length, 4, 'exactly four highest-priority slots fill the bottom row of a 4x4');
  assert.ok(!preset.channels.includes('yahoo-finance'), 'Yahoo Finance removed per owner direction');
  assert.ok(preset.channels.includes('abc-australia'), 'ABC News Australia fills the vacated third-row slot');
  assert.equal(preset.tiers['abc-australia'], 2, 'ABC News Australia sits in the third row');
  assert.equal(preset.tiers['al-jazeera'], 2, 'Al Jazeera moved to the third row');
  // ABC News Australia complements rather than duplicates: Oceania coverage
  // from a different broadcaster than the US ABC News Live streaming channel.
  const abcAu = catalog.channels.find((ch) => ch.id === 'abc-australia');
  assert.equal(abcAu.availability, 'verified', 'ABC News Australia verified');
  assert.equal(abcAu.playback.type, 'hls', 'ABC News Australia uses direct HLS');
  assert.notDeepEqual(abcAu.regionsCovered, catalog.channels.find((ch) => ch.id === 'abc-news-live').regionsCovered, 'ABC Australia and ABC News Live cover different regions — not duplicates');
  // Distinct geographic breadth: at least five different editorial regions.
  const regions = new Set(rows.flatMap((ch) => ch.regionsCovered || []));
  assert.ok(regions.size >= 5, 'broad editorial region coverage');
  // Direct HLS is preferred for dense-wall performance: at least half the wall.
  assert.ok(rows.filter((ch) => ch.playback.type === 'hls').length >= 8, 'direct HLS preferred for half or more of the wall');
});

test('legacy Global Awareness 16 excludes cameras, shopping, space and duplicate weather', () => {
  const ga = catalog.presets.find((x) => x.id === 'global-awareness');
  assert.ok(ga, 'legacy preset exists');
  assert.equal(ga.channels.length, 16);
  for (const banned of ['earthcam-times-square', 'qvc-uk', 'nasa-live']) {
    assert.ok(!ga.channels.includes(banned), `${banned} removed from the default 16`);
  }
  const rows = ga.channels.map((id) => catalog.channels.find((ch) => ch.id === id));
  const naWeather = rows.filter((ch) => ch.contentFocus?.includes('weather') && (ch.regionsCovered || []).includes('us'));
  assert.ok(naWeather.length <= 1, 'at most one North America weather slot');
  for (const ch of rows) assert.equal(ch.availability, 'verified', `${ch.id} remains verified`);
});

test('weather imagery streams are honestly labelled with their update cadence', () => {
  for (const id of ['eumetsat-europe', 'eumetsat-africa']) {
    const ch = catalog.channels.find((x) => x.id === id);
    assert.ok(ch, `${id} exists in the catalog`);
    assert.equal(ch.availability, 'verified', `${id} verified playable`);
    assert.ok(ch.imageryCadence, `${id} carries an explicit imagery cadence label`);
    assert.match(ch.continuity, /not a live camera/i, `${id} distinguishes imagery from a live camera`);
    assert.equal(ch.playback.type, 'youtube-live', `${id} uses its official embeddable YouTube stream`);
  }
  const wn = catalog.channels.find((x) => x.id === 'weathernews-live');
  assert.ok(wn, 'weathernews-live exists');
  assert.equal(wn.availability, 'verified');
  assert.ok(wn.languages.includes('ja'), 'Weathernews is honestly labelled Japanese-language');
  const mo = catalog.channels.find((x) => x.id === 'met-office');
  assert.ok(mo, 'met-office exists as a scheduled library entry');
  assert.equal(mo.availability, 'scheduled', 'Met Office is honestly marked scheduled, not continuous');
  assert.equal(mo.broadcastType, 'occasional');
});

test('youtube live resolver parsing never treats replays or VOD as live', () => {
  assert.equal(yt.usableLiveInfo({
    videoId: 'abcdefghijk', status: 'OK', playableInEmbed: true, isLive: true,
  }), true);
  assert.equal(yt.usableLiveInfo({
    videoId: 'abcdefghijk', status: 'OK', playableInEmbed: true, isLive: false, isLiveContent: true,
  }), false, 'ended live replays must not be substituted');
  assert.equal(yt.usableLiveInfo({
    videoId: 'abcdefghijk', status: 'OK', playableInEmbed: false, isLive: true,
  }), false, 'non-embeddable streams are not usable');
  assert.deepEqual(yt.liveCandidates({ handle: 'SkyNews' }).map((x) => x.kind), ['handle', 'user', 'c']);
  assert.equal(yt.liveCandidates({ handle: 'bad handle!' }).length, 0);
  assert.equal(yt.liveCandidates({ livePath: 'user/France24English/live' })[0].url, 'https://www.youtube.com/user/France24English/live');
  assert.equal(yt.liveCandidates({ videoId: 'abcdefghijk' })[0].kind, 'video');
});

test('balanced JSON extraction handles escaped strings', () => {
  const html = 'x ytInitialPlayerResponse = {"a":"brace } and quote \\\"","b":{"c":1}}; trailing';
  const parsed = yt.extractInitialPlayerResponse(html);
  assert.equal(parsed.b.c, 1);
  assert.match(parsed.a, /brace/);
});


test('high-density layouts, kiosk launcher, and unattended-wall wiring are present', () => {
  const html = fs.readFileSync(path.join(ROOT, 'financial.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'financial-app.js'), 'utf8');
  for (const value of ['9', '16', '25', '36', '49', '64', 'custom']) {
    assert.match(html, new RegExp(`value="${value}"`), `layout ${value} exists`);
  }
  assert.ok(app.includes("has('kiosk')"), 'kiosk launches collapse the toolbar');
  assert.ok(app.includes('gridUnits'), 'priority tiles are included in dense-grid sizing');
  assert.ok(app.includes('probePrimary'), 'fallback tiles probe preferred YouTube sources in the background');
  assert.ok(app.includes("q.set('handle', ch.handle)"), 'YouTube fallback probes preserve resolver parameters');
  assert.ok(app.includes('p?.fallbacks'), 'builtin presets can attach per-tile fallbacks');
  assert.ok(app.includes('maxBufferLength'), 'dense walls bound HLS memory buffers');
  assert.ok(app.includes('tileWidth'), 'YouTube quality selection considers rendered tile width');
  const kiosk = fs.readFileSync(path.join(ROOT, 'View Global Video Wall Kiosk.bat'), 'utf8');
  const launcher = fs.readFileSync(path.join(ROOT, 'View Financial News.bat'), 'utf8');
  assert.match(kiosk, /WALL_KIOSK=1/);
  assert.match(launcher, /--kiosk/);
  assert.match(launcher, /GlobalVideoWallBrowser/);
  assert.match(launcher, /financial\?kiosk=1/);
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(server.includes('TRANSCODE_IDLE_MS'), 'idle ffmpeg transcoders have a bounded lifetime');
  assert.ok(server.includes('stopTranscoder'), 'idle ffmpeg transcoder cleanup is implemented');
  assert.ok(server.includes("TWITCHVIEWER_HOST || '127.0.0.1'"), 'server binds locally by default');
  assert.ok(server.includes('isAllowedTwitchHlsUrl'), 'Twitch segment proxy is host-restricted');
});

async function waitFor(fn, timeout = 15000) {
  const start = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - start > timeout) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 120));
  }
}

test('server serves financial mode assets and validates resolver input', async () => {
  const port = 34891;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, SESSION_FILE_PATH: fs.mkdtempSync(path.join(os.tmpdir(), 'tv-sess-')), PORT: String(port), USE_HTTP: 'true', TWITCH_PLAYBACK: 'proxy' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  try {
    await waitFor(() => out.includes('Twitch viewer ('));
    for (const [route, needle] of [
      ['/financial', 'Global Video Wall'],
      ['/financial-app.js', 'financial:v1'],
      ['/financial-channels.json', 'Bloomberg Television'],
    ]) {
      const r = await fetch(`http://127.0.0.1:${port}${route}`);
      assert.equal(r.status, 200, route);
      assert.match(await r.text(), new RegExp(needle), route);
    }
    const bad = await fetch(`http://127.0.0.1:${port}/api/youtube-live`);
    assert.equal(bad.status, 400);
    for (const target of ['http://127.0.0.1:9/internal', 'https://example.com/segment.ts']) {
      const enc = Buffer.from(target).toString('base64url');
      const ssrf = await fetch(`http://127.0.0.1:${port}/api/twitch-live/testlogin/seg/${enc}`);
      assert.equal(ssrf.status, 400, `Twitch segment proxy rejects ${target}`);
    }
    const localTranscode = await fetch(`http://127.0.0.1:${port}/api/transcode/hash?url=${encodeURIComponent('http://127.0.0.1:9/local.m3u8')}`);
    assert.equal(localTranscode.status, 400, 'transcode source rejects literal loopback targets');
  } finally {
    child.kill('SIGKILL');
  }
});
