<div align="center">

<img src="assets/mascot.png" alt="Enkyklios mascot" width="180" />

# Enkyklios（ἐγκύκλιος）

**拆掉一切知识门槛——不会聊偏主线的自适应 AI 学习伙伴**

面向 **Antigravity** 的本地优先自适应学习插件（MCP App + Skills + Rules）

[English](./README.md) · [简体中文](./README_CN.md) · [更新日志](./CHANGELOG.md) · [演进路线](./ROADMAP.md) · [可选：飞书手机传图配置](./docs/feishu-setup.md) · [MIT 协议](./LICENSE)

</div>

---

## 为什么叫 *Enkyklios*？

在古希腊语中，**ἐγκύκλιος（*enkyklios*）** 指能够教会人几乎一切知识、思维与技艺的「全人通识教育」，也是英文 *encyclopedia*（百科全书）的词根。

绝大多数人学不会一个新领域，不是因为不够聪明，而是卡在**人为门槛**：吓人的黑话、教材跳步、追问时聊偏主线，以及让人充满负罪感的固定计划表。**Enkyklios** 的目标就是把这些门槛逐一拆掉，同时保护你有限的注意力。

## 核心特性

- **6 大通用学科原型**：覆盖 `形式推导`、`概念机制`、`事实语言`、`程序工程`、`创作审美` 与 `动觉实操`（含辅助训练处方 Drill 与自检清单），几乎通吃所有学科与技能。
- **破壁降门槛拆解**：先区分「假难（术语/符号/编排）」与「真难（核心直觉）」，把黑话翻译成人话，按直觉优先重排路线图。
- **防跑偏主线锚点**：每轮辅导一次只推 1 个认知点或推导步骤 + 只抛 1 个核心问题，以逻辑连贯、讲透为准（不设硬性字数限制，不为了凑短截断关键推导），末尾必带极简主线锚点（`📍 主线：XX → 下一步：YY`）；支线追问超过 2 轮时，AI 会主动询问「回到主线还是继续深挖」。
- **侧边栏「独立大黑板」专属页面（默认视图）**：与「工作台」清晰分离，绝不混为一谈——学习时直接盯着大黑板听课：
  - 支持 **墨绿黑板 / 暖米白笔记纸** 一键切换，以及 **历史板书** 归档与翻页回看
  - 顶部常驻**主线目标**与掌握度进度条，离线 **KaTeX** 公式/矩阵/化学式原生渲染（严禁 `[[1,1],[0,-1]]` 或手敲空格对齐的纯文本矩阵）
  - **当前题目卡片与计时器**（题干、已知常数标签、当前卡点步骤，不用往上翻聊天记录）
  - **口诀抽屉与提示（TrickDrawer / TrickHint）**，支持将高频解题经验一键钉上大黑板
  - **AI 图示画廊**（每生成 1 张 `matplotlib` PNG 图，本轮必通过 `open_enkyklios({ boardUpdate: { addVisual: ... } })` 同步钉上大黑板，支持灯箱放大与历史回看）
  - **手机收件箱快览**（配置可选飞书桥接后，手机刚拍的题目自动出现，一键「讲这题」）
  - **干净开箱 + 一键重置**（首次启动为空状态，提供 30 秒极速建档与可选示例体验）
- **交互式概念关系图（`ConceptMapGraph`）**：在工作台内可视化核心概念、前置依赖边、拓扑分层与挂载路线图节点数。
- **研究员模式（Researcher Mode）**：面对尚无口诀的硬核节点或连续未解决错题时，自动触发 `researchCue` 引导定向检索、溯源转译，并沉淀可复用的解题经验卡（`TrickCard`）。
- **B 站扫码登录与 WBI 搜索/字幕抓取（`bili-cli`）**：内置扫码登录抽屉（`BiliAuthDrawer`）、WBI 签名视频搜索、字幕解析与时间窗续看（`dist/bili-cli.mjs`），将讲解锚定到真实视频片段。
- **无负罪感热身阶梯（Guilt-Free Warmup Ladder）**：回归学习时提供低阻力间隔复习卡（`WarmupReviewCard`），支持一键延后（snooze），杜绝逾期债务感与打卡羞辱。
- **注意力节律 & 弹性时间胶囊**：记录 1–10 分注意力、4 档动态调速、到点闹钟提醒休息，并提供无逾期负罪感的 **`5m` / `20m` / `45m+`** 微任务胶囊。
- **严格 4 模型工具 + 26 App 工具与代码级护栏**：模型可见工具始终锁定 **4 个**（`open_enkyklios`、`get_learning_context`、`save_learning_plan`、`commit_learning_update`），**26 个 UI 交互工具**全部 `visibility: ["app"]`，零对话上下文负担；内置**自动记账（Auto-Bookkeeping）**与**硬性 LLM 护栏**，在代码层校验板书更新、拦截 LaTeX 之外的纯文本矩阵、自动推进热身间隔，并防止 AI 静默篡改核心画像。
- **Stop Hook 兜底保护**：`src/hooks/stop-safeguard.ts`（构建为 `dist/stop-safeguard.mjs`，通过 `hooks.json` 注册）在会话停止时原子保护学习状态、自动回收草稿口诀/板书笔记并补同步未挂载的图示。
- **联网破壁教学**：遇前沿知识或指定资料时，先用 `search_web` 查权威来源，再转译为人话并标注来源。

## 1 分钟安装与上手

> 环境要求：Node.js ≥ 20，已安装 Antigravity Desktop / CLI。

```bash
git clone https://github.com/palebule/enkyklios.git
cd enkyklios
npm install
npm run build
```

将插件链接到 Antigravity 插件目录：

- **macOS / Linux**：
  ```bash
  npm run link:plugin
  ```
- **Windows**（`link:plugin` 使用 Unix `ln -sfn`，请改用目录联接 Junction，无需管理员权限）：
  - **命令提示符（CMD）**：
    ```cmd
    cmd /c mklink /J "%USERPROFILE%\.gemini\config\plugins\enkyklios" "%CD%"
    ```
  - **PowerShell**：
    ```powershell
    New-Item -ItemType Junction -Path "$env:USERPROFILE\.gemini\config\plugins\enkyklios" -Target (Get-Location)
    ```

在 Antigravity 中刷新插件 / MCP 服务后，直接发一句话即可开始：

1. **零配置 30 秒建档**：
   > 「我想用 Enkyklios 系统学线性代数，先用 30 秒问我几个问题完成画像建档，再拆解底层逻辑和路线图。」
2. **打开随堂白板**：
   > 「打开 Enkyklios 随堂白板。」（也可直接点击侧边栏 `Enkyklios` 入口）
3. **弹性时间无缝续学**：
   > 「我现在只有 20 分钟，接着上次断点继续。」

## 可选外部依赖

所有核心学习、大黑板、概念关系图、热身复习与本地持久化功能仅需 **Node.js ≥ 20** 即可完整运行。以下外部工具用于解锁增强能力，**缺失时会自动优雅降级**：

| 依赖 | 用途 | 缺失时的降级行为 |
| :--- | :--- | :--- |
| **`yt-dlp`** | B 站字幕与音频流的兜底下载 | 运行时探测自动跳过 `yt-dlp` 兜底，仅使用直接字幕/接口抓取 |
| **`whisper`**（Apple Silicon 上支持 `mlx_whisper`；音频处理可配合 `ffmpeg`） | 视频无内嵌字幕时进行本地语音转写 | 优雅跳过本地转写，并提示当前视频无可用字幕 |
| **`python3` + `matplotlib`** | 生成数理化曲线图并自动同步到大黑板图示画廊 | 不影响核心辅导、离线 KaTeX 板书渲染及其他功能 |

## 典型使用例

### 1. 30 秒破壁入门（新学科拆解）
> **你**：「我想从零系统学线性代数，带我破壁建档。」

Enkyklios 会识别学科原型（`formal-deductive`），用 5 个精简问题建档，输出**破壁卡**——明确区分「**假难**（吓人的符号/术语）」与「**真难**（核心空间直觉）」，按直觉优先生成阶段路线图并自动打开侧边栏**随堂白板**。

### 2. 追问不跑偏 + 随堂白板联动
> **你**：「等等，为什么 `Ksp` 表达式里不写固体浓度？」*（连续第 3 轮支线追问）*

- 每次回复一次只推 1 个认知点或推导步骤 + 只抛 1 个核心问题，以逻辑连贯、讲透为准（不设硬性字数限制）。
- 末尾必带极简主线锚点：
  ```text
  📍 主线：沉淀溶解平衡计算 → 下一步：列 Ksp 表达式
  ```
- 支线追问超过 2 轮时主动收束：「支线先讲到这，要**回到主线**还是**继续深挖**？」
- 新概念、离线 KaTeX 公式/矩阵、当前题目卡片（题干、已知常数、卡点步骤）和每张 `matplotlib` PNG 图都会通过 `open_enkyklios(boardUpdate=...)` 同步钉在侧边栏**独立大黑板专属页面**（支持黑板/笔记纸切换与历史板书翻页，与工作台分离），点击即可灯箱放大，不用疯狂往上翻聊天记录。

### 3. 注意力 1–10 分 + 弹性时间胶囊（`5m / 20m / 45m+`）
> **你**：「我今晚只有 20 分钟，注意力大概 4 分。」

- 自动停止塞新硬核概念，切到低负荷回顾微任务（若有到期项，配合温和的**热身阶梯**卡片轻复习）；
- 设定到点闹钟提醒你离线休息（别刷手机），并用 10 秒保存 `resumeSnapshot` 断点快照，零逾期负罪感。

### 4. 可选：手机拍题 → 飞书直达随堂白板
开启可选的 [飞书手机传图桥接](./docs/feishu-setup.md) 后：
1. 手机拍下教材例题或手写草稿，直接发给飞书机器人。
2. 照片自动存入本地 `inbox/images/` 并出现在随堂白板缩略图栏。
3. 点一下 **「讲这题」**——Enkyklios 自动读图、复述题干与已知常数到白板卡片，然后一步一步带你推。

## 目录结构

```text
enkyklios/
├── plugin.json                    # 插件清单（v1.1.0）
├── mcp_config.json                # MCP 服务配置（${PLUGIN_ROOT}、${PLUGIN_DATA}）
├── hooks.json                     # 生命周期钩子配置（Stop 兜底保护）
├── hooks/stop-safeguard.mjs       # 钩子入口，调用构建产物 dist/stop-safeguard.mjs
├── rules/AGENTS.md                # 常驻行为准则（主线锚点、注意力、白板联动）
├── skills/                        # 3 个核心技能
│   ├── onboard-and-decompose/
│   ├── socratic-tutor/
│   └── quiz-review/
├── src/                           # TypeScript MCP 服务端（4 模型工具 + 26 App 工具）
│   ├── server.ts
│   ├── store.ts                   # StoreManager 门面
│   ├── store/                     # 模块化存储层（atomic-fs、board、board-ops、
│   │                              # bookkeeping、commit、context、helpers、learning-ops、
│   │                              # problem-map、report、tricks、visuals、warmup）
│   ├── tools.ts                   # 工具注册门面
│   ├── tools/                     # definitions.ts、model-handlers.ts、app-handlers.ts
│   ├── bili-cli.ts                # 独立 CLI（search / fetch / around）
│   ├── bili-auth.ts               # 扫码登录与 Cookie 本地持久化
│   ├── bili-wbi.ts                # WBI 请求签名
│   ├── bili-ingest.ts             # B 站检索与字幕抓取门面
│   ├── bili/                      # cache.ts、media.ts、parsing.ts
│   ├── hooks/stop-safeguard.ts    # Stop Hook 兜底保护（构建至 dist/stop-safeguard.mjs）
│   ├── feishu-bridge.ts           # 可选飞书 WebSocket 桥接（按需动态加载）
│   ├── analytics.ts
│   ├── watcher.ts
│   ├── seed.ts
│   └── types.ts
├── ui/src/                        # 单文件 React MCP App（随堂白板 HUD）
│   ├── App.tsx
│   ├── BoardText.tsx              # 离线 KaTeX 与富文本板书渲染
│   ├── ConceptMapGraph.tsx        # 交互式概念关系图
│   ├── components/                # BiliAuthDrawer、BoardNoteEditor、ChalkboardView、
│   │                              # HistoryDrawer、ProblemCorner、ProblemTimer、
│   │                              # TrickDrawer、TrickHint、WarmupReviewCard、WorkspaceView
│   ├── styles/                    # 模块化样式（tokens、base、layout、surfaces、drawers）
│   └── utils/                     # app-helpers.ts、board-text-parser.ts
├── docs/feishu-setup.md           # 可选飞书接入文档
├── CHANGELOG.md                   # 版本更新日志（v1.0.0–v1.1.0）
└── ROADMAP.md                     # 后续打磨与演进路线图
```

## 隐私与本地优先

- 所有学习数据、注意力样本、B 站登录凭证（若启用扫码登录）与白板缓存**完全保存在本地** `${PLUGIN_DATA}`（`~/.gemini/antigravity/plugin_data/enkyklios/`）。
- 无遥测、无强制登录、无需额外 API Key。
- 飞书桥接仅在你显式创建 `feishu.json` 或设置环境变量时才会启动。

## 本地开发与测试

```bash
npm run typecheck
npm run build
npm test
```

## 开源协议

[MIT](./LICENSE) © 2026 Enkyklios contributors
