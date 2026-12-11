import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'cpi-cal-'));
const {SCHEDULE,releaseContext,refreshReleaseResults,parseBlsCpiYoY,blsCpiApiUrl,releaseResultStatus,readReleaseResults}=await import('../src/calendar.mjs');
const {actualEvidenceFromCpi,assessReleaseSurprise,releaseIdentityErrors}=await import('../src/release-surprise.mjs');
const {appendConsensusInput,readConsensusInputs,consensusInputTemplate}=await import('../src/consensus-inputs.mjs');
const {paths}=await import('../src/paths.mjs');
const ev=SCHEDULE.find((x)=>x.id==='us-cpi-yoy-2026-11');
function jsonResponse(obj){const b=Buffer.from(JSON.stringify(obj));return{ok:true,status:200,body:{getReader(){let d=false;return{async read(){if(d)return{done:true};d=true;return{done:false,value:new Uint8Array(b)}},async cancel(){}}}}}};
function blsFixture(cur=336.040,base=327.0){return{status:'REQUEST_SUCCEEDED',Results:{series:[{seriesID:'CUUR0000SA0',data:[{year:'2026',period:'M11',periodName:'November',latest:true,value:String(cur)},{year:'2025',period:'M11',periodName:'November',latest:false,value:String(base)}]}]}}}
test('verified official CPI schedule has exact DST-converted time reference period and provenance',()=>{
 assert.equal(ev.releaseAt,'2026-12-10T13:30:00.000Z');assert.equal(ev.referencePeriod,'2026-11');assert.equal(ev.measure,'yoy-percent-change');assert.equal(ev.unit,'percent');assert.match(ev.provenance,/bls\.gov/);assert.equal(releaseContext(new Date('2026-12-10T13:00:00Z')).find((x)=>x.id===ev.id).status,'imminent');assert.equal(releaseContext(new Date('2026-12-10T13:45:00Z')).find((x)=>x.id===ev.id).status,'due-now');
});
test('BLS parser computes exact same-month YoY and never hardcodes actuals',()=>{
 const x=parseBlsCpiYoY(blsFixture(),'2026-11');assert.equal(x.value,2.8);assert.equal(x.preciseValue,2.7645);assert.equal(x.seriesId,'CUUR0000SA0');assert.match(blsCpiApiUrl('2026-11'),/startyear=2025&endyear=2026/);assert.equal(parseBlsCpiYoY(blsFixture(),'2026-10'),null);
});
test('refresh fetches bounded official API stores provenance expiry restart evidence and detects revision',async()=>{
 fs.rmSync(path.join(paths.root,'release-results.json'),{force:true});const now=new Date('2026-12-10T14:00:00Z');const calls=[];
 let r=await refreshReleaseResults(async(u)=>{calls.push(u);return jsonResponse(blsFixture())},now);assert.equal(calls.filter((u)=>u.includes('api.bls.gov')).length,1);assert.equal(r[ev.id].parsed.value,2.8);assert.equal(r[ev.id].expiresAt,'2026-12-11T14:00:00.000Z');
 const persisted=readReleaseResults();assert.equal(persisted[ev.id].parsed.value,2.8,'restart-readable cache');
 r=await refreshReleaseResults(async()=>jsonResponse(blsFixture(337)),new Date('2026-12-11T15:00:00Z'));assert.equal(r[ev.id].revisedFrom,2.8,'actual revision recorded');
});
test('typed actual and consensus exact identity reject mismatched period measure unit timing and post-release input',()=>{
 fs.rmSync(path.join(paths.root,'consensus-inputs.json'),{force:true});const st={result:parseBlsCpiYoY(blsFixture(),'2026-11'),url:blsCpiApiUrl('2026-11'),fetchedAt:'2026-12-10T14:00:00Z',firstObservedAt:'2026-12-10T14:00:00Z',expiresAt:'2026-12-11T14:00:00Z'};const ae=actualEvidenceFromCpi(ev,st);assert.equal(ae.ok,true);assert.equal(ae.evidence.measure,'yoy-percent-change');
 assert.ok(releaseIdentityErrors({...ae.evidence,referencePeriod:'2026-10'},ev).includes('referencePeriod-mismatch'));assert.ok(releaseIdentityErrors({...ae.evidence,measure:'mom-percent-change'},ev).includes('measure-mismatch'));assert.ok(releaseIdentityErrors({...ae.evidence,unit:'index'},ev).includes('unit-mismatch'));
 const c={...consensusInputTemplate(),releaseId:ev.id,currency:'USD',region:'US',indicator:ev.indicator,releaseAt:ev.releaseAt,unit:'percent',measure:'yoy-percent-change',frequency:'monthly',referencePeriod:'2026-11',seriesId:'CUUR0000SA0',rateBasis:undefined,value:2.8,capturedAt:'2026-12-10T12:00:00Z',provider:'owner-entered',permissionBasis:'owner-entered',sourceName:'owner snapshot'};delete c.rateBasis;
 const bad=appendConsensusInput(c,{now:new Date('2026-12-10T14:00:00Z')});assert.equal(bad.ok,false);assert.ok(bad.errors.includes('post-release-consensus-entry-rejected'));
 const good=appendConsensusInput(c,{now:new Date('2026-12-10T12:30:00Z')});assert.equal(good.ok,true);const ledger=readConsensusInputs();assert.equal(ledger.ledgerValid,true);
 const a=assessReleaseSurprise({release:ev,actual:ae.evidence,consensusEntries:ledger.entries,now:new Date('2026-12-10T14:00:00Z')});assert.equal(a.status,'in-line');assert.equal(a.diffBp,0);assert.equal(a.referencePeriod,'2026-11');
 const missing=assessReleaseSurprise({release:ev,actual:ae.evidence,consensusEntries:[],now:new Date('2026-12-10T14:00:00Z')});assert.equal(missing.status,'missing-consensus');assert.equal(missing.diffBp,null);
});
