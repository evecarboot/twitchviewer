// Strict subject+action evidence for energy-market headlines. Keyword
// co-occurrence is not enough: a shutdown must attach to energy production,
// refining, transport, export or supply infrastructure before it can be a
// supply shock. Fuel conservation/rationing/public-office closures are demand
// or policy responses, not proof that less energy is being produced.
import { evidenceText } from './rate-evidence.mjs';

const norm = (text) => evidenceText(text).toLowerCase();

function commodityOf(h) {
  if (/\b(olive|palm|coconut|soybean|rapeseed|canola|vegetable|cooking)\s+oil\b/.test(h)) return { key: null, asset: null, priceNoun: 'energy prices', supplyNoun: 'energy supply', scarceNoun: 'energy' };
  const refined = /\b(refinery|refineries|fuel|gasoline|diesel|petrol)\b/.test(h);
  const explicitOil = /\b(oil|crude|brent|wti)\b/.test(h);
  const explicitGas = !explicitOil && /\b(natural gas|lng|gas pipeline|gas supply|gas output|gas production)\b/.test(h);
  if (refined) return { key: 'refined', asset: 'refined fuels (gasoline/diesel)', priceNoun: 'fuel prices', supplyNoun: 'fuel supply', scarceNoun: 'fuel' };
  if (explicitOil) return { key: 'oil', asset: 'crude oil', priceNoun: 'crude prices', supplyNoun: 'oil supply', scarceNoun: 'crude' };
  if (explicitGas) return { key: 'gas', asset: 'natural gas', priceNoun: 'gas prices', supplyNoun: 'gas supply', scarceNoun: 'gas' };
  return { key: null, asset: null, priceNoun: 'energy prices', supplyNoun: 'energy supply', scarceNoun: 'energy' };
}

const NO_LOSS_RE = /\b(unaffected|not affected|no (?:material |actual |oil |gas |fuel |output |production |supply )*(?:loss|reduction|disruption|interruption)|without (?:loss|disruption|interruption)|avoids? disruption|averted|output (?:remains|is|stays) (?:unchanged|stable|normal)|continues? (?:normally|operating|running)|remains? (?:open|operational|running))\b/;
const DENIED_RE = /\b(denies|denied|denying|no truth to|rejects? reports?|dismisses? reports?|refutes?)\b/;
const FUTURE_RE = /\b(may|might|could|possibly|potentially|expected to|estimate[sd]?|forecast(?:s|ed)?|project(?:s|ed|ion)?|threatens? to|set to|poised to|considering|weighing|due to close|will close|will resume|will reopen|will restart|due to resume|due to reopen|due to restart|tomorrow|next week|next month|next year)\b/;
const DISRUPTION_RE = /\b(shutdowns?|shut(?:s|down)?|closures?|closed|halts?|halted|disruptions?|outages?|supply cuts?|output cuts?|embargo(?:es|ed)?|blocked|curtail(?:ed|ment)?|suspended|stops?|stopped)\b/;
const RECOVERY_RE = /\b(resumes?|resumed|restarts?|restarted|reopens?|reopened|restored|restores?|returns? online|back online|increases output|production rises|supply increase)\b/;
const DEMAND_RE = /\b(conserve fuel|conserv\w+ fuel|save fuel|saving fuel|fuel conservation|ration(?:ing|ed|s)?(?:\s+fuel)?|reduce[sd]? (?:fuel )?(?:consumption|demand)|demand (?:falls|falling|dropped|drops|weakens)|lower fuel demand|cut(?:ting)? fuel use)\b/;
const PUBLIC_SHUTDOWN_RE = /\b(?:government|govt|public|civil service|offices?|schools?|ministries)\b.{0,45}\b(?:shuts?|shut|shuts? down|closed|closes?|closing|reduced operations|work(?:ing)? fewer hours)\b|\b(?:shuts?|shut|closed|closes?|reduced operations)\b.{0,45}\b(?:government|govt|public|offices?|schools?|ministries)\b/;

const ENERGY_SUBJECT = String.raw`(?:refinery|refineries|oil refinery|gas refinery|oilfield|oil field|gas field|oil terminal|export terminal|lng terminal|pipeline|oil pipeline|gas pipeline|oil production|oil output|crude production|crude output|oil supply|crude supply|oil exports?|crude exports?|gas production|gas output|gas supply|gas exports?|natural gas production|natural gas output|natural gas supply|fuel output|fuel production|fuel supply|energy production|energy output)`;
const LOSS_ACTION = String.raw`(?:shuts? down|shut down|shuts?|shut|closes?|closed|halts?|halted|stops?|stopped|suspends?|suspended|cuts?|reduces?|reduced|blocks?|blocked|disrupts?|disrupted|curtails?|curtailed|outage)`;
const RESTORE_ACTION = String.raw`(?:resumes?|resumed|restarts?|restarted|reopens?|reopened|restores?|restored|returns? online|back online|increases output|production rises|supply increase)`;

function re(s) { return new RegExp(s, 'i'); }

export function analyzeEnergyEvidence(headline) {
  const h = norm(headline);
  const commodity = commodityOf(h);
  const disruptionWord = DISRUPTION_RE.test(h);
  const recoveryWord = RECOVERY_RE.test(h);

  const subjectBeforeLoss = re(`${ENERGY_SUBJECT}.{0,70}\\b${LOSS_ACTION}\\b`).test(h);
  const lossBeforeSubject = re(`\\b${LOSS_ACTION}\\b.{0,55}\\b(?:halts?|cuts?|reduces?|stops?|blocks?|disrupts?)\\b.{0,35}\\b(?:oil|crude|gas|fuel|energy)?\\s*(?:output|production|supply|exports?|shipments?|deliveries|refining|transport)\\b`).test(h);
  const outputObjectLoss = re(`\\b(?:halts?|cuts?|reduces?|stops?|suspends?|blocks?|disrupts?)\\b.{0,35}\\b(?:oil|crude|gas|fuel|energy)?\\s*(?:output|production|supply|exports?|shipments?|deliveries|refining|transport)\\b`).test(h);
  const explicitOutputCut = re(`\\b(?:oil|crude|gas|fuel)\\s+(?:output|production|supply|exports?)\\s+(?:cut|reduced|halted|stopped|suspended|blocked|disrupted)\\b`).test(h);
  const supplyLoss = subjectBeforeLoss || lossBeforeSubject || outputObjectLoss || explicitOutputCut;

  const subjectBeforeRestore = re(`${ENERGY_SUBJECT}.{0,70}\\b${RESTORE_ACTION}\\b`).test(h);
  const restoreBeforeSubject = re(`\\b${RESTORE_ACTION}\\b.{0,55}\\b(?:oil|crude|gas|fuel|energy)?\\s*(?:output|production|supply|exports?|shipments?|deliveries|refining|transport)\\b`).test(h);
  const restoration = subjectBeforeRestore || restoreBeforeSubject;

  const demandReduction = DEMAND_RE.test(h) || (PUBLIC_SHUTDOWN_RE.test(h) && /\b(?:conserve|save|saving|ration)\w*\s+fuel\b|\bfuel\s+(?:conservation|rationing)\b/.test(h));
  const publicShutdown = PUBLIC_SHUTDOWN_RE.test(h);
  const ambiguousShortage = /\b(fuel shortage|shortage of fuel|shortages?|scarcity)\b/.test(h) && !supplyLoss;
  const noLoss = NO_LOSS_RE.test(h);
  const denied = DENIED_RE.test(h);
  const futureOrSpeculative = FUTURE_RE.test(h);
  const mixedDemandSupply = demandReduction && (supplyLoss || restoration);
  const recoveryAfterPast = /\b(resumes?|resumed|restarts?|restarted|reopens?|reopened|restored|restores?|returns? online|back online)\b[^.]{0,60}\b(after|following)\b[^.]{0,80}\b(shutdown|shut down|closure|outage|repairs?|maintenance)\b/.test(h)
    || /\b(after|following)\b[^.]{0,80}\b(shutdown|shut down|closure|outage|repairs?|maintenance)\b[^.]{0,80}\b(resumes?|resumed|restarts?|restarted|reopens?|reopened|restored|restores?|returns? online|back online)\b/.test(h);
  const mixedContinuing = /\b(but|however|despite|while|ongoing|still|remains? (?:closed|shut|blocked)|continues? (?:closed|shut|blocked)|elsewhere)\b/.test(h);
  const materialDemand = demandReduction && /\b(nationwide|across the country|government offices?|public offices?|ministries|rationing|rationed)\b/.test(h);

  let status = 'no-energy-action';
  if (noLoss) status = 'explicit-no-loss';
  else if (denied) status = 'denied';
  else if (mixedDemandSupply) status = 'mixed-demand-supply';
  else if (supplyLoss && restoration) status = 'mixed-restoration-disruption';
  else if (supplyLoss) status = 'supply-loss';
  else if (restoration) status = 'restoration';
  else if (demandReduction) status = 'demand-reduction';
  else if (ambiguousShortage) status = 'ambiguous-shortage';
  else if (disruptionWord) status = 'unbound-disruption-word';
  else if (recoveryWord) status = 'unbound-recovery-word';

  return {
    status,
    commodity,
    supplyLoss,
    restoration,
    demandReduction,
    materialDemand,
    publicShutdown,
    ambiguousShortage,
    disruptionWord,
    recoveryWord,
    noLoss,
    denied,
    futureOrSpeculative,
    mixedDemandSupply,
    recoveryAfterPast,
    mixedContinuing,
  };
}
