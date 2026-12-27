import type { StoreManager } from './store.ts';
import type {
  Archetype,
  AttentionTrigger,
  DifficultyKind,
  ErrorReason,
  LearnerProfile,
  NodeStatus,
} from './types.ts';

export const APP_RESOURCE_URI = 'ui://enkyklios/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

export interface ToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const APP_ONLY_META = { ui: { visibility: ['app'] } };

const ARCHETYPE_ENUM: Archetype[] = [
  'formal-deductive',
  'conceptual-system',
  'memory-linguistic',
  'procedural-build',
  'creative-expression',
  'embodied-practice',
];

const TRIGGER_ENUM: AttentionTrigger[] = [
  'session-start',
  'scheduled',
  'struggle-detected',
  'switch-away',
  'manual',
  'session-end',
];

const ERROR_REASON_ENUM: ErrorReason[] = [
  '概念混淆',
  '推导断层',
  '记忆模糊',
  '审题粗心',
  '动作代偿',
];

const BOARD_UPDATE_SCHEMA = {
  type: 'object',
  description:
    '实时同步侧边栏「随堂白板」——像真老师写黑板一样精炼清晰！所有数学/化学公式与矩阵必须使用标准 LaTeX（行内 `$...$`，块级矩阵/推导 `$$...$$`），严禁写 `[[1,1],[0,-1]]` 或空格对齐伪矩阵。用 `**加粗**` 标关键词，每屏保持 2-4 块核心板书。',
  properties: {
    mainlineGoal: { type: 'string', description: '当前主线目标（一句话）' },
    mainlineNodeId: { type: 'string', description: '当前主线对应的节点 ID' },
    notes: {
      type: 'array',
      description: '整批替换当前黑板板书要点（最多保留最近 6 条，最适合每步更新黑板）',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          content: { type: 'string' },
          kind: { type: 'string', enum: ['formula', 'concept', 'step', 'warning'] },
        },
        required: ['content'],
      },
    },
    addNote: {
      type: 'object',
      description: '向黑板追加一条板书要点（最多保留最近 6 条）',
      properties: {
        title: { type: 'string' },
        content: { type: 'string' },
        kind: { type: 'string', enum: ['formula', 'concept', 'step', 'warning'] },
      },
      required: ['content'],
    },
    clearNotes: { type: 'boolean' },
    activeProblem: {
      type: 'object',
      description: '当前正在讲解的题目卡片',
      properties: {
        title: { type: 'string' },
        stem: { type: 'string' },
        constants: { type: 'array', items: { type: 'string' } },
        currentStep: { type: 'string' },
      },
      required: ['stem'],
    },
    addVisual: {
      type: 'object',
      description: '向白板追加一张本地图示（自动去重并最多保留最近 4 张）',
      properties: {
        title: { type: 'string' },
        imagePath: { type: 'string' },
        caption: { type: 'string' },
      },
      required: ['title', 'imagePath'],
    },
    clearProblem: { type: 'boolean' },
    clearVisuals: { type: 'boolean' },
  },
};

type BoardUpdateArg = {
  mainlineGoal?: string;
  mainlineNodeId?: string;
  notes?: Array<{
    title?: string;
    content: string;
    kind?: 'formula' | 'concept' | 'step' | 'warning';
  }>;
  addNote?: {
    title?: string;
    content: string;
    kind?: 'formula' | 'concept' | 'step' | 'warning';
  };
  clearNotes?: boolean;
  activeProblem?: {
    title: string;
    stem: string;
    constants?: string[];
    currentStep?: string;
  };
  addVisual?: {
    title: string;
    imagePath: string;
    caption?: string;
  };
  clearProblem?: boolean;
  clearVisuals?: boolean;
};

// STRICTLY 4 model-visible tools + 14 app-only tools
export const TOOL_DEFINITIONS: ToolDef[] = [
  // ========================
  // 4 MODEL-VISIBLE TOOLS
  // ========================
  {
    name: 'open_enkyklios',
    title: 'Enkyklios',
    description:
      '写板书并自动唤起/刷新侧边栏「Enkyklios」实时随堂白板（aux_pane）。讲新概念、列公式、推步骤、讲例题或用 matplotlib 出图时，直接调用 open_enkyklios(boardUpdate=...) 即可一步完成写板书 + 自动打开/刷新白板。空参数返回当前学习概览。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string', description: '可选：指定要展示或写入板书的学习领域 ID' },
        tab: {
          type: 'string',
          enum: ['roadmap', 'practice', 'profile'],
          description: '可选：兼容旧参数的视图提示',
        },
        boardUpdate: BOARD_UPDATE_SCHEMA,
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: APP_RESOURCE_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Enkyklios' },
          { type: 'global', title: 'Enkyklios' },
        ],
      },
    },
  },
  {
    name: 'get_learning_context',
    title: '读取学习上下文',
    description:
      '按需读取学习画像（含 focusProfile 与待确认建议）、最新注意力分与 4 档策略、断点快照 resumeSnapshot、当前领域破壁卡、路线图摘要与待复习薄弱点。严格防剧透：不返回测验标准答案与解析。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string', description: '可选：指定领域 ID，默认读取当前激活领域' },
        includeBarrierMap: { type: 'boolean', description: '是否包含破壁卡（默认 true）' },
        includeRoadmap: { type: 'boolean', description: '是否包含路线图节点（默认 true）' },
        includeQuizMeta: { type: 'boolean', description: '是否包含无答案的测验题摘要（默认 true）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'save_learning_plan',
    title: '保存学习规划',
    description:
      '统一规划写入工具：按 kind 分发创建/切换领域（domain）、写入破壁卡+第一性原理+阶段路线图（decomposition）、批量写入测验题（quiz）、写入辅助训练卡（drill）。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['domain', 'decomposition', 'quiz', 'drill'],
          description: '写入类型',
        },
        domainId: { type: 'string', description: '可选：目标领域 ID，默认当前激活领域' },
        payload: {
          type: 'object',
          description:
            '结构化内容：domain={name,icon?,goal?,archetype,secondaryArchetypes?}; decomposition={barrierMap?,firstPrinciples?,nodes?,replaceNodes?}; quiz={questions:[{type,nodeId,question,options?,answer,explanation}]}; drill={drills:[{nodeId,title,targetSkill,steps,setsOrDuration,regression,progression,selfCheckRubric}]}',
        },
      },
      required: ['kind', 'payload'],
      additionalProperties: false,
    },
  },
  {
    name: 'commit_learning_update',
    title: '提交学习落库',
    description:
      '统一落库与实时白板同步工具：侧边栏是实时随堂黑板——讲新概念、推公式、讲例题、标易错点或用 matplotlib 画图时，必须在本轮同步调用 boardUpdate 将主线目标、板书要点(notes/addNote)、题卡(activeProblem)与图示(addVisual)写上白板；收尾时顺便提交节点进度、复盘、注意力样本、断点与 pending 画像建议。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string', description: '可选：目标领域 ID，默认当前激活领域' },
        nodeUpdates: {
          type: 'array',
          description: '可选：批量更新节点掌握度/状态/笔记',
          items: {
            type: 'object',
            properties: {
              nodeId: { type: 'string' },
              masteryLevel: { type: 'number', minimum: 0, maximum: 5 },
              status: { type: 'string', enum: ['todo', 'learning', 'mastered', 'needs-review'] },
              notes: { type: 'string' },
            },
            required: ['nodeId'],
          },
        },
        session: {
          type: 'object',
          description: '可选：写入一条学习复盘记录',
          properties: {
            durationMinutes: { type: 'number' },
            nodeIds: { type: 'array', items: { type: 'string' } },
            takeaways: { type: 'array', items: { type: 'string' } },
            stuckPoints: { type: 'array', items: { type: 'string' } },
            nextRecommendation: { type: 'string' },
          },
        },
        attentionSample: {
          type: 'object',
          description: '可选：记录一条 1-10 分注意力样本',
          properties: {
            score: { type: 'number', minimum: 1, maximum: 10 },
            trigger: { type: 'string', enum: TRIGGER_ENUM },
            nodeId: { type: 'string' },
            elapsedMinutes: { type: 'number' },
            difficultyKind: { type: 'string', enum: ['easy-once-seen', 'core-hard'] },
            note: { type: 'string' },
          },
          required: ['score'],
        },
        resumeSnapshot: {
          type: 'object',
          description: '可选：保存打断前 10 秒断点快照',
          properties: {
            nodeId: { type: 'string' },
            stuckAt: { type: 'string' },
            nextStep: { type: 'string' },
          },
          required: ['stuckAt', 'nextStep'],
        },
        clearResumeSnapshot: { type: 'boolean', description: '可选：清除现有断点快照' },
        profileProposal: {
          type: 'object',
          description: '可选：向用户提交待审批画像调整建议（状态固定为 pending）',
          properties: {
            field: { type: 'string', description: '如 focusProfile.focusBlockMinutes' },
            suggestedValue: {},
            reason: { type: 'string' },
            evidence: { type: 'string' },
          },
          required: ['reason', 'evidence'],
        },
        boardUpdate: BOARD_UPDATE_SCHEMA,
        initialOnboarding: {
          type: 'object',
          description: '仅当 profile.onboarded === false 时生效的首次建档数据；已建档后会被忽略并提示改用 profileProposal。',
        },
      },
      additionalProperties: false,
    },
  },

  // ========================
  // 14 APP-ONLY TOOLS (0 conversation token cost)
  // ========================
  {
    name: 'app_get_state',
    description: 'UI 专用：拉取完整最新 AppStore 与衍生统计指标。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_switch_domain',
    description: 'UI 专用：切换、新建、归档或重新激活学习领域。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['switch', 'create', 'archive', 'activate'] },
        domainId: { type: 'string' },
        name: { type: 'string' },
        icon: { type: 'string' },
        goal: { type: 'string' },
        archetype: { type: 'string', enum: ARCHETYPE_ENUM },
        secondaryArchetypes: { type: 'array', items: { type: 'string', enum: ARCHETYPE_ENUM } },
      },
      required: ['action'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_save_profile',
    description: 'UI 专用：实时保存学习画像偏好参数。',
    inputSchema: {
      type: 'object',
      properties: {
        profile: { type: 'object' },
      },
      required: ['profile'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_decide_proposal',
    description: 'UI 专用：采纳或忽略 AI 提交的待确认画像建议。',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        decision: { type: 'string', enum: ['accept', 'dismiss'] },
      },
      required: ['proposalId', 'decision'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_update_node',
    description: 'UI 专用：更新路线图节点状态、0-5 掌握度与笔记（自动记录当天心跳）。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        nodeId: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'learning', 'mastered', 'needs-review'] },
        masteryLevel: { type: 'number', minimum: 0, maximum: 5 },
        notes: { type: 'string' },
      },
      required: ['nodeId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_submit_quiz_answer',
    description: 'UI 专用：防剧透提交测验答案，服务端判分、更新掌握度与自动入错题本。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        quizId: { type: 'string' },
        userAnswer: { type: 'string' },
        selfScore: { type: 'number', minimum: 0, maximum: 5 },
        errorReason: { type: 'string', enum: ERROR_REASON_ENUM },
        note: { type: 'string' },
      },
      required: ['quizId', 'userAnswer'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_log_drill',
    description: 'UI 专用：记录一次辅助训练卡（Drill）完成度、体感评分与自检结果。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        drillId: { type: 'string' },
        completed: { type: 'boolean' },
        feltScore: { type: 'number', minimum: 1, maximum: 5 },
        rubricChecked: { type: 'array', items: { type: 'boolean' } },
        note: { type: 'string' },
      },
      required: ['drillId', 'completed', 'feltScore'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_resolve_mistake',
    description: 'UI 专用：更新错题解决状态、错误归因或追加复盘笔记。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        mistakeId: { type: 'string' },
        resolved: { type: 'boolean' },
        errorReason: { type: 'string', enum: ERROR_REASON_ENUM },
        note: { type: 'string' },
      },
      required: ['mistakeId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_record_session',
    description: 'UI 专用：常驻「记录复盘」按钮专用落库接口。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        durationMinutes: { type: 'number' },
        nodeIds: { type: 'array', items: { type: 'string' } },
        takeaways: { type: 'array', items: { type: 'string' } },
        stuckPoints: { type: 'array', items: { type: 'string' } },
        nextRecommendation: { type: 'string' },
      },
      required: ['durationMinutes'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_log_attention',
    description: 'UI 专用：记录 1-10 分注意力快评并可选保存/清除断点快照。',
    inputSchema: {
      type: 'object',
      properties: {
        score: { type: 'number', minimum: 1, maximum: 10 },
        trigger: { type: 'string', enum: TRIGGER_ENUM },
        domainId: { type: 'string' },
        nodeId: { type: 'string' },
        elapsedMinutes: { type: 'number' },
        difficultyKind: { type: 'string', enum: ['easy-once-seen', 'core-hard'] },
        note: { type: 'string' },
        resumeSnapshot: {
          type: 'object',
          properties: {
            nodeId: { type: 'string' },
            stuckAt: { type: 'string' },
            nextStep: { type: 'string' },
          },
          required: ['stuckAt', 'nextStep'],
        },
        clearResumeSnapshot: { type: 'boolean' },
      },
      required: ['score'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_export_report',
    description: 'UI 专用：生成当前领域或全局 Markdown 进度报告。',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['active', 'all'] },
        domainId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_delete_entity',
    description: 'UI 专用：删除领域、测验题、训练卡、错题、会话或注意力样本。',
    inputSchema: {
      type: 'object',
      properties: {
        entityType: {
          type: 'string',
          enum: ['domain', 'quiz', 'drill', 'mistake', 'session', 'attentionSample'],
        },
        id: { type: 'string' },
        domainId: { type: 'string' },
      },
      required: ['entityType', 'id'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_reset_store',
    description: 'UI 专用：一键清空重置学习数据或加载示例体验数据（自动备份旧 store.json 到 .bak）。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['empty', 'demo'] },
      },
      required: ['mode'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_clear_board',
    description: 'UI 专用：清空随堂白板上的板书要点、当前题目卡片、AI 图示或全部内容。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['notes', 'problem', 'visuals', 'all'] },
        domainId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
];

function okResult(text: string, structuredContent?: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

function errResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `错误：${message}` }],
  };
}

export function handleToolCall(
  store: StoreManager,
  name: string,
  args: Record<string, unknown> = {}
) {
  try {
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
        const boardUpdate = args.boardUpdate as BoardUpdateArg | undefined;
        let boardUpdated = false;
        if (boardUpdate && typeof boardUpdate === 'object') {
          const res = store.commitLearningUpdate({
            domainId: requestedDomainId,
            boardUpdate,
          });
          boardUpdated = Boolean(res.boardUpdated);
        }
        const state = store.getFullState();
        const active = state.store.domains.find((d) => d.id === state.activeDomainId) ?? null;
        const actionPrefix = boardUpdated
          ? '已写入板书并唤起/刷新 Enkyklios 随堂白板'
          : '已打开 Enkyklios 随堂白板';
        const summaryText = active
          ? `${actionPrefix}（当前领域：${active.icon} ${active.name}，掌握度 ${state.domainStats?.masteryPercent ?? 0}%，板书 ${active.teachingBoard?.notes?.length ?? 0} 条，图示 ${active.teachingBoard?.visuals?.length ?? 0} 张，最新注意力 ${state.globalStats.latestAttention?.score ?? '-'}/10，待确认建议 ${state.globalStats.pendingProposalsCount} 条）。`
          : `${actionPrefix}（当前为空状态，可在面板点击「开始学一门新东西」或「加载示例先看看」）。`;
        return okResult(summaryText, {
          initialTab: tab,
          activeDomainId: state.activeDomainId,
          boardUpdated,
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
        const ctx = store.buildModelContext(
          typeof args.domainId === 'string' ? args.domainId : undefined,
          {
            includeBarrierMap: args.includeBarrierMap !== false,
            includeRoadmap: args.includeRoadmap !== false,
            includeQuizMeta: args.includeQuizMeta !== false,
          }
        );
        return okResult(JSON.stringify(ctx, null, 2), ctx);
      }

      case 'save_learning_plan': {
        const kind = args.kind as 'domain' | 'decomposition' | 'quiz' | 'drill';
        if (!['domain', 'decomposition', 'quiz', 'drill'].includes(kind)) {
          return errResult(`不支持的 kind: ${String(args.kind)}`);
        }
        const payload = (args.payload ?? {}) as Record<string, unknown>;
        const res = store.saveLearningPlan({
          kind,
          domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
          payload,
        });
        return okResult(
          `规划写入成功（kind=${kind}）：${JSON.stringify(res)}`,
          res as Record<string, unknown>
        );
      }

      case 'commit_learning_update': {
        const res = store.commitLearningUpdate({
          domainId: typeof args.domainId === 'string' ? args.domainId : undefined,
          nodeUpdates: args.nodeUpdates as Array<{
            nodeId: string;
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
          boardUpdate: args.boardUpdate as BoardUpdateArg | undefined,
          initialOnboarding: args.initialOnboarding as Partial<LearnerProfile>,
        });
        return okResult(`学习进度已落库：${JSON.stringify(res)}`, res);
      }

      // ===== APP-ONLY =====
      case 'app_get_state': {
        const state = store.getFullState();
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

      default:
        return errResult(`未知工具: ${name}`);
    }
  } catch (err) {
    return errResult(err instanceof Error ? err.message : String(err));
  }
}
