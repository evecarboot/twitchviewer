// Conservative identity refinement for extracted/candidate headlines. Rules
// are deliberately narrow: strip channel-branding artifacts, split fused
// multi-story fragments keeping the coherent one, drop detached trailing
// noise. NEVER invents or completes text — removal only.
const BRAND_NOISE = /^(?:cna|bbc|dw|cnn|sky|brearsvg|brea\w{0,4}ing|breaking|news)\s*[:|=\\-]?\s+/i;
const alphaWords = (s) => (s.match(/[A-Za-z]{3,}/g) || []).length;
const symbolRatio = (s) => (s.replace(/[A-Za-z0-9\s]/g, '').length) / Math.max(1, s.length);

export function refineHeadlineText(raw) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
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
  // 3) drop detached trailing noise: a final lowercase fragment of 1-2 chars
  //    after mostly-uppercase content (e.g. 'NVIDIA FILES 10-Q hi')
  t = t.replace(/\s+[a-z]{1,2}$/, (m) => {
    const before = t.slice(0, t.length - m.length);
    const ups = (before.match(/[A-Z]/g) || []).length;
    const lows = (before.match(/[a-z]/g) || []).length;
    return ups > lows ? '' : m;
  }).trim();
  // 4) trailing severed punctuation
  t = t.replace(/[\s|,;:.\-–—]+$/, '').trim();
  return t.length >= 12 ? t : null;
}
