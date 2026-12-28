<div align="center">

<img src="assets/mascot.png" alt="Enkyklios mascot" width="180" />

# Enkyklios (ἐγκύκλιος)

**Break the barrier to any skill or subject — with an AI tutor that stays on track.**

Local-first adaptive learning plugin for **Antigravity** (MCP App + Skills + Rules)

[English](./README.md) · [简体中文](./README_CN.md) · [Optional Feishu Photo Bridge](./docs/feishu-setup.md) · [MIT License](./LICENSE)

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
  - Always-on mainline goal & mastery bar, standard LaTeX math/matrices/formulas (no raw `[[1,1],[0,-1]]` or space-aligned plain-text matrices), and active problem cards (stem, known constants, current stuck step)
  - **AI visual gallery** — every generated `matplotlib` PNG plot is synced straight to the chalkboard in the same turn via `open_enkyklios({ boardUpdate: { addVisual: ... } })` with click-to-zoom lightbox and history recall
  - **Optional mobile photo inbox** (click to zoom or ask AI to solve it in one tap)
  - **1-click reset & demo mode** (clean empty start by default; no hardcoded clutter)
- **Attention Rhythm & Flexible Time Capsules**: Logs 1–10 attention scores, adjusts load across 4 cognitive bands, schedules focus/rest reminders, and offers guilt-free **`5m` / `20m` / `45m+`** capsules.
- **Strict Proposal Gate & Zero Context Bloat**: Keeps **strictly 4 model-visible tools** (`open_enkyklios`, `get_learning_context`, `save_learning_plan`, `commit_learning_update`). All 16 UI interactions are `visibility: ["app"]` with zero conversation token overhead. Core learner preferences are never silently overwritten.
- **Web-Grounded De-Barrier Teaching**: Can ground explanations in authoritative web sources via `search_web`, translated into plain analogies with citations.

## 1-Minute Quick Start

> Requirements: Node.js >= 20, Antigravity Desktop / CLI.

```bash
git clone https://github.com/palebule/enkyklios.git
cd enkyklios
npm install
npm run build
npm run link:plugin
```

Then reload plugins / MCP servers in Antigravity and try any prompt:

1. **Start fresh (30-second onboarding)**:
   > "I want to learn linear algebra systematically with Enkyklios. Ask me a few quick questions to build my profile and decompose the roadmap."
2. **Open the Live Teaching Board**:
   > "Open the Enkyklios board." *(or click the `Enkyklios` aux pane entrypoint)*
3. **Resume anytime without guilt**:
   > "I have 20 minutes right now. Let's continue where I left off."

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
- Concepts, standard LaTeX formulas/matrices, active problem cards (stem, constants, current stuck step), and every `matplotlib` PNG plot are proactively synced via `open_enkyklios(boardUpdate=...)` to the standalone **Chalkboard** side pane (separate from the Workbench, with Chalkboard / Notebook Paper toggle and Board History paging) with click-to-zoom lightbox — no scrolling up through chat history.

### 3. Attention-Aware Flexible Time Capsules (`5m` / `20m` / `45m+`)
> **You**: "I only have 20 minutes tonight, and my focus is around 4/10."

- Automatically drops heavy new derivations and swaps to a low-load review capsule.
- Sets a gentle break reminder alarm and saves a 10-second `resumeSnapshot` (where you stopped + exact next step) so you never feel overdue debt.

### 4. Optional: Snap a Photo on Phone → Solve in One Tap
With the optional [Feishu WebSocket Bridge](./docs/feishu-setup.md) enabled:
1. Snap a textbook problem from your phone and send it to your Feishu bot.
2. It lands locally in `inbox/images/` and appears in the **Live Teaching Board** thumbnail strip.
3. Click **`讲这题` (Explain this)** — Enkyklios reads the photo, restates the problem & constants on the board, and walks you through step 1.

## Architecture Overview

```text
enkyklios/
├── plugin.json                # Plugin manifest
├── mcp_config.json            # MCP server registration (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── rules/AGENTS.md            # Always-on tutoring, mainline anchor & attention rules
├── skills/                    # 3 focused procedural skills
│   ├── onboard-and-decompose/
│   ├── socratic-tutor/
│   └── quiz-review/
├── src/                       # TypeScript MCP server (4 model tools + 16 app tools)
│   ├── server.ts
│   ├── store.ts               # Atomic JSON persistence, board sync, Feishu preview
│   ├── tools.ts
│   ├── analytics.ts
│   ├── feishu-bridge.ts       # Optional WebSocket bridge (loaded only when configured)
│   ├── seed.ts
│   └── types.ts
├── ui/                        # Single-file React MCP App ("Live Teaching Board")
└── docs/feishu-setup.md       # Optional mobile-to-PC photo setup guide
```

## Privacy & Local-First

- All learning data, attention samples, and board images stay **100% local** in `${PLUGIN_DATA}` (`~/.gemini/antigravity/plugin_data/enkyklios/`).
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
