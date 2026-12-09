// Geometry-aware headline extraction. Separates ticker / banner / lower-third
// by line position within the banner crop, scores line coherence from
// confidence + structure, selects only the dominant coherent headline block,
// and honestly rejects map noise, truncated numerals and unrelated adjacent
// stories. Raw OCR is never altered — it lives untouched in observations;
// this module only decides what may become an event headline.

// Per-channel extraction profiles. tickerFraction: bottom strip of the crop
// treated as scrolling ticker (never headline material). mapNoise: channel
// shows full-screen maps — scattered short fragments dominate; require
// stronger evidence. Max chars reflects real banner widths.
export const CHANNEL_PROFILES = {
  default: { tickerFraction: 0.22, mapNoise: false },
  'bloomberg': { tickerFraction: 0.35, mapNoise: false },
  'schwab-network': { tickerFraction: 0.35, mapNoise: false },
  'ndtv-profit': { tickerFraction: 0.35, mapNoise: false },
  'cnbc-international': { tickerFraction: 0.3, mapNoise: false },
  'cnbc-africa': { tickerFraction: 0.3, mapNoise: false },
  'france-24': { tickerFraction: 0.3, mapNoise: false },
  'earthwatch': { tickerFraction: 0.15, mapNoise: true },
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
  return (s.match(/[|~^`<>\\[\]{}_€£¥®©™‰§®£@#№]/g) || []).length / s.length;
}

// Truncation artifacts: unbalanced trailing bracket, dangling partial number,
// or end-of-crop mid-token numerals. We never repair them — lines carrying
// them are excluded from the headline so uncertain numerals can't alert.
export function hasTruncationArtifact(s) {
  const t = String(s || '').trimEnd();
  if (!t) return false;
  const open = t.lastIndexOf('(');
  if (open > t.lastIndexOf(')')) return true;
  if (/[\d.,]\s*$/.test(t) && /\(|\d\s+\d/.test(t)) return true;
  if (/\(\s*\d+[\d.,]*\s*[a-z]?\s*$/i.test(t)) return true;
  return false;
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
  // Confidence dominates: gibberish tokens can look structurally perfect
  // (map labels, scattered noise) — only OCR-read confidence distinguishes
  // them. Low-confidence text is capped into the rejection zone no matter
  // how sentence-like it appears. Genuine banners read at 80+ on this rig.
  const wc = l.meanWordConf ?? l.confidence ?? 0;
  if (wc < 55) q = Math.min(q, 0.3);
  else if (wc < 65) q = Math.min(q, 0.5);
  return Math.max(0, Math.min(1, q));
}

// Main entry. lines: geometry-aware OCR lines (may be null -> caller falls
// back to plain-text heuristics). cropHeight: pixel height of the banner crop
// for zone computation. Returns { headline, zone, quality, rejected[] } or
// { headline: null, reason } when nothing coherent enough exists.
export function extractHeadline({ lines, channel, cropHeight }) {
  const profile = CHANNEL_PROFILES[channel] || CHANNEL_PROFILES.default;
  if (!Array.isArray(lines) || !lines.length) return { headline: null, reason: 'no-lines' };
  const H = cropHeight || Math.max(...lines.map((l) => l.bbox?.y1 ?? 0)) || 1;
  const tickerY = H * (1 - profile.tickerFraction);

  const rejected = [];
  const banner = [];
  for (const l of lines) {
    const y0 = l.bbox?.y0 ?? 0;
    const zone = y0 >= tickerY ? 'ticker' : 'banner';
    const q = lineQuality(l);
    const rec = { text: l.text.slice(0, 90), zone, quality: +q.toFixed(2) };
    if (zone === 'ticker') {
      rejected.push({ ...rec, why: 'ticker-zone' });
      continue;
    }
    if (q < 0.35) {
      rejected.push({ ...rec, why: q === 0 || noiseRatio(l.text) > 0.05 ? 'noise' : digitRatio(l.text) > 0.15 ? 'numeral-noise' : hasTruncationArtifact(l.text) ? 'truncated' : 'low-quality' });
      continue;
    }
    if (hasTruncationArtifact(l.text)) {
      rejected.push({ ...rec, why: 'truncated-numeral' });
      continue;
    }
    banner.push({ ...l, zone, q });
  }
  if (!banner.length) return { headline: null, reason: profile.mapNoise ? 'map-noise-only' : 'no-coherent-banner-line', rejected };

  // Font size: headline text is physically larger than captions/labels.
  // Prefer the largest-text coherent lines; scattered small fragments on map
  // channels are never headline material.
  const heights = banner.map((l) => (l.bbox ? l.bbox.y1 - l.bbox.y0 : 0)).filter((h) => h > 0);
  const maxH = heights.length ? Math.max(...heights) : 0;
  const dominant = maxH
    ? banner.filter((l) => l.bbox && (l.bbox.y1 - l.bbox.y0) >= maxH * 0.7)
    : banner;
  // On map-noise channels require the dominant line to be genuinely strong:
  // scattered map labels never reach high standalone quality.
  const best = dominant.sort((a, b) => b.q - a.q)[0];
  if (profile.mapNoise && (best.q < 0.55 || best.wordCount < 4)) {
    return { headline: null, reason: 'map-labels-not-headline', rejected: [...rejected, { text: best.text.slice(0, 90), zone: 'banner', quality: +best.q.toFixed(2), why: 'insufficient-for-map-channel' }] };
  }
  // Merge dominant lines that are vertically contiguous (same lower-third
  // block, e.g. title + subtitle) — but never merge across a large vertical
  // gap, which indicates unrelated adjacent stories.
  dominant.sort((a, b) => (a.bbox?.y0 ?? 0) - (b.bbox?.y0 ?? 0));
  const parts = [];
  let lastY1 = null;
  for (const l of dominant) {
    const gap = lastY1 == null ? 0 : (l.bbox?.y0 ?? 0) - lastY1;
    if (lastY1 != null && gap > maxH * 1.2) break; // unrelated further block
    parts.push(l.text.trim());
    lastY1 = l.bbox?.y1 ?? lastY1;
  }
  let headline = parts.join(' ').replace(/\s+/g, ' ').trim();
  // channel self-labels and stray leading/trailing noise tokens trimmed
  headline = headline.replace(/^[~|•\-\s]+|[~|•\-\s]+$/g, '').trim();
  if (headline.length < 15) return { headline: null, reason: 'too-short-after-cleaning', rejected };
  const quality = Math.max(...dominant.slice(0, parts.length).map((l) => l.q));
  return { headline, zone: 'banner', quality: +quality.toFixed(3), rejected };
}

