import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'research-cov-'));
const {researchEventVerification}=await import('../src/research.mjs');
const {compactMarketMap}=await import('../src/explain.mjs');
const {parseMarketMoveHeadline,parseIssuerPolicyHeadline}=await import('../src/market-evidence.mjs');
const {buildEventIdentity,identitiesCompatible}=await import('../src/event-identity.mjs');
function res(body){const b=Buffer.from(body);return{ok:true,status:200,body:{getReader(){let d=false;return{async read(){if(d)return{done:true};d=true;return{done:false,value:new Uint8Array(b)}},async cancel(){}}}}}};
function cache(title){return{version:1,sources:[{id:'bbc-business',kind:'broadcaster',name:'BBC News Business',ok:true,successAt:new Date().toISOString(),items:[{source:'bbc-business',title,publishedAt:new Date().toISOString(),url:'https://www.bbc.co.uk/news/articles/'+encodeURIComponent(title).slice(0,80)}]}]}}
async function verify(h,a){return researchEventVerification(h,cache(h+' '+a.length),async()=>res('<html><body>'+a.repeat(5)+'</body></html>'),{createdAt:new Date().toISOString()})}
function mm(h,r){return compactMarketMap({canonicalHeadline:h,taxonomy:['corporate-banks'],scoreMeta:{cleanHeadline:true,research:r},createdAt:new Date().toISOString(),sources:['x'],confirmationCount:1})}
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
