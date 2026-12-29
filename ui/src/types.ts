export type {
  AppStore,
  Archetype,
  AttentionAdvice,
  AttentionSample,
  AttentionTrigger,
  BiliDigest,
  BiliSourceKind,
  BoardNote,
  BoardNoteKind,
  BoardProblem,
  BoardStatus,
  BoardVideoRef,
  BoardVisual,
  ConceptMap,
  ConceptRelation,
  CoreConcept,
  DomainStats,
  EnergyPeriod,
  ErrorReason,
  ExplanationDepth,
  FeishuStatus,
  GlobalStats,
  InboxPreviewItem,
  LearnerProfile,
  LearningDomain,
  LearningStyle,
  MethodologyTemplate,
  MistakeRecord,
  NodeStatus,
  NodeTier,
  PracticeCue,
  PracticeDrill,
  ProblemCoverageSummary,
  ProblemMapItem,
  ProblemSource,
  ProblemStatus,
  ProfileProposal,
  QuizQuestion,
  ResearchCue,
  ResumeSnapshot,
  RoadmapNode,
  SocraticIntensity,
  StageKind,
  StudySession,
  TeachingBoard,
  TeachingBoardSnapshot,
  TimeCapsule,
  TrickCard,
  TrickKind,
  TrickStatus,
  WarmupSuggestion,
  WarmupTargetKind,
} from '../../src/types.ts';

export { ARCHETYPE_META, METHODOLOGY_PRESETS } from '../../src/types.ts';

export interface FullAppState {
  store: import('../../src/types.ts').AppStore;
  activeDomainId: string | null;
  globalStats: import('../../src/types.ts').GlobalStats;
  domainStats: import('../../src/types.ts').DomainStats | null;
  feishuStatus?: import('../../src/types.ts').FeishuStatus;
  timeCapsules?: import('../../src/types.ts').TimeCapsule[];
  warmupSuggestions?: import('../../src/types.ts').WarmupSuggestion[];
  bookkeepingHint?: string;
}

export type MainTab = 'roadmap' | 'practice' | 'profile';
export type PracticeSubTab = 'quiz' | 'drill' | 'mistakes';
