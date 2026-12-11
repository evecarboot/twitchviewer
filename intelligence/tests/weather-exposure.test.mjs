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
 const x=mm(h,{status:r.status,claimSupport:r.claimSupport,publishedAt:r.publishedAt});assert.equal(x.established,true);assert.equal(x.exposures[0].instrument,'regional port operations');assert.equal(x.exposures[0].direction,'potentially bearish');
 const hr='Hurricane Adela reopens Port of Houston';const rr=await verify(hr,'Hurricane Adela Port Houston reopening','Hurricane Adela passed and the Port of Houston reopened. Port operations resumed after inspection.');
 assert.equal(rr.claimSupport.weather.exposureType,'port-reopening');const xm=mm(hr,{status:rr.status,claimSupport:rr.claimSupport,publishedAt:rr.publishedAt});assert.equal(xm.exposures[0].direction,'potentially bullish');
});
test('verified oil interruption, refinery disruption and crop loss map to different assets',async()=>{
 for(const [h,article,type,asset] of [
 ['Hurricane Adela interrupts Gulf Coast oil production','Hurricane Adela interrupts Gulf Coast oil production. Offshore oil production was shut and crude production interrupted.','oil-production-interruption','crude oil'],
 ['Hurricane Adela disrupts Texas refinery operations','Hurricane Adela disrupts Texas refinery operations. A Texas refinery was damaged and shut.','refinery-disruption','refined fuels (gasoline/diesel)'],
 ['Cyclone Bina destroys Madagascar rice crops','Cyclone Bina destroys Madagascar rice crops. Rice crops were destroyed with severe crop losses.','crop-loss','affected crops'],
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
