import type { StoreManager } from '../store.ts';
import { parseBoardUpdateInput } from '../store/bookkeeping.ts';
import type {
  AttentionTrigger,
  DifficultyKind,
  LearnerProfile,
  NodeStatus,
  NodeTier,
  ProblemStatus,
  StageKind,
  TrickCard,
} from '../types.ts';
import { errResult, okResult, type ToolCallResult } from './definitions.ts';

export function handleModelToolCall(
  store: StoreManager,
  name: string,
  args: Record<string, unknown>
): ToolCallResult | null {
  switch (name) {
    case 'open_enkyklios': {
      const requestedDomainId = typeof args.domainId === 'string' ? args.domainId : undefined;
      const tab =
        args.tab === 'practice' || args.tab === 'profile' || args.tab === 'roadmap'
          ? args.tab
          : 'roadmap';
      if (requestedDomainId) {
        const exists = store.load().domains.some((d) => d.id === requestedDomainId);
        if (exists) {
          store.switchOrCreateDomain({ action: 'switch', domainId: requestedDomainId });
        }
      }
      const parsedBoard = parseBoardUpdateInput(args.boardUpdate);
      let boardUpdated = false;
      const warnings = [...parsedBoard.warnings];
      if (parsedBoard.value) {
        const res = store.commitLearningUpdate({
          domainId: requestedDomainId,
          boardUpdate: parsedBoard.value,
        });
        boardUpdated = Boolean(res.boardUpdated);
        if (Array.isArray(res.warnings)) {
          for (const w of res.warnings) {
            if (typeof w === 'string' && !warnings.includes(w)) {
              warnings.push(w);
            }
          }
        }
      }
      const state = store.getFullState();
      const active = state.store.domains.find((d) => d.id === state.activeDomainId) ?? null;
      const actionPrefix = boardUpdated
        ? '已写入板书并唤起/刷新 Enkyklios 随堂白板'
        : '已打开 Enkyklios 随堂白板';
      const warningSuffix = warnings.length > 0 ? `（提醒：${warnings.join('；')}）` : '';
      const summaryText = active
        ? `${actionPrefix}（当前领域：${active.icon} ${active.name}，掌握度 ${state.domainStats?.masteryPercent ?? 0}%，板书 ${active.teachingBoard?.notes?.length ?? 0} 条，图示 ${active.teachingBoard?.visuals?.length ?? 0} 张，最新注意力 ${state.globalStats.latestAttention?.score ?? '-'}/10，待确认建议 ${state.globalStats.pendingProposalsCount} 条）。${warningSuffix}`
        : `${actionPrefix}（当前为空状态，可在面板点击「开始学一门新东西」或「加载示例先看看」）。${warningSuffix}`;
      return okResult(summaryText, {
        initialTab: tab,
        activeDomainId: state.activeDomainId,
        boardUpdated,
        ...(warnings.length > 0 ? { warnings } : {}),
        summary: {
          domainName: active?.name ?? null,
          masteryPercent: state.domainStats?.masteryPercent ?? 0,
          boardNotesCount: active?.teachingBoard?.notes?.length ?? 0,
          boardVisualsCount: active?.teachingBoard?.visuals?.length ?? 0,
          latestScore: state.globalStats.latestAttention?.score ?? null,
          pendingProposalsCount: state.globalStats.pendingProposalsCount,
        },
      });
    }

    case 'get_learning_context': {
      const requestedDomainId = typeof args.domainId === 'string' ? args.domainId : undefined;
      const ctxOptions = {
        includeBarrierMap: args.includeBarrierMap !== false,
        includeRoadmap: args.includeRoadmap !== false,
        includeQuizMeta: args.includeQuizMeta !== false,
      };
      let ctx = store.buildModelContext(requestedDomainId, ctxOptions);
      const activeDomain = ctx.activeDomain as { id?: string } | null;
      const boardStatus = ctx.boardStatus as { state?: string } | undefined;
      if (
        process.env.ENKYKLIOS_DISABLE_AUTO_SYNC !== '1' &&
        activeDomain?.id &&
        (boardStatus?.state === 'empty' || boardStatus?.state === 'stale')
      ) {
        const syncRes = store.syncActiveNodeToBoard(activeDomain.id);
        if (syncRes.synced) {
          ctx = store.buildModelContext(activeDomain.id, ctxOptions);
        }
      }
      return okResult(JSON.stringify(ctx, null, 2), ctx);
    }

    case 'save_learning_plan': {
      const kind = args.kind as
        | 'domain'
        | 'concept_map'
        | 'decomposition'
        | 'quiz'
        | 'drill'
        | 'trick'
        | 'problem_map';
      if (!['domain', 'concept_map', 'decomposition', 'quiz', 'drill', 'trick', 'problem_map'].includes(kind)) {
        return errResult(`不支持的 kind: ${String(args.kind)}`);
      }
      const payload = (args.payload ?? {}) as Record<string, unknown>;
      const items = Array.isArray(args.items)
        ? (args.items as Array<Record<string, unknown>>)
        : undefined;
      const res = store.saveLearningPlan({
        kind,
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        items,
        payload,
      });
      return okResult(
        `规划写入成功（kind=${kind}）：${JSON.stringify(res)}`,
        res as Record<string, unknown>
      );
    }

    case 'commit_learning_update': {
      const parsedBoard = parseBoardUpdateInput(args.boardUpdate);
      const res = store.commitLearningUpdate({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        nodeUpdates: args.nodeUpdates as Array<{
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
        }>,
        session: args.session as {
          durationMinutes?: number;
          nodeIds?: string[];
          takeaways?: string[];
          stuckPoints?: string[];
          nextRecommendation?: string;
        },
        attentionSample: args.attentionSample as {
          score: number;
          trigger?: AttentionTrigger;
          nodeId?: string;
          elapsedMinutes?: number;
          difficultyKind?: DifficultyKind;
          note?: string;
        },
        resumeSnapshot: args.resumeSnapshot as {
          nodeId?: string;
          stuckAt: string;
          nextStep: string;
        },
        clearResumeSnapshot: Boolean(args.clearResumeSnapshot),
        profileProposal: args.profileProposal as {
          field?: string;
          suggestedValue?: unknown;
          reason: string;
          evidence: string;
        },
        boardUpdate: parsedBoard.value,
        trickAdditions: args.trickAdditions as Array<Partial<TrickCard>> | undefined,
        problemUpdates: args.problemUpdates as
          | Array<{
              id: string;
              title?: string;
              status?: ProblemStatus;
              isCorrect?: boolean;
              errorReason?: string;
              incrementAttempts?: boolean;
            }>
          | undefined,
        initialOnboarding: args.initialOnboarding as Partial<LearnerProfile>,
      });
      if (parsedBoard.warnings.length > 0) {
        const existingWarnings = Array.isArray(res.warnings) ? (res.warnings as string[]) : [];
        for (const w of parsedBoard.warnings) {
          if (!existingWarnings.includes(w)) {
            existingWarnings.push(w);
          }
        }
        res.warnings = existingWarnings;
      }
      return okResult(`学习进度已落库：${JSON.stringify(res)}`, res);
    }

    default:
      return null;
  }
}
