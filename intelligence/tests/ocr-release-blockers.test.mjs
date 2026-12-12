import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'ocr-rel-'));
const {extractHeadlineCandidates}=await import('../src/headline.mjs');
const {Store}=await import('../src/store.mjs');
const {Pipeline}=await import('../src/pipeline.mjs');
const {Outbox}=await import('../src/outbox.mjs');
const {DEFAULT_CONFIG}=await import('../src/config.mjs');
const l=(text,x0,y0,x1,y1)=>({text,bbox:{x0,y0,x1,y1},meanWordConf:94,confidence:94,wordCount:text.split(/\s+/).length});
const ex=(lines)=>extractHeadlineCandidates({lines,channel:'sky-news',cropHeight:135,cropWidth:956});
const texts=(lines)=>(ex(lines).candidates||[]).map(c=>c.text);
test('coherent affirmative financial sentences are not rejected as bare panels',()=>{
 for(const h of ['Crude oil falls below $80 a barrel','GBP/USD falls after UK inflation data','FTSE 100 falls as bank shares slide','Oil prices fall 5% as demand weakens','EUR/USD rises after stronger eurozone inflation data'])
  assert.deepEqual(texts([l(h,10,18,700,52)]),[h],h);
});
test('bare numeric quote grids currency conversions and clock panels remain rejected',()=>{
 for(const h of ['AAPL 190.00 +1.90 MSFT 410.20 -0.4%','EUR/USD 1.0932 GBP/USD 1.2721','LONDON 14:30 £1=€1.20 FTSE 7,821.44 +0.4%','14:30 £1=€120'])
  assert.equal(texts([l(h,10,18,850,52)]).length,0,h);
});
test('coherent narrative fused with independent clock conversion panel remains fused and rejected',()=>{
 assert.equal(texts([l('Crude oil falls below $80 a barrel 14:30 £1=€120',10,18,900,52)]).length,0);
});
test('independently complete unrelated vertical propositions are separate candidates',()=>{
 assert.deepEqual(texts([l('Federal Reserve holds interest rates steady',10,15,680,44),l('Major refinery shutdown halts fuel output',10,48,670,77)]),['Federal Reserve holds interest rates steady','Major refinery shutdown halts fuel output']);
});
test('overlapping conflicting horizontal boxes are not joined',()=>{
 assert.equal(texts([l('Federal Reserve holds interest rates steady',10,15,680,48),l('Major refinery shutdown halts fuel output',550,20,950,52)]).length,0);
});
test('shuffled order and y jitter preserve clear horizontal reading order',()=>{
 assert.deepEqual(texts([l('as demand weakens',500,18,760,48),l('Oil prices fall 5%',10,15,480,47)]),['Oil prices fall 5% as demand weakens']);
});
test('transitive bridges cannot join separate stories',()=>{
 const r=ex([l('Federal Reserve holds interest rates steady',10,15,430,44),l('shared graphic continuation',440,18,620,47),l('Major refinery shutdown halts fuel output',630,20,950,52)]);
 assert.equal((r.candidates||[]).length,0);
});
test('partial invalid boxes fail closed',()=>{
 for(const bad of [{x0:10,y0:15,x1:10,y1:48},{x0:10,y0:15,x1:500,y1:Number.NaN}]) {
  const r=ex([{text:'Federal Reserve holds interest rates steady',bbox:bad,meanWordConf:94,wordCount:6}]);
  assert.equal((r.candidates||[]).length,0);assert.ok((r.rejected||[]).some(x=>x.why==='missing-bbox'));
 }
});
test('genuine title plus continuation remains one exact candidate',()=>{
 assert.deepEqual(texts([l('HOUTHI ATTACK ON SAUDI ARABIA',12,12,480,40),l('Strike on Kingdom Tower in Riyadh injures at least 13 people',12,43,780,72)]),['HOUTHI ATTACK ON SAUDI ARABIA Strike on Kingdom Tower in Riyadh injures at least 13 people']);
});
function make(){const cfg=structuredClone(DEFAULT_CONFIG);cfg.llm.enabled=false;cfg.publicSources={enabled:false};const store=new Store(path.join(process.env.INTEL_DATA_ROOT,Math.random()+'.sqlite'));const outbox=new Outbox(cfg,store,{hasWebhook:()=>false});return{cfg,store,outbox,pipeline:new Pipeline(cfg,store,null,outbox)}}
test('materially different raw ticker fragments create distinct raw observations while exact repeats suppress',async()=>{
 const {pipeline,store}=make();const h='Federal Reserve holds interest rates steady';const g=[l(h,10,15,680,48)];const now=new Date().toISOString();
 const a=await pipeline.ingest(0,'sky-news',h+' EUR/USD 1.0932',94,false,now,g);
 const b=await pipeline.ingest(0,'sky-news',h+' EUR/USD 1.0933',94,false,new Date(Date.now()+1000).toISOString(),g);
 const c=await pipeline.ingest(0,'sky-news',h+' EUR/USD 1.0933',94,false,new Date(Date.now()+2000).toISOString(),g);
 assert.notEqual(b.disposition,'suppressed-repeat');assert.equal(c.disposition,'suppressed-repeat');assert.equal(store.counts().observations,2);store.close();
});
test('ocr candidate migration rehearsal preserves observations and recreates table idempotently',async()=>{
 const db=path.join(process.env.INTEL_DATA_ROOT,'migration-rehearsal.sqlite');try{fs.unlinkSync(db)}catch{}
 let s=new Store(db);const old=new Date().toISOString();const id=s.insertObservation({capturedAt:old,tileIndex:0,channel:'x',ocrText:'raw',cleanedText:'raw',textHash:'h',ocrConfidence:90,pixelUnchanged:false});s.close();
 s=new Store(db);assert.equal(s.recentObservations('x',new Date(0).toISOString()).length,1);s.db.exec('DROP TABLE ocr_candidates');s.close();
 s=new Store(db);assert.equal(s.recentObservations('x',new Date(0).toISOString()).length,1);assert.equal(typeof s.insertOcrCandidate,'function');s.insertOcrCandidate({observationId:id,candidateIndex:0,text:'x candidate text',textHash:'c',status:'processed',createdAt:old});assert.equal(s.counts().ocrCandidates,1);s.close();
});
