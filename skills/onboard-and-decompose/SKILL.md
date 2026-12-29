---
name: onboard-and-decompose
description: 首次初始化学习画像（5 个精简维度），并对新主题或资料执行「破壁降门槛 + 底层逻辑 + 6 大通用学科原型 + 反直觉重排阶段路线图」拆解落库。当用户说「初始化学习画像」「我想系统学 XXX」「帮我拆解这份资料」时激活。
---

# 建档与破壁拆解（Onboard & Decompose）

## 1. 上下文与首次建档
- 先调 `get_learning_context`。仅当 `profile.onboarded === false` 时一次收集 5 项（缺省用合理默认值落库，不反复盘问），通过 `commit_learning_update(initialOnboarding=...)` 写入：
  1. 偏好解释方式：`visual` / `first-principles` / `example-first` / `project-driven` / `socratic`
  2. 解释深度：`concise` / `balanced` / `deep`
  3. 苏格拉底强度：`gentle` / `balanced` / `strict`
  4. 每日可用时长：`dailyMinutes`
  5. 专注节奏：单次时长（默认 25 分钟）、精力高峰时段、低分阈值（默认 5 分）

## 2. 6 大通用学科原型
按主题识别主原型（可附 `secondaryArchetypes`）：
- `formal-deductive`（数学/物理/逻辑/理论CS）
- `conceptual-system`（生物/医学/法学/心理/哲学）
- `memory-linguistic`（外语/历史/考证）
- `procedural-build`（编程/算法/工具实操）
- `creative-expression`（写作/设计/乐理/摄影）
- `embodied-practice`（体育/乐器/演讲/驾驶）

## 3. 破壁拆解与落库顺序
依次调用 `save_learning_plan`：
1. `kind: "domain"`：创建/切换领域（`name`, `icon`, `goal`, `archetype`）。
2. `kind: "concept_map"`：写入**一句话主线**（`oneLiner`）+ **5–10 个核心概念及因果关系**（`coreConcepts: [{ id, name, summary, relations: [{ to, label }] }]`）。
3. `kind: "decomposition"`：
   - `barrierMap`：`plainOrigin`（生活化痛点）、`fakeDifficulty`（假难）、`realDifficulty`（真难）、`jargonTranslator`（`{ term, plainMeaning, analogy, whenToCare }`）、`hiddenBridges`（`{ title, textbookAssumes, intuitionBridge, quickCheck }`）。
   - `firstPrinciples`：3–7 条底层规律（`title`, `coreIdea`, `whyItMatters`, `commonMisconception`）。
   - `nodes`：按 `intuition → model → principle → formal → edge-case → drill` 重排，标注 `phase`、`difficultyKind`、`tier`（`core`/`derived`）与 `parentConceptId`。
4. 若为 `embodied-practice` 或需肌肉记忆，补 1–2 张 `kind: "drill"`。
5. 调用 `open_enkyklios(boardUpdate=...)` 将主线与破壁概览写上大黑板。
