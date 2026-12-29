import type { StoreManager } from './store.ts';
import { parseBoardUpdateInput } from './store/bookkeeping.ts';
import { importBiliManual, probeBiliRuntimeDeps } from './bili-ingest.ts';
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
  BoardVideoRef,
  DifficultyKind,
  ErrorReason,
  LearnerProfile,
  NodeStatus,
  NodeTier,
  ProblemStatus,
  StageKind,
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

const VIDEO_REF_SCHEMA = {
  type: 'object',
  description: '可选：关联的 B 站原片空降定位（点击胶囊直接打开对应分 P 与时间戳）',
  properties: {
    bvid: { type: 'string' },
    page: { type: 'number' },
    startSec: { type: 'number' },
    endSec: { type: 'number' },
    title: { type: 'string' },
    author: { type: 'string' },
  },
  required: ['bvid', 'startSec'],
};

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
          videoRef: VIDEO_REF_SCHEMA,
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
        videoRef: VIDEO_REF_SCHEMA,
      },
      required: ['content'],
    },
    clearNotes: { type: 'boolean' },
    activeProblem: {
      type: 'object',
      description: '当前正在讲解的题目卡片',
      properties: {
        problemId: { type: 'string' },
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

// STRICTLY 4 model-visible tools + 25 app-only tools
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
      '按需读取学习画像（含 focusProfile、sprintMode 极速专注模式及回复精简约束 sprintModeHint、待确认建议）、最新注意力分与 4 档策略、断点快照 resumeSnapshot、当前领域 conceptMap.oneLiner 与当前节点所属 parentConcept、破壁卡、路线图摘要、考点题库覆盖摘要 problemCoverage / 刷题提醒 practiceCue 与待复习薄弱点。开场或切换节点前先调用以对齐上下文，对齐后即可主动调用 open_enkyklios(boardUpdate=...) 同步侧边栏独立大黑板。严格防剧透：不返回测验标准答案与解析。',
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
      '统一规划写入工具：按 kind 分发创建/切换领域（domain，支持可选 conceptMap）、写入或更新「一句话主线 + 5–10 核心概念关系图谱」（concept_map）、写入破壁卡+第一性原理+阶段路线图（decomposition，节点支持 tier / parentConceptId）、批量写入测验题（quiz）、写入辅助训练卡（drill）、写入技巧/口诀卡（trick）、批量写入/合并考点题库覆盖清单（problem_map，按 conceptTag + title 去重，严禁含答案解析）。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['domain', 'concept_map', 'decomposition', 'quiz', 'drill', 'trick', 'problem_map'],
          description: '写入类型',
        },
        domainId: { type: 'string', description: '可选：目标领域 ID，默认当前激活领域' },
        items: {
          type: 'array',
          description: 'kind="problem_map" 时可直接传入考点题库列表（按 conceptTag + title 去重，严禁含标准答案/解析）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              nodeId: { type: 'string' },
              conceptTag: { type: 'string' },
              title: { type: 'string' },
              source: {
                type: 'string',
                enum: ['textbook', 'past_exam', 'homework', 'video', 'ai'],
              },
              prompt: { type: 'string' },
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
            '结构化内容：domain={name,icon?,goal?,archetype,secondaryArchetypes?,conceptMap?}; concept_map={oneLiner,coreConcepts:[{id,name,summary,relations?:[{to,label}]}]}; decomposition={conceptMap?,barrierMap?,firstPrinciples?,nodes?:[{...,tier?:"core"|"derived",parentConceptId?}],replaceNodes?}; quiz={questions:[{type,nodeId,question,options?,answer,explanation}]}; drill={drills:[{nodeId,title,targetSkill,steps,setsOrDuration,regression,progression,selfCheckRubric}]}; trick={tricks:[{nodeId?,kind?,title,oneLiner,detail?,boundary?,source?,pinned?}]}; problem_map={items:[{id?,nodeId?,conceptTag,title,source?,prompt,status?}]}',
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
      '统一落库工具：负责提交节点进度、学习复盘、注意力样本、断点快照、pending 画像建议与首次建档；也支持在落库时附带 boardUpdate 同步侧边栏独立大黑板。日常讲课写板书与每张 matplotlib 出图优先直接调用 open_enkyklios(boardUpdate=...)（一步完成写板书并自动唤起/刷新独立大黑板）。',
    inputSchema: {
      type: 'object',
      properties: {
        domainId: { type: 'string', description: '可选：目标领域 ID，默认当前激活领域' },
        nodeUpdates: {
          type: 'array',
          description: '可选：批量更新节点掌握度/状态/笔记（nodeId 未命中时可按 title 模糊匹配；autoCreateIfMissing=true 时自动创建新节点并切换为当前活跃节点）',
          items: {
            type: 'object',
            properties: {
              nodeId: { type: 'string', description: '目标节点 ID（不存在时可配合 title 模糊匹配或 autoCreateIfMissing 自动创建）' },
              title: { type: 'string', description: '可选：节点标题，用于 nodeId 未命中时模糊匹配或新建节点' },
              phase: { type: 'number', description: '可选：新建节点所属阶段（默认延续当前最大阶段）' },
              stageKind: {
                type: 'string',
                enum: ['intuition', 'model', 'principle', 'formal', 'edge-case', 'drill'],
                description: '可选：新建节点阶段类型（默认 formal）',
              },
              tier: {
                type: 'string',
                enum: ['core', 'derived'],
                description: '可选：节点层级（core=主干核心 / derived=衍生细碎知识点）',
              },
              parentConceptId: {
                type: 'string',
                description: '可选：该节点归属的 conceptMap 核心概念 ID',
              },
              difficultyKind: {
                type: 'string',
                enum: ['easy-once-seen', 'core-hard'],
                description: '可选：新建节点难度类型（默认 core-hard）',
              },
              autoCreateIfMissing: {
                type: 'boolean',
                description: '可选：当 nodeId 与 title 均未匹配到已有节点时，自动创建新节点并切换为当前活跃节点',
              },
              masteryLevel: { type: 'number', minimum: 0, maximum: 5 },
              status: { type: 'string', enum: ['todo', 'learning', 'mastered', 'needs-review'] },
              notes: { type: 'string' },
            },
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
              videoRef: VIDEO_REF_SCHEMA,
            },
            required: ['title', 'oneLiner'],
          },
        },
        problemUpdates: {
          type: 'array',
          description: '可选：批量更新考点题库做题状态与错因（isCorrect=true 自动标 solved；isCorrect=false 或传 errorReason 自动标 needs_review）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '考点题库条目 ID' },
              title: { type: 'string', description: '可选：id 未命中时按标题精确匹配' },
              status: {
                type: 'string',
                enum: ['todo', 'in_progress', 'solved', 'needs_review'],
              },
              isCorrect: { type: 'boolean', description: '可选：做对自动标 solved，做错自动标 needs_review' },
              errorReason: { type: 'string', description: '可选：错因记录' },
              incrementAttempts: { type: 'boolean', description: '可选：是否累加尝试次数' },
            },
            required: ['id'],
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

      // ===== APP-ONLY =====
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
        return errResult(`未知工具: ${name}`);
    }
  } catch (err) {
    return errResult(err instanceof Error ? err.message : String(err));
  }
}
