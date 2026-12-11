// Bounded weather/exposure milestone: typed same-event structured evidence only.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'weather-exp-'));
const {researchEventVerification}=await import('../src/research.mjs');
const {compactMarketMap}=await import('../src/explain.mjs');
const {buildEventIdentity,identitiesCompatible}=await import('../src/event-identity.mjs');
function res(body){
 const b=Buffer.from(body);
 return {ok:true,status:200,body:{getReader(){
  let done=false;
  return {async read(){
   if(done)return{done:true};
   done=true;return{done:false,value:new Uint8Array(b)};
  },async cancel(){}};
 }}};
}
function cache(title,kind='disaster'){return {version:1,sources:[{id:'gdacs',kind,name:'GDACS',ok:true,successAt:new Date().toISOString(),items:[{source:'gdacs',title,publishedAt:new Date().toISOString(),url:'https://www.gdacs.org/report.aspx?eventid='+encodeURIComponent(title)}]}]}}
async function verify(headline,title,article){return researchEventVerification(headline,cache(title),async()=>res('<html><body>'+article.repeat(5)+'</body></html>'),{createdAt:new Date().toISOString()})}
function mm(headline,research){return compactMarketMap({canonicalHeadline:headline,taxonomy:['weather'],scoreMeta:{cleanHeadline:true,research},createdAt:new Date().toISOString(),sources:['x'],confirmationCount:1})}
test('verified named port closure and reopening are distinct transport outcomes',async()=>{
 const h='Hurricane Adela closes Port of Houston';
 const r=await verify(h,'Hurricane Adela Port Houston closure','Hurricane Adela struck near Houston and the Port of Houston was closed during the storm. Port operations were suspended.');
 assert.equal(r.status,'related-authority-report');assert.equal(r.claimSupport.weather.exposureType,'port-closure');
 const x=mm(h,{status:r.status,claimSupport:r.claimSupport,publishedAt:r.publishedAt});assert.equal(x.established,true);assert.equal(x.exposures[0].instrument,'port operations (economic exposure)');assert.equal(x.exposures[0].direction,'potentially bearish');
 const hr='Hurricane Adela reopens Port of Houston';const rr=await verify(hr,'Hurricane Adela Port Houston reopening','Hurricane Adela reopens Port of Houston after the storm passed. Port operations resumed after inspection.');
 assert.equal(rr.claimSupport.weather.exposureType,'port-reopening');const xm=mm(hr,{status:rr.status,claimSupport:rr.claimSupport,publishedAt:rr.publishedAt});assert.equal(xm.exposures[0].direction,'potentially bullish');
});
test('verified oil interruption, refinery disruption and crop loss map to different assets',async()=>{
 for(const [h,article,type,asset] of [
 ['Hurricane Adela interrupts Gulf Coast oil production','Hurricane Adela interrupts Gulf Coast oil production. Offshore oil production was shut and crude production interrupted.','oil-production-interruption','crude oil'],
 ['Hurricane Adela disrupts Texas refinery operations','Hurricane Adela disrupts Texas refinery operations. A Texas refinery was damaged and shut.','refinery-disruption','refined fuels (gasoline/diesel)'],
 ['Cyclone Bina destroys Madagascar rice crops','Cyclone Bina destroys Madagascar rice crops. Rice crops were destroyed with severe crop losses.','crop-loss','affected crop supply (economic exposure)'],
 ]){const r=await verify(h,h,article);assert.equal(r.claimSupport.weather.exposureType,type);const x=mm(h,{status:r.status,claimSupport:r.claimSupport,publishedAt:r.publishedAt});assert.equal(x.exposures[0].instrument,asset)}
});
test('category alone offshore no-impact contradictory different storm and unrelated alert suppress direction',async()=>{
 for(const [h,title,article] of [
 ['Hurricane Adela category 4','Hurricane Adela category 4','Hurricane Adela is category 4 with strong winds.'],
 ['Hurricane Adela remains offshore no impact','Hurricane Adela offshore','Hurricane Adela remained offshore and operations unaffected with no damage.'],
 ['Hurricane Adela closes Port of Houston','Hurricane Adela Port Houston','Hurricane Adela Port Houston closed and reopened with contradictory reports.'],
 ['Hurricane Adela closes Port of Houston','Hurricane Zed Port Houston','Hurricane Zed caused a different storm impact.'],
 ]){const r=await verify(h,title,article);const x=mm(h,{status:r.status,claimSupport:r.claimSupport||{},publishedAt:r.publishedAt});assert.equal(x.established,false,h+' '+r.status)}
});
test('weather identity deduplicates same named storm across wording but not simultaneous different storms',()=>{
 const ev=(h,at='2026-12-11T05:00:00Z')=>buildEventIdentity({canonicalHeadline:h,taxonomy:['weather'],createdAt:at});
 assert.equal(identitiesCompatible(ev('Hurricane Adela closes Port of Houston'),ev('Port Houston shut as Hurricane Adela hits','2026-12-11T09:00:00Z')),true);
 assert.equal(identitiesCompatible(ev('Hurricane Adela closes Port of Houston'),ev('Typhoon Bina closes port in Japan','2026-12-11T09:00:00Z')),false);
});

// Independent-review exact negative probes: modal future exposure, unrelated
// maintenance, explicit denial and a different facility/cause all fail closed.
test('independent exact weather probes suppress unsupported actual closure',async()=>{
 const cases=[
  ['Hurricane Adela forecast to approach Houston','Hurricane Adela is forecast to approach Houston. Port of Houston could be closed tomorrow.','forecast'],
  ['Hurricane Adela closes Port of Houston','Hurricane Adela is offshore near Houston. Port of Houston closed for scheduled maintenance unrelated to the storm.','unrelated'],
  ['Hurricane Adela closes Port of Houston','Hurricane Adela affected Houston. Port of Houston was not closed.','denied'],
  ['Hurricane Adela closes Port of Houston','Hurricane Adela caused disruption near Houston. Port of Singapore was closed after a fire.','wrongport'],
 ];
 for(const [h,article] of cases){
  const r=await verify(h,h,article);
  const w=r.claimSupport?.weather||{};
  assert.equal(w.supportedActual!==true,true,h);
  assert.equal(w.exposureType,null,h+': no supported exposure type');
  const x=mm(h,{status:r.status,claimSupport:r.claimSupport||{},publishedAt:r.publishedAt});
  assert.equal(x.established,false,h+': market map established');
 }
});

// Impact identity is bound to facility/action/state. Same wording deduplicates;
// different ports or closure/reopening are genuinely separate developments.
test('weather impact identity separates facilities and closure versus reopening',()=>{
 const ev=(h,at='2026-12-11T05:00:00Z')=>buildEventIdentity({canonicalHeadline:h,taxonomy:['weather'],createdAt:at});
 assert.equal(identitiesCompatible(ev('Hurricane Adela closes Port of Houston'),ev('Port Houston shut as Hurricane Adela hits','2026-12-11T09:00:00Z')),true);
 assert.equal(identitiesCompatible(ev('Hurricane Adela closes Port of Houston'),ev('Hurricane Adela closes Port of New Orleans','2026-12-11T09:00:00Z')),false);
 assert.equal(identitiesCompatible(ev('Hurricane Adela closes Port of Houston'),ev('Hurricane Adela reopens Port of Houston','2026-12-11T12:00:00Z')),false);
 assert.equal(identitiesCompatible(ev('Hurricane Adela closes Port of Houston'),ev('Typhoon Bina closes Port of Houston','2026-12-11T09:00:00Z')),false);
});

// Full ingestion -> pending-research -> actual researchEventVerification ->
// outbox -> summary wiring, using a synthetic approved-feed cache and mocked
// article response only. No live network or Discord delivery is touched.
test('full pipeline verifies positive port closure before first alert and summary',async()=>{
 const {Pipeline}=await import('../src/pipeline.mjs');
 const {Store}=await import('../src/store.mjs');
 const {Outbox}=await import('../src/outbox.mjs');
 const {Service}=await import('../src/service.mjs');
 const {DEFAULT_CONFIG}=await import('../src/config.mjs');
 const root=process.env.INTEL_DATA_ROOT;
 const cfg=structuredClone(DEFAULT_CONFIG);cfg.publicSources={enabled:true};cfg.research={pendingDeadlineMs:3000};cfg.discord.dryRunSpoolDir=path.join(root,'weather-spool');
 const db=path.join(root,'weather-pipeline-positive.sqlite');try{fs.unlinkSync(db)}catch{}
 const store=new Store(db);const outbox=new Outbox(cfg,store,{hasWebhook:()=>false});const pipeline=new Pipeline(cfg,store,null,outbox);
 const svc={pipeline,store,outbox,_researchRunning:false,log:()=>{}};
 const h='Hurricane Adela closes Port of Houston';
 const lines=[{text:h,bbox:{x0:0,y0:8,x1:500,y1:42},meanWordConf:92,wordCount:6}];
 const ing=await pipeline.ingest(0,'sky-news',h,95,false,new Date().toISOString(),lines);
 assert.equal(ing.disposition,'new-event');assert.equal(store.getEvent(ing.eventId).tier,'high');
 assert.equal(pipeline.pendingResearch.length,1,'weather impact awaits corroboration');
 assert.equal(store.pendingOutbox(new Date().toISOString()).length,0,'no unverified first alert');
 fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify(cache('Hurricane Adela Port Houston closure')));
 const oldFetch=globalThis.fetch;globalThis.fetch=async()=>res('<html><body>Hurricane Adela struck near Houston and the Port of Houston was closed during the storm. Port operations were suspended.'.repeat(5)+'</body></html>');
 try{await Service.prototype.runResearchPass.call(svc)}finally{globalThis.fetch=oldFetch}
 const items=store.pendingOutbox(new Date().toISOString());
 assert.equal(items.length,1,'verified first alert queued');
 const content=items[0].payload.content;assert.equal(content.split('\n').length,4);assert.ok(content.length<=450);assert.match(content,/port operations/);assert.doesNotMatch(content,/crude oil/);
 const fresh=store.getEvent(ing.eventId);assert.equal(fresh.scoreMeta.research.claimSupport.weather.supportedActual,true);
 const briefing=outbox.composeBriefing([fresh],'test window');assert.match(briefing,/port operations/);
 // Durable identity survives store close/reopen and blocks a duplicate alert.
 const identity=fresh.eventIdentity;store.close();
 const reopened=new Store(db);const prior=reopened.compatibleIdentityDelivery(identity,['alert','digest','briefing'],new Date(Date.now()-45*86400000).toISOString());
 assert.ok(prior,'same impact identity is durable across restart');reopened.close();
});

test('full pipeline negative unrelated maintenance never reaches outbox',async()=>{
 const {Pipeline}=await import('../src/pipeline.mjs');const {Store}=await import('../src/store.mjs');const {Outbox}=await import('../src/outbox.mjs');const {Service}=await import('../src/service.mjs');const {DEFAULT_CONFIG}=await import('../src/config.mjs');
 const root=process.env.INTEL_DATA_ROOT;const cfg=structuredClone(DEFAULT_CONFIG);cfg.publicSources={enabled:true};cfg.research={pendingDeadlineMs:3000};cfg.discord.dryRunSpoolDir=path.join(root,'weather-spool');
 const db=path.join(root,'weather-pipeline-negative.sqlite');try{fs.unlinkSync(db)}catch{}
 const store=new Store(db);const outbox=new Outbox(cfg,store,{hasWebhook:()=>false});const pipeline=new Pipeline(cfg,store,null,outbox);const svc={pipeline,store,outbox,_researchRunning:false,log:()=>{}};
 const h='Hurricane Adela closes Port of Houston';const lines=[{text:h,bbox:{x0:0,y0:8,x1:500,y1:42},meanWordConf:92,wordCount:6}];
 const ing=await pipeline.ingest(0,'sky-news',h,95,false,new Date().toISOString(),lines);assert.equal(pipeline.pendingResearch.length,1);
 fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify(cache('Hurricane Adela closes Port of Houston maintenance report')));
 const oldFetch=globalThis.fetch;globalThis.fetch=async()=>res('<html><body>Hurricane Adela is offshore near Houston. Port of Houston closed for scheduled maintenance unrelated to the storm.'.repeat(5)+'</body></html>');
 try{await Service.prototype.runResearchPass.call(svc)}finally{globalThis.fetch=oldFetch}
 assert.equal(store.pendingOutbox(new Date().toISOString()).length,0,'unsupported causal claim is dropped');
 assert.equal(store.getEvent(ing.eventId).scoreMeta.research.claimSupport.weather.supportedActual,false);
 store.close();
});
