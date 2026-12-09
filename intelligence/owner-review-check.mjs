import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'intel-owner-review-'));
process.env.INTEL_DATA_ROOT=root;
const {compactMarketMap}=await import('./src/explain.mjs');
const {refineHeadlineText}=await import('./src/refine.mjs');
const {Service}=await import('./src/service.mjs');
const {Pipeline}=await import('./src/pipeline.mjs');
const {Store}=await import('./src/store.mjs');
const {Outbox}=await import('./src/outbox.mjs');
const {DEFAULT_CONFIG}=await import('./src/config.mjs');
const {paths}=await import('./src/paths.mjs');
if(paths.root!==root)throw Error('Isolation failure');
let failures=0,checks=0;
const check=(name,ok,detail)=>{checks++;if(!ok)failures++;console.log(JSON.stringify({name,pass:!!ok,detail}))};
for(const [name,headline,expected,tags] of [
 ['issuer disclosure','NVIDIA says identified material weaknesses in internal control','potentially bearish',[]],
 ['guidance increase','Microsoft raises its guidance','potentially bullish',[]],
 ['investigation denial','NVIDIA denies reports of a government investigation','none',[]],
 ['no material weakness','Apple says no material weaknesses were identified in internal controls','none',[]],
 ['fruit not company','Apple growers face lawsuit over pesticide use','none',[]],
 ['third-party legal action','Microsoft reports that supplier faces a lawsuit','none',[]],
 ['future expectation','Tesla may cut its guidance next week','none',[]],
 ['mixed issuer targets','Microsoft beats estimates while Tesla misses expectations','none',[]],
 ['refinery outage','Major refinery shutdown halts fuel output across region','potentially bullish',['energy-supply']]
]){
 const m=compactMarketMap({canonicalHeadline:headline,taxonomy:tags});
 check(name,expected==='none'?!m.established:m.established&&m.exposures[0]?.direction===expected,{headline,established:m.established,exposure:m.exposures.map(x=>[x.instrument,x.direction])});
}
check('separate unrelated ticker fragments',refineHeadlineText('CNA stray military bases \\ 13 injured in Houthi attack on landmark skyscraper in Saudi capital')==='13 injured in Houthi attack on landmark skyscraper in Saudi capital',refineHeadlineText('CNA stray military bases \\ 13 injured in Houthi attack on landmark skyscraper in Saudi capital'));
function stack(){
 const cfg=structuredClone(DEFAULT_CONFIG);cfg.publicSources={enabled:true};cfg.research={pendingDeadlineMs:100};
 const store=new Store(path.join(root,'case-'+checks+'.sqlite'));
 const outbox=new Outbox(cfg,store,{hasWebhook:()=>false});
 const pipeline=new Pipeline(cfg,store,null,outbox);
 const svc={pipeline,store,outbox,_researchRunning:false,log:()=>{}};
 const now=new Date().toISOString();
 const id=store.insertEvent({createdAt:now,updatedAt:now,canonicalHeadline:'Federal Reserve hikes interest rates by 0.25 percent',taxonomy:['central-banks'],entities:['Federal Reserve'],regions:['us'],sources:['sky-news'],confirmationCount:1,urgency:.8,confidence:.7,relevance:.9,tier:'high',scoreMeta:{cleanHeadline:true},status:'active',novelty:1,correctionOf:null,llmStatus:'disabled',materialChanges:'[]',lastSeenAt:now});
 pipeline.enqueueForEvent(store.getEvent(id),'alert');pipeline.pendingResearch[0].deadlineAt=Date.now()-1;
 return {store,pipeline,svc,id};
}
try{
 let a=stack();await Service.prototype.runResearchPass.call(a.svc);
 check('expired research deadline with no cache',a.store.pendingOutbox(new Date().toISOString()).length===1,{pending:a.pipeline.pendingResearch.length,queued:a.store.pendingOutbox(new Date().toISOString()).length});a.store.close();
 fs.writeFileSync(path.join(root,'official-sources.json'),JSON.stringify({version:1,sources:[]}));
 a=stack();a.store.updateEvent(a.id,{canonicalHeadline:'Federal Reserve policy discussion ongoing with no decision',taxonomy:['central-banks']});await Service.prototype.runResearchPass.call(a.svc);
 check('changed headline loses actionable link before delivery',a.store.pendingOutbox(new Date().toISOString()).length===0,{queued:a.store.pendingOutbox(new Date().toISOString()).length});a.store.close();
 a=stack();const ev=a.store.getEvent(a.id);a.pipeline.enqueueForEvent({...ev,scoreMeta:{cleanHeadline:true}},'alert');
 check('stale update cannot duplicate pending lane',a.pipeline.pendingResearch.length===1,{pending:a.pipeline.pendingResearch.length});a.store.close();
 a=stack();await Service.prototype.runResearchPass.call(a.svc);await Service.prototype.runResearchPass.call(a.svc);const rows=a.store.pendingOutbox(new Date().toISOString());
 check('one alert after repeated drains',rows.length===1,{queued:rows.length});
 check('four-line limit',rows.length===1&&rows[0].payload.content.split('\n').length===4&&rows[0].payload.content.length<=450,rows[0]?.payload?.content);a.store.close();
}catch(e){check('review harness',false,String(e.stack||e))}
console.log(JSON.stringify({checks,passed:checks-failures,failures,isolated:true,networkCalls:0,discordSent:0}));fs.rmSync(root,{recursive:true,force:true});if(failures)process.exitCode=2;