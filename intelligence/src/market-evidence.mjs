// Bounded typed evidence for reported market moves and explicit issuer/sector
// policy changes. The parser binds asset/action in local clauses; it never
// invents index names, companies, magnitudes or causation.
const norm=(s)=>String(s||'').toLowerCase().replace(/[^a-z0-9%\s]/g,' ').replace(/\s+/g,' ').trim();
const DOWN_WORD='plunge|plunges|plunged|falls?|fell|drops?|dropped|slumps?|slumped|slides?|slid|declines?|declined|selloff|sells off';
const UP_WORD='rall(?:y|ies|ied)|rises?|rose|gains?|gained|jumps?|jumped|climbs?|climbed|surges?|surged';
const DOWN=new RegExp('\\b(?:'+DOWN_WORD+')\\b');
const UP=new RegExp('\\b(?:'+UP_WORD+')\\b');
const MOVE_RE=new RegExp('\\b(?:'+DOWN_WORD+'|'+UP_WORD+')\\b','g');
const ASSETS=[
 ['stocks',/\b(stocks|equities|shares)\b/,' equities'],
 ['bonds',/\b(bonds|treasuries|gilts)\b/,' bonds'],
 ['gold',/\bgold\b/,' gold'],
 ['oil',/\b(oil|crude|brent|wti)\b/,' crude oil'],
 ['usd',/\b(usd|dollar)\b/,' USD'],
 ['sterling',/\b(sterling|pound)\b/,' sterling'],
 ['yen',/\byen\b/,' yen'],
];
const ASSET_TEXT=Object.fromEntries(ASSETS.map(([k,re])=>[k,re]));
const ASSET_MATCH=Object.fromEntries(ASSETS.map(([k,re])=>[k,new RegExp(re.source,'g')]));
function dirOf(x){const down=DOWN.test(x),up=UP.test(x);return down&&up?'mixed':down?'down':up?'up':null}
function positions(re,text){const out=[];re.lastIndex=0;let m;while((m=re.exec(text))){out.push({index:m.index,word:m[0]});if(m[0]==='')re.lastIndex++}return out}
function directionOfWord(w){return DOWN.test(w)?'down':UP.test(w)?'up':null}
function beforeTokens(text,index,count=8){return (text.slice(0,index).match(/[a-z]+/g)||[]).slice(-count)}
function disqualifiedMoveClaim(clause,assetIndex,moveIndex,eventObservedAt=null){
 // Modal/future/historical markers make the same words a non-event even when
 // the article itself is published today. This is deliberately conservative.
 if(/\b(expected|expectation|forecast|tomorrow|next week|next month|set to|poised to|likely to)\b/.test(clause))return'modal-or-future';
 if(/\b(yesterday|last year|last week|last month|previously|historic(?:ally)?)\b/.test(clause))return'historical';
 const eventYear=String(eventObservedAt||'').slice(0,4);
 if(eventYear&&/\b(?:19|20)\d{2}\b/.test(clause)){
   const years=clause.match(/\b(?:19|20)\d{2}\b/g)||[];
   if(years.some((y)=>Number(y)<Number(eventYear)))return'historical-year';
 }
 const near=beforeTokens(clause,moveIndex,8);
 const modalWindow=assetIndex<moveIndex?clause.slice(assetIndex,moveIndex):clause.slice(Math.max(0,moveIndex-70),moveIndex);
 const modalNear=/\b(could|may|might|will|would|shall)\b/.test(modalWindow);
 if(modalNear)return'modal-or-future';
 const notAt=near.lastIndexOf('not'),neverAt=near.lastIndexOf('never');
 if((notAt>=0&&notAt>=near.length-5)||(neverAt>=0&&neverAt>=near.length-5)||near.at(-1)==='no'||near.includes('denies')||near.includes('denied')||near.includes('denial'))return'negated';
 return null;
}
function moveEvidenceInClause(clause,asset,eventObservedAt=null){
 const allAssets=[];
 for(const [key,re] of Object.entries(ASSET_MATCH))for(const x of positions(re,clause))allAssets.push({...x,asset:key});
 const movePositions=positions(MOVE_RE,clause);
 const out=[];
 for(const mv of movePositions){
   // Attach each movement word to its nearest recognised asset. This prevents
   // "stocks plunged while bonds rallied" from cross-binding both directions
   // to both assets while still allowing inversion such as "fall in gold".
   const nearAssets=allAssets
     .map((x)=>({...x,distance:Math.abs(mv.index-x.index)}))
     .filter((x)=>x.distance<=60)
     .sort((a,b)=>a.distance-b.distance);
   if(!nearAssets.length)continue;
   const nearest=nearAssets[0];
   if(nearAssets[1]?.distance===nearest.distance&&nearAssets[1].asset!==nearest.asset)continue;
   if(nearest.asset!==asset)continue;
   const direction=directionOfWord(mv.word);if(!direction)continue;
   const disqualified=disqualifiedMoveClaim(clause,nearest.index,mv.index,eventObservedAt);
   out.push({asset,direction,word:mv.word,assetIndex:nearest.index,moveIndex:mv.index,disqualified,affirmative:!disqualified});
 }
 return out;
}
function stem(w){return String(w).replace(/ies$/,'y').replace(/(ing|ed|es|s)$/,'')}
function causalConnector(clause){return/\b(?:as|because|because of|since|after|on|amid|due to|owing to|driven by|caused by|causing|weighed on|pressured by)\b/.test(clause)}
function compatibleDemandObject(clause,reason,asset){
 if(!/\bdemand\b/.test(reason))return true;
 const m=clause.match(/\bdemand for\s+([a-z\s]+?)(?:\s+(?:weakens?|weakened|falls?|fell|drops?|dropped|slows?|slowed)\b|$)/);
 if(!m)return true;
 const object=m[1];
 const relevant={
  oil:['oil','crude','energy','fuel','petroleum','commodity'],
  gold:['gold','metal','commodity','haven'],
  stocks:['equity','equities','stocks','shares','economic','economy'],
  bonds:['bond','bonds','treasuries','gilts','economic','economy'],
  usd:['dollar','usd','currency'],sterling:['sterling','pound','currency'],yen:['yen','currency'],
 }[asset]||['economic','economy'];
 return relevant.some((x)=>object.includes(x));
}
function corroboratesCause(clause,reason,asset){
 const c=norm(clause),r=norm(reason);
 if(!causalConnector(c))return false;
 if(!compatibleDemandObject(c,r,asset))return false;
 const terms=r.split(' ').filter((w)=>w.length>3).slice(0,5).map(stem);
 if(!terms.length)return false;
 const clauseStems=new Set((c.match(/[a-z]{4,}/g)||[]).map(stem));
 return terms.every((w)=>clauseStems.has(w));
}
export function marketMoveSessionContext(text){
 const h=norm(text);
 if(/\bafter[- ]hours?\b|\bpost[- ]market\b|\bextended[- ]hours\b/.test(h))return'after-hours';
 if(/\bpre[- ]market\b|\bpremarket\b|\bbefore the bell\b/.test(h))return'pre-market';
 if(/\bopening auction\b/.test(h))return'opening-auction';
 if(/\bclosing auction\b/.test(h))return'closing-auction';
 if(/\bregular trading\b|\bcash session\b|\bmorning trading\b|\bafternoon trading\b|\bin early trade\b|\bin late trade\b/.test(h))return'regular-intraday-indicative';
 const tm=h.match(/\b(?:at|by)\s+(\d{1,2}(?:\s+\d{2})?\s+(?:a m|p m|am|pm))(?:\s+(et|est|edt|gmt|utc|london time))\b/);
 if(tm)return'timestamp:'+tm[1].replace(/\s+/g,'')+':'+tm[2].replace(/\s+/g,'-');
 return null;
}
export function parseMarketMoveHeadline(headline){
 const h=norm(headline);
 const forecastOnly=/\b(heads for|set for|expected to|forecast|could|may|might|poised to)\b/.test(h);
 let reason=(h.match(/\b(?:as|after|on)\s+([a-z\s]{4,60})$/)||[])[1]?.trim()||null;if(reason&&/^(?:hours?|hours? trading|trading)\b/.test(reason))reason=null;
 const clauses=String(headline||"").toLowerCase().split(/,| and | as | after | on /).map(x=>norm(x)).filter(Boolean);
 const moves=[];const seen=new Set();
 for(const c of clauses){
   for(const [key,re,label] of ASSETS){
     if(!re.test(c))continue;const direction=dirOf(c);if(!direction)continue;
     if(!seen.has(key)){seen.add(key);moves.push({asset:key,instrument:label.trim(),direction,clause:c});}
   }
 }
 return {isMarketMove:moves.length>0,moves,reason,forecastOnly,sessionContext:marketMoveSessionContext(headline)};
}
export function marketMoveClaimSupport(headline,articleText,publishedAt=null,eventObservedAt=null){
 const target=parseMarketMoveHeadline(headline);if(!target.isMarketMove)return target.forecastOnly?{isMarketMove:true,forecastOnly:true,supportedActual:false,supportReason:'forward-looking or incomplete market move'}:null;
 const articleForClauses=String(articleText||'').replace(/a\.m\./gi,'am').replace(/p\.m\./gi,'pm');
 const clauses=articleForClauses.toLowerCase().split(/[.!?\n;]+| and /).map(norm).filter(Boolean);
 const supported=[],contradictory=[],supportingClauses={};
 for(const m of target.moves){
   const yes=[],opposite=[];
   for(const c of clauses){
     const evidence=moveEvidenceInClause(c,m.asset,eventObservedAt);
     if(evidence.some((x)=>x.affirmative&&x.direction===m.direction))yes.push(c);
     if(evidence.some((x)=>x.affirmative&&x.direction!==m.direction&&x.direction!=='mixed'))opposite.push(c);
   }
   if(yes.length){supported.push(m);supportingClauses[m.asset]=yes}
   if(opposite.length)contradictory.push(m);
 }
 let all=supported.length===target.moves.length&&contradictory.length===0;
 const supportingSessions=[];
 for(const cs of Object.values(supportingClauses))for(const c of cs){const sc=marketMoveSessionContext(c);if(sc)supportingSessions.push(sc)}
 let sessionContext=target.sessionContext||null,sessionEvidence='none',sessionMismatch=false;
 if(target.sessionContext){
   if(supportingSessions.includes(target.sessionContext))sessionEvidence='headline-and-article';
   else sessionMismatch=true;
 }else if(supportingSessions.length){
   sessionContext=supportingSessions[0];sessionEvidence='article-only';
 }else sessionMismatch=true;
 if(sessionMismatch)all=false;
 let reasonCorroborated=null;
 if(target.reason){
   reasonCorroborated=target.moves.some((m)=>(supportingClauses[m.asset]||[]).some((c)=>corroboratesCause(c,target.reason,m.asset)));
 }
 const eday=String(eventObservedAt||'').slice(0,10),pday=String(publishedAt||'').slice(0,10);
 return {isMarketMove:true,moves:target.moves,supportedMoves:supported,contradictory:contradictory.length>0,supportedActual:all,sessionContext,sessionEvidence,sessionMismatch,reason:target.reason,reasonCorroborated,dateConsistency:!!(eday&&pday&&eday===pday),supportReason:all?(reasonCorroborated===false?'asset moves corroborated; claimed cause not corroborated':'asset moves corroborated'):sessionMismatch?'missing or mismatched timestamp/session evidence':contradictory.length?'contradictory asset direction evidence':'one or more claimed asset moves missing, non-current, negated or opposite'};
}
export function parseIssuerPolicyHeadline(headline){
 const h=norm(headline);const future=/\b(proposed|proposes|aims to|will (?:raise|adopt|implement|introduce|retain|increase)|plans to|set to|to retain|by fiscal \d{4}|by \d{4})\b/.test(h);
 const issuer=(h.match(/\b(nvidia|apple|microsoft|tesla|amazon|meta|alphabet|google)\b/)||[])[1]||null;
 const security=/\b(security related spending|defen[cs]e spending|military spending)\b/.test(h);
 const ownership=/\b(ownership model|retain ownership|unauthori[sz]ed resale|export control)\b/.test(h);
 if(!issuer&&!security)return null;
 if(!(ownership||security))return null;
 return {isIssuerPolicy:true,actor:issuer||(h.includes('japan')?'japan-government':'government'),kind:security?'security-spending':'ownership-export-control',actual:!future,future,asset:issuer?issuer.toUpperCase():null,sector:security?'security/defense suppliers':null};
}
function issuerObjectBound(sentence,p){
 if(p.kind==='security-spending'){
   const object=/\b(security|defen[cs]e|military)\b/.test(sentence)&&/\bspending\b/.test(sentence);
   if(!object)return false;
   const a=sentence.search(/\b(security|defen[cs]e|military)\b/),b=sentence.indexOf('spending');
   return a>=0&&b>=0&&Math.abs(b-a)<=70;
 }
 return/\b(ownership model|retain ownership|unauthori[sz]ed resale|export control)\b/.test(sentence);
}
function issuerActorBound(sentence,p){
 return p.actor==='japan-government'?/\bjapan\b|\bgovernment\b/.test(sentence):new RegExp('\\b'+p.actor+'\\b').test(sentence);
}
function issuerAffirmativeAction(sentence,p){
 return p.kind==='security-spending'
  ?/\b(raises?|raised|increases?|increased|enacts?|enacted|approves?|approved|adopts?|adopted)\b/.test(sentence)
  :/\b(adopts?|adopted|implements?|implemented|introduces?|introduced|enacts?|enacted|retains?|retained|establishes?|established|imposes?|imposed)\b/.test(sentence);
}
function issuerNegativeOrFuture(sentence){
 return/\b(denies|denied|denial|rejects?|rejected|refuses?|refused|not|never|no|proposed|proposal|plans?\s+to|aims\s+to|will|would|could|may|might|set\s+to|expected\s+to)\b/.test(sentence);
}
export function issuerPolicyClaimSupport(headline,articleText){
 const p=parseIssuerPolicyHeadline(headline);if(!p)return null;
 const sentences=String(articleText||'').toLowerCase().split(/[.!?\n;]+/).map(norm).filter(Boolean);
 const relevant=sentences.filter((s)=>issuerActorBound(s,p)&&issuerObjectBound(s,p));
 const denied=relevant.some((s)=>issuerNegativeOrFuture(s));
 const affirmative=relevant.some((s)=>issuerAffirmativeAction(s,p)&&!issuerNegativeOrFuture(s));
 const actorBound=relevant.length>0;
 const actionBound=affirmative;
 const supportedActual=p.actual&&actorBound&&actionBound&&!denied;
 return {...p,actorBound,actionBound,affirmative,contradictory:denied&&affirmative,supportedActual,forecastOnly:p.future,supportReason:!p.actual?'future or proposed policy, not enacted':denied?'policy action denied, negated or non-current':supportedActual?'actor and policy action affirmatively corroborated':'actor, affirmative action or policy object missing'};
}
