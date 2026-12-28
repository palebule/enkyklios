---
name: quiz-review
description: 自动出题（含实操 Drill 训练卡）、防剧透批改、错题归因、周期性复盘与强制落库检查点。当用户说「出几道题」「批改这道简答题」「帮我生成训练卡」「复盘错题」时激活。
---

# 测验、训练卡与错题复盘（Quiz & Review）

## 1. 对齐上下文
调用 `get_learning_context`，查看待复习节点（`dueForReview`）、`unresolvedMistakes`、当前注意力分与学科原型。

## 2. 出题与生成训练卡（防剧透）
- 使用 `save_learning_plan`：
  - `kind: "quiz"`：批量写入 `mcq`（4 选项，`answer` 为 `'A'..'D'`）与 `short-answer`，每题绑定 `nodeId` 与清晰 `explanation`。**对话回复中不要剧透答案和解析！**
  - `kind: "drill"`：为 `embodied-practice` 或需实操/口语/编码肌肉记忆的节点生成训练处方卡，必须包含 `steps`, `setsOrDuration`, `regression`（退阶）, `progression`（进阶）, `selfCheckRubric`（体感自检清单）。
- 出题完成后主动调用 `open_enkyklios(boardUpdate=...)` 将当前测验/训练目标同步到侧边栏**独立大黑板专属页面**（支持黑板/笔记纸切换与历史板书翻页），并引导用户切换到侧边栏「工作台」查看或作答/打卡，由服务端即时判分并自动入错题本。

## 3. 简答题批改与错题归因
- 对用户发来的简答题作答，从「直觉是否准确」「因果是否闭环」「是否有典型误解」给出 0–5 自评建议与人话解析。
- 讲解错题或推导卡点时遵循「单步讲透（不设硬性字数限制，以逻辑连贯为准）+ 每轮只抛 1 个核心问题 + 末尾附 `📍 主线：XX → 下一步：YY`」，并主动调用 `open_enkyklios(boardUpdate=...)` 把易错点与标准 LaTeX 推导（行内 `$...$`、块级 `$$...$$`，严禁 `[[1,1],[0,-1]]` 或手敲空格对齐的纯文本矩阵）写上独立大黑板；如生成 `matplotlib` PNG 示意图，必须在本轮同步通过 `open_enkyklios({ boardUpdate: { addVisual: ... } })` 钉上大黑板。
- 归因使用统一 5 类标签：`概念混淆` / `推导断层` / `记忆模糊` / `审题粗心` / `动作代偿`。
- 若连续答错 ≥2 题，先主动询问 1–10 分注意力，排除疲劳/走神误判。

## 4. 强制收尾 Checkpoint
复盘结束后调用 `commit_learning_update` 落库受影响节点的 `masteryLevel`、`session` 复盘摘要、`attentionSample` 与必要的 `resumeSnapshot`。
