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
  breakdown stored per event (`scoreMeta`). Surprise/expectation remains
  honestly **unknown unless exact validated evidence exists** for the bounded
  FOMC rate-decision lane described below. No fabricated prices, directions,
  probabilities, forecasts, or market reactions.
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
- **Automatic economic-calendar consensus collection** — still **not
  implemented or verified**. The bounded calculation/input engine below exists,
  but there is currently no approved live consensus provider on this PC.
  Validation probes of the owner-supplied Forex Factory weekly JSON on
  2026-12-09 returned current-week rows with exactly `title`, `country`,
  `date`, `impact`, `forecast` and `previous` string fields; there are no
  `actual` values, values are formatted unit-bearing text, and blanks are
  common. The notices/terms page restricts copying, republication and
  redistribution of the calendar database and was not machine-verifiable as
  granting automated-use permission. Therefore this repository contains **no
  Forex Factory polling, caching, scraping, copied database, or redistribution
  bypass**. If permission is ever established, any future adapter must snapshot
  pre-release forecast/previous values immutably, match exact event and units,
  keep official actual results separate, and be separately owner-approved.
- **Tile geometry assumes the kiosk 4×4 fullscreen grid** — toolbar-expanded
  or rearranged layouts will produce garbage OCR input until config is updated
  (see Configuration). Geometry is validated by window size but not by content.
- **Occlusion detection is best-effort** — fail-closed covers minimized/
  invisible/resized/black; a window fully covered by another fullscreen app
  may not be distinguishable from normal operation.

## Bounded release-surprise engine — implemented, FOMC rates only

This phase deliberately implements **only US FOMC federal-funds target-range
rate decisions**. It is not general macroeconomic-indicator coverage and does
not claim CPI, payrolls, GDP, BoE, ECB or any other release support.

Implemented locally and deterministically:

- Exact machine identity: release id, currency, region, indicator, occurrence
  timestamp, unit (`percent`), measure (`rate-level`), frequency
  (`point-in-time`) and basis (`target-range-midpoint`) must all match.
- Official actual evidence: seeded official FOMC dates have provenance; due
  statements are fetched read-only from fixed `federalreserve.gov` statement
  URLs after a two-minute publication grace, at most two fetches per refresh,
  parsed strictly, and cached in `release-results.json`. Failure or missing
  numeric parse leaves the result unknown — outcomes are never hardcoded.
- Typed pre-release consensus input: `consensus-inputs.json` is an append-only
  local ledger whose entries include capture time, record time, source
  provenance, permission basis, exact identity, previous and revised-previous
  fields separately, plus an integrity hash chain. `automaticCollection` is
  `false` by default. The CLI can print and append owner-entered or explicitly
  permitted snapshots:

  ```
  node src/cli.mjs consensus-template
  node src/cli.mjs consensus-add <json-file>
  node src/cli.mjs consensus-list
  ```

  The supported interface assigns `recordedAt` and hashes itself. Both capture
  and record times must predate the release; post-release, stale, wrong-event,
  wrong-region, wrong-unit, wrong-measure, wrong-frequency, malformed or
  conflicting snapshots are rejected or ignored. Mutating the ledger breaks the
  hash chain and all automatic use fails closed. Previous and revised-previous
  values are never fallback forecasts.
- Calculation: pure actual-minus-forecast in identical units, reported in basis
  points for rate levels. Positive means the post-decision rate is higher than
  validated consensus (relatively hawkish), negative means lower (relatively
  dovish). This correctly makes a smaller-than-expected cut hawkish and a
  larger-than-expected cut dovish. In-line decisions produce no automatic
  direction. Zero/negative rate levels remain valid numeric inputs.
- First-alert integration: likely FOMC decisions receive a six-minute pending
  evidence window instead of the ordinary research deadline. This hold is
  independent of unrelated public-source research being enabled. The service tries
  to resolve official actual evidence and local typed consensus before the
  first notification. The deadline still fails safe: missing evidence produces
  `forecast unknown` and `?` directions rather than suppressing the alert or
  inventing consensus. Exact validated numbers may appear compactly in the
  headline only when same-event identity is proven; stale or unrelated
  release-result metadata is stripped. Output remains exactly four lines and
  within the 450-character cap. Consensus is explicitly **not market pricing**,
  and no observed market move is claimed.

Deployment prerequisites for useful live operation are therefore explicit:
the service must have read-only access to `federalreserve.gov` for official
statements, and an owner-entered/explicitly permitted consensus snapshot must
be immutably appended **before** the release. Without that snapshot the engine
still runs but correctly remains `missing-consensus`/unknown. There is no live
consensus provider configured today, and this work has not been promoted to
the live runtime.

### MT5 native-calendar investigation — no verified provider

The documented MQL5 economic-calendar API (`CalendarValueHistory`,
`MqlCalendarValue`, etc.) exists only inside a MetaTrader 5 terminal/MQL5
environment, not as a standalone free HTTP API. The structure can expose
`actual_value`, `forecast_value`, `prev_value` and `revised_prev_value` scaled
by 10^6, with absent values represented by `LONG_MIN`; event metadata can
include type, sector, frequency, accuracy, unit/multiplier, digits, source URL,
event code and name. Important proof obligations: calendar times use the
**trade-server timezone**, event IDs can change, and terminal/broker server
support must be verified rather than assumed.

Local non-credential probe on this PC found no `terminal64.exe` in the standard
MetaTrader 5 Program Files locations and no MT5 registry entry; only an IG
MetaTrader 4 terminal was registered. A MetaQuotes roaming terminal directory
exists, but that is not evidence of a working MT5 installation or calendar
access. No credentials or account data were read, no terminal was installed,
no account was created, and no trading/autotrading was enabled.

A future adapter is feasible only as a separately owner-approved read-only
terminal bridge. Before use it must prove: MT5 calendar availability on the
selected server, exact server-time-to-UTC conversion, stable same-event ID
resolution at runtime, pre-release snapshot capture, unit/field scaling, and
permission/licensing. It must export typed local evidence into the same
immutable input interface, never trade or autotrade, never read credentials
into this repository, and never pretend to be a verified live provider until
those proofs are independently demonstrated.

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
retention bounding, singleton lock protocol, exact FOMC release identity and
timing validation, immutable consensus-input integrity, missing/conflicting
consensus fail-closed behavior, correct hawkish/dovish signs for larger and
smaller hikes/cuts, in-line holds, first-alert integration, correction output,
stale-evidence stripping, future oil-restoration rejection, and inflation
preview/forecast rejection.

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
