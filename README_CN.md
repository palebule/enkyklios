<div align="center">

<img src="assets/mascot.png" alt="Enkyklios mascot" width="180" />

# Enkyklios（ἐγκύκλιος）

**拆掉一切知识门槛——不会聊偏主线的自适应 AI 学习伙伴**

面向 **Antigravity** 的本地优先自适应学习插件（MCP App + Skills + Rules）

[English](./README.md) · [简体中文](./README_CN.md) · [可选：飞书手机传图配置](./docs/feishu-setup.md) · [MIT 协议](./LICENSE)

</div>

---

## 为什么叫 *Enkyklios*？

在古希腊语中，**ἐγκύκλιος（*enkyklios*）** 指能够教会人几乎一切知识、思维与技艺的「全人通识教育」，也是英文 *encyclopedia*（百科全书）的词根。

绝大多数人学不会一个新领域，不是因为不够聪明，而是卡在**人为门槛**：吓人的黑话、教材跳步、追问时聊偏主线，以及让人充满负罪感的固定计划表。**Enkyklios** 的目标就是把这些门槛逐一拆掉，同时保护你有限的注意力。

## 核心特性

- **6 大通用学科原型**：覆盖 `形式推导`、`概念机制`、`事实语言`、`程序工程`、`创作审美` 与 `动觉实操`（含辅助训练处方 Drill 与自检清单），几乎通吃所有学科与技能。
- **破壁降门槛拆解**：先区分「假难（术语/符号/编排）」与「真难（核心直觉）」，把黑话翻译成人话，按直觉优先重排路线图。
- **防跑偏主线锚点**：每轮辅导回复保持短步长（≤250 字、一次只推 1 步），末尾必带极简主线锚点（`📍 主线：XX → 下一步：YY`）；支线追问超过 2 轮时，AI 会主动询问「回到主线还是继续深挖」。
- **侧边栏「随堂白板（Live Teaching Board）」**：不是摆设，而是学习过程中真正会一直盯着的白板：
  - 顶部常驻**主线目标**与掌握度进度条
  - **当前题目卡片**（题干、已知常数标签、当前卡点步骤，不用往上翻聊天记录）
  - **AI 图示画廊**（`matplotlib` 生成的曲线/示意图直接渲染，支持点击灯箱放大）
  - **手机收件箱快览**（配置可选飞书桥接后，手机刚拍的题目自动出现，一键「讲这题」）
  - **干净开箱 + 一键重置**（首次启动为空状态，提供 30 秒极速建档与可选示例体验）
- **注意力节律 & 弹性时间胶囊**：记录 1–10 分注意力、4 档动态调速、到点闹钟提醒休息，并提供无逾期负罪感的 **`5m` / `20m` / `45m+`** 微任务胶囊。
- **严格 4 工具 + 画像确认门禁**：模型可见工具始终锁定 **4 个**（`open_enkyklios`、`get_learning_context`、`save_learning_plan`、`commit_learning_update`），14 个 UI 交互工具全部 `visibility: ["app"]`，零对话上下文负担；AI 绝不静默篡改已完成建档的核心画像。
- **联网破壁教学**：遇前沿知识或指定资料时，先用 `search_web` 查权威来源，再转译为人话并标注来源。

## 1 分钟安装与上手

> 环境要求：Node.js ≥ 20，已安装 Antigravity Desktop / CLI。

```bash
git clone https://github.com/palebule/enkyklios.git
cd enkyklios
npm install
npm run build
npm run link:plugin
```

在 Antigravity 中刷新插件 / MCP 服务后，直接发一句话即可开始：

1. **零配置 30 秒建档**：
   > 「我想用 Enkyklios 系统学线性代数，先用 30 秒问我几个问题完成画像建档，再拆解底层逻辑和路线图。」
2. **打开随堂白板**：
   > 「打开 Enkyklios 随堂白板。」（也可直接点击侧边栏 `Enkyklios` 入口）
3. **弹性时间无缝续学**：
   > 「我现在只有 20 分钟，接着上次断点继续。」

## 典型使用例

### 1. 30 秒破壁入门（新学科拆解）
> **你**：「我想从零系统学线性代数，带我破壁建档。」

Enkyklios 会识别学科原型（`formal-deductive`），用 5 个精简问题建档，输出**破壁卡**——明确区分「**假难**（吓人的符号/术语）」与「**真难**（核心空间直觉）」，按直觉优先生成阶段路线图并自动打开侧边栏**随堂白板**。

### 2. 追问不跑偏 + 随堂白板联动
> **你**：「等等，为什么 `Ksp` 表达式里不写固体浓度？」*（连续第 3 轮支线追问）*

- 每次回复严格短步长（≤250 字、一次只推 1 步）。
- 末尾必带极简主线锚点：
  ```text
  📍 主线：沉淀溶解平衡计算 → 下一步：列 Ksp 表达式
  ```
- 支线追问超过 2 轮时主动收束：「支线先讲到这，要**回到主线**还是**继续深挖**？」
- 当前题目卡片（题干、已知常数、卡点步骤）和 `matplotlib` 生成的曲线图会同步钉在侧边栏白板，点击即可灯箱放大，不用疯狂往上翻聊天记录。

### 3. 注意力 1–10 分 + 弹性时间胶囊（`5m / 20m / 45m+`）
> **你**：「我今晚只有 20 分钟，注意力大概 4 分。」

- 自动停止塞新硬核概念，切到低负荷回顾微任务；
- 设定到点闹钟提醒你离线休息（别刷手机），并用 10 秒保存 `resumeSnapshot` 断点快照，零逾期负罪感。

### 4. 可选：手机拍题 → 飞书直达随堂白板
开启可选的 [飞书手机传图桥接](./docs/feishu-setup.md) 后：
1. 手机拍下教材例题或手写草稿，直接发给飞书机器人。
2. 照片自动存入本地 `inbox/images/` 并出现在随堂白板缩略图栏。
3. 点一下 **「讲这题」**——Enkyklios 自动读图、复述题干与已知常数到白板卡片，然后一步一步带你推。

## 可选：手机拍题直达电脑

不配置飞书也能 100% 完整使用核心学习闭环。如果你习惯用手机拍教材/手写题传给电脑，可按 [飞书手机传图配置指南](./docs/feishu-setup.md) 开启 WebSocket 长连接桥接。

## 目录结构

```text
enkyklios/
├── plugin.json                # 插件清单
├── mcp_config.json            # MCP 服务配置（${PLUGIN_ROOT}、${PLUGIN_DATA}）
├── rules/AGENTS.md            # 常驻行为准则（主线锚点、注意力、白板联动）
├── skills/                    # 3 个核心技能
│   ├── onboard-and-decompose/
│   ├── socratic-tutor/
│   └── quiz-review/
├── src/                       # TypeScript MCP 服务端（4 模型工具 + 14 App 工具）
│   ├── server.ts
│   ├── store.ts               # 原子落盘、随堂白板同步、飞书预览加载
│   ├── tools.ts
│   ├── analytics.ts
│   ├── feishu-bridge.ts       # 可选飞书 WebSocket 桥接（按需动态加载）
│   ├── seed.ts
│   └── types.ts
├── ui/                        # 单文件 React MCP App（随堂白板 HUD）
└── docs/feishu-setup.md       # 可选飞书接入文档
```

## 隐私与本地优先

- 所有学习数据、注意力样本与白板缓存**完全保存在本地** `${PLUGIN_DATA}`（`~/.gemini/antigravity/plugin_data/enkyklios/`）。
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
