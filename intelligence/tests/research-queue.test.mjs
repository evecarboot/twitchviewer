import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.INTEL_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'intel-research-queue-'));
const root = process.env.INTEL_DATA_ROOT;
const { Store } = await import('../src/store.mjs');
const { Outbox } = await import('../src/outbox.mjs');
const { Pipeline } = await import('../src/pipeline.mjs');
const { Service } = await import('../src/service.mjs');
const { DEFAULT_CONFIG } = await import('../src/config.mjs');
const { buildEventIdentity, materialEvidenceVersion } = await import('../src/event-identity.mjs');

function dbPath(label){return path.join(root,label+'.sqlite')}
function cfgFor(label){const cfg=structuredClone(DEFAULT_CONFIG);cfg.publicSources={enabled:true};cfg.research={pendingDeadlineMs:3000};cfg.discord.dryRunSpoolDir=path.join(root,'spool-'+label);return cfg}
function baseEvent(h,tier='medium',at=new Date().toISOString(),meta={cleanHeadline:true}){return{createdAt:at,updatedAt:at,canonicalHeadline:h,taxonomy:['macro-releases'],entities:[],regions:[],sources:['test'],confirmationCount:1,urgency:'high',confidence:.8,relevance:.8,tier,scoreMeta:meta,status:'active',novelty:'new',correctionOf:null,llmStatus:'disabled',materialChanges:0,lastSeenAt:at}}
function insertEvent(store,h,tier='medium',at=new Date().toISOString(),meta={cleanHeadline:true}){return store.insertEvent(baseEvent(h,tier,at,meta))}
function exactMarketMeta(h,tier='medium',at=new Date().toISOString()){
 const row=baseEvent(h,tier,at,{cleanHeadline:true});
 const version=materialEvidenceVersion(buildEventIdentity(row));
 return {cleanHeadline:true,research:{status:'corroborated-by-broadcaster',source:'bbc-business',sourceName:'BBC News Business',url:'https://www.bbc.co.uk/news/exact-'+encodeURIComponent(h).slice(0,30),publishedAt:at,checkedAt:new Date().toISOString(),checkedHeadline:h,evidenceVersion:version,claimSupport:{marketMove:{supportedActual:true,contradictory:false,forecastOnly:false,dateConsistency:true,sessionMismatch:false,sessionEvidence:'explicit-session',observedSession:'regular-intraday'}}}};
}
function stack(label){const cfg=cfgFor(label);const db=dbPath(label);try{fs.unlinkSync(db)}catch{};const store=new Store(db);const outbox=new Outbox(cfg,store,{hasWebhook:()=>false});const pipeline=new Pipeline(cfg,store,null,outbox);const svc={cfg,pipeline,store,outbox,_researchRunning:false,log:()=>{},researchCoverage:{},researchCoverageSeen:new Set(),researchPipelineCounts:{}};return{cfg,store,outbox,pipeline,svc,db}}
let cacheSeq=0;
function writeCache(title,publishedAt=new Date().toISOString()){fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify({version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC News Business',ok:true,successAt:new Date().toISOString(),items:[{source:'bbc-business',title,publishedAt,url:'https://www.bbc.co.uk/news/q'+(cacheSeq++)+'-'+encodeURIComponent(title).slice(0,40)}]}]}))}
function res(html){const bytes=new TextEncoder().encode(html);let sent=false;return{ok:true,status:200,headers:{get:(n)=>/content-type/i.test(n)?'text/html':null},body:{getReader(){return{read:async()=>sent?{done:true}:(sent=true,{value:bytes,done:false}),cancel:async()=>{}}}},text:async()=>html}}
async function runResearch(stackOrSvc,article=null){const svc=stackOrSvc.svc||stackOrSvc;const old=globalThis.fetch;globalThis.fetch=async()=>article==null?{ok:false,status:503,headers:{get:()=>null},text:async()=>''}:res('<html><body>'+article.repeat(8)+'</body></html>');try{await Service.prototype.runResearchPass.call(svc)}finally{globalThis.fetch=old}}
async function flushDigest(svc){await Service.prototype.flushDigest.call(svc)}
function geometry(h){return[{text:h,bbox:{x0:0,y0:8,x1:620,y1:42},meanWordConf:94,wordCount:7}]}
function forceDue(store){store.db.prepare('UPDATE research_tasks SET next_attempt_at = ?').run(new Date(0).toISOString())}

test('schema migration is idempotent and exposes durable research/digest primitives',()=>{
 const db=dbPath('migration');try{fs.unlinkSync(db)}catch{}
 const a=new Store(db);const id=insertEvent(a,'Stocks plunge as inflation fears rattle markets');a.close();
 const b=new Store(db);const ev=b.getEvent(id);
 assert.ok(ev.digestRevision>0);assert.equal(typeof b.upsertResearchTask,'function');assert.equal(typeof b.digestEventsAfterRevision,'function');
 const cols=b.db.prepare('PRAGMA table_info(research_tasks)').all().map(r=>r.name);
 for(const c of ['event_id','lane','tier','attempts','next_attempt_at','expires_at','terminal','terminal_reason','last_reason','checked_headline','evidence_version'])assert.ok(cols.includes(c),c);
 b.close();
});

test('first unavailable research retries after delayed corroboration and queues exactly one fresh alert',async()=>{
 const a=stack('late-verified');const h='Stocks plunge as inflation fears rattle markets';const now=new Date().toISOString();
 const ing=await a.pipeline.ingest(0,'bbc-news',h,94,false,now,geometry(h));assert.equal(ing.disposition,'new-event');assert.equal(a.pipeline.pendingResearch.length,1);
 writeCache('Government announces unrelated flood relief');await runResearch(a,null);
 let task=a.store.researchTask(ing.eventId);assert.equal(task.attempts,1);assert.equal(task.terminal,0);assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0);
 assert.equal(a.pipeline.pendingResearch.length,0,'unverified typed move is dropped without alerting once research completes');assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0);
 writeCache(h);forceDue(a.store);await runResearch(a,'Stocks plunged in afternoon trading as inflation fears rattled markets. ');
 task=a.store.researchTask(ing.eventId);assert.equal(task.attempts,2);assert.equal(task.terminal,1);assert.equal(task.terminal_reason,'verified');
 const items=a.store.pendingOutbox(new Date().toISOString());assert.equal(items.length,1,'late verification produces the first alert');assert.match(items[0].payload.content,/equities ↓ reported/);
 await runResearch(a,'Stocks plunged in afternoon trading as inflation fears rattled markets. ');assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,1,'restart-safe durable identity/outbox prevents duplicate');assert.equal(a.store.researchTask(ing.eventId).attempts,2,'verified task is not refetched');
 assert.ok((a.svc.researchPipelineCounts.attempted||0)>=2);assert.ok((a.svc.researchPipelineCounts.retry||0)>=1);assert.ok((a.svc.researchPipelineCounts.outbox||0)>=1);
 a.store.close();
});

test('terminal contradictory evidence is differentiated and not retried as a transient failure',async()=>{
 const a=stack('terminal-contradiction');const h='Stocks plunge as inflation fears rattle markets';const now=new Date().toISOString();
 const id=insertEvent(a.store,h,'high',now);writeCache(h);
 await runResearch(a,'Stocks rose in afternoon trading as inflation fears rattled markets. ');
 let task=a.store.researchTask(id);assert.equal(task.terminal,1);assert.equal(task.terminal_reason,'contradictory');
 forceDue(a.store);writeCache(h);await runResearch(a,'Stocks plunged in afternoon trading as inflation fears rattled markets. ');
 assert.equal(a.store.researchTask(id).attempts,1,'terminal contradiction does not fetch again');assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0);
 assert.ok((a.svc.researchPipelineCounts.rejected||0)>=1);a.store.close();
});

test('fair backlog scheduling reserves capacity for typed medium events under high/critical load',async()=>{
 const a=stack('fairness');const now=new Date().toISOString();
 const high=[];for(let i=0;i<4;i++)high.push(insertEvent(a.store,'Government announces emergency measure '+i,'high',now));
 const medium=[];for(let i=0;i<2;i++)medium.push(insertEvent(a.store,'Stocks plunge as inflation fears rattle markets '+i,'medium',now));
 writeCache('No corroborating market article exists');await runResearch(a,null);
 const rows=high.concat(medium).map(id=>a.store.researchTask(id));assert.equal(rows.filter(r=>r&&r.attempts>0).length,2,'bounded two attempts per pass');
 assert.equal(rows.slice(0,4).filter(r=>r?.attempts>0).length,1,'one high/critical slot');assert.equal(rows.slice(4).filter(r=>r?.attempts>0).length,1,'one typed-medium slot');
 assert.ok((a.svc.researchPipelineCounts.deferred||0)>=1);a.store.close();
});

test('digest revision scanning survives more than fifty mixed-tier rows and same-time boundaries',async()=>{
 const a=stack('digest-scan');const same='2026-12-12T05:30:00.000Z';
 const m1=insertEvent(a.store,'Stocks plunge as inflation fears rattle markets alpha','medium',same,exactMarketMeta('Stocks plunge as inflation fears rattle markets alpha','medium',same));
 for(let i=0;i<60;i++)insertEvent(a.store,'High priority unrelated event '+i,'high',same);
 const m2=insertEvent(a.store,'Stocks plunge as inflation fears rattle markets beta','medium',same,exactMarketMeta('Stocks plunge as inflation fears rattle markets beta','medium',same));
 await flushDigest(a.svc);const items=a.store.pendingOutbox(new Date().toISOString());assert.equal(items.length,1);assert.match(items[0].payload.content,/alpha/);assert.match(items[0].payload.content,/beta/,'same timestamp does not hide the later row');
 assert.ok(Number(a.store.kvGet('digestCursorRevision'))>=a.store.getEvent(m2).digestRevision);a.store.close();
});

test('digest checkpoint and delivery are atomic across enqueue failure and restart-safe duplicates',async()=>{
 const a=stack('digest-atomic');const h='Stocks plunge as inflation fears rattle markets atomic';const at=new Date().toISOString();insertEvent(a.store,h,'medium',at,exactMarketMeta(h,'medium',at));
 const original=a.store.insertOutboxWithIdentityAndKv;a.store.insertOutboxWithIdentityAndKv=()=>{throw new Error('injected enqueue failure')};
 await flushDigest(a.svc);assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0);
 assert.equal(a.store.db.prepare("SELECT status FROM digest_items WHERE event_id = 1").get()?.status,'pending','failed enqueue leaves the durable digest item pending');
 assert.equal(a.store.db.prepare("SELECT COUNT(*) n FROM identity_deliveries WHERE kind='digest'").get().n,0,'failed enqueue records no identity delivery');
 a.store.insertOutboxWithIdentityAndKv=original;await flushDigest(a.svc);assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,1);assert.equal(a.store.db.prepare("SELECT status FROM digest_items WHERE event_id = 1").get()?.status,'queued','successful enqueue atomically marks the digest item queued');const cursor=a.store.kvGet('digestCursorRevision');assert.ok(cursor);
 const db=a.db;a.store.close();const reopened=new Store(db);const outbox2=new Outbox(a.cfg,reopened,{hasWebhook:()=>false});const b={cfg:a.cfg,store:reopened,outbox:outbox2,log:()=>{}};
 reopened.kvSet('digestCursorRevision','0');await flushDigest(b);assert.equal(reopened.pendingOutbox(new Date().toISOString()).length,1,'durable identity suppresses duplicate digest after restart');reopened.close();
});

test('fresh install digest cursor does not flood old historical medium rows',async()=>{
 const a=stack('digest-history');const old=new Date(Date.now()-2*86400000).toISOString();insertEvent(a.store,'Stocks plunge as inflation fears rattle markets old','medium',old,exactMarketMeta('Stocks plunge as inflation fears rattle markets old','medium',old));
 await flushDigest(a.svc);assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0);a.store.close();
});
