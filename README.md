<div align="center">

<img src="assets/mascot.png" alt="Enkyklios mascot" width="180" />

# Enkyklios (ἐγκύκλιος)

**Break the barrier to any skill or subject — with an AI tutor that stays on track.**

Local-first adaptive learning plugin for **Antigravity** (MCP App + Skills + Rules)

[English](./README.md) · [简体中文](./README_CN.md) · [Changelog](./CHANGELOG.md) · [Roadmap](./ROADMAP.md) · [Optional Feishu Photo Bridge](./docs/feishu-setup.md) · [MIT License](./LICENSE)

</div>

---

## Why *Enkyklios*?

In Ancient Greek, **ἐγκύκλιος (*enkyklios*)** describes the holistic education that equips a learner with the knowledge, reasoning, and craft to master almost anything — the very root of *encyclopedia*.

Most people don't fail to learn because they lack intelligence. They stall because of **artificial barriers**: intimidating jargon, skipped textbook steps, drifting conversations, and rigid study plans that trigger guilt. **Enkyklios** removes those barriers while protecting your finite attention.

## Key Features

- **6 Universal Subject Archetypes**: Covers `formal-deductive`, `conceptual-system`, `memory-linguistic`, `procedural-build`, `creative-expression`, and `embodied-practice` (with guided Drill cards & self-check rubrics).
- **Barrier-Breaking Decomposition**: Separates *fake difficulty* (jargon/notation) from *real difficulty* (core intuition), translates buzzwords into plain language, and rebuilds the roadmap from intuition first.
- **Anti-Drift Mainline Anchor**: Every tutoring turn advances 1 cognitive point or derivation step at a time with 1 core question — prioritizing logical coherence and thoroughness over arbitrary length caps — and ends with a minimal mainline anchor (`📍 主线：XX → 下一步：YY`). If side-questions run past 2 rounds, the tutor proactively checks whether to return to the mainline.
- **Standalone Teaching Chalkboard (Side-Pane Default)**: The side pane opens directly to a dedicated **Live Chalkboard** page — separate from the Study Workbench, so board notes and dashboards never get mixed together:
  - Toggle freely between **Chalkboard** and **Warm Notebook Paper**, with **Board History** paging and archiving
  - Always-on mainline goal & mastery bar, offline **KaTeX** math/matrices/formulas rendering (no raw `[[1,1],[0,-1]]` or space-aligned plain-text matrices), and active problem cards (stem, known constants, current stuck step, built-in timer)
  - **Trick Drawer & Hints** for pinning reusable heuristics and mnemonics directly to the board
  - **AI visual gallery** — every generated `matplotlib` PNG plot is synced straight to the chalkboard in the same turn via `open_enkyklios({ boardUpdate: { addVisual: ... } })` with click-to-zoom lightbox and history recall
  - **Optional mobile photo inbox** (click to zoom or ask AI to solve it in one tap)
  - **1-click reset & demo mode** (clean empty start by default; no hardcoded clutter)
- **Interactive Concept Map (`ConceptMapGraph`)**: Visualizes core concepts, prerequisite/relation edges, topological layers, and attached roadmap node counts directly inside the Study Workbench.
- **Researcher Mode**: Automatically surfaces a `researchCue` on hard core nodes lacking heuristics or when repeated unresolved mistakes occur, guiding targeted research, source-backed explanation, and reusable trick capture (`TrickCard`).
- **Bilibili QR Login & WBI Search / Subtitle Ingest (`bili-cli`)**: Built-in QR login drawer (`BiliAuthDrawer`), WBI-signed video search, subtitle fetching, and timestamp-window continuation (`dist/bili-cli.mjs`) to anchor explanations in real video segments.
- **Guilt-Free Warmup Ladder**: Resuming a domain offers gentle spaced-review cards (`WarmupReviewCard`) on a progressive interval ladder with one-tap snooze — no overdue debt or streak shaming.
- **Attention Rhythm & Flexible Time Capsules**: Logs 1–10 attention scores, adjusts load across 4 cognitive bands, schedules focus/rest reminders, and offers guilt-free **`5m` / `20m` / `45m+`** capsules.
- **Strict 4 Model Tools, 26 App Tools & Auto-Bookkeeping Guardrails**: Keeps **strictly 4 model-visible tools** (`open_enkyklios`, `get_learning_context`, `save_learning_plan`, `commit_learning_update`). All **26 UI interactions** are `visibility: ["app"]` with zero conversation token overhead. Code-level **hard LLM guardrails** and **auto-bookkeeping** enforce formatting rules (such as rejecting plain-text matrices outside LaTeX), deduplicate board updates, advance warmup intervals, and protect core learner preferences from silent overwrites.
- **Stop Hook Safeguard**: `src/hooks/stop-safeguard.ts` (bundled to `dist/stop-safeguard.mjs` via `hooks.json`) runs when a session stops to safeguard learning state, auto-capture draft tricks/board notes, and sync unattached plot images atomically.
- **Web-Grounded De-Barrier Teaching**: Can ground explanations in authoritative web sources via `search_web`, translated into plain analogies with citations.

## 1-Minute Quick Start

> Requirements: Node.js >= 20, Antigravity Desktop / CLI.

```bash
git clone https://github.com/palebule/enkyklios.git
cd enkyklios
npm install
npm run build
```

Link the plugin into Antigravity's plugins directory:

- **macOS / Linux**:
  ```bash
  npm run link:plugin
  ```
- **Windows** (`link:plugin` uses Unix `ln -sfn`; create a directory junction instead — no admin required):
  - **Command Prompt (CMD)**:
    ```cmd
    cmd /c mklink /J "%USERPROFILE%\.gemini\config\plugins\enkyklios" "%CD%"
    ```
  - **PowerShell**:
    ```powershell
    New-Item -ItemType Junction -Path "$env:USERPROFILE\.gemini\config\plugins\enkyklios" -Target (Get-Location)
    ```

Then reload plugins / MCP servers in Antigravity and try any prompt:

1. **Start fresh (30-second onboarding)**:
   > "I want to learn linear algebra systematically with Enkyklios. Ask me a few quick questions to build my profile and decompose the roadmap."
2. **Open the Live Teaching Board**:
   > "Open the Enkyklios board." *(or click the `Enkyklios` aux pane entrypoint)*
3. **Resume anytime without guilt**:
   > "I have 20 minutes right now. Let's continue where I left off."

## Optional External Dependencies

All core learning, chalkboard, concept map, warmup, and local persistence features work out of the box with **only Node.js >= 20**. The following external tools unlock optional capabilities and **fall back gracefully** when absent:

| Dependency | Purpose | When Absent |
| :--- | :--- | :--- |
| **`yt-dlp`** | Fallback downloader for Bilibili subtitles and audio streams | Runtime dependency probe skips `yt-dlp` fallback and relies on direct subtitle/API fetching |
| **`whisper`** (or `mlx_whisper` on Apple Silicon; plus `ffmpeg` for audio) | Local speech-to-text transcription when a video has no embedded subtitles | Skips local transcription cleanly and reports that subtitles are unavailable |
| **`python3` + `matplotlib`** | Generates math/science curve plots synced to the Live Chalkboard visual gallery | Core tutoring and offline KaTeX board rendering continue without plot generation |

## Usage Examples

### 1. 30-Second Barrier-Breaking Onboarding
> **You**: "I want to learn linear algebra from scratch with Enkyklios."

Enkyklios identifies the subject archetype (`formal-deductive`), asks 5 quick preference questions, creates a **Barrier Map** that separates *fake difficulty* (intimidating notation like `A⁻¹`, `det`) from *real difficulty* (what a linear transformation actually moves), builds a staged intuition-first roadmap, and opens the **Live Teaching Board**.

### 2. Stay on Track + Live Teaching Board Sync
> **You**: "Why does `Ksp` ignore solid concentration?" *(side-question #3)*

- Enkyklios walks through **1 cognitive point or derivation step at a time** with 1 core question — prioritizing logical clarity and thoroughness with no arbitrary character cap.
- Every turn ends with a minimal anchor:
  ```text
  📍 主线：沉淀溶解平衡计算 → 下一步：列 Ksp 表达式
  ```
- After 2 consecutive side-question turns, it proactively asks: *"Shall we return to the mainline, or keep digging deeper?"*
- Concepts, offline KaTeX formulas/matrices, active problem cards (stem, constants, current stuck step), and every `matplotlib` PNG plot are proactively synced via `open_enkyklios(boardUpdate=...)` to the standalone **Chalkboard** side pane (separate from the Workbench, with Chalkboard / Notebook Paper toggle and Board History paging) with click-to-zoom lightbox — no scrolling up through chat history.

### 3. Attention-Aware Flexible Time Capsules (`5m` / `20m` / `45m+`)
> **You**: "I only have 20 minutes tonight, and my focus is around 4/10."

- Automatically drops heavy new derivations and swaps to a low-load review capsule (paired with gentle **Warmup Ladder** cards when prior items are due).
- Sets a gentle break reminder alarm and saves a 10-second `resumeSnapshot` (where you stopped + exact next step) so you never feel overdue debt.

### 4. Optional: Snap a Photo on Phone → Solve in One Tap
With the optional [Feishu WebSocket Bridge](./docs/feishu-setup.md) enabled:
1. Snap a textbook problem from your phone and send it to your Feishu bot.
2. It lands locally in `inbox/images/` and appears in the **Live Teaching Board** thumbnail strip.
3. Click **`讲这题` (Explain this)** — Enkyklios reads the photo, restates the problem & constants on the board, and walks you through step 1.

## Architecture Overview

```text
enkyklios/
├── plugin.json                    # Plugin manifest (v1.1.0)
├── mcp_config.json                # MCP server registration (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── hooks.json                     # Lifecycle hook registration (Stop safeguard)
├── hooks/stop-safeguard.mjs       # Hook launcher invoking built dist/stop-safeguard.mjs
├── rules/AGENTS.md                # Always-on tutoring, mainline anchor & attention rules
├── skills/                        # 3 focused procedural skills
│   ├── onboard-and-decompose/
│   ├── socratic-tutor/
│   └── quiz-review/
├── src/                           # TypeScript MCP server (4 model tools + 26 app tools)
│   ├── server.ts
│   ├── store.ts                   # StoreManager facade
│   ├── store/                     # Focused store modules (atomic-fs, board, board-ops,
│   │                              # bookkeeping, commit, context, helpers, learning-ops,
│   │                              # problem-map, report, tricks, visuals, warmup)
│   ├── tools.ts                   # Tool registration facade
│   ├── tools/                     # definitions.ts, model-handlers.ts, app-handlers.ts
│   ├── bili-cli.ts                # Standalone CLI (search / fetch / around)
│   ├── bili-auth.ts               # QR login & cookie storage
│   ├── bili-wbi.ts                # WBI request signing
│   ├── bili-ingest.ts             # Bilibili search & subtitle ingest facade
│   ├── bili/                      # cache.ts, media.ts, parsing.ts
│   ├── hooks/stop-safeguard.ts    # Stop Hook safeguard (bundled to dist/stop-safeguard.mjs)
│   ├── feishu-bridge.ts           # Optional WebSocket bridge (loaded only when configured)
│   ├── analytics.ts
│   ├── watcher.ts
│   ├── seed.ts
│   └── types.ts
├── ui/src/                        # Single-file React MCP App ("Live Teaching Board")
│   ├── App.tsx
│   ├── BoardText.tsx              # Offline KaTeX + rich board text renderer
│   ├── ConceptMapGraph.tsx        # Interactive concept dependency graph
│   ├── components/                # BiliAuthDrawer, BoardNoteEditor, ChalkboardView,
│   │                              # HistoryDrawer, ProblemCorner, ProblemTimer,
│   │                              # TrickDrawer, TrickHint, WarmupReviewCard, WorkspaceView
│   ├── styles/                    # Modular CSS (tokens, base, layout, surfaces, drawers)
│   └── utils/                     # app-helpers.ts, board-text-parser.ts
├── docs/feishu-setup.md           # Optional mobile-to-PC photo setup guide
├── CHANGELOG.md                   # Release history (v1.0.0–v1.1.0)
└── ROADMAP.md                     # Upcoming polish & evolution roadmap
```

## Privacy & Local-First

- All learning data, attention samples, Bilibili cookies (if you log in), and board images stay **100% local** in `${PLUGIN_DATA}` (`~/.gemini/antigravity/plugin_data/enkyklios/`).
- No telemetry, no mandatory cloud account, no third-party keys required.
- The optional [Feishu WebSocket Bridge](./docs/feishu-setup.md) only starts if you explicitly configure `feishu.json` or `FEISHU_APP_ID` / `FEISHU_APP_SECRET`.

## Development

```bash
npm run typecheck
npm run build
npm test
```

## License

[MIT](./LICENSE) © 2026 Enkyklios contributors
