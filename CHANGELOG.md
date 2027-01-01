# Changelog

All notable changes to **Enkyklios** are documented in this file.

## [1.1.0] - 2027-01-01

### Added
- **Researcher Mode**: Automatic `researchCue` detection for hard core nodes lacking heuristics or repeated unresolved mistakes, guiding targeted web/video research and reusable `TrickCard` capture.
- **Bilibili QR Login & WBI Search / Subtitle Ingest (`bili-cli`)**: Added QR login drawer (`BiliAuthDrawer`), WBI-signed video search, subtitle fetching, timestamp-window continuation, and standalone `dist/bili-cli.mjs` (`search` / `fetch` / `around`).
- **Interactive Concept Map (`ConceptMapGraph`)**: Topological graph visualization of core concepts, relation edges, and attached roadmap node counts in the Study Workbench.
- **Guilt-Free Warmup Ladder**: Progressive spaced-review warmup cards (`WarmupReviewCard`) with one-tap snooze and zero overdue debt.
- **Auto-Bookkeeping & Hard LLM Guardrails**: Code-enforced validation for board updates (e.g., rejecting plain-text matrices outside LaTeX), automatic warmup/problem state bookkeeping, and slimmed prompt rules.
- **Stop Hook Safeguard**: Added `src/hooks/stop-safeguard.ts` (bundled to `dist/stop-safeguard.mjs` via `hooks.json`) to atomically safeguard state, capture draft tricks/board notes, and sync unattached plots when a session stops.
- **Windows Linking & Optional Dependency Docs**: Documented directory-junction setup on Windows and graceful fallbacks for `yt-dlp`, `whisper` / `mlx_whisper` + `ffmpeg`, and `python3 + matplotlib`.
- **ROADMAP.md**: Replaced the tracked binary planning report with a concise Markdown roadmap.

### Changed
- **Modular Architecture Refactor**: Split monolithic server/UI modules into focused layers under `src/store/*`, `src/tools/*`, `src/bili/*`, `ui/src/components/*`, `ui/src/styles/*`, and `ui/src/utils/*`.
- **Expanded App-Only Tool Surface**: Kept strictly **4** model-visible tools (`open_enkyklios`, `get_learning_context`, `save_learning_plan`, `commit_learning_update`) while expanding app-only (`visibility: ["app"]`) UI tools from 16 to **26**.
- **Expanded Test Coverage**: Added unit and contract tests covering guardrails, Bilibili ingest, Feishu bridge, UI helpers, and `BoardText` parsing.

### Removed
- Removed tracked binary file `docs/Enkyklios_项目进展与演进规划报告.docx`.

## [1.0.3] - 2026-12

### Added
- Offline **KaTeX** lecture-grade chalkboard rendering for math, matrices, and formulas.

### Fixed
- Fixed legacy inbox path resolution for mobile photo imports.

## [1.0.2] - 2026-12

### Added
- Supported passing `boardUpdate` directly on `open_enkyklios` for auto-open and instant live chalkboard sync.

## [1.0.1] - 2026-12

### Added
- Always-on Live Teaching Board with structured board notes and 2.5s auto-sync.

## [1.0.0] - 2026-12

### Added
- Initial release of Enkyklios (local-first adaptive learning plugin for Antigravity).
- 6 universal subject archetypes, barrier-breaking decomposition, anti-drift mainline anchor, attention rhythm tracking, flexible `5m` / `20m` / `45m+` time capsules, and optional Feishu WebSocket photo bridge.
