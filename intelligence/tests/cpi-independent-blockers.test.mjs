// Exact independent CPI release blockers: malformed actual evidence, strict
// series/reference binding, unambiguous headline measure binding, and stale
// assessment recomposition. Fixtures are synthetic; no network or Discord.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'cpi-blockers-'));
const {SCHEDULE,parseBlsCpiYoY,blsCpiApiUrl}=await import('../src/calendar.mjs');
const {actualEvidenceFromCpi,headlineMatchesCpiAssessment,matchCpiRelease}=await import('../src/release-surprise.mjs');
const {compactMarketMap}=await import('../src/explain.mjs');
const {buildEventIdentity,identitiesCompatible}=await import('../src/event-identity.mjs');
const ev=SCHEDULE.find((x)=>x.id==='us-cpi-yoy-2026-11');
const parsed={value:2.8,preciseValue:2.7645,indexValue:336.04,baseIndexValue:327,seriesId:'CUUR0000SA0',referencePeriod:'2026-11',derivation:'same-month-unadjusted-index-yoy'};
const status={result:parsed,url:blsCpiApiUrl('2026-11'),fetchedAt:'2026-12-10T14:00:00Z',firstObservedAt:'2026-12-10T14:00:00Z',expiresAt:'2026-12-11T14:00:00Z'};
const results={[ev.id]:{parsed,url:status.url,fetchedAt:status.fetchedAt,firstObservedAt:status.firstObservedAt,expiresAt:status.expiresAt}};

test('actual evidence rejects mismatched series reference derivation malformed numeric cache and conflated timing',()=>{
 assert.equal(actualEvidenceFromCpi(ev,{...status,result:{...parsed,referencePeriod:'2026-10'}}).ok,false,'October evidence must not be relabelled November');
 assert.equal(actualEvidenceFromCpi(ev,{...status,result:{...parsed,seriesId:'CUSR0000SA0'}}).ok,false,'seasonally adjusted/wrong series rejected');
 assert.equal(actualEvidenceFromCpi(ev,{...status,result:{...parsed,derivation:'unknown'}}).ok,false);
 assert.equal(actualEvidenceFromCpi(ev,{...status,result:{...parsed,indexValue:0}}).ok,false);
 assert.equal(actualEvidenceFromCpi(ev,{...status,result:{...parsed,value:2.9}}).ok,false,'stored percent must independently recalculate');
 assert.equal(actualEvidenceFromCpi(ev,{...status,url:'https://api.bls.gov/publicAPI/v2/timeseries/data/CUUR0000SA0'}).ok,false,'provenance must identify exact bounded request');
 assert.equal(actualEvidenceFromCpi(ev,{...status,firstObservedAt:null}).ok,false,'first observation evidence required');
 assert.equal(actualEvidenceFromCpi(ev,{...status,result:{...parsed,publishedAt:'2026-12-10T13:30:00Z'}}).ok,false,'must not pretend exact publication time');
 const good=actualEvidenceFromCpi(ev,status);assert.equal(good.ok,true);assert.equal(good.evidence.seriesId,'CUUR0000SA0');assert.equal(good.evidence.referencePeriod,'2026-11');assert.equal(good.evidence.publicationTimeBasis,'first-official-api-observation-upper-bound');assert.equal(good.evidence.publishedAt,null);
});

test('BLS parser rejects null blank nonpositive contradictory duplicate wrong period wrong series and missing base',()=>{
 const base={status:'REQUEST_SUCCEEDED',Results:{series:[{seriesID:'CUUR0000SA0',data:[{year:'2026',period:'M11',value:'336.04'},{year:'2025',period:'M11',value:'327'}]}]}};
 assert.equal(parseBlsCpiYoY(base,'2026-11').value,2.8);
 const withNull=structuredClone(base);withNull.Results.series[0].data[0].value=null;assert.equal(parseBlsCpiYoY(withNull,'2026-11'),null);
 const blank=structuredClone(base);blank.Results.series[0].data[0].value='';assert.equal(parseBlsCpiYoY(blank,'2026-11'),null);
 const nonpositive=structuredClone(base);nonpositive.Results.series[0].data[1].value='0';assert.equal(parseBlsCpiYoY(nonpositive,'2026-11'),null);
 const dup=structuredClone(base);dup.Results.series[0].data.push({year:'2026',period:'M11',value:'337'});assert.equal(parseBlsCpiYoY(dup,'2026-11'),null);
 assert.equal(parseBlsCpiYoY(base,'2026-10'),null);
 const wrongSeries=structuredClone(base);wrongSeries.Results.series[0].seriesID='CUSR0000SA0';assert.equal(parseBlsCpiYoY(wrongSeries,'2026-11'),null);
 const missingBase=structuredClone(base);missingBase.Results.series[0].data.pop();assert.equal(parseBlsCpiYoY(missingBase,'2026-11'),null);
});

test('headline binder rejects core foreign mixed historical denial wrong month and ambiguous measure/numbers',()=>{
 const assessment={indicator:'cpi-all-items-yoy',actualValue:2.8,referencePeriod:'2026-11'};
 const bad=['US core CPI rises to 2.8% in November','US CPI rises to 2.8% in November 2025','US CPI year-on-year rises to 2.8% in November 2025','US CPI falls to 2.8% in October','US CPI was not 2.8% in November','US and UK CPI rises to 2.8% in November','US PCE inflation rises to 2.8% in November','US CPI excluding food and energy rises to 2.8% in November','US CPI monthly change rises 2.8% in November','US CPI annualized rises to 2.8% in November','US CPI rises to 2.8% in November after prior 2.7%','US CPI rises to 2.8% in November'];
 for(const h of bad)assert.equal(headlineMatchesCpiAssessment(assessment,h),false,h);
 assert.equal(headlineMatchesCpiAssessment(assessment,'US inflation rises to 2.8 percent in November CPI data'),true,'valid bounded positive fixture retained');
 assert.equal(headlineMatchesCpiAssessment(assessment,'US CPI comes in at 2.8% year-on-year'),true,'explicit YoY may use release-window matching');
});

test('matchCpiRelease applies same strict binding and never attaches malformed evidence',()=>{
 const now=new Date('2026-12-10T14:00:00Z');const seen='2026-12-10T13:45:00Z';
 assert.equal(matchCpiRelease('US inflation rises to 2.8 percent in November CPI data',seen,results,now).matched,true);
 for(const h of ['US core CPI rises to 2.8% in November','US CPI rises to 2.8% in November 2025','US CPI falls to 2.8% in October','US CPI was not 2.8% in November','US and UK CPI rises to 2.8% in November','US CPI rises to 2.8% in November after prior 2.7%','US CPI annualized rises to 2.8% in November'])assert.equal(matchCpiRelease(h,seen,results,now).matched,false,h);
 const malformed=structuredClone(results);malformed[ev.id].parsed={...parsed,referencePeriod:'2026-10'};assert.equal(matchCpiRelease('US inflation rises to 2.8 percent in November CPI data',seen,malformed,now).matched,false);
});

test('stale stored assessment cannot recompose onto changed headline and semantic dedup fails closed',()=>{
 const rs={applicable:true,exactIdentity:true,officialActual:true,status:'hawkish',currency:'USD',indicator:'cpi-all-items-yoy',measure:'yoy-percent-change',actualValue:2.8,forecastValue:2.7,diffBp:10,referencePeriod:'2026-11'};
 for(const h of ['US core CPI rises to 2.8% in November','US CPI rises to 2.8% in November 2025','US CPI falls to 2.8% in October','US CPI was not 2.8% in November','US and UK CPI rises to 2.8% in November']){
  const mm=compactMarketMap({canonicalHeadline:h,taxonomy:['macro-releases'],scoreMeta:{releaseSurprise:rs}});
  assert.doesNotMatch(mm.causal||'',/validated consensus|validated pre-release/,'changed headline: '+h);
 }
 const a=buildEventIdentity({canonicalHeadline:'US inflation rises to 2.8 percent in November CPI data',taxonomy:['macro-releases'],createdAt:'2026-12-10T13:45:00Z'});
 const b=buildEventIdentity({canonicalHeadline:'US CPI comes in at 2.8% year-on-year in November',taxonomy:['macro-releases'],createdAt:'2026-12-10T13:52:00Z'});
 const core=buildEventIdentity({canonicalHeadline:'US core CPI rises to 2.8% in November',taxonomy:['macro-releases'],createdAt:'2026-12-10T13:52:00Z'});
 assert.equal(a.type,'us-cpi-yoy-release');assert.equal(identitiesCompatible(a,b),true);assert.notEqual(core.type,'us-cpi-yoy-release');
});
