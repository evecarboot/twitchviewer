// Conservative identity refinement for extracted/candidate headlines. Rules
// are deliberately narrow: strip channel-branding artifacts, split fused
// multi-story fragments keeping the coherent one, drop detached trailing
// noise. NEVER invents or completes text — removal only.
import { hasUnreliableMixedStory } from './rate-evidence.mjs';

const BRAND_NOISE = /^(?:cna|bbc|dw|cnn|sky|brearsvg|brea\w{0,4}ing|breaking|news)\s*[:|=\\-]?\s+/i;
const alphaWords = (s) => (s.match(/[A-Za-z]{3,}/g) || []).length;
const symbolRatio = (s) => (s.replace(/[A-Za-z0-9\s]/g, '').length) / Math.max(1, s.length);

// Detached trailing overlay fragments: isolated final initials such as ': W'
// or ' J', compact overlay IDs, and programme/ticker labels. Multi-letter
// legitimate abbreviations (US, UK, EU, UN, SEC, CPI, FOMC) are deliberately
// preserved; removal happens only where the core text is already coherent.
function stripTrailingOverlayFragments(text) {
  let t = text;
  for (let guard = 0; guard < 3; guard++) {
    const before = t;
    if (alphaWords(t) >= 4) {
      t = t.replace(/\s+(?:latest\s*news|latestnews|movers|morning|live)\s*$/i, '').trim();
      t = t.replace(/\s+\b[A-Z]{0,4}NEWS\b\s*$/, '').trim();
      t = t.replace(/[\s:;|-]+\s*[A-Za-z]\s*$/, '').trim();
      t = t.replace(/\s+\b[A-Z]{1,4}\d[A-Z0-9]{0,3}\b\s*$/, '').trim();
    }
    if (t === before) break;
  }
  return t;
}

export function refineHeadlineText(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  // An unsegmented fusion of two substantive stories around social/TV overlay
  // noise is unsafe: there is no reliable boundary from which to keep either
  // story. Geometry separation happens before this function; here we reject.
  if (hasUnreliableMixedStory(t) && !t.includes('\\') && !t.includes('|') && !t.includes('•')) return null;
  // 1) split fused fragments on backslash — keep the most coherent fragment
  if (t.includes('\\')) {
    const parts = t.split('\\').map((p) => p.trim()).filter(Boolean);
    const scored = parts.map((p) => ({p, score: alphaWords(p) - (symbolRatio(p) > 0.25 ? 4 : 0)}));
    scored.sort((a, b) => b.score - a.score || b.p.length - a.p.length);
    if (scored[0] && scored[0].score >= 4) t = scored[0].p;
  }
  // 2) strip leading branding tokens (repeat — banners sometimes stack)
  // BREAKING-anchor: if a breaking tag appears within the first 40 chars but
  // noise precedes it, drop the preceding noise — the anchor is the real start
  const bIdx = t.search(/breaking/i);
  if (bIdx > 0 && bIdx < 40) t = t.slice(bIdx);
  for (let i = 0; i < 3 && BRAND_NOISE.test(t); i++) t = t.replace(BRAND_NOISE, '').trim();
  // strip leading separator debris and OCR-garbage tokens: pure-symbol tokens,
  // underscore runs, isolated single letters/digits — only while they lead the
  // text (never touching interior content)
  for (let guard = 0; guard < 8; guard++) {
    const before = t;
    t = t.replace(/^[|=>\\:,;.'"\s–—-]+/, '').trim();
    // strip leading tokens with NO alphanumeric content at all (pure symbols,
    // underscore runs) — never letters or digits, which may be real content
    t = t.replace(/^[^\sA-Za-z0-9]+\s+/, '').trim();
    if (t === before) break;
  }
  // after debris stripping, retry branding (noise often precedes the brand tag)
  for (let i = 0; i < 3 && BRAND_NOISE.test(t); i++) t = t.replace(BRAND_NOISE, '').trim();
  // detached leading lower-case overlay/country fragments (for example the
  // captured 'fr STOCKS PLUNGE...' bleed) — only before an all-caps headline,
  // never a genuine lowercase first word.
  if (/^[a-z]{1,2}\s+[A-Z][A-Z\s,0-9%&'-]{8,}/.test(t)) t = t.replace(/^[a-z]{1,2}\s+/, '').trim();
  // detached one-digit ticker fragments at the very start (for example the
  // real OCR bleed '4 2 Warsh ...') — never removing a genuine year or quantity
  if (/^\d\s+\d\s+[A-Za-z]{3,}/.test(t)) t = t.replace(/^\d\s+\d\s+/, '').trim();
  // 3) drop detached trailing noise: a final lowercase fragment of 1-2 chars
  //    after mostly-uppercase content (e.g. 'NVIDIA FILES 10-Q hi')
  t = t.replace(/\s+[a-z]{1,2}$/, (m) => {
    const before = t.slice(0, t.length - m.length);
    const ups = (before.match(/[A-Z]/g) || []).length;
    const lows = (before.match(/[a-z]/g) || []).length;
    return ups > lows ? '' : m;
  }).trim();
  // 4) detached trailing broadcast/overlay fragments, then severed punctuation.
  // This preserves interior uncertainty and legitimate abbreviations; it only
  // removes text already detached at the end of an otherwise coherent headline.
  t = stripTrailingOverlayFragments(t);
  // A mixed story can be exposed only after leading debris/branding removal
  // (for example noise before LATESTNEWS). Still reject rather than guessing.
  if (hasUnreliableMixedStory(t)) return null;
  t = t.replace(/[\s|,;:.\-–—]+$/, '').trim();
  return t.length >= 12 ? t : null;
}

export { stripTrailingOverlayFragments };
