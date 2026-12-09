// Durable local event store. node:sqlite, WAL mode, bounded retention.
// All timestamps UTC ISO strings; Europe/London is a display concern only.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';

export class Store {
  constructor(dbPath = paths.db) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.migrate();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at TEXT NOT NULL,          -- UTC ISO
        tile_index INTEGER NOT NULL,
        channel TEXT NOT NULL,
        ocr_text TEXT NOT NULL,             -- sanitized OCR, untrusted content
        cleaned_text TEXT NOT NULL,         -- normalized for comparison
        text_hash TEXT NOT NULL,            -- dedup key within channel
        ocr_confidence REAL,
        pixel_unchanged INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_obs_channel_time ON observations(channel, captured_at);
      CREATE INDEX IF NOT EXISTS idx_obs_hash ON observations(channel, text_hash);

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,           -- UTC ISO first detection
        updated_at TEXT NOT NULL,
        canonical_headline TEXT NOT NULL,
        taxonomy TEXT NOT NULL,             -- JSON array of taxonomy tags
        entities TEXT NOT NULL,             -- JSON array of {name,kind}
        regions TEXT NOT NULL,              -- JSON array
        status TEXT NOT NULL DEFAULT 'active',  -- active | corrected | stale | closed
        sources TEXT NOT NULL,              -- JSON array of channel ids
        confirmation_count INTEGER NOT NULL DEFAULT 1,
        -- scoring: all components explicit and explainable
        urgency TEXT NOT NULL,              -- low | medium | high | critical
        confidence REAL NOT NULL,           -- 0..1 honest composite, not pseudo-calibrated
        relevance REAL NOT NULL,            -- 0..1 taxonomy/exposure weight
        tier TEXT NOT NULL,                 -- critical|high|medium|low  (delivery tier)
        score_meta TEXT NOT NULL,           -- JSON explainability breakdown
        novelty TEXT NOT NULL DEFAULT 'new',-- new | update | repeat
        correction_of INTEGER,              -- event id this corrects, if any
        llm_status TEXT NOT NULL DEFAULT 'none', -- none|ok|fallback|failed|skipped
        material_changes INTEGER NOT NULL DEFAULT 0,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_updated ON events(updated_at);
      CREATE INDEX IF NOT EXISTS idx_events_tier ON events(tier);

      CREATE TABLE IF NOT EXISTS event_observations (
        event_id INTEGER NOT NULL REFERENCES events(id),
        observation_id INTEGER NOT NULL REFERENCES observations(id),
        linked_at TEXT NOT NULL,
        PRIMARY KEY (event_id, observation_id)
      );

      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        kind TEXT NOT NULL,                 -- alert | correction | digest | briefing
        tier TEXT NOT NULL,
        event_id INTEGER,
        payload TEXT NOT NULL,              -- JSON discord-ready content
        status TEXT NOT NULL DEFAULT 'pending',  -- pending|spooled|sent|failed|dead|suppressed
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at TEXT,
        last_error TEXT,
        sent_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status);

      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  insertObservation(obs) {
    const stmt = this.db.prepare(`INSERT INTO observations
      (captured_at, tile_index, channel, ocr_text, cleaned_text, text_hash, ocr_confidence, pixel_unchanged, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const info = stmt.run(obs.capturedAt, obs.tileIndex, obs.channel, obs.ocrText, obs.cleanedText,
      obs.textHash, obs.ocrConfidence, obs.pixelUnchanged ? 1 : 0, obs.capturedAt);
    return Number(info.lastInsertRowid);
  }

  // Recent distinct cleaned texts for a channel — used for repeat/suppression logic.
  recentObservations(channel, sinceIso, limit = 50) {
    return this.db.prepare(
      'SELECT * FROM observations WHERE channel = ? AND captured_at >= ? ORDER BY captured_at DESC LIMIT ?'
    ).all(channel, sinceIso, limit);
  }

  hasObservationWithHash(channel, textHash, sinceIso) {
    const row = this.db.prepare(
      'SELECT 1 AS x FROM observations WHERE channel = ? AND text_hash = ? AND captured_at >= ? LIMIT 1'
    ).get(channel, textHash, sinceIso);
    return !!row;
  }

  insertEvent(ev) {
    const stmt = this.db.prepare(`INSERT INTO events
      (created_at, updated_at, canonical_headline, taxonomy, entities, regions, status, sources,
       confirmation_count, urgency, confidence, relevance, tier, score_meta, novelty, correction_of,
       llm_status, material_changes, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const info = stmt.run(
      ev.createdAt, ev.updatedAt, ev.canonicalHeadline, JSON.stringify(ev.taxonomy),
      JSON.stringify(ev.entities), JSON.stringify(ev.regions), ev.status, JSON.stringify(ev.sources),
      ev.confirmationCount, ev.urgency, ev.confidence, ev.relevance, ev.tier, JSON.stringify(ev.scoreMeta),
      ev.novelty, ev.correctionOf ?? null, ev.llmStatus, ev.materialChanges, ev.lastSeenAt
    );
    return Number(info.lastInsertRowid);
  }

  updateEvent(id, fields) {
    const cols = [];
    const vals = [];
    const jsonCols = new Set(['taxonomy', 'entities', 'regions', 'sources', 'scoreMeta']);
    const map = {
      updatedAt: 'updated_at', canonicalHeadline: 'canonical_headline', taxonomy: 'taxonomy',
      entities: 'entities', regions: 'regions', status: 'status', sources: 'sources',
      confirmationCount: 'confirmation_count', urgency: 'urgency', confidence: 'confidence',
      relevance: 'relevance', tier: 'tier', scoreMeta: 'score_meta', novelty: 'novelty',
      correctionOf: 'correction_of', llmStatus: 'llm_status', materialChanges: 'material_changes',
      lastSeenAt: 'last_seen_at',
    };
    for (const [k, v] of Object.entries(fields)) {
      if (!map[k]) continue;
      cols.push(`${map[k]} = ?`);
      vals.push(jsonCols.has(k) ? JSON.stringify(v) : v);
    }
    if (!cols.length) return;
    vals.push(id);
    this.db.prepare(`UPDATE events SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
  }

  getEvent(id) {
    const row = this.db.prepare('SELECT * FROM events WHERE id = ?').get(id);
    return row ? decodeEvent(row) : null;
  }

  activeEvents(sinceIso) {
    return this.db.prepare(
      "SELECT * FROM events WHERE status = 'active' AND last_seen_at >= ? ORDER BY updated_at DESC"
    ).all(sinceIso).map(decodeEvent);
  }

  recentEvents(sinceIso, limit = 200) {
    return this.db.prepare(
      'SELECT * FROM events WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT ?'
    ).all(sinceIso, limit).map(decodeEvent);
  }

  linkObservation(eventId, observationId, at) {
    this.db.prepare('INSERT OR IGNORE INTO event_observations (event_id, observation_id, linked_at) VALUES (?, ?, ?)')
      .run(eventId, observationId, at);
  }

  eventObservationCount(eventId) {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM event_observations WHERE event_id = ?').get(eventId);
    return row.n;
  }

  insertOutbox(item) {
    const stmt = this.db.prepare(`INSERT INTO outbox (created_at, kind, tier, event_id, payload, status, next_retry_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const info = stmt.run(item.createdAt, item.kind, item.tier, item.eventId ?? null,
      typeof item.payload === 'string' ? item.payload : JSON.stringify(item.payload),
      item.status || 'pending', item.nextRetryAt ?? null);
    return Number(info.lastInsertRowid);
  }

  updateOutbox(id, fields) {
    const map = { status: 'status', attempts: 'attempts', nextRetryAt: 'next_retry_at', lastError: 'last_error', sentAt: 'sent_at' };
    const cols = [], vals = [];
    for (const [k, v] of Object.entries(fields)) {
      if (!map[k]) continue;
      cols.push(`${map[k]} = ?`);
      vals.push(v);
    }
    if (!cols.length) return;
    vals.push(id);
    this.db.prepare(`UPDATE outbox SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
  }

  hasOutboxFor(eventId, kind) {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE event_id = ? AND kind = ?').get(eventId, kind);
    return (row?.n || 0) > 0;
  }

  pendingOutbox(nowIso, limit = 20) {
    return this.db.prepare(
      "SELECT * FROM outbox WHERE status IN ('pending','failed') AND (next_retry_at IS NULL OR next_retry_at <= ?) ORDER BY created_at LIMIT ?"
    ).all(nowIso, limit).map((r) => ({ ...r, payload: safeJson(r.payload) }));
  }

  outboxCountSince(statuses, sinceIso) {
    const marks = statuses.map(() => '?').join(',');
    const row = this.db.prepare(
      `SELECT COUNT(*) AS n FROM outbox WHERE status IN (${marks}) AND created_at >= ?`
    ).get(...statuses, sinceIso);
    return row.n;
  }

  kvGet(key) {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  kvSet(key, value) {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  // Retention enforcement — bounded disk usage.
  enforceRetention(cfg) {
    const now = Date.now();
    const obsCut = new Date(now - cfg.store.observationRetentionDays * 86400000).toISOString();
    const evCut = new Date(now - cfg.store.eventRetentionDays * 86400000).toISOString();
    const outCut = new Date(now - cfg.store.outboxRetentionDays * 86400000).toISOString();
    const o = this.db.prepare('DELETE FROM observations WHERE captured_at < ?').run(obsCut);
    const e = this.db.prepare("DELETE FROM events WHERE updated_at < ? AND status != 'active'").run(evCut);
    const x = this.db.prepare('DELETE FROM outbox WHERE created_at < ?').run(outCut);
    // orphan links
    this.db.exec('DELETE FROM event_observations WHERE observation_id NOT IN (SELECT id FROM observations)');
    return { observations: o.changes, events: e.changes, outbox: x.changes };
  }

  counts() {
    const c = (t) => this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    return { observations: c('observations'), events: c('events'), outbox: c('outbox') };
  }

  close() {
    try { this.db.close(); } catch {}
  }
}

function decodeEvent(row) {
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    canonicalHeadline: row.canonical_headline,
    taxonomy: safeJson(row.taxonomy, []),
    entities: safeJson(row.entities, []),
    regions: safeJson(row.regions, []),
    status: row.status,
    sources: safeJson(row.sources, []),
    confirmationCount: row.confirmation_count,
    urgency: row.urgency,
    confidence: row.confidence,
    relevance: row.relevance,
    tier: row.tier,
    scoreMeta: safeJson(row.score_meta, {}),
    novelty: row.novelty,
    correctionOf: row.correction_of,
    llmStatus: row.llm_status,
    materialChanges: row.material_changes,
    lastSeenAt: row.last_seen_at,
  };
}

function safeJson(s, fallback = null) {
  try { return JSON.parse(s); } catch { return fallback; }
}
