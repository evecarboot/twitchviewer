// Bounded venue/instrument-aware market session engine. This is not a universal
// market-open boolean: unsupported assets remain unknown, broker tradability is
// never inferred, and live halts/operational status are always unknown without
// a live authorized venue feed. Calendars are static verified official seeds;
// expired or missing coverage fails closed to unknown rather than extrapolating.
const MINUTE=60000,DAY=86400000;
const fmtCache=new Map();
function formatter(tz){if(!fmtCache.has(tz))fmtCache.set(tz,new Intl.DateTimeFormat('en-US',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}));return fmtCache.get(tz)}
export function zonedParts(input,tz){const d=input instanceof Date?input:new Date(input);const p={};for(const x of formatter(tz).formatToParts(d))if(x.type!=='literal')p[x.type]=x.value;const y=+p.year,m=+p.month,day=+p.day,hour=+p.hour,minute=+p.minute;return{year:y,month:m,day,hour,minute,minutes:hour*60+minute,date:`${y}-${String(m).padStart(2,'0')}-${String(day).padStart(2,'0')}`,weekday:new Date(Date.UTC(y,m-1,day)).getUTCDay()}}
function prov(sourceName,url,scope,coverageThrough=null){return{sourceName,url,scope,coverageThrough,coverageExpiresAt:coverageThrough?coverageThrough+'T23:59:59Z':null}}
const NYSE_PROV=prov('NYSE official holidays/trading hours','https://www.nyse.com/trade/hours-calendars/','NYSE Tape A cash equity holiday calendar 2026-2027, pre-opening/core hours; other NYSE venue sessions not inherited','2027-12-31');
const NASDAQ_PROV={...prov('Nasdaq official trading schedule/alerts','https://www.nasdaq.com/market-activity/stock-market-holiday-schedule','Nasdaq cash equity holiday calendar 2026-2027, regular/extended hours and 23x5 transition notice','2027-12-31'),additionalSources:['https://www.nasdaqtrader.com/TraderNews.aspx?id=ETA2026-77','https://www.nasdaqtrader.com/TraderNews.aspx?id=ETA2026-46']};
const LSE_PROV={...prov('London Stock Exchange official business days','https://www.londonstockexchange.com/en/resources/markets-products/business-days','LSE trading-service business days and holiday half days 2026-2027','2027-12-31'),additionalSources:['https://docs.londonstockexchange.com/sites/default/files/documents/mit201-guide-to-the-trading-system-15-8-20260119_0.pdf']};
const CME_CL_PROV=prov('CME WTI fact card and Globex hours','https://www.cmegroup.com/trading/files/WTI-Fact-Card.pdf','CME/NYMEX CL WTI futures standard Globex week and daily maintenance; product-specific holiday overlay not seeded');
const CME_GC_PROV=prov('CME gold fact card and Globex hours','https://www.cmegroup.com/trading/metals/files/fact-card-gold-futures-options.pdf','COMEX GC gold futures standard Globex week and daily maintenance; product-specific holiday overlay not seeded');
const FX_PROV=prov('BIS foreign-exchange market documentation','https://www.bis.org/publications/project-mariana-cross-border-exchange-wholesale-cbdcs-using-automated-market-makers-final-report.pdf','Decentralized spot FX 24h/5.5d convention; regional session windows are explicitly indicative conventions, never official or broker hours');
const ICE_BRENT_PROV=prov('ICE Brent Crude Futures product specification','https://www.ice.com/products/219/Brent-Crude-Futures','ICE Futures Europe Brent B standard electronic trading hours; exact product holiday overlay not seeded');
const NASDAQ_SYMBOL_PROV=prov('Nasdaq Trader official symbol directory','https://www.nasdaqtrader.com/dynamic/symdir/nasdaqlisted.txt','Static bounded seed of common-stock Nasdaq symbols MSFT/TSLA/NVDA verified from official directory; refresh required before expansion');
const CRYPTO_PROV=prov('generic continuous crypto convention','local-model','Continuous indicative crypto spot convention; no venue-specific interruption or broker availability');

const US_HOLIDAYS=Object.fromEntries(Object.entries({
'2026-01-01':"New Year's Day",'2026-01-19':'Martin Luther King Jr Day','2026-02-16':"Washington's Birthday",'2026-04-03':'Good Friday','2026-05-25':'Memorial Day','2026-06-19':'Juneteenth','2026-07-03':'Independence Day observed','2026-09-07':'Labor Day','2026-11-26':'Thanksgiving Day','2026-12-25':'Christmas Day',
'2027-01-01':"New Year's Day",'2027-01-18':'Martin Luther King Jr Day','2027-02-15':"Washington's Birthday",'2027-03-26':'Good Friday','2027-05-31':'Memorial Day','2027-06-18':'Juneteenth observed','2027-07-05':'Independence Day observed','2027-09-06':'Labor Day','2027-11-25':'Thanksgiving Day','2027-12-24':'Christmas Day observed'}));
const US_EARLY_CLOSE={'2026-11-27':'day after Thanksgiving','2026-12-24':'Christmas Eve','2027-11-26':'day after Thanksgiving'};
const LSE_HOLIDAYS=Object.fromEntries(Object.entries({
'2026-01-01':"New Year's Day",'2026-04-03':'Good Friday','2026-04-06':'Easter Monday','2026-05-04':'Early May Bank Holiday','2026-05-25':'Spring Bank Holiday','2026-08-31':'Summer Bank Holiday','2026-12-25':'Christmas Day','2026-12-28':'Boxing Day substitute',
'2027-01-01':"New Year's Day",'2027-03-26':'Good Friday','2027-03-29':'Easter Monday','2027-05-03':'Early May Bank Holiday','2027-05-31':'Spring Bank Holiday','2027-08-30':'Summer Bank Holiday','2027-12-27':'Christmas Day substitute','2027-12-28':'Boxing Day substitute'}));
const LSE_HALF={'2026-12-24':'Christmas half day','2026-12-31':"New Year's half day",'2027-12-24':'Christmas half day','2027-12-31':"New Year's half day"};

export const MARKET_SESSION_POLICY=Object.freeze({
 providerNeutral:true,
 mappingPolicy:'exact venue/product evidence only; broad asset labels, cash indices, bonds and broker derivatives never inherit unrelated hours',
 calendarUpdatePolicy:'bounded static official-calendar seed; refresh only after checking authoritative venue product scope and dates, never scraping or extrapolating; expired/missing coverage returns unknown',
 liveStatusPolicy:'scheduled state only — live halts, outages and broker tradability remain unknown without authorized live evidence',
});
export const MARKET_INSTRUMENTS=Object.freeze({
'fx-gbpusd-indicative':{label:'GBP/USD spot FX',short:'GBPUSD',assetClass:'fx-spot',venue:'decentralized-global-interbank',productScope:'indicative spot GBP/USD, not broker tradability'},
'nyse-listed-equity':{label:'NYSE-listed equity',short:'NYSE',assetClass:'equity',venue:'NYSE',productScope:'NYSE Tape A cash equity pre-opening/core session; other NYSE venue extended sessions not inherited'},
'nasdaq-listed-equity':{label:'Nasdaq-listed equity',short:'Nasdaq',assetClass:'equity',venue:'Nasdaq',productScope:'Nasdaq cash equity trading sessions'},
'lse-listed-equity':{label:'LSE-listed equity',short:'LSE',assetClass:'equity',venue:'London Stock Exchange',productScope:'LSE order-book cash equity trading services'},
'cme-wti-cl':{label:'NYMEX WTI crude futures (CL)',short:'WTI CL',assetClass:'commodity-future',venue:'CME Globex/NYMEX',productScope:'Light Sweet Crude Oil futures CL'},
'comex-gold-gc':{label:'COMEX gold futures (GC)',short:'Gold GC',assetClass:'commodity-future',venue:'CME Globex/COMEX',productScope:'Gold futures GC'},
'ice-brent-b':{label:'ICE Brent futures (B)',short:'Brent B',assetClass:'commodity-future',venue:'ICE Futures Europe',productScope:'Brent futures B standard hours — holiday overlay incomplete'},
'crypto-indicative':{label:'crypto spot',short:'crypto',assetClass:'crypto',venue:'decentralized/venue-unspecified',productScope:'continuous indicative crypto spot only'},
'cash-index-unverified':{label:'cash equity index',short:'cash index',assetClass:'cash-index',venue:'index-provider-unidentified',productScope:'calculated cash index only — not directly tradable; provider calculation calendar unverified'},
'cfd-broker-unverified':{label:'broker CFD/derivative',short:'broker CFD',assetClass:'cfd-or-broker-derivative',venue:'broker-unidentified',productScope:'broker-specific derivative hours unavailable without authorized broker source'}
});
function base(key,asOf,status,session,extra={}){const inst=MARKET_INSTRUMENTS[key];return{instrumentKey:key,...inst,asOf:new Date(asOf).toISOString(),status,session,scheduled:true,liveOperationalStatus:'unknown',liveHaltStatus:'unknown',nextChangeAt:null,nextOpenAt:null,reason:null,confidence:'medium',coverageStatus:'verified',provenance:null,...extra}}
function weekendOrHolidayEquity(key,local,holidays){const holiday=holidays[local.date];if(holiday)return{kind:'holiday',reason:holiday};if(local.weekday===0||local.weekday===6)return{kind:'weekend',reason:'weekend'};return null}
function evalNyse(key,asOf){const z=zonedParts(asOf,'America/New_York');const coverage=z.year<2026?'missing':z.year>2027?'expired':'verified';if(coverage!=='verified')return base(key,asOf,'unknown',coverage==='expired'?'calendar-expired':'calendar-missing',{reason:coverage==='expired'?'official calendar coverage ends after 2027':'official calendar coverage starts in 2026',coverageStatus:coverage,confidence:'low',provenance:NYSE_PROV});const wh=weekendOrHolidayEquity(key,z,US_HOLIDAYS);if(wh)return base(key,asOf,'closed',wh.kind,{reason:wh.reason,provenance:NYSE_PROV,confidence:'high'});const early=!!US_EARLY_CLOSE[z.date],closeMin=early?780:960,m=z.minutes;
 if(m>=390&&m<570)return base(key,asOf,'closed','pre-opening-order-entry',{reason:'orders may be queued for the opening auction, but NYSE Tape A continuous trading has not begun; off-exchange/broker premarket is not inferred',provenance:NYSE_PROV,confidence:'high'});
 if(m>=570&&m<closeMin)return base(key,asOf,'open',m>=950?'closing-auction':'regular',{reason:early?'early close at 13:00 ET':null,provenance:NYSE_PROV,confidence:'high'});
 return base(key,asOf,'closed','overnight-closed',{reason:'outside NYSE Tape A core session; late-trading sessions of other NYSE venues and broker hours are not inherited',provenance:NYSE_PROV,confidence:'high'})}
function evalNasdaq(key,asOf){
 const z=zonedParts(asOf,'America/New_York');
 if(z.year<2026)return base(key,asOf,'unknown','calendar-missing',{reason:'official calendar coverage starts in 2026',coverageStatus:'missing',confidence:'low',provenance:NASDAQ_PROV});
 if(z.year>2027)return base(key,asOf,'unknown','calendar-expired',{reason:'official calendar coverage ends after 2027',coverageStatus:'expired',confidence:'low',provenance:NASDAQ_PROV});
 const holiday=US_HOLIDAYS[z.date];
 const continuous=z.date>='2026-12-06';
 if((z.weekday===0&&(!continuous||z.minutes<1260))||z.weekday===6||(z.weekday===5&&z.minutes>=1200))return base(key,asOf,'closed','weekend',{reason:'weekend outside 23x5 Nasdaq equity schedule',provenance:NASDAQ_PROV,confidence:'high'});
 if(holiday){
  if(z.minutes>=570&&z.minutes<960)return base(key,asOf,'closed','holiday',{reason:holiday+' — regular session closed',provenance:NASDAQ_PROV,confidence:'high'});
  return base(key,asOf,'unknown','holiday-extended-hours-unverified',{reason:holiday+'; exact overnight/holiday extended schedule not statically seeded',coverageStatus:'partial',provenance:NASDAQ_PROV,confidence:'low'});
 }
 const early=!!US_EARLY_CLOSE[z.date],closeMin=early?780:960,postEnd=early?1020:1200,m=z.minutes;
 if(continuous&&(m>=1260||m<240))return base(key,asOf,'open','overnight',{reason:'23x5 overnight session introduced 2026-12-06',provenance:NASDAQ_PROV,confidence:'medium'});
 if(m>=240&&m<570)return base(key,asOf,'open','pre-market',{provenance:NASDAQ_PROV,confidence:'high'});
 if(m>=570&&m<closeMin)return base(key,asOf,'open',m>=950?'closing-auction':'regular',{reason:early?'early close at 13:00 ET':null,provenance:NASDAQ_PROV,confidence:'high'});
 if(m>=closeMin&&m<postEnd)return base(key,asOf,'open','post-market',{reason:early?'early-close post session':null,provenance:NASDAQ_PROV,confidence:'high'});
 if(continuous)return base(key,asOf,'closed','daily-maintenance',{reason:'20:00-21:00 ET industry pause/processing window',provenance:NASDAQ_PROV,confidence:'medium'});
 return base(key,asOf,'closed','overnight-closed',{reason:'outside pre-2026-12-06 Nasdaq extended sessions',provenance:NASDAQ_PROV,confidence:'high'});
}
function evalLse(key,asOf){
 const z=zonedParts(asOf,'Europe/London');
 if(z.year<2026)return base(key,asOf,'unknown','calendar-missing',{reason:'official calendar coverage starts in 2026',coverageStatus:'missing',confidence:'low',provenance:LSE_PROV});
 if(z.year>2027)return base(key,asOf,'unknown','calendar-expired',{reason:'official calendar coverage ends after 2027',coverageStatus:'expired',confidence:'low',provenance:LSE_PROV});
 const wh=weekendOrHolidayEquity(key,z,LSE_HOLIDAYS);
 if(wh)return base(key,asOf,'closed',wh.kind,{reason:wh.reason,provenance:LSE_PROV,confidence:'high'});
 const half=!!LSE_HALF[z.date],closeMin=half?750:990,m=z.minutes;
 if(m>=470&&m<480)return base(key,asOf,'open','opening-auction',{reason:'instrument-level auction timing can vary; bounded order-book approximation',provenance:LSE_PROV,confidence:'medium'});
 if(m>=480&&m<closeMin)return base(key,asOf,'open','regular',{reason:half?'holiday half day — closing process commences 12:30 London':null,provenance:LSE_PROV,confidence:'high'});
 if(m>=closeMin&&m<closeMin+10)return base(key,asOf,'open',half?'closing-process-early-close':'closing-auction',{reason:'exact instrument auction timing can vary',provenance:LSE_PROV,confidence:'medium'});
 return base(key,asOf,'closed','outside-trading-services',{provenance:LSE_PROV,confidence:'high'});
}
function evalFx(key,asOf){
 const ny=zonedParts(asOf,'America/New_York');
 const weekend=ny.weekday===6||(ny.weekday===0&&ny.minutes<1020)||(ny.weekday===5&&ny.minutes>=1020);
 if(weekend)return base(key,asOf,'closed','weekend',{reason:'indicative global spot FX weekend closure from Friday 17:00 New York to Sunday 17:00 New York',provenance:FX_PROV,coverageStatus:'indicative-convention',confidence:'medium'});
 const t=zonedParts(asOf,'Asia/Tokyo'),sy=zonedParts(asOf,'Australia/Sydney'),l=zonedParts(asOf,'Europe/London'),active=[];
 if((sy.minutes>=420&&sy.minutes<960)||(t.minutes>=540&&t.minutes<1080))active.push('asia');
 if(l.minutes>=480&&l.minutes<1020)active.push('london');
 if(ny.minutes>=480&&ny.minutes<1020)active.push('new-york');
 const session=active.length>1?active.slice(-2).join('-')+'-overlap':active[0]||'off-hours-indicative';
 return base(key,asOf,'open',session,{reason:'decentralized indicative global week; regional windows are liquidity conventions, not broker hours or an official opening/closing schedule',provenance:FX_PROV,coverageStatus:'indicative-convention',confidence:'medium'});
}
function evalCmeFuture(key,asOf,gold=false){
 const z=zonedParts(asOf,'America/New_York'),provx=gold?CME_GC_PROV:CME_CL_PROV;
 const closeMin=gold?1020:1035,openMin=1080;
 const weekend=z.weekday===6||(z.weekday===0&&z.minutes<openMin)||(z.weekday===5&&z.minutes>=closeMin);
 if(weekend)return base(key,asOf,'closed','weekend',{reason:'CME Globex weekend closure',provenance:provx,coverageStatus:'partial',confidence:'high'});
 if(US_HOLIDAYS[z.date])return base(key,asOf,'unknown','holiday-coverage-missing',{reason:US_HOLIDAYS[z.date]+'; exact product-specific CME holiday hours were not seeded',coverageStatus:'missing',confidence:'low',provenance:provx});
 if(z.minutes>=closeMin&&z.minutes<openMin)return base(key,asOf,'closed','daily-maintenance',{reason:gold?'daily 17:00-18:00 ET maintenance break':'daily 17:15-18:00 ET maintenance break',provenance:provx,coverageStatus:'partial',confidence:'high'});
 return base(key,asOf,'open','globex-regular',{reason:'standard CME Globex schedule; holiday overlay incomplete',provenance:provx,coverageStatus:'partial',confidence:'medium'});
}
function evalVenue(key,asOf){
 if(key==='fx-gbpusd-indicative')return evalFx(key,asOf);
 if(key==='nyse-listed-equity')return evalNyse(key,asOf);
 if(key==='nasdaq-listed-equity')return evalNasdaq(key,asOf);
 if(key==='lse-listed-equity')return evalLse(key,asOf);
 if(key==='cme-wti-cl')return evalCmeFuture(key,asOf,false);
 if(key==='comex-gold-gc')return evalCmeFuture(key,asOf,true);
 if(key==='ice-brent-b'){
  const z=zonedParts(asOf,'Europe/London');
  const weekend=z.weekday===6||(z.weekday===0&&z.minutes<1380)||(z.weekday===5&&z.minutes>=1380);
  if(weekend)return base(key,asOf,'closed','weekend',{reason:'ICE Brent weekend closure after Friday 23:00 London until Sunday 23:00 London',provenance:ICE_BRENT_PROV,coverageStatus:'partial',confidence:'high'});
  if(LSE_HOLIDAYS[z.date])return base(key,asOf,'unknown','holiday-coverage-missing',{reason:LSE_HOLIDAYS[z.date]+'; exact ICE Brent product holiday hours were not seeded',coverageStatus:'missing',confidence:'low',provenance:ICE_BRENT_PROV});
  if((z.weekday===0&&z.minutes>=1350&&z.minutes<1380)||(z.weekday>=2&&z.weekday<=5&&z.minutes>=45&&z.minutes<60))return base(key,asOf,'closed','pre-open',{reason:'ICE Brent pre-open; no order matching',provenance:ICE_BRENT_PROV,coverageStatus:'partial',confidence:'medium'});
  if(((z.weekday>=1&&z.weekday<=4)&&z.minutes>=1380)||((z.weekday>=2&&z.weekday<=5)&&z.minutes<45))return base(key,asOf,'closed','daily-maintenance',{reason:'daily 23:00-01:00 London closed/maintenance window',provenance:ICE_BRENT_PROV,coverageStatus:'partial',confidence:'high'});
  return base(key,asOf,'open','ice-electronic-regular',{reason:'standard ICE Brent electronic hours; holiday overlay incomplete',provenance:ICE_BRENT_PROV,coverageStatus:'partial',confidence:'medium'});
 }
 if(key==='cash-index-unverified')return base(key,asOf,'unknown','cash-index-calendar-unverified',{reason:'cash indices are calculated benchmarks rather than directly tradable venues; exact provider calculation scope/calendar not verified',coverageStatus:'missing',confidence:'low',provenance:null});
 if(key==='cfd-broker-unverified')return base(key,asOf,'unknown','broker-hours-unverified',{reason:'CFD/broker-specific hours require an authorized broker-specific source; never inferred from underlying market hours',coverageStatus:'missing',confidence:'low',provenance:null});
 if(key==='crypto-indicative')return base(key,asOf,'open','continuous-indicative',{reason:'continuous indicative crypto spot convention; venue interruptions unknown',provenance:CRYPTO_PROV,coverageStatus:'indicative-convention',confidence:'medium'});
 return {instrumentKey:key||null,asOf:new Date(asOf).toISOString(),status:'unknown',session:'unsupported-instrument',scheduled:false,liveOperationalStatus:'unknown',liveHaltStatus:'unknown',nextChangeAt:null,nextOpenAt:null,reason:'unsupported or venue-unidentified asset; no inherited market hours',confidence:'low',coverageStatus:'missing',provenance:null};
}
export function assessMarketSession(instrumentKey,asOf=new Date()){
 const first=evalVenue(instrumentKey,asOf);
 if(first.status==='unknown'||first.instrumentKey==='crypto-indicative')return first;
 const start=new Date(asOf),key=first.status+':'+first.session,needOpen=first.status!=='open';
 // All seeded session boundaries are five-minute aligned. Scan coarsely for
 // bounded cost, then refine inside the preceding five-minute bucket exactly.
 for(let i=1;i<=10*24*12;i++){
  const coarseAt=new Date(start.getTime()+i*5*MINUTE);
  const xc=evalVenue(instrumentKey,coarseAt);
  const coarseKey=xc.status+':'+xc.session;
  const changed=coarseKey!==key&&!first.nextChangeAt;
  const opened=first.status!=='open'&&!first.nextOpenAt&&xc.status==='open';
  if(!changed&&!opened)continue;
  for(let back=4;back>=0;back--){
   const at=new Date(coarseAt.getTime()-back*MINUTE),x=evalVenue(instrumentKey,at);
   if(changed&&!first.nextChangeAt&&(x.status+':'+x.session)!==key)first.nextChangeAt=at.toISOString();
   if(opened&&first.status!=='open'&&!first.nextOpenAt&&x.status==='open')first.nextOpenAt=at.toISOString();
  }
  if(xc.status==='unknown')break; // do not skip over unverified holiday/coverage gaps and invent a later open
  if(first.nextChangeAt&&(!needOpen||first.nextOpenAt))break;
 }
 return first;
}
export const VERIFIED_NASDAQ_SYMBOLS=Object.freeze({MSFT:{company:'Microsoft Corporation',venueKey:'nasdaq-listed-equity',provenance:NASDAQ_SYMBOL_PROV},TSLA:{company:'Tesla, Inc.',venueKey:'nasdaq-listed-equity',provenance:NASDAQ_SYMBOL_PROV},NVDA:{company:'NVIDIA Corporation',venueKey:'nasdaq-listed-equity',provenance:NASDAQ_SYMBOL_PROV}});
export function resolveMarketInstruments(text){
 const t=' '+String(text||'').toLowerCase()+' ',out=new Set();
 if(/\b(gbp\s*\/\s*usd|gbpusd|cable|sterling\/dollar|pound\/dollar)\b/.test(t))out.add('fx-gbpusd-indicative');
 if(/\b(nyse\s*[:#-]?\s*[a-z]{1,5}|nyse[- ]listed)\b/.test(t))out.add('nyse-listed-equity');
 if(/\b(nasdaq\s*[:#-]?\s*[a-z]{1,5}|nasdaq[- ]listed)\b/.test(t))out.add('nasdaq-listed-equity');
 const resolvedTokens=new Set(t.match(/[a-z0-9.]+/g)||[]);for(const sym of Object.keys(VERIFIED_NASDAQ_SYMBOLS))if(resolvedTokens.has(sym.toLowerCase()))out.add('nasdaq-listed-equity');
 if(/\b(lse\s*[:#-]?\s*[a-z0-9.]{1,8}|london stock exchange)\b/.test(t)||/\b[a-z0-9]{1,6}\.l\b/.test(t))out.add('lse-listed-equity');
 if(/\bnymex\s+(?:wti\s+)?crude\b/.test(t)||/\bcme\s+wti\b/.test(t)||/\bnymex\s+wti\b/.test(t)||/\bcl\s+futures?\b/.test(t))out.add('cme-wti-cl');
 if(/\bcomex\s+gold\b/.test(t)||/\bgc\s+futures?\b/.test(t))out.add('comex-gold-gc');
 if(/\bice\s+brent\b/.test(t)||/\bbrent\s+b\s+futures?\b/.test(t))out.add('ice-brent-b');
 if(/\b(bitcoin|ethereum|ether|crypto(?:currency)?)\b/.test(t))out.add('crypto-indicative');
 if(/\b(s&p\s*500|spx|ftse\s*100|nasdaq\s*100|dow jones)\b/.test(t)&&!/\bfutures?\b/.test(t))out.add('cash-index-unverified');
 if(/\b(cfd|spread\s*bet|broker[- ]specific)\b/.test(t))out.add('cfd-broker-unverified');
 return [...out];
}
export function sessionsForText(text,asOf=new Date()){return resolveMarketInstruments(text).map((k)=>assessMarketSession(k,asOf))}
const coverageCache=new Map();
export function marketSessionCoverage(asOf=new Date()){
 const minuteAsOf=new Date(Math.floor(new Date(asOf).getTime()/MINUTE)*MINUTE).toISOString();
 if(coverageCache.has(minuteAsOf))return coverageCache.get(minuteAsOf);
 const keys=Object.keys(MARKET_INSTRUMENTS),rows=keys.map((k)=>assessMarketSession(k,minuteAsOf));
 const result={asOf:minuteAsOf,policy:MARKET_SESSION_POLICY,supported:keys.filter((k)=>!['cash-index-unverified','cfd-broker-unverified'].includes(k)),explicitlyUnsupported:['cash-index-unverified','cfd-broker-unverified'],unknownAssetsPolicy:'unsupported or venue-unidentified assets never inherit equity/FX/futures hours',liveOperationalStatus:'unknown for every venue absent live authorized evidence',sessions:rows.map((x)=>({instrumentKey:x.instrumentKey,short:x.short,status:x.status,session:x.session,nextChangeAt:x.nextChangeAt,nextOpenAt:x.nextOpenAt,coverageStatus:x.coverageStatus,confidence:x.confidence,reason:x.reason,provenance:x.provenance?{sourceName:x.provenance.sourceName,url:x.provenance.url,scope:x.provenance.scope,coverageThrough:x.provenance.coverageThrough||null,additionalSources:x.provenance.additionalSources||[]}:null}))};
 coverageCache.clear();coverageCache.set(minuteAsOf,result);
 return result;
}
export function sessionContextForEvent(ev,asOf=new Date()){
 const keys=resolveMarketInstruments(ev?.canonicalHeadline||'');
 return keys.map((k)=>assessMarketSession(k,asOf));
}
export function compactSessionNote(sessions,{max=72}={}){
 const relevant=(sessions||[]).filter((x)=>x.status==='closed'||x.status==='unknown'||/maintenance|holiday|weekend/.test(x.session||''));
 if(!relevant.length)return'';
 const parts=[];
 for(const x of relevant.slice(0,2)){
  if(x.status==='closed')parts.push(`${x.short} closed — reopening reaction possible`);
  else if(x.status==='unknown')parts.push(`${x.short} hours unknown`);
  else parts.push(`${x.short} ${x.session}`);
 }
 const out=parts.join('; ');
 if(out.length<=max)return out;
 return parts[0]&&parts[0].length<=max?parts[0]:'';
}
function validTime(x){const t=Date.parse(x||'');return Number.isFinite(t)?new Date(t).toISOString():null}
// Timing evidence is deliberately separated. Observation and delivery times are
// system evidence; occurrence time is only populated when upstream evidence is
// exact. A publication/observation date is never converted into an occurrence time.
export function eventSessionTiming(ev,deliveryAt=new Date()){
 const text=ev?.canonicalHeadline||'';
 const keys=resolveMarketInstruments(text);
 const occurrenceAt=validTime(ev?.eventOccurrenceAt||ev?.occurrenceAt||null);
 const observationAt=validTime(ev?.createdAt||ev?.lastSeenAt||null);
 const deliveryTime=validTime(deliveryAt)||new Date().toISOString();
 return{
  occurrenceAt,
  occurrenceTimeBasis:occurrenceAt?'exact-upstream-evidence':'unavailable-not-inferred',
  observationAt,
  deliveryAt:deliveryTime,
  instruments:keys,
  atOccurrence:occurrenceAt?keys.map((k)=>assessMarketSession(k,occurrenceAt)):null,
  atObservation:observationAt?keys.map((k)=>assessMarketSession(k,observationAt)):null,
  atDelivery:keys.map((k)=>assessMarketSession(k,deliveryTime)),
 };
}
