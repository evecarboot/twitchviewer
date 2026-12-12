import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'notification-coverage-'));
const {compactMarketMap}=await import('../src/explain.mjs');
const {classifyText,urgencyOf}=await import('../src/classify.mjs');
const {researchEventVerification}=await import('../src/research.mjs');
const {Outbox}=await import('../src/outbox.mjs');
const {Store}=await import('../src/store.mjs');
const {DEFAULT_CONFIG}=await import('../src/config.mjs');
const {buildEventIdentity,materialEvidenceVersion}=await import('../src/event-identity.mjs');

function mm(headline,taxonomy,research=null){return compactMarketMap({canonicalHeadline:headline,taxonomy,createdAt:'2026-12-11T15:00:00Z',sources:['test'],confirmationCount:1,scoreMeta:{cleanHeadline:true,research}})}
function event(store,headline,taxonomy,research=null,tier='high'){
 const now='2026-12-11T15:00:00Z';
 const row={createdAt:now,updatedAt:now,canonicalHeadline:headline,taxonomy,entities:[],regions:[],sources:['test'],confirmationCount:1,urgency:.8,confidence:.7,relevance:.9,tier,scoreMeta:{cleanHeadline:true},status:'active',novelty:1,correctionOf:null,llmStatus:'disabled',materialChanges:'[]',lastSeenAt:now};
 if(research?.claimSupport?.marketMove){
  const version=materialEvidenceVersion(buildEventIdentity(row));
  research={...research,checkedHeadline:research.checkedHeadline??headline,evidenceVersion:research.evidenceVersion??version,checkedAt:research.checkedAt??now,source:research.source??'test',url:research.url??'test'};
 }
 row.scoreMeta.research=research;
 const id=store.insertEvent(row);
 return store.getEvent(id);
}
function stack(label){const cfg=structuredClone(DEFAULT_CONFIG);cfg.discord.dryRunSpoolDir=path.join(process.env.INTEL_DATA_ROOT,'spool-'+label);const store=new Store(path.join(process.env.INTEL_DATA_ROOT,label+'.sqlite'));return{cfg,store,outbox:new Outbox(cfg,store,{hasWebhook:()=>false})}}
function res(body){const b=Buffer.from(body);return{ok:true,status:200,body:{getReader(){let d=false;return{async read(){if(d)return{done:true};d=true;return{done:false,value:new Uint8Array(b)}},async cancel(){}}}}}};
const NOW='2026-12-11T15:00:00Z';
function stockCache(publishedAt=NOW,slug='move'){return{version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC News Business',ok:true,successAt:NOW,items:[{source:'bbc-business',title:'Stocks plunge as inflation fears rattle markets',publishedAt,url:'https://www.bbc.co.uk/news/stock-inflation-'+slug}]}]}}
async function verifyStock(article,publishedAt=NOW){
 const slug=Buffer.from(article+publishedAt).toString('hex').slice(0,20);
 const oldNow=Date.now;Date.now=()=>Date.parse('2026-12-11T15:05:00Z');
 try{return await researchEventVerification('Stocks plunge as inflation fears rattle markets',stockCache(publishedAt,slug),async()=>res('<html><body>'+article.repeat(8)+'</body></html>'),{createdAt:NOW,lastSeenAt:NOW})}
 finally{Date.now=oldNow}
}

test('exact owner false positives do not create commodity Gulf or market exposures',()=>{
 const olive=mm('lil Drought threatens to cut olive oil output by 40%',['energy-supply']);
 assert.equal(olive.established,false,'edible olive oil is not crude oil supply evidence');
 assert.equal(olive.exposures.length,0);
 const estimate=mm('Estimate Cut For Global Oil Supply On Iran War EE ROOT',['energy-supply']);
 assert.equal(estimate.established,false,'estimate/projection is not actual lost supply');
 assert.equal(estimate.exposures.length,0);
 const fused=mm("SAUDI COALITION SAYS DOWNED HOUTHI DRONE - : + UNITED STATES « US judge rejects Boston Marathon bomber's bid to overturn death senten = BT",['geopolitical-sanctions']);
 assert.equal(fused.established,false,'fused unrelated court text is not a geographically bound Gulf attack');
 assert.equal(fused.exposures.length,0);
 const legacyResearch={status:'corroborated-by-broadcaster',claimSupport:{actorAction:true}};
 const legacy=mm('STOCKS PLUNGE AS INFLATION, A... FEARS RATTLE MARKETS @',['macro-releases','corporate-banks'],legacyResearch);
 assert.equal(legacy.established,false,'legacy generic actorAction proof cannot establish a typed market move');
 assert.equal(legacy.exposures.length,0);
 for(const h of ['1 Stock AIRLINES SURGE, ENERGY STOCKS SLIDE AS OIL PRICES FALL','CRUDE PLUNGES BELOW $80 ON']){
  const x=mm(h,['corporate-banks']);assert.equal(x.established,false,h);assert.equal(x.exposures.length,0);
 }
 const positiveRefinery=mm('Refinery shuts after fire at major fuel plant',['energy-supply']);
 assert.equal(positiveRefinery.established,true,'verified-style direct refinery shutdown lane remains intact');
 const positiveCrude=mm('Oil production halted after attack hits major oilfield',['energy-supply']);
 assert.equal(positiveCrude.established,true,'actual crude production loss lane remains intact');
});

test('persisted legacy false-positive rows cannot manufacture alert digest or briefing market direction',()=>{
 const a=stack('legacy-false-positive-replay');
 const rows=[
  event(a.store,'lil Drought threatens to cut olive oil output by 40%',['energy-supply']),
  event(a.store,'Estimate Cut For Global Oil Supply On Iran War EE ROOT',['energy-supply']),
  event(a.store,"SAUDI COALITION SAYS DOWNED HOUTHI DRONE - : + UNITED STATES « US judge rejects Boston Marathon bomber's bid to overturn death senten = BT",['geopolitical-sanctions']),
  event(a.store,'STOCKS PLUNGE AS INFLATION, A... FEARS RATTLE MARKETS @',['macro-releases','corporate-banks'],{status:'corroborated-by-broadcaster',claimSupport:{actorAction:true}}),
 ];
 for(const ev of rows){
  const block=a.outbox.compactBlock(ev,true,{asOf:'2026-12-11T15:00:00Z'});
  if(block){
   assert.match(block,/\*\*Assets:\*\* none established/,ev.canonicalHeadline);
   assert.doesNotMatch(block,/reported lower|reported higher|crude oil \(Brent\/WTI\) ↑|refined fuels \(gasoline\/diesel\) ↑/,ev.canonicalHeadline);
  }
 }
 const digest=a.outbox.composeDigestDetailed(rows);assert.equal(digest.identities.length,0,'digest excludes unestablished legacy rows');assert.match(digest.content,/No qualifying events/);
 const briefing=a.outbox.composeBriefingDetailed(rows,'test window');assert.equal(briefing.identities.length,0,'briefing excludes unestablished legacy rows');assert.match(briefing.content,/No qualifying events/);
 a.store.close();
});

test('typed single-asset stock inflation reaction requires current corroborated actual evidence',async()=>{
 const h='Stocks plunge as inflation fears rattle markets';
 const good=await verifyStock('Stocks plunged in afternoon trading as inflation fears rattled markets.');
 assert.equal(good.status,'corroborated-by-broadcaster');assert.equal(good.claimSupport.marketMove.supportedActual,true);
 const mapped=mm(h,['macro-releases','corporate-banks'],good);
 assert.equal(mapped.established,true);assert.equal(mapped.exposures.length,1);assert.equal(mapped.exposures[0].instrument,'equities');assert.equal(mapped.exposures[0].direction,'reported lower');assert.match(mapped.causal,/not a forecast/);
 const a=stack('single-asset-stock-route');const ev=event(a.store,h,['macro-releases','corporate-banks'],good);
 const block=a.outbox.compactBlock(ev,true,{asOf:NOW});assert.ok(block);assert.equal(block.split('\n').length,4);assert.ok(block.length<=450);assert.match(block,/equities ↓ reported/);assert.match(block,/reported intraday/);a.store.close();
 const forecast=await verifyStock('Stocks were expected to plunge as inflation fears could rattle markets tomorrow.');assert.equal(forecast.status,'claim-mismatch');assert.equal(mm(h,['macro-releases','corporate-banks'],forecast).established,false);
 const wrongAsset=await verifyStock('Stocks were little changed while bonds rallied in afternoon trading as inflation fears rattled markets.');assert.equal(wrongAsset.status,'claim-mismatch');assert.equal(mm(h,['macro-releases','corporate-banks'],wrongAsset).established,false);
 const stale=await verifyStock('Stocks plunged in afternoon trading as inflation fears rattled markets.','2026-12-10T15:00:00Z');assert.equal(stale.status,'claim-mismatch');assert.equal(stale.failureReason,'missing-current-date');assert.equal(mm(h,['macro-releases','corporate-banks'],stale).established,false);
});

test('Gulf interception no-damage gates remain closed while bound projectile risk stays bounded',()=>{
 for(const h of ['Houthi drone intercepted over Riyadh with no damage','Saudi coalition says downed Houthi drone without damage']){
  const x=mm(h,['geopolitical-sanctions']);assert.equal(x.established,false,h);assert.equal(x.exposures.length,0);
 }
 const positive=mm('Houthi projectile fired toward Riyadh',['geopolitical-sanctions']);assert.equal(positive.established,true);assert.match(positive.exposures[0].why,/no actual supply loss/);
});

test('nuclear words alone do not create critical severity without attack or disaster evidence',()=>{
 for(const h of ['Japan not liable for accidents in US nuclear project it finances, trade minister says','Former U.S. Diplomat and Iran Nuclear Negotiator 5']){
  const c=classifyText(h),u=urgencyOf(h,c);assert.notEqual(u.level,'critical',h);
 }
 const c=classifyText('Nuclear attack launched');assert.equal(urgencyOf('Nuclear attack launched',c).level,'critical','actual nuclear attack evidence remains critical');
});

test('mock-feed pipeline route verifies single-asset move before first alert without duplicates',async()=>{
 const {Pipeline}=await import('../src/pipeline.mjs');const {Service}=await import('../src/service.mjs');
 const root=process.env.INTEL_DATA_ROOT;const cfg=structuredClone(DEFAULT_CONFIG);cfg.publicSources={enabled:true};cfg.research={pendingDeadlineMs:3000};cfg.discord.dryRunSpoolDir=path.join(root,'single-spool-pipeline');
 const db=path.join(root,'single-pipeline.sqlite');try{fs.unlinkSync(db)}catch{}
 const store=new Store(db);const outbox=new Outbox(cfg,store,{hasWebhook:()=>false});const pipeline=new Pipeline(cfg,store,null,outbox);const svc={pipeline,store,outbox,_researchRunning:false,log:()=>{},researchCoverage:{}};
 const observed=new Date().toISOString();const h='Stocks plunge as inflation fears rattle markets';
 const geom=[{text:h,bbox:{x0:0,y0:8,x1:620,y1:42},meanWordConf:94,wordCount:7}];
 const ing=await pipeline.ingest(0,'bbc-news',h,94,false,observed,geom);
 assert.equal(ing.disposition,'new-event');assert.equal(pipeline.pendingResearch.length,1,'clean typed move waits for research');assert.equal(store.pendingOutbox(new Date().toISOString()).length,0);
 const slug='pipeline-'+Math.random().toString(36).slice(2);const cache={version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC News Business',ok:true,successAt:observed,items:[{source:'bbc-business',title:'Stocks plunge as inflation fears rattle markets',publishedAt:observed,url:'https://www.bbc.co.uk/news/stock-inflation-'+slug}]}]};
 fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify(cache));
 const oldFetch=globalThis.fetch;globalThis.fetch=async()=>res('<html><body>'+('Stocks plunged in afternoon trading as inflation fears rattled markets. '.repeat(8))+'</body></html>');
 try{await Service.prototype.runResearchPass.call(svc)}finally{globalThis.fetch=oldFetch}
 const items=store.pendingOutbox(new Date().toISOString());assert.equal(items.length,1,'verified first alert reaches actual outbox route');
 const content=items[0].payload.content;assert.equal(content.split('\n').length,4);assert.ok(content.length<=450);assert.match(content,/equities ↓ reported/);assert.match(content,/reported intraday/);assert.match(content,/not a forecast/);
 const ev=store.getEvent(ing.eventId);assert.equal(ev.scoreMeta.research.claimSupport.marketMove.supportedActual,true);
 const again=await pipeline.ingest(1,'sky-news','Stocks plunge as inflation fears rattle markets',94,false,new Date().toISOString(),geom);
 assert.equal(again.eventId,ing.eventId,'same occurrence is not a new event');assert.equal(store.pendingOutbox(new Date().toISOString()).length,1,'no duplicate alert');
 store.close();
});
