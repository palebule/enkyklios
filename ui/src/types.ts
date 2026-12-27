export type {
  AppStore,
  Archetype,
  AttentionAdvice,
  AttentionSample,
  AttentionTrigger,
  BoardNote,
  BoardNoteKind,
  BoardProblem,
  BoardVisual,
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
  PracticeDrill,
  ProfileProposal,
  QuizQuestion,
  ResumeSnapshot,
  RoadmapNode,
  SocraticIntensity,
  StageKind,
  StudySession,
  TeachingBoard,
  TimeCapsule,
} from '../../src/types.ts';

export { ARCHETYPE_META, METHODOLOGY_PRESETS } from '../../src/types.ts';

export interface FullAppState {
  store: import('../../src/types.ts').AppStore;
  activeDomainId: string | null;
  globalStats: import('../../src/types.ts').GlobalStats;
  domainStats: import('../../src/types.ts').DomainStats | null;
  feishuStatus?: import('../../src/types.ts').FeishuStatus;
  timeCapsules?: import('../../src/types.ts').TimeCapsule[];
}

export type MainTab = 'roadmap' | 'practice' | 'profile';
export type PracticeSubTab = 'quiz' | 'drill' | 'mistakes';
