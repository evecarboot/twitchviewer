// Conservative semantic evidence extraction for central-bank rate headlines.
// This module is deliberately OCR-aware: it never completes missing numbers,
// never separates fused stories unless a reliable boundary was already found,
// and distinguishes an actual decision from commentary, previews and market
// reaction. It performs removal/analysis only — no invention of facts.

export function evidenceText(text) {
  return String(text || '')
    .replace(/[‘’`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const lower = (text) => evidenceText(text).toLowerCase();

export function isDiagnosticTestMessage(text) {
  const h = lower(text);
  return /^(?:owner\s+)?diagnostic\s+test(?:\s+message)?[.!]?\s*$/.test(h)
    || /^test\s+message[.!]?\s*$/.test(h)
    || /^this\s+is\s+(?:only\s+)?a\s+test[.!]?\s*$/.test(h);
}

// Social/ticker/TV chrome that often gets fused into OCR. These are signals of
// noise, not automatically proof of invalidity; mixed-story logic also requires
// substantive unrelated content around the boundary.
export function overlayNoiseMatch(text) {
  const t = evidenceText(text);
  const patterns = [
    /\blatest\s*news\b/i,
    /\blatestnews\b/i,
    /\byoutube\b/i,
    /\bfacebook\b/i,
    /\binstagram\b/i,
    /\btiktok\b/i,
    /\btwitter\b/i,
    /\bwhatsapp\b/i,
    /\btelegram\b/i,
    /\bcnaasiaftikiok\b/i,
    /\b[a-z]{2,}\d+[a-z0-9]*\b/i,      // compact overlay IDs such as CNQ3
    /\b[a-z]{14,}\b/,                 // concatenated lowercase OCR bleed
  ];
  let best = null;
  for (const re of patterns) {
    const m = t.match(re);
    if (m && (best == null || m.index < best.index)) best = { token: m[0], index: m.index };
  }
  return best;
}

function alphaWordCount(text) {
  return (String(text || '').match(/[A-Za-z]{3,}/g) || []).length;
}

// Detect a fused pair of unrelated stories in one OCR string. Geometry-aware
// extraction is the reliable separation layer; within one unsegmented string we
// fail closed when overlay noise is surrounded by substantive unrelated copy.
export function hasUnreliableMixedStory(text) {
  const t = evidenceText(text);
  if (!t) return false;
  // A reliable OCR/text separator already handled by refineHeadlineText means
  // this is not an unresolved fusion. Without such a separator, overlay noise
  // in the middle of two substantive fragments is unsafe.
  if (/[\\|•]/.test(t)) return false;
  const overlay = overlayNoiseMatch(t);
  if (overlay && overlay.index > 18) {
    const before = t.slice(0, overlay.index);
    const after = t.slice(overlay.index + overlay.token.length);
    if (alphaWordCount(before) >= 5 && alphaWordCount(after) >= 3) return true;
  }
  // The exact failure mode seen on television: a corporate incident narrative
  // followed by a Fed ticker fragment. Even if the overlay token is misread,
  // this structural combination is not a clean central-bank headline.
  const fedIdx = t.search(/\b(?:us\s+)?(?:fed|federal reserve|fomc)\b/i);
  if (fedIdx > 30) {
    const before = t.slice(0, fedIdx).toLowerCase();
    if (/\b(woolworths|incident|investigate|respond|working with|cyberattack|police|hospital)\b/.test(before)
      && alphaWordCount(before) >= 5) return true;
  }
  return false;
}

const FED_RE = /\b(?:us\s+)?(?:fed|federal reserve|fomc)\b/;
const BOE_RE = /\b(?:bank of england|boe)\b/;
const ECB_RE = /\b(?:ecb|european central bank)\b/;
const BOJ_RE = /\b(?:bank of japan|boj)\b/;

function bankOf(h) {
  if (FED_RE.test(h)) return { key: 'fed', name: 'Federal Reserve', currency: 'USD', region: 'US' };
  if (BOE_RE.test(h)) return { key: 'boe', name: 'Bank of England', currency: 'GBP', region: 'UK' };
  if (ECB_RE.test(h)) return { key: 'ecb', name: 'European Central Bank', currency: 'EUR', region: 'euro area' };
  if (BOJ_RE.test(h)) return { key: 'boj', name: 'Bank of Japan', currency: 'JPY', region: 'Japan' };
  return null;
}

function parseNumber(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

// Parse explicit target levels/ranges. Accept both percent signs, one shared
// percent sign, decimals, and the common broadcast phrase "between X and Y".
export function parseRateTargetRange(h) {
  let m = h.match(/\bbetween\s+(\d+(?:\.\d+)?)\s*(?:%|percent)?\s+and\s+(\d+(?:\.\d+)?)\s*(?:%|percent)(?=\W|$)/);
  if (!m) m = h.match(/\bto\s+(\d+(?:\.\d+)?)\s*(?:%|percent)?\s+(?:and|to)\s+(\d+(?:\.\d+)?)\s*(?:%|percent)(?=\W|$)/);
  if (m) {
    const lowerBound = parseNumber(m[1]);
    const upperBound = parseNumber(m[2]);
    if (Number.isFinite(lowerBound) && Number.isFinite(upperBound) && upperBound >= lowerBound) {
      return { lower: lowerBound, upper: upperBound, midpoint: (lowerBound + upperBound) / 2 };
    }
  }
  m = h.match(/\bto\s+(\d+(?:\.\d+)?)\s*(?:%|percent)(?=\W|$)/);
  if (m) {
    const level = parseNumber(m[1]);
    if (Number.isFinite(level)) return { lower: level, upper: level, midpoint: level };
  }
  return null;
}

// Parse the size of a move — never a target level. Bare percentages in a target
// range ("between 4% and 4.25%") are levels, not a 4 percentage-point move.
export function parseRateMoveMagnitude(h) {
  let m = h.match(/\b(?:by|of)\s+(\d+(?:\.\d+)?)\s*(?:percentage points?|percent|bps|basis points?)\b/);
  if (m) {
    const n = parseNumber(m[1]);
    return Number.isFinite(n) ? (/\bbps\b|\bbasis points?\b/.test(m[0]) ? n / 100 : n) : null;
  }
  m = h.match(/\b(\d+(?:\.\d+)?)\s*(?:bps|basis points?)\b/);
  if (m) {
    const n = parseNumber(m[1]);
    return Number.isFinite(n) ? n / 100 : null;
  }
  m = h.match(/\b(\d+(?:\.\d+)?)\s*percentage points?\b/);
  if (m) return parseNumber(m[1]);
  if (/\bquarter[- ]point\b/.test(h)) return 0.25;
  if (/\bhalf[- ](?:a )?point\b|\bhalf a point\b/.test(h)) return 0.5;
  return null;
}

function actionDetails(h) {
  const matches = [];
  const re = /\b(raises|raised|hikes|hiked|cuts|cut|lowers|lowered|holds|held|keeps|kept|leaves|left|maintains|maintained)\s+(?:its\s+|the\s+|interest\s+|policy\s+|benchmark\s+|key\s+|main\s+|bank\s+)*rates?\b/g;
  for (const m of h.matchAll(re)) {
    const verb = m[1];
    const action = /^(raises|raised|hikes|hiked)$/.test(verb) ? 'hike'
      : /^(cuts|cut|lowers|lowered)$/.test(verb) ? 'cut' : 'hold';
    matches.push({ action, verb, index: m.index, text: m[0] });
  }
  // Explicit decision-announcement nouns are direct evidence too, unlike a
  // bare possessive/commentary use such as "Trump attacks the rate hike".
  const announce = h.match(/\b(?:announces|announced|delivers|delivered)\s+(?:a\s+)?(?:interest[- ]rate\s+|rate\s+)?(hike|cut|hold)\b/);
  if (announce) matches.push({ action: announce[1], verb: announce[0], index: announce.index, text: announce[0], announcementNoun: true });
  // Bare noun mentions still matter for conflict detection ("holds ... after
  // rate cut"), even though they are not direct decision evidence by themselves.
  for (const m of h.matchAll(/\b(?:interest[- ]rate|rate)\s+(hike|cut|hold)\b/g)) {
    if (!matches.some((a) => Math.abs(a.index - m.index) < 12)) {
      matches.push({ action: m[1], verb: m[0], index: m.index, text: m[0], nounOnly: true });
    }
  }
  return matches;
}

const PREVIEW_RE = /\b(report\s+due|data\s+due|inflation\s+report\s+due|due\s+(?:today|tomorrow|later|this week)|preview|what\s+to\s+expect|decision\s+expected|expected\s+to|forecast|may\s+|might\s+|could\s+|next\s+(?:week|month)|tomorrow)\b/;
const COMMENTARY_RE = /\b(pushes?\s+back|claims?|accuses?|criticizes?|criticised|criticized|stirs?|angst|says|said|comments?|speech|testifies|speaks|calls\s+for|urges|warns?|warning|trump|warsh)\b/;
const MARKET_REACTION_RE = /\b(price\s+of\s+gold|gold|wall\s+street|stocks?|shares?|equities|bond\s+yields?)\b.{0,80}\b(falls?|fell|falls\s+from|rises?|rose|loses\s+ground|gains?|slips?|drops?)\b|\b(falls?|fell|rises?|rose|loses\s+ground|gains?|slips?|drops?)\b.{0,80}\bafter\b.{0,80}\b(fed|federal\s+reserve|fomc|interest[- ]rate\s+hike|rate\s+hike|raises?\s+interest\s+rates?)\b/;

function syntacticallyIncomplete(h) {
  if (/\bbetween\s*$/.test(h)) return true;
  if (/\b(?:raises?|hikes?|cuts?|lowers?)\s+(?:its\s+|the\s+|interest\s+|policy\s+|benchmark\s+|key\s+)*rates?\s+(?:to|by|at)\s*(?:between\s*)?$/.test(h)) return true;
  if (/\b(?:to|by|and|or|with)\s*$/.test(h) && /\brates?\b/.test(h)) return true;
  return false;
}

// Return a conservative semantic analysis. kind is one of:
// decision | preview | commentary | market-reaction | unclear.
export function analyzeRateHeadline(headline) {
  const original = evidenceText(headline);
  const h = original.toLowerCase();
  const bank = bankOf(h);
  const mixedStory = hasUnreliableMixedStory(original);
  const overlay = overlayNoiseMatch(original);
  const preview = PREVIEW_RE.test(h);
  const commentary = COMMENTARY_RE.test(h);
  const marketReaction = MARKET_REACTION_RE.test(h);
  const actions = actionDetails(h);
  const distinctActions = [...new Set(actions.map((a) => a.action))];
  const incomplete = syntacticallyIncomplete(h);
  const targetRange = parseRateTargetRange(h);
  const magnitudePctPoints = parseRateMoveMagnitude(h);

  let action = null;
  let conflictingActions = false;
  if (distinctActions.length === 1) action = distinctActions[0];
  else if (distinctActions.length > 1) conflictingActions = true;

  // Directness guard: the central bank must be close to the action. This blocks
  // phrases such as "Trump accuses the Fed ... with rate hike" and fragments in
  // which the Fed appears only as background to another story.
  let direct = false;
  if (bank && action) {
    const bankMatch = h.match(bank.key === 'fed' ? FED_RE : bank.key === 'boe' ? BOE_RE : bank.key === 'ecb' ? ECB_RE : BOJ_RE);
    const bankIdx = bankMatch?.index ?? -1;
    direct = actions.some((a) => !a.nounOnly && a.action === action && bankIdx >= 0 && Math.abs(a.index - bankIdx) <= 70);
  }

  // "as expected" is comparison context for an actual decision, not speculation;
  // forward-looking uses are caught by the explicit expected-to/decision patterns.
  const speculative = preview || h.includes('?') || /\b(expected\s+to|expects|forecast|could|may|might|whether|weighs|considers|calls for|urges|rumou?r|pressure|unlikely)\b/.test(h);
  let kind = 'unclear';
  if (preview) kind = 'preview';
  else if (marketReaction) kind = 'market-reaction';
  else if (commentary) kind = 'commentary';
  else if (direct && action && !speculative) kind = 'decision';

  const numericComplete = targetRange != null || magnitudePctPoints != null;
  const strength =
    (bank ? 25 : 0) +
    (direct && action ? 30 : 0) +
    (targetRange ? 25 : magnitudePctPoints != null ? 18 : 0) +
    (incomplete ? -45 : 0) +
    (mixedStory ? -50 : 0) +
    (overlay ? -8 : 0) +
    Math.min(10, alphaWordCount(original));

  return {
    kind,
    bank,
    institution: bank?.key || null,
    action,
    actions,
    conflictingActions,
    direct,
    isDecision: kind === 'decision' && direct && !!action && !conflictingActions && !mixedStory && !incomplete,
    speculative,
    preview,
    commentary,
    marketReaction,
    mixedStory,
    overlayNoise: overlay,
    incomplete,
    completeSyntax: !incomplete,
    targetRange,
    magnitudePctPoints,
    numericComplete,
    strength,
    malformedReason: mixedStory ? 'mixed-story-ocr-fragment' : incomplete ? 'incomplete-rate-action-or-value' : conflictingActions ? 'conflicting-rate-actions' : null,
  };
}
