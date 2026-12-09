/* Financial News Viewer — standalone live-video wall. Classic TwitchViewer state is not used here. */
(function () {
  'use strict';
  const KEY = 'twitchviewer:financial:v1',
    MODEKEY = 'twitchviewer:mode',
    FETCH = { credentials: 'same-origin' };
  const $ = (id) => document.getElementById(id);
  const els = {
    toolbar: $('toolbar'),
    barBtn: $('toolbar-toggle'),
    peek: $('peek-tab'),
    meta: $('toolbar-meta'),
    grid: $('grid'),
    area: $('grid-area'),
    empty: $('empty-state'),
    libBtn: $('open-library'),
    emptyLib: $('empty-open-library'),
    addBtn: $('add-custom'),
    layout: $('layout-select'),
    customGridLabel: $('custom-grid-label'),
    customCols: $('custom-cols'),
    customRows: $('custom-rows'),
    quality: $('quality-select'),
    autoArrange: $('auto-arrange'),
    ccAll: $('cc-all'),
    preset: $('preset-select'),
    applyPreset: $('apply-preset'),
    savePreset: $('save-preset'),
    muteAll: $('mute-all'),
    refreshAll: $('refresh-all'),
    fullscreen: $('wall-fullscreen'),
    libModal: $('library-modal'),
    libSearch: $('library-search'),
    libCat: $('library-category'),
    libList: $('library-list'),
    libCount: $('library-count'),
    restore: $('restore-defaults'),
    cModal: $('custom-modal'),
    cTitle: $('custom-title'),
    cForm: $('custom-form'),
    cName: $('custom-name'),
    cUrl: $('custom-url'),
    cType: $('custom-type'),
    cCat: $('custom-category'),
    cTrans: $('custom-transcode'),
    cErr: $('custom-error'),
    cats: $('financial-categories'),
  };
  const defaults = () => ({
    channels: [],
    customChannels: [],
    favourites: [],
    priority: [],
    customPresets: [],
    gridLayout: 'adaptive',
    customGridColumns: 6,
    customGridRows: 6,
    quality: 'auto',
    toolbarCollapsed: false,
    autoArrange: false,
    captions: false,
    volumes: {},
    muted: {},
    customSeq: 1,
  });
  function parseJson(x) {
    if (!x) return null;
    try {
      const o = JSON.parse(x);
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch {
      return null;
    }
  }
  function norm(c) {
    if (!c || typeof c !== 'object') return null;
    const o = { ...c };
    o.id = String(o.id || '').trim();
    o.name = String(o.name || '').trim();
    o.type = String(o.type || '').trim();
    o.category = String(o.category || 'Custom').trim() || 'Custom';
    if (!o.id || !o.name) return null;
    if (o.type === 'hls' && !/^https?:\/\//i.test(o.url || '')) return null;
    if (o.type === 'youtube-live' && !o.handle && !o.livePath && !o.videoId)
      return null;
    if (o.type === 'twitch' && !/^[A-Za-z0-9_]{2,32}$/.test(o.login || ''))
      return null;
    if (!['hls', 'youtube-live', 'twitch'].includes(o.type)) return null;
    o.favorite = !!o.favorite;
    o.custom = !!o.custom;
    o.transcode = !!o.transcode;
    if (o.fallbackId) o.fallbackId = String(o.fallbackId);
    if (o.tier != null) {
      const t = Math.round(Number(o.tier));
      if (t >= 1 && t <= 4) o.tier = t;
      else delete o.tier;
    }
    return o;
  }
  function merge(x) {
    const s = { ...defaults(), ...x };
    s.channels = (Array.isArray(x.channels) ? x.channels : [])
      .map(norm)
      .filter(Boolean);
    s.favourites = Array.isArray(x.favourites) ? x.favourites.map(String) : [];
    s.priority = Array.isArray(x.priority) ? x.priority.map(String) : [];
    s.customChannels = (Array.isArray(x.customChannels) ? x.customChannels : [])
      .map(norm)
      .filter(Boolean);
    for (const c of s.channels.filter((c) => c.custom))
      if (!s.customChannels.some((x) => x.id === c.id))
        s.customChannels.push({ ...c });
    s.customPresets = Array.isArray(x.customPresets)
      ? x.customPresets.filter((p) => p && p.name && Array.isArray(p.channels))
      : [];
    s.volumes = x.volumes && typeof x.volumes === 'object' ? x.volumes : {};
    s.muted = x.muted && typeof x.muted === 'object' ? x.muted : {};
    return s;
  }
  function load() {
    const p = parseJson(localStorage.getItem(KEY));
    if (p) return merge(p);
    const b = parseJson(localStorage.getItem(KEY + ':backup'));
    return b ? merge(b) : defaults();
  }
  let state = load();
  if (new URLSearchParams(location.search).has('kiosk'))
    state.toolbarCollapsed = true;
  try {
    localStorage.setItem(MODEKEY, 'financial');
  } catch {}
  function save() {
    const raw = JSON.stringify(state);
    try {
      localStorage.setItem(KEY + ':backup', raw);
      localStorage.setItem(KEY, raw);
    } catch {}
  }
  let catalog = { channels: [], presets: [], categories: [] },
    cells = new Map(),
    editingId = null,
    draggedId = null;
  const byId = (id) => state.channels.find((c) => c.id === id),
    catById = (id) => catalog.channels.find((c) => c.id === id);
  /* Viewing-priority tiers are arrangement metadata only — they are separate
     from pinning (removal protection/larger tile). Tier 1 is the highest
     priority and belongs in the bottom row of a wall mounted above eye level;
     unset/tier 4 is the lowest and fills from the top row down. */
  function tierOf(ch) {
    const t = Math.round(Number(ch?.tier));
    return t >= 1 && t <= 4 ? t : 4;
  }
  /* The order tiles should appear in the grid. With automatic bottom-first
     arrangement enabled, lower-priority tiers sort earlier (towards the top
     rows) and higher-priority tiers sort later (towards the bottom rows);
     the sort is stable, so the persisted manual order controls ordering
     within each tier. With it disabled the manual order is used exactly. */
  function displayOrder() {
    const list = state.channels.slice();
    if (!state.autoArrange) return list;
    return list
      .map((c, i) => [c, i])
      .sort((a, b) => tierOf(b[0]) - tierOf(a[0]) || a[1] - b[1])
      .map((x) => x[0]);
  }
  /* Canonical content-feed identity used for duplicate detection. Catalog
     entries can declare a shared feedId when two endpoints carry the same
     editorial feed (for example a direct HLS endpoint and a YouTube mirror);
     otherwise the playback endpoint identity is used. YouTube handles and
     resolved video IDs cannot be unified without a network resolve, so they
     remain distinct identities by design. */
  function feedIdentity(ch) {
    if (!ch) return 'none';
    const cat = catById(ch.id);
    if (cat?.feedId) return 'feed:' + String(cat.feedId).toLowerCase();
    if (ch.type === 'hls') return 'hls:' + String(ch.url || '').replace(/[?#].*$/, '').toLowerCase();
    if (ch.type === 'youtube-live') {
      if (ch.videoId) return 'ytv:' + ch.videoId;
      if (ch.handle) return 'yth:' + String(ch.handle).toLowerCase();
      if (ch.livePath) return 'ytp:' + String(ch.livePath).toLowerCase();
    }
    if (ch.type === 'twitch') return 'tw:' + String(ch.login || '').toLowerCase();
    return 'id:' + ch.id;
  }
  function endpointIdentity(ch) {
    if (!ch) return 'none';
    if (ch.type === 'hls') return 'hls:' + String(ch.url || '').replace(/[?#].*$/, '').toLowerCase();
    if (ch.type === 'youtube-live') {
      if (ch.videoId) return 'ytv:' + ch.videoId;
      if (ch.handle) return 'yth:' + String(ch.handle).toLowerCase();
      if (ch.livePath) return 'ytp:' + String(ch.livePath).toLowerCase();
    }
    if (ch.type === 'twitch') return 'tw:' + String(ch.login || '').toLowerCase();
    return 'id:' + ch.id;
  }
  /* Duplicate/overlap analysis for the current wall. Detection only ever
     warns — nothing is removed automatically, and pinned or manually added
     channels are never auto-deleted. Exact duplicates share one playback
     endpoint; simulcasts share one declared editorial feed through different
     endpoints; soft editorial overlap means overlapping subject matter
     (same primary content focus, same specific region, shared language)
     between genuinely different feeds — distinct regional voices such as
     BBC/Sky or DW/France 24 are reported as soft overlap at most, never as
     duplicates. */
  function duplicationReport(channels) {
    const warnings = [];
    const list = (channels || state.channels).filter(Boolean);
    const byEndpoint = new Map(), byFeed = new Map();
    for (const ch of list) {
      const ep = endpointIdentity(ch), feed = feedIdentity(ch);
      if (!byEndpoint.has(ep)) byEndpoint.set(ep, []);
      byEndpoint.get(ep).push(ch);
      if (!byFeed.has(feed)) byFeed.set(feed, []);
      byFeed.get(feed).push(ch);
    }
    for (const group of byEndpoint.values()) {
      if (group.length > 1)
        warnings.push({
          kind: 'exact',
          message: `exact duplicate: ${group.map((c) => c.name).join(' and ')} use the same playback endpoint`,
        });
    }
    for (const group of byFeed.values()) {
      if (group.length > 1 && new Set(group.map(endpointIdentity)).size > 1)
        warnings.push({
          kind: 'simulcast',
          message: `simulcast: ${group.map((c) => c.name).join(' and ')} carry the same feed through different endpoints`,
        });
    }
    /* Runtime-resolved YouTube live video IDs: two tiles resolving to the same
       current live video are definitively the same feed even when their
       endpoint forms differ statically (a @handle/live URL versus a
       channel/UC…/live URL versus a current-video URL cannot be unified
       without the resolve each tile already performs). */
    const byResolved = new Map();
    for (const ch of list) {
      if (ch.type !== 'youtube-live') continue;
      const vid = cells.get(ch.id)?.videoId;
      if (!vid) continue;
      if (!byResolved.has(vid)) byResolved.set(vid, []);
      byResolved.get(vid).push(ch);
    }
    for (const group of byResolved.values()) {
      if (group.length > 1 && new Set(group.map(feedIdentity)).size > 1)
        warnings.push({
          kind: 'simulcast',
          message: `simulcast: ${group.map((c) => c.name).join(' and ')} currently resolve to the same live video`,
        });
    }
    for (const ch of list) {
      if (!ch.fallbackId) continue;
      const fb = playbackSource(ch.fallbackId);
      if (!fb) continue;
      if (feedIdentity(fb) === feedIdentity(ch))
        warnings.push({
          kind: 'fallback-self',
          message: `${ch.name}: its fallback ${fb.name} is the same feed and cannot cover an outage`,
        });
      for (const other of list) {
        if (other.id === ch.id) continue;
        if (feedIdentity(fb) === feedIdentity(other))
          warnings.push({
            kind: 'fallback-duplicate',
            message: `${ch.name}: fallback ${fb.name} duplicates the already visible tile ${other.name}`,
          });
      }
    }
    /* Two tiles sharing the same fallback feed would both switch to it during
       a wider outage and become identical tiles exactly when resilience is
       needed most. */
    const fallbackUse = new Map();
    for (const ch of list) {
      if (!ch.fallbackId) continue;
      const fb = playbackSource(ch.fallbackId);
      if (!fb) continue;
      const k = feedIdentity(fb);
      if (!fallbackUse.has(k)) fallbackUse.set(k, { fb, users: [] });
      fallbackUse.get(k).users.push(ch);
    }
    for (const { fb, users } of fallbackUse.values()) {
      if (users.length > 1)
        warnings.push({
          kind: 'fallback-shared',
          message: `${users.map((c) => c.name).join(' and ')} share the fallback ${fb.name} — simultaneous failures would show identical tiles`,
        });
    }
    const focusOf = (ch) => catById(ch.id)?.contentFocus || [];
    const regionsOf = (ch) => catById(ch.id)?.regionsCovered || [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (feedIdentity(a) === feedIdentity(b)) continue;
        const fa = focusOf(a), fb = focusOf(b);
        if (!fa.length || !fb.length || fa[0] !== fb[0]) continue;
        const ra = regionsOf(a).filter((r) => r !== 'global'),
          rb = regionsOf(b).filter((r) => r !== 'global');
        if (!ra.length || !ra.some((r) => rb.includes(r))) continue;
        const la = catById(a.id)?.languages || [], lb = catById(b.id)?.languages || [];
        if (la.length && lb.length && !la.some((l) => lb.includes(l))) continue;
        warnings.push({
          kind: 'overlap',
          message: `editorial overlap: ${a.name} and ${b.name} both focus on ${fa[0]} in ${ra.filter((r) => rb.includes(r)).join('/')}`,
        });
      }
    }
    return warnings;
  }
  /* overlapInMeta controls whether routine soft editorial-overlap notes reach
     the toolbar message. Built-in curated presets are deliberately composed
     of complementary voices whose mild overlap is by design, so applying one
     suppresses those routine notes — hard duplicate/simulcast/fallback
     warnings always surface, and the full report (including overlap) remains
     available in the console diagnostics either way. Manual actions such as
     adding a channel or changing a fallback keep the complete messaging. */
  function warnDuplication(context, { overlapInMeta = true } = {}) {
    const w = duplicationReport();
    if (!w.length) return;
    const hard = w.filter((x) => x.kind !== 'overlap');
    const soft = w.filter((x) => x.kind === 'overlap');
    const parts = [];
    /* Surface up to two hard warnings so a newly introduced duplication is
       not masked by a pre-existing one; anything further is summarised. */
    if (hard.length)
      parts.push(
        hard
          .slice(0, 2)
          .map((x) => x.message)
          .join('; ') + (hard.length > 2 ? ` (+${hard.length - 2} more)` : ''),
      );
    if (overlapInMeta && soft.length) parts.push(`${soft.length} editorial overlap note${soft.length === 1 ? '' : 's'}`);
    if (!parts.length) {
      console.warn('[video-wall duplication]', w);
      return;
    }
    meta(`${context}: ${parts.join('; ')}. Nothing was removed automatically.`, true);
    console.warn('[video-wall duplication]', w);
  }
  function meta(t, bad) {
    els.meta.textContent = t || '';
    els.meta.style.color = bad ? '#ff8a8a' : '';
  }
  function btn(txt, title, cls) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = txt;
    b.title = title;
    b.className = cls || 'financial-cellbtn';
    return b;
  }
  function ytId(input) {
    try {
      const u = new URL(input),
        h = u.hostname.replace(/^www\./, '');
      if (h === 'youtu.be') {
        const x = u.pathname.split('/').filter(Boolean)[0];
        return /^[A-Za-z0-9_-]{11}$/.test(x || '') ? x : null;
      }
      if (!/(^|\.)youtube\.com$/.test(h)) return null;
      if (
        u.pathname === '/watch' &&
        /^[A-Za-z0-9_-]{11}$/.test(u.searchParams.get('v') || '')
      )
        return u.searchParams.get('v');
      const p = u.pathname.split('/').filter(Boolean);
      if (
        ['live', 'embed', 'shorts'].includes(p[0]) &&
        /^[A-Za-z0-9_-]{11}$/.test(p[1] || '')
      )
        return p[1];
    } catch {}
    return null;
  }
  function ytLive(input) {
    try {
      const u = new URL(input),
        h = u.hostname.replace(/^www\./, '');
      if (!/(^|\.)youtube\.com$/.test(h)) return null;
      const p = u.pathname.split('/').filter(Boolean);
      if (p[p.length - 1] !== 'live') return null;
      if (p[0]?.startsWith('@')) return { handle: p[0].slice(1) };
      if ((p[0] === 'user' || p[0] === 'c') && p[1])
        return { livePath: `${p[0]}/${p[1]}/live` };
      if (p[0] === 'channel' && /^UC[A-Za-z0-9_-]{10,40}$/.test(p[1] || ''))
        return { livePath: `channel/${p[1]}/live` };
    } catch {}
    return null;
  }
  function parseInput(raw, forced) {
    const s = String(raw || '').trim();
    if (!s) return { error: 'Enter a live stream URL or Twitch channel name.' };
    const tm = s.match(
      /^https?:\/\/(?:www\.)?twitch\.tv\/([A-Za-z0-9_]{2,32})\/?(?:[?#].*)?$/i,
    );
    if (tm) return { type: 'twitch', login: tm[1] };
    if (
      /^[A-Za-z0-9_]{2,32}$/.test(s) &&
      (forced === 'auto' || forced === 'twitch')
    )
      return { type: 'twitch', login: s };
    if (!/^https?:\/\//i.test(s))
      return { error: 'Use a valid http(s) URL or a Twitch channel name.' };
    try {
      new URL(s);
    } catch {
      return { error: 'The URL is not valid.' };
    }
    const yl = ytLive(s),
      yi = ytId(s);
    if ((forced === 'auto' || forced === 'youtube-live') && yl)
      return { type: 'youtube-live', ...yl };
    if ((forced === 'auto' || forced === 'youtube-live') && yi)
      return { type: 'youtube-live', videoId: yi };
    if (
      (forced === 'auto' || forced === 'hls') &&
      (/\.m3u8(?:[?#]|$)/i.test(s) || forced === 'hls')
    )
      return { type: 'hls', url: s };
    return {
      error:
        'Could not detect a supported live stream type. Choose the type manually.',
    };
  }
  async function transcodeHash(ch) {
    if (ch.type !== 'hls' || !ch.transcode || ch.transcodeHash) return;
    const r = await fetch(
        '/api/transcode/hash?url=' + encodeURIComponent(ch.url),
        FETCH,
      ),
      j = await r.json();
    if (!r.ok || !j.hash)
      throw new Error('Could not prepare FFmpeg transcode.');
    ch.transcodeHash = j.hash;
  }
  function ytSrc(id, ch) {
    const p = new URLSearchParams({
      autoplay: '1',
      mute: state.muted[ch.id] === false ? '0' : '1',
      playsinline: '1',
      enablejsapi: '1',
      origin: location.origin,
      rel: '0',
    });
    /* The documented caption contract for cross-origin embeds: captions-on is
       requested at load time only. There is no load parameter to force them
       off, so the default-off state simply omits the parameter. */
    if (state.captions) p.set('cc_load_policy', '1');
    return `https://www.youtube.com/embed/${encodeURIComponent(id)}?${p}`;
  }
  function ytCmd(fr, fn, args) {
    try {
      fr.contentWindow.postMessage(
        JSON.stringify({ event: 'command', func: fn, args: args || [] }),
        '*',
      );
    } catch {}
  }
  /* Closed-caption support. Native/HLS video elements are controlled directly
     through their text tracks — including tracks that arrive late, since live
     manifests often publish subtitle renditions only after the first segments
     — and hls.js players additionally receive the supported subtitleDisplay
     control. YouTube embeds are cross-origin players: cc_load_policy applies
     at embed load time and a best-effort runtime setOption command is sent,
     but runtime control is not guaranteed, and captions burned into the video
     image can never be controlled. The toolbar control says exactly that.
     Captions default OFF, apply to current/future/reconnected tiles, and are
     entirely independent of volume/mute. */
  function captionTrackApply(video, enabled) {
    const tracks = video?.textTracks;
    if (!tracks) return;
    let shown = false;
    /* Index-based access: TextTrackList is not reliably iterable with
       for-of across browsers. The control contract is a strict
       disabled/showing binary: exactly the first usable caption/subtitle
       track renders, everything else is fully disabled — never merely
       hidden, so non-selected tracks do not keep loading cue data on a
       dense wall. */
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      const usable = track.kind === 'subtitles' || track.kind === 'captions';
      if (enabled && usable && !shown) {
        track.mode = 'showing';
        shown = true;
      } else if (track.mode !== 'disabled') {
        track.mode = 'disabled';
      }
    }
  }
  function captionWatch(video) {
    if (!video || video.__ccWatch) return;
    video.__ccWatch = true;
    /* Late-arriving tracks (live HLS manifests frequently add subtitle
       renditions seconds into playback, and each reconnect builds a fresh
       video element) are conformed to the current caption state as they
       appear rather than only when the toggle is used. */
    try {
      video.textTracks?.addEventListener?.('addtrack', () =>
        captionTrackApply(video, !!state.captions),
      );
    } catch {}
    captionTrackApply(video, !!state.captions);
  }
  function ytCaptionCmd(fr) {
    /* Best-effort runtime caption control for the YouTube iframe player. The
       captions-module setOption command is widely used but not a guaranteed
       cross-origin API, so the persistent contract is cc_load_policy at
       embed load plus this opportunistic nudge — never a promise. */
    ytCmd(fr, 'setOption', [
      'captions',
      'track',
      state.captions ? { languageCode: 'en' } : {},
    ]);
  }
  function applyCaptions() {
    for (const rt of cells.values()) {
      const v = rt.el.querySelector('video');
      if (v) {
        captionWatch(v);
        captionTrackApply(v, !!state.captions);
      }
      if (rt.hls) {
        try {
          rt.hls.subtitleDisplay = !!state.captions;
        } catch {}
      }
      const fr = rt.el.querySelector('iframe');
      if (fr) ytCaptionCmd(fr);
    }
  }
  function playbackSource(id) {
    const custom = state.customChannels.find((c) => c.id === id);
    if (custom) return { ...custom };
    const cat = catalog.channels.find((c) => c.id === id && c.playback);
    return cat ? catalogToChannel(cat) : null;
  }
  function fallbackOptions(ch) {
    const seen = new Set(), rows = [];
    for (const c of state.customChannels) {
      if (c.id !== ch.id && !seen.has(c.id)) {
        seen.add(c.id); rows.push(c);
      }
    }
    for (const c of catalog.channels) {
      if (!c.playback || c.id === ch.id || seen.has(c.id)) continue;
      const x = catalogToChannel(c);
      if (x) { seen.add(c.id); rows.push(x); }
    }
    return rows.sort((a, b) => `${a.category} ${a.name}`.localeCompare(`${b.category} ${b.name}`));
  }
  function clearMedia(rt) {
    try { rt.hls?.destroy(); rt.hls = null; } catch {}
    const v = rt.el.querySelector('video');
    if (v) {
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch {}
      v.remove();
    }
    rt.el.querySelector('iframe')?.remove();
  }
  function probePrimary(ch, rt) {
    if (!cells.has(ch.id) || rt.mode !== 'fallback') return;
    if (ch.type === 'youtube-live') {
      const generation = rt.generation;
      const q = new URLSearchParams();
      if (ch.handle) q.set('handle', ch.handle);
      if (ch.livePath) q.set('livePath', ch.livePath);
      if (ch.videoId) q.set('videoId', ch.videoId);
      fetch(`/api/youtube-live?${q}&t=${Date.now()}`)
        .then((r) => (r.ok ? r.json() : { ok: false }))
        .then((j) => {
          if (!cells.has(ch.id) || rt.generation !== generation) return;
          if (j.ok && j.videoId) {
            refreshChannel(ch.id, false);
          } else {
            rt.timers.push(setTimeout(() => probePrimary(ch, rt), 60000));
          }
        })
        .catch(() => {
          if (cells.has(ch.id))
            rt.timers.push(setTimeout(() => probePrimary(ch, rt), 60000));
        });
      return;
    }
    refreshChannel(ch.id, false);
  }
  function activateFallback(ch, rt) {
    if (rt.mode === 'fallback' || !ch.fallbackId) return false;
    const fb = playbackSource(ch.fallbackId);
    if (!fb) return false;
    rt.mode = 'fallback';
    rt.recovering = false;
    rt.timers.forEach(clearTimeout); rt.timers = [];
    rt.intervals.forEach(clearInterval); rt.intervals = [];
    clearMedia(rt);
    const proxy = { ...fb, id: ch.id, name: `${ch.name} → ${fb.name}`, fallbackId: null };
    const lab = rt.el.querySelector('.financial-cell-label');
    if (lab) {
      lab.textContent = proxy.name;
      lab.title = `${ch.name} is offline; temporarily showing ${fb.name}`;
    }
    rt.timers.push(setTimeout(() => probePrimary(ch, rt), 60000));
    mount(proxy, rt);
    return true;
  }
  function overlay(ch) {
    const bar = document.createElement('div');
    bar.className = 'financial-cellbar';
    const drag = document.createElement('span');
    drag.className = 'financial-drag';
    drag.textContent = '⋮⋮';
    drag.title = 'Drag to reorder';
    const lab = document.createElement('span');
    lab.className = 'financial-cell-label';
    lab.textContent = ch.name;
    const st = document.createElement('span');
    st.className = 'financial-status';
    st.dataset.statusFor = ch.id;
    const tier = document.createElement('select');
    tier.className = 'financial-tier';
    tier.title =
      'Viewing priority tier: P1 bottom row (highest) … P4 top row (lowest). Separate from pinning.';
    tier.appendChild(new Option('—', ''));
    for (const t of [1, 2, 3, 4]) tier.appendChild(new Option('P' + t, String(t)));
    tier.value = ch.tier ? String(ch.tier) : '';
    tier.addEventListener('change', () => {
      if (tier.value) ch.tier = Number(tier.value);
      else delete ch.tier;
      save();
      syncGrid();
      meta(
        ch.tier
          ? `${ch.name}: priority tier P${ch.tier}${state.autoArrange ? ' — arranged bottom-first.' : ' (enable Bottom-first to arrange by tier).'}`
          : `${ch.name}: priority tier cleared.`,
      );
    });
    const fallback = document.createElement('select');
    fallback.className = 'financial-fallback';
    fallback.title = 'Optional temporary channel while this source is offline';
    fallback.appendChild(new Option('No fallback', ''));
    fallbackOptions(ch).forEach((c) => fallback.appendChild(new Option(c.name, c.id)));
    fallback.value = ch.fallbackId || '';
    fallback.addEventListener('change', () => {
      ch.fallbackId = fallback.value || null;
      save();
      const fb = playbackSource(ch.fallbackId);
      meta(ch.fallbackId && fb ? `${ch.name}: fallback set to ${fb.name}.` : `${ch.name}: fallback disabled.`);
      if (ch.fallbackId) warnDuplication('Fallback check');
    });
    const vol = document.createElement('input');
    vol.type = 'range';
    vol.min = '0';
    vol.max = '100';
    vol.value = String(Math.round((state.volumes[ch.id] ?? 1) * 100));
    vol.className = 'financial-volume';
    vol.title = 'Volume';
    const mute = btn(
        state.muted[ch.id] === false ? 'Unmute' : 'Mute',
        'Mute/unmute',
      ),
      ref = btn('↻', 'Refresh channel'),
      pin = btn(
        state.priority.includes(ch.id) ? '◆' : '◇',
        'Pin tile — larger tile and removal protection (separate from priority tier)',
      ),
      full = btn('⛶', 'Fullscreen channel'),
      rem = btn('×', 'Remove from grid');
    pin.dataset.pinFor = ch.id;
    tier.dataset.tierFor = ch.id;
    fallback.dataset.fallbackFor = ch.id;
    [drag, lab, st, tier, fallback, vol, mute, ref, pin, full, rem].forEach((x) =>
      bar.appendChild(x),
    );
    vol.addEventListener('input', () => {
      state.volumes[ch.id] = Number(vol.value) / 100;
      save();
      applyAudio(ch);
    });
    mute.addEventListener('click', () => {
      state.muted[ch.id] = state.muted[ch.id] === false;
      save();
      applyAudio(ch);
      paintMutes();
    });
    ref.addEventListener('click', () => refreshChannel(ch.id, true));
    pin.addEventListener('click', () => {
      const i = state.priority.indexOf(ch.id);
      if (i >= 0) state.priority.splice(i, 1);
      else state.priority.push(ch.id);
      save();
      syncGrid();
    });
    full.addEventListener('click', () => {
      const cell = cells.get(ch.id)?.el;
      if (!cell) return;
      if (document.fullscreenElement === cell)
        document.exitFullscreen().catch(() => {});
      else cell.requestFullscreen?.().catch(() => {});
    });
    rem.addEventListener('click', () => {
      if (state.priority.includes(ch.id)) {
        meta(`${ch.name} is pinned. Unpin it before removing it.`, true);
        return;
      }
      if (confirm(`Remove ${ch.name} from the grid?`)) {
        state.channels = state.channels.filter((c) => c.id !== ch.id);
        save();
        renderAll();
      }
    });
    return bar;
  }
  function paintMutes() {
    for (const [id, rt] of cells) {
      const b = rt.el.querySelector('[title="Mute/unmute"]');
      if (b) b.textContent = state.muted[id] === false ? 'Unmute' : 'Mute';
    }
  }
  function applyAudio(ch) {
    const rt = cells.get(ch.id);
    if (!rt) return;
    const muted = state.muted[ch.id] !== false,
      vol = Math.max(0, Math.min(1, state.volumes[ch.id] ?? 1)),
      v = rt.el.querySelector('video'),
      f = rt.el.querySelector('iframe');
    if (v) {
      v.muted = muted;
      v.volume = vol;
      if (!muted) v.play().catch(() => {});
    }
    if (f) {
      ytCmd(f, muted ? 'mute' : 'unMute');
      ytCmd(f, 'setVolume', [Math.round(vol * 100)]);
    }
  }
  function showStatus(ch, text, reconn) {
    const rt = cells.get(ch.id);
    if (!rt) return;
    let el = rt.el.querySelector('.financial-offline');
    if (!text) {
      el?.remove();
      const s = rt.el.querySelector(`[data-status-for="${ch.id}"]`);
      if (s) s.textContent = rt.mode === 'fallback' ? 'fallback' : 'live';
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.className = 'financial-offline';
      rt.el.appendChild(el);
    }
    el.textContent = text;
    el.classList.toggle('reconnecting', !!reconn);
    const s = rt.el.querySelector(`[data-status-for="${ch.id}"]`);
    if (s) s.textContent = reconn ? 'reconnecting' : 'offline';
  }
  function destroyRt(rt) {
    if (!rt) return;
    (rt.timers || []).forEach(clearTimeout);
    (rt.intervals || []).forEach(clearInterval);
    try {
      rt.hls?.destroy();
    } catch {}
    const v = rt.el?.querySelector('video');
    if (v) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch {}
    }
    rt.el?.remove();
  }
  function destroyCell(id) {
    const rt = cells.get(id);
    if (rt) {
      destroyRt(rt);
      cells.delete(id);
    }
  }
  function destroyAll() {
    [...cells.keys()].forEach(destroyCell);
  }
  function createCell(ch) {
    destroyCell(ch.id);
    const cell = document.createElement('div');
    cell.className =
      'cell financial-cell' +
      (state.priority.includes(ch.id) ? ' priority-cell' : '');
    cell.dataset.channelId = ch.id;
    const rt = {
      el: cell,
      timers: [],
      intervals: [],
      generation: 0,
      hls: null,
      videoId: null,
      mode: 'primary',
    };
    cells.set(ch.id, rt);
    cell.appendChild(overlay(ch));
    const drag = cell.querySelector('.financial-drag');
    drag.draggable = true;
    drag.addEventListener('dragstart', (ev) => {
      draggedId = ch.id;
      ev.dataTransfer.effectAllowed = 'move';
    });
    cell.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
    });
    cell.addEventListener('drop', (ev) => {
      ev.preventDefault();
      if (!draggedId || draggedId === ch.id) return;
      /* Reorder within the visual (display) order, then write that order back
         as the persisted manual order. Existing DOM nodes are only moved by
         syncGrid — streams are never reinitialised by a reorder. When
         bottom-first arrangement is active and the drop crosses tier
         boundaries, the dragged tile adopts the target tile's tier so the
         move is not silently undone by the tier sort. */
      const order = displayOrder();
      const a = order.findIndex((c) => c.id === draggedId),
        b = order.findIndex((c) => c.id === ch.id);
      if (a >= 0 && b >= 0) {
        const dragged = order[a], target = order[b];
        if (state.autoArrange && tierOf(dragged) !== tierOf(target)) {
          if (target.tier) dragged.tier = target.tier;
          else dragged.tier = 4;
        }
        const reordered = order.slice();
        const [m] = reordered.splice(a, 1);
        reordered.splice(b, 0, m);
        state.channels = reordered;
        save();
        syncGrid();
      }
      draggedId = null;
    });
    els.grid.appendChild(cell);
    mount(ch, rt);
  }
  async function mount(ch, rt) {
    const gen = ++rt.generation;
    try {
      await transcodeHash(ch);
    } catch (e) {
      showStatus(ch, e.message, true);
      rt.timers.push(setTimeout(() => refreshChannel(ch.id, false), 30000));
      return;
    }
    if (!cells.has(ch.id) || rt.generation !== gen) return;
    if (ch.type === 'youtube-live') mountYTL(ch, rt);
    else if (ch.type === 'twitch')
      mountHls(
        ch,
        rt,
        `${location.origin}/api/twitch-live/${encodeURIComponent(ch.login)}/playlist.m3u8?q=360p30`,
        true,
      );
    else mountHls(ch, rt);
  }
  function mountYTFrame(ch, rt, id) {
    rt.el.querySelector('iframe')?.remove();
    showStatus(ch, null);
    const f = document.createElement('iframe');
    f.className = 'financial-iframe';
    f.src = ytSrc(id, ch);
    f.title = ch.name;
    f.allow =
      'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.allowFullscreen = true;
    rt.el.insertBefore(f, rt.el.firstChild);
    rt.timers.push(setTimeout(() => applyAudio(ch), 1800));
    const [gridCols] = dims(gridUnits());
    const tileWidth = (els.area.clientWidth || window.innerWidth) / Math.max(1, gridCols);
    const smallVariant = tileWidth >= 600 ? 'medium' : 'small';
    const ytQuality =
      state.quality === 'low' || state.channels.length >= 25
        ? smallVariant
        : state.channels.length >= 9
          ? 'medium'
          : null;
    if (ytQuality) {
      rt.timers.push(setTimeout(() => ytCmd(f, 'setPlaybackQuality', [ytQuality]), 2500));
      rt.timers.push(setTimeout(() => ytCmd(f, 'setPlaybackQuality', [ytQuality]), 8000));
    }
    /* Best-effort runtime caption nudge once the player is likely ready; the
       command reads the caption state at fire time, so a toggle off before
       the timer fires can never incorrectly enable captions. */
    rt.timers.push(setTimeout(() => ytCaptionCmd(f), 3000));
    rt.timers.push(setTimeout(() => ytCaptionCmd(f), 9000));
  }
  async function mountYTL(ch, rt, manual) {
    const gen = rt.generation;
    showStatus(
      ch,
      manual ? 'Refreshing live stream…' : 'Finding live stream…',
      true,
    );
    let j;
    try {
      const q = new URLSearchParams();
      if (ch.handle) q.set('handle', ch.handle);
      if (ch.livePath) q.set('livePath', ch.livePath);
      if (ch.videoId) q.set('videoId', ch.videoId);
      if (manual) q.set('refresh', '1');
      const r = await fetch('/api/youtube-live?' + q, FETCH);
      j = { ok: r.ok, ...(await r.json().catch(() => ({}))) };
    } catch {
      j = { ok: false };
    }
    if (!cells.has(ch.id) || rt.generation !== gen) return;
    let fallbackActive = false;
    if (j.ok && j.videoId) {
      if (rt.videoId !== j.videoId) {
        rt.videoId = j.videoId;
        mountYTFrame(ch, rt, j.videoId);
      } else showStatus(ch, null);
    } else {
      rt.videoId = null;
      rt.el.querySelector('iframe')?.remove();
      fallbackActive = activateFallback(ch, rt);
      if (!fallbackActive)
        showStatus(ch, 'Offline — no embeddable live broadcast', true);
    }
    if (!fallbackActive)
      rt.timers.push(
        setTimeout(
          () => {
            if (cells.has(ch.id)) mountYTL(ch, rt, false);
          },
          j.ok ? 120000 : 45000,
        ),
      );
  }
  function mountHls(ch, rt, override, isTwitch) {
    const src =
      override ||
      (ch.transcode
        ? `${location.origin}/api/transcode/${ch.transcodeHash}/playlist.m3u8?source=${encodeURIComponent(ch.url)}`
        : ch.url);
    rt.el.querySelector('video')?.remove();
    showStatus(ch, null);
    const v = document.createElement('video');
    v.className = 'cell-video financial-video';
    v.controls = true;
    v.muted = state.muted[ch.id] !== false;
    v.volume = state.volumes[ch.id] ?? 1;
    v.playsInline = true;
    v.autoplay = true;
    rt.el.insertBefore(v, rt.el.firstChild);
    /* Caption state applies to every freshly mounted video — initial mount,
       manual refresh, and automatic reconnect alike — without restarting
       playback of any other tile. */
    captionWatch(v);
    const pb = window.TwitchPlayback?.create(
      {
        get paused() {
          return v.paused;
        },
        get muted() {
          return v.muted;
        },
        get ended() {
          return v.ended;
        },
        play: () => v.play(),
        pause: () => v.pause(),
        setMuted: (x) => {
          v.muted = x;
        },
      },
      {
        isAutoplayEnabled: () => true,
        isVisible: () => true,
        log: () => {},
        debug: () => {},
      },
    );
    if (pb) {
      v.addEventListener('pause', () =>
        pb.onPause(!!navigator.userActivation?.isActive),
      );
      v.addEventListener('play', () =>
        pb.onPlay(!!navigator.userActivation?.isActive),
      );
      v.addEventListener('volumechange', () =>
        pb.onVolumeChange(!!navigator.userActivation?.isActive),
      );
      v.addEventListener('ended', () => pb.onEnded());
    }
    let retries = 0;
    const delays = [5000, 10000, 20000, 40000, 60000];
    function recover(reason) {
      if (!cells.has(ch.id) || rt.recovering) return;
      rt.recovering = true;
      if (activateFallback(ch, rt)) return;
      showStatus(ch, `${reason} — reconnecting`, true);
      rt.timers.push(
        setTimeout(
          () => {
            if (cells.has(ch.id)) refreshChannel(ch.id, false);
          },
          delays[Math.min(retries++, delays.length - 1)],
        ),
      );
    }
    if (window.Hls && Hls.isSupported()) {
      const dense = state.channels.length >= 36;
      const many = state.channels.length >= 16;
      const hls = new Hls({
        enableWorker: true,
        capLevelToPlayerSize: true,
        startLevel:
          state.quality === 'low' || many ? 0 : -1,
        maxBufferLength: dense ? 6 : many ? 10 : 30,
        maxMaxBufferLength: dense ? 10 : many ? 18 : 600,
        backBufferLength: dense ? 4 : many ? 8 : 30,
        liveSyncDurationCount: dense ? 2 : 3,
        manifestLoadingMaxRetry: 8,
        levelLoadingMaxRetry: 8,
        fragLoadingMaxRetry: 12,
        manifestLoadingRetryDelay: 1000,
        levelLoadingRetryDelay: 1000,
        fragLoadingRetryDelay: 1000,
      });
      rt.hls = hls;
      /* hls.js renders subtitles through the video element's native text
         tracks; the supported subtitleDisplay control follows the wall-wide
         caption state (its default is off, matching ours). */
      try {
        hls.subtitleDisplay = !!state.captions;
      } catch {}
      hls.on(Hls.Events.ERROR, (_e, d) => {
        if (!d?.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR) {
          try {
            hls.recoverMediaError();
            return;
          } catch {}
        }
        recover(
          isTwitch
            ? 'Twitch stream offline or unavailable'
            : 'Stream offline or unavailable',
        );
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        showStatus(ch, null);
        retries = 0;
        pb?.reconcile('manifest');
      });
      hls.loadSource(src);
      hls.attachMedia(v);
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) v.src = src;
    else {
      showStatus(
        ch,
        'This browser cannot play HLS. Use Chrome or Edge.',
        false,
      );
      return;
    }
    v.addEventListener('error', () => recover('Stream error'));
    let last = 0,
      stalled = 0;
    rt.intervals.push(
      setInterval(() => {
        if (!v.isConnected) return;
        if (!v.paused && v.currentTime === last) stalled++;
        else stalled = 0;
        last = v.currentTime;
        if (stalled >= 3) {
          stalled = 0;
          refreshChannel(ch.id, false);
        }
      }, 10000),
    );
    v.play().catch(() => {});
  }
  function refreshChannel(id, manual) {
    const ch = byId(id),
      rt = cells.get(id);
    if (!ch || !rt) return;
    rt.timers.forEach(clearTimeout);
    rt.timers = [];
    rt.intervals.forEach(clearInterval);
    rt.intervals = [];
    clearMedia(rt);
    rt.recovering = false;
    rt.mode = 'primary';
    const lab = rt.el.querySelector('.financial-cell-label');
    if (lab) {
      lab.textContent = ch.name;
      lab.title = ch.name;
    }
    mount(ch, rt);
  }
  function dims(n) {
    const fixed = {
      1: [1, 1],
      2: [2, 1],
      4: [2, 2],
      6: [3, 2],
      9: [3, 3],
      12: [4, 3],
      16: [4, 4],
      25: [5, 5],
      36: [6, 6],
      49: [7, 7],
      64: [8, 8],
    }[state.gridLayout];
    if (fixed) {
      const [cols, rows] = fixed;
      return [cols, Math.max(rows, Math.ceil(n / cols))];
    }
    if (state.gridLayout === 'custom') {
      const cols = Math.max(1, Math.min(12, Number(state.customGridColumns) || 6));
      const rows = Math.max(1, Math.min(12, Number(state.customGridRows) || 6));
      return [cols, Math.max(rows, Math.ceil(n / cols))];
    }
    if (n <= 1) return [1, 1];
    const r = els.area.getBoundingClientRect();
    let best = [
        Math.ceil(Math.sqrt(n)),
        Math.ceil(n / Math.ceil(Math.sqrt(n))),
      ],
      score = -1e9;
    for (let c = 1; c <= Math.ceil(Math.sqrt(n)) + 2; c++) {
      const rows = Math.ceil(n / c),
        ca = r.width / c / Math.max(1, r.height / rows),
        sc = -Math.abs(Math.log(ca / (16 / 9))) - (c * rows - n) * 0.08;
      if (sc > score) {
        score = sc;
        best = [c, rows];
      }
    }
    return best;
  }

  function gridUnits() {
    const ids = new Set(state.channels.map((c) => c.id));
    const pinned = state.priority.filter((id) => ids.has(id)).length;
    return Math.max(1, state.channels.length + pinned * 3);
  }
  function paintLayout() {
    const n = gridUnits(),
      [c, r] = dims(n);
    els.grid.style.gridTemplateColumns = `repeat(${c},minmax(0,1fr))`;
    els.grid.style.gridTemplateRows = `repeat(${r},minmax(0,1fr))`;
  }
  /* Lightweight per-cell control refresh — updates pin glyph, tier and
     fallback selectors and the label in place so grid synchronisation never
     needs to reinitialise a stream for chrome-only changes. */
  function refreshCellOverlay(ch, rt) {
    const pinBtn = rt.el.querySelector(`[data-pin-for="${ch.id}"]`);
    if (pinBtn) pinBtn.textContent = state.priority.includes(ch.id) ? '◆' : '◇';
    const tierSel = rt.el.querySelector(`[data-tier-for="${ch.id}"]`);
    if (tierSel && tierSel.value !== (ch.tier ? String(ch.tier) : ''))
      tierSel.value = ch.tier ? String(ch.tier) : '';
    const fbSel = rt.el.querySelector(`[data-fallback-for="${ch.id}"]`);
    if (fbSel && fbSel.value !== (ch.fallbackId || '')) fbSel.value = ch.fallbackId || '';
    if (rt.mode !== 'fallback') {
      const lab = rt.el.querySelector('.financial-cell-label');
      if (lab && lab.textContent !== ch.name) {
        lab.textContent = ch.name;
        lab.title = ch.name;
      }
    }
  }
  /* Synchronise the grid with the current arrangement order. Cells whose
     channels are unchanged keep their live media elements — only genuinely
     new channels are mounted and only removed channels are torn down.
     Reordering, pinning, tier changes and layout changes therefore never
     restart playback of unaffected tiles. */
  /* Cells are long-lived (reordering no longer rebuilds them), so fallback
     choices are refreshed here on every structural sync — custom channels may
     have been added or deleted since the cell was created. Refreshing during
     sync rather than on pointer/focus interaction avoids rebuilding the
     selector at the exact moment the browser is opening its dropdown. A
     signature comparison makes the refresh a no-op when nothing changed. */
  function refreshFallbackChoices(ch, root) {
    const sel = root.querySelector('.financial-fallback');
    if (!sel) return;
    const options = fallbackOptions(ch);
    const sig = options.map((c) => c.id).join('|') + '#' + (ch.fallbackId || '');
    if (sel.dataset.sig === sig) return;
    sel.dataset.sig = sig;
    const cur = ch.fallbackId || '';
    sel.innerHTML = '';
    sel.appendChild(new Option('No fallback', ''));
    options.forEach((c) => sel.appendChild(new Option(c.name, c.id)));
    sel.value = cur;
  }
  function syncGrid() {
    const order = displayOrder();
    const want = new Set(order.map((c) => c.id));
    for (const id of [...cells.keys()]) if (!want.has(id)) destroyCell(id);
    for (const ch of order) if (!cells.has(ch.id)) createCell(ch);
    for (const ch of order) {
      const rt = cells.get(ch.id);
      if (!rt) continue;
      rt.el.classList.toggle('priority-cell', state.priority.includes(ch.id));
      els.grid.appendChild(rt.el);
      refreshCellOverlay(ch, rt);
      refreshFallbackChoices(ch, rt.el);
    }
    els.empty.hidden = order.length !== 0;
    paintLayout();
    paintMutes();
  }
  function renderGrid() {
    syncGrid();
  }
  function badge(c) {
    if (!c.playback)
      return c.availability === 'subscription' ? 'subscription' : 'unavailable';
    return c.availability === 'verified'
      ? 'verified live'
      : c.availability === 'scheduled'
        ? 'scheduled live'
        : c.availability || 'unverified';
  }
  function libItem(c) {
    const row = document.createElement('div');
    row.className = 'financial-library-item';
    const main = document.createElement('div');
    main.className = 'financial-library-main';
    const n = document.createElement('strong');
    n.textContent = c.name;
    const m = document.createElement('span');
    m.className = 'financial-library-meta';
    const origin = [c.countryName || c.country, c.languages?.length ? c.languages.join('/') : '', c.region]
      .filter(Boolean)
      .slice(0, 2)
      .join(' · ');
    m.textContent = `${c.category} · ${badge(c)}${c.recommended ? ' · recommended' : ''}${origin ? ' · ' + origin : ''}${c.continuity ? ' · ' + c.continuity : ''}`;
    main.append(n, m);
    if (c.notes) {
      const small = document.createElement('small');
      small.textContent = c.notes;
      main.appendChild(small);
    }
    const act = document.createElement('div');
    act.className = 'financial-library-actions';
    const ex = byId(c.id),
      customDef = state.customChannels.find((x) => x.id === c.id),
      fav = btn(
        state.favourites.includes(c.id) || ex?.favorite ? '★' : '☆',
        'Favourite',
      );
    fav.addEventListener('click', () => toggleFav(c.id));
    act.appendChild(fav);
    if (c.playback) {
      const a = btn(
        ex ? 'Remove' : 'Add',
        ex ? 'Remove from grid' : 'Add to grid',
        'ghost',
      );
      a.addEventListener('click', () => {
        if (ex) removeChannel(c.id);
        else if (customDef) {
          state.channels.push({ ...customDef });
          save();
          renderAll();
        } else addCatalog(c);
      });
      act.appendChild(a);
    } else if (c.officialUrl) {
      const a = document.createElement('a');
      a.className = 'ghost';
      a.href = c.officialUrl;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Official page';
      act.appendChild(a);
    }
    if (customDef) {
      const e = btn('Edit', 'Edit custom channel', 'ghost');
      e.addEventListener('click', () => openCustom(customDef));
      const d = btn('Delete', 'Delete custom channel', 'ghost');
      d.addEventListener('click', () => {
        if (confirm('Delete this custom channel permanently?')) {
          state.customChannels = state.customChannels.filter(
            (x) => x.id !== c.id,
          );
          removeChannel(c.id);
        }
      });
      act.append(e, d);
    }
    row.append(main, act);
    return row;
  }
  function renderLibrary() {
    const q = els.libSearch.value.trim().toLowerCase(),
      cat = els.libCat.value || 'All';
    const custom = state.customChannels.map((c) => ({
      ...c,
      playback: { type: c.type },
      availability: 'custom',
      continuity: 'Custom live stream',
    }));
    let rows = [...custom, ...catalog.channels];
    if (cat === 'Favourites')
      rows = rows.filter(
        (c) => state.favourites.includes(c.id) || byId(c.id)?.favorite,
      );
    else if (cat !== 'All') rows = rows.filter((c) => c.category === cat);
    if (q)
      rows = rows.filter((c) =>
        `${c.name} ${c.category} ${c.availability} ${c.recommended ? 'recommended' : ''} ${c.countryName || ''} ${c.country || ''} ${c.region || ''} ${(c.languages || []).join(' ')} ${(c.sectors || []).join(' ')}`
          .toLowerCase()
          .includes(q),
      );
    els.libList.innerHTML = '';
    rows.forEach((c) => els.libList.appendChild(libItem(c)));
    els.libCount.textContent = `${rows.length} channel${rows.length === 1 ? '' : 's'}`;
  }
  function catalogToChannel(c) {
    const p = c.playback;
    return norm({
      id: c.id,
      name: c.name,
      category: c.category,
      type: p.type,
      url: p.url,
      handle: p.handle,
      livePath: p.livePath,
      videoId: p.videoId,
      officialUrl: c.officialUrl,
      availability: c.availability,
      favorite: state.favourites.includes(c.id),
    });
  }
  function addCatalog(c) {
    const ch = catalogToChannel(c);
    if (ch && !byId(ch.id)) state.channels.push(ch);
    save();
    renderAll();
    warnDuplication('Channel added');
  }
  function removeChannel(id) {
    state.channels = state.channels.filter((c) => c.id !== id);
    save();
    renderAll();
  }
  function toggleFav(id) {
    const i = state.favourites.indexOf(id);
    if (i >= 0) state.favourites.splice(i, 1);
    else state.favourites.push(id);
    const ch = byId(id);
    if (ch) ch.favorite = i < 0;
    save();
    renderLibrary();
  }
  function openLibrary() {
    els.libModal.hidden = false;
    els.libModal.setAttribute('aria-hidden', 'false');
    renderLibrary();
  }
  function closeLibrary() {
    els.libModal.hidden = true;
    els.libModal.setAttribute('aria-hidden', 'true');
  }
  function openCustom(ch) {
    editingId = ch?.id || null;
    els.cTitle.textContent = ch ? 'Edit live channel' : 'Add live channel';
    els.cName.value = ch?.name || '';
    els.cUrl.value = ch
      ? ch.url ||
        ch.login ||
        (ch.handle
          ? `https://www.youtube.com/@${ch.handle}/live`
          : ch.livePath
            ? `https://www.youtube.com/${ch.livePath}`
            : ch.videoId
              ? `https://youtu.be/${ch.videoId}`
              : '')
      : '';
    els.cType.value = ch?.type || 'auto';
    els.cCat.value = ch?.category || 'Custom';
    els.cTrans.checked = !!ch?.transcode;
    els.cErr.textContent = '';
    els.cModal.hidden = false;
    els.cModal.setAttribute('aria-hidden', 'false');
    if (ch) closeLibrary();
  }
  function closeCustom() {
    els.cModal.hidden = true;
    els.cModal.setAttribute('aria-hidden', 'true');
    editingId = null;
  }
  async function saveCustom(ev) {
    ev.preventDefault();
    els.cErr.textContent = '';
    const p = parseInput(els.cUrl.value, els.cType.value);
    if (p.error) {
      els.cErr.textContent = p.error;
      return;
    }
    const name = els.cName.value.trim();
    if (!name) {
      els.cErr.textContent = 'Enter a channel name.';
      return;
    }
    const id =
        editingId || `custom-${Date.now().toString(36)}-${state.customSeq++}`,
      ch = norm({
        ...p,
        id,
        name,
        category: els.cCat.value.trim() || 'Custom',
        custom: true,
        favorite: byId(editingId)?.favorite || false,
        transcode: p.type === 'hls' && els.cTrans.checked,
      });
    if (!ch) {
      els.cErr.textContent = 'The stream details are invalid.';
      return;
    }
    try {
      await transcodeHash(ch);
    } catch (e) {
      els.cErr.textContent = e.message;
      return;
    }
    const ci = state.customChannels.findIndex((c) => c.id === id);
    if (ci >= 0) state.customChannels[ci] = { ...ch };
    else state.customChannels.push({ ...ch });
    const i = state.channels.findIndex((c) => c.id === id);
    if (i >= 0) state.channels[i] = ch;
    else if (!editingId) state.channels.push(ch);
    save();
    closeCustom();
    renderAll();
    if (!editingId || i >= 0) warnDuplication('Channel saved');
  }
  function presetOptions() {
    const cur = els.preset.value;
    els.preset.innerHTML = '<option value="">Choose preset…</option>';
    (catalog.presets || []).forEach((p) => {
      const o = document.createElement('option');
      o.value = 'builtin:' + p.id;
      o.textContent = p.name;
      els.preset.appendChild(o);
    });
    state.customPresets.forEach((p) => {
      const o = document.createElement('option');
      o.value = 'custom:' + p.name;
      o.textContent = p.name + ' (mine)';
      els.preset.appendChild(o);
    });
    els.preset.value = cur;
  }
  function applyPreset() {
    const v = els.preset.value;
    if (!v) return;
    let arr = [];
    let builtin = null;
    if (v.startsWith('builtin:')) {
      const p = (catalog.presets || []).find((x) => 'builtin:' + x.id === v);
      builtin = p;
      arr = (p?.channels || [])
        .map(catById)
        .filter((c) => c?.playback)
        .map(catalogToChannel)
        .filter(Boolean);
      const fallbacks = p?.fallbacks || {};
      arr.forEach((ch) => {
        const fb = fallbacks[ch.id] ? playbackSource(fallbacks[ch.id]) : null;
        if (fb) ch.fallbackId = fb.id;
      });
      const tiers = p?.tiers || {};
      arr.forEach((ch) => {
        if (tiers[ch.id]) ch.tier = tiers[ch.id];
      });
    } else {
      const p = state.customPresets.find((x) => 'custom:' + x.name === v);
      arr = (p?.channels || []).map(norm).filter(Boolean);
    }
    if (!arr.length) {
      meta('Preset contains no playable channels.', true);
      return;
    }
    for (const c of arr.filter((x) => x.custom))
      if (!state.customChannels.some((x) => x.id === c.id))
        state.customChannels.push({ ...c });
    state.channels = arr;
    if (builtin && typeof builtin.autoArrange === 'boolean')
      state.autoArrange = builtin.autoArrange;
    if (builtin?.layout && document.querySelector(`#layout-select option[value="${builtin.layout}"]`))
      state.gridLayout = builtin.layout;
    save();
    renderAll();
    meta(`Applied preset: ${arr.length} live channels.`);
    /* Built-in curated presets are intentionally composed of complementary
       voices, so routine soft-overlap notes are noise there; hard warnings
       still surface. Custom presets are the owner's own composition and keep
       the complete messaging. */
    warnDuplication('Preset check', { overlapInMeta: !builtin });
  }
  function saveCurrentPreset() {
    if (!state.channels.length) {
      meta('Add channels before saving a preset.', true);
      return;
    }
    const name = prompt('Preset name:');
    if (!name) return;
    state.customPresets = state.customPresets.filter((p) => p.name !== name);
    state.customPresets.push({
      name,
      channels: state.channels.map((c) => ({ ...c })),
    });
    save();
    presetOptions();
    meta(`Saved preset “${name}”.`);
  }
  function renderCats() {
    const cats = ['All', 'Favourites', ...(catalog.categories || [])];
    els.libCat.innerHTML = '';
    [...new Set(cats)].forEach((c) => {
      const o = document.createElement('option');
      o.value = c;
      o.textContent = c;
      els.libCat.appendChild(o);
    });
    els.cats.innerHTML = '';
    [...(catalog.categories || []), 'Custom'].forEach((c) => {
      const o = document.createElement('option');
      o.value = c;
      els.cats.appendChild(o);
    });
  }
  function chrome() {
    els.layout.value = state.gridLayout;
    els.customGridLabel.hidden = state.gridLayout !== 'custom';
    els.customCols.value = String(state.customGridColumns || 6);
    els.customRows.value = String(state.customGridRows || 6);
    if (els.quality) els.quality.value = state.quality;
    if (els.autoArrange) els.autoArrange.checked = !!state.autoArrange;
    if (els.ccAll) els.ccAll.checked = !!state.captions;
    els.toolbar.classList.toggle('collapsed', state.toolbarCollapsed);
    els.peek.hidden = !state.toolbarCollapsed;
    presetOptions();
  }
  function renderAll() {
    chrome();
    renderGrid();
    if (!els.libModal.hidden) renderLibrary();
  }
  function refreshCatalogChannels() {
    let changed = false;
    state.channels = state.channels
      .map((ch) => {
        if (ch.custom) return ch;
        const cat = catById(ch.id);
        if (!cat?.playback) return ch;
        const updated = catalogToChannel(cat);
        if (!updated) return ch;
        updated.favorite = ch.favorite;
        updated.fallbackId = ch.fallbackId || null;
        if (ch.tier != null) updated.tier = ch.tier;
        if (
          ch.type !== updated.type ||
          ch.url !== updated.url ||
          ch.handle !== updated.handle ||
          ch.livePath !== updated.livePath ||
          ch.videoId !== updated.videoId ||
          ch.name !== updated.name ||
          ch.category !== updated.category
        )
          changed = true;
        return updated;
      })
      .filter(Boolean);
    if (changed) save();
  }
  async function loadCatalog() {
    try {
      const r = await fetch('/financial-channels.json', FETCH);
      catalog = await r.json();
      refreshCatalogChannels();
    } catch {
      meta('Could not load the channel library.', true);
    }
    renderCats();
    presetOptions();
  }
  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }
  function bind() {
    els.libBtn.addEventListener('click', openLibrary);
    els.emptyLib.addEventListener('click', openLibrary);
    els.addBtn.addEventListener('click', () => openCustom(null));
    els.libSearch.addEventListener('input', renderLibrary);
    els.libCat.addEventListener('change', renderLibrary);
    document
      .querySelectorAll('[data-close="library"]')
      .forEach((x) => x.addEventListener('click', closeLibrary));
    document
      .querySelectorAll('[data-close="custom"]')
      .forEach((x) => x.addEventListener('click', closeCustom));
    els.cForm.addEventListener('submit', saveCustom);
    els.layout.addEventListener('change', () => {
      state.gridLayout = els.layout.value;
      save();
      chrome();
      paintLayout();
    });
    const customGridChange = () => {
      state.customGridColumns = Math.max(1, Math.min(12, Number(els.customCols.value) || 6));
      state.customGridRows = Math.max(1, Math.min(12, Number(els.customRows.value) || 6));
      els.customCols.value = String(state.customGridColumns);
      els.customRows.value = String(state.customGridRows);
      save();
      paintLayout();
    };
    els.customCols.addEventListener('change', customGridChange);
    els.customRows.addEventListener('change', customGridChange);
    els.quality?.addEventListener('change', () => {
      state.quality = els.quality.value;
      save();
      meta(
        state.quality === 'low'
          ? 'Low quality preference saved; it applies to newly mounted HLS streams.'
          : 'Automatic quality preference saved.',
      );
    });
    els.autoArrange?.addEventListener('change', () => {
      state.autoArrange = !!els.autoArrange.checked;
      save();
      syncGrid();
      meta(
        state.autoArrange
          ? 'Bottom-first arrangement on: priority tier P1 sits in the bottom rows. Reordering tiles does not restart streams.'
          : 'Bottom-first arrangement off: tiles use your manual order.',
      );
    });
    els.ccAll?.addEventListener('change', () => {
      state.captions = !!els.ccAll.checked;
      save();
      applyCaptions();
      meta(
        state.captions
          ? 'Captions on where supported: native/HLS tiles respond immediately, YouTube embeds best-effort (cross-origin control is not guaranteed), burned-in captions cannot be controlled. Volume/mute unchanged.'
          : 'Captions off. Volume/mute unchanged.',
      );
    });
    els.applyPreset.addEventListener('click', applyPreset);
    els.savePreset.addEventListener('click', saveCurrentPreset);
    els.muteAll.addEventListener('click', () => {
      state.channels.forEach((c) => {
        state.muted[c.id] = true;
      });
      save();
      state.channels.forEach(applyAudio);
      paintMutes();
      meta('All channels muted.');
    });
    els.refreshAll.addEventListener('click', () => {
      state.channels.forEach((c) => refreshChannel(c.id, true));
      meta('Refreshing all live channels…');
    });
    els.fullscreen.addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else els.area.requestFullscreen?.().catch(() => {});
    });
    const toggle = (x) => {
      state.toolbarCollapsed = x;
      save();
      chrome();
      renderGrid();
    };
    els.barBtn.addEventListener('click', () => toggle(true));
    els.peek.addEventListener('click', () => toggle(false));
    els.restore.addEventListener('click', () => {
      if (
        confirm(
          'Clear the current grid and favourites? Custom presets are kept.',
        )
      ) {
        state.channels = [];
        state.favourites = [];
        state.priority = [];
        save();
        renderAll();
      }
    });
    window.addEventListener('online', () => {
      meta('Connection restored — refreshing streams.');
      state.channels.forEach((c) => refreshChannel(c.id, false));
    });
    window.addEventListener('offline', () =>
      meta(
        'Internet connection offline — streams will reconnect automatically.',
        true,
      ),
    );
    window.addEventListener('resize', debounce(paintLayout, 250));
    document.addEventListener('fullscreenchange', debounce(paintLayout, 150));
  }
  (async function () {
    bind();
    await loadCatalog();
    renderAll();
    meta(
      state.channels.length
        ? `${state.channels.length} live channel${state.channels.length === 1 ? '' : 's'} restored.`
        : 'Choose live channels from the library. All streams start muted.',
    );
  })();
})();
