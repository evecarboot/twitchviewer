'use strict';

/* Dynamic YouTube live-stream resolver.
 *
 * Broadcasters often delete/replace the video ID behind a rolling live broadcast.
 * Resolving their official /live endpoint server-side lets saved tiles follow the
 * replacement without scraping or re-hosting video. Only youtube.com endpoints are
 * accepted; this is deliberately not a general-purpose URL proxy. YouTube returns
 * very large policy headers, so maxHeaderSize must be raised when using core https. */

const https = require('https');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const CACHE_OK_MS = 60 * 1000;
const CACHE_ERROR_MS = 20 * 1000;
const cache = new Map();

function fetchYoutubePage(url) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      reject(new Error('Invalid YouTube URL'));
      return;
    }
    if (u.protocol !== 'https:' || !/(^|\.)youtube\.com$/i.test(u.hostname)) {
      reject(new Error('Only youtube.com live endpoints are allowed'));
      return;
    }
    const req = https.get(
      u,
      {
        headers: {
          'user-agent': USER_AGENT,
          /* SOCS=CAI is YouTube's lightweight cookie-consent marker. Without it,
             unauthenticated GB/EU requests are redirected to consent.youtube.com. */
          cookie: 'SOCS=CAI',
          'accept-language': 'en-GB,en;q=0.9',
        },
        maxHeaderSize: 128 * 1024,
        timeout: 20_000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () =>
          resolve({
            status: res.statusCode || 0,
            url: u.toString(),
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('YouTube request timed out')));
  });
}

/** Extract and parse the first balanced JSON object following a script marker. */
function extractJsonAfter(marker, text) {
  const idx = text.indexOf(marker);
  if (idx < 0) return null;
  const start = text.indexOf('{', idx);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (text.charCodeAt(i) === 92) escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function extractInitialPlayerResponse(html) {
  return extractJsonAfter('ytInitialPlayerResponse', html);
}

function publicPlayerInfo(player) {
  const vd = player && player.videoDetails ? player.videoDetails : {};
  const ps = player && player.playabilityStatus ? player.playabilityStatus : {};
  return {
    videoId: typeof vd.videoId === 'string' ? vd.videoId : '',
    title: typeof vd.title === 'string' ? vd.title : '',
    author: typeof vd.author === 'string' ? vd.author : '',
    isLive: vd.isLive === true,
    isLiveContent: vd.isLiveContent === true,
    playableInEmbed: ps.playableInEmbed === true,
    status: typeof ps.status === 'string' ? ps.status : '',
    reason: typeof ps.reason === 'string' ? ps.reason : '',
  };
}

function usableLiveInfo(info) {
  return Boolean(
    info.videoId &&
      info.status === 'OK' &&
      info.playableInEmbed &&
      info.isLive
  );
}

function cleanHandle(handle) {
  const h = String(handle || '').trim().replace(/^@/, '');
  return /^[A-Za-z0-9._-]{2,80}$/.test(h) ? h : '';
}

function cleanLivePath(livePath) {
  const p = String(livePath || '').trim().replace(/^\/+/, '');
  /* Examples: user/France24English/live, c/ukparliament/live, @markets/live. */
  return /^[@A-Za-z0-9._/-]{2,120}$/i.test(p) && !p.includes('..') ? p : '';
}

function liveCandidates({ handle, livePath, videoId }) {
  const out = [];
  const push = (kind, url) => out.push({ kind, url });
  if (/^[A-Za-z0-9_-]{11}$/.test(String(videoId || ''))) {
    push('video', `https://www.youtube.com/watch?v=${videoId}`);
  }
  const lp = cleanLivePath(livePath);
  if (lp) push('livePath', `https://www.youtube.com/${lp}`);
  const h = cleanHandle(handle);
  if (h) {
    push('handle', `https://www.youtube.com/@${h}/live`);
    push('user', `https://www.youtube.com/user/${h}/live`);
    push('c', `https://www.youtube.com/c/${h}/live`);
  }
  return out;
}

/**
 * Resolve the current embeddable live video for an official broadcaster channel.
 * input: { handle?, livePath?, videoId? }. videoId is treated as the preferred
 * persistent broadcast and is revalidated before falling back to /live.
 */
async function resolveYoutubeLive(input) {
  const candidates = liveCandidates(input || {});
  if (!candidates.length) throw new Error('Missing YouTube handle, livePath, or videoId');
  const key = candidates.map((c) => c.url).join('|');
  const now = Date.now();
  const hit = cache.get(key);
  const bypassCache = Boolean(input && input.refresh);
  if (!bypassCache && hit && now < hit.expiresAt) return { ...hit.result, cached: true };

  const attempts = [];
  let result = null;
  for (const candidate of candidates) {
    try {
      const page = await fetchYoutubePage(candidate.url);
      const player = extractInitialPlayerResponse(page.body);
      const info = publicPlayerInfo(player);
      attempts.push({ kind: candidate.kind, status: page.status, ...info });
      if (usableLiveInfo(info)) {
        result = {
          ok: true,
          videoId: info.videoId,
          title: info.title,
          author: info.author,
          live: info.isLive,
          liveContent: info.isLiveContent,
          playableInEmbed: info.playableInEmbed,
          resolvedAt: new Date().toISOString(),
          source: candidate.kind,
        };
        break;
      }
    } catch (e) {
      attempts.push({ kind: candidate.kind, error: e.message || String(e) });
    }
  }

  if (!result) {
    const best = attempts.find((a) => a.videoId) || attempts[0] || {};
    result = {
      ok: false,
      error:
        best.reason ||
        best.error ||
        'No embeddable live broadcast is currently available',
      videoId: best.videoId || '',
      title: best.title || '',
      author: best.author || '',
      live: false,
      playableInEmbed: best.playableInEmbed === true,
      resolvedAt: new Date().toISOString(),
    };
  }
  if (cache.size >= 200) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  cache.set(key, {
    result,
    expiresAt: now + (result.ok ? CACHE_OK_MS : CACHE_ERROR_MS),
  });
  return { ...result, cached: false, attempts: attempts.length };
}

function clearYoutubeLiveCache() {
  cache.clear();
}

module.exports = {
  resolveYoutubeLive,
  clearYoutubeLiveCache,
  extractJsonAfter,
  extractInitialPlayerResponse,
  publicPlayerInfo,
  usableLiveInfo,
  liveCandidates,
};
