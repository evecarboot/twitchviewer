# TwitchViewer Intelligence Sidecar

Local-only observation pipeline for the Global Video Wall. Captures headline
banners from the exact wall window, OCRs them fully offline, builds a durable
deduplicated event store with explainable deterministic scoring, and prepares
Discord-ready alerts — **dry-run by default; nothing is ever sent anywhere
unless the owner explicitly configures and enables delivery**.

Everything runs on this PC. No cloud AI, no external processing of captured
data, no extra screens/tiles/dashboards, no changes to the wall itself.

## What is FUNCTIONING today (verified on this hardware)

- **Targeted capture** — `capture.exe` (C# source in `capture/capture.cs`, built
  with the in-box .NET Framework compiler) captures ONLY the exact-titled wall
  window at native 3840×2160. Fail-closed: refuses when the window is missing,
  minimized, invisible, resized, or mostly-black. No other window or the
  desktop is ever captured. Crops are deleted immediately after OCR — no
  screenshots are retained.
- **Offline OCR** — tesseract.js (WASM, Apache-2.0) with `tessdata_fast`
  English vendored locally. ~0.4–1.4s per tile-banner crop depending on load.
  Headline extraction verified against real channels (Sky/BBC/CGTN/CNBC
  banners read correctly).
- **Event pipeline** — sanitized OCR becomes observations; deterministic
  classification into the risk taxonomy (central banks, macro, geopolitics/
  sanctions, energy, agriculture, weather, shipping, infrastructure,
  corporate/banks, tech); cross-broadcast clustering/dedup; same-network
  sources never confirm each other; corrections detection; material-change
  tracking; exact-repeat suppression so stale tickers never re-fire.
- **Explainable scoring** — urgency × confidence × relevance with the full
  breakdown stored per event (`scoreMeta`). Surprise/expectation is honestly
  **unknown** (no verified free economic-calendar source configured). No
  fabricated prices, directions, or probabilities.
- **Discord outbox, dry-run default** — alerts/digests/corrections/briefings
  are composed and spooled to `D:\TwitchViewerIntelligence\outbox-spool\` as
  text files. **No network delivery happens in dry-run — verified by tests
  that fail if the transport is even invoked.**
- **05:00 Europe/London briefing** — DST-aware scheduling, verified across the
  spring-forward boundary in tests.
- **Resource governance** — 12s capture cadence (configurable 10–15s band),
  hash/change gate, round-robin OCR budget (max 6 tiles/cycle), single OCR
  worker, bounded queues, adaptive backoff on capture failure, pause on
  sustained CPU/memory pressure.
- **Health CLI** — `node src/cli.mjs status` reads the status file the service
  writes every cycle.
- **Small-model layer** — llama.cpp official release b12852 (ships a
  `sandybridge` CPU backend matching this i5-2500K's AVX-without-AVX2 ISA),
  Qwen3-1.7B Q4_K_M, ~6 tokens/sec generation. Validated structured JSON
  extraction with sentinel fencing; malformed/hallucinated output falls back
  to deterministic results honestly (`llmStatus` recorded per event). Invoked
  only for medium+ tier events, rate-limited, memory-gated.
  **Measured limitation:** a single extraction transiently consumes several
  GiB of memory-mapped working set on this 16 GiB machine (observed 5+ GiB RSS,
  dropping system free memory from ~7 GiB to ~1.2 GiB for the duration of the
  run, ~40-90 s). The governor correctly pauses capture during that window —
  protection working as designed — but it means extraction genuinely only fits
  idle moments. Mitigations applied: bounded 1024-token context (`-c 1024`),
  memory gate raised to 3.5 GiB free before an invocation may start, strict
  per-hour rate cap, fire-and-forget queue depth of 1. The deterministic
  pipeline is unaffected by any of this and is the primary product.

- **Geometry-aware headline extraction** — OCR retains per-line bounding boxes
  and word confidences. Extraction separates ticker from banner by crop
  position (per-channel profiles), scores coherence with OCR confidence
  dominating (gibberish alpha-tokens cannot pass), merges only vertically
  contiguous blocks (unrelated adjacent stories never combine), and rejects
  map noise, truncated numerals and low-confidence fragments — rejected
  extractions never become events. Verified end-to-end on live wall crops.
- **Plain-English educational alerts** — every alert answers WHAT HAPPENED /
  WHY IT MATTERS / MARKETS TO WATCH / WHAT WOULD CONFIRM IT in accessible
  language: jargon explained in parentheses, causal chains step by step with
  offsets, verification state in plain words (unverified single-source /
  multiple broadcaster sightings — not fact-checking / matches official
  publication), explicit "No specific market impact established yet" with
  missing evidence when connections cannot be honestly made. No internal
  scoring math, no invented assets/locations/commodities, truncated numerals
  never completed or repeated.
- **Corrected taxonomy** — militant actors (Houthi etc.) classify geopolitical;
  shipping requires actual maritime-exposure evidence. Official-source polling
  (Fed/ECB/BLS/NWS fixed allowlist, strict same-host https validation, XXE
  rejection, 1 MiB cap, 5-minute cache) cross-references alerts when enabled
  in config (`publicSources.enabled`) — disabled by default.

## What is PLANNED / NOT yet proven

- **GDACS / national-agency weather verification and broadcaster RSS
  corroboration** — NOT integrated. Endpoints, terms and response formats are
  unverified on this PC; per owner instruction unverified sources stay
  disabled. Cyclone-type alerts therefore honestly report location/path as
  unknown rather than asserting impact.
- **Long soak stability** — only short bounded runs (minutes) tested so far.
  No multi-hour or reboot-survival evidence yet.
- **Scheduled-task installation** — not installed. See "Autostart" below.
- **Live Discord delivery** — never tested with a real webhook (none exists;
  the owner configures it interactively later). Mock-transport tests cover
  retry/429/redaction logic only.
- **Economic calendar / consensus** — not implemented. Validation probes of
  the owner-supplied Forex Factory weekly JSON on 2026-12-09 returned
  current-week rows with exactly `title`, `country`, `date`, `impact`,
  `forecast` and `previous` string fields; there are no `actual` values,
  values are formatted unit-bearing text, and blanks are common. The terms
  page was not machine-verifiable (HTTP 403), and no developer licence or
  automated-use permission was verified. Phase 2 therefore remains blocked on
  explicit permission/legal review; if approved it must poll at
  most hourly, snapshot pre-release forecast/previous values immutably, match
  exact event and units, and keep official actual results separate.
- **Tile geometry assumes the kiosk 4×4 fullscreen grid** — toolbar-expanded
  or rearranged layouts will produce garbage OCR input until config is updated
  (see Configuration). Geometry is validated by window size but not by content.
- **Occlusion detection is best-effort** — fail-closed covers minimized/
  invisible/resized/black; a window fully covered by another fullscreen app
  may not be distinguishable from normal operation.

## Setup

```
cd intelligence
node src/cli.mjs setup     # writes default config to D:\TwitchViewerIntelligence\config.json
node src/cli.mjs doctor    # verifies capture helper, tessdata, model, disk
node src/cli.mjs enable    # enables observation-only capture
node src/service.mjs       # runs the service in the foreground
```

Runtime assets live under `D:\TwitchViewerIntelligence\` (never in git):
`bin/capture.exe`, `tessdata/`, `llama/` (llama.cpp b12852), `models/`,
`data/intelligence.sqlite`, `outbox-spool/`, `secrets/`, `status.json`.

## Operating

```
node src/cli.mjs status      # health: cycles, governor, pipeline stats, modes
node src/cli.mjs events 10   # recent events with tier/confidence/sources
node src/cli.mjs disable     # stop capturing (service idles)
node src/cli.mjs enable      # resume
node src/cli.mjs stop        # stop a running service
```

## Discord delivery — opt-in, owner-only

Delivery is OFF and impossible by default (no secret exists). To enable later:

```
node src/cli.mjs setup-discord   # paste webhook — input hidden, DPAPI-encrypted,
                                 # CurrentUser scope, never logged, never in git
node src/cli.mjs delivery-on     # explicit live-delivery opt-in
node src/cli.mjs delivery-off    # back to dry-run any time
node src/cli.mjs remove-discord  # delete the secret entirely
```

Even when live: high/critical alerts are immediate, medium items go into
digests (3h), low-tier never leaves the machine, 12 messages/hour hard cap,
429/5xx backoff with capped retries, webhook redacted from all errors.

## Autostart (scheduled task) — NOT INSTALLED YET

The milestone allows an owner-approved interactive-user scheduled task in
observation-only mode once tests prove capture safe. That evaluation is
pending; until then the service runs foreground-only. When installed it must:
run as the interactive user without elevation, refuse duplicates (singleton
lock), fail closed when the session/wall is unavailable.

## Tests

```
cd intelligence
npm run test:nonhardware          # isolated synthetic/nonhardware suite
npm run test:scenarios            # owner market-scenario matrix, isolated temp DB
npm test                          # all tests including real-hardware probes
node --test tests/hardware.test.mjs   # real-hardware verification only (skips gracefully)
```

Synthetic coverage: observations, dedup, corrections, cross-source
confirmation, same-network non-independence, OCR prompt injection inertness,
control-char stripping, malformed LLM output rejection, schema validation,
dry-run no-network proof, mock-transport send path, 429/500 retry + backoff +
death cap, secret redaction, rate limiting, digest/briefing composition, DST
correctness, governor pause logic, capture fail-closed, restart persistence,
retention bounding, singleton lock protocol.

## Provenance

- llama.cpp b12852 win-cpu-x64 — github.com/ggml-org/llama.cpp official release
  (2026-11-29, ≥7 days old at install). Sandy Bridge backend dll sha256:
  `12d7c7ea416a59e566e88cb2346292d67e06711c3985ab508834b078a13d2269`
- Qwen3-1.7B-Q4_K_M.gguf — huggingface.co/unsloth/Qwen3-1.7B-GGUF, sha256:
  `b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897`
- tesseract.js 5.1.1 — npm, Apache-2.0 (package-lock pinned); WASM core ships
  in-package; tessdata_fast eng — github.com/tesseract-ocr/tessdata_fast
- capture.exe — built locally from `capture/capture.cs` in this repo with the
  in-box .NET Framework 4.x compiler; rebuild: see capture/build.ps1

## Honest limitations

- OCR of fast-moving tickers is fragmentary by nature; the pipeline treats
  tickers as noise floor and never infers market data from them.
- OCR text is untrusted input: sanitized, length-capped, never executed,
  structurally fenced when shown to the small model.
- A 1.7B model's extraction quality is mediocre on zero-shot; it only ever
  refines deterministic results, and disagreement is recorded, not hidden.
- The wall occasionally shows simulcast wire copy across channels at the same
  moment; independent confirmation is best-effort, not proof of truth.
