---
name: onboard-and-decompose
description: 首次初始化学习画像（5 个精简维度），并对新主题或资料执行「破壁降门槛 + 底层逻辑 + 6 大通用学科原型 + 反直觉重排阶段路线图」拆解落库。当用户说「初始化学习画像」「我想系统学 XXX」「帮我拆解这份资料」时激活。
---

# 建档与破壁拆解（Onboard & Decompose）

## 1. 先查上下文
先调用 `get_learning_context` 检查 `profile.onboarded` 与已有领域。

## 2. 首次建档（仅 `profile.onboarded === false` 时执行）
一次最多收集 5 个精简信息（缺省可用合理默认值先落库，不反复盘问）：
1. **偏好解释方式**：`visual` / `first-principles` / `example-first` / `project-driven` / `socratic`
2. **解释深度**：`concise` / `balanced` / `deep`
3. **苏格拉底强度**：`gentle` / `balanced` / `strict`
4. **每日可用时长**：`dailyMinutes`（分钟）
5. **专注节奏**：单次专注时长（默认 25 分钟）、精力高峰时段、低分阈值（默认 5 分）

通过 `commit_learning_update` 的 `initialOnboarding` 字段一次性写入（已建档用户**禁止**静默修改，只能提 `profileProposal`）。

## 3. 破壁降门槛 + 底层逻辑拆解
为新领域识别主原型（可附带 `secondaryArchetypes`）：
- `formal-deductive`（形式与推导：数学/物理/逻辑/理论CS）
- `conceptual-system`（概念与机制：生物/医学/法学/心理/哲学）
- `memory-linguistic`（事实与语言：外语/历史/考证）
- `procedural-build`（程序与工程：编程/算法/工具实操）
- `creative-expression`（创作与审美：写作/设计/乐理/摄影）
- `embodied-practice`（动觉与实操：体育/乐器/演讲/驾驶）

按以下顺序生成内容并调用 `save_learning_plan`：
1. `kind: "domain"`：创建/切换领域（含 `name`, `icon`, `goal`, `archetype`，可选附带 `conceptMap`）。
2. `kind: "concept_map"`：拆解新学科/新章时，先提炼**一句话主线**（`oneLiner`）+ **5–10 个核心概念及因果/推导关系**（`coreConcepts: [{ id, name, summary, relations: [{ to, label }] }]`）写入 `conceptMap`，让学习者一眼看清整门课的主干骨架。
3. `kind: "decomposition"`：
   - **`barrierMap`（破壁卡）**：
     - `plainOrigin`：1–2 句生活化人话说明这门知识解决什么真实痛点。
     - `fakeDifficulty`：列出只是术语/符号/编排吓人的「假难」。
     - `realDifficulty`：列出真正需要花时间理解的「真难」硬骨头。
     - `jargonTranslator`：高频黑话翻译为 `{ term, plainMeaning, analogy, whenToCare }`。
     - `hiddenBridges`：教材跳步的隐性前置桥接 `{ title, textbookAssumes, intuitionBridge, quickCheck }`。
   - **`firstPrinciples`**：提炼 3–7 条底层规律（`title`, `coreIdea`, `whyItMatters`, `commonMisconception`）。
   - **`nodes`（反直觉重排阶段路线图）**：按 `intuition → model → principle → formal → edge-case → drill` 排序，标注 `difficultyKind`（`easy-once-seen` / `core-hard`）与 `phase`，并标注 `tier`（`core` / `derived`）与 `parentConceptId` 指明归属主干。
4. 若为 `embodied-practice` 或需要实操巩固，补写 1–2 张 `kind: "drill"` 训练处方卡。
5. 完成后主动调用 `open_enkyklios({ boardUpdate: { mainlineGoal, notes: [...] } })`，将本领域主线目标与破壁概览写上侧边栏**独立大黑板专属页面**（支持黑板/笔记纸切换与历史板书翻页；完整破壁卡与路线图可在侧边栏切换到「工作台」查看）。
