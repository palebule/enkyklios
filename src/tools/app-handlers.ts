import type { StoreManager } from '../store.ts';
import { importBiliManual, probeBiliRuntimeDeps } from '../bili-ingest.ts';
import {
  generateBiliQrCode,
  getBiliAuthStatus,
  logoutBili,
  pollBiliQrCode,
} from '../bili-auth.ts';
import type {
  Archetype,
  AttentionTrigger,
  BoardNoteKind,
  BoardVideoRef,
  DifficultyKind,
  ErrorReason,
  LearnerProfile,
  NodeStatus,
  ProblemStatus,
  TrickKind,
  TrickStatus,
} from '../types.ts';
import { errResult, okResult, type ToolCallResult } from './definitions.ts';

export async function handleAppToolCall(
  store: StoreManager,
  name: string,
  args: Record<string, unknown>
): Promise<ToolCallResult | null> {
  switch (name) {
    case 'app_get_state': {
      const historySnapshotId =
        typeof args.historySnapshotId === 'string' && args.historySnapshotId.trim().length > 0
          ? args.historySnapshotId.trim()
          : undefined;
      const state = store.getFullState(new Date(), { historySnapshotId });
      return okResult('state loaded', state as unknown as Record<string, unknown>);
    }

    case 'app_switch_domain': {
      const res = store.switchOrCreateDomain({
        action: args.action as 'switch' | 'create' | 'archive' | 'activate',
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        name: typeof args.name === 'string' ? args.name : undefined,
        icon: typeof args.icon === 'string' ? args.icon : undefined,
        goal: typeof args.goal === 'string' ? args.goal : undefined,
        archetype: args.archetype as Archetype | undefined,
        secondaryArchetypes: args.secondaryArchetypes as Archetype[] | undefined,
      });
      return okResult('domain updated', { ...res, state: store.getFullState() });
    }

    case 'app_save_profile': {
      const patch = (args.profile ?? {}) as Partial<LearnerProfile>;
      const res = store.saveProfile(patch);
      return okResult('profile saved', { ...res, state: store.getFullState() });
    }

    case 'app_decide_proposal': {
      const res = store.decideProposal(
        String(args.proposalId ?? ''),
        args.decision === 'accept' ? 'accept' : 'dismiss'
      );
      return okResult(
        args.decision === 'accept' ? '已采纳画像建议并应用' : '已忽略该建议',
        { ...res, state: store.getFullState() }
      );
    }

    case 'app_update_node': {
      const res = store.updateNode({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        nodeId: String(args.nodeId ?? ''),
        status: args.status as NodeStatus | undefined,
        masteryLevel: typeof args.masteryLevel === 'number' ? args.masteryLevel : undefined,
        notes: typeof args.notes === 'string' ? args.notes : undefined,
      });
      return okResult('node updated', { ...res, state: store.getFullState() });
    }

    case 'app_submit_quiz_answer': {
      const res = store.submitQuizAnswer({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        quizId: String(args.quizId ?? ''),
        userAnswer: String(args.userAnswer ?? ''),
        selfScore: typeof args.selfScore === 'number' ? args.selfScore : undefined,
        errorReason: args.errorReason as ErrorReason | undefined,
        note: typeof args.note === 'string' ? args.note : undefined,
      });
      return okResult(
        res.isCorrect ? '回答正确！' : `回答有误，正确答案：${res.correctAnswer}`,
        { result: res, state: store.getFullState() }
      );
    }

    case 'app_log_drill': {
      const res = store.logDrill({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        drillId: String(args.drillId ?? ''),
        completed: Boolean(args.completed),
        feltScore: Number(args.feltScore ?? 3),
        rubricChecked: Array.isArray(args.rubricChecked)
          ? args.rubricChecked.map(Boolean)
          : undefined,
        note: typeof args.note === 'string' ? args.note : undefined,
      });
      return okResult('drill logged', { ...res, state: store.getFullState() });
    }

    case 'app_resolve_mistake': {
      const res = store.resolveMistake({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        mistakeId: String(args.mistakeId ?? ''),
        resolved: typeof args.resolved === 'boolean' ? args.resolved : undefined,
        errorReason: args.errorReason as ErrorReason | undefined,
        note: typeof args.note === 'string' ? args.note : undefined,
      });
      return okResult('mistake updated', { ...res, state: store.getFullState() });
    }

    case 'app_record_session': {
      const res = store.recordSession({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        durationMinutes: Number(args.durationMinutes ?? 20),
        nodeIds: Array.isArray(args.nodeIds) ? args.nodeIds.map(String) : [],
        takeaways: Array.isArray(args.takeaways) ? args.takeaways.map(String) : [],
        stuckPoints: Array.isArray(args.stuckPoints) ? args.stuckPoints.map(String) : [],
        nextRecommendation:
          typeof args.nextRecommendation === 'string' ? args.nextRecommendation : '',
        source: 'ui',
      });
      return okResult('session recorded', { ...res, state: store.getFullState() });
    }

    case 'app_log_attention': {
      const res = store.logAttention({
        score: Number(args.score ?? 5),
        trigger: args.trigger as AttentionTrigger | undefined,
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        nodeId: typeof args.nodeId === 'string' ? args.nodeId : undefined,
        elapsedMinutes: typeof args.elapsedMinutes === 'number' ? args.elapsedMinutes : undefined,
        difficultyKind: args.difficultyKind as DifficultyKind | undefined,
        note: typeof args.note === 'string' ? args.note : undefined,
        resumeSnapshot: args.resumeSnapshot as
          | { nodeId?: string; stuckAt: string; nextStep: string }
          | undefined,
        clearResumeSnapshot: Boolean(args.clearResumeSnapshot),
      });
      return okResult(res.advice.restAction, { ...res, state: store.getFullState() });
    }

    case 'app_export_report': {
      const scope = args.scope === 'all' ? 'all' : 'active';
      const markdown = store.exportReport(
        scope,
        typeof args.domainId === 'string' ? args.domainId : undefined
      );
      return okResult(markdown, { scope, markdown });
    }

    case 'app_delete_entity': {
      const res = store.deleteEntity({
        entityType: args.entityType as
          | 'domain'
          | 'quiz'
          | 'drill'
          | 'mistake'
          | 'session'
          | 'attentionSample',
        id: String(args.id ?? ''),
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
      });
      return okResult('entity deleted', { ...res, state: store.getFullState() });
    }

    case 'app_reset_store': {
      const mode = args.mode === 'demo' ? 'demo' : 'empty';
      const res = store.resetStore(mode);
      return okResult(
        mode === 'demo' ? '已加载示例数据' : '已清空重置为初始空状态',
        { ...res, state: store.getFullState() }
      );
    }

    case 'app_clear_board': {
      const target =
        args.target === 'notes' || args.target === 'problem' || args.target === 'visuals'
          ? args.target
          : 'all';
      const res = store.clearBoard(
        target,
        typeof args.domainId === 'string' ? args.domainId : undefined
      );
      return okResult('board cleared', { ...res, state: store.getFullState() });
    }

    case 'app_archive_board': {
      const res = store.archiveBoard({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        clearAfter: args.clearAfter !== false,
        title: typeof args.title === 'string' ? args.title : undefined,
      });
      return okResult(res.archived ? 'board archived' : 'board empty', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_delete_board_history': {
      const res = store.deleteBoardHistory({
        snapshotId: String(args.snapshotId ?? ''),
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
      });
      return okResult(res.deleted ? 'history deleted' : 'history not found', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_pull_latest_feishu_photo': {
      const res = store.pullLatestFeishuPhoto(
        typeof args.domainId === 'string' ? args.domainId : undefined
      );
      return okResult(res.pulled ? `已拉取飞书照片：${res.filename}` : res.message ?? '收件箱暂无飞书照片', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_sync_active_node_to_board': {
      const res = store.syncActiveNodeToBoard(
        typeof args.domainId === 'string' ? args.domainId : undefined,
        typeof args.nodeId === 'string' ? args.nodeId : undefined
      );
      return okResult(res.synced ? `已同步节点：${res.nodeTitle}` : res.message ?? '暂无可同步节点', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_save_trick': {
      const res = store.saveTrick({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        id: typeof args.id === 'string' ? args.id : undefined,
        nodeId: typeof args.nodeId === 'string' ? args.nodeId : undefined,
        kind: args.kind as TrickKind | undefined,
        title: typeof args.title === 'string' ? args.title : undefined,
        oneLiner: typeof args.oneLiner === 'string' ? args.oneLiner : undefined,
        detail: typeof args.detail === 'string' ? args.detail : undefined,
        boundary: typeof args.boundary === 'string' ? args.boundary : undefined,
        source: typeof args.source === 'string' ? args.source : undefined,
        pinned: typeof args.pinned === 'boolean' ? args.pinned : undefined,
        status: args.status as TrickStatus | undefined,
        videoRef: args.videoRef as BoardVideoRef | undefined,
      });
      return okResult(res.created ? 'trick created' : 'trick updated', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_delete_trick': {
      const res = store.deleteTrick({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        trickId: String(args.trickId ?? ''),
      });
      return okResult(res.deleted ? 'trick deleted' : 'trick not found', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_pin_trick_to_board': {
      const res = store.pinTrickToBoard({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        trickId: String(args.trickId ?? ''),
      });
      return okResult('trick pinned to board', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_import_bili': {
      const snapshot = store.load();
      const targetDomainId =
        typeof args.domainId === 'string' && args.domainId.trim()
          ? args.domainId.trim()
          : snapshot.activeDomainId;
      const targetDomain = snapshot.domains.find((d) => d.id === targetDomainId);
      const explicitNodeId =
        typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : undefined;
      const activeNode =
        targetDomain?.nodes.find((n) => n.id === explicitNodeId) ??
        targetDomain?.nodes.find((n) => n.status === 'learning') ??
        targetDomain?.nodes.find((n) => n.status === 'needs-review') ??
        targetDomain?.nodes.find((n) => n.status === 'todo') ??
        targetDomain?.nodes[0];
      const resolvedNodeId = explicitNodeId ?? activeNode?.id;
      const topicKeywords = activeNode?.title
        ? activeNode.title
            .split(/[\s、，,。:：/()（）]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const res = await importBiliManual(store.dataDir, {
        bvidOrUrl: String(args.bvidOrUrl ?? ''),
        timeRange: typeof args.timeRange === 'string' ? args.timeRange : undefined,
        nodeId: resolvedNodeId,
        topicKeywords,
      });
      return okResult(
        res.imported
          ? `bili imported (${res.digest?.sourceKind ?? 'unknown'})`
          : res.error ?? 'bili import failed',
        {
          ...res,
          state: store.getFullState(),
        }
      );
    }

    case 'app_bili_auth': {
      const action = String(args.action ?? '');
      if (action === 'status') {
        const auth = getBiliAuthStatus(store.dataDir);
        const deps = await probeBiliRuntimeDeps();
        return okResult(auth.loggedIn ? `bili logged in as ${auth.uname || 'user'}` : 'bili logged out', {
          auth,
          deps,
        });
      }
      if (action === 'qr_start') {
        const qr = await generateBiliQrCode();
        return okResult('bili qr generated', { ...qr });
      }
      if (action === 'qr_poll') {
        const qrcodeKey = typeof args.qrcodeKey === 'string' ? args.qrcodeKey : '';
        const poll = await pollBiliQrCode(store.dataDir, qrcodeKey);
        const deps = poll.status === 'confirmed' ? await probeBiliRuntimeDeps() : undefined;
        return okResult(`bili qr ${poll.status}: ${poll.message}`, {
          ...poll,
          ...(deps ? { deps } : {}),
        });
      }
      if (action === 'logout') {
        logoutBili(store.dataDir);
        const auth = getBiliAuthStatus(store.dataDir);
        const deps = await probeBiliRuntimeDeps();
        return okResult('bili logged out', { auth, deps });
      }
      return errResult(`未知 B 站登录操作: ${action}`);
    }

    case 'app_problem_map': {
      const action = String(args.action ?? '');
      const domainId = typeof args.domainId === 'string' ? args.domainId : undefined;
      const problemId = String(args.problemId ?? '');
      if (!problemId) {
        return errResult('缺少 problemId');
      }
      if (action === 'load_to_board') {
        const res = store.loadProblemToBoard({ domainId, problemId });
        return okResult('problem loaded to board', {
          ...res,
          state: store.getFullState(),
        });
      }
      if (action === 'update_status') {
        const status = args.status as ProblemStatus;
        const res = store.updateProblemStatus({
          domainId,
          problemId,
          status,
          errorReason: typeof args.errorReason === 'string' ? args.errorReason : undefined,
        });
        return okResult('problem status updated', {
          ...res,
          state: store.getFullState(),
        });
      }
      if (action === 'delete') {
        const res = store.deleteProblemMapItem({ domainId, problemId });
        return okResult(res.deleted ? 'problem deleted' : 'problem not found', {
          ...res,
          state: store.getFullState(),
        });
      }
      return errResult(`未知考点题库操作: ${action}`);
    }

    case 'app_snooze_warmup': {
      const rawTargets = Array.isArray(args.targets) ? args.targets : undefined;
      const targets = rawTargets
        ? rawTargets
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
            .map((t) => ({
              targetKind: t.targetKind === 'node' ? ('node' as const) : ('problem' as const),
              targetId: typeof t.targetId === 'string' ? t.targetId : '',
            }))
            .filter((t) => t.targetId.trim().length > 0)
        : undefined;
      const res = store.snoozeWarmup({
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        targets,
        snoozeDays: typeof args.snoozeDays === 'number' ? args.snoozeDays : undefined,
      });
      return okResult('warmup snoozed', {
        ...res,
        state: store.getFullState(),
      });
    }

    case 'app_update_board_note': {
      const action = args.action as 'add' | 'update' | 'delete';
      const res = store.updateBoardNote({
        action,
        domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
        noteId: typeof args.noteId === 'string' ? args.noteId : undefined,
        title: typeof args.title === 'string' ? args.title : undefined,
        content: typeof args.content === 'string' ? args.content : undefined,
        kind: args.kind as BoardNoteKind | undefined,
      });
      return okResult(`board note ${res.action}`, {
        ...res,
        state: store.getFullState(),
      });
    }

    default:
      return null;
  }
}
