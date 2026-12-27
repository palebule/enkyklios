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
  BoardVisual,
  DifficultyKind,
  ErrorReason,
  FeishuStatus,
  FirstPrinciple,
  InboxPreviewItem,
  LearnerProfile,
  LearningDomain,
  MistakeRecord,
  NodeStatus,
  PracticeDrill,
  ProfileProposal,
  QuizQuestion,
  ResumeSnapshot,
  RoadmapNode,
  StudySession,
  TeachingBoard,
  TimeCapsule,
} from './types.ts';
import { createDemoSeedStore, createEmptyStore } from './seed.ts';
import {
  applyProfileFieldUpdate,
  buildMarkdownReport,
  computeDomainStats,
  computeGlobalStats,
  computeNextReview,
  evaluateAttention,
  getLatestAttention,
  isNodeDueForReview,
} from './analytics.ts';

function genId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function todayKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidStore(value: unknown): value is AppStore {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.schemaVersion === 1 &&
    Array.isArray(v.domains) &&
    Array.isArray(v.attentionSamples) &&
    typeof v.profile === 'object' &&
    v.profile !== null
  );
}

function normalizeMcqChoice(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^([A-Za-z])[\.\、\)\s:：]?/);
  if (match) return match[1].toUpperCase();
  return trimmed.toUpperCase();
}

const MAX_BOARD_NOTES = 6;
const MAX_BOARD_VISUALS = 4;
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function readImageAsDataUrl(filePath?: string): string | undefined {
  if (!filePath || typeof filePath !== 'string') return undefined;
  try {
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) return undefined;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0 || st.size > MAX_INLINE_IMAGE_BYTES) return undefined;
    const buf = fs.readFileSync(filePath);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return undefined;
  }
}

function loadFeishuStatus(dataDir: string): FeishuStatus {
  const configPath = path.join(dataDir, 'feishu.json');
  let configured = false;
  let enabled = false;

  const envId = process.env.FEISHU_APP_ID?.trim();
  const envSecret = process.env.FEISHU_APP_SECRET?.trim();
  if (envId && envSecret) {
    configured = true;
    enabled = true;
  } else if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        appId?: string;
        appSecret?: string;
        enabled?: boolean;
      };
      configured = Boolean(raw.appId && raw.appSecret);
      enabled = configured && raw.enabled !== false;
    } catch {
      configured = false;
      enabled = false;
    }
  }

  const jsonlPath = path.join(dataDir, 'inbox', 'items.jsonl');
  if (!fs.existsSync(jsonlPath)) {
    return { configured, enabled, itemCount: 0, recentItems: [] };
  }

  try {
    const lines = fs
      .readFileSync(jsonlPath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const tail = lines.slice(-4).reverse();
    const recentItems: InboxPreviewItem[] = [];
    for (const line of tail) {
      try {
        const parsed = JSON.parse(line) as {
          id?: string;
          createdAt?: string;
          kind?: string;
          text?: string;
          filePath?: string;
        };
        const isImage = parsed.kind === 'image' && Boolean(parsed.filePath);
        let resolvedPath = parsed.filePath;
        if (isImage && resolvedPath && !fs.existsSync(resolvedPath)) {
          // Migrate legacy paths after repo/plugin rename
          for (const legacy of ['/plugin_data/learn-compass/', '/plugin_data/paideia/']) {
            if (resolvedPath.includes(legacy)) {
              const tailPath = resolvedPath.split(legacy)[1];
              const candidate = path.join(dataDir, tailPath);
              if (fs.existsSync(candidate)) {
                resolvedPath = candidate;
                break;
              }
            }
          }
        }
        const imageDataUrl = isImage ? readImageAsDataUrl(resolvedPath) : undefined;
        recentItems.push({
          id: parsed.id ?? genId('inbox'),
          receivedAt: parsed.createdAt ?? new Date().toISOString(),
          type: isImage ? 'image' : 'text',
          ...(parsed.text ? { text: parsed.text } : {}),
          ...(resolvedPath ? { imagePath: resolvedPath } : {}),
          ...(imageDataUrl ? { imageDataUrl } : {}),
        });
      } catch {
        // skip malformed line
      }
    }
    return { configured, enabled, itemCount: lines.length, recentItems };
  } catch {
    return { configured, enabled, itemCount: 0, recentItems: [] };
  }
}

function buildTimeCapsules(
  domain: LearningDomain | null,
  latestScore: number | null
): TimeCapsule[] {
  if (!domain) {
    return [
      { duration: '5m', label: '5 分钟破冰', task: '告诉 AI 你想学什么，完成 30 秒建档' },
      { duration: '20m', label: '20 分钟起步', task: '拆解核心第一性原理 + 跑通第 1 个直觉节点' },
      { duration: '45m+', label: '45 分钟深学', task: '建立完整路线图 + 完成 2 个概念节点与即时测验' },
    ];
  }
  const activeNode =
    domain.nodes.find((n) => n.status === 'learning') ??
    domain.nodes.find((n) => n.status === 'needs-review') ??
    domain.nodes.find((n) => n.status === 'todo') ??
    domain.nodes[0];
  const mistake = domain.mistakes.find((m) => !m.resolved);
  const lowEnergy = latestScore !== null && latestScore <= 4;

  return [
    {
      duration: '5m',
      label: '5 分钟微胶囊',
      task: mistake
        ? `回顾 1 条错题：${mistake.questionSnapshot.slice(0, 28)}`
        : activeNode
          ? `用 3 句话费曼复述「${activeNode.title}」`
          : '浏览破壁卡里 1 条术语人话',
      nodeId: mistake?.nodeId ?? activeNode?.id,
    },
    {
      duration: '20m',
      label: '20 分钟专注块',
      task: lowEnergy
        ? `低负荷温习「${activeNode?.title ?? domain.name}」并记录断点`
        : activeNode
          ? `推进「${activeNode.title}」核心步骤 + 1 道即时自检`
          : `完成 ${domain.name} 1 个薄弱节点`,
      nodeId: activeNode?.id,
    },
    {
      duration: '45m+',
      label: '45 分钟深度块',
      task: lowEnergy
        ? '建议拆成 2 个 15 分钟块，中间离线休息 5 分钟'
        : activeNode
          ? `打穿「${activeNode.title}」并做变式迁移 + 复盘落库`
          : `系统推进 ${domain.name} 2 个连续节点 + 测验验收`,
      nodeId: activeNode?.id,
    },
  ];
}

function stripBoardDataUrls(board?: TeachingBoard): TeachingBoard | undefined {
  if (!board) return undefined;
  return {
    ...board,
    visuals: board.visuals.map(({ imageDataUrl: _ignored, ...rest }) => rest),
  };
}

export class StoreManager {
  public readonly dataDir: string;
  public readonly storePath: string;
  public readonly backupPath: string;
  private readonly seedIfEmpty: boolean;
  private cache: AppStore | null = null;
  private cachedMtimeMs = -1;

  constructor(dataDir: string, options?: { seedIfEmpty?: boolean }) {
    this.dataDir = dataDir;
    this.storePath = path.join(dataDir, 'store.json');
    this.backupPath = path.join(dataDir, 'store.json.bak');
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
      // Primary file corrupted -> fallback to .bak
      const backup = this.tryReadFile(this.backupPath);
      if (backup) {
        this.writeAtomicFile(backup, false);
        return structuredClone(backup);
      }
    } else if (fs.existsSync(this.backupPath)) {
      const backup = this.tryReadFile(this.backupPath);
      if (backup) {
        this.writeAtomicFile(backup, false);
        return structuredClone(backup);
      }
    }

    const initial = this.seedIfEmpty ? createDemoSeedStore() : createEmptyStore();
    this.save(initial);
    return structuredClone(initial);
  }

  private writeAtomicFile(store: AppStore, updateBackup: boolean): void {
    fs.mkdirSync(this.dataDir, { recursive: true });

    if (updateBackup && fs.existsSync(this.storePath)) {
      const existing = this.tryReadFile(this.storePath);
      if (existing) {
        const bakTmp = `${this.backupPath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(bakTmp, JSON.stringify(existing, null, 2), 'utf8');
        fs.renameSync(bakTmp, this.backupPath);
      }
    }

    const tmpPath = `${this.storePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}`;
    const payload = JSON.stringify(store, null, 2);
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, this.storePath);

    const st = fs.statSync(this.storePath);
    this.cache = structuredClone(store);
    this.cachedMtimeMs = st.mtimeMs;
  }

  public save(store: AppStore): void {
    this.writeAtomicFile(store, true);
  }

  public mutate<T>(fn: (store: AppStore) => T): T {
    const store = this.load();
    const result = fn(store);
    this.save(store);
    return result;
  }

  public getFullState(now = new Date()) {
    const store = this.load();
    const globalStats = computeGlobalStats(store, now);
    const activeDomain =
      store.domains.find((d) => d.id === store.activeDomainId) ?? store.domains[0] ?? null;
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
      })),
    };

    const feishuStatus = loadFeishuStatus(this.dataDir);
    const timeCapsules = buildTimeCapsules(activeDomain, globalStats.latestAttention?.score ?? null);

    return {
      store: uiStore,
      activeDomainId: activeDomain?.id ?? null,
      globalStats,
      domainStats,
      feishuStatus,
      timeCapsules,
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
        pendingProposals: store.profile.profileProposals.filter((p) => p.status === 'pending'),
      },
      latestAttention: globalStats.latestAttention,
      attentionAdvice: globalStats.attentionAdvice,
      streakDays: globalStats.streakDays,
      resumeSnapshot: store.resumeSnapshot ?? null,
      timeMode: store.profile.focusProfile.timeMode ?? 'flexible',
      timeCapsules: buildTimeCapsules(targetDomain, globalStats.latestAttention?.score ?? null),
      domains: domainSummaries,
      activeDomain: null,
    };

    if (targetDomain) {
      const stats = computeDomainStats(targetDomain, globalStats.latestAttention?.score ?? null, now);
      const activeObj: Record<string, unknown> = {
        id: targetDomain.id,
        name: targetDomain.name,
        icon: targetDomain.icon,
        goal: targetDomain.goal,
        archetype: targetDomain.archetype,
        secondaryArchetypes: targetDomain.secondaryArchetypes ?? [],
        strategyOverride: targetDomain.strategyOverride ?? null,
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
      if (patch.focusProfile) {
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
        const next = computeNextReview(node.reviewIntervalDays, node.ease, node.masteryLevel, now);
        node.reviewIntervalDays = next.reviewIntervalDays;
        node.ease = next.ease;
        node.nextReviewAt = next.nextReviewAt;
      }
      if (args.status) node.status = args.status;
      if (typeof args.notes === 'string') node.notes = args.notes;
      node.updatedAt = now.toISOString();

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
        const rev = computeNextReview(node.reviewIntervalDays, node.ease, quality, now);
        node.reviewIntervalDays = rev.reviewIntervalDays;
        node.ease = rev.ease;
        node.nextReviewAt = rev.nextReviewAt;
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
        const targetMastery = Math.max(node.masteryLevel, log.feltScore);
        node.masteryLevel = Math.min(5, targetMastery);
        node.status = node.masteryLevel >= 4 ? 'mastered' : 'learning';
        const rev = computeNextReview(node.reviewIntervalDays, node.ease, log.feltScore, now);
        node.reviewIntervalDays = rev.reviewIntervalDays;
        node.ease = rev.ease;
        node.nextReviewAt = rev.nextReviewAt;
        node.updatedAt = now.toISOString();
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
    kind: 'domain' | 'decomposition' | 'quiz' | 'drill';
    domainId?: string;
    payload: Record<string, unknown>;
  }) {
    return this.mutate((store) => {
      const nowIso = new Date().toISOString();
      const payload = args.payload ?? {};

      if (args.kind === 'domain') {
        const name = String(payload.name ?? '').trim();
        if (!name) throw new Error('kind=domain 需要 payload.name');
        const requestedId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : '';
        const existing = store.domains.find((d) => (requestedId && d.id === requestedId) || d.name === name);
        if (existing) {
          if (typeof payload.goal === 'string') existing.goal = payload.goal;
          if (typeof payload.icon === 'string') existing.icon = payload.icon;
          if (typeof payload.archetype === 'string') existing.archetype = payload.archetype as LearningDomain['archetype'];
          existing.updatedAt = nowIso;
          store.activeDomainId = existing.id;
          return { action: 'switched', domainId: existing.id, name: existing.name };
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
          nodes: [],
          drills: [],
          quizzes: [],
          mistakes: [],
          sessions: [],
        };
        store.domains.push(created);
        store.activeDomainId = id;
        return { action: 'created', domainId: id, name: created.name };
      }

      const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
      if (!domain) throw new Error('找不到目标学习领域，请先使用 kind=domain 创建或指定有效的 domainId');

      if (args.kind === 'decomposition') {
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
            parentId: n.parentId,
            dependsOn: Array.isArray(n.dependsOn) ? n.dependsOn : [],
            status: n.status ?? 'todo',
            masteryLevel: typeof n.masteryLevel === 'number' ? Math.max(0, Math.min(5, n.masteryLevel)) : 0,
            difficultyKind: n.difficultyKind ?? 'easy-once-seen',
            reviewIntervalDays: typeof n.reviewIntervalDays === 'number' ? n.reviewIntervalDays : 1,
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

  public commitLearningUpdate(args: {
    domainId?: string;
    nodeUpdates?: Array<{ nodeId: string; masteryLevel?: number; status?: NodeStatus; notes?: string }>;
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
    boardUpdate?: {
      mainlineGoal?: string;
      mainlineNodeId?: string;
      notes?: Array<{ title?: string; content: string; kind?: BoardNoteKind }>;
      addNote?: { title?: string; content: string; kind?: BoardNoteKind };
      clearNotes?: boolean;
      activeProblem?: Omit<BoardProblem, 'updatedAt'> & { updatedAt?: string };
      addVisual?: {
        id?: string;
        title: string;
        imagePath: string;
        caption?: string;
      };
      clearProblem?: boolean;
      clearVisuals?: boolean;
    };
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
        for (const u of args.nodeUpdates) {
          const node = targetDomain.nodes.find((n) => n.id === u.nodeId);
          if (!node) continue;
          if (typeof u.masteryLevel === 'number') {
            node.masteryLevel = Math.max(0, Math.min(5, Math.round(u.masteryLevel)));
            const rev = computeNextReview(node.reviewIntervalDays, node.ease, node.masteryLevel, now);
            node.reviewIntervalDays = rev.reviewIntervalDays;
            node.ease = rev.ease;
            node.nextReviewAt = rev.nextReviewAt;
          }
          if (u.status) node.status = u.status;
          if (typeof u.notes === 'string') node.notes = u.notes;
          node.updatedAt = nowIso;
          count++;
        }
        summary.updatedNodes = count;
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

      if (targetDomain && args.boardUpdate) {
        const bu = args.boardUpdate;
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
            .map((n): BoardNote => ({
              id: genId('note'),
              ...(n.title ? { title: String(n.title).trim() } : {}),
              content: String(n.content).trim(),
              kind: n.kind ?? 'concept',
              createdAt: nowIso,
            }));
        } else if (bu.addNote && bu.addNote.content && bu.addNote.content.trim()) {
          const nextNote: BoardNote = {
            id: genId('note'),
            ...(bu.addNote.title ? { title: String(bu.addNote.title).trim() } : {}),
            content: String(bu.addNote.content).trim(),
            kind: bu.addNote.kind ?? 'concept',
            createdAt: nowIso,
          };
          board.notes = [...(board.notes ?? []), nextNote].slice(-MAX_BOARD_NOTES);
        }
        if (bu.clearProblem) {
          delete board.activeProblem;
        } else if (bu.activeProblem && bu.activeProblem.stem) {
          board.activeProblem = {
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
        summary.boardUpdated = true;
      }

      return summary;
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

  public clearBoard(
    target: 'notes' | 'problem' | 'visuals' | 'all' = 'all',
    domainId?: string
  ) {
    return this.mutate((store) => {
      const domain = store.domains.find((d) => d.id === (domainId ?? store.activeDomainId));
      if (!domain) return { cleared: false };
      if (!domain.teachingBoard) return { cleared: true };
      if (target === 'notes' || target === 'all') {
        domain.teachingBoard.notes = [];
      }
      if (target === 'problem' || target === 'all') {
        delete domain.teachingBoard.activeProblem;
      }
      if (target === 'visuals' || target === 'all') {
        domain.teachingBoard.visuals = [];
      }
      domain.teachingBoard.updatedAt = new Date().toISOString();
      domain.updatedAt = domain.teachingBoard.updatedAt;
      return { cleared: true, target };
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
