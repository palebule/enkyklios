import type {
  Archetype,
  AttentionTrigger,
  ErrorReason,
} from '../types.ts';

export const APP_RESOURCE_URI = 'ui://enkyklios/app.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

export interface ToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export type ToolCallResult = {
  isError?: boolean;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
};

export function okResult(text: string, structuredContent?: Record<string, unknown>): ToolCallResult {
  return {
    content: [{ type: 'text' as const, text }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

export function errResult(message: string): ToolCallResult {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `错误：${message}` }],
  };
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

const VIDEO_REF_SCHEMA = {
  type: 'object',
  description: '关联 B 站原片空降定位',
  properties: {
    bvid: { type: 'string', pattern: '^BV[0-9A-Za-z]{10}$', maxLength: 16 },
    page: { type: 'number', minimum: 1, maximum: 500 },
    startSec: { type: 'number', minimum: 0 },
    endSec: { type: 'number', minimum: 0 },
    title: { type: 'string', maxLength: 120 },
    author: { type: 'string', maxLength: 60 },
  },
  required: ['bvid', 'startSec'],
};

const BOARD_NOTE_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', maxLength: 60 },
    content: { type: 'string', maxLength: 2000 },
    kind: { type: 'string', enum: ['formula', 'concept', 'step', 'warning', 'trick'] },
    videoRef: VIDEO_REF_SCHEMA,
  },
  required: ['content'],
};

const BOARD_UPDATE_SCHEMA = {
  type: 'object',
  description:
    '同步侧边栏独立大黑板：每屏 2–4 块，`**加粗**` 标关键词，公式/矩阵一律标准 LaTeX（`$...$`/`$$...$$`）。',
  properties: {
    mainlineGoal: { type: 'string', maxLength: 120 },
    mainlineNodeId: { type: 'string', maxLength: 80 },
    notes: {
      type: 'array',
      maxItems: 6,
      description: '整批替换当前板书（最多 6 块，自动归档旧页）',
      items: BOARD_NOTE_ITEM_SCHEMA,
    },
    addNote: {
      ...BOARD_NOTE_ITEM_SCHEMA,
      description: '追加单条板书',
    },
    clearNotes: { type: 'boolean' },
    activeProblem: {
      type: 'object',
      description: '当前例题卡片（防剧透，仅传题干与进度）',
      properties: {
        problemId: { type: 'string', maxLength: 80 },
        title: { type: 'string', maxLength: 100 },
        stem: { type: 'string', maxLength: 2000 },
        constants: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 120 } },
        currentStep: { type: 'string', maxLength: 200 },
      },
      required: ['stem'],
    },
    addVisual: {
      type: 'object',
      description: '追加本地图示（最多保留 12 张）',
      properties: {
        title: { type: 'string', maxLength: 80 },
        imagePath: { type: 'string', maxLength: 500 },
        caption: { type: 'string', maxLength: 200 },
      },
      required: ['title', 'imagePath'],
    },
    clearProblem: { type: 'boolean' },
    clearVisuals: { type: 'boolean' },
  },
};

// STRICTLY 4 model-visible tools + 26 app-only tools
export const TOOL_DEFINITIONS: ToolDef[] = [
  // ========================
  // 4 MODEL-VISIBLE TOOLS
  // ========================
  {
    name: 'open_enkyklios',
    title: 'Enkyklios',
    description:
      '写板书并唤起/刷新侧边栏「Enkyklios」独立大黑板（aux_pane）；空参数返回学习概览。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string', maxLength: 80 },
        tab: {
          type: 'string',
          enum: ['roadmap', 'practice', 'profile'],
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
      '读取画像、注意力策略、断点、路线图、题库覆盖与动态行动提示（actionCue/*Hint）；严格防剧透。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string', maxLength: 80 },
        includeBarrierMap: { type: 'boolean' },
        includeRoadmap: { type: 'boolean' },
        includeQuizMeta: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'save_learning_plan',
    title: '保存学习规划',
    description:
      '按 kind 写入规划：domain / concept_map / decomposition / quiz / drill / trick / problem_map（自动去重并剥离剧透）。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['domain', 'concept_map', 'decomposition', 'quiz', 'drill', 'trick', 'problem_map'],
        },
        domainId: { type: 'string', maxLength: 80 },
        items: {
          type: 'array',
          maxItems: 40,
          description: 'kind="problem_map" 时的题库列表',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: 80 },
              nodeId: { type: 'string', maxLength: 80 },
              conceptTag: { type: 'string', maxLength: 60 },
              title: { type: 'string', maxLength: 120 },
              source: {
                type: 'string',
                enum: ['textbook', 'past_exam', 'homework', 'video', 'ai'],
              },
              prompt: { type: 'string', maxLength: 2000 },
              status: {
                type: 'string',
                enum: ['todo', 'in_progress', 'solved', 'needs_review'],
              },
            },
            required: ['conceptTag', 'title'],
          },
        },
        payload: {
          type: 'object',
          description:
            'domain={name,icon?,goal?,archetype,conceptMap?}; concept_map={oneLiner,coreConcepts}; decomposition={conceptMap?,barrierMap?,firstPrinciples?,nodes?,replaceNodes?}; quiz={questions}; drill={drills}; trick={tricks}; problem_map={items}',
        },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'commit_learning_update',
    title: '提交学习落库',
    description:
      '落库节点进度、题库状态、口诀、复盘、注意力、断点、待确认画像建议（profileProposal）及首次建档（仅未建档时生效）。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string', maxLength: 80 },
        nodeUpdates: {
          type: 'array',
          maxItems: 30,
          description: '批量更新节点（支持 title 模糊匹配及 autoCreateIfMissing 自动建节点）',
          items: {
            type: 'object',
            properties: {
              nodeId: { type: 'string', maxLength: 80 },
              title: { type: 'string', maxLength: 120 },
              phase: { type: 'number', minimum: 1, maximum: 20 },
              stageKind: {
                type: 'string',
                enum: ['intuition', 'model', 'principle', 'formal', 'edge-case', 'drill'],
              },
              tier: {
                type: 'string',
                enum: ['core', 'derived'],
              },
              parentConceptId: { type: 'string', maxLength: 80 },
              difficultyKind: {
                type: 'string',
                enum: ['easy-once-seen', 'core-hard'],
              },
              autoCreateIfMissing: { type: 'boolean' },
              masteryLevel: { type: 'number', minimum: 0, maximum: 5 },
              status: { type: 'string', enum: ['todo', 'learning', 'mastered', 'needs-review'] },
              notes: { type: 'string', maxLength: 1000 },
            },
          },
        },
        session: {
          type: 'object',
          properties: {
            durationMinutes: { type: 'number', minimum: 1, maximum: 480 },
            nodeIds: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 80 } },
            takeaways: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 300 } },
            stuckPoints: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 300 } },
            nextRecommendation: { type: 'string', maxLength: 300 },
          },
        },
        attentionSample: {
          type: 'object',
          properties: {
            score: { type: 'number', minimum: 1, maximum: 10 },
            trigger: { type: 'string', enum: TRIGGER_ENUM },
            nodeId: { type: 'string', maxLength: 80 },
            elapsedMinutes: { type: 'number', minimum: 0, maximum: 480 },
            difficultyKind: { type: 'string', enum: ['easy-once-seen', 'core-hard'] },
            note: { type: 'string', maxLength: 300 },
          },
          required: ['score'],
        },
        resumeSnapshot: {
          type: 'object',
          properties: {
            nodeId: { type: 'string', maxLength: 80 },
            stuckAt: { type: 'string', maxLength: 300 },
            nextStep: { type: 'string', maxLength: 300 },
          },
          required: ['stuckAt', 'nextStep'],
        },
        clearResumeSnapshot: { type: 'boolean' },
        profileProposal: {
          type: 'object',
          description: '提交待审批画像建议（固定 pending）',
          properties: {
            field: { type: 'string', maxLength: 80 },
            suggestedValue: {},
            reason: { type: 'string', maxLength: 300 },
            evidence: { type: 'string', maxLength: 400 },
          },
          required: ['reason', 'evidence'],
        },
        boardUpdate: BOARD_UPDATE_SCHEMA,
        trickAdditions: {
          type: 'array',
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              nodeId: { type: 'string', maxLength: 80 },
              kind: { type: 'string', enum: ['mnemonic', 'analogy', 'shortcut', 'pitfall'] },
              title: { type: 'string', maxLength: 80 },
              oneLiner: { type: 'string', maxLength: 400 },
              detail: { type: 'string', maxLength: 800 },
              boundary: { type: 'string', maxLength: 300 },
              source: { type: 'string', maxLength: 120 },
              pinned: { type: 'boolean' },
              videoRef: VIDEO_REF_SCHEMA,
            },
            required: ['title', 'oneLiner'],
          },
        },
        problemUpdates: {
          type: 'array',
          maxItems: 30,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', maxLength: 80 },
              title: { type: 'string', maxLength: 120 },
              status: {
                type: 'string',
                enum: ['todo', 'in_progress', 'solved', 'needs_review'],
              },
              isCorrect: { type: 'boolean' },
              errorReason: { type: 'string', maxLength: 200 },
              incrementAttempts: { type: 'boolean' },
            },
            required: ['id'],
          },
        },
        initialOnboarding: {
          type: 'object',
          description: '仅 profile.onboarded===false 时生效；已建档将被服务端拒绝。',
        },
      },
      additionalProperties: false,
    },
  },

  // ========================
  // 26 APP-ONLY TOOLS (0 conversation token cost)
  // ========================
  {
    name: 'app_get_state',
    description: 'UI 专用：拉取完整最新 AppStore 与衍生统计指标。',
    inputSchema: {
      type: 'object',
      properties: {
        historySnapshotId: {
          type: 'string',
          description: '可选：当前查看的历史板书快照 ID，仅按需加载该页图示的 base64 数据',
        },
      },
      additionalProperties: false,
    },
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
    description: 'UI 专用：实时保存学习画像偏好参数（含 sprintMode 极速专注模式开关）。',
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
  {
    name: 'app_archive_board',
    description: 'UI 专用：将当前随堂白板归档到历史板书（默认同时清空开启新页）。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        clearAfter: { type: 'boolean' },
        title: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_delete_board_history',
    description: 'UI 专用：删除指定的一页历史板书快照。',
    inputSchema: {
      type: 'object',
      properties: {
        snapshotId: { type: 'string' },
        domainId: { type: 'string' },
      },
      required: ['snapshotId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_pull_latest_feishu_photo',
    description: 'UI 专用：一键拉取收件箱最新飞书照片并挂载到当前大黑板的图示与题目卡片。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_sync_active_node_to_board',
    description: 'UI 专用：一键将当前学习节点的标题与要点同步到侧边栏大黑板。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        nodeId: { type: 'string' },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_save_trick',
    description: 'UI 专用：新建或更新口诀/技巧卡（支持 draft 转正、置顶切换与字段编辑）。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        id: { type: 'string' },
        nodeId: { type: 'string' },
        kind: { type: 'string', enum: ['mnemonic', 'analogy', 'shortcut', 'pitfall'] },
        title: { type: 'string' },
        oneLiner: { type: 'string' },
        detail: { type: 'string' },
        boundary: { type: 'string' },
        source: { type: 'string' },
        pinned: { type: 'boolean' },
        status: { type: 'string', enum: ['saved', 'draft'] },
        videoRef: VIDEO_REF_SCHEMA,
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_delete_trick',
    description: 'UI 专用：按 trickId 删除指定口诀/技巧卡。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        trickId: { type: 'string' },
      },
      required: ['trickId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_pin_trick_to_board',
    description: 'UI 专用：将指定口诀/技巧卡格式化为 kind="trick" 的板书贴到当前大黑板。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        trickId: { type: 'string' },
      },
      required: ['trickId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_import_bili',
    description: 'UI 专用：手动导入指定 B 站视频 BV 号或链接，抓取核心区间字幕/转写/评论摘要与板书联系图并缓存到目标节点。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        nodeId: { type: 'string' },
        bvidOrUrl: { type: 'string' },
        timeRange: { type: 'string' },
      },
      required: ['bvidOrUrl'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_bili_auth',
    description: 'UI 专用：管理侧边栏 B 站扫码登录状态（status / qr_start / qr_poll / logout）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'qr_start', 'qr_poll', 'logout'] },
        qrcodeKey: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_problem_map',
    description: 'UI 专用：管理考点题库覆盖清单（载入大黑板 activeProblem、更新状态或删除条目）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['load_to_board', 'update_status', 'delete'] },
        domainId: { type: 'string' },
        problemId: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'solved', 'needs_review'] },
        errorReason: { type: 'string' },
      },
      required: ['action', 'problemId'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_snooze_warmup',
    description: 'UI 专用：静默顺延无债感热身推荐项（默认 +2 天，不改掌握度/状态/间隔）。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string' },
        targets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              targetKind: { type: 'string', enum: ['problem', 'node'] },
              targetId: { type: 'string' },
            },
            required: ['targetKind', 'targetId'],
          },
        },
        snoozeDays: { type: 'number', minimum: 1, maximum: 30 },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: 'app_update_board_note',
    description: 'UI 专用：手动新增、编辑或删除当前大黑板上的单条板书（支持 concept/formula/step/warning/trick）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'update', 'delete'] },
        domainId: { type: 'string' },
        noteId: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        kind: { type: 'string', enum: ['concept', 'formula', 'step', 'warning', 'trick'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
];
