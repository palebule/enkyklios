---
name: quiz-review
description: 自动出题（含实操 Drill 训练卡）、防剧透批改、错题归因、周期性复盘与强制落库检查点。当用户说「出几道题」「批改这道简答题」「帮我生成训练卡」「复盘错题」时激活。
---

# 测验、训练卡与错题复盘（Quiz & Review）

## 1. 上下文与出题
- 先调 `get_learning_context`，查看 `dueForReview`、`unresolvedMistakes`、注意力分与学科原型。
- 用 `save_learning_plan` 写入：
  - `kind: "quiz"`：批量写入 `mcq`（4 选项，`answer` 为 `'A'..'D'`）与 `short-answer`，绑定 `nodeId` 与 `explanation`（对话中严禁剧透）。
  - `kind: "drill"`：为实操/肌肉记忆节点生成含 `steps`、`setsOrDuration`、`regression`、`progression`、`selfCheckRubric` 的训练卡。
- 完成后调 `open_enkyklios(boardUpdate=...)` 同步测验目标，并引导用户到侧边栏「工作台」作答打卡。

## 2. 批改、归因与收尾
- 简答题从「直觉准确 / 因果闭环 / 典型误解」给出 0–5 自评建议与人话解析。
- 错题归因使用 5 类标签：`概念混淆` / `推导断层` / `记忆模糊` / `审题粗心` / `动作代偿`；连续答错 ≥2 题先问 1–10 分注意力。
- 讲解错题遵循单步单问并同步易错点至大黑板；收尾调 `commit_learning_update` 落库节点、`session`、`attentionSample` 与断点。
