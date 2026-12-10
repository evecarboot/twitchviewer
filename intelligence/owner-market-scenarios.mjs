import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'intel-live-scenario-'));
process.env.INTEL_DATA_ROOT=tmp;
const {paths}=await import('./src/paths.mjs');
if(paths.root!==tmp)throw Error('Isolation failure');
const {compactMarketMap}=await import('./src/explain.mjs');
const {Outbox}=await import('./src/outbox.mjs');
const {Store}=await import('./src/store.mjs');
const {DEFAULT_CONFIG}=await import('./src/config.mjs');
const {Pipeline}=await import('./src/pipeline.mjs');
const {Service}=await import('./src/service.mjs');
const store=new Store(path.join(tmp,'scenario.sqlite'));
const cfg=structuredClone(DEFAULT_CONFIG);
cfg.publicSources={enabled:true};
const outbox=new Outbox(cfg,store,{hasWebhook:()=>false},()=>{});
const pipeline=new Pipeline(cfg,store,null,outbox,()=>{});
const svc={pipeline,store,outbox,_researchRunning:false,log:()=>{}};
let pass=0,total=0;
for(const [name,headline,tags,expected] of [
 ['US interest rates','Federal Reserve raises interest rates by 0.25 percentage points',['central-banks'],'unknown'],
 ['UK interest rates','Bank of England cuts interest rates by 0.25 percentage points',['central-banks'],'unknown'],
 ['European central bank','ECB raises interest rates by 0.25 percentage points',['central-banks'],'unknown'],
 ['Inflation without consensus','US inflation rises to 3.5 percent',['macro-releases'],'unknown'],
 ['Issuer raises guidance','Microsoft raises its guidance',['tech'],'up'],
 ['Issuer cuts guidance','Tesla cuts its guidance',['tech'],'down'],
 ['Refined fuel supply','Major refinery shutdown halts fuel output',['energy-supply'],'up'],
 ['Supply restoration','Oil production resumes after shutdown repairs',['energy-supply'],'down'],
 ['Denial','NVIDIA denies reports of a government investigation',['tech'],'none'],
 ['Wrong entity','Apple growers face lawsuit over pesticide use',[],'none'],
 ['Speculation','Federal Reserve may cut interest rates next month',['central-banks'],'none'],
 ['Weather unknown exposure','Cyclone strengthens to category four in open ocean',['weather'],'none'],
 ['Energy rumor','Oil export terminal may be closed next week',['energy-supply'],'none'],
 ['No supply interruption','Oil output unaffected after planned pipeline shutdown',['energy-supply'],'none'],
 ['CPI preview','US inflation report due tomorrow',['macro-releases'],'none']
]){
 const now=new Date().toISOString();
 const ev={createdAt:now,updatedAt:now,canonicalHeadline:headline,taxonomy:tags,entities:[],regions:[],sources:['scenario-test'],confirmationCount:1,urgency:.8,confidence:.8,relevance:.9,tier:'high',scoreMeta:{cleanHeadline:true},status:'active',novelty:1,correctionOf:null,llmStatus:'disabled',materialChanges:'[]',lastSeenAt:now};
 const id=store.insertEvent(ev);const current=store.getEvent(id);
 const m=compactMarketMap(current);
 const result=pipeline.enqueueForEvent(current,'alert');
 for(const p of pipeline.pendingResearch)p.deadlineAt=Date.now()-1;
 await Service.prototype.runResearchPass.call(svc);
 const row=store.pendingOutbox(now,100).find(x=>x.event_id===id||x.eventId===id);
 const output=row?.payload?.content||null;
 const d=m.exposures[0]?.direction;
 const expectedDirection=({up:'potentially bullish',down:'potentially bearish',unknown:'unknown'})[expected];
 const ok=expected==='none'?!m.established&&result.disposition==='insufficient-market-evidence':m.established&&d===expectedDirection&&!!output&&output.split('\n').length===4&&output.length<=450;
 total++;if(ok)pass++;
 console.log(JSON.stringify({name,pass:ok,expected,established:m.established,direction:d||null,disposition:result.disposition,output,chars:output?.length||0,reason:m.unknownReason||null}));
}
console.log(JSON.stringify({total,pass,fail:total-pass,discordSent:0,isolated:true}));store.close();fs.rmSync(tmp,{recursive:true,force:true});if(pass!==total)process.exitCode=2;
