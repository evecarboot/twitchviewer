// Durable local event store. node:sqlite, WAL mode, bounded retention.
// All timestamps UTC ISO strings; Europe/London is a display concern only.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';
import { buildEventIdentity, materialEvidenceVersion, identitiesCompatible } from './event-identity.mjs';
import { sha256 } from './util.mjs';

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

      -- Exact OCR candidate extraction audit. observations.ocr_text remains the
      -- immutable raw frame; rows here link independently separated candidates
      -- back to that frame without duplicating the raw observation.
      CREATE TABLE IF NOT EXISTS ocr_candidates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
        candidate_index INTEGER NOT NULL,
        text TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        zone TEXT,
        x0 REAL, y0 REAL, x1 REAL, y1 REAL,
        quality REAL,
        status TEXT NOT NULL,
        reason TEXT,
        event_id INTEGER,
        created_at TEXT NOT NULL,
        UNIQUE(observation_id, candidate_index)
      );
      CREATE INDEX IF NOT EXISTS idx_ocr_candidates_obs ON ocr_candidates(observation_id);
      CREATE INDEX IF NOT EXISTS idx_ocr_candidates_hash ON ocr_candidates(text_hash);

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
    // Non-destructive identity migration. Existing history is retained exactly;
    // nullable columns are filled lazily/from event content on future reads and writes.
    const cols = this.db.prepare('PRAGMA table_info(events)').all().map((r) => r.name);
    if (!cols.includes('event_identity_key')) this.db.exec('ALTER TABLE events ADD COLUMN event_identity_key TEXT');
    if (!cols.includes('event_identity')) this.db.exec('ALTER TABLE events ADD COLUMN event_identity TEXT');
    if (!cols.includes('evidence_version')) this.db.exec('ALTER TABLE events ADD COLUMN evidence_version TEXT');
    const digestStats = cols.includes('digest_revision')
      ? this.db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT digest_revision) AS distinctN, SUM(CASE WHEN digest_revision = 0 THEN 1 ELSE 0 END) AS zeroN FROM events').get()
      : null;
    const digestMigrationNeeded = !cols.includes('digest_revision') || (digestStats && ((digestStats.zeroN || 0) > 0 || digestStats.distinctN !== digestStats.n));
    if (digestMigrationNeeded) {
      // SQLite DDL is transactional: column creation, deterministic backfill,
      // unique index and sequence seed commit or roll back together. A partial
      // zero/duplicate state from an interrupted pre-release migration is repaired.
      this.db.exec('BEGIN IMMEDIATE');
      try {
        if (!cols.includes('digest_revision')) this.db.exec('ALTER TABLE events ADD COLUMN digest_revision INTEGER NOT NULL DEFAULT 0');
        const rows = this.db.prepare('SELECT id FROM events ORDER BY updated_at ASC, id ASC').all();
        const up = this.db.prepare('UPDATE events SET digest_revision = ? WHERE id = ?');
        rows.forEach((row, i) => up.run(i + 1, row.id));
        this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_events_digest_revision ON events(digest_revision)');
        const maxRevision = this.db.prepare('SELECT COALESCE(MAX(digest_revision), 0) AS n FROM events').get().n || 0;
        this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .run('digestRevisionCounter', String(maxRevision));
        this.db.exec('COMMIT');
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    }
    // Upgrades from the first non-transactional revision migration can already
    // have a healthy unique backfill but no persisted counter. Reconcile that
    // counter idempotently; a crash here is harmless because the next open retries.
    const currentMaxRevision = this.db.prepare('SELECT COALESCE(MAX(digest_revision), 0) AS n FROM events').get()?.n || 0;
    if ((Number(this.kvGet('digestRevisionCounter')) || 0) < currentMaxRevision) {
      this.kvSet('digestRevisionCounter', String(currentMaxRevision));
    }
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_events_digest_revision ON events(digest_revision);
      CREATE INDEX IF NOT EXISTS idx_events_identity ON events(event_identity_key);
      CREATE TABLE IF NOT EXISTS research_tasks (
        event_id INTEGER PRIMARY KEY,
        lane TEXT NOT NULL,
        tier TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        terminal INTEGER NOT NULL DEFAULT 0,
        terminal_reason TEXT,
        last_reason TEXT,
        checked_headline TEXT,
        evidence_version TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_research_tasks_due ON research_tasks(terminal, next_attempt_at, priority);
      CREATE TABLE IF NOT EXISTS digest_items (
        event_id INTEGER PRIMARY KEY,
        identity_key TEXT NOT NULL,
        identity_json TEXT NOT NULL,
        evidence_version TEXT NOT NULL,
        digest_revision INTEGER NOT NULL,
        first_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT,
        outbox_id INTEGER,
        queued_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_digest_items_status_revision ON digest_items(status, digest_revision);
      CREATE TABLE IF NOT EXISTS identity_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        identity_key TEXT NOT NULL,
        identity_json TEXT NOT NULL,
        kind TEXT NOT NULL,
        event_id INTEGER,
        evidence_version TEXT NOT NULL,
        first_delivered_at TEXT NOT NULL,
        last_delivered_at TEXT NOT NULL,
        delivery_count INTEGER NOT NULL DEFAULT 1,
        payload_hash TEXT,
        UNIQUE(identity_key, kind, evidence_version)
      );
      CREATE INDEX IF NOT EXISTS idx_identity_deliveries_time ON identity_deliveries(last_delivered_at);
    `);
    const dcols = this.db.prepare('PRAGMA table_info(identity_deliveries)').all().map((r) => r.name);
    if (!dcols.includes('outbox_id')) this.db.exec('ALTER TABLE identity_deliveries ADD COLUMN outbox_id INTEGER');
    if (!dcols.includes('delivery_status')) this.db.exec("ALTER TABLE identity_deliveries ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'queued'");
    this.backfillIdentityDeliveries();
  }

  // Backfill only provably attributable pre-migration deliveries: alert rows
  // with a direct event id, or exact canonical headline matches in payloads.
  // Ambiguous/unmatched history is left unbackfilled rather than inferred.
  backfillIdentityDeliveries() {
    const rows = this.db.prepare("SELECT * FROM outbox WHERE kind IN ('alert','correction','digest','briefing')").all();
    for (const row of rows) {
      let events = [];
      if (row.event_id != null) {
        const er = this.db.prepare('SELECT * FROM events WHERE id = ?').get(row.event_id);
        if (er) events = [decodeEvent(er)];
      } else {
        let payload = safeJson(row.payload, null);
        const content = typeof payload === 'string' ? payload : payload?.content;
        const heads = [...String(content || '').matchAll(/\*\*Headline:\*\*\s+(?:🟠|🔴|🟡|⚪)?\s*(?:earlier news — )?([^\n]+?)\s+\([^()\n]*(?:reported|verified|confirmed)[^()\n]*\)/g)].map((m) => m[1].trim());
        for (const h of heads) {
          const matches = this.db.prepare('SELECT * FROM events WHERE canonical_headline = ?').all(h).map(decodeEvent);
          if (matches.length === 1) events.push(matches[0]);
        }
      }
      for (const ev of events) {
        const identity = ev.eventIdentity || buildEventIdentity(ev);
        if (!identity.key || identity.malformed) continue;
        const version = ev.evidenceVersion || materialEvidenceVersion(identity);
        this.db.prepare(`INSERT OR IGNORE INTO identity_deliveries
          (identity_key, identity_json, kind, event_id, evidence_version, first_delivered_at, last_delivered_at, delivery_count, payload_hash, outbox_id, delivery_status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
          .run(identity.key, JSON.stringify(identity), row.kind, ev.id ?? row.event_id ?? null, version,
            row.sent_at || row.created_at, row.sent_at || row.created_at, sha256(String(row.payload || '')), row.id,
            row.status === 'sent' || row.status === 'spooled' ? row.status : 'queued');
      }
    }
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

  insertOcrCandidate(row) {
    const info = this.db.prepare(`INSERT INTO ocr_candidates
      (observation_id, candidate_index, text, text_hash, zone, x0, y0, x1, y1, quality, status, reason, event_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.observationId, row.candidateIndex, row.text, row.textHash, row.zone || null,
        row.bbox?.x0 ?? null, row.bbox?.y0 ?? null, row.bbox?.x1 ?? null, row.bbox?.y1 ?? null,
        row.quality ?? null, row.status, row.reason || null, row.eventId ?? null, row.createdAt);
    return Number(info.lastInsertRowid);
  }

  updateOcrCandidate(id, fields) {
    const sets = [];
    const vals = [];
    for (const [col, key] of [['status','status'],['reason','reason'],['event_id','eventId']]) {
      if (Object.prototype.hasOwnProperty.call(fields, key)) { sets.push(`${col} = ?`); vals.push(fields[key]); }
    }
    if (!sets.length) return;
    vals.push(id);
    this.db.prepare(`UPDATE ocr_candidates SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  }

  ocrCandidatesForObservation(observationId) {
    return this.db.prepare('SELECT * FROM ocr_candidates WHERE observation_id = ? ORDER BY candidate_index ASC')
      .all(observationId).map((r) => ({
        id: r.id,
        observationId: r.observation_id,
        candidateIndex: r.candidate_index,
        text: r.text,
        textHash: r.text_hash,
        zone: r.zone,
        bbox: r.x0 == null ? null : { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 },
        quality: r.quality,
        status: r.status,
        reason: r.reason,
        eventId: r.event_id,
        createdAt: r.created_at,
      }));
  }

  insertEvent(ev) {
    const identity = ev.eventIdentity || buildEventIdentity(ev);
    const evidenceVersion = ev.evidenceVersion || materialEvidenceVersion(identity);
    const digestRevision = this.nextDigestRevision();
    const stmt = this.db.prepare(`INSERT INTO events
      (created_at, updated_at, canonical_headline, taxonomy, entities, regions, status, sources,
       confirmation_count, urgency, confidence, relevance, tier, score_meta, novelty, correction_of,
       llm_status, material_changes, last_seen_at, event_identity_key, event_identity, evidence_version, digest_revision)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const info = stmt.run(
      ev.createdAt, ev.updatedAt, ev.canonicalHeadline, JSON.stringify(ev.taxonomy),
      JSON.stringify(ev.entities), JSON.stringify(ev.regions), ev.status, JSON.stringify(ev.sources),
      ev.confirmationCount, ev.urgency, ev.confidence, ev.relevance, ev.tier, JSON.stringify(ev.scoreMeta),
      ev.novelty, ev.correctionOf ?? null, ev.llmStatus, ev.materialChanges, ev.lastSeenAt,
      identity?.key || null, JSON.stringify(identity || {}), evidenceVersion, digestRevision
    );
    return Number(info.lastInsertRowid);
  }

  nextDigestRevision() {
    const maxRevision = this.db.prepare('SELECT COALESCE(MAX(digest_revision), 0) AS n FROM events').get()?.n || 0;
    const persisted = Number(this.kvGet('digestRevisionCounter')) || 0;
    const next = Math.max(maxRevision, persisted) + 1;
    // Independent of event retention: pruning the current max revision must
    // never make a future revision regress behind the durable digest cursor.
    this.kvSet('digestRevisionCounter', String(next));
    return next;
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
    // Keep semantic identity current when evidence-bearing fields change. This
    // is derived, not owner history mutation: the original headline and event row remain.
    if (['canonicalHeadline', 'taxonomy', 'scoreMeta', 'createdAt', 'lastSeenAt'].some((k) => fields[k] !== undefined)) {
      const current = this.getEvent(id);
      if (current) {
        const merged = { ...current, ...fields };
        const identity = buildEventIdentity(merged);
        cols.push('event_identity_key = ?', 'event_identity = ?', 'evidence_version = ?');
        vals.push(identity?.key || null, JSON.stringify(identity || {}), materialEvidenceVersion(identity));
      }
    }
    cols.push('digest_revision = ?');
    vals.push(this.nextDigestRevision());
    vals.push(id);
    this.db.prepare(`UPDATE events SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
  }

  recordIdentityDelivery(identity, kind, eventId, atIso, evidenceVersion = null, payload = null, outboxId = null, deliveryStatus = 'queued') {
    if (!identity?.key || identity.malformed) return null;
    const version = evidenceVersion || materialEvidenceVersion(identity);
    const payloadHash = payload == null ? null : sha256(String(payload));
    this.db.prepare(`INSERT INTO identity_deliveries
      (identity_key, identity_json, kind, event_id, evidence_version, first_delivered_at, last_delivered_at, delivery_count, payload_hash, outbox_id, delivery_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(identity_key, kind, evidence_version) DO UPDATE SET
        last_delivered_at = excluded.last_delivered_at,
        delivery_count = delivery_count + 1,
        payload_hash = excluded.payload_hash`)
      .run(identity.key, JSON.stringify(identity), kind, eventId ?? null, version, atIso, atIso, payloadHash, outboxId, deliveryStatus);
    return { identityKey: identity.key, evidenceVersion: version };
  }

  compatibleIdentityDelivery(identity, kinds = ['alert'], sinceIso = new Date(0).toISOString()) {
    if (!identity?.key || identity.malformed) return null;
    const marks = kinds.map(() => '?').join(',');
    const rows = this.db.prepare(
      `SELECT * FROM identity_deliveries WHERE kind IN (${marks}) AND last_delivered_at >= ? ORDER BY last_delivered_at DESC LIMIT 500`
    ).all(...kinds, sinceIso);
    for (const row of rows) {
      const prior = safeJson(row.identity_json, null);
      if (identitiesCompatible(identity, prior)) return { ...row, identity: prior };
    }
    return null;
  }

  identityDeliveryCount() {
    return this.db.prepare('SELECT COUNT(*) AS n FROM identity_deliveries').get().n;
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

  upsertResearchTask({ eventId, lane, tier, headline, evidenceVersion = null, nowIso = new Date().toISOString(), freshnessAt = null, windowMs = 12 * 3600000 }) {
    const existing = this.researchTask(eventId);
    const priority = { critical: 3, high: 2, medium: 1 }[tier] || 0;
    if (existing && existing.checked_headline === headline && existing.evidence_version === (evidenceVersion || null)) {
      this.db.prepare('UPDATE research_tasks SET lane = ?, tier = ?, priority = ?, updated_at = ? WHERE event_id = ?').run(lane, tier, priority, nowIso, eventId);
      return { action: 'existing', task: this.researchTask(eventId) };
    }
    const freshnessMs = Date.parse(freshnessAt || nowIso);
    const expiresAt = new Date((Number.isFinite(freshnessMs) ? freshnessMs : Date.parse(nowIso)) + windowMs).toISOString();
    this.db.prepare(`INSERT INTO research_tasks
      (event_id, lane, tier, priority, attempts, next_attempt_at, expires_at, terminal, terminal_reason, last_reason, checked_headline, evidence_version, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?, 0, NULL, NULL, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET
        lane = excluded.lane, tier = excluded.tier, priority = excluded.priority,
        attempts = 0, next_attempt_at = excluded.next_attempt_at, expires_at = excluded.expires_at,
        terminal = 0, terminal_reason = NULL, last_reason = NULL,
        checked_headline = excluded.checked_headline, evidence_version = excluded.evidence_version,
        updated_at = excluded.updated_at`)
      .run(eventId, lane, tier, priority, nowIso, expiresAt, headline, evidenceVersion || null, nowIso, nowIso);
    return { action: existing ? 'reset' : 'created', task: this.researchTask(eventId) };
  }

  researchTask(eventId) {
    return this.db.prepare('SELECT * FROM research_tasks WHERE event_id = ?').get(eventId) || null;
  }

  researchTasks() {
    return this.db.prepare('SELECT * FROM research_tasks ORDER BY event_id').all();
  }

  dueResearchTasks(nowIso, limit = 100) {
    return this.db.prepare(`SELECT * FROM research_tasks
      WHERE terminal = 0 AND next_attempt_at <= ? AND expires_at > ?
      ORDER BY priority DESC, next_attempt_at ASC, event_id ASC LIMIT ?`).all(nowIso, nowIso, limit);
  }

  dueResearchTasksByTiers(nowIso, tiers = [], limit = 100) {
    if (!tiers.length) return [];
    const marks = tiers.map(() => '?').join(',');
    return this.db.prepare(`SELECT * FROM research_tasks
      WHERE terminal = 0 AND next_attempt_at <= ? AND expires_at > ? AND tier IN (${marks})
      ORDER BY next_attempt_at ASC, event_id ASC LIMIT ?`).all(nowIso, nowIso, ...tiers, limit);
  }

  dueResearchTasksForEvents(nowIso, eventIds = []) {
    if (!eventIds.length) return [];
    const marks = eventIds.map(() => '?').join(',');
    return this.db.prepare(`SELECT * FROM research_tasks
      WHERE terminal = 0 AND next_attempt_at <= ? AND expires_at > ? AND event_id IN (${marks})
      ORDER BY next_attempt_at ASC, event_id ASC`).all(nowIso, nowIso, ...eventIds);
  }

  expireResearchTasks(nowIso) {
    return this.db.prepare(`UPDATE research_tasks SET terminal = 1, terminal_reason = 'expired', updated_at = ?
      WHERE terminal = 0 AND expires_at <= ?`).run(nowIso, nowIso).changes;
  }

  finishResearchTask(eventId, terminalReason, nowIso = new Date().toISOString(), lastReason = null) {
    this.db.prepare('UPDATE research_tasks SET terminal = 1, terminal_reason = ?, last_reason = COALESCE(?, last_reason), updated_at = ? WHERE event_id = ?')
      .run(terminalReason, lastReason, nowIso, eventId);
  }

  recordResearchResult(eventId, research, nowIso = new Date().toISOString(), maxAttempts = 5) {
    const task = this.researchTask(eventId);
    if (!task) return null;
    const attempts = (task.attempts || 0) + 1;
    const successful = research?.status === 'related-authority-report' || research?.status === 'corroborated-by-broadcaster';
    const contradictory = research?.failureReason === 'contradictory';
    const reason = successful ? 'verified' : contradictory ? 'contradictory' : (research?.failureReason || research?.status || 'pipeline-error');
    let terminal = 0, terminalReason = null, nextAttemptAt = task.next_attempt_at;
    if (successful || contradictory) {
      terminal = 1;
      terminalReason = successful ? 'verified' : 'contradictory';
    } else if (attempts >= maxAttempts) {
      terminal = 1;
      terminalReason = 'max-attempts';
    } else if (Date.parse(nowIso) >= Date.parse(task.expires_at)) {
      terminal = 1;
      terminalReason = 'expired';
    } else {
      const baseMs = research?.status === 'fetch-failed' ? 60000 : /missing-current-date|no-corroboration|no-fresh-source-cache/.test(reason) ? 5 * 60000 : 10 * 60000;
      const backoffMs = Math.min(baseMs * (2 ** Math.max(0, attempts - 1)), 30 * 60000);
      nextAttemptAt = new Date(Date.parse(nowIso) + backoffMs).toISOString();
    }
    this.db.prepare(`UPDATE research_tasks SET attempts = ?, terminal = ?, terminal_reason = ?, last_reason = ?, next_attempt_at = ?, updated_at = ? WHERE event_id = ?`)
      .run(attempts, terminal, terminalReason, reason, nextAttemptAt, nowIso, eventId);
    return this.researchTask(eventId);
  }

  upsertDigestItem({ event, status, reason = null, nowIso = new Date().toISOString() }) {
    const identity = event.eventIdentity || buildEventIdentity(event);
    if (!identity?.key) return null;
    const version = event.evidenceVersion || materialEvidenceVersion(identity);
    const existing = this.db.prepare('SELECT * FROM digest_items WHERE event_id = ?').get(event.id);
    if (existing && (existing.status === 'queued' || existing.status === 'duplicate')) {
      // Terminal delivery accounting is not reopened by repeated OCR/score updates.
      this.db.prepare('UPDATE digest_items SET digest_revision = ?, evidence_version = ?, updated_at = ? WHERE event_id = ?')
        .run(event.digestRevision || 0, version, nowIso, event.id);
      return { action: 'terminal', id: event.id };
    }
    this.db.prepare(`INSERT INTO digest_items
      (event_id, identity_key, identity_json, evidence_version, digest_revision, first_seen_at, updated_at, status, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET
        identity_key = excluded.identity_key, identity_json = excluded.identity_json,
        evidence_version = excluded.evidence_version, digest_revision = excluded.digest_revision,
        updated_at = excluded.updated_at, status = excluded.status, reason = excluded.reason`)
      .run(event.id, identity.key, JSON.stringify(identity), version, event.digestRevision || 0,
        nowIso, nowIso, status, reason);
    return { action: existing ? 'updated' : 'created', id: event.id };
  }

  pendingDigestItems(limit = 20) {
    return this.db.prepare("SELECT * FROM digest_items WHERE status = 'pending' ORDER BY digest_revision ASC, event_id ASC LIMIT ?").all(limit);
  }

  updateDigestItemsStatus(eventIds, status, reason = null, outboxId = null, atIso = new Date().toISOString()) {
    const stmt = this.db.prepare('UPDATE digest_items SET status = ?, reason = ?, outbox_id = COALESCE(?, outbox_id), queued_at = CASE WHEN ? = \'queued\' THEN ? ELSE queued_at END, updated_at = ? WHERE event_id = ?');
    for (const id of eventIds || []) stmt.run(status, reason, outboxId, status, atIso, atIso, id);
  }

  digestItemCounts() {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM digest_items GROUP BY status').all();
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }

  digestEventsAfterRevision(revision, limit = 500) {
    return this.db.prepare('SELECT * FROM events WHERE digest_revision > ? ORDER BY digest_revision ASC LIMIT ?')
      .all(Number(revision) || 0, limit).map(decodeEvent);
  }

  digestEventsThroughRevision(afterRevision, throughRevision, limit = 500) {
    return this.db.prepare('SELECT * FROM events WHERE digest_revision > ? AND digest_revision <= ? ORDER BY digest_revision ASC LIMIT ?')
      .all(Number(afterRevision) || 0, Number(throughRevision) || 0, limit).map(decodeEvent);
  }

  maxDigestRevision() {
    return this.db.prepare('SELECT COALESCE(MAX(digest_revision), 0) AS n FROM events').get().n || 0;
  }

  digestRevisionAtOrBefore(iso) {
    return this.db.prepare('SELECT COALESCE(MAX(digest_revision), 0) AS n FROM events WHERE updated_at <= ?').get(iso).n || 0;
  }

  firstDigestRevisionSince(iso) {
    const row = this.db.prepare('SELECT MIN(digest_revision) AS n FROM events WHERE updated_at >= ?').get(iso);
    return row?.n == null ? null : Number(row.n);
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

  insertOutboxWithIdentity(item, records = []) {
    return this.insertOutboxWithIdentityAndKv(item, records, []);
  }

  insertOutboxWithIdentityAndKv(item, records = [], kvEntries = [], digestUpdates = null) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const id = this.insertOutbox(item);
      for (const rec of records || []) {
        if (rec?.identity) this.recordIdentityDelivery(rec.identity, rec.kind || item.kind, rec.eventId ?? item.eventId ?? null,
          item.createdAt, rec.evidenceVersion || null, typeof item.payload === 'string' ? item.payload : item.payload?.content, id, 'queued');
      }
      for (const entry of kvEntries || []) this.kvSet(entry.key, entry.value);
      if (digestUpdates) {
        const atIso = digestUpdates.nowIso || item.createdAt;
        this.updateDigestItemsStatus(digestUpdates.queuedIds || [], 'queued', 'queued', id, atIso);
        this.updateDigestItemsStatus(digestUpdates.duplicateIds || [], 'duplicate', 'compatible-identity-delivered', id, atIso);
        this.updateDigestItemsStatus(digestUpdates.deferredIds || [], 'deferred', digestUpdates.deferredReason || 'not-currently-eligible', id, atIso);
      }
      this.db.exec('COMMIT');
      return id;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  updateIdentityDeliveryStatus(outboxId, status) {
    this.db.prepare('UPDATE identity_deliveries SET delivery_status = ? WHERE outbox_id = ?').run(status, outboxId);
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
    this.db.prepare('DELETE FROM ocr_candidates WHERE observation_id IN (SELECT id FROM observations WHERE captured_at < ?)').run(obsCut);
    const o = this.db.prepare('DELETE FROM observations WHERE captured_at < ?').run(obsCut);
    const e = this.db.prepare("DELETE FROM events WHERE updated_at < ? AND status != 'active'").run(evCut);
    const x = this.db.prepare('DELETE FROM outbox WHERE created_at < ?').run(outCut);
    // orphan links
    this.db.exec('DELETE FROM event_observations WHERE observation_id NOT IN (SELECT id FROM observations)');
    this.db.exec('DELETE FROM ocr_candidates WHERE observation_id NOT IN (SELECT id FROM observations)');
    this.db.exec('DELETE FROM research_tasks WHERE event_id NOT IN (SELECT id FROM events)');
    return { observations: o.changes, events: e.changes, outbox: x.changes };
  }

  counts() {
    const c = (t) => this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    return { observations: c('observations'), ocrCandidates: c('ocr_candidates'), events: c('events'), outbox: c('outbox'), researchTasks: c('research_tasks') };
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
    eventIdentityKey: row.event_identity_key || null,
    eventIdentity: safeJson(row.event_identity, null),
    evidenceVersion: row.evidence_version || null,
    digestRevision: row.digest_revision || 0,
  };
}

function safeJson(s, fallback = null) {
  try { return JSON.parse(s); } catch { return fallback; }
}
