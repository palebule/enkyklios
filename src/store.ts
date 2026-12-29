import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  AppStore,
  AttentionSample,
  AttentionTrigger,
  BarrierMap,
  BoardNote,
  BoardNoteKind,
  BoardProblem,
  BoardStatus,
  BoardVideoRef,
  BoardVisual,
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
  ProfileProposal,
  QuizQuestion,
  ResearchCue,
  ResumeSnapshot,
  RoadmapNode,
  StageKind,
  StudySession,
  TeachingBoard,
  TeachingBoardSnapshot,
  TrickCard,
  TrickKind,
  TrickStatus,
} from './types.ts';
import { createDemoSeedStore, createEmptyStore } from './seed.ts';
import {
  applyProfileFieldUpdate,
  computeDomainStats,
  computeGlobalStats,
  evaluateAttention,
  getLatestAttention,
  isNodeDueForReview,
} from './analytics.ts';
import { withFileLock, writeTextFileAtomic } from './store/atomic-fs.ts';
import {
  type BoardUpdateInput,
  computeBookkeepingHint,
  ensureMainlineNodeFromBoard,
  parseBoardUpdateInput,
  syncActiveProblemToProblemMap,
} from './store/bookkeeping.ts';
import {
  type SnoozeTargetInput,
  computeWarmupSuggestions,
  onSolvedOrMastered,
  onWrongOrNeedsReview,
  snoozeDomainWarmupItems,
} from './store/warmup.ts';
import { prefetchBiliForNode, readBiliCache } from './bili-ingest.ts';
import {
  findFuzzyNodeByTitle,
  formatTrickNoteContent,
  genId,
  isValidStore,
  normalizeConceptMap,
  normalizeMcqChoice,
  normalizeNodeTier,
  normalizeTrickKind,
  normalizeVideoRef,
  sortTricksByPriority,
  todayKey,
  trickDedupKey,
} from './store/helpers.ts';
import {
  PROBLEM_STATUSES,
  computePracticeCue,
  computeProblemCoverage,
  normalizeProblemSource,
  normalizeProblemStatus,
  problemDedupKey,
  problemSourceLabel,
} from './store/problem-map.ts';
import {
  BOARD_STALE_MS,
  MAX_BOARD_NOTES,
  MAX_BOARD_VISUALS,
  WATCH_IMAGE_EXTS,
  archiveBoardIntoHistory,
  buildTimeCapsules,
  isBoardNonEmpty,
  loadFeishuStatus,
  readImageAsDataUrl,
  resolveLegacyInboxPath,
  stripBoardDataUrls,
} from './store/board.ts';
import { buildMarkdownReport } from './store/report.ts';

export { buildTimeCapsules } from './store/board.ts';

export class StoreManager {
  public readonly dataDir: string;
  public readonly storePath: string;
  public readonly backupPath: string;
  public readonly lockPath: string;
  private readonly seedIfEmpty: boolean;
  private cache: AppStore | null = null;
  private cachedMtimeMs = -1;

  constructor(dataDir: string, options?: { seedIfEmpty?: boolean }) {
    this.dataDir = dataDir;
    this.storePath = path.join(dataDir, 'store.json');
    this.backupPath = path.join(dataDir, 'store.json.bak');
    this.lockPath = path.join(dataDir, '.store.lock');
    this.seedIfEmpty = options?.seedIfEmpty ?? false;
    fs.mkdirSync(dataDir, { recursive: true });
  }

  private tryReadFile(filePath: string): AppStore | null {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      return isValidStore(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  public load(): AppStore {
    let statMtime = -1;
    let exists = false;
    try {
      const st = fs.statSync(this.storePath);
      statMtime = st.mtimeMs;
      exists = true;
    } catch {
      exists = false;
    }

    if (exists && this.cache && statMtime === this.cachedMtimeMs) {
      return structuredClone(this.cache);
    }

    if (exists) {
      const primary = this.tryReadFile(this.storePath);
      if (primary) {
        this.cache = primary;
        this.cachedMtimeMs = statMtime;
        return structuredClone(primary);
      }
    }

    return withFileLock(this.lockPath, () => {
      let lockedMtime = -1;
      try {
        lockedMtime = fs.statSync(this.storePath).mtimeMs;
      } catch {
        lockedMtime = -1;
      }
      const recoveredPrimary = this.tryReadFile(this.storePath);
      if (recoveredPrimary) {
        this.cache = recoveredPrimary;
        this.cachedMtimeMs = lockedMtime;
        return structuredClone(recoveredPrimary);
      }

      // Primary file missing or corrupted -> fallback to .bak
      const backup = this.tryReadFile(this.backupPath);
      if (backup) {
        this.writeAtomicFile(backup, false);
        return structuredClone(backup);
      }

      const initial = this.seedIfEmpty ? createDemoSeedStore() : createEmptyStore();
      this.writeAtomicFile(initial, true);
      return structuredClone(initial);
    });
  }

  private writeAtomicFile(store: AppStore, updateBackup: boolean): void {
    fs.mkdirSync(this.dataDir, { recursive: true });

    if (updateBackup && fs.existsSync(this.storePath)) {
      const existing = this.tryReadFile(this.storePath);
      if (existing) {
        writeTextFileAtomic(this.backupPath, JSON.stringify(existing, null, 2));
      }
    }

    const payload = JSON.stringify(store, null, 2);
    writeTextFileAtomic(this.storePath, payload);

    const st = fs.statSync(this.storePath);
    this.cache = structuredClone(store);
    this.cachedMtimeMs = st.mtimeMs;
  }

  public save(store: AppStore): void {
    withFileLock(this.lockPath, () => {
      this.writeAtomicFile(store, true);
    });
  }

  public mutate<T>(fn: (store: AppStore) => T): T {
    return withFileLock(this.lockPath, () => {
      this.cachedMtimeMs = -1;
      const store = this.load();
      const result = fn(store);
      this.writeAtomicFile(store, true);
      return result;
    });
  }

  public getFullState(now = new Date(), options?: { historySnapshotId?: string | null }) {
    const store = this.load();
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

    // Strip answers from quizzes ONLY for model context; UI gets full quiz minus spoiler?
    // Even better: UI needs explanation after submission; keep answer hidden until attempted!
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

    const feishuStatus = loadFeishuStatus(this.dataDir);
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

  public computeBoardStatus(domain: LearningDomain | null, now = new Date()): BoardStatus {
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

    const jsonlPath = path.join(this.dataDir, 'inbox', 'items.jsonl');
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
              const resolvedRaw = resolveLegacyInboxPath(this.dataDir, parsed.filePath) ?? parsed.filePath;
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

    const imgDir = path.join(this.dataDir, 'inbox', 'images');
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

  public buildModelContext(
    domainId?: string,
    options?: { includeBarrierMap?: boolean; includeRoadmap?: boolean; includeQuizMeta?: boolean },
    now = new Date()
  ) {
    const store = this.load();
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
      boardStatus: this.computeBoardStatus(targetDomain, now),
      domains: domainSummaries,
      activeDomain: null,
    };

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
      const biliDigest = activeNode ? readBiliCache(this.dataDir, activeNode.id) : null;
      if (
        activeNode &&
        researchCue.shouldSearch === true &&
        !biliDigest &&
        process.env.ENKYKLIOS_DISABLE_BILI_PREFETCH !== '1'
      ) {
        prefetchBiliForNode(this.dataDir, {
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
        teachingBoard: stripBoardDataUrls(targetDomain.teachingBoard) ?? null,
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

    return context;
  }

  public touchDailyHeartbeat(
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

  public switchOrCreateDomain(args: {
    action: 'switch' | 'create' | 'archive' | 'activate';
    domainId?: string;
    name?: string;
    icon?: string;
    goal?: string;
    archetype?: LearningDomain['archetype'];
    secondaryArchetypes?: LearningDomain['archetype'][];
  }) {
    return this.mutate((store) => {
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
    });
  }

  public saveProfile(patch: Partial<LearnerProfile>) {
    return this.mutate((store) => {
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
            Math.min(90, Math.round(patch.focusProfile.focusBlockMinutes ?? p.focusProfile.focusBlockMinutes))
          ),
          peakEnergyPeriod: patch.focusProfile.peakEnergyPeriod ?? p.focusProfile.peakEnergyPeriod,
          lowScoreThreshold: Math.max(
            2,
            Math.min(7, Math.round(patch.focusProfile.lowScoreThreshold ?? p.focusProfile.lowScoreThreshold))
          ),
          checkInIntervalMinutes: Math.max(
            10,
            Math.min(
              60,
              Math.round(patch.focusProfile.checkInIntervalMinutes ?? p.focusProfile.checkInIntervalMinutes)
            )
          ),
          ...(nextTimeMode ? { timeMode: nextTimeMode } : {}),
        };
      }
      return { profile: structuredClone(p) };
    });
  }

  public decideProposal(proposalId: string, decision: 'accept' | 'dismiss') {
    return this.mutate((store) => {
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
    });
  }

  public updateNode(args: {
    domainId?: string;
    nodeId: string;
    status?: NodeStatus;
    masteryLevel?: number;
    notes?: string;
  }) {
    return this.mutate((store) => {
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

      this.touchDailyHeartbeat(store, domain.id, node.id, `更新节点「${node.title}」→ ${node.masteryLevel}/5`, now);
      return { node: structuredClone(node) };
    });
  }

  public submitQuizAnswer(args: {
    domainId?: string;
    quizId: string;
    userAnswer: string;
    selfScore?: number;
    errorReason?: ErrorReason;
    note?: string;
  }) {
    return this.mutate((store) => {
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
        quality = typeof args.selfScore === 'number' ? Math.max(0, Math.min(5, Math.round(args.selfScore))) : 3;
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
        const rev = isCorrect
          ? onSolvedOrMastered(node, nowIso)
          : onWrongOrNeedsReview(nowIso);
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

      this.touchDailyHeartbeat(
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
    });
  }

  public logDrill(args: {
    domainId?: string;
    drillId: string;
    completed: boolean;
    feltScore: number;
    rubricChecked?: boolean[];
    note?: string;
  }) {
    return this.mutate((store) => {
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
          log.feltScore >= 3
            ? onSolvedOrMastered(node, nowIso)
            : onWrongOrNeedsReview(nowIso);
        node.reviewIntervalDays = rev.reviewIntervalDays;
        node.nextReviewAt = rev.nextReviewAt;
        node.lastReviewedAt = rev.lastReviewedAt;
        node.updatedAt = nowIso;
      }

      this.touchDailyHeartbeat(
        store,
        domain.id,
        drill.nodeId,
        `完成训练卡「${drill.title}」（体感 ${log.feltScore}/5）`,
        now
      );

      return { drill: structuredClone(drill), log };
    });
  }

  public resolveMistake(args: {
    domainId?: string;
    mistakeId: string;
    resolved?: boolean;
    note?: string;
    errorReason?: ErrorReason;
  }) {
    return this.mutate((store) => {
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
      this.touchDailyHeartbeat(
        store,
        domain.id,
        m.nodeId,
        `${m.resolved ? '解决' : '复盘'}错题「${m.errorReason}」`
      );
      return { mistake: structuredClone(m) };
    });
  }

  public recordSession(args: {
    domainId?: string;
    durationMinutes: number;
    nodeIds?: string[];
    takeaways?: string[];
    stuckPoints?: string[];
    nextRecommendation?: string;
    source?: 'ai' | 'ui';
  }) {
    return this.mutate((store) => {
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
    });
  }

  public logAttention(args: {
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
  }) {
    return this.mutate((store) => {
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
    });
  }

  public saveLearningPlan(args: {
    kind: 'domain' | 'decomposition' | 'quiz' | 'drill' | 'trick' | 'problem_map' | 'concept_map';
    domainId?: string;
    items?: Array<Record<string, unknown>>;
    payload?: Record<string, unknown>;
  }) {
    return this.mutate((store) => {
      const nowIso = new Date().toISOString();
      const payload = args.payload ?? {};

      if (args.kind === 'domain') {
        const name = String(payload.name ?? '').trim();
        if (!name) throw new Error('kind=domain 需要 payload.name');
        const requestedId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : '';
        const incomingConceptMap = normalizeConceptMap(payload.conceptMap, nowIso);
        const existing = store.domains.find((d) => (requestedId && d.id === requestedId) || d.name === name);
        if (existing) {
          if (typeof payload.goal === 'string') existing.goal = payload.goal;
          if (typeof payload.icon === 'string') existing.icon = payload.icon;
          if (typeof payload.archetype === 'string') existing.archetype = payload.archetype as LearningDomain['archetype'];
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
        const id = requestedId || `domain-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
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
          payload.conceptMap && typeof payload.conceptMap === 'object'
            ? payload.conceptMap
            : payload;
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
            plainOrigin: typeof bm.plainOrigin === 'string' ? bm.plainOrigin : domain.barrierMap.plainOrigin,
            fakeDifficulty: Array.isArray(bm.fakeDifficulty) ? bm.fakeDifficulty : domain.barrierMap.fakeDifficulty,
            realDifficulty: Array.isArray(bm.realDifficulty) ? bm.realDifficulty : domain.barrierMap.realDifficulty,
            jargonTranslator: Array.isArray(bm.jargonTranslator) ? bm.jargonTranslator : domain.barrierMap.jargonTranslator,
            hiddenBridges: Array.isArray(bm.hiddenBridges) ? bm.hiddenBridges : domain.barrierMap.hiddenBridges,
          };
        }
        if (Array.isArray(payload.firstPrinciples)) {
          domain.firstPrinciples = (payload.firstPrinciples as Partial<FirstPrinciple>[]).map((fp, idx) => ({
            id: fp.id || genId(`fp${idx + 1}`),
            title: String(fp.title ?? `原理 ${idx + 1}`),
            coreIdea: String(fp.coreIdea ?? ''),
            whyItMatters: String(fp.whyItMatters ?? ''),
            commonMisconception: String(fp.commonMisconception ?? ''),
          }));
        }
        if (Array.isArray(payload.nodes)) {
          const replaceNodes = payload.replaceNodes !== false;
          const incomingNodes: RoadmapNode[] = (payload.nodes as Partial<RoadmapNode>[]).map((n, idx) => ({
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
            masteryLevel: typeof n.masteryLevel === 'number' ? Math.max(0, Math.min(5, n.masteryLevel)) : 0,
            difficultyKind: n.difficultyKind ?? 'easy-once-seen',
            ...(typeof n.reviewIntervalDays === 'number' && n.reviewIntervalDays > 0
              ? { reviewIntervalDays: n.reviewIntervalDays }
              : {}),
            ease: typeof n.ease === 'number' ? n.ease : 2.5,
            nextReviewAt: n.nextReviewAt,
            notes: typeof n.notes === 'string' ? n.notes : '',
            summary: typeof n.summary === 'string' ? n.summary : undefined,
            updatedAt: nowIso,
          }));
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
            ...(typeof raw.nodeId === 'string' && raw.nodeId.trim() ? { nodeId: raw.nodeId.trim() } : {}),
            kind: normalizeTrickKind(raw.kind),
            title,
            oneLiner,
            ...(typeof raw.detail === 'string' && raw.detail.trim() ? { detail: raw.detail.trim() } : {}),
            ...(typeof raw.boundary === 'string' && raw.boundary.trim() ? { boundary: raw.boundary.trim() } : {}),
            ...(typeof raw.source === 'string' && raw.source.trim() ? { source: raw.source.trim() } : {}),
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
          // Explicitly pick spoiler-free fields; never persist answer/explanation
          const raw = item as Record<string, unknown>;
          const conceptTag = typeof raw.conceptTag === 'string' ? raw.conceptTag.trim() : '';
          const title = typeof raw.title === 'string' ? raw.title.trim() : '';
          if (!conceptTag || !title) continue;
          const promptText =
            typeof raw.prompt === 'string' && raw.prompt.trim() ? raw.prompt.trim() : title;
          const nodeId =
            typeof raw.nodeId === 'string' && raw.nodeId.trim() ? raw.nodeId.trim() : undefined;
          const source = normalizeProblemSource(raw.source);
          const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined;
          const key = problemDedupKey(conceptTag, title);

          const matchIdx =
            (rawId !== undefined && byId.has(rawId) ? byId.get(rawId) : undefined) ??
            byKey.get(key);

          if (matchIdx !== undefined) {
            const prev = existing[matchIdx];
            const updated: ProblemMapItem = {
              ...prev,
              ...(raw.prompt && typeof raw.prompt === 'string' && raw.prompt.trim()
                ? { prompt: promptText }
                : {}),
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
    });
  }

  private ensureNodeInDomain(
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

  public ensureNode(params: {
    domainId?: string;
    nodeId?: string;
    title: string;
    phase?: number;
    stageKind?: StageKind;
    difficultyKind?: DifficultyKind;
    status?: NodeStatus;
    notes?: string;
  }) {
    return this.mutate((store) => {
      const domain =
        store.domains.find((d) => d.id === (params.domainId ?? store.activeDomainId)) ??
        store.domains[0] ??
        null;
      if (!domain) throw new Error('未找到学习领域');
      return this.ensureNodeInDomain(domain, params, new Date().toISOString(), { activate: true });
    });
  }

  public commitLearningUpdate(args: {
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
  }) {
    return this.mutate((store) => {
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
            store.profile.knowledgeTypeWeights = { ...store.profile.knowledgeTypeWeights, ...patch.knowledgeTypeWeights };
          }
          if (patch.focusProfile) {
            store.profile.focusProfile = { ...store.profile.focusProfile, ...patch.focusProfile };
          }
          store.profile.onboarded = true;
          summary.onboardingApplied = true;
        } else {
          warnings.push('已拒绝静默修改核心画像：用户已完成建档，请改用 profileProposal 提交待确认建议。');
        }
      }

      if (targetDomain && Array.isArray(args.nodeUpdates)) {
        let count = 0;
        let createdCount = 0;
        const matchedNodes: Array<{ requestedId?: string; requestedTitle?: string; resolvedId: string; matchedBy: 'id' | 'title' | 'created' }> = [];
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
            const ensured = this.ensureNodeInDomain(targetDomain, u, nowIso, { activate: true });
            node = ensured.node;
            matchedBy = ensured.matchedBy;
            if (ensured.created) {
              createdCount += 1;
              if (node.status === 'learning') activatedNodeId = node.id;
              warnings.push(`已自动创建新节点 "${node.title}"（${node.id}）${node.status === 'learning' ? '并切换为当前活跃节点' : ''}。`);
            }
          }

          if (!node) {
            warnings.push(`未找到节点 "${trimmedId || u.title || '(空)'}"（可传 title 模糊匹配，或设 autoCreateIfMissing=true 自动创建）。`);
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
          if ((Array.isArray(bu.notes) || bu.clearNotes) && isBoardNonEmpty(targetDomain.teachingBoard)) {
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
            ...(typeof raw.nodeId === 'string' && raw.nodeId.trim() ? { nodeId: raw.nodeId.trim() } : {}),
            kind: normalizeTrickKind(raw.kind),
            title,
            oneLiner,
            ...(typeof raw.detail === 'string' && raw.detail.trim() ? { detail: raw.detail.trim() } : {}),
            ...(typeof raw.boundary === 'string' && raw.boundary.trim() ? { boundary: raw.boundary.trim() } : {}),
            ...(typeof raw.source === 'string' && raw.source.trim() ? { source: raw.source.trim() } : {}),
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
            warnings.push(`未找到题库条目 "${targetId || pu.title || '(空)'}"，请先确认 problemCoverage 或通过 save_learning_plan(kind="problem_map") 录入。`);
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
    });
  }

  public saveTrick(args: {
    domainId?: string;
    id?: string;
    nodeId?: string;
    kind?: TrickKind;
    title?: string;
    oneLiner?: string;
    detail?: string;
    boundary?: string;
    source?: string;
    pinned?: boolean;
    status?: TrickStatus;
    videoRef?: BoardVideoRef;
  }) {
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
      if (!domain) throw new Error('找不到目标领域');
      const nowIso = new Date().toISOString();
      const tricks = Array.isArray(domain.tricks) ? [...domain.tricks] : [];

      if (args.id) {
        const idx = tricks.findIndex((t) => t.id === args.id);
        if (idx !== -1) {
          const prev = tricks[idx];
          const updated: TrickCard = {
            ...prev,
            ...(typeof args.nodeId === 'string'
              ? { nodeId: args.nodeId.trim() || undefined }
              : {}),
            ...(args.kind !== undefined ? { kind: normalizeTrickKind(args.kind) } : {}),
            ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
            ...(typeof args.oneLiner === 'string' && args.oneLiner.trim()
              ? { oneLiner: args.oneLiner.trim() }
              : {}),
            ...(typeof args.detail === 'string'
              ? { detail: args.detail.trim() || undefined }
              : {}),
            ...(typeof args.boundary === 'string'
              ? { boundary: args.boundary.trim() || undefined }
              : {}),
            ...(typeof args.source === 'string'
              ? { source: args.source.trim() || undefined }
              : {}),
            ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
            ...(args.status === 'saved' || args.status === 'draft' ? { status: args.status } : {}),
            ...(args.videoRef !== undefined ? { videoRef: normalizeVideoRef(args.videoRef) } : {}),
            updatedAt: nowIso,
          };
          tricks[idx] = updated;
          domain.tricks = tricks;
          domain.updatedAt = nowIso;
          return { trick: structuredClone(updated), created: false };
        }
      }

      const title = typeof args.title === 'string' ? args.title.trim() : '';
      const oneLiner = typeof args.oneLiner === 'string' ? args.oneLiner.trim() : '';
      if (!title || !oneLiner) {
        throw new Error('新建口诀需要非空的 title 和 oneLiner');
      }
      const videoRef = normalizeVideoRef(args.videoRef);
      const created: TrickCard = {
        id: typeof args.id === 'string' && args.id.trim() ? args.id.trim() : genId('trick'),
        ...(typeof args.nodeId === 'string' && args.nodeId.trim()
          ? { nodeId: args.nodeId.trim() }
          : {}),
        kind: normalizeTrickKind(args.kind),
        title,
        oneLiner,
        ...(typeof args.detail === 'string' && args.detail.trim() ? { detail: args.detail.trim() } : {}),
        ...(typeof args.boundary === 'string' && args.boundary.trim()
          ? { boundary: args.boundary.trim() }
          : {}),
        ...(typeof args.source === 'string' && args.source.trim() ? { source: args.source.trim() } : {}),
        ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
        ...(videoRef ? { videoRef } : {}),
        status: args.status === 'draft' ? 'draft' : 'saved',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      tricks.push(created);
      domain.tricks = tricks;
      domain.updatedAt = nowIso;
      return { trick: structuredClone(created), created: true };
    });
  }

  public deleteTrick(args: { domainId?: string; trickId: string }) {
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
      if (!domain) throw new Error('找不到目标领域');
      const prev = Array.isArray(domain.tricks) ? domain.tricks : [];
      const next = prev.filter((t) => t.id !== args.trickId);
      const deleted = next.length !== prev.length;
      if (deleted) {
        domain.tricks = next;
        domain.updatedAt = new Date().toISOString();
      }
      return { deleted, totalTricks: next.length };
    });
  }

  public pinTrickToBoard(args: { domainId?: string; trickId: string }) {
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
      if (!domain) throw new Error('找不到目标领域');
      const tricks = Array.isArray(domain.tricks) ? domain.tricks : [];
      const trick = tricks.find((t) => t.id === args.trickId);
      if (!trick) throw new Error(`找不到口诀: ${args.trickId}`);

      const nowIso = new Date().toISOString();
      const board: TeachingBoard = domain.teachingBoard
        ? {
            ...domain.teachingBoard,
            notes: Array.isArray(domain.teachingBoard.notes)
              ? [...domain.teachingBoard.notes]
              : [],
            visuals: Array.isArray(domain.teachingBoard.visuals)
              ? [...domain.teachingBoard.visuals]
              : [],
          }
        : { notes: [], visuals: [], updatedAt: nowIso };

      const note: BoardNote = {
        id: genId('note'),
        title: trick.title,
        content: formatTrickNoteContent(trick),
        kind: 'trick',
        ...(trick.videoRef ? { videoRef: trick.videoRef } : {}),
        createdAt: nowIso,
      };
      board.notes = [...(board.notes ?? []), note].slice(-MAX_BOARD_NOTES);
      board.updatedAt = nowIso;
      domain.teachingBoard = board;
      domain.updatedAt = nowIso;
      return { pinned: true, note: structuredClone(note), boardNotesCount: board.notes.length };
    });
  }

  public loadProblemToBoard(args: { domainId?: string; problemId: string }) {
    return this.mutate((store) => {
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
            notes: Array.isArray(domain.teachingBoard.notes)
              ? [...domain.teachingBoard.notes]
              : [],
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

      const activeProblem: BoardProblem = {
        problemId: updatedItem.id,
        title: `${updatedItem.conceptTag} · ${updatedItem.title}`,
        stem: updatedItem.prompt,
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
    });
  }

  public updateProblemStatus(args: {
    domainId?: string;
    problemId: string;
    status: ProblemStatus;
    errorReason?: string;
  }) {
    return this.mutate((store) => {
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
    });
  }

  public snoozeWarmup(args?: {
    domainId?: string;
    targets?: SnoozeTargetInput[];
    snoozeDays?: number;
    now?: Date;
  }) {
    return this.mutate((store) => {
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
    });
  }

  public deleteProblemMapItem(args: { domainId?: string; problemId: string }) {
    return this.mutate((store) => {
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
    });
  }

  public resetStore(mode: 'empty' | 'demo') {
    const next = mode === 'demo' ? createDemoSeedStore() : createEmptyStore();
    this.save(next);
    return {
      mode,
      domainCount: next.domains.length,
      activeDomainId: next.activeDomainId,
    };
  }

  public updateBoardNote(args: {
    action: 'add' | 'update' | 'delete';
    domainId?: string;
    noteId?: string;
    title?: string;
    content?: string;
    kind?: BoardNoteKind;
  }) {
    const validKinds = new Set<BoardNoteKind>(['concept', 'formula', 'step', 'warning', 'trick']);
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
      if (!domain) throw new Error('找不到目标领域');
      const nowIso = new Date().toISOString();
      const notes: BoardNote[] = Array.isArray(domain.teachingBoard?.notes)
        ? [...domain.teachingBoard.notes]
        : [];
      const board: TeachingBoard = domain.teachingBoard
        ? {
            ...domain.teachingBoard,
            notes,
            visuals: Array.isArray(domain.teachingBoard.visuals)
              ? [...domain.teachingBoard.visuals]
              : [],
          }
        : { notes, visuals: [], updatedAt: nowIso };

      if (args.action === 'add') {
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        if (!content) throw new Error('板书内容不能为空');
        if (notes.length >= MAX_BOARD_NOTES) {
          throw new Error(`单页板书最多保留 ${MAX_BOARD_NOTES} 块，请先归档新页或精简旧块`);
        }
        const kind: BoardNoteKind =
          args.kind && validKinds.has(args.kind) ? args.kind : 'concept';
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const note: BoardNote = {
          id: genId('note'),
          ...(title ? { title } : {}),
          content,
          kind,
          createdAt: nowIso,
        };
        notes.push(note);
        board.notes = notes;
        board.updatedAt = nowIso;
        domain.teachingBoard = board;
        domain.updatedAt = nowIso;
        return {
          action: 'add' as const,
          note: structuredClone(note),
          boardNotesCount: notes.length,
        };
      }

      if (args.action === 'update') {
        const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
        if (!noteId) throw new Error('缺少 noteId');
        const idx = notes.findIndex((n) => n.id === noteId);
        if (idx === -1) throw new Error(`找不到板书条目: ${noteId}`);
        const prev = notes[idx];
        const nextContent =
          args.content !== undefined ? args.content.trim() : prev.content;
        if (!nextContent) throw new Error('板书内容不能为空');
        const nextKind: BoardNoteKind =
          args.kind && validKinds.has(args.kind) ? args.kind : (prev.kind ?? 'concept');
        const nextTitle =
          args.title !== undefined ? args.title.trim() : prev.title;
        const updated: BoardNote = {
          id: prev.id,
          ...(nextTitle ? { title: nextTitle } : {}),
          content: nextContent,
          kind: nextKind,
          ...(prev.videoRef ? { videoRef: prev.videoRef } : {}),
          createdAt: prev.createdAt,
        };
        notes[idx] = updated;
        board.notes = notes;
        board.updatedAt = nowIso;
        domain.teachingBoard = board;
        domain.updatedAt = nowIso;
        return {
          action: 'update' as const,
          note: structuredClone(updated),
          boardNotesCount: notes.length,
        };
      }

      if (args.action === 'delete') {
        const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
        if (!noteId) throw new Error('缺少 noteId');
        const before = notes.length;
        const nextNotes = notes.filter((n) => n.id !== noteId);
        const deleted = nextNotes.length !== before;
        board.notes = nextNotes;
        if (deleted) {
          board.updatedAt = nowIso;
          domain.teachingBoard = board;
          domain.updatedAt = nowIso;
        }
        return {
          action: 'delete' as const,
          deleted,
          boardNotesCount: nextNotes.length,
        };
      }

      throw new Error(`不支持的板书操作: ${String(args.action)}`);
    });
  }

  public clearBoard(
    target: 'notes' | 'problem' | 'visuals' | 'all' = 'all',
    domainId?: string
  ) {
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (domainId ?? store.activeDomainId));
      if (!domain) return { cleared: false, archivedSnapshotId: null };
      if (!domain.teachingBoard) return { cleared: true, target, archivedSnapshotId: null };
      const nowIso = new Date().toISOString();
      let archivedSnapshot: TeachingBoardSnapshot | null = null;
      if ((target === 'all' || target === 'notes') && isBoardNonEmpty(domain.teachingBoard)) {
        archivedSnapshot = archiveBoardIntoHistory(domain, nowIso);
      }
      if (target === 'notes' || target === 'all') {
        domain.teachingBoard.notes = [];
      }
      if (target === 'problem' || target === 'all') {
        delete domain.teachingBoard.activeProblem;
      }
      if (target === 'visuals' || target === 'all') {
        domain.teachingBoard.visuals = [];
      }
      domain.teachingBoard.updatedAt = nowIso;
      domain.updatedAt = nowIso;
      return { cleared: true, target, archivedSnapshotId: archivedSnapshot?.id ?? null };
    });
  }

  public archiveBoard(args?: { domainId?: string; clearAfter?: boolean; title?: string }) {
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (args?.domainId ?? store.activeDomainId));
      if (!domain) return { archived: false, snapshot: null, historyCount: 0 };
      const nowIso = new Date().toISOString();
      const snapshot = archiveBoardIntoHistory(domain, nowIso, args?.title);
      if (snapshot && args?.clearAfter !== false && domain.teachingBoard) {
        domain.teachingBoard.notes = [];
        delete domain.teachingBoard.activeProblem;
        domain.teachingBoard.visuals = [];
        domain.teachingBoard.updatedAt = nowIso;
        domain.updatedAt = nowIso;
      } else if (snapshot) {
        domain.updatedAt = nowIso;
      }
      return {
        archived: Boolean(snapshot),
        snapshot,
        historyCount: domain.boardHistory?.length ?? 0,
      };
    });
  }

  public deleteBoardHistory(args: { snapshotId: string; domainId?: string }) {
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
      if (!domain || !Array.isArray(domain.boardHistory)) {
        return { deleted: false, historyCount: 0 };
      }
      const before = domain.boardHistory.length;
      domain.boardHistory = domain.boardHistory.filter((s) => s.id !== args.snapshotId);
      const deleted = domain.boardHistory.length !== before;
      if (deleted) {
        domain.updatedAt = new Date().toISOString();
      }
      return { deleted, historyCount: domain.boardHistory.length };
    });
  }

  public ingestVisualFile(filePath: string) {
    let absPath: string;
    try {
      absPath = path.resolve(filePath);
      const st = fs.statSync(absPath);
      if (!st.isFile() || st.size <= 0) {
        return { ingested: false, reason: 'invalid-file' as const };
      }
    } catch {
      return { ingested: false, reason: 'missing-file' as const };
    }

    return this.mutate((store) => {
      const domain =
        store.domains.find((d) => d.id === store.activeDomainId) ?? store.domains[0] ?? null;
      if (!domain) {
        return { ingested: false, reason: 'no-active-domain' as const };
      }
      const nowIso = new Date().toISOString();
      const board: TeachingBoard = domain.teachingBoard
        ? {
            ...domain.teachingBoard,
            notes: Array.isArray(domain.teachingBoard.notes) ? [...domain.teachingBoard.notes] : [],
            visuals: [...domain.teachingBoard.visuals],
          }
        : { notes: [], visuals: [], updatedAt: nowIso };
      const title = path.basename(absPath);
      const visual: BoardVisual = {
        id: genId('vis'),
        title,
        imagePath: absPath,
        createdAt: nowIso,
      };
      const deduped = board.visuals.filter((v) => v.imagePath !== absPath);
      deduped.push(visual);
      board.visuals = deduped.slice(-MAX_BOARD_VISUALS);
      board.updatedAt = nowIso;
      domain.teachingBoard = board;
      domain.updatedAt = nowIso;
      return {
        ingested: true,
        domainId: domain.id,
        imagePath: absPath,
        visualCount: board.visuals.length,
      };
    });
  }

  public ingestInboxImageFile(filePath: string) {
    let absPath: string;
    try {
      absPath = path.resolve(filePath);
      const st = fs.statSync(absPath);
      if (!st.isFile() || st.size <= 0) {
        return { ingested: false, reason: 'invalid-file' as const };
      }
    } catch {
      return { ingested: false, reason: 'missing-file' as const };
    }

    const nowIso = new Date().toISOString();
    const filename = path.basename(absPath);
    const inboxDir = path.join(this.dataDir, 'inbox');
    const jsonlPath = path.join(inboxDir, 'items.jsonl');
    let alreadyLogged = false;

    if (fs.existsSync(jsonlPath)) {
      try {
        const lines = fs
          .readFileSync(jsonlPath, 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-50);
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line) as { filePath?: string };
            if (parsed.filePath && path.resolve(parsed.filePath) === absPath) {
              alreadyLogged = true;
              break;
            }
          } catch {
            // skip malformed line
          }
        }
      } catch {
        // ignore read error
      }
    }

    return this.mutate((store) => {
      const domain =
        store.domains.find((d) => d.id === store.activeDomainId) ?? store.domains[0] ?? null;

      let jsonlAppended = false;
      if (!alreadyLogged) {
        try {
          fs.mkdirSync(inboxDir, { recursive: true });
          const record = {
            id: genId('inbox'),
            source: 'feishu',
            kind: 'image',
            createdAt: nowIso,
            filePath: absPath,
            ...(domain ? { domainId: domain.id } : {}),
          };
          fs.appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`, 'utf8');
          jsonlAppended = true;
        } catch {
          // ignore append error
        }
      }

      let boardUpdated = false;
      let visualCount = 0;
      if (domain) {
        const board: TeachingBoard = domain.teachingBoard
          ? {
              ...domain.teachingBoard,
              notes: Array.isArray(domain.teachingBoard.notes) ? [...domain.teachingBoard.notes] : [],
              visuals: [...domain.teachingBoard.visuals],
            }
          : { notes: [], visuals: [], updatedAt: nowIso };
        const visual: BoardVisual = {
          id: genId('vis'),
          title: `飞书照片 · ${filename}`,
          imagePath: absPath,
          caption: '来自飞书收件箱 · 待讲解',
          createdAt: nowIso,
        };
        const deduped = board.visuals.filter((v) => v.imagePath !== absPath);
        deduped.push(visual);
        board.visuals = deduped.slice(-MAX_BOARD_VISUALS);
        board.updatedAt = nowIso;
        domain.teachingBoard = board;
        domain.updatedAt = nowIso;
        boardUpdated = true;
        visualCount = board.visuals.length;
      }

      return {
        ingested: true,
        jsonlAppended,
        boardUpdated,
        domainId: domain?.id ?? null,
        imagePath: absPath,
        visualCount,
      };
    });
  }

  private findLatestInboxImagePath(): string | null {
    const status = loadFeishuStatus(this.dataDir);
    for (const item of status.recentItems) {
      if (item.type === 'image' && item.imagePath && fs.existsSync(item.imagePath)) {
        return path.resolve(item.imagePath);
      }
    }

    const jsonlPath = path.join(this.dataDir, 'inbox', 'items.jsonl');
    if (fs.existsSync(jsonlPath)) {
      try {
        const lines = fs
          .readFileSync(jsonlPath, 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .reverse();
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line) as { kind?: string; filePath?: string };
            if (parsed.kind === 'image' && parsed.filePath) {
              const resolved = resolveLegacyInboxPath(this.dataDir, parsed.filePath);
              if (resolved && fs.existsSync(resolved)) {
                return path.resolve(resolved);
              }
            }
          } catch {
            // skip malformed line
          }
        }
      } catch {
        // ignore read error
      }
    }

    const imgDir = path.join(this.dataDir, 'inbox', 'images');
    if (fs.existsSync(imgDir)) {
      try {
        const candidates = fs
          .readdirSync(imgDir)
          .filter((name) => !name.startsWith('.') && WATCH_IMAGE_EXTS.has(path.extname(name).toLowerCase()))
          .map((name) => {
            const full = path.join(imgDir, name);
            try {
              const st = fs.statSync(full);
              return st.isFile() && st.size > 0 ? { full: path.resolve(full), mtimeMs: st.mtimeMs } : null;
            } catch {
              return null;
            }
          })
          .filter((x): x is { full: string; mtimeMs: number } => Boolean(x))
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        if (candidates.length > 0) return candidates[0].full;
      } catch {
        // ignore readdir error
      }
    }
    return null;
  }

  public pullLatestFeishuPhoto(domainId?: string) {
    const imagePath = this.findLatestInboxImagePath();
    if (!imagePath) {
      const status = loadFeishuStatus(this.dataDir);
      if (!status.configured) {
        return {
          pulled: false as const,
          message:
            '尚未配置飞书长连接（feishu.json 或 FEISHU_APP_ID / FEISHU_APP_SECRET），详见 docs/feishu-setup.md',
        };
      }
      return {
        pulled: false as const,
        message: '收件箱暂无飞书照片（向飞书机器人发送照片后会自动落入收件箱）',
      };
    }
    const filename = path.basename(imagePath);
    return this.mutate((store) => {
      const domain =
        store.domains.find((d) => d.id === (domainId ?? store.activeDomainId)) ??
        store.domains[0] ??
        null;
      if (!domain) {
        return { pulled: false as const, message: '请先创建或选择一个学习领域' };
      }
      const nowIso = new Date().toISOString();
      const board: TeachingBoard = domain.teachingBoard
        ? {
            ...domain.teachingBoard,
            notes: Array.isArray(domain.teachingBoard.notes) ? [...domain.teachingBoard.notes] : [],
            visuals: [...domain.teachingBoard.visuals],
          }
        : { notes: [], visuals: [], updatedAt: nowIso };
      const visual: BoardVisual = {
        id: genId('vis'),
        title: `飞书照片 · ${filename}`,
        imagePath,
        caption: '来自飞书收件箱 · 待讲解',
        createdAt: nowIso,
      };
      const deduped = board.visuals.filter((v) => v.imagePath !== imagePath);
      deduped.push(visual);
      board.visuals = deduped.slice(-MAX_BOARD_VISUALS);
      board.activeProblem = {
        title: '飞书拍照题目',
        stem: '已从飞书收件箱拉取最新照片，点击下方「让 AI 讲这题」即可开始分步引导。',
        constants: [filename],
        currentStep: '待复述题干与拆解',
        updatedAt: nowIso,
      };
      board.updatedAt = nowIso;
      domain.teachingBoard = board;
      domain.lastInboxAckAt = nowIso;
      domain.updatedAt = nowIso;
      return { pulled: true as const, imagePath, filename, domainId: domain.id };
    });
  }

  public syncActiveNodeToBoard(domainId?: string, nodeId?: string) {
    return this.mutate((store) => {
      const domain =
        store.domains.find((d) => d.id === (domainId ?? store.activeDomainId)) ??
        store.domains[0] ??
        null;
      if (!domain) {
        return { synced: false as const, message: '请先创建或选择一个学习领域' };
      }
      const node =
        (nodeId ? domain.nodes.find((n) => n.id === nodeId) : undefined) ??
        domain.nodes.find((n) => n.status === 'learning') ??
        domain.nodes.find((n) => n.status === 'needs-review') ??
        domain.nodes.find((n) => n.status === 'todo') ??
        domain.nodes[0] ??
        null;
      if (!node) {
        return { synced: false as const, message: '当前领域暂无可同步节点' };
      }

      const nowIso = new Date().toISOString();
      if (isBoardNonEmpty(domain.teachingBoard)) {
        archiveBoardIntoHistory(domain, nowIso);
      }

      const summaryText = node.summary?.trim() || '';
      const notesText = node.notes?.trim() || '';
      const dependsOn = Array.isArray(node.dependsOn) ? node.dependsOn : [];
      const firstPrinciples = Array.isArray(domain.firstPrinciples) ? domain.firstPrinciples : [];
      const phaseLabel = node.phase ?? 1;
      const masteryLabel = node.masteryLevel ?? 0;
      const domainTricks = Array.isArray(domain.tricks) ? domain.tricks : [];
      const matchingTricks = sortTricksByPriority(domainTricks.filter((t) => t.nodeId === node.id));
      const boardNotes: BoardNote[] = [];
      if (matchingTricks[0]) {
        boardNotes.push({
          id: genId('note'),
          title: matchingTricks[0].title,
          content: formatTrickNoteContent(matchingTricks[0]),
          kind: 'trick',
          ...(matchingTricks[0].videoRef ? { videoRef: matchingTricks[0].videoRef } : {}),
          createdAt: nowIso,
        });
      }
      boardNotes.push({
        id: genId('note'),
        title: node.title,
        content:
          summaryText ||
          notesText ||
          `当前阶段第 ${phaseLabel} 步，待展开核心直觉与例题。`,
        kind: 'concept',
        createdAt: nowIso,
      });

      if (summaryText && notesText && notesText !== summaryText) {
        boardNotes.push({
          id: genId('note'),
          title: '学习笔记',
          content: notesText,
          kind: 'step',
          createdAt: nowIso,
        });
      } else if (dependsOn.length > 0) {
        const depTitles = dependsOn
          .map((depId) => domain.nodes.find((n) => n.id === depId)?.title ?? depId)
          .filter(Boolean);
        if (depTitles.length > 0) {
          boardNotes.push({
            id: genId('note'),
            title: '前置依赖',
            content: depTitles.join(' → '),
            kind: 'step',
            createdAt: nowIso,
          });
        }
      } else if (firstPrinciples[0]) {
        const fp = firstPrinciples[0];
        boardNotes.push({
          id: genId('note'),
          title: fp.title,
          content: fp.coreIdea,
          kind: 'formula',
          createdAt: nowIso,
        });
      }

      const prevVisuals = domain.teachingBoard?.visuals ? [...domain.teachingBoard.visuals] : [];
      const prevProblem = domain.teachingBoard?.activeProblem;
      domain.teachingBoard = {
        mainlineGoal: `${node.title}（阶段 ${phaseLabel} · 掌握度 ${masteryLabel}/5）`,
        mainlineNodeId: node.id,
        notes: boardNotes,
        ...(prevProblem ? { activeProblem: prevProblem } : {}),
        visuals: prevVisuals,
        updatedAt: nowIso,
      };
      domain.updatedAt = nowIso;
      return { synced: true as const, domainId: domain.id, nodeId: node.id, nodeTitle: node.title };
    });
  }

  public exportReport(scope: 'active' | 'all' = 'active', domainId?: string): string {
    const store = this.load();
    return buildMarkdownReport(store, scope, domainId);
  }

  public deleteEntity(args: {
    entityType: 'domain' | 'quiz' | 'drill' | 'mistake' | 'session' | 'attentionSample';
    id: string;
    domainId?: string;
  }) {
    return this.mutate((store) => {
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
    });
  }

  public getLatestAttentionScore(): number | null {
    const store = this.load();
    return getLatestAttention(store.attentionSamples)?.score ?? null;
  }
}
