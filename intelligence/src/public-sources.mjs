import fs from 'node:fs';
import path from 'node:path';
import {paths} from './paths.mjs';
// Fixed allowlist — every URL probed live on 2026-12-09: 200 + parseable content.
// kind 'official'    : may substantiate release-matching context lines
// kind 'disaster'    : GDACS storm/disaster entries — may verify named-storm existence/location
// kind 'broadcaster' : corroboration context ONLY — never independent confirmation
//                      (same-wire-copy risk; per owner rules they cannot confirm an event)
export const SOURCES=Object.freeze([
 {id:'fed',name:'Federal Reserve',kind:'official',url:'https://www.federalreserve.gov/feeds/press_monetary.xml',host:'www.federalreserve.gov'},
 {id:'ecb',name:'European Central Bank',kind:'official',url:'https://www.ecb.europa.eu/rss/press.html',host:'www.ecb.europa.eu'},
 {id:'bls',name:'US Bureau of Labor Statistics',kind:'official',url:'https://www.bls.gov/feed/bls_latest.rss',host:'www.bls.gov'},
 {id:'nws',name:'US National Weather Service',kind:'official',url:'https://api.weather.gov/alerts/active?status=actual&severity=Extreme',host:'api.weather.gov',json:true},
 {id:'gdacs',name:'GDACS (UN/EU disaster coordination)',kind:'disaster',url:'https://www.gdacs.org/xml/rss.xml',host:'www.gdacs.org',upgradeHttp:true},
 {id:'bbc-business',name:'BBC News Business',kind:'broadcaster',url:'https://feeds.bbci.co.uk/news/business/rss.xml',host:'feeds.bbci.co.uk',articleHosts:['www.bbc.co.uk','www.bbc.com']},
 {id:'dw-business',name:'DW Business',kind:'broadcaster',url:'https://rss.dw.com/xml/rss-en-bus',host:'rss.dw.com',articleHosts:['www.dw.com']},
 {id:'aljazeera',name:'Al Jazeera',kind:'broadcaster',url:'https://www.aljazeera.com/xml/rss/all.xml',host:'www.aljazeera.com'}
]);
const cacheFile=()=>path.join(paths.root,'official-sources.json');
const clean=(s)=>String(s||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]*>/g,' ').replace(/&(?:amp|lt|gt|quot|apos|#39);/g,x=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&#39;':"'"})[x]).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,400);
function field(xml,n){const m=xml.match(new RegExp('<'+n+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+n+'>','i'));return clean(m?.[1]);}
function validLink(v,s){try{const u=new URL(v,s.url);if(u.username||u.password||u.port||![s.host,...(s.articleHosts||[])].includes(u.hostname))return null;if(s.upgradeHttp&&u.protocol==='http:'&&u.hostname===s.host)u.protocol='https:';if(u.protocol!=='https:')return null;return u.href.slice(0,500)}catch{return null}}
function record(s,title,published,url){const date=new Date(published);const link=validLink(url,s);if(!title||!link||!Number.isFinite(date.getTime())||date.getTime()>Date.now()+300000)return null;return {source:s.id,name:s.name,title:clean(title),publishedAt:date.toISOString(),url:link}}
export function parsePublicFeed(s,body){
 if(s.json){const f=JSON.parse(body);if(!Array.isArray(f.features))throw Error('Unexpected alert structure');return f.features.slice(0,50).map(x=>{const p=x.properties||{};if(p.status!=='Actual'||p.severity!=='Extreme'||p.messageType==='Cancel')return null;return record(s,p.headline||p.event,p.sent||p.effective,x.id||p.id)}).filter(Boolean);}
 if(!/<rss\b/i.test(body)||/<!DOCTYPE|<!ENTITY/i.test(body))throw Error('Unexpected or unsafe XML');
 return [...body.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].slice(0,50).map(m=>record(s,field(m[1],'title'),field(m[1],'pubDate'),field(m[1],'link'))).filter(Boolean);
}
async function boundedBody(res){const reader=res.body.getReader();const chunks=[];let n=0;try{for(;;){const {value,done}=await reader.read();if(done)break;n+=value.length;if(n>1048576)throw Error('Feed size cap exceeded');chunks.push(value)}}finally{await reader.cancel().catch(()=>{})}return Buffer.concat(chunks).toString('utf8')}
export function readSourceCache(){try{const v=JSON.parse(fs.readFileSync(cacheFile(),'utf8'));return v.version===1&&Array.isArray(v.sources)?v:null}catch{return null}}
let inFlight=false;
export async function refreshPublicSources(fetcher=fetch){
 if(inFlight)return readSourceCache();inFlight=true;
 try{
  const old=readSourceCache();const sources=[];
  for(const s of SOURCES){
   const checkedAt=new Date().toISOString();
   try{
    const res=await fetcher(s.url,{redirect:'error',signal:AbortSignal.timeout(9000),headers:{'User-Agent':'TwitchViewerIntelligence/1.0 (local reader)','Accept':'application/rss+xml, application/geo+json, application/xml, */*'}});
    if(!res.ok)throw Error('HTTP '+res.status);
    const items=parsePublicFeed(s,await boundedBody(res));if(!s.json&&!items.length)throw Error('No valid dated RSS items');
    sources.push({id:s.id,name:s.name,kind:s.kind,checkedAt,successAt:new Date().toISOString(),ok:true,items});
   }catch(error){
    const previous=old?.sources?.find(x=>x.id===s.id);
    sources.push({id:s.id,name:s.name,kind:s.kind,checkedAt,successAt:previous?.successAt||null,ok:false,error:String(error?.message||error).slice(0,120),items:previous?.items||[]});
   }
  }
  const result={version:1,updatedAt:new Date().toISOString(),sources};
  fs.mkdirSync(paths.root,{recursive:true});const tmp=cacheFile()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(result,null,2));fs.renameSync(tmp,cacheFile());return result;
 }finally{inFlight=false}
}
const stop=new Set('the and for from with that this will says said news rate rates bank central press release policy decision about into after before more than today latest government market markets'.split(' '));
const tokens=s=>new Set(String(s).toLowerCase().match(/[a-z]{3,}/g)?.filter(w=>!stop.has(w))||[]);
export function relatedOfficialRelease(headline,cache=readSourceCache(),now=Date.now()){
 const h=String(headline||'').toLowerCase();const a=tokens(h);if(a.size<5)return null;
 const eligible=s=>{const src=(cache?.sources||[]).find(x=>x.id===s);if(src?.kind==='broadcaster')return false;if(s==='gdacs')return /\b(cyclone|hurricane|typhoon|storm|earthquake|flood|volcano|tsunami)\b/i.test(h);return s==='fed'?/\b(fed|federal reserve|fomc)\b/.test(h):s==='ecb'?/\b(ecb|european central bank|lagarde)\b/.test(h):s==='bls'?/\b(us|u\.s\.|united states|bls|nonfarm)\b/.test(h):s==='nws'?/\b(nws|national weather service)\b/.test(h):false;};
 let best=null,bestOverlap=0;
 for(const s of cache?.sources||[]){
  const age=now-Date.parse(s.successAt);if(!s.ok||!eligible(s.id)||!Number.isFinite(age)||age<0||age>15*60000)continue;
  for(const x of s.items||[]){
   const p=Date.parse(x.publishedAt);if(!Number.isFinite(p)||p>now||now-p>24*3600000)continue;
   const b=tokens(x.title);let overlap=[...b].filter(w=>a.has(w)).length;let ratio=overlap/Math.max(a.size,b.size);if(s.id==='gdacs'){const stormRe=/\b(?:cyclone|hurricane|typhoon)\s+([a-z]{3,})/i;const hs=String(headline).match(stormRe);if(hs){const nm=hs[1].toLowerCase();if(new RegExp('\\b'+nm+'\\b','i').test(x.title)){overlap=Math.max(overlap,5);ratio=Math.max(ratio,0.7)}}}
   if(overlap>=5&&ratio>=0.65&&overlap>bestOverlap){best=x;bestOverlap=overlap}
  }
 }
 return best;
}
export function publicSourceStatus(cache=readSourceCache()){
 return (cache?.sources||[]).map(s=>({id:s.id,ok:s.ok,checkedAt:s.checkedAt,successAt:s.successAt,items:s.items?.length||0,error:s.error||null}));
}
