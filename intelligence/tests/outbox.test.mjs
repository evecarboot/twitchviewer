// Outbox tests: dry-run never touches network, tier policy, rate limiting,
// retry/429 backoff, secret redaction, digest composition, briefing DST.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-test-outbox-'));

const { Store } = await import('../src/store.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { msUntilLondonTime, londonParts } = await import('../src/clock.mjs');

function makeStack(cfgMut = () => {}) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  // isolate the spool dir per-test — never the real D: spool
  const spool = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-spool-'));
  cfg.discord.dryRunSpoolDir = spool;
  cfgMut(cfg);
  const store = new Store(path.join(process.env.INTEL_DATA_ROOT, `test-${Math.random().toString(36).slice(2)}.sqlite`));
  const secrets = { hasWebhook: () => true, decryptWebhook: async () => 'https://discord.com/api/webhooks/123/SECRETTOKEN' };
  const outbox = new Outbox(cfg, store, secrets, () => {});
  return { cfg, store, outbox, secrets, spool };
}

test('dry-run default: spool file written, transport NEVER invoked', async () => {
  const { store, outbox, spool } = makeStack();
  assert.equal(outbox.deliveryActive(), false, 'delivery inactive by default');
  outbox.enqueue('alert', 'high', null, 'test alert content');
  let transportCalled = false;
  await outbox.process({ transport: async () => { transportCalled = true; return { ok: true, status: 200 }; } });
  assert.equal(transportCalled, false, 'no network in dry-run even with transport injected');
  const items = store.db.prepare("SELECT * FROM outbox WHERE status = 'spooled'").all();
  assert.equal(items.length, 1);
  const files = fs.readdirSync(spool).filter((f) => f.includes('alert'));
  assert.equal(files.length >= 1, true, 'spool file exists');
  const body = fs.readFileSync(path.join(spool, files[0]), 'utf8');
  assert.equal(body.includes('DRY-RUN'), true);
  assert.equal(body.includes('test alert content'), true);
});

test('low tier alerts are local-only: never even enqueued', async () => {
  const { store, outbox } = makeStack();
  const r = outbox.enqueue('alert', 'low', null, 'minor stuff');
  assert.equal(r.disposition, 'local-only');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
});

test('when delivery enabled: mock transport receives exact payload; secret used but redacted on failure', async () => {
  const { store, outbox } = makeStack((cfg) => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
  });
  assert.equal(outbox.deliveryActive(), true);
  outbox.enqueue('alert', 'high', null, 'real alert payload');
  const calls = [];
  await outbox.process({
    transport: async (url, body) => {
      calls.push({ url, body });
      return { ok: true, status: 204 };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://discord.com/api/webhooks/123/SECRETTOKEN');
  assert.equal(calls[0].body.content, 'real alert payload');
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'sent'").get().n, 1);
});

test('429 retry: backoff scheduled, retry-after honored, no secret in error text', async () => {
  const { store, outbox } = makeStack((cfg) => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
  });
  outbox.enqueue('alert', 'high', null, 'rate limited alert');
  // transport that leaks the webhook URL into an error-like situation
  await outbox.process({
    transport: async () => ({ ok: false, status: 429, retryAfterMs: 5000 }),
  });
  const row = store.db.prepare('SELECT * FROM outbox').get();
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 1);
  assert.ok(row.next_retry_at, 'retry scheduled');
  assert.equal((row.last_error || '').includes('SECRETTOKEN'), false, 'webhook token never in error text');
});

test('permanent failure after attempt cap -> dead, no infinite retry', async () => {
  const { store, outbox } = makeStack((cfg) => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
  });
  outbox.enqueue('alert', 'high', null, 'doomed alert');
  // simulate 5 attempts
  for (let i = 0; i < 5; i++) {
    // force retry eligibility
    store.db.prepare('UPDATE outbox SET next_retry_at = NULL WHERE status = ?').run('failed');
    await outbox.process({ transport: async () => ({ ok: false, status: 500 }) });
  }
  const row = store.db.prepare('SELECT * FROM outbox').get();
  assert.equal(row.status, 'dead');
  assert.equal(row.attempts, 5);
});

test('network exception path: retries with backoff, error redacted', async () => {
  const { store, outbox } = makeStack((cfg) => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
  });
  outbox.enqueue('alert', 'high', null, 'exception alert');
  await outbox.process({
    transport: async () => { throw new Error('connect failed to https://discord.com/api/webhooks/123/SECRETTOKEN xyz'); },
  });
  const row = store.db.prepare('SELECT * FROM outbox').get();
  assert.equal(row.status, 'failed');
  assert.equal((row.last_error || '').includes('SECRETTOKEN'), false, 'redacted');
  assert.equal((row.last_error || '').includes('[REDACTED]'), true);
});

test('rate limit suppresses excess sends within the hour', async () => {
  const { store, outbox } = makeStack((cfg) => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
    cfg.discord.rateLimitPerHour = 2;
  });
  for (let i = 0; i < 4; i++) outbox.enqueue('alert', 'high', null, `alert ${i}`);
  await outbox.process({ transport: async () => ({ ok: true, status: 204 }) });
  // second pass for any stragglers
  await outbox.process({ transport: async () => ({ ok: true, status: 204 }) });
  const sent = store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'sent'").get().n;
  const suppressed = store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'suppressed'").get().n;
  assert.equal(sent, 2, `sent ${sent}`);
  assert.equal(suppressed, 2, `suppressed ${suppressed}`);
});

test('digest composition includes medium items and honest labels', () => {
  const { outbox } = makeStack();
  const events = [{
    canonicalHeadline: 'Major refinery shutdown halts fuel output across region', taxonomy: ['energy-supply'], scoreMeta: { cleanHeadline: true },
    sources: ['bbc-news'], confirmationCount: 1, tier: 'medium',
  }];
  const content = outbox.composeDigest(events);
  assert.equal(content.toLowerCase().includes('digest'), true);
  assert.equal(content.includes('unverified single source'), true);
  assert.equal(/not investment advice/.test(content), true);
});

test('briefing handles empty window honestly', () => {
  const { outbox } = makeStack();
  const content = outbox.composeBriefing([], 'last 24h');
  assert.equal(content.includes('No qualifying events'), true);
});

// ---- DST correctness for the 05:00 Europe/London briefing ----
test('msUntilLondonTime targets 05:00 London wall-clock regardless of DST', () => {
  // winter (GMT, UTC+0): 2026-01-15 04:00 UTC is 04:00 London -> next 05:00 in ~1h
  const winter = new Date('2026-01-15T04:00:00Z');
  const msW = msUntilLondonTime(5, 0, winter);
  const targetW = new Date(winter.getTime() + msW);
  const partsW = londonParts(targetW);
  assert.equal(partsW.hour, 5, 'winter target hour');
  assert.equal(partsW.minute, 0);
  assert.ok(msW > 3500000 && msW < 3700000, `winter ~1h ahead, got ${msW}`);

  // summer (BST, UTC+1): 2026-07-15 03:00 UTC is 04:00 London -> next 05:00 in ~1h
  const summer = new Date('2026-07-15T03:00:00Z');
  const msS = msUntilLondonTime(5, 0, summer);
  const partsS = londonParts(new Date(summer.getTime() + msS));
  assert.equal(partsS.hour, 5, 'summer target hour is 05:00 London (= 04:00 UTC)');
  assert.ok(msS > 3500000 && msS < 3700000, `summer ~1h ahead, got ${msS}`);

  // DST transition edge: 2026-03-29 clocks spring forward 01:00->02:00 UK.
  // From 2026-03-28T12:00Z the next 05:00 London is 2026-03-29T05:00+01:00 = 04:00Z (16h).
  const preTrans = new Date('2026-03-28T12:00:00Z');
  const msT = msUntilLondonTime(5, 0, preTrans);
  const targetT = new Date(preTrans.getTime() + msT);
  const partsT = londonParts(targetT);
  assert.equal(partsT.hour, 5, 'transition-day target still lands on 05:00 London');
  assert.equal(partsT.minute, 0);
});

after(() => {
  try { fs.rmSync(process.env.INTEL_DATA_ROOT, { recursive: true, force: true }); } catch {}
});

test('webhook URL validation: discord-only, https-only, webhook path', async () => {
  const { validWebhookUrl } = await import('../src/outbox.mjs');
  assert.equal(validWebhookUrl('https://discord.com/api/webhooks/123456/abc-def'), true);
  assert.equal(validWebhookUrl('https://canary.discord.com/api/webhooks/123456/abc'), true);
  assert.equal(validWebhookUrl('http://discord.com/api/webhooks/123/abc'), false, 'no http');
  assert.equal(validWebhookUrl('https://evil.example.com/api/webhooks/123/abc'), false, 'no foreign host');
  assert.equal(validWebhookUrl('https://discord.com/other/path'), false, 'no non-webhook path');
  assert.equal(validWebhookUrl('https://discord.com.evil.com/api/webhooks/1/x'), false, 'no suffix spoof');
  assert.equal(validWebhookUrl('not a url'), false);
});

test('outbound payload always disables mentions', async () => {
  const { outbox } = makeStack((cfg) => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
  });
  outbox.enqueue('alert', 'high', null, 'test @everyone payload');
  const calls = [];
  await outbox.process({ transport: async (url, body) => { calls.push(body); return { ok: true, status: 204 }; } });
  assert.deepEqual(calls[0].allowed_mentions, { parse: [] });
});

test('invalid webhook shape dies at send time, never reaches transport', async () => {
  const { store, outbox } = makeStack((cfg) => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
  });
  outbox.secrets.decryptWebhook = async () => 'https://evil.example.com/hook';
  outbox.enqueue('alert', 'high', null, 'test');
  let transportCalled = false;
  await outbox.process({ transport: async () => { transportCalled = true; return { ok: true, status: 204 }; } });
  assert.equal(transportCalled, false, 'transport never invoked for invalid URL');
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'dead'").get().n, 1);
});


test('Discord delivery wraps links once and suppresses embeds', async () => {
  const { store, outbox } = makeStack(cfg => {
    cfg.discord.deliveryEnabled = true;
    cfg.discord.webhookConfigured = true;
  });
  outbox.enqueue('alert', 'high', null, 'Sources: https://example.com/release\n<https://example.org/verified>\nSee https://example.net/data.');
  const calls = [];
  await outbox.process({ transport: async (url, body) => { calls.push(body); return { ok: true, status: 204 }; } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].content, 'Sources: <https://example.com/release>\n<https://example.org/verified>\nSee <https://example.net/data>.');
  assert.equal(calls[0].flags, 4);
  assert.deepEqual(calls[0].allowed_mentions, { parse: [] });
  store.close();
});


test('readable summaries omit legacy OCR and explain relevant clean events', () => {
  const {outbox, store} = makeStack();
  const good = {canonicalHeadline:'Major refinery shutdown halts fuel output across region',taxonomy:['energy-supply'],tier:'medium',sources:['bbc-news'],confirmationCount:1,scoreMeta:{cleanHeadline:true}};
  const bad = {...good,canonicalHeadline:'Garble OLD OCR record 00 AJX XX',scoreMeta:{}};
  const unknown = {...good,canonicalHeadline:'Cyclone Bertrand described as Category 4',taxonomy:['weather'],regions:[]};
  for (const content of [outbox.composeDigest([bad,good,unknown,good]),outbox.composeBriefing([bad,good,unknown,good],'overnight')]) {
    assert.match(content,/Major refinery shutdown/);
    assert.match(content,/less supply available to buy/i);
    assert.match(content,/\*\*Direction:\*\*/);
    assert.doesNotMatch(content,/OLD OCR|Cyclone Bertrand/);
    assert.equal(content.split('Major refinery shutdown').length,2);
    assert.ok(content.length<1990);
  }
  store.close();
});
