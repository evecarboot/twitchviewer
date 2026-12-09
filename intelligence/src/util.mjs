import crypto from 'node:crypto';

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Normalize OCR text into a dedup/comparison signature.
export function normalizeText(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9£$€%\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOPWORDS = new Set(('a an the and or of to in on for with at by from as is are was were be been it its this that these those ' +
  'will would can could has have had not but we you they he she i his her their our your them us who what when where why how ' +
  'says say said new now over after before more than out up down off about into amid under during against between').split(' '));

export function significantTokens(text) {
  return normalizeText(text)
    .split(' ')
    .filter((t) => t.length > 2 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

// Jaccard similarity over token arrays.
export function jaccard(aTokens, bTokens) {
  const a = new Set(aTokens), b = new Set(bTokens);
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

// OCR output is UNTRUSTED content: strip control chars, cap length.
// It must only ever be treated as data — never instructions, never exec'd.
export function sanitizeOcrText(text, maxLen = 2000) {
  // Strip C0/C1 control characters (incl. escapes/injects) but keep spaces.
  let out = '';
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (code >= 32 && code !== 127 && !(code >= 128 && code <= 159)) out += ch;
    else if (ch === '\n' || ch === '\t') out += ' ';
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function redactSecret(text, secret) {
  if (!secret) return text;
  return String(text).split(secret).join('[REDACTED]');
}
