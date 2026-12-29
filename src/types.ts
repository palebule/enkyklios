export type Archetype =
  | 'formal-deductive'
  | 'conceptual-system'
  | 'memory-linguistic'
  | 'procedural-build'
  | 'creative-expression'
  | 'embodied-practice';

export type LearningStyle =
  | 'visual'
  | 'first-principles'
  | 'example-first'
  | 'project-driven'
  | 'socratic';

export type ExplanationDepth = 'concise' | 'balanced' | 'deep';
export type SocraticIntensity = 'gentle' | 'balanced' | 'strict';
export type MethodologyTemplate =
  | 'feynman'
  | 'top-down'
  | 'project-driven'
  | 'exam-sprint'
  | 'socratic-core'
  | 'custom';

export type EnergyPeriod = 'morning' | 'afternoon' | 'evening' | 'late-night';

export interface FocusProfile {
  focusBlockMinutes: number;
  peakEnergyPeriod: EnergyPeriod;
  lowScoreThreshold: number;
  checkInIntervalMinutes: number;
  timeMode?: 'fixed' | 'flexible';
}

export interface ProfileProposal {
  id: string;
  createdAt: string;
  field?: string;
  suggestedValue?: unknown;
  reason: string;
  evidence: string;
  status: 'pending' | 'accepted' | 'dismissed';
}

export interface KnowledgeTypeWeights {
  conceptual: number;
  procedural: number;
  factual: number;
  creative: number;
}

export interface LearnerProfile {
  onboarded: boolean;
  preferredStyles: LearningStyle[];
  explanationDepth: ExplanationDepth;
  dailyMinutes: number;
  socraticIntensity: SocraticIntensity;
  activeTemplate: MethodologyTemplate;
  knowledgeTypeWeights: KnowledgeTypeWeights;
  focusProfile: FocusProfile;
  sprintMode?: boolean;
  profileProposals: ProfileProposal[];
}

export type AttentionTrigger =
  | 'session-start'
  | 'scheduled'
  | 'struggle-detected'
  | 'switch-away'
  | 'manual'
  | 'session-end';

export interface AttentionSample {
  id: string;
  timestamp: string;
  hourOfDay: number; // 0..23
  dayOfWeek: number; // 0..6
  score: number; // 1..10
  trigger: AttentionTrigger;
  domainId?: string;
  nodeId?: string;
  elapsedMinutes?: number;
  difficultyKind?: DifficultyKind;
  actionTaken?: string;
  note?: string;
}

export interface ResumeSnapshot {
  domainId: string;
  nodeId?: string;
  stuckAt: string;
  nextStep: string;
  savedAt: string;
}

export interface JargonEntry {
  term: string;
  plainMeaning: string;
  analogy: string;
  whenToCare: string;
}

export interface HiddenBridge {
  title: string;
  textbookAssumes: string;
  intuitionBridge: string;
  quickCheck: string;
}

export interface BarrierMap {
  plainOrigin: string;
  fakeDifficulty: string[];
  realDifficulty: string[];
  jargonTranslator: JargonEntry[];
  hiddenBridges: HiddenBridge[];
}

export interface FirstPrinciple {
  id: string;
  title: string;
  coreIdea: string;
  whyItMatters: string;
  commonMisconception: string;
}

export type StageKind =
  | 'intuition'
  | 'model'
  | 'principle'
  | 'formal'
  | 'edge-case'
  | 'drill';

export type NodeStatus = 'todo' | 'learning' | 'mastered' | 'needs-review';
export type DifficultyKind = 'easy-once-seen' | 'core-hard';
export type NodeTier = 'core' | 'derived';

export interface ConceptRelation {
  to: string;
  label: string;
}

export interface CoreConcept {
  id: string;
  name: string;
  summary: string;
  relations?: ConceptRelation[];
}

export interface ConceptMap {
  oneLiner: string;
  coreConcepts: CoreConcept[];
  updatedAt: string;
}

export interface RoadmapNode {
  id: string;
  title: string;
  phase: number;
  stageKind: StageKind;
  tier?: NodeTier;
  parentConceptId?: string;
  parentId?: string;
  dependsOn: string[];
  status: NodeStatus;
  masteryLevel: number; // 0..5
  difficultyKind: DifficultyKind;
  reviewIntervalDays?: number;
  ease: number;
  nextReviewAt?: string;
  lastReviewedAt?: string;
  notes: string;
  summary?: string;
  updatedAt?: string;
}

export interface DrillLog {
  id: string;
  date: string;
  completed: boolean;
  feltScore: number; // 1..5
  rubricChecked: boolean[];
  note: string;
}

export interface PracticeDrill {
  id: string;
  nodeId: string;
  title: string;
  targetSkill: string;
  steps: string[];
  setsOrDuration: string;
  regression: string;
  progression: string;
  selfCheckRubric: string[];
  logs: DrillLog[];
}

export interface QuizAttempt {
  id: string;
  timestamp: string;
  userAnswer: string;
  isCorrect?: boolean;
  selfScore?: number; // 0..5
  note?: string;
}

export interface QuizQuestion {
  id: string;
  type: 'mcq' | 'short-answer';
  nodeId: string;
  question: string;
  options?: string[];
  answer: string;
  explanation: string;
  userAttempts: QuizAttempt[];
}

export type ErrorReason =
  | '概念混淆'
  | '推导断层'
  | '记忆模糊'
  | '审题粗心'
  | '动作代偿';

export interface MistakeRecord {
  id: string;
  quizId?: string;
  nodeId: string;
  questionSnapshot: string;
  userAnswer: string;
  correctAnswer: string;
  errorReason: ErrorReason;
  reviewNotes: string[];
  reviewedCount: number;
  resolved: boolean;
  createdAt: string;
  nextReviewAt?: string;
}

export interface StudySession {
  id: string;
  date: string; // YYYY-MM-DD
  timestamp: string;
  durationMinutes: number;
  domainId: string;
  nodeIds: string[];
  takeaways: string[];
  stuckPoints: string[];
  nextRecommendation: string;
  source: 'ai' | 'ui' | 'heartbeat';
}

export interface StrategyOverride {
  preferredStyles?: LearningStyle[];
  explanationDepth?: ExplanationDepth;
  socraticIntensity?: SocraticIntensity;
  notes?: string;
}

export interface BoardProblem {
  problemId?: string;
  title: string;
  stem: string;
  constants?: string[];
  currentStep?: string;
  updatedAt: string;
}

export interface BoardVisual {
  id: string;
  title: string;
  imagePath: string;
  caption?: string;
  createdAt: string;
  imageDataUrl?: string;
}

export type BoardNoteKind = 'formula' | 'concept' | 'step' | 'warning' | 'trick';

export type TrickKind = 'mnemonic' | 'analogy' | 'shortcut' | 'pitfall';
export type TrickStatus = 'saved' | 'draft';

export interface BoardVideoRef {
  bvid: string;
  page?: number;
  startSec: number;
  endSec?: number;
  title?: string;
  author?: string;
}

export interface TrickCard {
  id: string;
  nodeId?: string;
  kind: TrickKind;
  title: string;
  oneLiner: string;
  detail?: string;
  boundary?: string;
  source?: string;
  pinned?: boolean;
  status?: TrickStatus;
  videoRef?: BoardVideoRef;
  createdAt: string;
  updatedAt: string;
}

export type ProblemSource = 'textbook' | 'past_exam' | 'homework' | 'video' | 'ai';
export type ProblemStatus = 'todo' | 'in_progress' | 'solved' | 'needs_review';

export interface ProblemMapItem {
  id: string;
  nodeId?: string;
  conceptTag: string;
  title: string;
  source?: ProblemSource;
  prompt: string;
  status: ProblemStatus;
  attempts: number;
  lastErrorReason?: string;
  nextReviewAt?: string;
  reviewIntervalDays?: number;
  lastReviewedAt?: string;
  updatedAt: string;
}

export type WarmupTargetKind = 'problem' | 'node';

export interface WarmupSuggestion {
  id: string;
  targetKind: WarmupTargetKind;
  targetId: string;
  nodeId?: string;
  title: string;
  promptSummary: string;
  conceptTag?: string;
  relationReason: 'active-prerequisite' | 'active-concept' | 'past-slip' | 'gentle-refresh';
  reasonLabel: string;
  trickTitle?: string;
  trickOneLiner?: string;
}

export interface ProblemCoverageSummary {
  total: number;
  solved: number;
  needsReview: number;
  nextRecommended?: {
    id: string;
    conceptTag: string;
    title: string;
  };
}

export interface PracticeCue {
  shouldPractice: boolean;
  reason?: string;
  targetNodeId?: string;
  targetNodeTitle?: string;
  recommendedProblemId?: string;
  recommendedProblemTitle?: string;
}

export interface ResearchCue {
  shouldSearch: boolean;
  reason?: 'core-hard-no-trick' | 'repeated-mistakes';
  targetNodeId?: string;
  targetNodeTitle?: string;
  archetype?: Archetype;
}

export type BiliSourceKind = 'subtitle' | 'whisper' | 'comments-fallback';

export interface BiliDigest {
  bvid: string;
  title: string;
  author: string;
  url: string;
  timeRange?: string;
  totalDurationSec?: number;
  nextTimeRange?: string;
  transcript: string;
  contactSheetPath?: string;
  sourceKind: BiliSourceKind;
  fetchedAt: string;
  note?: string;
}

export interface BoardNote {
  id: string;
  title?: string;
  content: string;
  kind?: BoardNoteKind;
  videoRef?: BoardVideoRef;
  createdAt: string;
}

export interface TeachingBoard {
  mainlineGoal?: string;
  mainlineNodeId?: string;
  notes?: BoardNote[];
  activeProblem?: BoardProblem;
  visuals: BoardVisual[];
  updatedAt: string;
}

export interface TeachingBoardSnapshot {
  id: string;
  title: string;
  savedAt: string;
  mainlineGoal?: string;
  notes: BoardNote[];
  activeProblem?: BoardProblem;
  visuals: BoardVisual[];
}

export interface BoardStatus {
  state: 'empty' | 'fresh' | 'stale';
  visualCount: number;
  pendingInboxCount: number;
  notesCount: number;
  updatedAt: string | null;
}

export interface InboxPreviewItem {
  id: string;
  receivedAt: string;
  type: 'text' | 'image';
  text?: string;
  imagePath?: string;
  imageDataUrl?: string;
}

export interface FeishuStatus {
  configured: boolean;
  enabled: boolean;
  itemCount: number;
  recentItems: InboxPreviewItem[];
  started?: boolean;
  lastError?: string | null;
}

export interface TimeCapsule {
  duration: '5m' | '20m' | '45m+';
  label: string;
  task: string;
  nodeId?: string;
}

export interface LearningDomain {
  id: string;
  name: string;
  icon: string;
  goal: string;
  status: 'active' | 'paused' | 'completed';
  archetype: Archetype;
  secondaryArchetypes?: Archetype[];
  createdAt: string;
  updatedAt: string;
  strategyOverride?: StrategyOverride;
  barrierMap: BarrierMap;
  firstPrinciples: FirstPrinciple[];
  conceptMap?: ConceptMap;
  nodes: RoadmapNode[];
  drills: PracticeDrill[];
  quizzes: QuizQuestion[];
  mistakes: MistakeRecord[];
  sessions: StudySession[];
  teachingBoard?: TeachingBoard;
  boardHistory?: TeachingBoardSnapshot[];
  tricks?: TrickCard[];
  problemMap?: ProblemMapItem[];
  lastInboxAckAt?: string;
}

export interface AppStore {
  schemaVersion: 1;
  activeDomainId: string | null;
  profile: LearnerProfile;
  domains: LearningDomain[];
  attentionSamples: AttentionSample[];
  resumeSnapshot?: ResumeSnapshot;
}

export interface AttentionAdvice {
  band: 'peak' | 'steady' | 'dip' | 'depleted';
  label: string;
  strategy: string;
  restAction: string;
  maxNewChunks: number;
  stopNewHardConcepts: boolean;
  recommendSnapshot: boolean;
  colorToken: 'success' | 'info' | 'warning' | 'danger';
}

export interface RecommendedTask {
  id: string;
  kind: 'node' | 'review' | 'mistake' | 'drill' | 'rest';
  title: string;
  reason: string;
  nodeId?: string;
  priority: number;
  targetTab: 'roadmap' | 'practice' | 'profile';
  targetSubTab?: 'quiz' | 'drill' | 'mistakes';
}

export interface DomainStats {
  masteryPercent: number;
  masteredCount: number;
  learningCount: number;
  totalNodes: number;
  dueReviewNodes: RoadmapNode[];
  unresolvedMistakesCount: number;
  quizCount: number;
  drillCount: number;
  recommendedTasks: RecommendedTask[];
}

export interface PeriodAttentionStat {
  period: EnergyPeriod;
  label: string;
  avgScore: number | null;
  count: number;
  lowCount: number;
}

export interface GlobalStats {
  streakDays: number;
  latestAttention: AttentionSample | null;
  attentionAdvice: AttentionAdvice;
  attentionByPeriod: PeriodAttentionStat[];
  lowScoreByTrigger: Record<string, number>;
  pendingProposalsCount: number;
}

export interface ArchetypeMeta {
  id: Archetype;
  label: string;
  shortLabel: string;
  barrierFocus: string;
  loop: string;
  examples: string;
}

export const ARCHETYPE_META: Record<Archetype, ArchetypeMeta> = {
  'formal-deductive': {
    id: 'formal-deductive',
    label: '形式与推导',
    shortLabel: '形式推导',
    barrierFocus: '符号/公式翻译为人话，几何与物理直觉优先于公理',
    loop: '直觉推导 → 变式题 → 边界反例',
    examples: '数学、物理、逻辑、理论 CS、量化经济',
  },
  'conceptual-system': {
    id: 'conceptual-system',
    label: '概念与机制',
    shortLabel: '概念机制',
    barrierFocus: '因果链条与系统框图优先于背名词定义',
    loop: '费曼复述 → 对比辨析 → 案例迁移',
    examples: '生物、化学、医学、法学、心理、哲学',
  },
  'memory-linguistic': {
    id: 'memory-linguistic',
    label: '事实与语言',
    shortLabel: '事实语言',
    barrierFocus: '词源/故事/情境优先于孤立死记',
    loop: '主动回忆 → 间隔重复 → 情境输出',
    examples: '外语、历史、地理、考证记忆类',
  },
  'procedural-build': {
    id: 'procedural-build',
    label: '程序与工程',
    shortLabel: '程序工程',
    barrierFocus: '最小可跑原型(MVP)优先于语法大全',
    loop: '任务卡实作 → 排错复盘 → 改造迁移',
    examples: '编程、算法、工具软件、会计实操',
  },
  'creative-expression': {
    id: 'creative-expression',
    label: '创作与审美',
    shortLabel: '创作审美',
    barrierFocus: '拆解佳作背后的底层决策而非空背规则',
    loop: '拆解模仿 → 变体创作 → Rubric 自评',
    examples: '写作、设计、乐理/编曲、绘画、摄影',
  },
  'embodied-practice': {
    id: 'embodied-practice',
    label: '动觉与实操（辅助练习）',
    shortLabel: '动觉实操',
    barrierFocus: '拆解动作/发力/节奏直觉与常见错误代偿',
    loop: '训练处方(Drill) → 体感自检 → 负荷调整',
    examples: '体育、乐器演奏、演讲、手工、驾驶',
  },
};

export interface MethodologyPreset {
  id: Exclude<MethodologyTemplate, 'custom'>;
  label: string;
  summary: string;
  preferredStyles: LearningStyle[];
  explanationDepth: ExplanationDepth;
  socraticIntensity: SocraticIntensity;
  knowledgeTypeWeights: KnowledgeTypeWeights;
}

export const METHODOLOGY_PRESETS: Record<
  Exclude<MethodologyTemplate, 'custom'>,
  MethodologyPreset
> = {
  feynman: {
    id: 'feynman',
    label: '费曼拆解',
    summary: '讲人话、打比方、用输出暴露盲区',
    preferredStyles: ['first-principles', 'example-first', 'socratic'],
    explanationDepth: 'balanced',
    socraticIntensity: 'balanced',
    knowledgeTypeWeights: { conceptual: 85, procedural: 50, factual: 40, creative: 55 },
  },
  'top-down': {
    id: 'top-down',
    label: '自顶向下',
    summary: '先搭全景心智图，再钻局部硬核细节',
    preferredStyles: ['visual', 'first-principles'],
    explanationDepth: 'balanced',
    socraticIntensity: 'gentle',
    knowledgeTypeWeights: { conceptual: 90, procedural: 60, factual: 35, creative: 45 },
  },
  'project-driven': {
    id: 'project-driven',
    label: '项目驱动',
    summary: '围绕最小可跑作品边做边查边修',
    preferredStyles: ['project-driven', 'example-first'],
    explanationDepth: 'concise',
    socraticIntensity: 'balanced',
    knowledgeTypeWeights: { conceptual: 55, procedural: 95, factual: 30, creative: 70 },
  },
  'exam-sprint': {
    id: 'exam-sprint',
    label: '冲刺验收',
    summary: '高频主动回忆、错题归因、变式训练',
    preferredStyles: ['example-first', 'visual'],
    explanationDepth: 'concise',
    socraticIntensity: 'gentle',
    knowledgeTypeWeights: { conceptual: 60, procedural: 70, factual: 90, creative: 25 },
  },
  'socratic-core': {
    id: 'socratic-core',
    label: '苏格拉底',
    summary: '少给直接答案，用连续追问逼出直觉',
    preferredStyles: ['socratic', 'first-principles'],
    explanationDepth: 'deep',
    socraticIntensity: 'strict',
    knowledgeTypeWeights: { conceptual: 95, procedural: 60, factual: 30, creative: 60 },
  },
};
