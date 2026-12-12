import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'research-cov-'));
const {researchEventVerification}=await import('../src/research.mjs');
const {compactMarketMap}=await import('../src/explain.mjs');
const {parseMarketMoveHeadline,parseIssuerPolicyHeadline,marketMoveClaimSupport,issuerPolicyClaimSupport}=await import('../src/market-evidence.mjs');
const {buildEventIdentity,identitiesCompatible}=await import('../src/event-identity.mjs');
function res(body){const b=Buffer.from(body);return{ok:true,status:200,body:{getReader(){let d=false;return{async read(){if(d)return{done:true};d=true;return{done:false,value:new Uint8Array(b)}},async cancel(){}}}}}};
function cache(title){return{version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC News Business',ok:true,successAt:new Date().toISOString(),items:[{source:'bbc-business',title,publishedAt:new Date().toISOString(),url:'https://www.bbc.co.uk/news/articles/'+encodeURIComponent(title).slice(0,80)}]}]}}
async function verify(h,a){return researchEventVerification(h,cache(h+' '+a.length),async()=>res('<html><body>'+a.repeat(5)+'</body></html>'),{createdAt:new Date().toISOString()})}
function mm(h,r){return compactMarketMap({canonicalHeadline:h,taxonomy:['corporate-banks'],scoreMeta:{cleanHeadline:true,research:r},createdAt:new Date().toISOString(),sources:['x'],confirmationCount:1})}
const BLOCKER_NOW='2026-12-11T07:00:00Z';
function blockerCache(title,slug){
 return{version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC News Business',ok:true,successAt:'2026-12-11T07:04:00Z',items:[{source:'bbc-business',title,publishedAt:BLOCKER_NOW,url:'https://www.bbc.co.uk/news/articles/blocker-'+slug}]}]};
}
async function verifyBlocker(h,article,slug){
 const oldNow=Date.now;Date.now=()=>Date.parse('2026-12-11T07:05:00Z');
 try{return await researchEventVerification(h,blockerCache(h,slug),async()=>res('<html><body>'+article.repeat(10)+'</body></html>'),{createdAt:BLOCKER_NOW,lastSeenAt:BLOCKER_NOW})}
 finally{Date.now=oldNow}
}
test('independent parser blockers reject negated forecast historical unrelated-cause and denial evidence',async()=>{
 assert.notEqual(marketMoveClaimSupport('Gold falls','Gold did not fall. Gold falls were expected yesterday.',BLOCKER_NOW,BLOCKER_NOW).supportedActual,true,'direct helper: negation/expectation is not an actual gold fall');
 assert.notEqual(marketMoveClaimSupport('Stocks plunge, bonds rally','Stocks were expected to plunge. Bonds could rally tomorrow.',BLOCKER_NOW,BLOCKER_NOW).supportedActual,true,'direct helper: expected/future moves are not actual moves');
 assert.notEqual(marketMoveClaimSupport('Oil falls as demand weakens','Oil falls. Demand for computer chips weakens.',BLOCKER_NOW,BLOCKER_NOW).reasonCorroborated,true,'direct helper: unrelated demand clause is not cause corroboration');
 assert.notEqual(marketMoveClaimSupport('Gold falls','Gold fell last year.',BLOCKER_NOW,BLOCKER_NOW).supportedActual,true,'direct helper: historical move is not the current occurrence');
 assert.notEqual(issuerPolicyClaimSupport('Nvidia adopts ownership model','Nvidia denies adoption of ownership model.').supportedActual,true,'direct helper: denial is not adoption');

 let r=await verifyBlocker('Gold falls','Gold did not fall. Gold falls were expected yesterday.','negated-gold');
 assert.equal(r.status,'claim-mismatch');assert.notEqual(r.claimSupport?.marketMove?.supportedActual,true,'research: negation/expectation is not an actual gold fall');
 r=await verifyBlocker('Stocks plunge, bonds rally','Stocks were expected to plunge. Bonds could rally tomorrow.','future-multi');
 assert.equal(r.status,'claim-mismatch');assert.notEqual(r.claimSupport?.marketMove?.supportedActual,true,'research: expected/future moves are not actual moves');
 r=await verifyBlocker('Oil falls as demand weakens','Oil falls in afternoon trading. Demand for computer chips weakens.','unbound-demand-cause');
 assert.equal(r.status,'corroborated-by-broadcaster');assert.equal(r.claimSupport?.marketMove?.supportedActual,true,'research: oil move itself may be corroborated');assert.notEqual(r.claimSupport?.marketMove?.reasonCorroborated,true,'research: unrelated demand clause is not cause corroboration');
 r=await verifyBlocker('Gold falls','Gold fell last year.','historical-gold');
 assert.equal(r.status,'claim-mismatch');assert.notEqual(r.claimSupport?.marketMove?.supportedActual,true,'research: historical move is not the current occurrence');
 r=await verifyBlocker('Nvidia adopts ownership model','Nvidia denies adoption of ownership model.','issuer-denial');
 assert.equal(r.status,'claim-mismatch');assert.notEqual(r.claimSupport?.issuerPolicy?.supportedActual,true,'research: denial is not adoption');
});

test('multi-asset market reaction binds distinct directions and reports no forecast',async()=>{
 const h='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';const r=await verify(h,'Stocks plunged and bonds rallied as AI concerns mounted in afternoon trading.');
 assert.equal(r.status,'corroborated-by-broadcaster');assert.equal(r.claimSupport.marketMove.supportedActual,true);
 const x=mm(h,r);assert.equal(x.established,true);assert.equal(x.exposures[0].direction,'reported lower');assert.equal(x.exposures[1].direction,'reported higher');assert.match(x.causal,/not a forecast/);
});
test('opposite contradictory missing asset and unrelated articles fail closed',async()=>{
 const h='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 for(const a of ['Stocks rose and bonds rallied as AI concerns mounted.','Stocks plunged while bonds fell in volatile trading.','Stocks plunged in afternoon trading.','Oil supplies rose after a government announcement.']){
  const r=await verify(h,a);const x=mm(h,r);assert.equal(x.established,false,a);assert.notEqual(r.status,'corroborated-by-broadcaster');
 }
});
test('actual corroborated issuer ownership policy is explicit but direction remains honestly unknown',async()=>{
 const h='NVIDIA implements ownership model for exported computers';
 const r=await verify(h,'NVIDIA implements ownership model for exported computers under the new control arrangement.');
 assert.equal(r.status,'corroborated-by-broadcaster');assert.equal(r.claimSupport.issuerPolicy.supportedActual,true);
 const x=compactMarketMap({canonicalHeadline:h,taxonomy:['tech'],scoreMeta:{cleanHeadline:true,research:r},createdAt:new Date().toISOString(),sources:['x'],confirmationCount:1});
 assert.equal(x.established,true);assert.equal(x.exposures[0].direction,'unknown');assert.match(x.causal,/uncertain/);
});

test('actual corroborated sector policy maps only bounded economic exposure',async()=>{
 const h='Japan government raises security-related spending to 3 percent of GDP';
 const r=await verify(h,'Japan government raises security-related spending to 3 percent of GDP in an enacted budget measure.');
 assert.equal(r.status,'corroborated-by-broadcaster');assert.equal(r.claimSupport.issuerPolicy.supportedActual,true);
 const x=compactMarketMap({canonicalHeadline:h,taxonomy:['geopolitical-sanctions'],scoreMeta:{cleanHeadline:true,research:r},createdAt:new Date().toISOString(),sources:['x'],confirmationCount:1});
 assert.equal(x.established,true);assert.match(x.exposures[0].instrument,/security\/defense suppliers/);assert.equal(x.exposures[0].direction,'potentially bullish');
});

test('truncated mixed market fragments and future policy examples suppress',async()=>{
 for(const h of [
 'Gold heads for weekly drop, oil falls on Netanyahu ouster, sterfing at one-yea',
 "A Nvidia's proposed ownership model aims to prevent unauthorised resale CNa 1g hacked Amazon accounts Three months after devastating flood, IMF approves US$10",
 'The Opening Trade NVIDIA TO RETAIN OWNERSHIP OF EXPORTED COMPUTERS',
 "LD Report: Government will raise security-related spending ODAY to 3% of Japan's fiscal 2026 GDP by fiscal 2031"
 ]){const x=compactMarketMap({canonicalHeadline:h,taxonomy:['corporate-banks'],scoreMeta:{cleanHeadline:true},createdAt:new Date().toISOString()});assert.equal(x.established,false,h)}
 assert.equal(parseIssuerPolicyHeadline('Government will raise security-related spending to 3% of Japan GDP by fiscal 2031').future,true);
});
test('market move identity separates asset direction sets and duplicate wording groups',()=>{
 const ev=(h,at='2026-12-11T07:00:00Z')=>buildEventIdentity({canonicalHeadline:h,taxonomy:['corporate-banks'],createdAt:at});
 assert.equal(identitiesCompatible(ev('STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT'),ev('Bonds rally, stocks plunge as AI concerns mount','2026-12-11T08:00:00Z')),true);
 assert.equal(identitiesCompatible(ev('STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT'),ev('STOCKS RALLY, BONDS PLUNGE AS AI CONCERNS MOUNT','2026-12-11T08:00:00Z')),false);
});

async function pipelineStack(label){
 const {Pipeline}=await import('../src/pipeline.mjs');const {Store}=await import('../src/store.mjs');const {Outbox}=await import('../src/outbox.mjs');const {Service}=await import('../src/service.mjs');const {DEFAULT_CONFIG}=await import('../src/config.mjs');
 const root=process.env.INTEL_DATA_ROOT;const cfg=structuredClone(DEFAULT_CONFIG);cfg.publicSources={enabled:true};cfg.research={pendingDeadlineMs:3000};cfg.discord.dryRunSpoolDir=path.join(root,'market-spool-'+label);
 const db=path.join(root,'market-pipeline-'+label+'.sqlite');try{fs.unlinkSync(db)}catch{}
 const store=new Store(db);const outbox=new Outbox(cfg,store,{hasWebhook:()=>false});const pipeline=new Pipeline(cfg,store,null,outbox);const svc={pipeline,store,outbox,_researchRunning:false,log:()=>{},researchCoverage:{}};
 return {cfg,store,outbox,pipeline,svc,db,Service};
}
function geometry(h){return[{text:h,bbox:{x0:0,y0:8,x1:620,y1:42},meanWordConf:92,wordCount:7}]}
async function runWithArticle(svc,root,title,article){
 fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify(cache(title)));
 const oldFetch=globalThis.fetch;globalThis.fetch=async()=>res('<html><body>'+article.repeat(5)+'</body></html>');
 try{await svc.Service.prototype.runResearchPass.call(svc)}finally{globalThis.fetch=oldFetch}
}

test('full pipeline corroborates multi-asset reaction before alert, deduplicates cross-source wording, and summaries revalidate',async()=>{
 const root=process.env.INTEL_DATA_ROOT;const a=await pipelineStack('positive');
 const h='fr STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 const clean='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 const ing=await a.pipeline.ingest(0,'france-24',h,95,false,new Date().toISOString(),geometry(h));
 assert.equal(ing.disposition,'new-event');const created=a.store.getEvent(ing.eventId);
 assert.equal(created.canonicalHeadline,clean,'leading fr overlay removed');assert.equal(created.tier,'high');
 assert.equal(a.pipeline.pendingResearch.length,1,'typed market reaction waits for corroboration');
 assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0,'no unverified market alert');
 // Entity/asset-aware retrieval: a synonym feed title may match, but typed article evidence still decides truth.
 await runWithArticle(Object.assign(a.svc,{Service:a.Service}),root,'Global shares fall as AI worries hit markets','Stocks plunged and bonds rallied as AI concerns mounted in afternoon trading.');
 const items=a.store.pendingOutbox(new Date().toISOString());
 assert.equal(items.length,1,'verified first alert queued');
 const content=items[0].payload.content;assert.equal(content.split('\n').length,4);assert.ok(content.length<=450);
 assert.match(content,/equities ↓ reported/);assert.match(content,/bonds ↑ reported/);assert.match(content,/not a forecast/);
 assert.equal(a.svc.researchCoverage['market-move']?.matched,1);
 // A cross-source rewording of the same reported move must not create a second alert.
 const ing2=await a.pipeline.ingest(1,'bbc-news','Bonds rally and equities plunge as AI concerns mount',95,false,new Date().toISOString(),geometry('Bonds rally and equities plunge as AI concerns mount'));
 assert.equal(ing2.eventId,ing.eventId,'same typed market occurrence merged/deduplicated');
 assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,1,'no duplicate alert');
 const fresh=a.store.getEvent(ing.eventId);const briefing=a.outbox.composeBriefing([fresh],'test window');assert.match(briefing,/equities/);assert.match(briefing,/reported/);
 const identity=fresh.eventIdentity;a.store.close();
 const reopened=new (await import('../src/store.mjs')).Store(a.db);const prior=reopened.compatibleIdentityDelivery(identity,['alert','digest','briefing'],new Date(Date.now()-45*86400000).toISOString());
 assert.ok(prior,'market-impact delivery identity survives restart');reopened.close();
});

test('full pipeline opposite market evidence is transparently rejected and never alerted',async()=>{
 const root=process.env.INTEL_DATA_ROOT;const a=await pipelineStack('negative');
 const h='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 const ing=await a.pipeline.ingest(0,'sky-news',h,95,false,new Date().toISOString(),geometry(h));
 assert.equal(a.pipeline.pendingResearch.length,1);
 await runWithArticle(Object.assign(a.svc,{Service:a.Service}),root,'Global shares fall as AI worries hit markets negative probe','Stocks rose and bonds fell as AI concerns mounted in afternoon trading.');
 assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0,'opposite evidence suppresses alert');
 const research=a.store.getEvent(ing.eventId).scoreMeta.research;assert.equal(research.status,'claim-mismatch');assert.equal(research.failureReason,'contradictory');
 assert.equal(a.svc.researchCoverage['market-move']?.contradictory,1);
 a.store.close();
});

test('medium reported move is researched for later digest without individual medium alert',async()=>{
 const root=process.env.INTEL_DATA_ROOT;const a=await pipelineStack('medium');
 const now=new Date().toISOString();const h='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 const id=a.store.insertEvent({createdAt:now,updatedAt:now,canonicalHeadline:h,taxonomy:['tech'],entities:[],regions:[],sources:['sky-news'],confirmationCount:1,urgency:.7,confidence:.6,relevance:.5,tier:'medium',scoreMeta:{cleanHeadline:true},status:'active',novelty:1,correctionOf:null,llmStatus:'disabled',materialChanges:'[]',lastSeenAt:now});
 await runWithArticle(Object.assign(a.svc,{Service:a.Service}),root,'Global shares fall as AI worries hit markets medium probe','Stocks plunged and bonds rallied as AI concerns mounted in afternoon trading.');
 const ev=a.store.getEvent(id);assert.equal(ev.scoreMeta.research.claimSupport.marketMove.supportedActual,true);
 assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,0,'medium event is not individually alerted');
 const digest=a.outbox.composeDigest([ev]);assert.match(digest,/equities/);assert.match(digest,/reported/);
 a.store.close();
});

test('persisted mixed legacy rows cannot create market directions in digest or briefing',async()=>{
 const a=await pipelineStack('legacy');const now=new Date().toISOString();
 const rows=[
 'Gold heads for weekly drop, oil falls on Netanyahu ouster, sterfing at one-yea',
 "A Nvidia's proposed ownership model aims to prevent unauthorised resale CNa 1g hacked Amazon accounts Three months after devastating flood, IMF approves US$10"
 ].map((h,i)=>({id:i+1,createdAt:now,updatedAt:now,canonicalHeadline:h,taxonomy:['corporate-banks'],entities:[],regions:[],sources:['legacy'],confirmationCount:1,urgency:.8,confidence:.7,relevance:.7,tier:'high',scoreMeta:{cleanHeadline:true},status:'active',novelty:1,correctionOf:null,llmStatus:'disabled',materialChanges:'[]',lastSeenAt:now}));
 const digest=a.outbox.composeDigest(rows);const briefing=a.outbox.composeBriefing(rows,'overnight');
 for(const x of [digest,briefing]){assert.match(x,/No qualifying events/);assert.doesNotMatch(x,/potentially bullish|potentially bearish/);}
 a.store.close();
});

test('research match diagnostics distinguish stale evidence, ambiguity and missing corroboration',async()=>{
 const {matchEventToFeedItemDetailed}=await import('../src/research.mjs');
 const h='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 const item={title:'Global shares fall as AI worries hit markets',publishedAt:new Date(Date.now()-2*86400000).toISOString(),url:'https://www.bbc.co.uk/news/stale'};
 const stale={version:1,sources:[{id:'bbc-business',ok:true,successAt:new Date().toISOString(),items:[item]}]};
 assert.equal(matchEventToFeedItemDetailed(h,stale).reason,'missing-current-date');
 const freshItem={...item,title:'Stocks plunge and bonds rally as AI concerns mount',publishedAt:new Date().toISOString()};
 const reordered={version:1,sources:[{id:'bbc-business',ok:true,successAt:new Date().toISOString(),items:[freshItem,{...freshItem,title:'Bonds rally and stocks plunge as AI concerns mount',url:'https://www.bbc.co.uk/news/reorder'}]}]};
 assert.equal(matchEventToFeedItemDetailed(h,reordered).reason,'matched','same cross-source wording is not ambiguity');
 const ambiguous={version:1,sources:[{id:'bbc-business',ok:true,successAt:new Date().toISOString(),items:[{...freshItem,title:'Global shares fall as AI worries hit markets'},{...freshItem,title:'European shares fall as AI worries hit markets',url:'https://www.bbc.co.uk/news/other'}]}]};
 assert.equal(matchEventToFeedItemDetailed(h,ambiguous).reason,'ambiguity');
 const unrelated={version:1,sources:[{id:'bbc-business',ok:true,successAt:new Date().toISOString(),items:[{...freshItem,title:'Government announces flood relief funding'}]}]};
 assert.equal(matchEventToFeedItemDetailed(h,unrelated).reason,'no-corroboration');
});

test('research coverage counts duplicate reprocessing once without another alert',async()=>{
 const root=process.env.INTEL_DATA_ROOT;const a=await pipelineStack('duplicate-count');
 const h='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 const ing=await a.pipeline.ingest(0,'sky-news',h,95,false,new Date().toISOString(),geometry(h));
 await runWithArticle(Object.assign(a.svc,{Service:a.Service}),root,'Global shares fall as AI worries hit markets duplicate probe','Stocks plunged and bonds rallied as AI concerns mounted in afternoon trading.');
 assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,1);
 a.pipeline.pendingResearch.push({eventId:ing.eventId,kind:'alert',headline:h,enqueuedAt:Date.now(),deadlineAt:Date.now()+10000});
 fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify({version:1,sources:[]}));
 await a.Service.prototype.runResearchPass.call(a.svc);
 assert.equal(a.svc.researchCoverage['market-move']?.duplicate,1);
 assert.equal(a.store.pendingOutbox(new Date().toISOString()).length,1);
 a.store.close();
});

test('stale recycled market headline is rejected before article verification',async()=>{
 const h='STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';
 const c=cache(h+' stale date probe');c.sources[0].items[0].publishedAt=new Date(Date.now()-2*86400000).toISOString();
 const r=await researchEventVerification(h,c,async()=>{throw new Error('must not fetch stale item')},{createdAt:new Date().toISOString()});
 assert.equal(r.status,'unmatched');assert.equal(r.failureReason,'missing-current-date');
});

test('forecast and actual market move identities are distinct material states',()=>{
 const ev=(h)=>buildEventIdentity({canonicalHeadline:h,taxonomy:['corporate-banks'],createdAt:'2026-12-11T07:00:00Z'});
 assert.notEqual(ev('Stocks plunge, bonds rally as AI concerns mount').action,ev('Stocks poised to plunge, bonds poised to rally as AI concerns mount').action);
});
