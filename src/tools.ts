import type { StoreManager } from './store.ts';
import { importBiliManual } from './bili-ingest.ts';
import {
  generateBiliQrCode,
  getBiliAuthStatus,
  logoutBili,
  pollBiliQrCode,
} from './bili-auth.ts';
import type {
  Archetype,
  AttentionTrigger,
  BoardNoteKind,
  DifficultyKind,
  ErrorReason,
  LearnerProfile,
  NodeStatus,
  TrickCard,
  TrickKind,
  TrickStatus,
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
    '实时同步侧边栏「独立大黑板」专属页面（支持黑板/笔记纸切换与历史板书翻页，与学习工作台分离）——像真老师写黑板一样精炼清晰！讲新概念优先写 1 块 kind="trick"（人话+口诀+边界）。所有数学/化学公式与矩阵必须使用标准 LaTeX（行内 `$...$`，块级矩阵/推导 `$$...$$`），严禁写 `[[1,1],[0,-1]]` 或手敲空格对齐的纯文本矩阵。用 `**加粗**` 标关键词，每屏保持 2-4 块核心板书。',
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
          kind: { type: 'string', enum: ['formula', 'concept', 'step', 'warning', 'trick'] },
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
        kind: { type: 'string', enum: ['formula', 'concept', 'step', 'warning', 'trick'] },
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
      description: '向独立大黑板追加一张本地图示（自动去重并最多保留最近 12 张，支持灯箱放大与历史回看；也可直接保存到 dataDir/visuals/ 由 MCP Server 自动监听贴图）',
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
    kind?: BoardNoteKind;
  }>;
  addNote?: {
    title?: string;
    content: string;
    kind?: BoardNoteKind;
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

// STRICTLY 4 model-visible tools + 21 app-only tools
export const TOOL_DEFINITIONS: ToolDef[] = [
  // ========================
  // 4 MODEL-VISIBLE TOOLS
  // ========================
  {
    name: 'open_enkyklios',
    title: 'Enkyklios',
    description:
      '写板书并自动唤起/刷新侧边栏「Enkyklios」独立大黑板专属页面（aux_pane，默认展示大黑板，支持黑板/笔记纸切换与历史板书翻页，与学习工作台分离）。开场进入学习、或涉及讲新概念、列公式、推步骤、标易错点、讲例题时，主动调用 open_enkyklios(boardUpdate=...) 一步完成写板书与唤起/刷新。覆盖/清空板书会自动存档；visuals/ 与 inbox/images/ 新图片会由 MCP Server 自动监听入板（最多保留最近 12 张）。空参数返回当前学习概览。',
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
      '按需读取学习画像（含 focusProfile 与待确认建议）、最新注意力分与 4 档策略、断点快照 resumeSnapshot、当前领域破壁卡、路线图摘要与待复习薄弱点。开场或切换节点前先调用以对齐上下文，对齐后即可主动调用 open_enkyklios(boardUpdate=...) 同步侧边栏独立大黑板。严格防剧透：不返回测验标准答案与解析。',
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
      '统一规划写入工具：按 kind 分发创建/切换领域（domain）、写入破壁卡+第一性原理+阶段路线图（decomposition）、批量写入测验题（quiz）、写入辅助训练卡（drill）、写入技巧/口诀卡（trick）。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['domain', 'decomposition', 'quiz', 'drill', 'trick'],
          description: '写入类型',
        },
        domainId: { type: 'string', description: '可选：目标领域 ID，默认当前激活领域' },
        payload: {
          type: 'object',
          description:
            '结构化内容：domain={name,icon?,goal?,archetype,secondaryArchetypes?}; decomposition={barrierMap?,firstPrinciples?,nodes?,replaceNodes?}; quiz={questions:[{type,nodeId,question,options?,answer,explanation}]}; drill={drills:[{nodeId,title,targetSkill,steps,setsOrDuration,regression,progression,selfCheckRubric}]}; trick={tricks:[{nodeId?,kind?,title,oneLiner,detail?,boundary?,source?,pinned?}]}',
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
      '统一落库工具：负责提交节点进度、学习复盘、注意力样本、断点快照、pending 画像建议与首次建档；也支持在落库时附带 boardUpdate 同步侧边栏独立大黑板。日常讲课写板书与每张 matplotlib 出图优先直接调用 open_enkyklios(boardUpdate=...)（一步完成写板书并自动唤起/刷新独立大黑板）。',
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
        trickAdditions: {
          type: 'array',
          description: '可选：追加去重后的技巧/口诀卡（自动以 status="saved" 写入领域 tricks）',
          items: {
            type: 'object',
            properties: {
              nodeId: { type: 'string' },
              kind: { type: 'string', enum: ['mnemonic', 'analogy', 'shortcut', 'pitfall'] },
              title: { type: 'string' },
              oneLiner: { type: 'string' },
              detail: { type: 'string' },
              boundary: { type: 'string' },
              source: { type: 'string' },
              pinned: { type: 'boolean' },
            },
            required: ['title', 'oneLiner'],
          },
        },
        initialOnboarding: {
          type: 'object',
          description: '仅当 profile.onboarded === false 时生效的首次建档数据；已建档后会被忽略并提示改用 profileProposal。',
        },
      },
      additionalProperties: false,
    },
  },

  // ========================
  // 21 APP-ONLY TOOLS (0 conversation token cost)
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

export async function handleToolCall(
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
        const kind = args.kind as 'domain' | 'decomposition' | 'quiz' | 'drill' | 'trick';
        if (!['domain', 'decomposition', 'quiz', 'drill', 'trick'].includes(kind)) {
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
          trickAdditions: args.trickAdditions as Array<Partial<TrickCard>> | undefined,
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
          return okResult(auth.loggedIn ? `bili logged in as ${auth.uname || 'user'}` : 'bili logged out', {
            auth,
          });
        }
        if (action === 'qr_start') {
          const qr = await generateBiliQrCode();
          return okResult('bili qr generated', { ...qr });
        }
        if (action === 'qr_poll') {
          const qrcodeKey = typeof args.qrcodeKey === 'string' ? args.qrcodeKey : '';
          const poll = await pollBiliQrCode(store.dataDir, qrcodeKey);
          return okResult(`bili qr ${poll.status}: ${poll.message}`, { ...poll });
        }
        if (action === 'logout') {
          logoutBili(store.dataDir);
          const auth = getBiliAuthStatus(store.dataDir);
          return okResult('bili logged out', { auth });
        }
        return errResult(`未知 B 站登录操作: ${action}`);
      }

      default:
        return errResult(`未知工具: ${name}`);
    }
  } catch (err) {
    return errResult(err instanceof Error ? err.message : String(err));
  }
}
