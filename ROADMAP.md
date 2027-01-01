# Roadmap

This document replaces the previous binary planning report with a concise, version-controlled roadmap for **Enkyklios**.

## Current Release — `v1.1.0`

- Modular backend & UI architecture (`src/store/*`, `src/tools/*`, `src/bili/*`, `ui/src/components/*`, `ui/src/styles/*`).
- Researcher Mode (`researchCue`), Bilibili QR login & WBI search/subtitle ingest (`bili-cli`).
- Interactive `ConceptMapGraph` and Guilt-Free Warmup Ladder (`WarmupReviewCard`).
- Auto-bookkeeping, code-enforced LLM guardrails, and Stop Hook safeguard (`src/hooks/stop-safeguard.ts`).
- Strictly 4 model-visible tools and 26 app-only UI tools.

## Near-Term Polish (Open-Source Follow-Up)

- Add GitHub Actions CI workflow running `npm run typecheck`, `npm run build`, and `npm test` on macOS/Linux/Windows.
- Add curated README screenshots / short demo GIFs covering Chalkboard, Notebook Paper, `ConceptMapGraph`, and Warmup Ladder.
- Add cross-platform helper script for plugin linking (macOS/Linux symlink & Windows junction).
- Refine bilingual onboarding examples and contributor guide (`CONTRIBUTING.md`).

## Mid-Term Evolution

- **Richer Media & Source Adapters**: Extend subtitle/document ingestion beyond Bilibili while preserving local-first caching and graceful fallbacks.
- **Improved Knowledge Graph**: Deeper filtering, search, and mastery heatmaps inside `ConceptMapGraph`.
- **Configurable Review Cadence**: Let learners customize Warmup Ladder intervals and Researcher Mode triggers per domain.
- **Export & Portability**: Clean Markdown / JSON bundle export for domain snapshots, trick libraries, and problem maps.
