import type {
  BoardNoteKind,
  BoardVideoRef,
  FullAppState,
  NodeStatus,
  ProblemSource,
  ProblemStatus,
  TrickKind,
} from '../types.ts';

export function extractStructured<T>(result: unknown): T | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as {
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as T;
  }
  const text = r.content?.[0]?.text;
  if (typeof text === 'string') {
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }
  return null;
}

export function scoreColorClass(score: number): string {
  if (score >= 8) return 'score-peak';
  if (score >= 5) return 'score-steady';
  if (score >= 3) return 'score-dip';
  return 'score-depleted';
}

export function statusDotClass(status: NodeStatus): string {
  switch (status) {
    case 'mastered':
      return 'dot-mastered';
    case 'learning':
      return 'dot-learning';
    case 'needs-review':
      return 'dot-review';
    default:
      return 'dot-todo';
  }
}

export function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '';
  }
}

export function formatHistoryTime(iso: string): string {
  try {
    const d = new Date(iso);
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const da = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${mo}-${da} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

export function noteKindLabel(kind?: BoardNoteKind): string {
  switch (kind) {
    case 'formula':
      return '公式';
    case 'step':
      return '步骤';
    case 'warning':
      return '易错';
    case 'trick':
      return '口诀';
    default:
      return '要点';
  }
}

export function trickKindLabel(kind: TrickKind): string {
  switch (kind) {
    case 'analogy':
      return '类比';
    case 'shortcut':
      return '技巧';
    case 'pitfall':
      return '避坑';
    default:
      return '口诀';
  }
}

export function problemSourceLabel(source?: ProblemSource): string {
  switch (source) {
    case 'textbook':
      return '教材';
    case 'past_exam':
      return '真题';
    case 'homework':
      return '作业';
    case 'video':
      return '视频';
    case 'ai':
      return 'AI';
    default:
      return '';
  }
}

export function problemStatusLabel(status: ProblemStatus): string {
  switch (status) {
    case 'solved':
      return '已打穿';
    case 'needs_review':
      return '错题';
    case 'in_progress':
      return '进行中';
    default:
      return '待刷';
  }
}

export function formatVideoTimestamp(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export const STUCK_THRESHOLD_SEC = 90;

export function formatElapsedTimer(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function buildBiliJumpUrl(ref: BoardVideoRef): string {
  const page = ref.page && ref.page >= 1 ? Math.floor(ref.page) : 1;
  const startSec = Math.max(0, Math.floor(ref.startSec));
  return `https://www.bilibili.com/video/${encodeURIComponent(ref.bvid)}?p=${page}&t=${startSec}`;
}

export function computeStateHash(
  next: FullAppState,
  viewingHistoryId?: string | null
): string {
  const active = next.store.domains.find((d) => d.id === next.activeDomainId);
  const tricks = active?.tricks ?? [];
  const latestTrickUpdatedAt = tricks.reduce<string | null>((latest, t) => {
    if (!t.updatedAt) return latest;
    if (!latest || t.updatedAt > latest) return t.updatedAt;
    return latest;
  }, null);
  const sessions = active?.sessions ?? [];
  const board = active?.teachingBoard;
  const boardSig = board
    ? {
        mainlineGoal: board.mainlineGoal ?? null,
        mainlineNodeId: board.mainlineNodeId ?? null,
        updatedAt: board.updatedAt,
        notes: board.notes ?? [],
        activeProblem: board.activeProblem ?? null,
        visuals: board.visuals.map(
          (v) => `${v.id}:${v.imagePath}:${v.title}:${v.caption ?? ''}:${v.imageDataUrl ? 1 : 0}`
        ),
      }
    : null;
  const bm = active?.barrierMap;
  const barrierMapSig = bm
    ? {
        plainOrigin: bm.plainOrigin,
        fakeDifficulty: bm.fakeDifficulty,
        realDifficulty: bm.realDifficulty,
        jargonTranslator: bm.jargonTranslator.map((j) => `${j.term}:${j.plainMeaning}`),
        hiddenBridges: bm.hiddenBridges.map((h) => `${h.title}:${h.intuitionBridge}`),
      }
    : null;
  const pendingProposalIds = next.store.profile.profileProposals
    .filter((p) => p.status === 'pending')
    .map((p) => p.id)
    .join('|');
  const viewingSnap = viewingHistoryId
    ? (active?.boardHistory ?? []).find((s) => s.id === viewingHistoryId)
    : undefined;
  const viewingHistoryVisualsSig = viewingSnap
    ? `${viewingSnap.id}:${viewingSnap.visuals.map((v) => `${v.id}:${v.imageDataUrl ? 1 : 0}`).join(',')}`
    : null;
  return JSON.stringify({
    activeDomainId: next.activeDomainId,
    domainsSig: next.store.domains.map((d) => `${d.id}:${d.status}:${d.updatedAt}`).join('|'),
    board: boardSig,
    barrierMapSig,
    historyCount: active?.boardHistory?.length ?? 0,
    historyTop: active?.boardHistory?.[0]?.id ?? null,
    viewingHistoryVisualsSig,
    nodesSig: (active?.nodes ?? [])
      .map(
        (n) =>
          `${n.id}:${n.status}:${n.masteryLevel}:${n.tier ?? ''}:${n.parentConceptId ?? ''}:${n.updatedAt}:${n.notes ?? ''}:${n.summary ?? ''}`
      )
      .join('|'),
    sessionsCount: sessions.length,
    latestSessionTs: sessions[sessions.length - 1]?.timestamp ?? null,
    tricksCount: tricks.length,
    latestTrickUpdatedAt,
    problemMapSig: (active?.problemMap ?? [])
      .map((p) => `${p.id}:${p.status}:${p.attempts}:${p.updatedAt}`)
      .join('|'),
    conceptMapUpdatedAt: active?.conceptMap?.updatedAt ?? null,
    conceptMapCount: active?.conceptMap?.coreConcepts?.length ?? 0,
    quizzesCount: active?.quizzes.length ?? 0,
    quizAttemptsCount: (active?.quizzes ?? []).reduce(
      (sum, q) => sum + q.userAttempts.length,
      0
    ),
    drillsSig: (active?.drills ?? []).map((dr) => `${dr.id}:${dr.logs.length}`).join('|'),
    mistakesCount: active?.mistakes.length ?? 0,
    unresolvedMistakesCount: (active?.mistakes ?? []).filter((m) => !m.resolved).length,
    mastery: next.domainStats?.masteryPercent ?? 0,
    att: next.globalStats.latestAttention?.id ?? null,
    snap: next.store.resumeSnapshot?.savedAt ?? null,
    feishuSig: `${next.feishuStatus?.configured ? 1 : 0}:${next.feishuStatus?.enabled ? 1 : 0}:${next.feishuStatus?.started ? 1 : 0}:${next.feishuStatus?.lastError ?? ''}:${next.feishuStatus?.itemCount ?? 0}:${next.feishuStatus?.recentItems[0]?.id ?? ''}:${next.feishuStatus?.recentItems[0]?.receivedAt ?? ''}`,
    pendingProposalIds,
    sprintMode: Boolean(next.store.profile.sprintMode),
    warmupSig: (next.warmupSuggestions ?? []).map((w) => w.id).join('|'),
  });
}
