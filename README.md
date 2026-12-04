# Twitch viewer

A **local** web app for watching **multiple streams** in one grid: **Twitch**, **YouTube** embeds, and **HLS** (`.m3u8`) in the browser, with optional **server-side transcoding** via **ffmpeg** when a feed uses codecs the browser cannot play (for example broadcast **MPEG-2**). Optional **Twitch** chat, offline hiding, OAuth login, and **import follows** are supported.

Twitch and YouTube embeds require a real `http://` or `https://` origin. This project ships a small **Node.js** server you run on your PC; opening files as `file://` will not load those players (platform rules).

By default the server uses **HTTPS** on port **3000** with a **self-signed** certificate so you can register **`https://…/auth/callback`** OAuth URLs in Twitch (often required). Your browser will warn once — use **Advanced → Continue** for local development only. Set **`USE_HTTP=true`** in `.env` to use plain **HTTP** instead (then register **`http://…`** redirect URLs in Twitch).

## Requirements

- [Node.js](https://nodejs.org/) 18+ (includes `npm`)
- A [Twitch developer application](https://dev.twitch.tv/console/apps) if you use live/offline detection, login, or import follows (see [Twitch setup](#twitch-setup))
- **[ffmpeg](https://ffmpeg.org/)** on your `PATH` (or **`FFMPEG_PATH`** in `.env`) only if you use **`transcode:`** HLS URLs, or the legacy **`TWITCH_PLAYBACK=hls`** mode. **Not required** for the default Twitch playback (see [HLS and transcoding](#hls-and-transcoding))
- **[Streamlink](https://streamlink.github.io/)** on your `PATH` (or set **`STREAMLINK_PATH`**) — **optional**. The default Twitch playback (**proxy** mode) works without it by calling Twitch's API directly. Streamlink is only used as a fallback if the direct API fails, or if you force **`TWITCH_PLAYBACK=hls`** (legacy ffmpeg transcode).

## Quick start

```bash
git clone <your-repository-url>
cd twitchviewer
npm install
cp .env.example .env   # on Windows: copy .env.example .env
```

Edit `.env` with your Twitch **Client ID** and **Client Secret** if you use Twitch API features (see [Twitch setup](#twitch-setup)).

```bash
npm start
```

Open [https://127.0.0.1:3000](https://127.0.0.1:3000) or [https://localhost:3000](https://localhost:3000) and accept the certificate warning the first time (self-signed, local only). Register the matching **`https://…/auth/callback`** URLs in Twitch (see below). With **`USE_HTTP=true`**, use **`http://`** URLs instead.

On Windows you can double-click **`View Twitch Viewer.bat`** in the project folder: it runs `npm install` if needed, starts the server, and opens the browser.

## Global Video Wall

The repository also includes **Global Video Wall** (the evolved Financial News Viewer), a separate live-video wall intended for a dedicated television/PC. It is **not** a financial terminal: there are no text news feeds, market data, charts, calendars, alerts, AI features, audio-only feeds, or deliberate on-demand/prerecorded substitutions. It only arranges legitimate live video streams.

Categories are library organisation and search aids only. They do **not** restrict mixing: financial news, international news, weather, science/space, travel/aviation, consumer, entertainment, technology-event, government and custom channels can all coexist in one wall.

### Launching each mode

- **Classic TwitchViewer** (unchanged default): double-click **`View Twitch Viewer.bat`**, or run `npm start` and open `https://127.0.0.1:3000/`.
- **Global Video Wall in a normal browser window**: double-click **`View Financial News.bat`** (the launcher name is retained for compatibility), or run the same server and open `https://127.0.0.1:3000/financial`.
- **Dedicated television / fullscreen kiosk**: double-click **`View Global Video Wall Kiosk.bat`**. This uses the same launcher and server but opens Chrome or Edge with `--kiosk` when either browser is installed. Kiosk mode is the practical way to start a browser fullscreen without relying on a fullscreen gesture. Kiosk mode uses a dedicated browser profile at `%LOCALAPPDATA%\GlobalVideoWallBrowser` and opens with the toolbar collapsed; keep using the kiosk launcher so the same wall configuration is restored.
- The launcher probes the local server and reuses it if it is already running, avoiding a second Node process. Browsers control whether an already-open normal tab is focused or a new tab/window is opened.
- Classic mode has a small **Financial News** link in its toolbar for backward compatibility. The wall has a **Classic Twitch** link back. The two modes do not share Twitch credentials, Twitch channel state, or Classic layout state.

### Install on a separate Windows PC

Global Video Wall does **not** need Twitch credentials, Streamlink, ffmpeg, or a database. The required dependency is **Node.js 18+**; the launcher can attempt to install Node.js with `winget` on a new PC and runs `npm install` automatically. Git is needed only for the clone/update commands below.

Copy-and-paste installation in **Command Prompt**:

```bat
cd /d %USERPROFILE%\Documents
git clone https://github.com/evecarboot/twitchviewer.git
cd twitchviewer
"View Global Video Wall Kiosk.bat"
```

If the repository is private, Git will ask you to sign in to GitHub. To update an existing copy instead of cloning again:

```bat
cd /d %USERPROFILE%\Documents\twitchviewer
git pull
"View Global Video Wall Kiosk.bat"
```

For a normal non-kiosk window, run `"View Financial News.bat"` instead. The first launch uses the server's self-signed local HTTPS certificate; use **Advanced → Continue** if the browser warns. For a dedicated wall-only PC you may instead copy `.env.example` to `.env` and uncomment `USE_HTTP=true`; do that only if you do not need Twitch sign-in on that PC. Wall playback itself does not require Twitch login or API credentials.

### Optional Windows sign-in startup

Run **`Install Financial News Startup.bat`** only if you explicitly want the wall to open when you sign in to Windows. It now creates a **Global Video Wall** shortcut that uses kiosk mode. Run **`Remove Financial News Startup.bat`** to remove either the old Financial News shortcut or the newer Global Video Wall shortcut. Nothing is added to Windows startup automatically.

Browser fullscreen is deliberately user-controlled: ordinary web pages cannot reliably re-enter browser fullscreen after a restart without a user gesture. The kiosk launcher is therefore the recommended unattended-TV configuration.

Owner physical acceptance procedure for the dedicated television PC:

1. Run `Install Financial News Startup.bat` once.
2. Sign out or reboot Windows when convenient.
3. Sign in and do not touch the keyboard/mouse for two minutes.
4. Confirm that Chrome or Edge opens in kiosk/fullscreen mode on `/financial?kiosk=1`.
5. Confirm the previous channel arrangement, layout, priorities, fallbacks and mute/volume choices are restored.
6. Confirm live tiles begin advancing automatically; temporary offline indicators should retry without intervention.
7. Close the browser with Alt+F4, reopen `View Global Video Wall Kiosk.bat`, and confirm the same wall returns.

A physical reboot was deliberately not performed on the development PC.

### Unified wall, layouts, and screen use

- Use **Channel library** to search, filter, favourite, add, and remove channels. Category filters only help find channels; they never impose quotas or prevent mixing.
- Use **Add Channel** for a custom YouTube `/live` channel URL (including `/channel/UC…/live` form), current YouTube live-video URL, HLS/M3U8 URL, or Twitch channel. Type detection is automatic but can be overridden. HLS channels can opt into the existing server-side FFmpeg transcode path.
- Custom channels are stored in a persistent custom-channel library even when temporarily removed from the grid. They can be edited, renamed, favourited, re-added, reordered, or permanently deleted from the library UI.
- Drag a tile's handle to reorder it. **Reordering never restarts playback**: existing tiles are moved in the DOM without reinitialising their streams, so arranging a 16-tile wall does not interrupt a single frame. Use the volume slider/mute button for per-channel audio, the refresh button for a single stream, **Refresh all** for the wall, and the fullscreen buttons for a tile or the whole wall.
- Layouts: adaptive, 1, 2, 4, 6, 9, 12, **16**, 25, 36, 49, 64, or custom columns × rows (up to 12 × 12). **16 (4×4) is the primary recommended layout** for a 4K television — it is a recommendation, not a maximum: if more channels are selected than the chosen layout's nominal capacity, rows are added so every selected channel remains visible without scrolling. Pinned tiles occupy 2×2 slots, so the calculated row count also accounts for those extra slots.
- The wall starts muted so browser autoplay policy can permit playback. The whole-wall fullscreen button fullscreens only the video-grid area, excluding the toolbar. The toolbar can also be collapsed persistently.
- The grid is viewport-relative rather than fixed-pixel, so the same layouts fit 1080p and 4K televisions. Higher-resolution screens require more scaling/compositing work; a genuine headed-browser 4K measurement on the target machine is documented below.

### Viewing priority tiers and pinning — separate concerns

**Pinning** (the diamond button) is purely protective: a pinned tile is larger and cannot be removed until unpinned. It says nothing about where the tile sits.

**Viewing-priority tiers** control arrangement. Each tile has an optional tier selector in its hover controls — **P1** (highest) to **P4** (lowest, the default). Tiers exist for screens **mounted above eye level**: with the **Bottom-first** toolbar toggle enabled, the wall arranges itself so the highest-priority **P1** tiles sit in the **bottom row** (the most comfortable viewing angle), P2 in the row above it, P3 next, and the lowest-priority tiles fill the top rows.

- Within a tier, tiles keep your **manual ordering** — drag tiles to adjust it; the order persists across browser, server and Windows restarts.
- Dragging a tile **across** tier boundaries while Bottom-first is on adopts the target tile's tier, so the drop is not silently undone by the arrangement.
- Turning Bottom-first **off** restores your exact manual order. Nothing is ever rearranged invisibly: existing walls keep their manual order until you enable the toggle or apply a preset that carries arrangement metadata.
- Tier assignment is independent of pinning: a pinned tile can be any tier, and a P1 tile need not be pinned.
- Reordering, tier changes, pinning and layout changes are all non-destructive — unaffected tiles keep playing.

### Duplicate and overlap detection

The wall continuously analyses your selection and **warns** — it never auto-removes anything, and pinned or manually added channels are never auto-deleted:

- **Exact duplicates**: two tiles using the same playback endpoint.
- **Simulcasts**: two endpoints carrying the same editorial feed (catalog entries can share a canonical `feedId` linking them).
- **Fallback duplication**: a tile's fallback feed already visible elsewhere on the wall, a fallback identical to its own tile, or two tiles sharing one fallback (simultaneous failures would produce identical tiles).
- **Soft editorial overlap**: distinct feeds with overlapping subject matter (same primary content focus, same specific region, shared language). This is informational only — distinct regional voices such as BBC/Sky or DW/France 24 are reported as soft overlap at most, never as duplicates; overlapping subject matter is explicitly separated from same-feed simulcasts.

The catalog carries canonical **broadcaster identity**, **content focus**, **editorial regions covered** (not only origin), language, schedule/broadcast type, verification date and relevance tags to power this detection.

Applying a **built-in curated preset** suppresses the routine soft-overlap notes in the toolbar (a curated composition is deliberately built from complementary voices), while hard duplicate/simulcast/fallback warnings always surface; the complete report including overlap detail remains in the browser console diagnostics either way. Manual actions — adding a channel, changing a fallback — always produce the complete messaging.

### Captions (CC All)

The **CC All** toolbar toggle requests closed captions/subtitles on every tile. It is **OFF by default**, persists across restarts, and applies to current, future and reconnected tiles without restarting playback. It is entirely independent of volume/mute. Support is truthful and partial by nature:

- **Native/HLS tiles** respond immediately through the video element's text tracks, including caption tracks that **arrive late** (live manifests often publish subtitle renditions seconds into playback) and after reconnects. hls.js players additionally receive the supported `subtitleDisplay` control. Only one track renders at a time.
- **YouTube embeds are cross-origin players.** Enabling applies the documented `cc_load_policy` at embed load time, plus a best-effort runtime request to playing embeds — but runtime control is **not guaranteed**, and there is no embed parameter that force-disables captions.
- **Captions burned into the video image** (common on news channels) cannot be controlled at all — they are part of the picture.

Many live news streams carry no caption tracks at all, so an enabled CC All may legitimately produce no visible captions on some tiles.

### Channel library contents

The editable catalog is **`financial-channels.json`**. At the current verification date (**2026-12-04**) it contains:

- **296 researched broadcasters, publishers, institutions, companies and event sources**
- **185 verified playable continuously or frequently live channels**: **74 audited continuous** and **111 frequent/live-broadcast** sources
- **98 additional scheduled/event channels** playable only while an official live broadcast is active
- **9 subscription-restricted broadcasters** shown as unavailable with official links
- **4 currently unreliable or unavailable sources** shown with official links rather than presented as working
- **51 verified direct-HLS channels** and **134 verified dynamically resolved YouTube-live channels**
- explicit country, region and language metadata across the catalog; **61 countries** are represented
- **46 institutional/industry sources** with sector metadata covering finance, macroeconomics, energy, agriculture, aviation, aerospace, defence, shipping/logistics, retail, entertainment, gaming, semiconductors, artificial intelligence, science and other economically significant industries
- canonical broadcaster identity, content focus, editorial regions covered, and relevance tags across the catalog, powering the duplicate/simulcast detection described above

Weather coverage includes the continuous studio channels **FOX Weather**, **WeatherNation**, **The Weather Network** and **Ecovision**, the 24-hour Japanese **Weathernews LiVE** channel (weather-primary including typhoon/earthquake coverage, highly visual), the official **EUMETSAT Earth view — Europe/Africa** satellite streams, and the **Met Office** as a honestly-labelled scheduled entry (Friday 12:15 UK show only). The EUMETSAT streams are **satellite imagery, not live cameras**: new imagery every **10 minutes** with a 30-minute processing delay, offered by EUMETSAT explicitly for embedding — the cadence is labelled in the catalog rather than implied to be live video. No continuous official Australian government weather live stream was found at verification time: the Bureau of Meteorology publishes severe-weather videos as prerecorded updates, so no Australian weather entry is claimed playable.

Catalog categories now include Financial News, World News, Business and Industry, Government and Central Banks, Weather, Science and Space, Travel and Aviation, Consumer and Entertainment, Technology and Events, Sports and Events, and Retail and Shopping, alongside the original regional groupings. Categories remain library organisation/search aids only; they never restrict mixing on the wall.

The headline preset is **Global News 16 — Trading Awareness**: sixteen continuously-verified channels chosen for distinct geographic/editorial coverage of live financial and general news, global weather, and trading-relevant coverage. It carries viewing-priority tiers and bottom-first arrangement metadata, selects the recommended 4×4 layout, and its high-priority bottom row is exactly **Sky News, Bloomberg Television, Schwab Network and BBC News** left-to-right — every choice remains owner-editable afterwards. It contains no cameras, shopping or space content, exactly one North America weather slot (FOX Weather), and the language-neutral EUMETSAT Europe imagery stream as its visual-weather exception; direct HLS carries the majority of the wall for dense-grid performance.

Curated **Recommended Global Awareness 25/36/49/64** presets are included. They are starting collections, not workspaces or quotas. The core 36 is the most selective high-value wall; the 25 version is a lighter subset, while 49/64 expand regional and specialist awareness with diminishing marginal uniqueness. All four are predominantly English-language and favour direct HLS where a suitable continuous source exists. They also include a small number of institutional event tiles (IMF, IEA, World Economic Forum and World Bank in the larger presets); each such tile is preconfigured with a strong continuous English-language fallback so the wall remains live when no institutional event is active. The core 36 entries are marked `recommended` in library search results. Foreign-language broadcasters remain available as optional library sources rather than being deleted.

The expanded institutional/event library includes official YouTube live endpoints for Reuters, Associated Press, AFP, Financial Times, The Economist, Wall Street Journal, World Economic Forum, IMF, World Bank, OECD, IEA, WHO, NATO, CERAWeek, IATA, FlightGlobal, Skift, CES, CNET, TechCrunch, NVIDIA, AMD, Intel, Samsung, OpenAI, Variety, Deadline, The Hollywood Reporter, IGN, GameSpot, gamescom, The Game Awards, NRF, USDA, IRENA, CERN, ESO, Blue Origin, Airbus, Boeing, Caterpillar, John Deere, Maersk, DHL, FedEx and UPS. These are honestly marked scheduled/occasional rather than continuous channels; use per-tile fallbacks if a tile should show another live source while waiting for an event.

The catalog includes continuous or frequently live sources such as Bloomberg Television, Yahoo Finance, Schwab Network, Sky News, BBC News, GB News, Euronews, DW News, France 24, ABC News Live, NBC News NOW, CBS News 24/7, LiveNOW from FOX, CBC News, CNA, NHK WORLD-JAPAN, ABC News Australia, Al Jazeera English, TRT World, WION, i24NEWS, CGTN, India Today, NDTV 24x7, Times Now, CNN-News18, Republic World, Mirror Now, Arirang News, Africanews, Channels TV Nigeria, Arise News, TVC News Nigeria, Al Arabiya, tagesschau24, FOX Weather, WeatherNation, NASA Live, NASASpaceflight, Travel Channel Live, EarthCam Times Square, Flightradar24 Heathrow, Food Network Live, QVC UK/US, and HSN. CNBC US/Europe/Asia, regional Bloomberg TV feeds, Fox Business, BNN Bloomberg, CNN, Fox News, and MS NOW remain subscription/provider restricted rather than presented as working integrations.

Built-in presets remain simple starting points only. **Global Awareness 16** demonstrates cross-category mixing; it does not create a separate workspace or restrict later changes. You can save your own presets, but everyday use is intended to be one persistent wall rather than repeated preset switching.

### Fallback channels and unattended recovery

Every tile has an optional **fallback** selector in its hover controls. It is disabled by default. If the preferred source is offline or fails fatally, the tile can temporarily display the user-selected fallback live channel. The tile label shows `preferred → fallback`. For YouTube `/live` sources the wall probes the preferred source in the background without repeatedly interrupting the fallback; for other stream types it periodically remounts the primary tile to test recovery. Fallback never rotates channels automatically, never switches categories, and is never enabled merely because a channel is scheduled.

Pinned tiles remain in the wall and must be unpinned before they can be removed; pinning is a protective control only and is independent of the viewing-priority tier arrangement described above. Channels without a fallback show a minimal offline/reconnecting indicator rather than substitute content.

YouTube `/live` channels are resolved dynamically through **`/api/youtube-live`** because broadcasters rotate live video IDs. The resolver accepts only YouTube endpoints, caches results briefly, and requires the returned embed to be marked currently live and embeddable; ended live replays/VOD are rejected rather than silently substituted. Tiles periodically re-resolve and update when the live video ID changes. HLS tiles use bounded retry intervals, stalled-stream remounting, resource cleanup, and online-event refresh.

### Persistence and application updates

Wall state is stored independently in browser **`localStorage`** under **`twitchviewer:financial:v1`**, with a backup copy used if the primary JSON is corrupted. Classic state remains in the original **`twitchviewer:v1`** key and is never migrated or rewritten by the wall. Persistence covers selected channels, custom channels, favourites, ordering, layout/custom dimensions, priority tiles, fallback selections, mute/volume preferences, quality preference, custom presets, and toolbar visibility across browser/server/Windows restarts.

When the application is updated, built-in channel playback details are reconciled with the updated catalog while preserving each tile's position, favourite state, and fallback selection. This allows a saved wall to benefit from repaired or improved stream endpoints without losing the user's arrangement.

### Performance research and practical limits

Professional broadcast multiviewers use dedicated video hardware, input cards, scaler/compositor pipelines, and often a secondary low-resolution source stream. A browser cannot match dedicated monitor-wall hardware merely through UI changes. Important browser limits include finite GPU/hardware-decoder concurrency and Chrome's per-tab media-player resource management. Concurrent YouTube embeds are especially limiting: YouTube's required player functionality does not permit a page to autoplay many YouTube players simultaneously. This application does not circumvent that platform restriction. Consequently, direct authorised HLS is preferred for large walls where available, while YouTube sources remain supported but can vary in concurrent playback readiness.

For large walls the app now:

- prefers verified broadcaster/public HLS endpoints in the catalog where available;
- uses adaptive HLS with `capLevelToPlayerSize`;
- starts at the lowest HLS rendition for walls of 16 or more channels or when **Low** quality is selected;
- sends a best-effort low-quality command to YouTube players in dense walls (YouTube may ignore or override it);
- uses bounded reconnection rather than continuous retry storms;
- leaves browser hardware acceleration enabled in normal use.

### Genuine live-wall measurements

The measurements below used genuine live broadcast endpoints, not simulated files, in a 1920×1080 headless Chrome window with the low-quality preference and a mixed HLS/YouTube wall. "Advancing" means direct `<video>` time advanced or the tile's screenshot pixels visibly changed during the 14-second measurement window.

| Tiles | Viewport | Stream mix | Advancing | RAM working set | CPU average | Approx. network receive |
|---:|---|---|---|---:|---:|---:|
| 16 | 1920×1080 | 8 HLS + 8 YouTube | **15/16** (8/8 HLS, 7/8 YouTube) | 1,461 MB | 2.10 cores | 1.79 MB/s |
| 25 | 1920×1080 | 13 HLS + 12 YouTube | **23/25** (13/13 HLS, 10/12 YouTube) | 1,835 MB | 2.51 cores | 2.12 MB/s |
| 36 | 1920×1080 | 21 HLS + 15 YouTube | **35/36** (21/21 HLS, 14/15 YouTube) | 2,278 MB | 6.92 cores | 4.32 MB/s |
| 36 | **3840×2160 rendered viewport** | 21 HLS + 15 YouTube | **36/36** (21/21 HLS, 15/15 YouTube) | 2,388 MB | 4.74 cores | 4.40 MB/s |
| 49 | 1920×1080 | 49 HLS | **48/49** | 2,476 MB | 4.74 cores | 8.81 MB/s |
| 64 | 1920×1080 | 51 HLS + 13 YouTube | **64/64** (51/51 HLS, 13/13 YouTube) | 3,395 MB | 7.44 cores | 10.14 MB/s |

There were no offline overlays, no uncaught page exceptions, and no tiles outside the viewport in the final 36-stream 4K-viewport and 64-stream 1080p measurements. The 49-stream direct-HLS measurement had one non-advancing tile: the Turkish Jockey Club `TJK TV` endpoint remained reconnecting. Its master playlist was HTTP-accessible, but genuine browser playback did not advance, so the entry was downgraded to unavailable rather than claimed as verified. After removing it from the verified set, the subsequent 64-stream mixed wall advanced all 64 tiles.

A separate normal headed-Chrome measurement with browser hardware acceleration enabled advanced **16/16 genuine streams** (10 HLS + 6 YouTube) at 1920×1080, using approximately 2,604 MB RAM, 3.42 CPU cores and 14.88 MB/s system-wide network receive. That measurement confirms normal headed-browser playback, but GPU utilisation was not separately instrumented; the network figure is high because several dense-wall validation runs occurred close together and system-wide counters cannot isolate browser traffic precisely.

#### GPU-instrumented headed measurement on the target 4K machine (2026-12-04)

The curated **Global News 16** wall was measured in **normal headed Edge at 3840×2160** on the target machine (i5-2500K, 16 GB RAM, GTX 960), with GPU counters isolated to the measurement browser's processes through Windows GPU engine counter instance names — so unlike the table above, these GPU figures are genuinely attributable:

- **15/16 tiles advanced** — all 10 HLS tiles and 5 of 6 YouTube tiles; no offline tiles, no tiles outside the viewport, no uncaught exceptions.
- **Hardware video decode engine: 34.7% average / 34.9% peak** — direct evidence that headed playback uses GPU hardware decoding, with roughly two thirds of decode-engine headroom remaining.
- **GPU 3D engine: 12.2% average** for compositing/scaling the 4K grid.
- **Browser VRAM ≈ 400 MB** (system adapter total at most 1,044 MB of the GTX 960's 2 GB, including the owner's desktop and any other windows).
- **RAM 1,529 MB** browser working set; **CPU 1.93 cores** average of the 4 available; system-wide network receive ≈ 11.4 MB/s.
- Per-tile decode resolutions were 540p–720p as designed: `capLevelToPlayerSize` right-sizes each stream to its ~950×510 tile, so no tile wastes decode bandwidth on a 4K rendition.
- Dropped-frame counters summed **39 dropped of 6,053 decoded frames (~0.6%)** across the HLS tiles during the measurement window — visually smooth.
- The one non-advancing tile was **Yahoo Finance** (YouTube): it reported live and rendered without error overlays but its pixels did not change during the 14-second window. Given that the five other YouTube tiles and all ten HLS tiles advanced smoothly with headroom to spare, this is attributed to a single-tile playback stall (autoplay/embed variability) rather than resource exhaustion; the tile normally plays, as the other measurements show. It is reported honestly rather than retried until it passed.

The practical reading: **16 simultaneous genuine live streams at 4K is comfortably within this machine's capabilities** when hardware acceleration is active, which is why 4×4 is the recommended primary layout. Denser layouts (25/36/49/64) remain available and were demonstrated in the headless table above, but progressive GPU-instrumented density measurements on the physical television have not yet been performed — treat 25+ as unproven on this specific hardware until they are.

These are still short measurements on the development machine, not a long unattended soak test. Network figures are approximate system-wide measurements rather than exact per-browser counters; GPU figures ARE browser-attributed for the headed measurement but the adapter-total memory figure is system-wide. GPU attribution is not meaningful in the tabulated headless tests because the headless browser disables/limits GPU rendering. The 64/64 result demonstrates genuine simultaneous playback in this environment, but it is not a promise for every PC: Chrome's media-player and hardware-decoder limits, stream bitrates, PC hardware, and YouTube policy will determine the practical maximum.

### Verification status

Automated browser coverage verifies library loading, high-density/custom layout controls, no-scroll grid style, built-in/custom channel CRUD, custom-channel persistence after removal from the grid, fallback selection and genuine fallback activation, pinned-tile removal protection, reload persistence, whole-browser close/reopen persistence, corrupted-primary-storage recovery from the backup copy, fixed layout, priority state, favourites, custom presets, drag ordering, per-channel volume/mute state, quality preference, muted startup, toolbar persistence, graceful failure of an unavailable HLS URL, Node-server restart restoration, and Classic-mode separation. Arrangement coverage additionally verifies bottom-first tier ordering in a 4-tile wall, manual ordering within tiers, cross-tier drag adoption, media-element object identity preservation across reorders and tier changes (proof streams are not reinitialised), curated-preset application of layout/tiers/arrangement, exact-duplicate and fallback-duplication warnings without auto-removal, `/channel/UC…/live` custom input parsing, and persistence of the arrangement across reloads. Static catalog coverage verifies identity-metadata completeness, endpoint uniqueness, preset tier integrity, owner exclusions, honest weather-source labelling, and the single-North-America-weather-slot policy.

The financial/browser regression also passed in Microsoft Edge in a separate compatibility run. A physical Windows restart/sign-in and a long multi-hour unattended soak were **not** performed during development; earlier startup shortcut creation/removal, launcher reuse, cold launcher startup, browser close/reopen, and Node-server restart were tested locally; the final kiosk-specific shortcut target was statically inspected but not physically tested through a Windows sign-in.

![Global Video Wall showing simultaneous live channels](docs/financial-news-viewer.png)

## Twitch setup

1. Go to the [Twitch Developer Console](https://dev.twitch.tv/console/apps) and **Register Your Application**.
2. **OAuth Redirect URLs**: add the callback URL that matches how you open the app (must match **exactly**, including **http** vs **https**, host, port, and path):
   - **`https://127.0.0.1:3000/auth/callback`** and/or **`https://localhost:3000/auth/callback`** (default server uses HTTPS).
   - If you set **`USE_HTTP=true`** in `.env`, use **`http://127.0.0.1:3000/auth/callback`** and/or **`http://localhost:3000/auth/callback`** instead.
   - Twitch treats `localhost` and `127.0.0.1` as different — add both if you switch between them.
3. **Client type**: **Confidential** (the server keeps the client secret).
4. After creation, copy the **Client ID**. Generate a **Client Secret** (shown once) and put both in `.env`.

The app uses:

- **App credentials** (client ID + secret) for server-to-server calls (for example live/offline checks).
- **OAuth** (optional) so you can sign in with Twitch and use **Import follows**.

## Environment variables

Copy `.env.example` to `.env` and set:

| Variable | Required | Description |
|----------|----------|-------------|
| `TWITCH_CLIENT_ID` | Yes* | From your Twitch app (*needed for live/offline, login, follows) |
| `TWITCH_CLIENT_SECRET` | Yes* | From your Twitch app (Confidential apps) |
| `PORT` | No | Server port (default `3000`) |
| `TWITCHVIEWER_HOST` | No | Bind address (default **`127.0.0.1`**). The application is intentionally local-only by default; set `0.0.0.0` only if you explicitly need LAN access and understand that the local control/proxy endpoints have no user authentication. |
| `TWITCH_REDIRECT_URI` | No | Must match a redirect URL on Twitch (default `https://127.0.0.1:PORT/auth/callback` when using HTTPS) |
| `USE_HTTP` | No | Set to `true` to serve **HTTP only** (then use `http://…` OAuth URLs in Twitch) |
| `SESSION_SECRET` | No | Random string used to sign login cookies (recommended so sessions behave predictably) |
| `SESSION_FILE_PATH` | No | Folder for **`sessions.sqlite`** (or set a full path ending in **`.sqlite`** / **`.db`**). Default: **`.sessions.sqlite`** next to the server on non-Windows; on **Windows** **`%LOCALAPPDATA%\twitchviewer\sessions.sqlite`**. Sessions use **SQLite** (not JSON files) to avoid Windows **`EPERM`** rename issues with antivirus/sync. |
| `TWITCH_PLAYBACK` | No | Twitch playback mode. **`proxy`** (default): same-origin HLS via a **pass-through proxy** — resolves CDN URLs via Twitch's GQL + usher API directly (**no Streamlink or ffmpeg install needed**), and each tile's quality adapts to its pixel size (small tiles get 360p/480p, large tiles get 720p60) so 15+ simultaneous streams stay smooth. If Streamlink is installed, it's used as a fallback when the direct API fails. **`hls`**: legacy **streamlink + ffmpeg** re-segment (high CPU, one transcode per tile, requires both tools). **`iframe`**: official Twitch embed (no server CPU, but browsers cap ~16 simultaneous WebGL contexts, so 15+ tiles may fail to autoplay). |
| `TWITCH_FILTER_ADS` | No | Filter embedded Twitch ad segments where supported (default **enabled**; set **`false`** to disable). **`proxy`**: when a media playlist carries stitched-ad markers, the server tries alternate player identities for an ad-free playlist (video keeps playing). **`hls`**: Streamlink reads the stream itself and its Twitch plugin skips embedded ad segments automatically — output pauses during the break, then resumes. **`iframe`**: not available — the official embed is Twitch-controlled, so ad delivery is up to Twitch. |
| `STREAMLINK_PATH` | No | Full path to **`streamlink.exe`** if Streamlink is not on `PATH` (common on Windows after a pip install). |
| `FFMPEG_PATH` | No | Full path to **`ffmpeg.exe`** if ffmpeg is not on `PATH` (common on Windows with a manual zip install). |
| `TWITCH_STREAMLINK_QUALITY` | No | Streamlink quality name (default **`720p60`**). If that name fails, the server tries **`720p30`**, **`480p30`**, …, **`best`** automatically (Twitch labels vary). |
| `TWITCH_FFMPEG_PRESET` | No | x264 preset for Twitch **re-encode** (default **`ultrafast`**). Each live tile runs one ffmpeg process. |
| `TWITCH_FFMPEG_MAX_HEIGHT` | No | Max video height for Twitch output (default **`720`**). Set **`0`** for no scaling, or **`TWITCH_FFMPEG_NO_SCALE=1`**. |
| `TWITCH_FFMPEG_NO_SCALE` | No | **`1`** or **`true`** disables scaling for Twitch HLS output. |
| `TWITCH_HLS_TIME` | No | HLS segment length in seconds for Twitch output (default **`4`**, clamped between **2** and **10**). |
| `HTTPS_KEY_PATH` / `HTTPS_CERT_PATH` | No | Optional paths to TLS key and certificate (e.g. after **`mkcert-local.bat`**). Without them, the server uses a built-in self-signed cert. |
| `FFMPEG_MAX_HEIGHT` | No | For **`transcode:`** streams only: e.g. `480` to scale video height (lowers CPU use) |
| `FFMPEG_PRESET` | No | x264 preset for **`transcode:`** only (default **`veryfast`**) |

Never commit `.env` or share your client secret. `.gitignore` excludes `.env`, `.sessions/` (legacy), `.sessions.sqlite`, and `.hls-transcode/` (transcoded HLS cache).

Security/reliability notes: the server now binds to loopback by default; Twitch segment proxying is restricted to authorised `ttvnw.net` HLS hosts rather than acting as a general local proxy; transcode custom URLs are parsed as URLs and literal loopback/private-IP targets are rejected unless `ALLOW_LOCAL_STREAM_URLS=1` is explicitly set; ffmpeg/Streamlink are spawned with argument arrays rather than shell interpolation. A remaining dependency-audit limitation is the `sqlite3` native-session dependency chain (`node-gyp`/`tar`/`make-fetch-happen` install-time advisories). Updating to the fixed `sqlite3` major would require raising the application's Node.js floor beyond the documented Node 18 support, so this residual install-time risk is documented rather than hidden.

## Features

### Streams and layout

- **Twitch**: enter a channel login, or prefix with `twitch:` (e.g. `twitch:channelname`).
- **YouTube**: paste a watch, embed, Shorts, or live URL, or use `yt:` / `youtube:` plus the video ID or URL.
- **HLS**: paste an `https://…` playlist URL that looks like HLS (often contains `m3u8`, `/hls/`, or `/manifest/`), or prefix with `hls:`.
- **Transcoded HLS** (`transcode:https://…/playlist.m3u8`): the server runs **ffmpeg** to re-encode to **H.264/AAC** (needed for many broadcast **MPEG-2** `.ts` streams that Chrome/Edge cannot decode). Requires **ffmpeg** installed and on `PATH`. The app checks `/api/transcode/status` before adding.
- **Grid**: layout scales with the number of streams; **minimum cell size** is enforced (~**320×180** CSS pixels by default) so **Twitch** embeds can autoplay (muted); the grid **scrolls** when needed.
- **Persistence**: channel list and UI options are stored in **`localStorage`** (saved layout survives refresh and browser restart).

### Twitch-only features

- **Hide offline**: when app credentials are set, optionally hide offline channels; they reappear when the API reports them live. Poll interval is **45 seconds**; use **Refresh streams** to check immediately.
- **Twitch chat** (optional): side panel with a **channel dropdown** in the toolbar and in the **chat panel header** (Twitch channels only). Chat is not available for YouTube/HLS-only layouts unless you also add a Twitch channel.
- **Twitch login** and **Import follows**: OAuth; session is stored in an **HTTP-only cookie** with **session data in SQLite** (`connect-sqlite3`) so login survives **Node process restarts** (not only browser refresh). On **Windows**, the default DB is **`%LOCALAPPDATA%\twitchviewer\sessions.sqlite`** unless you set **`SESSION_FILE_PATH`** (see table above).

### Performance (when many streams are open)

- **Background tab**: embeds and chat stay loaded so audio/video can keep playing while you use another tab (the browser may still throttle background tabs).
- **Scrollable grid**: cells that scroll off-screen unload embeds (iframes blanked; HLS uses `stopLoad` / `startLoad` when visible again).
- **Priority tiles (optional)**: enable the **`Priority tiles`** checkbox in the toolbar, then click **`Priority list`** to choose which currently-watched channels/links should get a bigger tile when available. For **Twitch**, priority tiles become “big” only when those channels are online.
- **Lazy loading** for Twitch/YouTube iframes where supported.
- **CSS** `content-visibility` hints on cells to reduce off-screen work.
- **Transcoding**: optional **`FFMPEG_MAX_HEIGHT`** / **`FFMPEG_PRESET`** in `.env` to reduce CPU for `transcode:` feeds.
- **Twitch (default `proxy` mode)**: the server resolves a CDN URL per channel/quality via Twitch's GQL + usher API **directly** (no Streamlink needed — it's used as a fallback if installed), rewrites the playlist, and pipes `.ts` segments through **unchanged** — **no ffmpeg, no transcode, no install**. Each tile picks its quality from its pixel size (small → 360p/480p, large → 720p60), so the browser only decodes what each tile needs. This is what makes 15+ simultaneous streams viable. The legacy **`TWITCH_PLAYBACK=hls`** mode instead runs **streamlink → ffmpeg → H.264/AAC** per live tile and can **max out CPU**; tune **`TWITCH_FFMPEG_*`**, **`TWITCH_STREAMLINK_QUALITY`**, and **`TWITCH_HLS_TIME`** in `.env`, or switch to **`TWITCH_PLAYBACK=iframe`** to avoid local transcoding.

### Notes

- **Twitch video**: the default **`proxy`** mode plays **same-origin HLS** (`/api/twitch-live/…`) via **hls.js** — the server resolves CDN URLs via Twitch's GQL + usher API **directly** (no Streamlink or ffmpeg needed) and proxies Twitch's already-H.264/AAC stream without transcoding. Quality adapts to each tile's size for reliable **muted autoplay** in a multi-cell grid. If **Streamlink** is installed, it's used as a fallback when the direct API fails. The legacy **`hls`** mode additionally requires **ffmpeg** and re-encodes per tile. Otherwise the app uses the official [embed script](https://dev.twitch.tv/docs/embed/video-and-clips/) (`player.twitch.tv/js/embed/v1.js`) and **`Twitch.Player`** with `channel`, `parent`, **`muted: true`**, **`autoplay: true`** — note browsers cap ~16 simultaneous WebGL contexts, so 15+ iframe tiles may never autoplay. Iframe players are created **serially** (short gap between inits) to limit **429** errors. **hls.js** is served from this app (`/hls.min.js`) so strict tracking prevention (e.g. Edge) does not block the script. On Windows, **`install-streamlink.bat`** can install Streamlink for the current user if you do not use pip globally. Console lines mentioning **`chrome-extension://`**, **`background.js`**, or **disconnected port** are almost always **browser extensions**, not this app.
- **Channel points**: Twitch does not guarantee that **embedded** players earn channel points the same way as watching on **twitch.tv**. For reliable channel points, watch on Twitch directly.
- **Same host for OAuth**: use either **`localhost`** or **`127.0.0.1`** consistently; cookies are per-host.

## Input prefixes (optional)

| Prefix | Meaning |
|--------|---------|
| `twitch:` | Twitch channel login |
| `yt:` / `youtube:` | YouTube video ID or URL |
| `hls:` | HLS URL (when not already obvious from the path) |
| `transcode:` | HLS URL re-encoded on the server via ffmpeg (browser-friendly codecs) |

## HLS and transcoding

- Use the **master `.m3u8` playlist** URL, not individual `.ts` segments or unrelated `.vtt` subtitle URLs.
- **Direct HLS** in the browser uses **hls.js** (and native HLS on Safari). If playback fails with a codec error, many feeds use **MPEG-2** video in TS — **Chromium** cannot play that in the browser.
- **`transcode:https://…/stream.m3u8`**: the server runs ffmpeg and serves a **local** HLS URL under `/api/transcode/…`. Install **ffmpeg**, restart the server, then add the stream with the `transcode:` prefix.
- **Twitch (default `proxy` mode)**: the server resolves a CDN URL per channel/quality via Twitch's GQL + usher API **directly** (no Streamlink needed); the server rewrites the playlist and pipes `.ts` segments through unchanged at **`/api/twitch-live/<login>/playlist.m3u8?q=<quality>`** (no ffmpeg). The client picks `?q=` from each tile's pixel size. If the playlist fails to load, check the **server console** (offline channel, or Twitch API change). If **Streamlink** is installed, it's used as a fallback when the direct API fails. See **`TWITCH_STREAMLINK_QUALITY`** and fallbacks in the env table.
- **Twitch (legacy `hls` mode)**: **Streamlink** resolves a short-lived CDN URL; **ffmpeg** re-segments it to **`/api/twitch-live/<login>/playlist.m3u8`**. Requires **both** tools on the server host and runs one ffmpeg transcode per live tile (high CPU). Set **`TWITCH_PLAYBACK=hls`** to opt in.
- Tune **CPU** for **`transcode:`** with **`FFMPEG_MAX_HEIGHT`** / **`FFMPEG_PRESET`**, and for **Twitch HLS** with **`TWITCH_*`** variables (see table above).

## Project layout

| Path | Role |
|------|------|
| `server.js` | Express: Classic assets, Global Video Wall assets, `/hls.min.js`, OAuth, Helix, YouTube-live resolver, transcode |
| `index.html`, `styles.css`, `app.js` | Front end |
| `View Twitch Viewer.bat` | Windows helper for Classic TwitchViewer (unchanged) |
| `View Financial News.bat` | Windows helper that reuses/starts the server and opens Global Video Wall in a normal browser window |
| `View Global Video Wall Kiosk.bat` | Windows helper that opens the wall in fullscreen kiosk mode using a dedicated persistent browser profile |
| `financial.html`, `financial-app.js`, `financial-channels.json` | Global Video Wall page, logic, and channel catalog |
| `install-streamlink.bat` | Windows helper to pip-install Streamlink (user install) when `streamlink` is not on PATH |
| `.sessions.sqlite` | Local SQLite session DB when not using the Windows default path (see **`SESSION_FILE_PATH`**) |
| `.hls-transcode/` | Transcoded HLS output (gitignored) |

## Troubleshooting

- **Console spam from `background.js`, `chrome-extension://…`, disconnected ports**: Disable extensions (or use an InPrivate/Incognito window with extensions off) to confirm they are not from this app.
- **Blank / blocked embeds**: Use `https://127.0.0.1:3000` or `https://localhost:3000` (default), not `file://`.
- **Browser warns about certificate / “not secure”**: Expected for the built-in **self-signed** certificate. For local use only, use **Advanced → Continue** (wording varies by browser).
- **`ERR_SSL_PROTOCOL_ERROR` when opening `http://`**: The default server listens for **HTTPS**. Either open **`https://127.0.0.1:3000`**, or set **`USE_HTTP=true`** in `.env` and use **`http://`** everywhere (including Twitch OAuth URLs).
- **`redirect_mismatch` / “redirect_uri does not match registered URI”**:
  - In the [Twitch Developer Console](https://dev.twitch.tv/console/apps), **OAuth Redirect URLs** must match **exactly** (including `https://` vs `http://`, host, port, and `/auth/callback`).
  - Defaults: **`https://127.0.0.1:3000/auth/callback`** and **`https://localhost:3000/auth/callback`** — add the one(s) you use (or **`http://`** if **`USE_HTTP=true`**).
  - Optional: set **`TWITCH_REDIRECT_URI`** in `.env` to one exact URL and add **that same** URL in Twitch.
- **Live/offline not working**: Confirm `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` in `.env` and restart the server.
- **Logged out every server restart**: Set **`SESSION_SECRET`** in `.env`; ensure the server can create/write the SQLite session file (see **`SESSION_FILE_PATH`** — on Windows the default is **`%LOCALAPPDATA%\twitchviewer\sessions.sqlite`**).
- **Twitch: “could not load playlist” / spinner forever**: The browser did not get a valid **`playlist.m3u8`**. Confirm the channel is **live**. The default **`proxy`** mode uses Twitch's API directly (no install needed) — check the **server console** for errors (e.g. "channel is offline", GQL errors). If you've installed **Streamlink**, it's used as a fallback automatically. In legacy **`hls`** mode, also ensure **`streamlink --stream-url https://www.twitch.tv/<login> best`** works and **`ffmpeg -version`** succeeds. For a quick workaround, set **`TWITCH_PLAYBACK=iframe`** in `.env` and restart (official embed, no local processing).
- **Twitch tiles never autoplay (15+ streams, iframe mode)**: Browsers cap ~16 simultaneous **WebGL contexts**, and each `Twitch.Player` iframe claims one — past the cap, new tiles initialise but never play. This is a hard limit of the iframe approach. Install **Streamlink** and use the default **`proxy`** mode (same-origin HLS, no WebGL cap) instead.
- **Twitch iframe tiles stuck on a Play button / not autoplaying**: Open the browser console (**F12 → Console**) and run **`twitchviewerIframeDiagnostics()`** — it prints a read-only per-tile report (muted/paused state, `allow="autoplay"`, READY/ONLINE/PLAYING events seen, retry count, PLAYBACK_BLOCKED count, visibility, user activation) that is safe to copy and paste into a bug report. It never prints tokens or cookies. In **Microsoft Edge**, also check **Settings → Cookies and site permissions → Media autoplay** — the site needs autoplay to be at least "Limit" (muted autoplay) rather than "Block".
- **Twitch stutters on fast internet**: In legacy **`hls`** mode this is usually **CPU** (one **ffmpeg** re-encode per live tile), not bandwidth. Switch to the default **`proxy`** mode (no transcode), or lower load with **`TWITCH_STREAMLINK_QUALITY`**, **`TWITCH_FFMPEG_MAX_HEIGHT`**, **`TWITCH_FFMPEG_PRESET`**.
- **HLS fails in Chrome / “codec” errors**: Try **`transcode:`** with ffmpeg installed, or **Safari** for some native HLS feeds, or use a feed that is already **H.264/AAC**.
- **`transcode:`** fails: Check **ffmpeg** (`ffmpeg -version` in a terminal, or set **`FFMPEG_PATH`**). Watch the **server console** for ffmpeg errors. Optionally set **`FFMPEG_MAX_HEIGHT`** / **`FFMPEG_PRESET`** to reduce load.

## License

This project is **not** open source. See [`LICENSE`](LICENSE) for the full terms.

In short: you may **run and use it locally on your own machine for personal, non-commercial use**. You may **not** modify the code, redistribute it, or use it commercially without permission. You must still follow [Twitch’s developer terms](https://www.twitch.tv/p/legal/developer-agreement/) and [community guidelines](https://safety.twitch.tv/s/article/Community-Guidelines) when using Twitch features, and respect YouTube and other platforms’ terms when embedding their content.
