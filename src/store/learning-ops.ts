import crypto from 'node:crypto';
import type {
  AppStore,
  AttentionSample,
  AttentionTrigger,
  BarrierMap,
  BoardProblem,
  DifficultyKind,
  ErrorReason,
  FirstPrinciple,
  LearnerProfile,
  LearningDomain,
  MistakeRecord,
  NodeStatus,
  NodeTier,
  PracticeDrill,
  ProblemMapItem,
  ProblemStatus,
  QuizQuestion,
  RoadmapNode,
  StageKind,
  StudySession,
  TeachingBoard,
  TrickCard,
} from '../types.ts';
import { applyProfileFieldUpdate, evaluateAttention } from '../analytics.ts';
import { stripSpoilerFromPrompt } from './bookkeeping.ts';
import {
  findFuzzyNodeByTitle,
  genId,
  normalizeConceptMap,
  normalizeMcqChoice,
  normalizeNodeTier,
  normalizeTrickKind,
  normalizeVideoRef,
  todayKey,
  trickDedupKey,
} from './helpers.ts';
import {
  PROBLEM_STATUSES,
  normalizeProblemSource,
  normalizeProblemStatus,
  problemDedupKey,
  problemSourceLabel,
} from './problem-map.ts';
import {
  type SnoozeTargetInput,
  computeWarmupSuggestions,
  onSolvedOrMastered,
  onWrongOrNeedsReview,
  snoozeDomainWarmupItems,
} from './warmup.ts';

export interface SwitchOrCreateDomainArgs {
  action: 'switch' | 'create' | 'archive' | 'activate';
  domainId?: string;
  name?: string;
  icon?: string;
  goal?: string;
  archetype?: LearningDomain['archetype'];
  secondaryArchetypes?: LearningDomain['archetype'][];
}

export interface UpdateNodeArgs {
  domainId?: string;
  nodeId: string;
  status?: NodeStatus;
  masteryLevel?: number;
  notes?: string;
}

export interface SubmitQuizAnswerArgs {
  domainId?: string;
  quizId: string;
  userAnswer: string;
  selfScore?: number;
  errorReason?: ErrorReason;
  note?: string;
}

export interface LogDrillArgs {
  domainId?: string;
  drillId: string;
  completed: boolean;
  feltScore: number;
  rubricChecked?: boolean[];
  note?: string;
}

export interface ResolveMistakeArgs {
  domainId?: string;
  mistakeId: string;
  resolved?: boolean;
  note?: string;
  errorReason?: ErrorReason;
}

export interface RecordSessionArgs {
  domainId?: string;
  durationMinutes: number;
  nodeIds?: string[];
  takeaways?: string[];
  stuckPoints?: string[];
  nextRecommendation?: string;
  source?: 'ai' | 'ui';
}

export interface LogAttentionArgs {
  score: number;
  trigger?: AttentionTrigger;
  domainId?: string;
  nodeId?: string;
  elapsedMinutes?: number;
  difficultyKind?: DifficultyKind;
  note?: string;
  resumeSnapshot?: {
    stuckAt: string;
    nextStep: string;
    nodeId?: string;
  };
  clearResumeSnapshot?: boolean;
}

export interface SaveLearningPlanArgs {
  kind: 'domain' | 'decomposition' | 'quiz' | 'drill' | 'trick' | 'problem_map' | 'concept_map';
  domainId?: string;
  items?: Array<Record<string, unknown>>;
  payload?: Record<string, unknown>;
}

export interface EnsureNodeArgs {
  domainId?: string;
  nodeId?: string;
  title: string;
  phase?: number;
  stageKind?: StageKind;
  difficultyKind?: DifficultyKind;
  status?: NodeStatus;
  notes?: string;
}

export interface UpdateProblemStatusArgs {
  domainId?: string;
  problemId: string;
  status: ProblemStatus;
  errorReason?: string;
}

export interface SnoozeWarmupArgs {
  domainId?: string;
  targets?: SnoozeTargetInput[];
  snoozeDays?: number;
  now?: Date;
}

export interface DeleteEntityArgs {
  entityType: 'domain' | 'quiz' | 'drill' | 'mistake' | 'session' | 'attentionSample';
  id: string;
  domainId?: string;
}

export function touchDailyHeartbeatInStore(
  store: AppStore,
  domainId: string,
  nodeId?: string,
  takeaway?: string,
  now = new Date()
): void {
  const domain = store.domains.find((d) => d.id === domainId);
  if (!domain) return;
  const today = todayKey(now);
  let hb = domain.sessions.find((s) => s.date === today && s.source === 'heartbeat');
  if (!hb) {
    hb = {
      id: genId('hb'),
      date: today,
      timestamp: now.toISOString(),
      durationMinutes: 5,
      domainId,
      nodeIds: nodeId ? [nodeId] : [],
      takeaways: takeaway ? [takeaway] : [],
      stuckPoints: [],
      nextRecommendation: '',
      source: 'heartbeat',
    };
    domain.sessions.push(hb);
  } else {
    hb.timestamp = now.toISOString();
    hb.durationMinutes = Math.min(240, hb.durationMinutes + 2);
    if (nodeId && !hb.nodeIds.includes(nodeId)) hb.nodeIds.push(nodeId);
    if (takeaway && !hb.takeaways.includes(takeaway) && hb.takeaways.length < 12) {
      hb.takeaways.push(takeaway);
    }
  }
  domain.updatedAt = now.toISOString();
}

export function switchOrCreateDomainInStore(store: AppStore, args: SwitchOrCreateDomainArgs) {
  const nowIso = new Date().toISOString();
  if (args.action === 'create') {
    const name = (args.name ?? '').trim();
    if (!name) throw new Error('创建领域时 name 不能为空');
    const id = `domain-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    const newDomain: LearningDomain = {
      id,
      name,
      icon: args.icon?.trim() || '🧭',
      goal: args.goal?.trim() || `系统掌握「${name}」底层逻辑并完成核心练习`,
      status: 'active',
      archetype: args.archetype ?? 'conceptual-system',
      secondaryArchetypes: args.secondaryArchetypes,
      createdAt: nowIso,
      updatedAt: nowIso,
      barrierMap: {
        plainOrigin: '',
        fakeDifficulty: [],
        realDifficulty: [],
        jargonTranslator: [],
        hiddenBridges: [],
      },
      firstPrinciples: [],
      nodes: [],
      drills: [],
      quizzes: [],
      mistakes: [],
      sessions: [],
    };
    store.domains.push(newDomain);
    store.activeDomainId = id;
    return { domain: newDomain, activeDomainId: id };
  }

  const target = store.domains.find((d) => d.id === args.domainId);
  if (!target) throw new Error(`找不到领域: ${args.domainId}`);

  if (args.action === 'switch') {
    store.activeDomainId = target.id;
  } else if (args.action === 'archive') {
    target.status = 'paused';
    target.updatedAt = nowIso;
  } else if (args.action === 'activate') {
    target.status = 'active';
    target.updatedAt = nowIso;
    store.activeDomainId = target.id;
  }
  return { domain: target, activeDomainId: store.activeDomainId };
}

export function saveProfileInStore(store: AppStore, patch: Partial<LearnerProfile>) {
  const p = store.profile;
  if (typeof patch.onboarded === 'boolean') p.onboarded = patch.onboarded;
  if (Array.isArray(patch.preferredStyles)) p.preferredStyles = patch.preferredStyles;
  if (patch.explanationDepth) p.explanationDepth = patch.explanationDepth;
  if (typeof patch.dailyMinutes === 'number') {
    p.dailyMinutes = Math.max(10, Math.min(360, Math.round(patch.dailyMinutes)));
  }
  if (patch.socraticIntensity) p.socraticIntensity = patch.socraticIntensity;
  if (patch.activeTemplate) p.activeTemplate = patch.activeTemplate;
  if (patch.knowledgeTypeWeights) {
    p.knowledgeTypeWeights = {
      conceptual: Math.max(0, Math.min(100, Math.round(patch.knowledgeTypeWeights.conceptual))),
      procedural: Math.max(0, Math.min(100, Math.round(patch.knowledgeTypeWeights.procedural))),
      factual: Math.max(0, Math.min(100, Math.round(patch.knowledgeTypeWeights.factual))),
      creative: Math.max(0, Math.min(100, Math.round(patch.knowledgeTypeWeights.creative))),
    };
  }
  if (typeof patch.sprintMode === 'boolean') p.sprintMode = patch.sprintMode;
  if (patch.focusProfile) {
    const nextTimeMode = patch.focusProfile.timeMode ?? p.focusProfile.timeMode;
    p.focusProfile = {
      focusBlockMinutes: Math.max(
        10,
        Math.min(
          90,
          Math.round(patch.focusProfile.focusBlockMinutes ?? p.focusProfile.focusBlockMinutes)
        )
      ),
      peakEnergyPeriod: patch.focusProfile.peakEnergyPeriod ?? p.focusProfile.peakEnergyPeriod,
      lowScoreThreshold: Math.max(
        2,
        Math.min(
          7,
          Math.round(patch.focusProfile.lowScoreThreshold ?? p.focusProfile.lowScoreThreshold)
        )
      ),
      checkInIntervalMinutes: Math.max(
        10,
        Math.min(
          60,
          Math.round(
            patch.focusProfile.checkInIntervalMinutes ?? p.focusProfile.checkInIntervalMinutes
          )
        )
      ),
      ...(nextTimeMode ? { timeMode: nextTimeMode } : {}),
    };
  }
  return { profile: structuredClone(p) };
}

export function decideProposalInStore(
  store: AppStore,
  proposalId: string,
  decision: 'accept' | 'dismiss'
) {
  const prop = store.profile.profileProposals.find((p) => p.id === proposalId);
  if (!prop) throw new Error(`找不到画像建议: ${proposalId}`);
  if (prop.status !== 'pending') {
    return { proposal: prop, applied: false, message: '该建议已处理过' };
  }
  let applied = false;
  if (decision === 'accept') {
    prop.status = 'accepted';
    applied = applyProfileFieldUpdate(store.profile, prop.field, prop.suggestedValue);
  } else {
    prop.status = 'dismissed';
  }
  return {
    proposal: structuredClone(prop),
    applied,
    profile: structuredClone(store.profile),
  };
}

export function updateNodeInStore(store: AppStore, args: UpdateNodeArgs) {
  const now = new Date();
  const nowIso = now.toISOString();
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const node = domain.nodes.find((n) => n.id === args.nodeId);
  if (!node) throw new Error(`找不到节点: ${args.nodeId}`);

  if (typeof args.masteryLevel === 'number') {
    node.masteryLevel = Math.max(0, Math.min(5, Math.round(args.masteryLevel)));
    if (!args.status) {
      if (node.masteryLevel >= 4) node.status = 'mastered';
      else if (node.masteryLevel >= 1) node.status = 'learning';
      else node.status = 'todo';
    }
  }
  if (args.status) node.status = args.status;
  if (typeof args.notes === 'string') node.notes = args.notes;

  const isWrongOrNeedsReview =
    args.status === 'needs-review' ||
    (typeof args.masteryLevel === 'number' &&
      !args.status &&
      node.masteryLevel >= 1 &&
      node.masteryLevel <= 2) ||
    (typeof args.masteryLevel === 'number' &&
      args.status === 'learning' &&
      node.masteryLevel <= 2);
  const isSolvedOrMastered =
    args.status === 'mastered' ||
    (typeof args.masteryLevel === 'number' &&
      args.status !== 'needs-review' &&
      node.masteryLevel >= 3);

  if (isWrongOrNeedsReview) {
    const rev = onWrongOrNeedsReview(nowIso);
    node.reviewIntervalDays = rev.reviewIntervalDays;
    node.nextReviewAt = rev.nextReviewAt;
    node.lastReviewedAt = rev.lastReviewedAt;
  } else if (isSolvedOrMastered) {
    const rev = onSolvedOrMastered(node, nowIso);
    node.reviewIntervalDays = rev.reviewIntervalDays;
    node.nextReviewAt = rev.nextReviewAt;
    node.lastReviewedAt = rev.lastReviewedAt;
  }
  node.updatedAt = nowIso;

  touchDailyHeartbeatInStore(
    store,
    domain.id,
    node.id,
    `更新节点「${node.title}」→ ${node.masteryLevel}/5`,
    now
  );
  return { node: structuredClone(node) };
}

export function submitQuizAnswerInStore(store: AppStore, args: SubmitQuizAnswerArgs) {
  const now = new Date();
  const nowIso = now.toISOString();
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const quiz = domain.quizzes.find((q) => q.id === args.quizId);
  if (!quiz) throw new Error(`找不到测验题: ${args.quizId}`);
  const node = domain.nodes.find((n) => n.id === quiz.nodeId);

  let isCorrect: boolean | undefined;
  let quality = 3;
  let mistakeRecord: MistakeRecord | null = null;

  if (quiz.type === 'mcq') {
    const expected = normalizeMcqChoice(quiz.answer);
    const actual = normalizeMcqChoice(args.userAnswer);
    isCorrect = expected === actual;
    quality = isCorrect ? 4 : 1;
  } else {
    quality =
      typeof args.selfScore === 'number'
        ? Math.max(0, Math.min(5, Math.round(args.selfScore)))
        : 3;
    isCorrect = quality >= 3;
  }

  quiz.userAttempts.push({
    id: genId('att'),
    timestamp: nowIso,
    userAnswer: args.userAnswer,
    isCorrect,
    selfScore: args.selfScore,
    note: args.note,
  });

  if (node) {
    if (quiz.type === 'mcq') {
      node.masteryLevel = isCorrect
        ? Math.min(5, node.masteryLevel + 1)
        : Math.max(0, node.masteryLevel - 1);
      node.status = isCorrect
        ? node.masteryLevel >= 4
          ? 'mastered'
          : 'learning'
        : 'needs-review';
    } else {
      node.masteryLevel = quality;
      node.status = quality >= 4 ? 'mastered' : quality <= 2 ? 'needs-review' : 'learning';
    }
    const rev = isCorrect ? onSolvedOrMastered(node, nowIso) : onWrongOrNeedsReview(nowIso);
    node.reviewIntervalDays = rev.reviewIntervalDays;
    node.nextReviewAt = rev.nextReviewAt;
    node.lastReviewedAt = rev.lastReviewedAt;
    node.updatedAt = nowIso;
  }

  if (!isCorrect) {
    const existing = domain.mistakes.find((m) => m.quizId === quiz.id && !m.resolved);
    if (existing) {
      existing.reviewedCount += 1;
      existing.userAnswer = args.userAnswer;
      if (args.note) existing.reviewNotes.push(args.note);
      existing.nextReviewAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
      mistakeRecord = existing;
    } else {
      const defaultReason: ErrorReason =
        domain.archetype === 'embodied-practice' ? '动作代偿' : '概念混淆';
      mistakeRecord = {
        id: genId('mis'),
        quizId: quiz.id,
        nodeId: quiz.nodeId,
        questionSnapshot: quiz.question,
        userAnswer: args.userAnswer,
        correctAnswer: quiz.answer,
        errorReason: args.errorReason ?? defaultReason,
        reviewNotes: args.note ? [args.note] : [],
        reviewedCount: 1,
        resolved: false,
        createdAt: nowIso,
        nextReviewAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
      };
      domain.mistakes.push(mistakeRecord);
    }
  }

  touchDailyHeartbeatInStore(
    store,
    domain.id,
    quiz.nodeId,
    `测验${isCorrect ? '答对' : '答错'}：${quiz.question.slice(0, 18)}`,
    now
  );

  return {
    quizId: quiz.id,
    type: quiz.type,
    isCorrect,
    correctAnswer: quiz.answer,
    explanation: quiz.explanation,
    node: node ? structuredClone(node) : null,
    mistake: mistakeRecord ? structuredClone(mistakeRecord) : null,
  };
}

export function logDrillInStore(store: AppStore, args: LogDrillArgs) {
  const now = new Date();
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const drill = domain.drills.find((d) => d.id === args.drillId);
  if (!drill) throw new Error(`找不到训练卡: ${args.drillId}`);

  const log = {
    id: genId('dlog'),
    date: todayKey(now),
    completed: args.completed,
    feltScore: Math.max(1, Math.min(5, Math.round(args.feltScore))),
    rubricChecked: args.rubricChecked ?? drill.selfCheckRubric.map(() => false),
    note: args.note?.trim() ?? '',
  };
  drill.logs.push(log);

  const node = domain.nodes.find((n) => n.id === drill.nodeId);
  if (node && args.completed) {
    const nowIso = now.toISOString();
    const targetMastery = Math.max(node.masteryLevel, log.feltScore);
    node.masteryLevel = Math.min(5, targetMastery);
    node.status = node.masteryLevel >= 4 ? 'mastered' : 'learning';
    const rev =
      log.feltScore >= 3 ? onSolvedOrMastered(node, nowIso) : onWrongOrNeedsReview(nowIso);
    node.reviewIntervalDays = rev.reviewIntervalDays;
    node.nextReviewAt = rev.nextReviewAt;
    node.lastReviewedAt = rev.lastReviewedAt;
    node.updatedAt = nowIso;
  }

  touchDailyHeartbeatInStore(
    store,
    domain.id,
    drill.nodeId,
    `完成训练卡「${drill.title}」（体感 ${log.feltScore}/5）`,
    now
  );

  return { drill: structuredClone(drill), log };
}

export function resolveMistakeInStore(store: AppStore, args: ResolveMistakeArgs) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const m = domain.mistakes.find((item) => item.id === args.mistakeId);
  if (!m) throw new Error(`找不到错题: ${args.mistakeId}`);

  if (typeof args.resolved === 'boolean') m.resolved = args.resolved;
  if (args.errorReason) m.errorReason = args.errorReason;
  if (args.note && args.note.trim()) {
    m.reviewNotes.push(args.note.trim());
    m.reviewedCount += 1;
  }
  touchDailyHeartbeatInStore(
    store,
    domain.id,
    m.nodeId,
    `${m.resolved ? '解决' : '复盘'}错题「${m.errorReason}」`
  );
  return { mistake: structuredClone(m) };
}

export function recordSessionInStore(store: AppStore, args: RecordSessionArgs) {
  const now = new Date();
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');

  const session: StudySession = {
    id: genId('ses'),
    date: todayKey(now),
    timestamp: now.toISOString(),
    durationMinutes: Math.max(1, Math.min(480, Math.round(args.durationMinutes || 20))),
    domainId: domain.id,
    nodeIds: args.nodeIds ?? [],
    takeaways: (args.takeaways ?? []).filter(Boolean),
    stuckPoints: (args.stuckPoints ?? []).filter(Boolean),
    nextRecommendation: args.nextRecommendation?.trim() ?? '',
    source: args.source ?? 'ui',
  };
  domain.sessions.push(session);
  domain.updatedAt = now.toISOString();
  return { session: structuredClone(session) };
}

export function logAttentionInStore(store: AppStore, args: LogAttentionArgs) {
  const now = new Date();
  const score = Math.max(1, Math.min(10, Math.round(args.score)));
  const advice = evaluateAttention(score);
  const targetDomainId = args.domainId ?? store.activeDomainId ?? undefined;

  const sample: AttentionSample = {
    id: genId('att'),
    timestamp: now.toISOString(),
    hourOfDay: now.getHours(),
    dayOfWeek: now.getDay(),
    score,
    trigger: args.trigger ?? 'manual',
    domainId: targetDomainId,
    nodeId: args.nodeId,
    elapsedMinutes: args.elapsedMinutes,
    difficultyKind: args.difficultyKind,
    actionTaken: advice.restAction,
    note: args.note?.trim() || undefined,
  };
  store.attentionSamples.push(sample);

  if (args.clearResumeSnapshot) {
    delete store.resumeSnapshot;
  } else if (args.resumeSnapshot && targetDomainId) {
    store.resumeSnapshot = {
      domainId: targetDomainId,
      nodeId: args.resumeSnapshot.nodeId ?? args.nodeId,
      stuckAt: args.resumeSnapshot.stuckAt.trim(),
      nextStep: args.resumeSnapshot.nextStep.trim(),
      savedAt: now.toISOString(),
    };
  }

  return {
    sample: structuredClone(sample),
    advice,
    resumeSnapshot: store.resumeSnapshot ? structuredClone(store.resumeSnapshot) : null,
  };
}

export function saveLearningPlanInStore(store: AppStore, args: SaveLearningPlanArgs) {
  const nowIso = new Date().toISOString();
  const payload = args.payload ?? {};

  if (args.kind === 'domain') {
    const name = String(payload.name ?? '').trim();
    if (!name) throw new Error('kind=domain 需要 payload.name');
    const requestedId =
      typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : '';
    const incomingConceptMap = normalizeConceptMap(payload.conceptMap, nowIso);
    const existing = store.domains.find(
      (d) => (requestedId && d.id === requestedId) || d.name === name
    );
    if (existing) {
      if (typeof payload.goal === 'string') existing.goal = payload.goal;
      if (typeof payload.icon === 'string') existing.icon = payload.icon;
      if (typeof payload.archetype === 'string') {
        existing.archetype = payload.archetype as LearningDomain['archetype'];
      }
      if (incomingConceptMap) existing.conceptMap = incomingConceptMap;
      existing.updatedAt = nowIso;
      store.activeDomainId = existing.id;
      return {
        action: 'switched',
        domainId: existing.id,
        name: existing.name,
        ...(existing.conceptMap
          ? { coreConceptsCount: existing.conceptMap.coreConcepts.length }
          : {}),
      };
    }
    const id =
      requestedId || `domain-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    const created: LearningDomain = {
      id,
      name,
      icon: typeof payload.icon === 'string' && payload.icon.trim() ? payload.icon.trim() : '🧭',
      goal: typeof payload.goal === 'string' ? payload.goal : `系统掌握 ${name}`,
      status: 'active',
      archetype: (payload.archetype as LearningDomain['archetype']) ?? 'conceptual-system',
      secondaryArchetypes: Array.isArray(payload.secondaryArchetypes)
        ? (payload.secondaryArchetypes as LearningDomain['archetype'][])
        : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
      barrierMap: {
        plainOrigin: '',
        fakeDifficulty: [],
        realDifficulty: [],
        jargonTranslator: [],
        hiddenBridges: [],
      },
      firstPrinciples: [],
      ...(incomingConceptMap ? { conceptMap: incomingConceptMap } : {}),
      nodes: [],
      drills: [],
      quizzes: [],
      mistakes: [],
      sessions: [],
    };
    store.domains.push(created);
    store.activeDomainId = id;
    return {
      action: 'created',
      domainId: id,
      name: created.name,
      ...(created.conceptMap
        ? { coreConceptsCount: created.conceptMap.coreConcepts.length }
        : {}),
    };
  }

  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标学习领域，请先使用 kind=domain 创建或指定有效的 domainId');

  if (args.kind === 'concept_map') {
    const rawMap =
      payload.conceptMap && typeof payload.conceptMap === 'object' ? payload.conceptMap : payload;
    const normalized = normalizeConceptMap(rawMap, nowIso);
    if (!normalized) {
      throw new Error('kind=concept_map 需要有效的 oneLiner 或 coreConcepts');
    }
    domain.conceptMap = normalized;
    domain.updatedAt = nowIso;
    return {
      domainId: domain.id,
      oneLiner: normalized.oneLiner,
      coreConceptsCount: normalized.coreConcepts.length,
    };
  }

  if (args.kind === 'decomposition') {
    if (payload.conceptMap !== undefined) {
      const incomingConceptMap = normalizeConceptMap(payload.conceptMap, nowIso);
      if (incomingConceptMap) domain.conceptMap = incomingConceptMap;
    }
    if (payload.barrierMap && typeof payload.barrierMap === 'object') {
      const bm = payload.barrierMap as Partial<BarrierMap>;
      domain.barrierMap = {
        plainOrigin:
          typeof bm.plainOrigin === 'string' ? bm.plainOrigin : domain.barrierMap.plainOrigin,
        fakeDifficulty: Array.isArray(bm.fakeDifficulty)
          ? bm.fakeDifficulty
          : domain.barrierMap.fakeDifficulty,
        realDifficulty: Array.isArray(bm.realDifficulty)
          ? bm.realDifficulty
          : domain.barrierMap.realDifficulty,
        jargonTranslator: Array.isArray(bm.jargonTranslator)
          ? bm.jargonTranslator
          : domain.barrierMap.jargonTranslator,
        hiddenBridges: Array.isArray(bm.hiddenBridges)
          ? bm.hiddenBridges
          : domain.barrierMap.hiddenBridges,
      };
    }
    if (Array.isArray(payload.firstPrinciples)) {
      domain.firstPrinciples = (payload.firstPrinciples as Partial<FirstPrinciple>[]).map(
        (fp, idx) => ({
          id: fp.id || genId(`fp${idx + 1}`),
          title: String(fp.title ?? `原理 ${idx + 1}`),
          coreIdea: String(fp.coreIdea ?? ''),
          whyItMatters: String(fp.whyItMatters ?? ''),
          commonMisconception: String(fp.commonMisconception ?? ''),
        })
      );
    }
    if (Array.isArray(payload.nodes)) {
      const replaceNodes = payload.replaceNodes !== false;
      const incomingNodes: RoadmapNode[] = (payload.nodes as Partial<RoadmapNode>[]).map(
        (n, idx) => ({
          id: n.id || genId(`n${idx + 1}`),
          title: String(n.title ?? `节点 ${idx + 1}`),
          phase: typeof n.phase === 'number' ? n.phase : idx + 1,
          stageKind: n.stageKind ?? 'intuition',
          ...(normalizeNodeTier(n.tier) ? { tier: normalizeNodeTier(n.tier) } : {}),
          ...(typeof n.parentConceptId === 'string' && n.parentConceptId.trim()
            ? { parentConceptId: n.parentConceptId.trim() }
            : {}),
          parentId: n.parentId,
          dependsOn: Array.isArray(n.dependsOn) ? n.dependsOn : [],
          status: n.status ?? 'todo',
          masteryLevel:
            typeof n.masteryLevel === 'number' ? Math.max(0, Math.min(5, n.masteryLevel)) : 0,
          difficultyKind: n.difficultyKind ?? 'easy-once-seen',
          ...(typeof n.reviewIntervalDays === 'number' && n.reviewIntervalDays > 0
            ? { reviewIntervalDays: n.reviewIntervalDays }
            : {}),
          ease: typeof n.ease === 'number' ? n.ease : 2.5,
          nextReviewAt: n.nextReviewAt,
          notes: typeof n.notes === 'string' ? n.notes : '',
          summary: typeof n.summary === 'string' ? n.summary : undefined,
          updatedAt: nowIso,
        })
      );
      domain.nodes = replaceNodes ? incomingNodes : [...domain.nodes, ...incomingNodes];
    }
    domain.updatedAt = nowIso;
    return {
      domainId: domain.id,
      nodesCount: domain.nodes.length,
      firstPrinciplesCount: domain.firstPrinciples.length,
      jargonCount: domain.barrierMap.jargonTranslator.length,
    };
  }

  if (args.kind === 'quiz') {
    const items = Array.isArray(payload.questions)
      ? payload.questions
      : Array.isArray(payload.quizzes)
        ? payload.quizzes
        : [payload];
    const added: string[] = [];
    for (const item of items) {
      const raw = item as Partial<QuizQuestion>;
      if (!raw.question || !raw.answer) continue;
      const q: QuizQuestion = {
        id: raw.id || genId('q'),
        type: raw.type === 'short-answer' ? 'short-answer' : 'mcq',
        nodeId: raw.nodeId || domain.nodes[0]?.id || '',
        question: String(raw.question),
        options: Array.isArray(raw.options) ? raw.options.map(String) : undefined,
        answer: String(raw.answer),
        explanation: String(raw.explanation ?? ''),
        userAttempts: [],
      };
      domain.quizzes.push(q);
      added.push(q.id);
    }
    domain.updatedAt = nowIso;
    return { domainId: domain.id, addedQuizIds: added, totalQuizzes: domain.quizzes.length };
  }

  if (args.kind === 'trick') {
    const rawItems = Array.isArray(payload.tricks) ? payload.tricks : [payload];
    const existing = Array.isArray(domain.tricks) ? [...domain.tricks] : [];
    const seenKeys = new Set(existing.map((t) => trickDedupKey(t.title, t.oneLiner)));
    const addedTrickIds: string[] = [];
    for (const item of rawItems) {
      const raw = (item ?? {}) as Partial<TrickCard>;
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
      addedTrickIds.push(card.id);
    }
    domain.tricks = existing;
    domain.updatedAt = nowIso;
    return { domainId: domain.id, addedTrickIds, totalTricks: existing.length };
  }

  if (args.kind === 'problem_map') {
    const rawItems = Array.isArray(args.items)
      ? args.items
      : Array.isArray(payload.items)
        ? payload.items
        : Array.isArray(payload.problems)
          ? payload.problems
          : [payload];
    const existing: ProblemMapItem[] = Array.isArray(domain.problemMap)
      ? [...domain.problemMap]
      : [];
    const byKey = new Map<string, number>();
    const byId = new Map<string, number>();
    existing.forEach((p, idx) => {
      byKey.set(problemDedupKey(p.conceptTag, p.title), idx);
      byId.set(p.id, idx);
    });

    const addedProblemIds: string[] = [];
    const updatedProblemIds: string[] = [];
    let dedupedCount = 0;

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, unknown>;
      const conceptTag = typeof raw.conceptTag === 'string' ? raw.conceptTag.trim() : '';
      const title = typeof raw.title === 'string' ? raw.title.trim() : '';
      if (!conceptTag || !title) continue;
      const rawPrompt = typeof raw.prompt === 'string' ? stripSpoilerFromPrompt(raw.prompt) : '';
      const promptText = rawPrompt || title;
      const nodeId =
        typeof raw.nodeId === 'string' && raw.nodeId.trim() ? raw.nodeId.trim() : undefined;
      const source = normalizeProblemSource(raw.source);
      const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;
      const key = problemDedupKey(conceptTag, title);

      const matchIdx =
        (rawId !== undefined && byId.has(rawId) ? byId.get(rawId) : undefined) ?? byKey.get(key);

      if (matchIdx !== undefined) {
        const prev = existing[matchIdx];
        const updated: ProblemMapItem = {
          ...prev,
          ...(rawPrompt ? { prompt: rawPrompt } : {}),
          ...(nodeId ? { nodeId } : {}),
          ...(source ? { source } : {}),
          updatedAt: nowIso,
        };
        existing[matchIdx] = updated;
        updatedProblemIds.push(updated.id);
        dedupedCount += 1;
        continue;
      }

      const attemptsRaw = Number(raw.attempts);
      const attempts =
        Number.isFinite(attemptsRaw) && attemptsRaw >= 0 ? Math.floor(attemptsRaw) : 0;
      const lastErrorReason =
        typeof raw.lastErrorReason === 'string' && raw.lastErrorReason.trim()
          ? raw.lastErrorReason.trim()
          : undefined;
      const nextId = rawId ?? genId('pm');
      const created: ProblemMapItem = {
        id: nextId,
        ...(nodeId ? { nodeId } : {}),
        conceptTag,
        title,
        ...(source ? { source } : {}),
        prompt: promptText,
        status: normalizeProblemStatus(raw.status),
        attempts,
        ...(lastErrorReason ? { lastErrorReason } : {}),
        updatedAt: nowIso,
      };
      const newIdx = existing.length;
      existing.push(created);
      byKey.set(key, newIdx);
      byId.set(created.id, newIdx);
      addedProblemIds.push(created.id);
    }

    domain.problemMap = existing;
    domain.updatedAt = nowIso;
    return {
      domainId: domain.id,
      addedProblemIds,
      updatedProblemIds,
      dedupedCount,
      totalProblems: existing.length,
    };
  }

  // drill
  const drillItems = Array.isArray(payload.drills) ? payload.drills : [payload];
  const addedDrills: string[] = [];
  for (const item of drillItems) {
    const raw = item as Partial<PracticeDrill>;
    if (!raw.title) continue;
    const d: PracticeDrill = {
      id: raw.id || genId('drill'),
      nodeId: raw.nodeId || domain.nodes[0]?.id || '',
      title: String(raw.title),
      targetSkill: String(raw.targetSkill ?? ''),
      steps: Array.isArray(raw.steps) ? raw.steps.map(String) : [],
      setsOrDuration: String(raw.setsOrDuration ?? '5–10 分钟'),
      regression: String(raw.regression ?? ''),
      progression: String(raw.progression ?? ''),
      selfCheckRubric: Array.isArray(raw.selfCheckRubric) ? raw.selfCheckRubric.map(String) : [],
      logs: [],
    };
    domain.drills.push(d);
    addedDrills.push(d.id);
  }
  domain.updatedAt = nowIso;
  return { domainId: domain.id, addedDrillIds: addedDrills, totalDrills: domain.drills.length };
}

export function ensureNodeInDomain(
  domain: LearningDomain,
  input: {
    nodeId?: string;
    title?: string;
    phase?: number;
    stageKind?: StageKind;
    tier?: NodeTier;
    parentConceptId?: string;
    difficultyKind?: DifficultyKind;
    status?: NodeStatus;
    notes?: string;
  },
  nowIso: string,
  options?: { activate?: boolean }
): { node: RoadmapNode; created: boolean; matchedBy: 'id' | 'title' | 'created' } {
  const trimmedId = String(input.nodeId ?? '').trim();
  if (trimmedId) {
    const byId = domain.nodes.find((n) => n.id === trimmedId);
    if (byId) return { node: byId, created: false, matchedBy: 'id' };
  }

  const fuzzy = findFuzzyNodeByTitle(domain.nodes, input.title);
  if (fuzzy) {
    return { node: fuzzy, created: false, matchedBy: 'title' };
  }

  const maxPhase = domain.nodes.reduce((acc, n) => Math.max(acc, n.phase || 1), 1);
  const phase =
    typeof input.phase === 'number' && Number.isFinite(input.phase) && input.phase >= 1
      ? Math.floor(input.phase)
      : maxPhase;
  const status: NodeStatus = input.status ?? 'learning';
  const nodeId =
    trimmedId && !domain.nodes.some((n) => n.id === trimmedId) ? trimmedId : genId('node');
  const title = String(input.title ?? '').trim() || trimmedId || '新章节节点';

  if (options?.activate !== false && status === 'learning') {
    for (const prev of domain.nodes) {
      if (prev.status === 'learning') {
        prev.status = 'needs-review';
        prev.updatedAt = nowIso;
      }
    }
  }

  const node: RoadmapNode = {
    id: nodeId,
    title,
    phase,
    stageKind: input.stageKind ?? 'formal',
    ...(normalizeNodeTier(input.tier) ? { tier: normalizeNodeTier(input.tier) } : {}),
    ...(typeof input.parentConceptId === 'string' && input.parentConceptId.trim()
      ? { parentConceptId: input.parentConceptId.trim() }
      : {}),
    dependsOn: [],
    status,
    masteryLevel: 0,
    difficultyKind: input.difficultyKind ?? 'core-hard',
    ease: 2.5,
    notes: typeof input.notes === 'string' ? input.notes : '',
    updatedAt: nowIso,
  };
  domain.nodes.push(node);

  if (options?.activate !== false && status === 'learning') {
    if (domain.teachingBoard) {
      domain.teachingBoard.mainlineNodeId = node.id;
      domain.teachingBoard.mainlineGoal = node.title;
      domain.teachingBoard.updatedAt = nowIso;
    }
  }
  domain.updatedAt = nowIso;
  return { node, created: true, matchedBy: 'created' };
}

export function ensureNodeInStore(store: AppStore, params: EnsureNodeArgs) {
  const domain =
    store.domains.find((d) => d.id === (params.domainId ?? store.activeDomainId)) ??
    store.domains[0] ??
    null;
  if (!domain) throw new Error('未找到学习领域');
  return ensureNodeInDomain(domain, params, new Date().toISOString(), { activate: true });
}

export function loadProblemToBoardInStore(
  store: AppStore,
  args: { domainId?: string; problemId: string }
) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const items = Array.isArray(domain.problemMap) ? [...domain.problemMap] : [];
  const idx = items.findIndex((p) => p.id === args.problemId);
  if (idx === -1) throw new Error(`找不到题库条目: ${args.problemId}`);

  const nowIso = new Date().toISOString();
  const prev = items[idx];
  const updatedItem: ProblemMapItem = {
    ...prev,
    status: prev.status === 'todo' ? 'in_progress' : prev.status,
    updatedAt: nowIso,
  };
  items[idx] = updatedItem;
  domain.problemMap = items;

  const board: TeachingBoard = domain.teachingBoard
    ? {
        ...domain.teachingBoard,
        notes: Array.isArray(domain.teachingBoard.notes) ? [...domain.teachingBoard.notes] : [],
        visuals: Array.isArray(domain.teachingBoard.visuals)
          ? [...domain.teachingBoard.visuals]
          : [],
      }
    : { notes: [], visuals: [], updatedAt: nowIso };

  const constants: string[] = [`考点：${updatedItem.conceptTag}`];
  const srcLabel = problemSourceLabel(updatedItem.source);
  if (srcLabel) constants.push(`来源：${srcLabel}`);
  if (updatedItem.nodeId) {
    const nodeTitle = domain.nodes.find((n) => n.id === updatedItem.nodeId)?.title;
    if (nodeTitle) constants.push(`节点：${nodeTitle}`);
  }

  const cleanStem = stripSpoilerFromPrompt(updatedItem.prompt) || updatedItem.title;
  const activeProblem: BoardProblem = {
    problemId: updatedItem.id,
    title: `${updatedItem.conceptTag} · ${updatedItem.title}`,
    stem: cleanStem,
    constants,
    ...(updatedItem.status === 'needs_review' && updatedItem.lastErrorReason
      ? { currentStep: `上次错因：${updatedItem.lastErrorReason}` }
      : {}),
    updatedAt: nowIso,
  };

  board.activeProblem = activeProblem;
  board.updatedAt = nowIso;
  domain.teachingBoard = board;
  domain.updatedAt = nowIso;

  return {
    loaded: true,
    problem: structuredClone(updatedItem),
    activeProblem: structuredClone(activeProblem),
  };
}

export function updateProblemStatusInStore(store: AppStore, args: UpdateProblemStatusArgs) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const items = Array.isArray(domain.problemMap) ? [...domain.problemMap] : [];
  const idx = items.findIndex((p) => p.id === args.problemId);
  if (idx === -1) throw new Error(`找不到题库条目: ${args.problemId}`);
  if (!PROBLEM_STATUSES.has(args.status)) {
    throw new Error(`不支持的题目状态: ${String(args.status)}`);
  }

  const nowIso = new Date().toISOString();
  const prev = items[idx];
  const trimmedErr = typeof args.errorReason === 'string' ? args.errorReason.trim() : undefined;
  const shouldInc =
    ((args.status === 'solved' || args.status === 'needs_review') &&
      prev.status !== args.status) ||
    Boolean(trimmedErr);

  const updated: ProblemMapItem = {
    ...prev,
    status: args.status,
    attempts: Math.max(0, prev.attempts + (shouldInc ? 1 : 0)),
    updatedAt: nowIso,
  };
  if (typeof args.errorReason === 'string') {
    if (trimmedErr) {
      updated.lastErrorReason = trimmedErr;
    } else {
      delete updated.lastErrorReason;
    }
  } else if (args.status === 'solved') {
    delete updated.lastErrorReason;
  }
  if (args.status === 'solved') {
    const schedule = onSolvedOrMastered(prev, nowIso);
    updated.reviewIntervalDays = schedule.reviewIntervalDays;
    updated.nextReviewAt = schedule.nextReviewAt;
    updated.lastReviewedAt = schedule.lastReviewedAt;
  } else if (args.status === 'needs_review') {
    const schedule = onWrongOrNeedsReview(nowIso);
    updated.reviewIntervalDays = schedule.reviewIntervalDays;
    updated.nextReviewAt = schedule.nextReviewAt;
    updated.lastReviewedAt = schedule.lastReviewedAt;
  }

  items[idx] = updated;
  domain.problemMap = items;
  domain.updatedAt = nowIso;
  return { updated: true, problem: structuredClone(updated) };
}

export function snoozeWarmupInStore(store: AppStore, args?: SnoozeWarmupArgs) {
  const domain =
    store.domains.find((d) => d.id === (args?.domainId ?? store.activeDomainId)) ??
    store.domains[0] ??
    null;
  if (!domain) {
    return { snoozedProblems: 0, snoozedNodes: 0 };
  }
  const nowIso = (args?.now ?? new Date()).toISOString();
  const activeNode =
    domain.nodes.find((n) => n.status === 'learning') ??
    domain.nodes.find((n) => n.status === 'needs-review') ??
    domain.nodes.find((n) => n.status === 'todo') ??
    domain.nodes[0] ??
    null;
  const targets: SnoozeTargetInput[] =
    Array.isArray(args?.targets) && args.targets.length > 0
      ? args.targets
      : computeWarmupSuggestions(domain, activeNode, nowIso).map((s) => ({
          targetKind: s.targetKind,
          targetId: s.targetId,
        }));
  if (targets.length === 0) {
    return { snoozedProblems: 0, snoozedNodes: 0 };
  }
  const res = snoozeDomainWarmupItems(domain, targets, nowIso, args?.snoozeDays);
  if (res.snoozedProblems > 0 || res.snoozedNodes > 0) {
    domain.updatedAt = nowIso;
  }
  return res;
}

export function deleteProblemMapItemInStore(
  store: AppStore,
  args: { domainId?: string; problemId: string }
) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const prev = Array.isArray(domain.problemMap) ? domain.problemMap : [];
  const next = prev.filter((p) => p.id !== args.problemId);
  const deleted = next.length !== prev.length;
  if (deleted) {
    domain.problemMap = next;
    domain.updatedAt = new Date().toISOString();
  }
  return { deleted, totalProblems: next.length };
}

export function deleteEntityInStore(store: AppStore, args: DeleteEntityArgs) {
  if (args.entityType === 'domain') {
    const before = store.domains.length;
    store.domains = store.domains.filter((d) => d.id !== args.id);
    if (store.activeDomainId === args.id) {
      store.activeDomainId = store.domains[0]?.id ?? null;
    }
    if (store.resumeSnapshot?.domainId === args.id) {
      delete store.resumeSnapshot;
    }
    return { deleted: before !== store.domains.length, activeDomainId: store.activeDomainId };
  }

  if (args.entityType === 'attentionSample') {
    const before = store.attentionSamples.length;
    store.attentionSamples = store.attentionSamples.filter((s) => s.id !== args.id);
    return { deleted: before !== store.attentionSamples.length };
  }

  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');

  if (args.entityType === 'quiz') {
    const before = domain.quizzes.length;
    domain.quizzes = domain.quizzes.filter((q) => q.id !== args.id);
    return { deleted: before !== domain.quizzes.length };
  }
  if (args.entityType === 'drill') {
    const before = domain.drills.length;
    domain.drills = domain.drills.filter((d) => d.id !== args.id);
    return { deleted: before !== domain.drills.length };
  }
  if (args.entityType === 'mistake') {
    const before = domain.mistakes.length;
    domain.mistakes = domain.mistakes.filter((m) => m.id !== args.id);
    return { deleted: before !== domain.mistakes.length };
  }
  if (args.entityType === 'session') {
    const before = domain.sessions.length;
    domain.sessions = domain.sessions.filter((s) => s.id !== args.id);
    return { deleted: before !== domain.sessions.length };
  }
  return { deleted: false };
}
