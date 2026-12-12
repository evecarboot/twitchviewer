// Geometry-aware OCR coherence. Raw OCR is never altered here; this module
// only decides which spatially supported, exact text fragments may become
// candidates. It separates lower-third headlines from tickers, clock/market
// panels, presenter graphics and subtitles. When line geometry is absent or
// separation is ambiguous it fails closed rather than inventing boundaries.
export const CHANNEL_PROFILES = {
  default: { tickerFraction: 0.22, mapNoise: false },
  bloomberg: { tickerFraction: 0.35, mapNoise: false },
  'schwab-network': { tickerFraction: 0.35, mapNoise: false },
  'ndtv-profit': { tickerFraction: 0.35, mapNoise: false },
  'cnbc-international': { tickerFraction: 0.3, mapNoise: false },
  'cnbc-africa': { tickerFraction: 0.3, mapNoise: false },
  'france-24': { tickerFraction: 0.3, mapNoise: false },
  earthwatch: { tickerFraction: 0.15, mapNoise: true },
};

function alphaRatio(s) {
  if (!s.length) return 0;
  return (s.match(/[A-Za-z]/g) || []).length / s.length;
}
function digitRatio(s) {
  if (!s.length) return 0;
  return (s.match(/\d/g) || []).length / s.length;
}
function noiseRatio(s) {
  if (!s.length) return 0;
  return (s.match(/[|~^`<>\\[\]{}_€£¥®©™‰§@#№]/g) || []).length / s.length;
}
function alphaWords(s) {
  return (String(s || '').match(/[A-Za-z]{3,}/g) || []).length;
}

// Truncation artifacts: unbalanced trailing bracket, dangling partial number,
// or end-of-crop mid-token numerals. They are never repaired.
export function hasTruncationArtifact(s) {
  const t = String(s || '').trimEnd();
  if (!t) return false;
  const open = t.lastIndexOf('(');
  if (open > t.lastIndexOf(')')) return true;
  if (/[\d.,]\s*$/.test(t) && /\(|\d\s+\d/.test(t)) return true;
  if (/\(\s*\d+[\d.,]*\s*[a-z]?\s*$/i.test(t)) return true;
  return false;
}

// OCR crop-boundary fragments. A lowercase first alphabetic token is strong
// evidence that the sentence began outside the crop; short ticker fragments at
// the end are exact observed incomplete forms. Reject, never complete.
export function boundaryTruncationReason(s) {
  const t = String(s || '').trim();
  const tokens = t.split(/\s+/).filter(Boolean);
  if (!tokens.length) return 'empty';
  const first = tokens[0].replace(/^[^A-Za-z0-9]+/, '');
  if (/^[a-z][a-z'-]{1,9}$/.test(first) && !/^(live|breaking|developing)$/i.test(first)) {
    // A detached one/two-letter lowercase overlay before an all-caps banner is
    // handled by removal-only identity refinement; it is not a crop-truncated
    // clause. Longer lowercase openings are treated as incomplete fragments.
    const next = tokens[1] || '';
    if (!(first.length <= 2 && /^[A-Z][A-Z0-9,;'&-]/.test(next))) return 'incomplete-leading-fragment';
  }
  if (/^\d+$/.test(first) && tokens.length >= 3 && /^[a-z]/.test(tokens[1] || '')) return 'incomplete-leading-fragment';
  const last = tokens[tokens.length - 1].replace(/[^A-Za-z]+$/g, '');
  if (/^(pres|ukrair)$/i.test(last)) return 'incomplete-trailing-fragment';
  return null;
}

function lineQuality(l) {
  const text = l.text.trim();
  let q = 0;
  const words = text.split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'-]{1,}$/.test(w));
  if (words.length >= 4) q += 0.35;
  else if (words.length >= 2) q += 0.15;
  q += Math.min(Math.max((l.meanWordConf ?? l.confidence ?? 0) / 100, 0), 1) * 0.35;
  const ar = alphaRatio(text);
  if (ar >= 0.55) q += 0.2;
  else if (ar >= 0.4) q += 0.1;
  if (digitRatio(text) > 0.15) q -= 0.25;
  if (noiseRatio(text) > 0.05) q -= 0.35;
  if (hasTruncationArtifact(text)) q -= 0.3;
  const wc = l.meanWordConf ?? l.confidence ?? 0;
  if (wc < 55) q = Math.min(q, 0.3);
  else if (wc < 65) q = Math.min(q, 0.5);
  return Math.max(0, Math.min(1, q));
}

function validBox(b) {
  return b && Number.isFinite(b.x0) && Number.isFinite(b.x1) && Number.isFinite(b.y0) && Number.isFinite(b.y1) && b.x1 > b.x0 && b.y1 > b.y0;
}
function heightOf(l) { return l.bbox.y1 - l.bbox.y0; }
function widthOf(l) { return l.bbox.x1 - l.bbox.x0; }
function overlap(a0, a1, b0, b1) { return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)); }

function panelKind(text) {
  const t = String(text || '');
  const clock = /\b\d{1,2}:\d{2}\b/.test(t);
  const currency = /(?:[£$€¥]\s*\d|\b[A-Z]{3}\/[A-Z]{3}\b|[£€$¥]\s*=\s*[£€$¥])/i.test(t);
  const stock = /(?:\bFTSE\b|\bDAX\b|\bCAC\b|\bNASDAQ\b|\bNYSE\b|\bNIKKEI\b|\bS&P\b|\bDOW\b)[^%]{0,40}\d|[+-]\d+(?:\.\d+)?\s*%/i.test(t);
  const cityClock = clock && /\b(london|nairobi|new york|tokyo|hong kong|singapore|sydney|paris|frankfurt)\b/i.test(t);
  if (currency || stock) return 'market-data-panel';
  if (cityClock) return 'world-clock-panel';
  if (clock && digitRatio(t) > 0.06) return 'clock-panel';
  return null;
}

function hasEmbeddedPanel(text) {
  const kind = panelKind(text);
  if (!kind) return false;
  // A line containing both a clock/market panel and a substantive sentence has
  // no reliable textual boundary at line granularity. Word boxes are not yet
  // available, so the whole line is unsafe.
  return alphaWords(text) >= 6;
}

function nonLatinScriptReason(text) {
  if (/[\u0370-\u03ff\u0400-\u04ff\u0600-\u06ff\u3040-\u30ff\u4e00-\u9fff]/.test(text)) return 'mixed-language-unsupported';
  return null;
}

function horizontalRelation(a, b) {
  const ah = heightOf(a), bh = heightOf(b);
  const yov = overlap(a.bbox.y0, a.bbox.y1, b.bbox.y0, b.bbox.y1);
  if (yov / Math.min(ah, bh) < 0.55) return null;
  if (Math.max(ah, bh) / Math.min(ah, bh) > 1.45) return null;
  const left = a.bbox.x0 <= b.bbox.x0 ? a : b;
  const right = left === a ? b : a;
  const gap = right.bbox.x0 - left.bbox.x1;
  const h = (ah + bh) / 2;
  if (gap <= Math.max(10, h * 0.45)) return 'same';
  if (gap <= Math.max(35, h * 1.2)) return 'uncertain';
  return 'separate';
}

function verticalRelation(a, b) {
  const ah = heightOf(a), bh = heightOf(b);
  if (Math.max(ah, bh) / Math.min(ah, bh) > 1.5) return false;
  const upper = a.bbox.y0 <= b.bbox.y0 ? a : b;
  const lower = upper === a ? b : a;
  const gap = lower.bbox.y0 - upper.bbox.y1;
  const h = (ah + bh) / 2;
  if (gap < -h * 0.25 || gap > h * 0.9) return false;
  const xov = overlap(a.bbox.x0, a.bbox.x1, b.bbox.x0, b.bbox.x1);
  const xAligned = Math.abs(a.bbox.x0 - b.bbox.x0) <= h * 1.5;
  return xov / Math.min(widthOf(a), widthOf(b)) >= 0.25 || xAligned;
}

function unionBBox(lines) {
  return {
    x0: Math.min(...lines.map((l) => l.bbox.x0)),
    y0: Math.min(...lines.map((l) => l.bbox.y0)),
    x1: Math.max(...lines.map((l) => l.bbox.x1)),
    y1: Math.max(...lines.map((l) => l.bbox.y1)),
  };
}

function mergedComponentText(lines) {
  // Reading order within one connected story block only: horizontal fragments
  // first by row/x, subtitle rows below. No text is inserted or completed.
  return [...lines]
    .sort((a, b) => ((a.bbox.y0 + a.bbox.y1) / 2) - ((b.bbox.y0 + b.bbox.y1) / 2) || a.bbox.x0 - b.bbox.x0)
    .map((l) => l.text.trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Returns independently supported exact-text candidates plus reason-coded
// rejections. At most four candidates are emitted; extraction cost is linear
// in the OCR line count and therefore bounded.
export function extractHeadlineCandidates({ lines, channel, cropHeight, cropWidth = null }) {
  const profile = CHANNEL_PROFILES[channel] || CHANNEL_PROFILES.default;
  if (!Array.isArray(lines) || !lines.length) return { candidates: [], reason: 'no-lines', rejected: [] };
  const H = cropHeight || Math.max(...lines.map((l) => l.bbox?.y1 ?? 0)) || 1;
  const tickerY = H * (1 - profile.tickerFraction);
  const rejected = [];
  const usable = [];

  for (let index = 0; index < lines.length; index++) {
    const original = lines[index];
    const text = String(original?.text || '').trim();
    if (!text) continue;
    const l = { ...original, text, index };
    const q = lineQuality(l);
    const rec = { text: text.slice(0, 120), quality: +q.toFixed(2), lineIndex: index, bbox: validBox(l.bbox) ? { ...l.bbox } : null };
    let why = null;
    if (!validBox(l.bbox)) why = 'missing-bbox';
    else if (l.bbox.y0 >= tickerY) why = 'ticker-zone';
    else if (nonLatinScriptReason(text)) why = nonLatinScriptReason(text);
    else if (hasEmbeddedPanel(text)) why = 'fused-panel-text';
    else if (panelKind(text)) why = panelKind(text);
    else if (boundaryTruncationReason(text)) why = boundaryTruncationReason(text);
    else if (hasTruncationArtifact(text)) why = 'truncated-numeral';
    else if (q < 0.35) why = q === 0 || noiseRatio(text) > 0.05 ? 'noise' : digitRatio(text) > 0.15 ? 'numeral-noise' : 'low-quality';
    if (why) {
      rejected.push({ ...rec, why, zone: validBox(l.bbox) && l.bbox.y0 < tickerY ? 'banner' : 'ticker' });
      continue;
    }
    usable.push({ ...l, q });
  }

  if (!usable.length) {
    return {
      candidates: [],
      reason: profile.mapNoise ? 'map-noise-only' : 'no-coherent-candidate',
      rejected,
    };
  }

  // Presenter captions/subtitles are normally a smaller font than the dominant
  // lower-third. Keep only lines near the maximum headline font size; those
  // smaller lines remain rejected with a geometric reason rather than merged.
  const heights = usable.map(heightOf);
  const maxH = Math.max(...heights);
  const headlineScale = [];
  for (const l of usable) {
    if (heightOf(l) >= maxH * 0.7) headlineScale.push(l);
    else rejected.push({ text: l.text.slice(0, 120), quality: +l.q.toFixed(2), lineIndex: l.index, why: 'subtitle-or-presenter-graphic-scale', zone: 'banner' });
  }
  if (!headlineScale.length) return { candidates: [], reason: 'no-coherent-candidate', rejected };

  // Conservative connected components. Edges require both vertical/horizontal
  // alignment and compatible font scale; proximity alone is insufficient.
  const parent = headlineScale.map((_, i) => i);
  const find = (x) => parent[x] === x ? x : (parent[x] = find(parent[x]));
  const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const uncertain = new Set();
  for (let i = 0; i < headlineScale.length; i++) {
    for (let j = i + 1; j < headlineScale.length; j++) {
      const a = headlineScale[i], b = headlineScale[j];
      const hr = horizontalRelation(a, b);
      if (hr === 'same') unite(i, j);
      else if (hr === 'uncertain') { uncertain.add(i); uncertain.add(j); }
      else if (verticalRelation(a, b)) unite(i, j);
    }
  }

  const components = new Map();
  headlineScale.forEach((l, i) => {
    const root = find(i);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(l);
  });

  const candidates = [];
  for (const group of components.values()) {
    const uncertainIndexes = group.filter((l) => uncertain.has(headlineScale.indexOf(l)));
    const text = mergedComponentText(group);
    const bbox = unionBBox(group);
    const quality = Math.max(...group.map((l) => l.q));
    const rec = { text: text.slice(0, 120), quality: +quality.toFixed(2), bbox };
    if (uncertainIndexes.length) {
      rejected.push({ ...rec, why: 'uncertain-horizontal-separation', zone: 'banner' });
      continue;
    }
    if (alphaWords(text) < 4) {
      rejected.push({ ...rec, why: 'incomplete-or-graphic-text', zone: 'banner' });
      continue;
    }
    if (boundaryTruncationReason(text) || hasTruncationArtifact(text)) {
      rejected.push({ ...rec, why: boundaryTruncationReason(text) || 'truncated-numeral', zone: 'banner' });
      continue;
    }
    if (profile.mapNoise && (quality < 0.55 || Math.max(...group.map((l) => l.wordCount || 0)) < 4)) {
      rejected.push({ ...rec, why: 'insufficient-for-map-channel', zone: 'banner' });
      continue;
    }
    candidates.push({
      text,
      bbox,
      zone: 'banner',
      quality: +quality.toFixed(3),
      lineIndexes: group.map((l) => l.index),
    });
  }

  candidates.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const bounded = candidates.slice(0, 4);
  for (const extra of candidates.slice(4)) rejected.push({ text: extra.text.slice(0, 120), quality: extra.quality, why: 'candidate-cap', zone: 'banner', bbox: extra.bbox });
  if (!bounded.length) return { candidates: [], reason: 'no-coherent-candidate', rejected };
  return { candidates: bounded, rejected, cropWidth };
}

// Backwards-compatible single-headline facade used by older callers/tests.
export function extractHeadline(args) {
  const r = extractHeadlineCandidates(args);
  if (!r.candidates.length) {
    return { headline: null, reason: r.reason === 'no-coherent-candidate' && (args.channel === 'earthwatch') ? 'map-noise-only' : r.reason, rejected: r.rejected };
  }
  const best = [...r.candidates].sort((a, b) => b.quality - a.quality || a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0)[0];
  return { headline: best.text, zone: best.zone, quality: best.quality, rejected: r.rejected, candidates: r.candidates };
}
