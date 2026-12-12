import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-rq-review-'));
const root = process.env.INTEL_DATA_ROOT;
const { Store } = await import('../src/store.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Service } = await import('../src/service.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { compactMarketMap } = await import('../src/explain.mjs');

let seq = 0;
function dbPath(label) { return path.join(root, label + '.sqlite'); }
function freshDb(label) { const db = dbPath(label); try { fs.unlinkSync(db); } catch {} return db; }
function cfgFor(label) { const cfg = structuredClone(DEFAULT_CONFIG); cfg.publicSources = {enabled:true}; cfg.research = {pendingDeadlineMs:3000}; cfg.discord.dryRunSpoolDir = path.join(root,'spool-'+label); return cfg; }
function stack(label) { const cfg=cfgFor(label); const store=new Store(freshDb(label)); const outbox=new Outbox(cfg,store,{hasWebhook:()=>false}); const pipeline=new Pipeline(cfg,store,null,outbox); const svc={cfg,pipeline,store,outbox,_researchRunning:false,log:()=>{},researchCoverage:{},researchCoverageSeen:new Set(),researchPipelineCounts:{}}; return {cfg,store,outbox,pipeline,svc,db:store}; }
function ev(h,tier='medium',at=new Date().toISOString(),meta={cleanHeadline:true}) { return {createdAt:at,updatedAt:at,canonicalHeadline:h,taxonomy:['corporate-banks'],entities:[],regions:[],sources:['test'],confirmationCount:1,urgency:'high',confidence:.8,relevance:.8,tier,scoreMeta:meta,status:'active',novelty:'new',correctionOf:null,llmStatus:'disabled',materialChanges:0,lastSeenAt:at}; }
function ins(store,h,tier='medium',at=new Date().toISOString(),meta={cleanHeadline:true}) { return store.insertEvent(ev(h,tier,at,meta)); }
async function flush(svc) { await Service.prototype.flushDigest.call(svc); }
function writeCache(title,publishedAt=new Date().toISOString()) { fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify({version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC',ok:true,successAt:new Date().toISOString(),items:[{source:'bbc-business',title,publishedAt,url:'https://www.bbc.co.uk/news/review-'+(seq++)}]}]})); }
function mockHtml(text) { const bytes=new TextEncoder().encode('<html><body>'+text.repeat(8)+'</body></html>'); let sent=false; return {ok:true,status:200,headers:{get:()=>'text/html'},body:{getReader(){return{read:async()=>sent?{done:true}:(sent=true,{value:bytes,done:false}),cancel:async()=>{}}}},text:async()=>''}; }
async function researchPass(svc,article=null) { const old=globalThis.fetch; globalThis.fetch=async()=>article==null?{ok:false,status:503,headers:{get:()=>null},text:async()=>''}:mockHtml(article); try { await Service.prototype.runResearchPass.call(svc); } finally { globalThis.fetch=old; } }
function forceDue(store) { store.db.prepare('UPDATE research_tasks SET next_attempt_at = ?').run(new Date(0).toISOString()); }

test('exact digest overflow probe: five distinct guidance identities are all processed across bounded flushes', async () => {
  const a=stack('digest-five');
  const names=['Microsoft raises its guidance','Tesla cuts its guidance','Nvidia raises its guidance','Apple cuts its guidance','Amazon raises its guidance'];
  for(const h of names) ins(a.store,h,'medium');
  await flush(a.svc); await flush(a.svc);
  const rows=a.store.db.prepare("SELECT * FROM outbox WHERE kind='digest' ORDER BY id").all();
  assert.equal(rows.length,2,'overflow remains pending for a second bounded digest');
  const text=rows.map((r)=>String(r.payload)).join('\n');
  for(const h of names) assert.ok(text.includes(h),h);
  a.store.close();
});

test('digest scan does not skip medium eligibility beyond five hundred mixed rows', async () => {
  const a=stack('digest-500'); const h='Microsoft raises its guidance beyond cap';
  for(let i=0;i<510;i++) ins(a.store,'Government announces emergency measure '+i,'high');
  ins(a.store,h,'medium');
  await flush(a.svc); assert.equal(a.store.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind='digest'").get().n,0,'first bounded scan only reaches high rows');
  await flush(a.svc);
  const rows=a.store.db.prepare("SELECT * FROM outbox WHERE kind='digest'").all();
  assert.equal(rows.length,1); assert.ok(String(rows[0].payload).includes(h));
  a.store.close();
});

test('pre-queue digest reconciliation remains bounded without skipping rows beyond five hundred', async () => {
  const a=stack('digest-reconcile-500'); const h='Microsoft raises its guidance after prequeue scan';
  for(let i=0;i<510;i++) ins(a.store,'Government announces emergency measure '+i,'high');
  ins(a.store,h,'medium');
  a.store.kvSet('digestCursorRevision',String(a.store.maxDigestRevision()));
  await flush(a.svc); assert.equal(a.store.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind='digest'").get().n,0,'first bounded reconciliation batch');
  await flush(a.svc);
  const rows=a.store.db.prepare("SELECT * FROM outbox WHERE kind='digest'").all();
  assert.equal(rows.length,1); assert.ok(String(rows[0].payload).includes(h));
  a.store.close();
});

test('exact fairness probe: more than one hundred due highs cannot starve typed medium research', async () => {
  const a=stack('fair-101'); const now=new Date().toISOString();
  for(let i=0;i<101;i++) ins(a.store,'Government announces emergency measure '+i,'high',now);
  const med=ins(a.store,'Stocks plunge as inflation fears rattle markets','medium',now,{cleanHeadline:true});
  writeCache('No corroborating article exists'); await researchPass(a.svc,null);
  const highAttempts=a.store.researchTasks().filter((t)=>t.tier==='high'&&t.attempts>0).length;
  assert.equal(highAttempts,1); assert.equal(a.store.researchTask(med).attempts,1,'medium capacity is reserved before the priority LIMIT');
  a.store.close();
});

test('pending lane outside the candidate cap still leaves bounded medium capacity', async () => {
  const a=stack('fair-full-lane'); const now=new Date().toISOString();
  for(let i=0;i<32;i++) { const id=ins(a.store,'Government announces emergency lane measure '+i,'high',now); a.pipeline.pendingResearch.push({eventId:id,kind:'alert',enqueuedAt:Date.now(),deadlineAt:Date.now()+60000}); }
  const med=ins(a.store,'Stocks plunge as inflation fears rattle markets','medium',now,{cleanHeadline:true});
  writeCache('No corroborating article exists'); await researchPass(a.svc,null);
  const laneAttempts=a.store.researchTasks().filter((t)=>t.tier==='high'&&t.attempts>0).length;
  assert.equal(laneAttempts,1,'one urgent lane slot'); assert.equal(a.store.researchTask(med).attempts,1,'one reserved medium slot');
  a.store.close();
});

test('exact fairness probe: more than one hundred medium tasks cannot starve high backlog either', async () => {
  const a=stack('fair-medium-101'); const now=new Date().toISOString();
  const high=ins(a.store,'Government announces emergency measure for fairness','high',now);
  const mediums=[];
  for(let i=0;i<101;i++) mediums.push(ins(a.store,'Stocks plunge as inflation fears rattle markets '+i,'medium',now,{cleanHeadline:true}));
  writeCache('No corroborating article exists'); await researchPass(a.svc,null);
  assert.equal(a.store.researchTask(high).attempts,1,'one high slot is preserved');
  assert.equal(mediums.filter((id)=>a.store.researchTask(id)?.attempts>0).length,1,'one typed-medium slot is preserved');
  a.store.close();
});

test('durable retry tasks remain due after restart rather than being recreated or forgotten', async () => {
  const label='restart-due'; const db=freshDb(label); const cfg=cfgFor(label); const now=new Date().toISOString();
  let store=new Store(db); const outbox=new Outbox(cfg,store,{hasWebhook:()=>false}); const pipeline=new Pipeline(cfg,store,null,outbox);
  let svc={cfg,pipeline,store,outbox,_researchRunning:false,log:()=>{},researchCoverage:{},researchCoverageSeen:new Set(),researchPipelineCounts:{}};
  const id=ins(store,'Stocks plunge as inflation fears rattle markets restart','high',now,{cleanHeadline:true});
  writeCache('No corroborating article exists'); await researchPass(svc,null);
  assert.equal(store.researchTask(id).attempts,1); store.close();
  store=new Store(db); const outbox2=new Outbox(cfg,store,{hasWebhook:()=>false}); const pipeline2=new Pipeline(cfg,store,null,outbox2);
  svc={cfg,pipeline:pipeline2,store,outbox:outbox2,_researchRunning:false,log:()=>{},researchCoverage:{},researchCoverageSeen:new Set(),researchPipelineCounts:{}};
  forceDue(store); await researchPass(svc,null);
  assert.equal(store.researchTask(id).attempts,2,'same durable task retries after reopen');
  store.close();
});

test('mismatched checkedHeadline research is not terminal or composable; exact current proof remains terminal', async () => {
  const a=stack('research-binding'); const now=new Date().toISOString(); const h='Gold falls in afternoon trading';
  const staleResearch={status:'corroborated-by-broadcaster',checkedHeadline:'Gold rises in afternoon trading',claimSupport:{marketMove:{supportedActual:true}}};
  const id=ins(a.store,h,'high',now,{cleanHeadline:true,research:staleResearch});
  assert.equal(compactMarketMap(a.store.getEvent(id)).established,false,'summary/composition must not reuse mismatched research');
  writeCache(h); await researchPass(a.svc,'Gold fell in afternoon trading. ');
  let task=a.store.researchTask(id); assert.equal(task.attempts,1,'mismatched legacy proof is reverified'); assert.equal(task.terminal_reason,'verified');
  const id2=ins(a.store,h,'high',now,{cleanHeadline:true});
  const exact={status:'corroborated-by-broadcaster',checkedHeadline:h,evidenceVersion:a.store.getEvent(id2).evidenceVersion,source:'bbc-business',sourceName:'BBC',url:'https://www.bbc.co.uk/news/exact',publishedAt:now,checkedAt:new Date().toISOString(),sameDate:true,claimSupport:{actorAction:true,marketMove:{supportedActual:true,contradictory:false,dateConsistency:true,sessionEvidence:'explicit-session'}}};
  a.store.updateEvent(id2,{scoreMeta:{cleanHeadline:true,research:exact}});
  writeCache('No new evidence'); forceDue(a.store); await researchPass(a.svc,null);
  assert.equal(a.store.researchTask(id2).attempts,0,'compatible exact proof is not refetched'); assert.equal(a.store.researchTask(id2).terminal_reason,'verified');
  a.store.close();
});

test('stale contradictory proof is reverified rather than terminally suppressing current evidence', async () => {
  const a=stack('stale-contradiction'); const now=new Date().toISOString(); const h='Gold falls in afternoon trading';
  const stale={status:'claim-mismatch',failureReason:'contradictory',checkedHeadline:'Gold rises in afternoon trading',claimSupport:{marketMove:{supportedActual:false,contradictory:true}}};
  const id=ins(a.store,h,'high',now,{cleanHeadline:true,research:stale});
  writeCache(h); await researchPass(a.svc,'Gold fell in afternoon trading. ');
  const task=a.store.researchTask(id); assert.equal(task.attempts,1); assert.equal(task.terminal_reason,'verified');
  a.store.close();
});

test('digest migration recovers interrupted backfill and revision sequence survives pruning', () => {
  const db=freshDb('migration-pre');
  const raw=new DatabaseSync(db);
  raw.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,canonical_headline TEXT NOT NULL,taxonomy TEXT NOT NULL,entities TEXT NOT NULL,regions TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active',sources TEXT NOT NULL,confirmation_count INTEGER NOT NULL DEFAULT 1,urgency TEXT NOT NULL,confidence REAL NOT NULL,relevance REAL NOT NULL,tier TEXT NOT NULL,score_meta TEXT NOT NULL,novelty TEXT NOT NULL DEFAULT 'new',correction_of INTEGER,llm_status TEXT NOT NULL DEFAULT 'none',material_changes INTEGER NOT NULL DEFAULT 0,last_seen_at TEXT NOT NULL)`);
  raw.close();
  const s1=new Store(db); const id1=ins(s1,'Microsoft raises its guidance'); const r1=s1.getEvent(id1).digestRevision;
  s1.db.prepare("DELETE FROM kv WHERE key = 'digestRevisionCounter'").run(); s1.close();
  const s1b=new Store(db); assert.ok(Number(s1b.kvGet('digestRevisionCounter'))>=r1,'healthy pre-upgrade backfill reconciles the missing persisted counter'); s1b.close();
  const interrupted=new DatabaseSync(db); interrupted.exec('DROP INDEX IF EXISTS idx_events_digest_revision'); interrupted.exec('UPDATE events SET digest_revision = 0'); interrupted.exec("DELETE FROM kv WHERE key IN ('digestRevisionCounter')"); interrupted.close();
  const s2=new Store(db); assert.ok(s2.getEvent(id1).digestRevision>0,'interrupted zero backfill is repaired'); const maxBefore=s2.maxDigestRevision(); s2.db.prepare('DELETE FROM events WHERE id = ?').run(id1); const id2=ins(s2,'Tesla cuts its guidance'); assert.ok(s2.getEvent(id2).digestRevision>maxBefore,'sequence does not regress after max revision is pruned'); s2.close();
});

test('research expiry is anchored to evidence freshness rather than reset by discovery or headline churn', () => {
  const a=stack('expiry-anchor'); const old=new Date(Date.now()-13*3600000).toISOString(); const now=new Date().toISOString();
  const id=ins(a.store,'Stocks plunge as inflation fears rattle markets','high',old);
  a.store.upsertResearchTask({eventId:id,lane:'market-move',tier:'high',headline:'Stocks plunge as inflation fears rattle markets',evidenceVersion:a.store.getEvent(id).evidenceVersion,nowIso:now,freshnessAt:old});
  assert.ok(Date.parse(a.store.researchTask(id).expires_at)<Date.parse(now),'stale evidence is already expired');
  a.store.upsertResearchTask({eventId:id,lane:'market-move',tier:'high',headline:'Stocks plunge as inflation fears rattle markets changed',evidenceVersion:'changed',nowIso:now,freshnessAt:old});
  assert.ok(Date.parse(a.store.researchTask(id).expires_at)<Date.parse(now),'changed headline cannot reset an old event forever');
  a.store.close();
});
