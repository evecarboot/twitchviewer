// Exact 2026-12-11 morning-briefing geography regressions. Isolated synthetic
// pipeline/store/outbox only; no live data or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
process.env.INTEL_DATA_ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'geo-reg-'));
const {Store}=await import('../src/store.mjs');
const {Pipeline}=await import('../src/pipeline.mjs');
const {Outbox}=await import('../src/outbox.mjs');
const {DEFAULT_CONFIG}=await import('../src/config.mjs');
const {compactMarketMap}=await import('../src/explain.mjs');
const A="<7 03:03 LONDON ictions heighten famine risk in Yemen's Taiz 4 arrested in drone attack on Colombia's pres";
const B="07:24 NAIROBI fk in Yemen's Taiz 4 arrested in drone attack on Colombia's president Magnitude";
function make(){const c=structuredClone(DEFAULT_CONFIG);c.llm.enabled=false;const store=new Store(path.join(process.env.INTEL_DATA_ROOT,Math.random()+'.sqlite'));const outbox=new Outbox(c,store,{hasWebhook:()=>false},()=>{});return {store,outbox,pipeline:new Pipeline(c,store,outbox,{captureTile:async()=>({lines:[],texts:[]})})};}
function ev(store,h){const now=new Date().toISOString();const id=store.insertEvent({createdAt:now,updatedAt:now,canonicalHeadline:h,taxonomy:['geopolitical-sanctions'],entities:[],regions:[],status:'active',sources:['cgt'],confirmationCount:1,urgency:'high',confidence:.8,relevance:.8,tier:'high',scoreMeta:{cleanHeadline:true},novelty:'new',correctionOf:null,llmStatus:'none',materialChanges:0,lastSeenAt:now});return store.getEvent(id)}
test('exact malformed CGTN legacy headlines never become pipeline events',async()=>{for(const x of [A,B]){const {pipeline,store}=make();const r=await pipeline.ingest(0,'cgtn',x,90,false);assert.notEqual(r.disposition,'new-event');assert.equal(store.counts().events,0);store.close()}});
test('exact malformed CGTN persisted legacy rows are suppressed in alert digest and briefing',()=>{const {store,outbox}=make();const events=[ev(store,A),ev(store,B)];for(const e of events){assert.equal(compactMarketMap(e).established,false);const alert=outbox.composeAlert(e); if(alert){assert.match(alert,/none established|unknown/);assert.doesNotMatch(alert,/crude oil|Gulf-region equities|potentially bullish/)}}for(const detail of [outbox.composeDigestDetailed(events),outbox.composeBriefingDetailed(events,'last 24h')]){assert.equal(detail.identities.length,0);assert.match(detail.content,/No qualifying events/)}store.close()});
test('negative geography controls do not invent Gulf oil or equity exposure',()=>{for(const [h,why] of [
['Colombia police say four arrested in drone attack on president','arrest'],
["Yemen famine risk heightens in Taiz humanitarian report",'humanitarian'],
['Missile attack in Riyadh causes no damage to oil facilities','no-impact'],
['Historical anniversary of past attack in Riyadh marked today','past'],
['07:24 NAIROBI drone attack in Riyadh ticker noise magnitude','noisy'],
]){const r=compactMarketMap({canonicalHeadline:h,taxonomy:['geopolitical-sanctions'],scoreMeta:{cleanHeadline:true},sources:['x'],confirmationCount:1});assert.equal(r.established,false,why+': '+JSON.stringify(r))}});
test('legitimate geographically bound Gulf and multi-region security stories remain supported',()=>{for(const h of ['Houthi projectile fired toward Riyadh Saudi Arabia','Houthi forces in Yemen fire missile toward Riyadh Saudi Arabia']){const r=compactMarketMap({canonicalHeadline:h,taxonomy:['geopolitical-sanctions'],scoreMeta:{cleanHeadline:true},sources:['x'],confirmationCount:1});assert.equal(r.established,true,h);assert.match(r.causal,/risk-premium|security incident/);assert.match(r.causal,/not evidence of actual supply loss/)}});
