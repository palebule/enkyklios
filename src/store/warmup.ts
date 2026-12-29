import type {
  LearningDomain,
  ProblemMapItem,
  RoadmapNode,
  TrickCard,
  WarmupSuggestion,
  WarmupTargetKind,
} from '../types.ts';
import { normalizeNodeTitle, sortTricksByPriority, stripChapterPrefix } from './helpers.ts';

export const WARMUP_INTERVAL_LADDER_DAYS = [1, 3, 7, 15, 30] as const;
export const WARMUP_SNOOZE_DAYS = 2;
export const MAX_WARMUP_SUGGESTIONS = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReviewScheduleFields {
  reviewIntervalDays?: number;
  nextReviewAt?: string;
  lastReviewedAt?: string;
}

function parseIsoMs(iso?: string): number | null {
  if (typeof iso !== 'string' || !iso.trim()) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function resolveNowMs(nowIso: string): number {
  return parseIsoMs(nowIso) ?? Date.now();
}

export function nextWarmupLadderDays(currentIntervalDays?: number): number {
  if (
    typeof currentIntervalDays !== 'number' ||
    !Number.isFinite(currentIntervalDays) ||
    currentIntervalDays <= 0
  ) {
    return WARMUP_INTERVAL_LADDER_DAYS[0];
  }
  for (const rung of WARMUP_INTERVAL_LADDER_DAYS) {
    if (rung > currentIntervalDays) {
      return rung;
    }
  }
  return WARMUP_INTERVAL_LADDER_DAYS[WARMUP_INTERVAL_LADDER_DAYS.length - 1];
}

export function onSolvedOrMastered(
  prev: ReviewScheduleFields,
  nowIso: string
): Required<ReviewScheduleFields> {
  const nowMs = resolveNowMs(nowIso);
  const effectiveNowIso = new Date(nowMs).toISOString();
  const reviewIntervalDays = nextWarmupLadderDays(prev.reviewIntervalDays);
  return {
    reviewIntervalDays,
    nextReviewAt: new Date(nowMs + reviewIntervalDays * DAY_MS).toISOString(),
    lastReviewedAt: effectiveNowIso,
  };
}

export function onWrongOrNeedsReview(nowIso: string): Required<ReviewScheduleFields> {
  const nowMs = resolveNowMs(nowIso);
  const effectiveNowIso = new Date(nowMs).toISOString();
  return {
    reviewIntervalDays: 1,
    nextReviewAt: new Date(nowMs + DAY_MS).toISOString(),
    lastReviewedAt: effectiveNowIso,
  };
}

export function onSnooze<T extends ReviewScheduleFields>(
  item: T,
  nowIso: string,
  snoozeDays = WARMUP_SNOOZE_DAYS
): T {
  const nowMs = resolveNowMs(nowIso);
  const days =
    typeof snoozeDays === 'number' && Number.isFinite(snoozeDays) && snoozeDays > 0
      ? snoozeDays
      : WARMUP_SNOOZE_DAYS;
  return {
    ...item,
    nextReviewAt: new Date(nowMs + days * DAY_MS).toISOString(),
  };
}

interface ScoredCandidate {
  suggestion: WarmupSuggestion;
  score: number;
  sortTimeMs: number;
}

function truncateSummary(raw: string, maxLen = 96): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trim()}…`;
}

export function computeWarmupSuggestions(
  domain: LearningDomain | null | undefined,
  activeNode: RoadmapNode | null | undefined,
  nowIso: string
): WarmupSuggestion[] {
  if (!domain || typeof domain !== 'object') return [];
  const nowMs = resolveNowMs(nowIso);

  const rawNodes = Array.isArray(domain.nodes) ? domain.nodes : [];
  const nodesById = new Map<string, RoadmapNode>();
  for (const n of rawNodes) {
    if (n && typeof n === 'object' && typeof n.id === 'string' && n.id.trim()) {
      nodesById.set(n.id, n);
    }
  }

  const rawTricks = Array.isArray(domain.tricks) ? domain.tricks : [];
  const savedTricks = sortTricksByPriority(
    rawTricks.filter(
      (t): t is TrickCard =>
        Boolean(
          t &&
            typeof t === 'object' &&
            t.status !== 'draft' &&
            typeof t.title === 'string' &&
            t.title.trim()
        )
    )
  );
  const topTrickByNode = new Map<string, TrickCard>();
  for (const t of savedTricks) {
    if (t.nodeId && !topTrickByNode.has(t.nodeId)) {
      topTrickByNode.set(t.nodeId, t);
    }
  }

  const activeDeps = new Set<string>(
    Array.isArray(activeNode?.dependsOn)
      ? activeNode.dependsOn.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
      : []
  );
  const activeNormTitle = activeNode?.title
    ? normalizeNodeTitle(stripChapterPrefix(activeNode.title))
    : '';

  const classifyRelation = (
    itemNodeId: string | undefined,
    conceptTag: string | undefined,
    isSlip: boolean
  ): {
    relationReason: WarmupSuggestion['relationReason'];
    reasonLabel: string;
    relationScore: number;
  } => {
    if (itemNodeId && activeDeps.has(itemNodeId)) {
      return {
        relationReason: 'active-prerequisite',
        reasonLabel: '当前节点前置热身',
        relationScore: 400,
      };
    }
    const itemNode = itemNodeId ? nodesById.get(itemNodeId) : undefined;
    const tagNorm = conceptTag ? normalizeNodeTitle(conceptTag) : '';
    const isConceptLinked = Boolean(
      activeNode &&
        ((itemNodeId && itemNodeId === activeNode.id) ||
          (activeNode.parentConceptId &&
            itemNode?.parentConceptId &&
            itemNode.parentConceptId === activeNode.parentConceptId) ||
          (activeNormTitle.length >= 2 &&
            tagNorm.length >= 2 &&
            (activeNormTitle.includes(tagNorm) || tagNorm.includes(activeNormTitle))))
    );
    if (isConceptLinked) {
      return {
        relationReason: 'active-concept',
        reasonLabel: '关联当前主线概念',
        relationScore: 300,
      };
    }
    if (isSlip) {
      return {
        relationReason: 'past-slip',
        reasonLabel: '上次易错点轻回顾',
        relationScore: 0,
      };
    }
    return {
      relationReason: 'gentle-refresh',
      reasonLabel: '忘前顺手温习',
      relationScore: 0,
    };
  };

  const candidates: ScoredCandidate[] = [];

  const rawProblems = Array.isArray(domain.problemMap) ? domain.problemMap : [];
  for (const p of rawProblems) {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !p.id.trim()) continue;
    const hasErrorReason = Boolean(
      typeof p.lastErrorReason === 'string' && p.lastErrorReason.trim()
    );
    const isSlip = p.status === 'needs_review' || hasErrorReason;
    const isSolved = p.status === 'solved';
    if (!isSlip && !isSolved) continue;

    const nextMs = parseIsoMs(p.nextReviewAt);
    if (nextMs !== null) {
      if (nextMs > nowMs) continue;
    } else if (isSolved && !isSlip) {
      const updatedMs = parseIsoMs(p.updatedAt);
      if (updatedMs === null || nowMs - updatedMs < DAY_MS) continue;
    }

    const rel = classifyRelation(p.nodeId, p.conceptTag, isSlip);
    const trick = p.nodeId ? topTrickByNode.get(p.nodeId) : undefined;
    const title = (typeof p.title === 'string' && p.title.trim()) || '巩固小题';
    const rawPrompt =
      typeof p.prompt === 'string' && p.prompt.trim() ? p.prompt.trim() : title;
    const score = 100 + rel.relationScore + (isSlip ? 200 : 0) + 15 + (trick ? 10 : 0);

    candidates.push({
      suggestion: {
        id: `warmup-problem-${p.id}`,
        targetKind: 'problem',
        targetId: p.id,
        ...(p.nodeId ? { nodeId: p.nodeId } : {}),
        title,
        promptSummary: truncateSummary(rawPrompt),
        ...(typeof p.conceptTag === 'string' && p.conceptTag.trim()
          ? { conceptTag: p.conceptTag.trim() }
          : {}),
        relationReason: rel.relationReason,
        reasonLabel: rel.reasonLabel,
        ...(trick
          ? {
              trickTitle: trick.title,
              ...(trick.oneLiner?.trim() ? { trickOneLiner: trick.oneLiner.trim() } : {}),
            }
          : {}),
      },
      score,
      sortTimeMs: nextMs ?? parseIsoMs(p.updatedAt) ?? 0,
    });
  }

  for (const n of rawNodes) {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id.trim()) continue;
    if (activeNode && n.id === activeNode.id && n.status === 'learning') continue;

    const isSlip = n.status === 'needs-review';
    const isLearned =
      n.status === 'mastered' || (typeof n.masteryLevel === 'number' && n.masteryLevel >= 3);
    if (!isSlip && !isLearned) continue;

    const nextMs = parseIsoMs(n.nextReviewAt);
    if (nextMs !== null) {
      if (nextMs > nowMs) continue;
    } else if (!isSlip) {
      continue;
    }

    const rel = classifyRelation(n.id, n.title, isSlip);
    const trick = topTrickByNode.get(n.id);
    const title = (typeof n.title === 'string' && n.title.trim()) || n.id;
    const rawDesc =
      (typeof n.summary === 'string' && n.summary.trim()) ||
      (typeof n.notes === 'string' && n.notes.trim()) ||
      `用 1 句话回顾「${title}」的核心直觉`;
    const score = 100 + rel.relationScore + (isSlip ? 200 : 0) + (trick ? 10 : 0);

    candidates.push({
      suggestion: {
        id: `warmup-node-${n.id}`,
        targetKind: 'node',
        targetId: n.id,
        nodeId: n.id,
        title,
        promptSummary: truncateSummary(rawDesc),
        relationReason: rel.relationReason,
        reasonLabel: rel.reasonLabel,
        ...(trick
          ? {
              trickTitle: trick.title,
              ...(trick.oneLiner?.trim() ? { trickOneLiner: trick.oneLiner.trim() } : {}),
            }
          : {}),
      },
      score,
      sortTimeMs: nextMs ?? parseIsoMs(n.updatedAt) ?? 0,
    });
  }

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.sortTimeMs - b.sortTimeMs ||
      a.suggestion.id.localeCompare(b.suggestion.id)
  );

  const selected: WarmupSuggestion[] = [];
  const coveredProblemNodes = new Set<string>();

  for (const cand of candidates) {
    if (selected.length >= MAX_WARMUP_SUGGESTIONS) break;
    const s = cand.suggestion;
    if (s.targetKind === 'node' && s.nodeId && coveredProblemNodes.has(s.nodeId)) {
      continue;
    }
    if (
      s.targetKind === 'problem' &&
      s.nodeId &&
      selected.some((prev) => prev.targetKind === 'node' && prev.nodeId === s.nodeId)
    ) {
      continue;
    }
    selected.push(s);
    if (s.targetKind === 'problem' && s.nodeId) {
      coveredProblemNodes.add(s.nodeId);
    }
  }

  return selected;
}

export interface SnoozeTargetInput {
  targetKind: WarmupTargetKind;
  targetId: string;
}

export function snoozeDomainWarmupItems(
  domain: LearningDomain,
  targets: SnoozeTargetInput[],
  nowIso: string,
  snoozeDays = WARMUP_SNOOZE_DAYS
): { snoozedProblems: number; snoozedNodes: number } {
  const problemIds = new Set<string>();
  const nodeIds = new Set<string>();
  for (const t of targets) {
    if (!t || typeof t !== 'object') continue;
    const id = typeof t.targetId === 'string' ? t.targetId.trim() : '';
    if (!id) continue;
    if (t.targetKind === 'problem') problemIds.add(id);
    else if (t.targetKind === 'node') nodeIds.add(id);
  }

  let snoozedProblems = 0;
  let snoozedNodes = 0;

  if (problemIds.size > 0 && Array.isArray(domain.problemMap)) {
    domain.problemMap = domain.problemMap.map((p): ProblemMapItem => {
      if (problemIds.has(p.id)) {
        snoozedProblems += 1;
        return onSnooze(p, nowIso, snoozeDays);
      }
      return p;
    });
  }

  if (nodeIds.size > 0 && Array.isArray(domain.nodes)) {
    domain.nodes = domain.nodes.map((n): RoadmapNode => {
      if (nodeIds.has(n.id)) {
        snoozedNodes += 1;
        return onSnooze(n, nowIso, snoozeDays);
      }
      return n;
    });
  }

  return { snoozedProblems, snoozedNodes };
}
