import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'market-sessions-'));
const {assessMarketSession,sessionsForText,resolveMarketInstruments,marketSessionCoverage,eventSessionTiming,compactSessionNote}=await import('../src/market-sessions.mjs');
const {Outbox}=await import('../src/outbox.mjs');const {Store}=await import('../src/store.mjs');const {DEFAULT_CONFIG}=await import('../src/config.mjs');
const {researchEventVerification}=await import('../src/research.mjs');
const {marketMoveClaimSupport,parseMarketMoveHeadline}=await import('../src/market-evidence.mjs');
const {buildEventIdentity,identitiesCompatible}=await import('../src/event-identity.mjs');
function fx(at){return assessMarketSession('fx-gbpusd-indicative',at)}
test('spot FX weekend Friday close Sunday reopen and session overlaps use correct timezone boundaries',()=>{
 assert.equal(fx('2026-12-12T15:00:00Z').status,'closed','Saturday closed');
 assert.equal(fx('2026-12-13T21:59:00Z').session,'weekend','Sunday before reopen closed');
 const open=fx('2026-12-13T22:00:00Z');assert.equal(open.status,'open','Sunday 17:00 New York reopens at 22:00 UTC in winter');
 assert.equal(fx('2026-12-11T21:59:00Z').status,'open','Friday before 17:00 New York open');
 assert.equal(fx('2026-12-11T22:00:00Z').status,'closed','Friday 17:00 New York closes');
 assert.equal(fx('2026-12-11T14:00:00Z').session,'london-new-york-overlap');
 assert.match(fx('2026-12-11T14:00:00Z').reason,/not broker hours/);
});
test('US equity regular pre post auction weekend holiday early close and expired coverage are distinct',()=>{
 assert.equal(assessMarketSession('nyse-listed-equity','2026-12-11T15:00:00Z').session,'regular');
 assert.equal(assessMarketSession('nyse-listed-equity','2026-12-11T12:30:00Z').session,'pre-opening-order-entry','NYSE Tape A order entry is not continuous pre-market trading');
 assert.equal(assessMarketSession('nyse-listed-equity','2026-12-11T21:30:00Z').status,'closed','other NYSE venue late sessions/broker hours are not inherited');
 assert.equal(assessMarketSession('nasdaq-listed-equity','2026-12-11T12:30:00Z').session,'pre-market');
 assert.equal(assessMarketSession('nasdaq-listed-equity','2026-12-11T21:30:00Z').session,'post-market');
 assert.equal(assessMarketSession('nyse-listed-equity','2026-12-11T20:55:00Z').session,'closing-auction');
 assert.equal(assessMarketSession('nyse-listed-equity','2026-12-12T15:00:00Z').session,'weekend');
 const xmas=assessMarketSession('nyse-listed-equity','2026-12-25T16:00:00Z');assert.equal(xmas.status,'closed');assert.equal(xmas.session,'holiday');
 const early=assessMarketSession('nyse-listed-equity','2026-12-24T17:30:00Z');assert.equal(early.session,'regular');assert.match(early.reason,/early close/);
 assert.equal(assessMarketSession('nasdaq-listed-equity','2026-12-24T19:00:00Z').session,'post-market');
 assert.equal(assessMarketSession('nyse-listed-equity','2028-01-04T15:00:00Z').status,'unknown','missing future-year calendar is unknown');
 assert.equal(assessMarketSession('nasdaq-listed-equity','2026-12-04T08:00:00Z').session,'overnight-closed','pre-transition Nasdaq is not retrospectively 23x5');
 assert.equal(assessMarketSession('nasdaq-listed-equity','2026-12-10T02:30:00Z').session,'overnight');
 assert.equal(assessMarketSession('nasdaq-listed-equity','2026-12-11T01:30:00Z').session,'daily-maintenance');
});
test('LSE regular auction Christmas New Year half-day and UK/US DST mismatch are venue-correct',()=>{
 assert.equal(assessMarketSession('lse-listed-equity','2026-12-11T10:00:00Z').session,'regular');
 assert.equal(assessMarketSession('lse-listed-equity','2026-12-11T07:55:00Z').session,'opening-auction');
 assert.equal(assessMarketSession('lse-listed-equity','2026-12-11T17:00:00Z').status,'closed');
 assert.equal(assessMarketSession('lse-listed-equity','2026-12-25T10:00:00Z').session,'holiday');
 assert.equal(assessMarketSession('lse-listed-equity','2027-01-01T10:00:00Z').session,'holiday');
 assert.equal(assessMarketSession('lse-listed-equity','2026-12-24T12:20:00Z').session,'regular');
 assert.equal(assessMarketSession('lse-listed-equity','2026-12-24T12:35:00Z').session,'closing-process-early-close');
 // US DST has begun but UK DST has not on 2027-03-15: 13:00 UTC is 09:00 New York and 13:00 London.
 assert.equal(assessMarketSession('nyse-listed-equity','2027-03-15T13:00:00Z').session,'pre-opening-order-entry','US/UK mismatch week must not reuse UK offset for New York');
 assert.equal(assessMarketSession('lse-listed-equity','2027-03-15T13:00:00Z').session,'regular');
 assert.equal(fx('2027-03-15T13:00:00Z').session,'london-new-york-overlap');
});
test('futures distinguish standard maintenance weekend holiday evidence gaps and unsupported Brent/broker hours',()=>{
 assert.equal(assessMarketSession('cme-wti-cl','2026-12-10T15:00:00Z').session,'globex-regular');
 assert.equal(assessMarketSession('cme-wti-cl','2026-12-10T22:30:00Z').session,'daily-maintenance');
 assert.equal(assessMarketSession('comex-gold-gc','2026-12-10T22:30:00Z').session,'daily-maintenance');
 assert.equal(assessMarketSession('cme-wti-cl','2026-12-12T15:00:00Z').session,'weekend');
 const xmas=assessMarketSession('cme-wti-cl','2026-12-25T15:00:00Z');assert.equal(xmas.status,'unknown');assert.equal(xmas.coverageStatus,'missing','unseeded product holiday hours must not be guessed');
 assert.equal(assessMarketSession('ice-brent-b','2026-12-11T15:00:00Z').session,'ice-electronic-regular','ICE Brent standard product hours are venue-specific');
 assert.equal(assessMarketSession('ice-brent-b','2026-12-15T00:30:00Z').session,'daily-maintenance');
 assert.equal(assessMarketSession('ice-brent-b','2026-12-15T00:50:00Z').session,'pre-open');
 assert.equal(assessMarketSession('ice-brent-b','2026-12-13T23:30:00Z').status,'open','Sunday 23:00 London reopen');
 assert.equal(assessMarketSession('ice-brent-b','2026-12-25T15:00:00Z').status,'unknown','unseeded ICE holiday overlay is unknown, not guessed');
 assert.equal(assessMarketSession('broker-x-gbpusd-cfd','2026-12-11T15:00:00Z').status,'unknown','no broker/CFD tradability inference');
 const distinct=sessionsForText('S&P 500 CFD broker-specific hours','2026-12-11T15:00:00Z');assert.ok(distinct.some((x)=>x.instrumentKey==='cash-index-unverified'&&x.status==='unknown'));assert.ok(distinct.some((x)=>x.instrumentKey==='cfd-broker-unverified'&&x.session==='broker-hours-unverified'));
 assert.deepEqual(resolveMarketInstruments('Treasuries rally and Bunds firm'),[],'bonds do not inherit equity or futures hours');assert.deepEqual(resolveMarketInstruments('crude oil (Brent/WTI)'),[],'broad crude labels do not invent futures venue');assert.deepEqual(resolveMarketInstruments('WTI futures slide'),[],'bare WTI futures does not distinguish NYMEX CL from ICE WTI');
 assert.equal(assessMarketSession('crypto-indicative','2026-12-12T15:00:00Z').session,'continuous-indicative');
});
test('per-asset mixed open closed state and provenance confidence are explicit',()=>{
 const rows=sessionsForText('Nasdaq-listed MSFT and LSE:VOD face company-specific news','2026-12-11T21:30:00Z');
 assert.equal(rows.length,2);assert.equal(new Set(rows.map((x)=>x.status)).has('open'),true);assert.equal(new Set(rows.map((x)=>x.status)).has('closed'),true,'mixed per-asset state is preserved');
 for(const x of rows){assert.ok(x.asOf);assert.ok(x.liveOperationalStatus==='unknown');assert.ok(x.provenance?.url);assert.ok(x.confidence);assert.ok(Object.hasOwn(x,'nextChangeAt'));}
 const cov=marketSessionCoverage('2026-12-12T15:00:00Z');assert.ok(cov.supported.includes('fx-gbpusd-indicative'));assert.ok(cov.supported.includes('ice-brent-b'));assert.ok(cov.explicitlyUnsupported.includes('cfd-broker-unverified'));assert.match(cov.unknownAssetsPolicy,/never inherit/);
});
function outboxStack(label){const cfg=structuredClone(DEFAULT_CONFIG);cfg.discord.dryRunSpoolDir=path.join(process.env.INTEL_DATA_ROOT,'spool-'+label);const db=path.join(process.env.INTEL_DATA_ROOT,label+'.sqlite');try{fs.unlinkSync(db)}catch{}const store=new Store(db);return{cfg,store,outbox:new Outbox(cfg,store,{hasWebhook:()=>false})}}
function event(h,at){return{canonicalHeadline:h,taxonomy:['energy-supply'],tier:'high',sources:['test'],confirmationCount:1,createdAt:at,updatedAt:at,entities:[],regions:[],status:'active',urgency:.8,confidence:.8,relevance:.8,scoreMeta:{cleanHeadline:true},novelty:1,correctionOf:null,llmStatus:'disabled',materialChanges:'[]',lastSeenAt:at}}
test('closed-market alert remains deliverable compact and explicitly says reopening reaction is possible',()=>{
 const a=outboxStack('closed-alert');const h='NYMEX WTI crude supply halted after attack hits major oil pipeline';
 const closed=a.outbox.compactBlock(event(h,'2026-12-12T15:00:00Z'),true,{asOf:'2026-12-12T15:00:00Z'});
 assert.ok(closed,'closed market does not suppress important verified-style alert');assert.equal(closed.split('\n').length,4);assert.ok(closed.length<=450);
 assert.match(closed,/WTI CL closed — reopening reaction possible/);assert.doesNotMatch(closed,/observed price|live quote/);
 const open=a.outbox.compactBlock(event(h,'2026-12-11T15:00:00Z'),true,{asOf:'2026-12-11T15:00:00Z'});
 assert.ok(open);assert.equal(open.split('\n').length,4);assert.doesNotMatch(open,/reopening reaction possible/);a.store.close();
});
function res(body){const b=Buffer.from(body);return{ok:true,status:200,body:{getReader(){let d=false;return{async read(){if(d)return{done:true};d=true;return{done:false,value:new Uint8Array(b)}},async cancel(){}}}}}};
test('event research records occurrence observation delivery timing without inventing occurrence or discarding dated moves',async()=>{
 const h='NASDAQ-LISTED STOCKS PLUNGE, BONDS RALLY AS AI CONCERNS MOUNT';const observed='2026-12-11T15:00:00Z';
 const cache={version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC News Business',ok:true,successAt:observed,items:[{source:'bbc-business',title:'Nasdaq-listed stocks plunge and bonds rally as AI concerns mount',publishedAt:observed,url:'https://www.bbc.co.uk/news/session-market-move'}]}]};
 const oldNow=Date.now;Date.now=()=>Date.parse('2026-12-11T15:05:00Z');let r;try{r=await researchEventVerification(h,cache,async()=>res('<html><body>Nasdaq-listed stocks plunged and bonds rallied as AI concerns mounted in afternoon trading.'.repeat(8)+'</body></html>'),{createdAt:observed,lastSeenAt:observed})}finally{Date.now=oldNow}
 assert.equal(r.status,'corroborated-by-broadcaster');assert.equal(r.marketSessionTiming.occurrenceAt,null);assert.equal(r.marketSessionTiming.occurrenceTimeBasis,'unavailable-not-inferred');assert.equal(r.marketSessionTiming.observationAt,new Date(observed).toISOString());
 const timing=eventSessionTiming({canonicalHeadline:h,createdAt:observed},'2026-12-12T15:00:00Z');
 assert.equal(timing.atObservation.find((x)=>x.instrumentKey==='nasdaq-listed-equity').session,'regular','correctly dated Friday move remains regular-session evidence');
 assert.equal(timing.atDelivery.find((x)=>x.instrumentKey==='nasdaq-listed-equity').session,'weekend','closed-now state is separate, not a reason to discard the move');
 const ev={...event(h,observed),taxonomy:['corporate-banks'],scoreMeta:{cleanHeadline:true,research:r}};const a=outboxStack('reported-move');
 const content=a.outbox.compactBlock(ev,true,{asOf:'2026-12-12T15:00:00Z'});assert.ok(content);assert.equal(content.split('\n').length,4);assert.ok(content.length<=450);assert.match(content,/reported intraday/);assert.doesNotMatch(content,/reopening reaction possible/,'already reported move is not converted into a reopening forecast');
 const digest=a.outbox.composeDigest([ev]);assert.match(digest,/reported/);a.store.close();
});
test('independent release blockers use current exact venue boundaries and unambiguous instrument evidence',()=>{
 assert.equal(assessMarketSession('cme-wti-cl','2026-12-11T22:05:00Z').session,'daily-maintenance','WTI is in the 17:00-18:00 ET break');
 assert.equal(assessMarketSession('comex-gold-gc','2026-12-11T22:05:00Z').session,'daily-maintenance','GC uses the same current 17:00-18:00 ET break');
 assert.equal(assessMarketSession('cme-wti-cl','2028-12-25T15:00:00Z').status,'unknown','unsupported future years must fail closed');
 const nyse=assessMarketSession('nyse-listed-equity','2026-12-14T14:27:38Z');assert.equal(nyse.nextOpenAt,'2026-12-14T14:30:00.000Z','minute boundary must be exact');assert.equal(nyse.nextChangeAt,'2026-12-14T14:30:00.000Z');assert.ok(Date.parse(nyse.nextOpenAt)>Date.parse('2026-12-14T14:27:38Z'));
 const nas=assessMarketSession('nasdaq-listed-equity','2026-12-24T23:30:00Z');assert.equal(nas.nextOpenAt,null,'must not cross into unverified Christmas trade-date overnight session');assert.notEqual(nas.nextOpenAt,'2026-12-25T02:00:00.000Z');
 assert.equal(assessMarketSession('nasdaq-listed-equity','2026-12-25T02:00:00Z').status,'unknown','9pm Dec 24 ET is assigned to the Christmas trade date and exact holiday night hours are unverified');
 assert.deepEqual(resolveMarketInstruments('cable company cuts jobs'),[],'ambiguous cable nickname requires FX context');
 assert.deepEqual(resolveMarketInstruments('LSE reports annual results'),[],'exchange name alone is not listing evidence');
 assert.deepEqual(resolveMarketInstruments('NASDAQ 100 futures rise'),[],'index futures do not map to cash equity sessions');
 assert.deepEqual(resolveMarketInstruments('GBP/USD CFD'),['fx-gbpusd-indicative','cfd-broker-unverified'],'underlying indicative status and CFD broker unknown remain distinct');
 assert.deepEqual(resolveMarketInstruments('US dollar moves after US CPI'),[],'a USD macro asset alone must not imply GBP/USD exposure');
 const cfdNote=compactSessionNote(sessionsForText('GBP/USD CFD','2026-12-12T15:00:00Z'),{max:120});assert.match(cfdNote,/GBPUSD indicative closed/);assert.match(cfdNote,/broker CFD hours unknown — not underlying tradability/);
 assert.equal(assessMarketSession('ice-brent-b','2026-12-13T22:15:00Z').session,'pre-open','official Sunday pre-open starts 22:00 London');
 assert.equal(assessMarketSession('ice-brent-b','2026-12-13T23:05:00Z').status,'open','official Sunday open is 23:00 London');
 assert.equal(assessMarketSession('ice-brent-b','2026-12-14T02:00:00Z').session,'ice-electronic-regular','valid Sunday overnight session remains continuous into Monday morning');
});
test('reported equity moves require explicit timestamp or session evidence and after-hours identity is distinct',()=>{
 const at='2026-12-11T15:00:00Z';
 assert.equal(parseMarketMoveHeadline('Nasdaq-listed stocks plunge in after-hours trading').sessionContext,'after-hours');
 assert.equal(marketMoveClaimSupport('Stocks plunge in after-hours trading','Stocks plunged in afternoon trading.',at,at).supportedActual,false,'regular-session evidence cannot corroborate an after-hours move');
 assert.equal(marketMoveClaimSupport('Stocks plunge in after-hours trading','Stocks plunged in after-hours trading.',at,at).supportedActual,true);
 assert.equal(marketMoveClaimSupport('Stocks plunge','Stocks plunged without any timing phrase.',at,at).supportedActual,false,'publication time alone is not occurrence/session evidence');
 assert.equal(marketMoveClaimSupport('Stocks plunge','Stocks plunged at 3:45 PM ET.',at,at).supportedActual,true,'explicit timezone-bearing timestamp is timing evidence');
 assert.equal(marketMoveClaimSupport('Stocks plunge','Stocks plunged at 3:45 PM.',at,at).supportedActual,false,'timestamp without timezone is ambiguous and insufficient');
 const regular=marketMoveClaimSupport('Stocks plunge','Stocks plunged in afternoon trading.',at,at);assert.equal(regular.supportedActual,true);assert.equal(regular.sessionContext,'regular-intraday-indicative');
 const id=(h)=>buildEventIdentity({canonicalHeadline:h,taxonomy:['corporate-banks'],createdAt:at});
 assert.equal(identitiesCompatible(id('Stocks plunge in after-hours trading'),id('Stocks plunge in regular trading')),false,'after-hours and regular occurrences remain distinct');
});
test('durable event identity prevents duplicate notification solely at reopening across restart',()=>{
 const a=outboxStack('restart-dedupe');const h='NYMEX WTI crude supply halted after attack hits major oil pipeline';const ev=event(h,'2026-12-12T15:00:00Z');const id=a.store.insertEvent(ev);const stored=a.store.getEvent(id);const content=a.outbox.compactBlock(stored,true,{asOf:'2026-12-12T15:00:00Z'});
 const first=a.outbox.enqueue('alert','high',id,content);assert.ok(first.id);
 a.store.close();
 const reopenedStore=new Store(path.join(process.env.INTEL_DATA_ROOT,'restart-dedupe.sqlite'));
 const reopenedOutbox=new Outbox(a.cfg,reopenedStore,{hasWebhook:()=>false});
 const second=reopenedOutbox.enqueue('alert','high',id,content);
 assert.equal(second.disposition,'duplicate-identity-suppressed','same unchanged event is not replayed merely because venue reopened');
 assert.equal(reopenedStore.pendingOutbox(new Date().toISOString()).length,1);reopenedStore.close();
});
