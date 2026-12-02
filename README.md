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

## Financial News Viewer

The repository also includes **Financial News Viewer**, a separate live-video wall intended for a dedicated PC. It is **not** a financial terminal: there are no text news feeds, market data, charts, calendars, alerts, AI features, or on-demand/prerecorded substitutions. It only arranges legitimate live video streams.

### Launching each mode

- **Classic TwitchViewer** (unchanged default): double-click **`View Twitch Viewer.bat`**, or run `npm start` and open `https://127.0.0.1:3000/`.
- **Financial News Viewer**: double-click **`View Financial News.bat`**, or run the same server and open `https://127.0.0.1:3000/financial`.
- The financial launcher first probes the local server and reuses it if it is already running, avoiding a second Node process. Browsers may still open another tab if one is already open; exact foreground-tab reuse is browser-controlled.
- Classic mode also has a small **Financial News** link in its toolbar. Financial mode has a **Classic Twitch** link back. Financial mode is intentionally a separate page and does not share Twitch credentials, Twitch channel state, or Classic layout state.

### Install on a separate Windows PC

Financial News Viewer does **not** need Twitch credentials, Streamlink, ffmpeg, or a database. The only required dependency is **Node.js 18+**; **`View Financial News.bat`** can attempt to install Node.js with `winget` on a new PC and runs `npm install` automatically. Git is needed only for the clone/update commands below.

Copy-and-paste installation in **Command Prompt**:

```bat
cd /d %USERPROFILE%\Documents
git clone https://github.com/evecarboot/twitchviewer.git
cd twitchviewer
"View Financial News.bat"
```

If the repository is private, Git will ask you to sign in to GitHub. To update an existing copy instead of cloning again:

```bat
cd /d %USERPROFILE%\Documents\twitchviewer
git pull
"View Financial News.bat"
```

The first launch uses the server's self-signed local HTTPS certificate; use **Advanced → Continue** if the browser warns. For a dedicated financial-only PC you may instead copy `.env.example` to `.env` and uncomment `USE_HTTP=true`; do that only if you do not need Twitch sign-in on that PC. Financial playback itself does not require Twitch login or API credentials.

The launcher reuses an already-running server on port 3000, restores the browser-persisted wall, and otherwise starts one foreground Node process. Close the launcher command window to stop that server. Browsers control whether an already-open tab is focused or a new tab is opened.

### Optional Windows sign-in startup

Run **`Install Financial News Startup.bat`** only if you explicitly want Financial News Viewer to open when you sign in to Windows. It creates a shortcut in the current user's Startup folder. Run **`Remove Financial News Startup.bat`** to remove it. Nothing is added to Windows startup automatically.

### Financial channels

The editable catalog is **`financial-channels.json`**. At the initial verification date (**2026-12-02**) it contains:

- **47 researched broadcasters/institutional sources**
- **24 verified playable live channels**
- **9 additional scheduled/event channels** that are playable only while an official live broadcast is active
- **11 subscription-restricted broadcasters** shown as unavailable with official links
- **3 currently unavailable sources** shown with official links

Verified continuously usable channels include Bloomberg Television, Yahoo Finance, Schwab Network, CNBC-TV18, NDTV Profit, Sky News, BBC News, GB News, Euronews English, DW News, France 24 English, ABC News Live, NBC News NOW, CBS News 24/7, LiveNOW from FOX, CBC News, CNA, NHK WORLD-JAPAN, ABC News Australia, Al Jazeera English, TRT World, WION, i24NEWS English, and United Nations UNTV. CNBC US/Europe/Asia, regional Bloomberg TV feeds, Fox Business, BNN Bloomberg, CNN, Fox News, and MS NOW are marked as subscription/provider restricted rather than presented as working integrations.

Built-in presets are **London Markets**, **US Markets**, **Asian Markets**, and **Global News**. Presets include only channels whose playback was verified at catalog-verification time. You can save your own presets in the browser.

### Financial usage

- Use **Channel library** to search, filter, favourite, add, and remove built-in channels.
- Use **Add Channel** for a custom YouTube `/live` channel URL, current YouTube live-video URL, HLS/M3U8 URL, or Twitch channel. Type detection is automatic but can be overridden. HLS channels can opt into the existing server-side FFmpeg transcode path.
- Custom channels are stored in a persistent custom-channel library even when temporarily removed from the grid. They can be edited, renamed, favourited, re-added, reordered, or permanently deleted from the library UI.
- Drag a tile's handle to reorder it. Use the diamond button for a larger priority tile, the volume slider/mute button for per-channel audio, the refresh button for a single stream, **Refresh all** for the wall, and the fullscreen buttons for a tile or the whole wall.
- Layouts: adaptive, 1, 2, 4, 6, 9, 12, or 16 tiles. The wall starts muted so browser autoplay policy can permit playback.

### Financial persistence and recovery

Financial state is stored independently in browser **`localStorage`** under **`twitchviewer:financial:v1`**, with a backup copy used if the primary JSON is corrupted. Classic state remains in the original **`twitchviewer:v1`** key and is never migrated or rewritten by Financial News Viewer. Financial persistence covers selected channels, custom channels, enabled grid selection, favourites, ordering, layout, priority tiles, mute/volume preferences, quality preference, custom presets, and toolbar visibility across browser/server/Windows restarts.

YouTube `/live` channels are resolved dynamically through **`/api/youtube-live`** because broadcasters rotate live video IDs. The resolver accepts only YouTube endpoints, caches results briefly, and requires the returned embed to be marked currently live and embeddable; ended live replays/VOD are rejected rather than silently substituted. Tiles periodically re-resolve and update when the live video ID changes. HLS tiles use bounded retry intervals, stalled-stream remounting, and online-event refresh. Offline or scheduled channels show a minimal offline/reconnecting tile rather than replacement content.

### Financial verification status

Automated browser coverage verifies library loading, built-in/custom channel CRUD, custom-channel persistence after removal from the grid, reload persistence, whole-browser close/reopen persistence, corrupted-primary-storage recovery from the backup copy, fixed layout, priority state, favourites, custom presets, drag ordering, per-channel volume/mute state, quality preference, muted startup, toolbar persistence, graceful failure of an unavailable HLS URL, Node-server restart restoration, and Classic-mode separation.

A final real-Chrome workload probe mounted **16 simultaneous financial tiles** from the verified library in a 1920×1080 headless window: **11 YouTube iframe tiles** and **5 direct-HLS video tiles**. These were genuine live broadcast endpoints, not simulated video files. After the 30-second measurement window, **5/5 HLS videos** and **8/11 YouTube embedded players** were observably advancing (**13/16 tiles total**); 3 YouTube players remained paused at zero in that headless automation run. There were no offline overlays and no uncaught page exceptions. YouTube concurrent-autoplay behavior varied between repeat headless runs and is controlled by YouTube/Chrome rather than fully observable or controllable by the application.

Measured process-tree use in that final 16-tile run was **1,639 MB RAM working set** and **0.74 CPU cores average** (about **2.3%** of the test machine's 32 logical CPUs). System-wide receive bandwidth averaged **2.48 MB/s** (**19.8 Mbit/s**) during the workload after a near-zero baseline, with a noisy instantaneous peak counter of 48.68 MB/s; this is approximate because Windows does not provide a simple per-browser network counter in this test. GPU utilization attributed to the headless browser process tree measured **0%**, but headless Chrome commonly uses software rendering, so this is **not** a meaningful hardware-accelerated GPU estimate. Treat all figures as short-workload measurements on this development machine, not a long unattended soak test or formal hardware benchmark. The financial browser regression also passed in Microsoft Edge in a separate compatibility run. A physical Windows restart/sign-in was not performed during development; startup shortcut creation, launcher reuse, cold launcher startup, browser close/reopen, and Node-server restart were tested locally.

![Financial News Viewer showing 16 simultaneous live channels](docs/financial-news-viewer.png)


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
| `server.js` | Express: Classic assets, Financial News assets, `/hls.min.js`, OAuth, Helix, YouTube-live resolver, transcode |
| `index.html`, `styles.css`, `app.js` | Front end |
| `View Twitch Viewer.bat` | Windows helper for Classic TwitchViewer (unchanged) |
| `View Financial News.bat` | Windows helper that reuses/starts the server and opens Financial News Viewer |
| `financial.html`, `financial-app.js`, `financial-channels.json` | Financial News Viewer page, logic, and channel catalog |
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
