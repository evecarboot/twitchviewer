// Bounded typed evidence for reported market moves and explicit issuer/sector
// policy changes. The parser binds asset/action in local clauses; it never
// invents index names, companies, magnitudes or causation.
const norm=(s)=>String(s||'').toLowerCase().replace(/[^a-z0-9%\s]/g,' ').replace(/\s+/g,' ').trim();
const DOWN=/\b(plunge|plunges|plunged|falls?|fell|drops?|dropped|slumps?|slumped|slides?|slid|declines?|declined|selloff|sells off)\b/;
const UP=/\b(rall(?:y|ies|ied)|rises?|rose|gains?|gained|jumps?|jumped|climbs?|climbed|surges?|surged)\b/;
const ASSETS=[
 ['stocks',/\b(stocks|equities|shares)\b/,' equities'],
 ['bonds',/\b(bonds|treasuries|gilts)\b/,' bonds'],
 ['gold',/\bgold\b/,' gold'],
 ['oil',/\b(oil|crude|brent|wti)\b/,' crude oil'],
 ['usd',/\b(usd|dollar)\b/,' USD'],
 ['sterling',/\b(sterling|pound)\b/,' sterling'],
 ['yen',/\byen\b/,' yen'],
];
function dirOf(x){const down=DOWN.test(x),up=UP.test(x);return down&&up?'mixed':down?'down':up?'up':null}
export function parseMarketMoveHeadline(headline){
 const h=norm(headline);
 if(/\b(heads for|set for|expected to|forecast|could|may|might|poised to)\b/.test(h)) return {isMarketMove:false,forecastOnly:true,moves:[],reason:null};
 const reason=(h.match(/\b(?:as|after|on)\s+([a-z\s]{4,60})$/)||[])[1]?.trim()||null;
 const clauses=String(headline||"").toLowerCase().split(/,| and | as | after | on /).map(x=>norm(x)).filter(Boolean);
 const moves=[];const seen=new Set();
 for(const c of clauses){
   for(const [key,re,label] of ASSETS){
     if(!re.test(c))continue;const direction=dirOf(c);if(!direction)continue;
     if(!seen.has(key)){seen.add(key);moves.push({asset:key,instrument:label.trim(),direction,clause:c});}
   }
 }
 return {isMarketMove:moves.length>0,moves,reason,forecastOnly:false};
}
function supportClause(clause,m){return new RegExp('\\b'+m.asset+'\\b|'+({stocks:'stocks|equities|shares',bonds:'bonds|treasuries|gilts',oil:'oil|crude|brent|wti',usd:'usd|dollar',sterling:'sterling|pound',gold:'gold',yen:'yen'}[m.asset])).test(clause)&&dirOf(clause)===m.direction}
export function marketMoveClaimSupport(headline,articleText,publishedAt=null,eventObservedAt=null){
 const target=parseMarketMoveHeadline(headline);if(!target.isMarketMove)return target.forecastOnly?{isMarketMove:true,forecastOnly:true,supportedActual:false,supportReason:'forward-looking or incomplete market move'}:null;
 const clauses=String(articleText||'').toLowerCase().split(/[.!?\n;]+| and /).map(norm).filter(Boolean);
 const supported=[],contradictory=[];
 for(const m of target.moves){
   const yes=clauses.some(c=>supportClause(c,m));
   const opposite=clauses.some(c=>new RegExp({stocks:'stocks|equities|shares',bonds:'bonds|treasuries|gilts',oil:'oil|crude|brent|wti',usd:'usd|dollar',sterling:'sterling|pound',gold:'gold',yen:'yen'}[m.asset]).test(c)&&dirOf(c)&&dirOf(c)!==m.direction&&dirOf(c)!=='mixed');
   if(yes)supported.push(m);if(opposite)contradictory.push(m);
 }
 const all=supported.length===target.moves.length&&contradictory.length===0;
 let reasonCorroborated=null;
 if(target.reason){
   const terms=target.reason.split(' ').filter(w=>w.length>3).slice(0,5);
   reasonCorroborated=terms.length>0&&terms.every(w=>String(articleText||'').toLowerCase().includes(w));
 }
 const eday=String(eventObservedAt||'').slice(0,10),pday=String(publishedAt||'').slice(0,10);
 return {isMarketMove:true,moves:target.moves,supportedMoves:supported,contradictory:contradictory.length>0,supportedActual:all,reason:target.reason,reasonCorroborated,dateConsistency:!!(eday&&pday&&eday===pday),supportReason:all?(reasonCorroborated===false?'asset moves corroborated; claimed cause not corroborated':'asset moves corroborated'):contradictory.length?'contradictory asset direction evidence':'one or more claimed asset moves missing or opposite'};
}
export function parseIssuerPolicyHeadline(headline){
 const h=norm(headline);const future=/\b(proposed|proposes|aims to|will raise|plans to|set to|to retain|by fiscal \d{4}|by \d{4})\b/.test(h);
 const issuer=(h.match(/\b(nvidia|apple|microsoft|tesla|amazon|meta|alphabet|google)\b/)||[])[1]||null;
 const security=/\b(security related spending|defen[cs]e spending|military spending)\b/.test(h);
 const ownership=/\b(ownership model|retain ownership|unauthori[sz]ed resale|export control)\b/.test(h);
 if(!issuer&&!security)return null;
 if(!(ownership||security))return null;
 return {isIssuerPolicy:true,actor:issuer||(h.includes('japan')?'japan-government':'government'),kind:security?'security-spending':'ownership-export-control',actual:!future,future,asset:issuer?issuer.toUpperCase():null,sector:security?'security/defense suppliers':null};
}
export function issuerPolicyClaimSupport(headline,articleText){
 const p=parseIssuerPolicyHeadline(headline);if(!p)return null;
 const t=norm(articleText);const actorOk=p.actor==='japan-government'?/\bjapan|government\b/.test(t):t.includes(p.actor);
 const kindOk=p.kind==='security-spending'?/\b(security|defen[cs]e|military)\b/.test(t)&&/\bspending\b/.test(t):/\bownership|resale|export\b/.test(t);
 return {...p,actorBound:actorOk,actionBound:kindOk,supportedActual:p.actual&&actorOk&&kindOk,forecastOnly:p.future,supportReason:!p.actual?'future or proposed policy, not enacted':actorOk&&kindOk?'actor and policy action corroborated':'actor or policy action missing'};
}
