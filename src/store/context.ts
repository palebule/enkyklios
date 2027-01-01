import fs from 'node:fs';
import path from 'node:path';
import type {
  AppStore,
  BoardStatus,
  LearningDomain,
  ResearchCue,
  TrickCard,
} from '../types.ts';
import {
  computeDomainStats,
  computeGlobalStats,
  isNodeDueForReview,
} from '../analytics.ts';
import { prefetchBiliForNode, readBiliCache } from '../bili-ingest.ts';
import {
  BOARD_STALE_MS,
  WATCH_IMAGE_EXTS,
  buildTimeCapsules,
  isBoardNonEmpty,
  loadFeishuStatus,
  readImageAsDataUrl,
  resolveLegacyInboxPath,
  stripBoardDataUrls,
} from './board.ts';
import { computeBookkeepingHint, stripSpoilerFromPrompt } from './bookkeeping.ts';
import { sortTricksByPriority } from './helpers.ts';
import { computePracticeCue, computeProblemCoverage } from './problem-map.ts';
import { computeWarmupSuggestions } from './warmup.ts';

export function buildFullState(
  store: AppStore,
  dataDir: string,
  now = new Date(),
  options?: { historySnapshotId?: string | null }
) {
  const globalStats = computeGlobalStats(store, now);
  const activeDomain =
    store.domains.find((d) => d.id === store.activeDomainId) ?? store.domains[0] ?? null;
  const targetHistorySnapshotId =
    typeof options?.historySnapshotId === 'string' && options.historySnapshotId.trim().length > 0
      ? options.historySnapshotId.trim()
      : null;
  const domainStats = activeDomain
    ? computeDomainStats(activeDomain, globalStats.latestAttention?.score ?? null, now)
    : null;

  const uiStore: AppStore = {
    ...store,
    domains: store.domains.map((d) => ({
      ...d,
      quizzes: d.quizzes.map((q) => {
        const answered = q.userAttempts.length > 0;
        return {
          ...q,
          answer: answered || q.type === 'short-answer' ? q.answer : '',
          explanation: answered ? q.explanation : '',
        };
      }),
      ...(d.teachingBoard
        ? {
            teachingBoard: {
              ...d.teachingBoard,
              visuals:
                d.id === activeDomain?.id
                  ? d.teachingBoard.visuals.map((v) => ({
                      ...v,
                      imageDataUrl: readImageAsDataUrl(v.imagePath),
                    }))
                  : d.teachingBoard.visuals.map(({ imageDataUrl: _ignored, ...rest }) => rest),
            },
          }
        : {}),
      ...(Array.isArray(d.boardHistory)
        ? {
            boardHistory: d.boardHistory.map((snap) => ({
              ...snap,
              visuals:
                d.id === activeDomain?.id &&
                targetHistorySnapshotId !== null &&
                snap.id === targetHistorySnapshotId
                  ? snap.visuals.map((v) => ({
                      ...v,
                      imageDataUrl: readImageAsDataUrl(v.imagePath),
                    }))
                  : snap.visuals.map(({ imageDataUrl: _ignored, ...rest }) => rest),
            })),
          }
        : {}),
    })),
  };

  const feishuStatus = loadFeishuStatus(dataDir);
  const timeCapsules = buildTimeCapsules(activeDomain, globalStats.latestAttention?.score ?? null);
  const activeNode = activeDomain
    ? activeDomain.nodes.find((n) => n.status === 'learning') ??
      activeDomain.nodes.find((n) => n.status === 'needs-review') ??
      activeDomain.nodes.find((n) => n.status === 'todo') ??
      activeDomain.nodes[0] ??
      null
    : null;
  const warmupSuggestions = computeWarmupSuggestions(
    activeDomain,
    activeNode,
    now.toISOString()
  );
  const bookkeepingHint = computeBookkeepingHint(activeDomain);

  return {
    store: uiStore,
    activeDomainId: activeDomain?.id ?? null,
    globalStats,
    domainStats,
    feishuStatus,
    timeCapsules,
    ...(warmupSuggestions.length > 0 ? { warmupSuggestions } : {}),
    ...(bookkeepingHint ? { bookkeepingHint } : {}),
  };
}

export function computeBoardStatusForDomain(
  dataDir: string,
  domain: LearningDomain | null,
  now = new Date()
): BoardStatus {
  const board = domain?.teachingBoard;
  const notesCount = board?.notes?.length ?? 0;
  const visualCount = board?.visuals?.length ?? 0;
  const updatedAt = board?.updatedAt ?? null;
  const nonEmpty = isBoardNonEmpty(board);
  let state: BoardStatus['state'] = 'empty';
  if (nonEmpty) {
    const updatedMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
    state =
      Number.isFinite(updatedMs) && now.getTime() - updatedMs > BOARD_STALE_MS
        ? 'stale'
        : 'fresh';
  }

  const ackAt = domain?.lastInboxAckAt ?? '';
  const ackMs = ackAt ? Date.parse(ackAt) : 0;
  const seenPaths = new Set<string>();
  const seenBasenames = new Set<string>();
  let pendingInboxCount = 0;

  const jsonlPath = path.join(dataDir, 'inbox', 'items.jsonl');
  if (fs.existsSync(jsonlPath)) {
    try {
      const lines = fs
        .readFileSync(jsonlPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as {
            kind?: string;
            createdAt?: string;
            filePath?: string;
          };
          if (parsed.kind !== 'image') continue;
          if (parsed.filePath) {
            const resolvedRaw = resolveLegacyInboxPath(dataDir, parsed.filePath) ?? parsed.filePath;
            const resolved = path.resolve(resolvedRaw);
            seenPaths.add(resolved);
            seenBasenames.add(path.basename(resolved));
          }
          const createdAt = parsed.createdAt ?? '';
          if (!ackAt || createdAt > ackAt) {
            pendingInboxCount += 1;
          }
        } catch {
          // skip malformed line
        }
      }
    } catch {
      // ignore read error
    }
  }

  const imgDir = path.join(dataDir, 'inbox', 'images');
  if (fs.existsSync(imgDir)) {
    try {
      for (const entry of fs.readdirSync(imgDir)) {
        if (entry.startsWith('.')) continue;
        const ext = path.extname(entry).toLowerCase();
        if (!WATCH_IMAGE_EXTS.has(ext)) continue;
        const full = path.resolve(path.join(imgDir, entry));
        if (seenPaths.has(full) || seenBasenames.has(entry)) continue;
        try {
          const st = fs.statSync(full);
          if (!st.isFile() || st.size === 0) continue;
          if (!ackAt || st.mtimeMs > ackMs) {
            pendingInboxCount += 1;
          }
        } catch {
          // skip disappearing file
        }
      }
    } catch {
      // ignore readdir error
    }
  }

  return {
    state,
    visualCount,
    pendingInboxCount,
    notesCount,
    updatedAt,
  };
}

export function buildModelContextFromStore(
  store: AppStore,
  dataDir: string,
  domainId?: string,
  options?: { includeBarrierMap?: boolean; includeRoadmap?: boolean; includeQuizMeta?: boolean },
  now = new Date()
) {
  const globalStats = computeGlobalStats(store, now);
  const targetDomain =
    store.domains.find((d) => d.id === (domainId ?? store.activeDomainId)) ??
    store.domains[0] ??
    null;

  const domainSummaries = store.domains.map((d) => {
    const ds = computeDomainStats(d, globalStats.latestAttention?.score ?? null, now);
    return {
      id: d.id,
      name: d.name,
      icon: d.icon,
      archetype: d.archetype,
      status: d.status,
      masteryPercent: ds.masteryPercent,
      totalNodes: ds.totalNodes,
      dueReviewCount: ds.dueReviewNodes.length,
      unresolvedMistakesCount: ds.unresolvedMistakesCount,
    };
  });

  const boardStatus = computeBoardStatusForDomain(dataDir, targetDomain, now);
  const sprintMode = Boolean(store.profile.sprintMode);
  const context: Record<string, unknown> = {
    profile: {
      onboarded: store.profile.onboarded,
      preferredStyles: store.profile.preferredStyles,
      explanationDepth: store.profile.explanationDepth,
      dailyMinutes: store.profile.dailyMinutes,
      socraticIntensity: store.profile.socraticIntensity,
      activeTemplate: store.profile.activeTemplate,
      knowledgeTypeWeights: store.profile.knowledgeTypeWeights,
      focusProfile: store.profile.focusProfile,
      sprintMode,
      pendingProposals: store.profile.profileProposals.filter((p) => p.status === 'pending'),
    },
    latestAttention: globalStats.latestAttention,
    attentionAdvice: globalStats.attentionAdvice,
    streakDays: globalStats.streakDays,
    resumeSnapshot: store.resumeSnapshot ?? null,
    timeMode: store.profile.focusProfile.timeMode ?? 'flexible',
    sprintMode,
    ...(sprintMode
      ? {
          sprintModeHint:
            '极速专注模式已开启：每轮回复严格控制在 2–3 句以内，禁止输出长篇讲义，只抛 1 个小步启发问题，把等待空窗压到最短。',
        }
      : {}),
    timeCapsules: buildTimeCapsules(targetDomain, globalStats.latestAttention?.score ?? null),
    boardStatus,
    domains: domainSummaries,
    activeDomain: null,
  };

  const actionCues: string[] = [];
  if (boardStatus.pendingInboxCount > 0) {
    actionCues.push('飞书收件箱有新图，优先 read_file 审题并同步大黑板。');
  }

  if (targetDomain) {
    const stats = computeDomainStats(targetDomain, globalStats.latestAttention?.score ?? null, now);
    const tricks = Array.isArray(targetDomain.tricks) ? targetDomain.tricks : [];
    const activeNode =
      targetDomain.nodes.find((n) => n.status === 'learning') ??
      targetDomain.nodes.find((n) => n.status === 'needs-review') ??
      targetDomain.nodes.find((n) => n.status === 'todo') ??
      targetDomain.nodes[0] ??
      null;
    const nodeTricks = activeNode
      ? sortTricksByPriority(tricks.filter((t) => t.nodeId === activeNode.id))
      : [];
    const unresolvedForActive = activeNode
      ? targetDomain.mistakes.filter((m) => !m.resolved && m.nodeId === activeNode.id).length
      : 0;

    let researchCue: ResearchCue = {
      shouldSearch: false,
      ...(activeNode ? { targetNodeId: activeNode.id, targetNodeTitle: activeNode.title } : {}),
      archetype: targetDomain.archetype,
    };
    if (activeNode) {
      if (activeNode.difficultyKind === 'core-hard' && nodeTricks.length === 0) {
        researchCue = {
          shouldSearch: true,
          reason: 'core-hard-no-trick',
          targetNodeId: activeNode.id,
          targetNodeTitle: activeNode.title,
          archetype: targetDomain.archetype,
        };
      } else if (unresolvedForActive >= 2) {
        researchCue = {
          shouldSearch: true,
          reason: 'repeated-mistakes',
          targetNodeId: activeNode.id,
          targetNodeTitle: activeNode.title,
          archetype: targetDomain.archetype,
        };
      }
    }

    const toSlimTrick = (t: TrickCard) => ({
      id: t.id,
      ...(t.nodeId ? { nodeId: t.nodeId } : {}),
      kind: t.kind,
      title: t.title,
      oneLiner: t.oneLiner,
      ...(t.boundary ? { boundary: t.boundary } : {}),
      ...(t.pinned ? { pinned: true } : {}),
      status: t.status ?? 'saved',
    });

    const activeNodeTricks = nodeTricks.slice(0, 6).map(toSlimTrick);
    const pinnedTricks = sortTricksByPriority(tricks.filter((t) => Boolean(t.pinned)))
      .slice(0, 4)
      .map(toSlimTrick);
    const biliDigest = activeNode ? readBiliCache(dataDir, activeNode.id) : null;
    if (
      activeNode &&
      researchCue.shouldSearch === true &&
      !biliDigest &&
      process.env.ENKYKLIOS_DISABLE_BILI_PREFETCH !== '1' &&
      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK !== '1'
    ) {
      prefetchBiliForNode(dataDir, {
        domainName: targetDomain.name,
        archetype: targetDomain.archetype,
        nodeId: activeNode.id,
        nodeTitle: activeNode.title,
      });
    }

    const problemCoverage = computeProblemCoverage(targetDomain, activeNode?.id);
    const practiceCue = computePracticeCue(targetDomain, activeNode, problemCoverage);
    const warmupSuggestions = computeWarmupSuggestions(
      targetDomain,
      activeNode,
      now.toISOString()
    );
    if (warmupSuggestions.length > 0) {
      context.warmupSuggestions = warmupSuggestions;
      context.warmupHint =
        '无债感顺手热身：仅在开场自然轻提 1 句邀请（最多 1–2 题，绝不提逾期/欠账总数）；用户不想做则尊重跳过。';
    }
    const bookkeepingHint = computeBookkeepingHint(targetDomain);
    if (bookkeepingHint) {
      context.bookkeepingHint = bookkeepingHint;
    }

    if (boardStatus.state === 'empty' || boardStatus.state === 'stale') {
      actionCues.push('大黑板为空或已过时，开讲时调用 open_enkyklios(boardUpdate=...) 同步。');
    }
    if (practiceCue.shouldPractice) {
      actionCues.push('本节概念已讲但题库未练，立刻切入做题验证，不再空讲。');
    }
    if (researchCue.shouldSearch) {
      actionCues.push(
        biliDigest
          ? '已缓存 biliDigest，优先提炼口诀以 kind="trick" 上板。'
          : '当前难点无口诀，用 Enkyklios B 站 CLI 或 search_web 查名师口诀验算边界后上板。'
      );
    }

    const sanitizedBoard = stripBoardDataUrls(targetDomain.teachingBoard);
    const modelBoard = sanitizedBoard
      ? {
          ...sanitizedBoard,
          ...(sanitizedBoard.activeProblem
            ? {
                activeProblem: {
                  ...(sanitizedBoard.activeProblem.problemId
                    ? { problemId: sanitizedBoard.activeProblem.problemId }
                    : {}),
                  title: sanitizedBoard.activeProblem.title,
                  stem:
                    stripSpoilerFromPrompt(sanitizedBoard.activeProblem.stem) ||
                    sanitizedBoard.activeProblem.title,
                  ...(Array.isArray(sanitizedBoard.activeProblem.constants)
                    ? { constants: sanitizedBoard.activeProblem.constants }
                    : {}),
                  ...(sanitizedBoard.activeProblem.currentStep
                    ? { currentStep: sanitizedBoard.activeProblem.currentStep }
                    : {}),
                  updatedAt: sanitizedBoard.activeProblem.updatedAt,
                },
              }
            : {}),
        }
      : null;
    const conceptNameById = new Map(
      (targetDomain.conceptMap?.coreConcepts ?? []).map((c) => [c.id, c.name])
    );
    const parentConcept = activeNode?.parentConceptId
      ? (conceptNameById.get(activeNode.parentConceptId) ?? null)
      : null;

    const activeObj: Record<string, unknown> = {
      id: targetDomain.id,
      name: targetDomain.name,
      icon: targetDomain.icon,
      goal: targetDomain.goal,
      archetype: targetDomain.archetype,
      secondaryArchetypes: targetDomain.secondaryArchetypes ?? [],
      strategyOverride: targetDomain.strategyOverride ?? null,
      conceptMap: targetDomain.conceptMap
        ? {
            oneLiner: targetDomain.conceptMap.oneLiner,
            coreConcepts: targetDomain.conceptMap.coreConcepts,
            updatedAt: targetDomain.conceptMap.updatedAt,
          }
        : null,
      parentConcept,
      researchCue,
      problemCoverage,
      practiceCue,
      biliDigest: biliDigest ?? null,
      activeNodeTricks,
      pinnedTricks,
      tricksCount: tricks.length,
      stats: {
        masteryPercent: stats.masteryPercent,
        masteredCount: stats.masteredCount,
        totalNodes: stats.totalNodes,
        dueReviewCount: stats.dueReviewNodes.length,
        unresolvedMistakesCount: stats.unresolvedMistakesCount,
        recommendedTasks: stats.recommendedTasks,
      },
      firstPrinciples: targetDomain.firstPrinciples,
      drills: targetDomain.drills.map((d) => ({
        id: d.id,
        nodeId: d.nodeId,
        title: d.title,
        targetSkill: d.targetSkill,
        setsOrDuration: d.setsOrDuration,
        logCount: d.logs.length,
      })),
      unresolvedMistakes: targetDomain.mistakes
        .filter((m) => !m.resolved)
        .slice(0, 8)
        .map((m) => ({
          id: m.id,
          nodeId: m.nodeId,
          errorReason: m.errorReason,
          questionSnapshot: m.questionSnapshot,
          reviewedCount: m.reviewedCount,
        })),
      recentSessions: targetDomain.sessions.slice(-3).map((s) => ({
        date: s.date,
        durationMinutes: s.durationMinutes,
        takeaways: s.takeaways,
        stuckPoints: s.stuckPoints,
        nextRecommendation: s.nextRecommendation,
      })),
      teachingBoard: modelBoard,
    };

    if (options?.includeBarrierMap !== false) {
      activeObj.barrierMap = targetDomain.barrierMap;
    }
    if (options?.includeRoadmap !== false) {
      activeObj.roadmap = [...targetDomain.nodes]
        .sort((a, b) => a.phase - b.phase)
        .map((n) => ({
          id: n.id,
          phase: n.phase,
          title: n.title,
          stageKind: n.stageKind,
          difficultyKind: n.difficultyKind,
          status: n.status,
          masteryLevel: n.masteryLevel,
          dueForReview: isNodeDueForReview(n, now),
          dependsOn: n.dependsOn,
          notes: n.notes,
          ...(n.tier ? { tier: n.tier } : {}),
          ...(n.parentConceptId ? { parentConceptId: n.parentConceptId } : {}),
          ...(n.parentConceptId && conceptNameById.has(n.parentConceptId)
            ? { parentConcept: conceptNameById.get(n.parentConceptId) }
            : {}),
        }));
    }
    if (options?.includeQuizMeta !== false) {
      // STRICT SPOILER-FREE: never expose answer or explanation
      activeObj.quizzes = targetDomain.quizzes.map((q) => ({
        id: q.id,
        type: q.type,
        nodeId: q.nodeId,
        question: q.question,
        options: q.options,
        attemptCount: q.userAttempts.length,
        lastCorrect: q.userAttempts.length
          ? q.userAttempts[q.userAttempts.length - 1].isCorrect
          : undefined,
      }));
    }

    context.activeDomain = activeObj;
  }

  if (actionCues.length > 0) {
    context.actionCue = actionCues.join(' ');
  }

  return context;
}
