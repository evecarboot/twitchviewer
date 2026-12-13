// Deterministic, explainable classification of sanitized OCR text into the
// milestone risk taxonomy, plus entity/region extraction. Every rule is
// transparent keyword/regex evidence — no hidden magic. This is the always-on
// layer; the optional LLM can refine but never replaces it.
import { normalizeText, significantTokens } from './util.mjs';
import { analyzeEnergyEvidence } from './energy-evidence.mjs';
import { parseSecurityIncidentHeadline } from './security-evidence.mjs';

export const TAXONOMY = [
  'central-banks', 'macro-releases', 'geopolitical-sanctions', 'energy-supply',
  'agriculture', 'weather', 'shipping', 'infrastructure', 'corporate-banks', 'tech',
];

// Each rule: tag, weight contribution, human-readable evidence label, pattern.
// Matched against normalized lowercase text.
const RULES = [
  // central banks
  { tag: 'central-banks', w: 3, label: 'central-bank-institution', re: /\b(fed|federal reserve|ecb|european central bank|bank of england|boe|boj|bank of japan|pboc|people s bank|rba|reserve bank|central bank|lagarde|powell|bailey|kuroda|uada|fomc|rate decision|interest rate|rate cut|rate hike|rate hold|monetary policy|qt|quantitative tightening|qe|quantitative easing)\b/ },
  // macro releases
  { tag: 'macro-releases', w: 3, label: 'macro-release-term', re: /\b(cpi|inflation|gdp|payrolls|nonfarm|jobs report|unemployment|retail sales|pmi|pce|deflator|industrial production|housing starts|consumer confidence|trade balance|current account|budget deficit|bond yields?|gilt yields?|cpi data|jobs data|growth data|treasury yields?|treasury bonds?)\b/ },
  // geopolitical / sanctions
  { tag: 'geopolitical-sanctions', w: 3, label: 'geopolitics-sanctions', re: /\b(sanctions?|tariffs?|trade war|export controls?|embargo|invasion|missile|airstrikes?|ceasefire|peace talks|nato|nuclear|troops|military|drone attack|escalation|geopolitical|coup|protests?|unrest|election|referendum|impeach|treasury secretary|secretary of state|foreign minister|cannot sell|oil exports?|houthi|projectile|ballistic)\b/ },
  // energy / supply
  { tag: 'energy-supply', w: 3, label: 'energy-supply-term', re: /\b(opec|crude|brent|wti|oil|oil prices?|oil output|oil production|gas prices?|natural gas|lng|pipeline|refinery|refineries|fuel|petrol|diesel|energy crisis|power grid|blackout|oil spill|strategic petroleum|drop of oil)\b/ },
  // agriculture
  { tag: 'agriculture', w: 2, label: 'agriculture-term', re: /\b(wheat|corn|soybean|rice|grain|harvest|crop|drought|famine|fertilizer|food prices?|food crisis|cattle|cocoa|coffee|sugar)\b/ },
  // weather
  { tag: 'weather', w: 2, label: 'weather-term', re: /\b(hurricane|typhoon|cyclone|storm|floods?|flooding|wildfire|heatwave|heat wave|snowstorm|blizzard|tornado|earthquake|tsunami|volcano|extreme weather|weather warning|met office|evacuat\w+)\b/ },
  // shipping: ACTUAL maritime exposure only — a militant actor's name alone
  // never implies shipping impact (Houthi projectile hitting Riyadh is
  // geopolitical; only vessel/strait/canal/port/freight evidence is shipping)
  { tag: 'shipping', w: 2, label: 'shipping-term', re: /\b(shipping|freight|container|port of|suez|panama canal|red sea|strait of hormuz|tanker|cargo ship|supply chain|logistics|vessels?)\b/ },
  // infrastructure
  { tag: 'infrastructure', w: 2, label: 'infrastructure-term', re: /\b(infrastructure|power outage|grid failure|dam|bridge|collapse|derail|airport closed|railway|cyberattack|cyber attack|hackers?|outage|datacenter|data centre|cable cut)\b/ },
  // corporate / banks
  { tag: 'corporate-banks', w: 2, label: 'corporate-bank-term', re: /\b(earnings|profit warning|bankruptcy|insolven\w+|bailout|bank failure|credit suisse|silicon valley bank|merger|acquisition|takeover|ipo|layoffs|job cuts|restructur\w+|default|downgrade|credit rating|fitch|moody s|s&p global|shares plunge|shares jump|stock plunges|sec files|lawsuit)\b/ },
  // tech
  { tag: 'tech', w: 1, label: 'tech-term', re: /\b(ai |artificial intelligence|semiconductor|chipmaker|chips|nvidia|tsmc|data breach|quantum|spacex|satellite|big tech|antitrust)\b/ },
];

// Entities: institutions, places, instruments. Extraction is evidence-based —
// the exact surface term is kept. Never invent prices or directions.
const ENTITY_PATTERNS = [
  { kind: 'institution', re: /\b(fed|federal reserve|ecb|boe|boj|pboc|rba|fomc|opec|nato|un|imf|world bank|sec|ftc|eu|european commission|white house|downing street|kremlin|treasury)\b/g },
  { kind: 'place', re: /\b(ukraine|russia|china|taiwan|israel|gaza|iran|iraq|syria|saudi arabia|red sea|panama|suez|usa|united states|uk|britain|london|europe|germany|france|japan|india|australia|canada|mexico|brazil|argentina|turkey|south korea|north korea|yemen|lebanon|africa|asia)\b/g },
];

export function classifyText(rawText) {
  const text = ' ' + normalizeText(rawText) + ' ';
  const tags = [];
  const evidence = [];
  let score = 0;
  for (const rule of RULES) {
    if (rule.re.test(text)) {
      tags.push(rule.tag);
      evidence.push(rule.label);
      score += rule.w;
    }
  }
  const entities = [];
  const regions = new Set();
  for (const ep of ENTITY_PATTERNS) {
    const matches = text.matchAll(ep.re);
    for (const m of matches) {
      entities.push({ name: m[0].trim(), kind: ep.kind });
      if (ep.kind === 'place') regions.add(m[0].trim());
    }
  }
  // Topic keyword evidence is necessary but not sufficient for the
  // energy-supply taxonomy. Public-office shutdowns, conservation and rationing
  // mention fuel, but they are demand/policy evidence unless a positive energy
  // production/refining/transport/export/supply subject is actually impaired.
  const energyIdx = tags.indexOf('energy-supply');
  if (energyIdx >= 0) {
    const energy = analyzeEnergyEvidence(rawText);
    if (!energy.supplyLoss && !energy.restoration
      && ['demand-reduction', 'unbound-disruption-word', 'ambiguous-shortage', 'mixed-demand-supply'].includes(energy.status)) {
      tags.splice(energyIdx, 1);
      score -= 3;
      evidence.push('energy-demand-not-supply');
    }
  }
  // dedupe entities
  const seen = new Set();
  const deduped = entities.filter((e) => {
    const k = e.kind + ':' + e.name;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { tags, evidence, score: Math.max(0, score), entities: deduped, regions: [...regions] };
}

// Urgency heuristics: explicit time-critical markers. Breaking/urgent frames
// raise urgency; analytical/evergreen frames lower it.
const URGENCY_HIGH = /\b(breaking|just in|developing|emergency|alert|warning issued|evacuate|explosion|crash|plunge\w*|soar\w*|surge\w*|tumble\w*|collapse\w*)\b/;
const URGENCY_CRITICAL = /\b(emergency (rate )?(cut|hike|meeting)|declares war|nuclear (attack|strike|war|explosion|detonation|meltdown|disaster)|major earthquake|tsunami warning|bank collapse|default imminent|martial law)\b/;
const URGENCY_LOW = /\b(analysis|explainer|interview|documentary|feature|profile|opinion|review|preview|what to watch|inside|ceramics|ancient)\b/;

export function urgencyOf(rawText, classification) {
  const text = ' ' + normalizeText(rawText) + ' ';
  const reasons = [];
  let level = 'low';
  if (URGENCY_CRITICAL.test(text)) { level = 'critical'; reasons.push('critical-keyword'); }
  else if (URGENCY_HIGH.test(text)) { level = 'high'; reasons.push('breaking-keyword'); }
  else if (classification.score >= 3) { level = 'medium'; reasons.push('taxonomy-relevant'); }
  // Explicit named-storm impact claims are potentially high value, but the
  // market meaning layer still fails closed until clause-bound corroboration.
  if (level !== 'critical' && classification.tags.includes('weather')
    && /\b(cyclone|hurricane|typhoon|tropical storm)\s+[a-z]{3,}\b/.test(text)
    && /\b(closes?|closed|shut|reopens?|reopened|interrupts?|interrupted|disrupts?|disrupted|damages?|damaged|destroys?|destroyed)\b/.test(text)
    && /\b(port|refiner(?:y|ies)|oil production|oil output|crops?|rice|wheat|cocoa|coffee|sugar|cotton)\b/.test(text)) {
    level = 'high'; reasons.push('explicit-weather-impact-claim');
  }
  // Explicit attacks involving energy transport/infrastructure are potentially
  // high urgency. Truth and direction remain research-gated; this only controls
  // timeliness, never market exposure.
  if (level !== 'critical' && parseSecurityIncidentHeadline(rawText).isEnergyTransportThreat) {
    level = 'high'; reasons.push('explicit-energy-transport-security-claim');
  }
  if (URGENCY_LOW.test(text) && level !== 'critical') {
    if (level === 'high') { level = 'medium'; reasons.push('evergreen-frame-downgrade'); }
    else if (level === 'medium') { level = 'low'; reasons.push('evergreen-frame'); }
  }
  return { level, reasons };
}

// Relevance for a financial-awareness owner: taxonomy-driven causal exposure.
// Weights are explicit and documented — they are judgment defaults, editable
// via reasoning, not hidden probabilities.
const TAXONOMY_RELEVANCE = {
  'central-banks': 0.95,
  'macro-releases': 0.9,
  'geopolitical-sanctions': 0.8,
  'energy-supply': 0.8,
  'corporate-banks': 0.75,
  'shipping': 0.65,
  'infrastructure': 0.55,
  'agriculture': 0.5,
  'weather': 0.45,
  'tech': 0.5,
};

export function relevanceOf(tags) {
  if (!tags.length) return { relevance: 0.1, basis: 'no-taxonomy-match' };
  const r = Math.max(...tags.map((t) => TAXONOMY_RELEVANCE[t] ?? 0.3));
  return { relevance: r, basis: `max of ${tags.map((t) => `${t}=${TAXONOMY_RELEVANCE[t]}`).join(',')}` };
}

// Time-horizon estimate: how quickly the event type typically plays out for
// exposed assets. Deterministic framing, honestly rough — used in scoring
// metadata and the alert "timeframe" line, never as a trading signal.
export function horizonOf(rawText, tags) {
  const text = ' ' + normalizeText(rawText) + ' ';
  if (/\b(breaking|just in|emergency|live|explosion|crash|earthquake|tsunami warning)\b/.test(text)) {
    return { horizon: 'immediate (minutes-hours)', basis: 'breaking-frame' };
  }
  if (tags.includes('central-banks') || tags.includes('macro-releases')) {
    return { horizon: 'days-weeks (policy/data transmission)', basis: 'macro-transmission-lag' };
  }
  if (tags.includes('geopolitical-sanctions') || tags.includes('energy-supply')) {
    return { horizon: 'days-months (supply/diplomacy dependent)', basis: 'geopolitical-unfold' };
  }
  if (tags.includes('weather')) return { horizon: 'hours-days (event window)', basis: 'weather-event-window' };
  if (tags.includes('corporate-banks') || tags.includes('tech')) {
    return { horizon: 'days-quarters (fundamental repricing)', basis: 'corporate-cycle' };
  }
  return { horizon: 'uncertain', basis: 'no-horizon-evidence' };
}

export { significantTokens };
