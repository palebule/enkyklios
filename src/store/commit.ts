import type {
  AppStore,
  AttentionSample,
  AttentionTrigger,
  BoardNote,
  BoardVisual,
  DifficultyKind,
  LearnerProfile,
  NodeStatus,
  NodeTier,
  ProblemMapItem,
  ProblemStatus,
  ProfileProposal,
  ResumeSnapshot,
  StageKind,
  StudySession,
  TeachingBoard,
  TrickCard,
} from '../types.ts';
import { evaluateAttention } from '../analytics.ts';
import {
  MAX_BOARD_NOTES,
  MAX_BOARD_VISUALS,
  archiveBoardIntoHistory,
  isBoardNonEmpty,
} from './board.ts';
import {
  type BoardUpdateInput,
  ensureMainlineNodeFromBoard,
  parseBoardUpdateInput,
  syncActiveProblemToProblemMap,
} from './bookkeeping.ts';
import {
  findFuzzyNodeByTitle,
  genId,
  normalizeNodeTier,
  normalizeTrickKind,
  normalizeVideoRef,
  todayKey,
  trickDedupKey,
} from './helpers.ts';
import { ensureNodeInDomain } from './learning-ops.ts';
import { PROBLEM_STATUSES } from './problem-map.ts';
import { onSolvedOrMastered, onWrongOrNeedsReview } from './warmup.ts';

export interface CommitLearningUpdateArgs {
  domainId?: string;
  nodeUpdates?: Array<{
    nodeId?: string;
    title?: string;
    phase?: number;
    stageKind?: StageKind;
    tier?: NodeTier;
    parentConceptId?: string;
    difficultyKind?: DifficultyKind;
    autoCreateIfMissing?: boolean;
    masteryLevel?: number;
    status?: NodeStatus;
    notes?: string;
  }>;
  session?: {
    durationMinutes?: number;
    nodeIds?: string[];
    takeaways?: string[];
    stuckPoints?: string[];
    nextRecommendation?: string;
  };
  attentionSample?: {
    score: number;
    trigger?: AttentionTrigger;
    nodeId?: string;
    elapsedMinutes?: number;
    difficultyKind?: DifficultyKind;
    note?: string;
  };
  resumeSnapshot?: {
    nodeId?: string;
    stuckAt: string;
    nextStep: string;
  };
  clearResumeSnapshot?: boolean;
  profileProposal?: {
    field?: string;
    suggestedValue?: unknown;
    reason: string;
    evidence: string;
  };
  boardUpdate?: BoardUpdateInput | unknown;
  trickAdditions?: Array<Partial<TrickCard>>;
  problemUpdates?: Array<{
    id: string;
    title?: string;
    status?: ProblemStatus;
    isCorrect?: boolean;
    errorReason?: string;
    incrementAttempts?: boolean;
  }>;
  initialOnboarding?: Partial<LearnerProfile>;
}

export function commitLearningUpdateInStore(store: AppStore, args: CommitLearningUpdateArgs) {
  const now = new Date();
  const nowIso = now.toISOString();
  const targetDomain =
    store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId)) ??
    store.domains[0] ??
    null;

  const summary: Record<string, unknown> = {
    updatedNodes: 0,
    sessionRecorded: false,
    attentionLogged: false,
    snapshotUpdated: false,
    proposalCreated: false,
    boardUpdated: false,
    tricksAdded: 0,
    updatedProblems: 0,
    onboardingApplied: false,
    warnings: [] as string[],
  };
  const warnings = summary.warnings as string[];

  // Proposal gate: initialOnboarding is ONLY permitted when onboarded === false
  if (args.initialOnboarding) {
    if (!store.profile.onboarded) {
      const patch = args.initialOnboarding;
      if (Array.isArray(patch.preferredStyles)) store.profile.preferredStyles = patch.preferredStyles;
      if (patch.explanationDepth) store.profile.explanationDepth = patch.explanationDepth;
      if (typeof patch.dailyMinutes === 'number') {
        store.profile.dailyMinutes = Math.max(10, Math.min(360, Math.round(patch.dailyMinutes)));
      }
      if (patch.socraticIntensity) store.profile.socraticIntensity = patch.socraticIntensity;
      if (patch.activeTemplate) store.profile.activeTemplate = patch.activeTemplate;
      if (patch.knowledgeTypeWeights) {
        store.profile.knowledgeTypeWeights = {
          ...store.profile.knowledgeTypeWeights,
          ...patch.knowledgeTypeWeights,
        };
      }
      if (patch.focusProfile) {
        store.profile.focusProfile = { ...store.profile.focusProfile, ...patch.focusProfile };
      }
      store.profile.onboarded = true;
      summary.onboardingApplied = true;
    } else {
      summary.onboardingRejected = true;
      warnings.push('已拒绝静默修改核心画像：用户已完成建档，请改用 profileProposal 提交待确认建议。');
    }
  }

  if (targetDomain && Array.isArray(args.nodeUpdates)) {
    let count = 0;
    let createdCount = 0;
    const matchedNodes: Array<{
      requestedId?: string;
      requestedTitle?: string;
      resolvedId: string;
      matchedBy: 'id' | 'title' | 'created';
    }> = [];
    let activatedNodeId: string | undefined;
    for (const u of args.nodeUpdates) {
      const trimmedId = String(u.nodeId ?? '').trim();
      let node = trimmedId ? targetDomain.nodes.find((n) => n.id === trimmedId) ?? null : null;
      let matchedBy: 'id' | 'title' | 'created' = 'id';

      if (!node) {
        const fuzzyQuery = u.title?.trim() || trimmedId;
        if (fuzzyQuery) {
          node = findFuzzyNodeByTitle(targetDomain.nodes, fuzzyQuery);
          if (node) {
            matchedBy = 'title';
            warnings.push(
              u.title?.trim()
                ? `节点 ID "${trimmedId || '(空)'}" 未命中，已通过标题 "${u.title}" 模糊关联到 "${node.title}"（${node.id}）。`
                : `节点 ID "${trimmedId}" 未命中，已按标题兜底模糊关联到 "${node.title}"（${node.id}）。`
            );
          }
        }
      }

      if (!node && u.autoCreateIfMissing && (u.title?.trim() || trimmedId)) {
        const ensured = ensureNodeInDomain(targetDomain, u, nowIso, { activate: true });
        node = ensured.node;
        matchedBy = ensured.matchedBy;
        if (ensured.created) {
          createdCount += 1;
          if (node.status === 'learning') activatedNodeId = node.id;
          warnings.push(
            `已自动创建新节点 "${node.title}"（${node.id}）${node.status === 'learning' ? '并切换为当前活跃节点' : ''}。`
          );
        }
      }

      if (!node) {
        warnings.push(
          `未找到节点 "${trimmedId || u.title || '(空)'}"（可传 title 模糊匹配，或设 autoCreateIfMissing=true 自动创建）。`
        );
        continue;
      }

      if (matchedBy !== 'created') {
        if (u.status) node.status = u.status;
        if (typeof u.notes === 'string') node.notes = u.notes;
        const normTier = normalizeNodeTier(u.tier);
        if (normTier) node.tier = normTier;
        if (typeof u.parentConceptId === 'string' && u.parentConceptId.trim()) {
          node.parentConceptId = u.parentConceptId.trim();
        }
      }

      if (typeof u.masteryLevel === 'number') {
        node.masteryLevel = Math.max(0, Math.min(5, Math.round(u.masteryLevel)));
        if (!u.status && node.masteryLevel >= 4) {
          node.status = 'mastered';
        }
      }
      const nodeNeedsReview =
        u.status === 'needs-review' ||
        (typeof u.masteryLevel === 'number' &&
          u.status !== 'mastered' &&
          node.masteryLevel >= 1 &&
          node.masteryLevel <= 2);
      const nodeMastered =
        u.status === 'mastered' ||
        (typeof u.masteryLevel === 'number' &&
          u.status !== 'needs-review' &&
          node.masteryLevel >= 3);
      if (nodeNeedsReview) {
        const rev = onWrongOrNeedsReview(nowIso);
        node.reviewIntervalDays = rev.reviewIntervalDays;
        node.nextReviewAt = rev.nextReviewAt;
        node.lastReviewedAt = rev.lastReviewedAt;
      } else if (nodeMastered) {
        const rev = onSolvedOrMastered(node, nowIso);
        node.reviewIntervalDays = rev.reviewIntervalDays;
        node.nextReviewAt = rev.nextReviewAt;
        node.lastReviewedAt = rev.lastReviewedAt;
      }
      node.updatedAt = nowIso;
      matchedNodes.push({
        ...(trimmedId ? { requestedId: trimmedId } : {}),
        ...(u.title?.trim() ? { requestedTitle: u.title.trim() } : {}),
        resolvedId: node.id,
        matchedBy,
      });
      count++;
    }
    summary.updatedNodes = count;
    if (createdCount > 0) summary.createdNodes = createdCount;
    if (matchedNodes.length > 0) summary.matchedNodes = matchedNodes;
    if (activatedNodeId) summary.activeNodeId = activatedNodeId;
    if (count > 0) targetDomain.updatedAt = nowIso;
  }

  if (targetDomain && args.session) {
    const s: StudySession = {
      id: genId('ses'),
      date: todayKey(now),
      timestamp: nowIso,
      durationMinutes: Math.max(1, Math.min(480, Math.round(args.session.durationMinutes ?? 20))),
      domainId: targetDomain.id,
      nodeIds: args.session.nodeIds ?? [],
      takeaways: (args.session.takeaways ?? []).filter(Boolean),
      stuckPoints: (args.session.stuckPoints ?? []).filter(Boolean),
      nextRecommendation: args.session.nextRecommendation ?? '',
      source: 'ai',
    };
    targetDomain.sessions.push(s);
    targetDomain.updatedAt = nowIso;
    summary.sessionRecorded = true;
    summary.sessionId = s.id;
  }

  if (args.attentionSample) {
    const score = Math.max(1, Math.min(10, Math.round(args.attentionSample.score)));
    const advice = evaluateAttention(score);
    const sample: AttentionSample = {
      id: genId('att'),
      timestamp: nowIso,
      hourOfDay: now.getHours(),
      dayOfWeek: now.getDay(),
      score,
      trigger: args.attentionSample.trigger ?? 'scheduled',
      domainId: targetDomain?.id,
      nodeId: args.attentionSample.nodeId,
      elapsedMinutes: args.attentionSample.elapsedMinutes,
      difficultyKind: args.attentionSample.difficultyKind,
      actionTaken: advice.restAction,
      note: args.attentionSample.note,
    };
    store.attentionSamples.push(sample);
    summary.attentionLogged = true;
    summary.attentionAdvice = advice;
  }

  if (args.clearResumeSnapshot) {
    delete store.resumeSnapshot;
    summary.snapshotUpdated = true;
  } else if (args.resumeSnapshot && targetDomain) {
    const snap: ResumeSnapshot = {
      domainId: targetDomain.id,
      nodeId: args.resumeSnapshot.nodeId,
      stuckAt: args.resumeSnapshot.stuckAt.trim(),
      nextStep: args.resumeSnapshot.nextStep.trim(),
      savedAt: nowIso,
    };
    store.resumeSnapshot = snap;
    summary.snapshotUpdated = true;
  }

  if (args.profileProposal) {
    const prop: ProfileProposal = {
      id: genId('prop'),
      createdAt: nowIso,
      field: args.profileProposal.field,
      suggestedValue: args.profileProposal.suggestedValue,
      reason: args.profileProposal.reason,
      evidence: args.profileProposal.evidence,
      status: 'pending',
    };
    store.profile.profileProposals.push(prop);
    summary.proposalCreated = true;
    summary.proposalId = prop.id;
  }

  if (targetDomain && args.boardUpdate !== undefined && args.boardUpdate !== null) {
    const parsedBoard = parseBoardUpdateInput(args.boardUpdate);
    if (parsedBoard.warnings.length > 0) {
      warnings.push(...parsedBoard.warnings);
    }
    const bu = parsedBoard.value;
    if (bu) {
      if (
        (Array.isArray(bu.notes) || bu.clearNotes) &&
        isBoardNonEmpty(targetDomain.teachingBoard)
      ) {
        archiveBoardIntoHistory(targetDomain, nowIso);
      }
      const board: TeachingBoard = targetDomain.teachingBoard
        ? {
            ...targetDomain.teachingBoard,
            notes: Array.isArray(targetDomain.teachingBoard.notes)
              ? [...targetDomain.teachingBoard.notes]
              : [],
            visuals: [...targetDomain.teachingBoard.visuals],
          }
        : { notes: [], visuals: [], updatedAt: nowIso };

      if (typeof bu.mainlineGoal === 'string') {
        board.mainlineGoal = bu.mainlineGoal.trim();
      }
      if (typeof bu.mainlineNodeId === 'string') {
        board.mainlineNodeId = bu.mainlineNodeId.trim();
      }
      if (bu.clearNotes) {
        board.notes = [];
      } else if (Array.isArray(bu.notes)) {
        board.notes = bu.notes
          .filter((n) => n && typeof n.content === 'string' && n.content.trim())
          .slice(-MAX_BOARD_NOTES)
          .map((n): BoardNote => {
            const videoRef = normalizeVideoRef(n.videoRef);
            return {
              id: genId('note'),
              ...(n.title ? { title: String(n.title).trim() } : {}),
              content: String(n.content).trim(),
              kind: n.kind ?? 'concept',
              ...(videoRef ? { videoRef } : {}),
              createdAt: nowIso,
            };
          });
      } else if (bu.addNote && bu.addNote.content && bu.addNote.content.trim()) {
        const videoRef = normalizeVideoRef(bu.addNote.videoRef);
        const nextNote: BoardNote = {
          id: genId('note'),
          ...(bu.addNote.title ? { title: String(bu.addNote.title).trim() } : {}),
          content: String(bu.addNote.content).trim(),
          kind: bu.addNote.kind ?? 'concept',
          ...(videoRef ? { videoRef } : {}),
          createdAt: nowIso,
        };
        board.notes = [...(board.notes ?? []), nextNote].slice(-MAX_BOARD_NOTES);
      }
      if (bu.clearProblem) {
        delete board.activeProblem;
      } else if (bu.activeProblem && bu.activeProblem.stem) {
        board.activeProblem = {
          ...(bu.activeProblem.problemId ? { problemId: bu.activeProblem.problemId } : {}),
          title: bu.activeProblem.title || '当前例题',
          stem: bu.activeProblem.stem,
          ...(Array.isArray(bu.activeProblem.constants)
            ? { constants: bu.activeProblem.constants.map(String) }
            : {}),
          ...(bu.activeProblem.currentStep ? { currentStep: bu.activeProblem.currentStep } : {}),
          updatedAt: nowIso,
        };
      }
      if (bu.clearVisuals) {
        board.visuals = [];
      } else if (bu.addVisual && bu.addVisual.imagePath) {
        const newVisual: BoardVisual = {
          id: bu.addVisual.id || genId('vis'),
          title: bu.addVisual.title || '随堂图示',
          imagePath: bu.addVisual.imagePath,
          ...(bu.addVisual.caption ? { caption: bu.addVisual.caption } : {}),
          createdAt: nowIso,
        };
        const deduped = board.visuals.filter((v) => v.imagePath !== newVisual.imagePath);
        deduped.push(newVisual);
        board.visuals = deduped.slice(-MAX_BOARD_VISUALS);
      }
      board.updatedAt = nowIso;
      targetDomain.teachingBoard = board;
      targetDomain.updatedAt = nowIso;
      ensureMainlineNodeFromBoard(targetDomain, board.mainlineGoal, nowIso);
      if (!bu.clearProblem && bu.activeProblem && board.activeProblem) {
        const syncedProblem = syncActiveProblemToProblemMap(
          targetDomain,
          board.activeProblem,
          nowIso
        );
        if (syncedProblem && !board.activeProblem.problemId) {
          board.activeProblem.problemId = syncedProblem.problem.id;
        }
      }
      summary.boardUpdated = true;
    }
  }

  if (targetDomain && Array.isArray(args.trickAdditions) && args.trickAdditions.length > 0) {
    const existing = Array.isArray(targetDomain.tricks) ? [...targetDomain.tricks] : [];
    const seenKeys = new Set(existing.map((t) => trickDedupKey(t.title, t.oneLiner)));
    let added = 0;
    for (const raw of args.trickAdditions) {
      if (!raw || typeof raw !== 'object') continue;
      const title = typeof raw.title === 'string' ? raw.title.trim() : '';
      const oneLiner = typeof raw.oneLiner === 'string' ? raw.oneLiner.trim() : '';
      if (!title || !oneLiner) continue;
      const key = trickDedupKey(title, oneLiner);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const videoRef = normalizeVideoRef(raw.videoRef);
      const card: TrickCard = {
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : genId('trick'),
        ...(typeof raw.nodeId === 'string' && raw.nodeId.trim()
          ? { nodeId: raw.nodeId.trim() }
          : {}),
        kind: normalizeTrickKind(raw.kind),
        title,
        oneLiner,
        ...(typeof raw.detail === 'string' && raw.detail.trim()
          ? { detail: raw.detail.trim() }
          : {}),
        ...(typeof raw.boundary === 'string' && raw.boundary.trim()
          ? { boundary: raw.boundary.trim() }
          : {}),
        ...(typeof raw.source === 'string' && raw.source.trim()
          ? { source: raw.source.trim() }
          : {}),
        ...(typeof raw.pinned === 'boolean' ? { pinned: raw.pinned } : {}),
        ...(videoRef ? { videoRef } : {}),
        status: 'saved',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      existing.push(card);
      added += 1;
    }
    if (added > 0) {
      targetDomain.tricks = existing;
      targetDomain.updatedAt = nowIso;
    }
    summary.tricksAdded = added;
  }

  if (targetDomain && Array.isArray(args.problemUpdates) && args.problemUpdates.length > 0) {
    const items = Array.isArray(targetDomain.problemMap) ? [...targetDomain.problemMap] : [];
    let updatedProblems = 0;
    for (const pu of args.problemUpdates) {
      if (!pu || typeof pu !== 'object') continue;
      const targetId = String(pu.id ?? '').trim();
      const fallbackTitle = typeof pu.title === 'string' ? pu.title.trim().toLowerCase() : '';
      let idx = targetId ? items.findIndex((p) => p.id === targetId) : -1;
      if (idx === -1 && fallbackTitle) {
        idx = items.findIndex((p) => p.title.trim().toLowerCase() === fallbackTitle);
      }
      if (idx === -1) {
        warnings.push(
          `未找到题库条目 "${targetId || pu.title || '(空)'}"，请先确认 problemCoverage 或通过 save_learning_plan(kind="problem_map") 录入。`
        );
        continue;
      }
      const prev = items[idx];
      const trimmedErr = typeof pu.errorReason === 'string' ? pu.errorReason.trim() : undefined;
      const nextStatus: ProblemStatus =
        typeof pu.isCorrect === 'boolean'
          ? pu.isCorrect
            ? 'solved'
            : 'needs_review'
          : pu.status && PROBLEM_STATUSES.has(pu.status)
            ? pu.status
            : trimmedErr
              ? 'needs_review'
              : prev.status;
      const shouldIncrement =
        pu.incrementAttempts === true ||
        (pu.incrementAttempts !== false &&
          (typeof pu.isCorrect === 'boolean' ||
            nextStatus === 'solved' ||
            nextStatus === 'needs_review'));
      const nextItem: ProblemMapItem = {
        ...prev,
        status: nextStatus,
        attempts: Math.max(0, prev.attempts + (shouldIncrement ? 1 : 0)),
        updatedAt: nowIso,
      };
      if (typeof pu.errorReason === 'string') {
        if (trimmedErr) {
          nextItem.lastErrorReason = trimmedErr;
        } else {
          delete nextItem.lastErrorReason;
        }
      } else if (nextStatus === 'solved') {
        delete nextItem.lastErrorReason;
      }
      if (nextStatus === 'solved') {
        const schedule = onSolvedOrMastered(prev, nowIso);
        nextItem.reviewIntervalDays = schedule.reviewIntervalDays;
        nextItem.nextReviewAt = schedule.nextReviewAt;
        nextItem.lastReviewedAt = schedule.lastReviewedAt;
      } else if (nextStatus === 'needs_review') {
        const schedule = onWrongOrNeedsReview(nowIso);
        nextItem.reviewIntervalDays = schedule.reviewIntervalDays;
        nextItem.nextReviewAt = schedule.nextReviewAt;
        nextItem.lastReviewedAt = schedule.lastReviewedAt;
      }
      items[idx] = nextItem;
      updatedProblems += 1;
    }
    if (updatedProblems > 0) {
      targetDomain.problemMap = items;
      targetDomain.updatedAt = nowIso;
    }
    summary.updatedProblems = updatedProblems;
  }

  return summary;
}
