import type {
  LearningDomain,
  PracticeCue,
  ProblemCoverageSummary,
  ProblemMapItem,
  ProblemSource,
  ProblemStatus,
  RoadmapNode,
} from '../types.ts';

export const PROBLEM_SOURCES = new Set<ProblemSource>(['textbook', 'past_exam', 'homework', 'video', 'ai']);
export const PROBLEM_STATUSES = new Set<ProblemStatus>(['todo', 'in_progress', 'solved', 'needs_review']);

export function normalizeProblemSource(raw?: unknown): ProblemSource | undefined {
  return typeof raw === 'string' && PROBLEM_SOURCES.has(raw as ProblemSource)
    ? (raw as ProblemSource)
    : undefined;
}

export function normalizeProblemStatus(raw?: unknown): ProblemStatus {
  return typeof raw === 'string' && PROBLEM_STATUSES.has(raw as ProblemStatus)
    ? (raw as ProblemStatus)
    : 'todo';
}

export function problemDedupKey(conceptTag: string, title: string): string {
  return `${conceptTag.trim().toLowerCase()}\u0000${title.trim().toLowerCase()}`;
}

export function problemSourceLabel(source?: ProblemSource): string {
  switch (source) {
    case 'textbook':
      return '教材习题';
    case 'past_exam':
      return '往年真题';
    case 'homework':
      return '作业题';
    case 'video':
      return '视频例题';
    case 'ai':
      return 'AI 巩固题';
    default:
      return '';
  }
}

export function problemRecScore(item: ProblemMapItem, activeNodeId?: string): number {
  const nodeBonus = activeNodeId && item.nodeId === activeNodeId ? 100 : 0;
  const statusBonus =
    item.status === 'in_progress' ? 30 : item.status === 'needs_review' ? 20 : 10;
  return nodeBonus + statusBonus;
}

export function computeProblemCoverage(
  domain: LearningDomain,
  activeNodeId?: string
): ProblemCoverageSummary {
  const items = Array.isArray(domain.problemMap) ? domain.problemMap : [];
  let solved = 0;
  let needsReview = 0;
  let best: ProblemMapItem | null = null;
  let bestScore = -1;

  for (const item of items) {
    if (item.status === 'solved') {
      solved += 1;
      continue;
    }
    if (item.status === 'needs_review') {
      needsReview += 1;
    }
    const score = problemRecScore(item, activeNodeId);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return {
    total: items.length,
    solved,
    needsReview,
    ...(best
      ? {
          nextRecommended: {
            id: best.id,
            conceptTag: best.conceptTag,
            title: best.title,
          },
        }
      : {}),
  };
}

export function computePracticeCue(
  domain: LearningDomain,
  activeNode: RoadmapNode | null,
  coverage: ProblemCoverageSummary
): PracticeCue {
  if (!activeNode) {
    return { shouldPractice: false };
  }
  const items = Array.isArray(domain.problemMap) ? domain.problemMap : [];
  const nodeItems = items.filter((p) => p.nodeId === activeNode.id);
  const unboundItems = items.filter((p) => !p.nodeId);
  const relevantItems = nodeItems.length > 0 ? nodeItems : unboundItems;
  const solvedCount = relevantItems.filter((p) => p.status === 'solved').length;

  const boardHasNotes = Boolean(
    domain.teachingBoard &&
      (domain.teachingBoard.notes?.length ?? 0) >= 2 &&
      (!domain.teachingBoard.mainlineNodeId ||
        domain.teachingBoard.mainlineNodeId === activeNode.id)
  );
  const nodeHasProgress =
    activeNode.masteryLevel >= 2 ||
    activeNode.status === 'mastered' ||
    activeNode.status === 'needs-review' ||
    (activeNode.status === 'learning' && (activeNode.notes?.trim().length ?? 0) >= 12);
  const hasNodeSession = domain.sessions.some((s) => s.nodeIds.includes(activeNode.id));
  const hasNodeTricks = (domain.tricks ?? []).some(
    (t) => t.nodeId === activeNode.id && t.status !== 'draft'
  );
  const conceptExplained = boardHasNotes || nodeHasProgress || hasNodeSession || hasNodeTricks;

  if (conceptExplained && solvedCount === 0) {
    const pickBest = (
      candidates: ProblemMapItem[]
    ): { id: string; conceptTag: string; title: string } | undefined => {
      if (candidates.length === 0) return undefined;
      let best = candidates[0];
      let bestScore = problemRecScore(best, activeNode.id);
      for (let i = 1; i < candidates.length; i += 1) {
        const score = problemRecScore(candidates[i], activeNode.id);
        if (score > bestScore) {
          bestScore = score;
          best = candidates[i];
        }
      }
      return { id: best.id, conceptTag: best.conceptTag, title: best.title };
    };

    const nodeUnsolved = nodeItems.filter((p) => p.status !== 'solved');
    const unboundUnsolved = unboundItems.filter((p) => p.status !== 'solved');
    const rec =
      pickBest(nodeUnsolved) ??
      pickBest(unboundUnsolved) ??
      coverage.nextRecommended;

    const reason =
      relevantItems.length > 0
        ? `当前节点「${activeNode.title}」已讲解核心概念但考点题库已打穿 0/${relevantItems.length} 题，建议立刻做「${rec?.title ?? relevantItems[0].title}」验证掌握度。`
        : `当前节点「${activeNode.title}」已讲解核心概念但尚未做题验证（solved=0），建议先用 save_learning_plan(kind="problem_map") 录入 2–3 道考点题或立刻做 1 道例题检验。`;

    return {
      shouldPractice: true,
      reason,
      targetNodeId: activeNode.id,
      targetNodeTitle: activeNode.title,
      ...(rec ? { recommendedProblemId: rec.id, recommendedProblemTitle: rec.title } : {}),
    };
  }

  return {
    shouldPractice: false,
    targetNodeId: activeNode.id,
    targetNodeTitle: activeNode.title,
  };
}
