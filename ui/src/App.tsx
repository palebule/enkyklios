import { useCallback, useEffect, useRef, useState } from 'react';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  BiliDigest,
  BoardNote,
  BoardNoteKind,
  BoardVideoRef,
  FullAppState,
  ProblemMapItem,
  ProblemStatus,
  RoadmapNode,
  TeachingBoardSnapshot,
  TrickCard,
  WarmupSuggestion,
} from './types.ts';
import 'katex/dist/katex.min.css';
import { BoardText } from './BoardText.tsx';
import { ConceptMapGraph } from './ConceptMapGraph.tsx';
import {
  ChalkboardView,
  type BiliAuthState,
  type BiliDepsState,
  type BiliQrState,
  type LightboxImage,
} from './components/ChalkboardView.tsx';
import { TrickHint } from './components/TrickHint.tsx';
import { WarmupReviewCard } from './components/WarmupReviewCard.tsx';
import {
  buildBiliJumpUrl,
  computeStateHash,
  extractStructured,
  formatShortTime,
  formatVideoTimestamp,
  noteKindLabel,
  problemSourceLabel,
  problemStatusLabel,
  scoreColorClass,
  statusDotClass,
} from './utils/app-helpers.ts';
import mascotAvatar from './assets/mascot-avatar.webp';
import mascotMini from './assets/mascot-mini.webp';

const SHORT_ANSWER_SELF_SCORES = [0, 1, 2, 3, 4, 5] as const;
const SHORT_ANSWER_SCORE_LABELS: Record<number, string> = {
  0: '完全不会',
  1: '没把握',
  2: '偏模糊',
  3: '模糊',
  4: '较熟练',
  5: '完全掌握',
};

export function AppRoot() {
  const appRef = useRef<App | null>(null);
  const [connected, setConnected] = useState(false);
  const [canMessage, setCanMessage] = useState(false);
  const [state, setState] = useState<FullAppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const lastStateHashRef = useRef<string>('');
  const toastTimerRef = useRef<number | null>(null);
  const stateReqSeqRef = useRef<number>(0);
  const pollInFlightRef = useRef<boolean>(false);
  const inFlightMutateCountRef = useRef<number>(0);

  const [activePage, setActivePage] = useState<'board' | 'workspace'>('board');
  const [viewingHistoryId, setViewingHistoryId] = useState<string | null>(null);
  const stateRef = useRef<FullAppState | null>(null);
  stateRef.current = state;
  const viewingHistoryIdRef = useRef<string | null>(null);
  viewingHistoryIdRef.current = viewingHistoryId;
  const [isEditingBoardNote, setIsEditingBoardNote] = useState(false);
  const isEditingBoardNoteRef = useRef(false);
  isEditingBoardNoteRef.current = isEditingBoardNote;
  const prevEditingBoardNoteRef = useRef(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showTrickDrawer, setShowTrickDrawer] = useState(false);
  const [showBiliDrawer, setShowBiliDrawer] = useState(false);
  const [showConceptMap, setShowConceptMap] = useState(false);
  const [selectedConceptId, setSelectedConceptId] = useState<string | null>(null);
  const [trickScope, setTrickScope] = useState<'node' | 'all'>('all');
  const [problemFilter, setProblemFilter] = useState<'all' | 'todo' | 'needs_review' | 'solved'>(
    'all'
  );
  const [biliInput, setBiliInput] = useState('');
  const [biliRange, setBiliRange] = useState('');
  const [biliImporting, setBiliImporting] = useState(false);
  const [biliImportError, setBiliImportError] = useState<string | null>(null);
  const [lastImportedBili, setLastImportedBili] = useState<BiliDigest | null>(null);
  const [biliAuth, setBiliAuth] = useState<BiliAuthState>({ loggedIn: false });
  const [biliDeps, setBiliDeps] = useState<BiliDepsState | null>(null);
  const [biliQr, setBiliQr] = useState<BiliQrState | null>(null);
  const [biliAuthLoading, setBiliAuthLoading] = useState(false);
  const [biliAuthError, setBiliAuthError] = useState<string | null>(null);

  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const [showSnapForm, setShowSnapForm] = useState(false);
  const [snapStuck, setSnapStuck] = useState('');
  const [snapNext, setSnapNext] = useState('');

  const [recTakeaway, setRecTakeaway] = useState('');
  const [recMinutes, setRecMinutes] = useState('20');
  const [confirmReset, setConfirmReset] = useState(false);
  const [shortAnswerDrafts, setShortAnswerDrafts] = useState<Record<string, string>>({});
  const [shortAnswerScores, setShortAnswerScores] = useState<Record<string, number>>({});

  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const [boardSurface, setBoardSurface] = useState<'chalkboard' | 'paper'>(() => {
    try {
      return localStorage.getItem('enkyklios.boardSurface') === 'paper' ? 'paper' : 'chalkboard';
    } catch {
      return 'chalkboard';
    }
  });
  const toggleBoardSurface = useCallback(() => {
    setBoardSurface((prev) => {
      const next = prev === 'chalkboard' ? 'paper' : 'chalkboard';
      try {
        localStorage.setItem('enkyklios.boardSurface', next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
      const app = appRef.current;
      if (!app) throw new Error('尚未连接到宿主');
      const result = await app.callServerTool({ name, arguments: args });
      if (result?.isError) {
        const msg = (result.content?.[0] as { text?: string } | undefined)?.text ?? '操作失败';
        throw new Error(msg);
      }
      const parsed = extractStructured<T>(result);
      if (!parsed) throw new Error(`工具 ${name} 返回异常`);
      return parsed;
    },
    []
  );

  const refreshState = useCallback(
    async (silent = false, historySnapshotIdOverride?: string | null) => {
      if (
        silent &&
        (pollInFlightRef.current || inFlightMutateCountRef.current > 0 || isEditingBoardNoteRef.current)
      ) {
        return;
      }
      const reqSeq = ++stateReqSeqRef.current;
      if (silent) pollInFlightRef.current = true;
      const targetHistoryId =
        historySnapshotIdOverride !== undefined
          ? historySnapshotIdOverride
          : viewingHistoryIdRef.current;
      try {
        const next = await callTool<FullAppState>(
          'app_get_state',
          targetHistoryId ? { historySnapshotId: targetHistoryId } : {}
        );
        if (
          reqSeq !== stateReqSeqRef.current ||
          (silent && (inFlightMutateCountRef.current > 0 || isEditingBoardNoteRef.current))
        ) {
          return;
        }
        const hash = computeStateHash(next, viewingHistoryIdRef.current);
        if (!silent || hash !== lastStateHashRef.current) {
          lastStateHashRef.current = hash;
          setState(next);
        }
        if (!silent) setError(null);
      } catch (err) {
        if (!silent && reqSeq === stateReqSeqRef.current) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (silent) pollInFlightRef.current = false;
      }
    },
    [callTool]
  );

  // Auto-sync live teaching board & mobile inbox every 2.5s while visible
  useEffect(() => {
    if (!connected || isEditingBoardNote) return;
    const timer = window.setInterval(() => {
      if (busy || isEditingBoardNoteRef.current || document.visibilityState !== 'visible') return;
      void refreshState(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [connected, busy, isEditingBoardNote, refreshState]);

  // Immediately run one silent sync when exiting board-note editing
  useEffect(() => {
    const wasEditing = prevEditingBoardNoteRef.current;
    prevEditingBoardNoteRef.current = isEditingBoardNote;
    if (wasEditing && !isEditingBoardNote && connected) {
      void refreshState(true);
    }
  }, [isEditingBoardNote, connected, refreshState]);

  useEffect(() => {
    let disposed = false;
    const app = new App({ name: 'enkyklios', version: '1.0.0' }, {});
    appRef.current = app;

    const applyHostCtx = (
      ctx:
        | {
            theme?: 'light' | 'dark';
            styles?: { variables?: Parameters<typeof applyHostStyleVariables>[0] };
          }
        | null
        | undefined
    ) => {
      if (!ctx) return;
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        document.documentElement.dataset.theme = ctx.theme;
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    app.ontoolinput = () => {};
    app.ontoolresult = () => {
      void refreshState();
    };
    app.onhostcontextchanged = (ctx) => applyHostCtx(ctx);

    (async () => {
      try {
        await app.connect();
        if (disposed) return;
        applyHostCtx(app.getHostContext());
        setCanMessage(Boolean(app.getHostCapabilities()?.message));
        setConnected(true);
        const initSeq = ++stateReqSeqRef.current;
        const initial = await app.callServerTool({ name: 'app_get_state', arguments: {} });
        if (!disposed && initSeq === stateReqSeqRef.current) {
          const parsed = extractStructured<FullAppState>(initial);
          if (parsed) {
            lastStateHashRef.current = computeStateHash(parsed, viewingHistoryIdRef.current);
            setState(parsed);
          }
        }
        try {
          const authRes = await app.callServerTool({
            name: 'app_bili_auth',
            arguments: { action: 'status' },
          });
          if (!disposed) {
            const authParsed = extractStructured<{
              auth?: { loggedIn: boolean; uname?: string; mid?: number; savedAt?: string };
              deps?: BiliDepsState;
            }>(authRes);
            if (authParsed?.auth) setBiliAuth(authParsed.auth);
            if (authParsed?.deps) setBiliDeps(authParsed.deps);
          }
        } catch {
          // ignore auth status probe errors on startup
        }
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      disposed = true;
    };
  }, [refreshState]);

  // Reset history view when switching domain
  const currentActiveDomainId = state?.activeDomainId ?? null;
  useEffect(() => {
    setViewingHistoryId(null);
    setShowHistoryDrawer(false);
    setShowTrickDrawer(false);
    setShowConceptMap(false);
    setSelectedConceptId(null);
    setProblemFilter('all');
    setBiliInput('');
    setBiliRange('');
    setBiliImportError(null);
    setLastImportedBili(null);
    setSnoozedWarmupKey(null);
  }, [currentActiveDomainId]);

  // Lazily fetch base64 visuals when switching to a history board snapshot
  useEffect(() => {
    if (!connected || !viewingHistoryId) return;
    const cur = stateRef.current;
    if (!cur) return;
    const activeDom =
      cur.store.domains.find((d) => d.id === cur.activeDomainId) ??
      cur.store.domains[0] ??
      null;
    const snap = (activeDom?.boardHistory ?? []).find((s) => s.id === viewingHistoryId);
    if (!snap || !snap.visuals.some((v) => !v.imageDataUrl)) return;
    void refreshState(false, viewingHistoryId);
  }, [connected, viewingHistoryId, refreshState]);

  // Poll Bilibili QR login status (kept strictly before any early return)
  useEffect(() => {
    if (!connected || !biliQr) return;
    if (biliQr.status !== 'waiting' && biliQr.status !== 'scanned') return;
    let cancelled = false;
    const activeKey = biliQr.qrcodeKey;
    const timer = window.setInterval(async () => {
      if (cancelled || !appRef.current) return;
      try {
        const res = await appRef.current.callServerTool({
          name: 'app_bili_auth',
          arguments: { action: 'qr_poll', qrcodeKey: activeKey },
        });
        if (cancelled) return;
        const parsed = extractStructured<{
          status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';
          message: string;
          auth?: { loggedIn: boolean; uname?: string; mid?: number; savedAt?: string };
          deps?: BiliDepsState;
        }>(res);
        if (!parsed) return;
        if (parsed.status === 'confirmed') {
          if (parsed.auth) setBiliAuth(parsed.auth);
          if (parsed.deps) setBiliDeps(parsed.deps);
          setBiliQr(null);
          notify(`B 站登录成功${parsed.auth?.uname ? ` · ${parsed.auth.uname}` : ''}`);
        } else {
          setBiliQr((prev) =>
            prev && prev.qrcodeKey === activeKey
              ? { ...prev, status: parsed.status, message: parsed.message }
              : prev
          );
        }
      } catch (err) {
        if (!cancelled) {
          setBiliQr((prev) =>
            prev && prev.qrcodeKey === activeKey
              ? {
                  ...prev,
                  status: 'error',
                  message: err instanceof Error ? err.message : String(err),
                }
              : prev
          );
        }
      }
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [connected, biliQr?.qrcodeKey, biliQr?.status, notify]);

  const sendOrCopy = useCallback(
    async (prompt: string, label: string) => {
      const app = appRef.current;
      if (canMessage && app) {
        try {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          });
          notify(`已发送：${label}`);
          return;
        } catch {
          // fallback to clipboard
        }
      }
      try {
        await navigator.clipboard.writeText(prompt);
        notify(`已复制提示词：${label}`);
      } catch {
        notify('当前视图不支持直发消息，请在对话侧边栏打开');
      }
    },
    [canMessage, notify]
  );

  const mutate = useCallback(
    async <R,>(toolName: string, args: Record<string, unknown>, okMsg?: string): Promise<R | null> => {
      inFlightMutateCountRef.current += 1;
      ++stateReqSeqRef.current;
      setBusy(true);
      try {
        const res = await callTool<R & { state?: FullAppState }>(toolName, args);
        if (res.state) {
          ++stateReqSeqRef.current;
          lastStateHashRef.current = computeStateHash(res.state, viewingHistoryIdRef.current);
          setState(res.state);
        }
        if (okMsg) notify(okMsg);
        return res;
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        inFlightMutateCountRef.current = Math.max(0, inFlightMutateCountRef.current - 1);
        setBusy(false);
      }
    },
    [callTool, notify]
  );

  const handleOpenVideoRef = useCallback(
    async (ref: BoardVideoRef) => {
      const url = buildBiliJumpUrl(ref);
      const app = appRef.current;
      if (app) {
        try {
          const res = await app.openLink({ url });
          if (!res?.isError) return;
        } catch {
          // fallback below
        }
      }
      try {
        const win = window.open(url, '_blank', 'noopener,noreferrer');
        if (win) return;
      } catch {
        // fallback below
      }
      try {
        await navigator.clipboard.writeText(url);
        notify('已复制原片空降链接');
      } catch {
        notify(`打开原片失败：${url}`);
      }
    },
    [notify]
  );

  const handleCopyVideoTimestamp = useCallback(
    async (ref: BoardVideoRef) => {
      const ts = formatVideoTimestamp(ref.startSec);
      const pageTag = ref.page && ref.page > 1 ? ` P${Math.floor(ref.page)}` : '';
      const text = `${ts} 这句没听懂（${ref.bvid}${pageTag}）`;
      try {
        await navigator.clipboard.writeText(text);
        notify(`已复制：${ts} 这句没听懂`);
      } catch {
        notify(`复制失败，请手动提问：${text}`);
      }
    },
    [notify]
  );

  // Sprint mode, active problem micro-timer, stuck nudge & session streak (all hooks strictly before early returns)
  const [problemSession, setProblemSession] = useState<{ key: string; startedAt: number } | null>(
    null
  );
  const [isProblemOverThreshold, setIsProblemOverThreshold] = useState(false);
  const [stuckNudgeDismissed, setStuckNudgeDismissed] = useState(false);
  const [sessionStreak, setSessionStreak] = useState(0);
  const [streakPulse, setStreakPulse] = useState(false);
  const streakPulseTimerRef = useRef<number | null>(null);
  const prevSolvedRef = useRef<{ domainId: string | null; solved: number } | null>(null);

  const handleProblemThresholdReached = useCallback(() => {
    setIsProblemOverThreshold((prev) => (prev ? prev : true));
  }, []);

  const earlyDomains = state?.store.domains ?? [];
  const earlyActiveDomain =
    earlyDomains.find((d) => d.id === state?.activeDomainId) ?? earlyDomains[0] ?? null;
  const liveActiveProblem = viewingHistoryId
    ? null
    : (earlyActiveDomain?.teachingBoard?.activeProblem ?? null);
  const activeProblemKey = liveActiveProblem
    ? `${earlyActiveDomain?.id ?? ''}::${liveActiveProblem.problemId ?? ''}::${liveActiveProblem.title ?? ''}::${liveActiveProblem.stem ?? ''}`
    : null;
  const earlySolvedCount = (earlyActiveDomain?.problemMap ?? []).filter(
    (p) => p.status === 'solved'
  ).length;
  const sprintMode = Boolean(state?.store.profile.sprintMode);

  const bumpStreak = useCallback((delta = 1) => {
    if (delta <= 0) return;
    setSessionStreak((prev) => prev + delta);
    setStreakPulse(true);
    if (streakPulseTimerRef.current !== null) {
      window.clearTimeout(streakPulseTimerRef.current);
    }
    streakPulseTimerRef.current = window.setTimeout(() => {
      setStreakPulse(false);
      streakPulseTimerRef.current = null;
    }, 900);
  }, []);

  useEffect(() => {
    return () => {
      if (streakPulseTimerRef.current !== null) {
        window.clearTimeout(streakPulseTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setStuckNudgeDismissed(false);
    setIsProblemOverThreshold(false);
    setProblemSession(activeProblemKey ? { key: activeProblemKey, startedAt: Date.now() } : null);
  }, [activeProblemKey]);

  useEffect(() => {
    const domId = earlyActiveDomain?.id ?? null;
    const prev = prevSolvedRef.current;
    if (!prev || prev.domainId !== domId) {
      prevSolvedRef.current = { domainId: domId, solved: earlySolvedCount };
      return;
    }
    if (earlySolvedCount > prev.solved) {
      bumpStreak(earlySolvedCount - prev.solved);
    }
    prevSolvedRef.current = { domainId: domId, solved: earlySolvedCount };
  }, [earlyActiveDomain?.id, earlySolvedCount, bumpStreak]);

  const [snoozedWarmupKey, setSnoozedWarmupKey] = useState<string | null>(null);
  const rawWarmupSuggestions = state?.warmupSuggestions ?? [];
  const currentWarmupKey =
    rawWarmupSuggestions.length > 0
      ? `${earlyActiveDomain?.id ?? ''}::${rawWarmupSuggestions.map((w) => w.id).join('|')}`
      : null;
  const visibleWarmupSuggestions =
    currentWarmupKey && snoozedWarmupKey !== currentWarmupKey ? rawWarmupSuggestions : [];

  const handleSnoozeWarmup = useCallback(
    async (items: WarmupSuggestion[]) => {
      if (!earlyActiveDomain || items.length === 0) return;
      if (currentWarmupKey) {
        setSnoozedWarmupKey(currentWarmupKey);
      }
      const res = await mutate<{ snoozedProblems: number; snoozedNodes: number }>(
        'app_snooze_warmup',
        {
          domainId: earlyActiveDomain.id,
          targets: items.map((item) => ({
            targetKind: item.targetKind,
            targetId: item.targetId,
          })),
        },
        '已轻盈跳过，两天后再顺手问候'
      );
      if (!res) {
        setSnoozedWarmupKey(null);
      }
    },
    [earlyActiveDomain, currentWarmupKey, mutate]
  );

  const handleStartWarmup = useCallback(
    async (item: WarmupSuggestion) => {
      if (!earlyActiveDomain) return;
      if (item.targetKind === 'problem') {
        const loaded = await mutate<{ loaded: boolean }>(
          'app_problem_map',
          { action: 'load_to_board', domainId: earlyActiveDomain.id, problemId: item.targetId },
          '已载入热身小题'
        );
        if (loaded?.loaded) {
          setViewingHistoryId(null);
          setActivePage('board');
        }
        const trickHint = item.trickTitle ? `（可顺手参考我的口诀「${item.trickTitle}」）` : '';
        await sendOrCopy(
          `我想顺手做 1 分钟热身小题：「${item.title}」（ID: ${item.targetId}）${trickHint}。请先复述题干，不要剧透答案与解析，用 1 个轻量提问带我快速热身，完成后通过 commit_learning_update(problemUpdates=...) 更新状态。`,
          '顺手热身'
        );
        return;
      }
      const trickHint = item.trickTitle ? `，可顺手关联口诀「${item.trickTitle}」` : '';
      await sendOrCopy(
        `我想用 1 分钟顺手温习一下节点「${item.title}」${trickHint}。请先抛 1 个不剧透的轻量回忆提问，帮我快速激活记忆。`,
        '顺手热身'
      );
    },
    [earlyActiveDomain, mutate, sendOrCopy]
  );

  const handleToggleSprintMode = useCallback(async () => {
    const next = !sprintMode;
    await mutate(
      'app_save_profile',
      { profile: { sprintMode: next } },
      next ? '⚡ 已开启极速专注模式（短回复 · 少等待）' : '已退出极速专注模式'
    );
  }, [sprintMode, mutate]);

  if (error && !state) {
    return (
      <div className="hud">
        <div className="card">
          <div className="muted">连接失败：{error}</div>
          <button className="btn" onClick={() => void refreshState()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!connected || !state) {
    return (
      <div className={`chalkboard-page surface-${boardSurface}`}>
        <div className="cb-loading">加载 Enkyklios 大黑板…</div>
      </div>
    );
  }

  const domains = state.store.domains;
  const activeDomain =
    domains.find((d) => d.id === state.activeDomainId) ?? domains[0] ?? null;
  const board = activeDomain?.teachingBoard ?? null;
  const boardHistory: TeachingBoardSnapshot[] = activeDomain?.boardHistory ?? [];
  const historyIndex = viewingHistoryId
    ? boardHistory.findIndex((s) => s.id === viewingHistoryId)
    : -1;
  const viewingSnapshot = historyIndex >= 0 ? boardHistory[historyIndex] : null;
  const isReadOnly = viewingSnapshot !== null;

  const displayedMainline = viewingSnapshot
    ? viewingSnapshot.mainlineGoal ?? ''
    : board?.mainlineGoal ?? '';
  const displayedNotes = viewingSnapshot ? viewingSnapshot.notes : (board?.notes ?? []);
  const displayedProblem = viewingSnapshot ? viewingSnapshot.activeProblem : board?.activeProblem;
  const displayedVisuals = viewingSnapshot ? viewingSnapshot.visuals : (board?.visuals ?? []);
  const hasCurrentBoardContent = Boolean(
    (board?.notes?.length ?? 0) > 0 || board?.activeProblem || (board?.visuals?.length ?? 0) > 0
  );
  const hasDisplayedContent = Boolean(
    displayedNotes.length > 0 || displayedProblem || displayedVisuals.length > 0
  );

  const feishu = state.feishuStatus ?? {
    configured: false,
    enabled: false,
    itemCount: 0,
    recentItems: [],
  };
  const capsules = state.timeCapsules ?? [];
  const latestScore = state.globalStats.latestAttention?.score ?? null;
  const advice = state.globalStats.attentionAdvice;
  const snapshot = state.store.resumeSnapshot;
  const pendingProposals = state.store.profile.profileProposals.filter(
    (p) => p.status === 'pending'
  );
  const unresolvedMistakes = activeDomain
    ? activeDomain.mistakes.filter((m) => !m.resolved)
    : [];
  const nextNode: RoadmapNode | null =
    activeDomain?.nodes.find((n) => n.status === 'learning') ??
    activeDomain?.nodes.find((n) => n.status === 'needs-review') ??
    activeDomain?.nodes.find((n) => n.status === 'todo') ??
    activeDomain?.nodes[0] ??
    null;

  const mainlineText = board?.mainlineGoal || nextNode?.title || activeDomain?.goal || '';
  const conceptMap = activeDomain?.conceptMap ?? null;
  const hasConceptMap = Boolean(
    conceptMap && (conceptMap.oneLiner?.trim() || conceptMap.coreConcepts.length > 0)
  );
  const conceptNameById = new Map(
    (conceptMap?.coreConcepts ?? []).map((c) => [c.id, c.name])
  );
  const selectedConceptName =
    selectedConceptId && conceptNameById.has(selectedConceptId)
      ? conceptNameById.get(selectedConceptId)!
      : null;
  const allTricks: TrickCard[] = activeDomain?.tricks ?? [];
  const draftTricksCount = allTricks.filter((t) => t.status === 'draft').length;
  const getSavedTricksForNode = (nodeId?: string): TrickCard[] => {
    if (!nodeId) return [];
    return allTricks
      .filter((t) => t.status !== 'draft' && t.nodeId === nodeId)
      .slice()
      .sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      });
  };
  const currentNodeId = board?.mainlineNodeId || nextNode?.id || null;
  const nodeTricksCount = currentNodeId
    ? allTricks.filter((t) => t.nodeId === currentNodeId).length
    : 0;
  const visibleTricks = (
    trickScope === 'node'
      ? currentNodeId
        ? allTricks.filter((t) => t.nodeId === currentNodeId)
        : []
      : allTricks
  )
    .slice()
    .sort((a, b) => {
      const aDraft = a.status === 'draft' ? 1 : 0;
      const bDraft = b.status === 'draft' ? 1 : 0;
      if (aDraft !== bDraft) return bDraft - aDraft;
      const aPinned = a.pinned ? 1 : 0;
      const bPinned = b.pinned ? 1 : 0;
      if (aPinned !== bPinned) return bPinned - aPinned;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });
  const feishuImages = feishu.recentItems.filter((it) => it.type === 'image');
  const feishuTexts = feishu.recentItems.filter((it) => it.type === 'text');
  const allProblems: ProblemMapItem[] = activeDomain?.problemMap ?? [];
  const pmTotal = allProblems.length;
  const pmSolved = allProblems.filter((p) => p.status === 'solved').length;
  const pmNeedsReview = allProblems.filter((p) => p.status === 'needs_review').length;
  const pmTodoCount = allProblems.filter(
    (p) => p.status === 'todo' || p.status === 'in_progress'
  ).length;
  const pmPercent = pmTotal > 0 ? Math.round((pmSolved / pmTotal) * 100) : 0;
  const visibleProblems = allProblems.filter((p) => {
    if (problemFilter === 'todo') return p.status === 'todo' || p.status === 'in_progress';
    if (problemFilter === 'needs_review') return p.status === 'needs_review';
    if (problemFilter === 'solved') return p.status === 'solved';
    return true;
  });
  const inboxCount = pendingProposals.length + unresolvedMistakes.length;
  const hasWorkspaceBadge = inboxCount > 0 || feishu.recentItems.length > 0;

  const canGoOlder =
    boardHistory.length > 0 &&
    (viewingSnapshot === null || historyIndex < boardHistory.length - 1);
  const canGoNewer = viewingSnapshot !== null;

  const handleGoOlder = () => {
    if (!canGoOlder) return;
    if (viewingSnapshot === null) {
      setViewingHistoryId(boardHistory[0].id);
    } else if (historyIndex < boardHistory.length - 1) {
      setViewingHistoryId(boardHistory[historyIndex + 1].id);
    }
  };

  const handleGoNewer = () => {
    if (!canGoNewer) return;
    if (historyIndex <= 0) {
      setViewingHistoryId(null);
    } else {
      setViewingHistoryId(boardHistory[historyIndex - 1].id);
    }
  };

  const handleArchiveNewPage = async () => {
    if (!activeDomain || !hasCurrentBoardContent) return;
    const res = await mutate<{ archived: boolean }>(
      'app_archive_board',
      { domainId: activeDomain.id, clearAfter: true },
      '已存档并新建空白黑板'
    );
    if (res?.archived) {
      setViewingHistoryId(null);
      setShowHistoryDrawer(false);
    }
  };

  const handleClearBoard = async () => {
    if (!activeDomain || !hasCurrentBoardContent) return;
    const res = await mutate<{ cleared: boolean; archivedSnapshotId?: string | null }>(
      'app_clear_board',
      { target: 'all', domainId: activeDomain.id },
      '已归档到历史并清空黑板'
    );
    if (res?.cleared) {
      setViewingHistoryId(null);
    }
  };

  const handleDeleteHistory = async (snapId: string) => {
    if (!activeDomain) return;
    const res = await mutate<{ deleted: boolean }>(
      'app_delete_board_history',
      { snapshotId: snapId, domainId: activeDomain.id },
      '已删除该页历史板书'
    );
    if (res?.deleted && viewingHistoryId === snapId) {
      setViewingHistoryId(null);
    }
  };

  const handlePullFeishuPhoto = async () => {
    if (!activeDomain) return;
    const res = await mutate<{ pulled: boolean; filename?: string; message?: string }>(
      'app_pull_latest_feishu_photo',
      { domainId: activeDomain.id }
    );
    if (res?.pulled) {
      setViewingHistoryId(null);
      notify(`已拉取飞书照片：${res.filename ?? '最新图片'}`);
    } else if (res?.message) {
      notify(res.message);
    }
  };

  const handleSyncActiveNode = async () => {
    if (!activeDomain) return;
    const res = await mutate<{ synced: boolean; nodeTitle?: string; message?: string }>(
      'app_sync_active_node_to_board',
      nextNode ? { domainId: activeDomain.id, nodeId: nextNode.id } : { domainId: activeDomain.id }
    );
    if (res?.synced) {
      setViewingHistoryId(null);
      notify(`已同步节点：${res.nodeTitle ?? '当前节点'}`);
    } else if (res?.message) {
      notify(res.message);
    }
  };

  const handleResearchTrick = () => {
    if (!activeDomain) return;
    const targetTitle = nextNode?.title || displayedMainline || activeDomain.goal || activeDomain.name;
    const prompt = `请以教研员模式围绕「${activeDomain.name}」（学科原型：${activeDomain.archetype}）的当前节点「${targetTitle}」：\n1. 先用 search_web 检索经验证的名师类比与经典口诀，并验算适用边界与反例；\n2. 用 open_enkyklios(boardUpdate=...) 将提炼后的口诀以 kind="trick" 写上侧边栏大黑板（含适用边界与出处）；\n3. 按「3秒人话 → 口诀 → 推导 → 1题验证」讲解。`;
    void sendOrCopy(prompt, '查名师口诀');
  };

  const handleSaveNoteAsTrick = async (note: BoardNote) => {
    if (!activeDomain) return;
    const oneLiner = note.content.trim();
    if (!oneLiner) return;
    const title = note.title?.trim() || noteKindLabel(note.kind);
    await mutate(
      'app_save_trick',
      {
        domainId: activeDomain.id,
        ...(board?.mainlineNodeId ? { nodeId: board.mainlineNodeId } : {}),
        kind: note.kind === 'warning' ? 'pitfall' : 'mnemonic',
        title,
        oneLiner,
        source: '大黑板收藏',
        status: 'saved',
        ...(note.videoRef ? { videoRef: note.videoRef } : {}),
      },
      `已收藏「${title}」到口诀本`
    );
  };

  const handleAddBoardNote = async (draft: {
    title?: string;
    content: string;
    kind: BoardNoteKind;
  }): Promise<boolean> => {
    if (!activeDomain) return false;
    const res = await mutate<{ note: BoardNote }>(
      'app_update_board_note',
      {
        action: 'add',
        domainId: activeDomain.id,
        ...(draft.title ? { title: draft.title } : {}),
        content: draft.content,
        kind: draft.kind,
      },
      '已写入黑板'
    );
    if (res?.note) {
      setViewingHistoryId(null);
      return true;
    }
    return false;
  };

  const handleUpdateBoardNote = async (
    noteId: string,
    patch: { title: string; content: string; kind: BoardNoteKind }
  ): Promise<boolean> => {
    if (!activeDomain) return false;
    const res = await mutate<{ note: BoardNote }>(
      'app_update_board_note',
      {
        action: 'update',
        domainId: activeDomain.id,
        noteId,
        title: patch.title,
        content: patch.content,
        kind: patch.kind,
      },
      '已保存板书修改'
    );
    return Boolean(res?.note);
  };

  const handleDeleteBoardNote = async (noteId: string): Promise<boolean> => {
    if (!activeDomain) return false;
    const res = await mutate<{ deleted: boolean }>(
      'app_update_board_note',
      {
        action: 'delete',
        domainId: activeDomain.id,
        noteId,
      },
      '已删除板书'
    );
    return Boolean(res?.deleted);
  };

  const handlePromoteTrick = async (trick: TrickCard) => {
    if (!activeDomain) return;
    await mutate(
      'app_save_trick',
      { domainId: activeDomain.id, id: trick.id, status: 'saved' },
      '已转正到口诀本'
    );
  };

  const handleTogglePinTrick = async (trick: TrickCard) => {
    if (!activeDomain) return;
    await mutate(
      'app_save_trick',
      { domainId: activeDomain.id, id: trick.id, pinned: !trick.pinned },
      trick.pinned ? '已取消置顶' : '已置顶口诀'
    );
  };

  const handlePinTrickToBoard = async (trick: TrickCard) => {
    if (!activeDomain) return;
    const res = await mutate<{ pinned: boolean }>(
      'app_pin_trick_to_board',
      { domainId: activeDomain.id, trickId: trick.id },
      '已贴上黑板'
    );
    if (res?.pinned) {
      setViewingHistoryId(null);
    }
  };

  const handleDeleteTrick = async (trickId: string) => {
    if (!activeDomain) return;
    await mutate(
      'app_delete_trick',
      { domainId: activeDomain.id, trickId },
      '已删除口诀'
    );
  };

  const handleLoadProblemToBoard = async (item: ProblemMapItem) => {
    if (!activeDomain) return;
    const res = await mutate<{ loaded: boolean }>(
      'app_problem_map',
      { action: 'load_to_board', domainId: activeDomain.id, problemId: item.id },
      '已载入大黑板'
    );
    if (res?.loaded) {
      setViewingHistoryId(null);
      setActivePage('board');
    }
  };

  const handleUpdateProblemStatus = async (item: ProblemMapItem, status: ProblemStatus) => {
    if (!activeDomain) return;
    const label =
      status === 'solved'
        ? '已标记打穿'
        : status === 'needs_review'
          ? '已标记为错题'
          : '已重置为待刷';
    await mutate(
      'app_problem_map',
      { action: 'update_status', domainId: activeDomain.id, problemId: item.id, status },
      label
    );
  };

  const handleDeleteProblem = async (problemId: string) => {
    if (!activeDomain) return;
    await mutate(
      'app_problem_map',
      { action: 'delete', domainId: activeDomain.id, problemId },
      '已移除该题'
    );
  };

  const handleStartBiliQr = async () => {
    if (!appRef.current || biliAuthLoading) return;
    setBiliAuthLoading(true);
    setBiliAuthError(null);
    try {
      const res = await appRef.current.callServerTool({
        name: 'app_bili_auth',
        arguments: { action: 'qr_start' },
      });
      const textMsg = Array.isArray(res?.content)
        ? res.content
            .map((c) => (c && typeof c === 'object' && 'text' in c ? String(c.text) : ''))
            .join(' ')
            .trim()
        : '';
      if (res?.isError || /未知工具/.test(textMsg)) {
        const msg = /未知工具/.test(textMsg)
          ? '当前 MCP 进程仍是旧版，请先在插件管理中重载 Enkyklios 后再试'
          : textMsg || '获取 B 站登录二维码失败';
        setBiliAuthError(msg);
        notify(msg);
        return;
      }
      const parsed = extractStructured<{
        qrcodeKey: string;
        qrDataUrl: string;
      }>(res);
      if (parsed?.qrcodeKey && parsed?.qrDataUrl) {
        setBiliQr({
          qrcodeKey: parsed.qrcodeKey,
          qrDataUrl: parsed.qrDataUrl,
          status: 'waiting',
          message: '请用手机 B 站 App 扫码',
        });
      } else {
        const msg = '获取 B 站登录二维码失败，请重试';
        setBiliAuthError(msg);
        notify(msg);
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : '获取 B 站登录二维码失败';
      const msg = /未知工具/.test(raw)
        ? '当前 MCP 进程仍是旧版，请先在插件管理中重载 Enkyklios 后再试'
        : raw;
      setBiliAuthError(msg);
      notify(msg);
    } finally {
      setBiliAuthLoading(false);
    }
  };

  const handleToggleBiliDrawer = () => {
    const next = !showBiliDrawer;
    setShowBiliDrawer(next);
    if (next) {
      setShowHistoryDrawer(false);
      setShowTrickDrawer(false);
      if (!biliAuth.loggedIn && !biliQr && !biliAuthLoading) {
        void handleStartBiliQr();
      }
    }
  };

  const handleLogoutBili = async () => {
    if (!appRef.current || biliAuthLoading) return;
    setBiliAuthLoading(true);
    try {
      const logoutRes = await appRef.current.callServerTool({
        name: 'app_bili_auth',
        arguments: { action: 'logout' },
      });
      const parsed = extractStructured<{ auth?: BiliAuthState; deps?: BiliDepsState }>(logoutRes);
      setBiliAuth(parsed?.auth ?? { loggedIn: false });
      if (parsed?.deps) setBiliDeps(parsed.deps);
      setBiliQr(null);
      notify('已退出 B 站登录');
    } catch (err) {
      notify(err instanceof Error ? err.message : '退出 B 站登录失败');
    } finally {
      setBiliAuthLoading(false);
    }
  };

  const handleImportBili = async (e?: { preventDefault: () => void }) => {
    e?.preventDefault();
    if (!activeDomain || biliImporting || busy) return;
    const bvidOrUrl = biliInput.trim();
    if (!bvidOrUrl) {
      notify('请先贴入 BV 号或 B 站链接');
      return;
    }
    const timeRange = biliRange.trim();
    setBiliImporting(true);
    setBiliImportError(null);
    try {
      const res = await mutate<{
        imported: boolean;
        digest?: BiliDigest;
        error?: string;
      }>('app_import_bili', {
        domainId: activeDomain.id,
        ...(nextNode?.id ? { nodeId: nextNode.id } : {}),
        bvidOrUrl,
        ...(timeRange ? { timeRange } : {}),
      });
      if (res?.imported && res.digest) {
        setLastImportedBili(res.digest);
        setBiliImportError(null);
        setBiliInput('');
        setBiliRange('');
        notify(`已导入 B 站视频：${res.digest.title || res.digest.bvid}`);
      } else if (res) {
        const msg = res.error || '导入 B 站视频失败';
        setBiliImportError(msg);
        notify(msg);
      }
    } finally {
      setBiliImporting(false);
    }
  };

  const handleExtractBiliTrick = () => {
    if (!activeDomain || !lastImportedBili) return;
    const nodeLabel = nextNode?.title || displayedMainline || activeDomain.name;
    const rangeTag = lastImportedBili.timeRange ? ` ${lastImportedBili.timeRange}` : '';
    const prompt = `请读取当前节点「${nodeLabel}」刚导入的 biliDigest（${lastImportedBili.bvid}${rangeTag}），提炼 1–2 条口诀以 kind="trick" 写上大黑板。`;
    void sendOrCopy(prompt, '提炼 B 站口诀');
  };

  const toggleNode = (node: RoadmapNode) => {
    if (expandedNodeId === node.id) {
      setExpandedNodeId(null);
      return;
    }
    setExpandedNodeId(node.id);
    setNoteDraft(node.notes ?? '');
  };

  const handleSaveSnapshot = async () => {
    if (!snapStuck.trim() && !snapNext.trim()) return;
    await mutate(
      'app_log_attention',
      {
        score: latestScore ?? 5,
        trigger: 'switch-away',
        domainId: activeDomain?.id,
        resumeSnapshot: {
          stuckAt: snapStuck.trim() || '暂存当前进度',
          nextStep: snapNext.trim() || '回来从当前节点继续',
        },
      },
      '断点已保存'
    );
    setSnapStuck('');
    setSnapNext('');
    setShowSnapForm(false);
  };

  const handleRecordSession = async () => {
    const mins = Math.max(1, Number.parseInt(recMinutes, 10) || 20);
    await mutate(
      'app_record_session',
      {
        domainId: activeDomain?.id,
        durationMinutes: mins,
        takeaways: recTakeaway.trim() ? [recTakeaway.trim()] : [],
      },
      '复盘已记录'
    );
    setRecTakeaway('');
  };

  const handleExport = async () => {
    try {
      const res = await callTool<{ markdown: string }>('app_export_report', {
        scope: 'active',
        domainId: activeDomain?.id,
      });
      await navigator.clipboard.writeText(res.markdown);
      notify('Markdown 报告已复制');
    } catch (err) {
      notify(err instanceof Error ? err.message : '导出失败');
    }
  };

  const renderPageSwitch = (variant: 'board' | 'workspace') => (
    <div className={`page-switch page-switch-${variant}`} role="tablist" aria-label="页面切换">
      <button
        role="tab"
        aria-selected={activePage === 'board'}
        className={`page-tab ${activePage === 'board' ? 'active' : ''}`}
        onClick={() => setActivePage('board')}
      >
        黑板
      </button>
      <button
        role="tab"
        aria-selected={activePage === 'workspace'}
        className={`page-tab ${activePage === 'workspace' ? 'active' : ''}`}
        onClick={() => setActivePage('workspace')}
      >
        <span>工作台</span>
        {hasWorkspaceBadge && activePage === 'board' && (
          <span className="page-tab-dot" aria-label="有待处理事项" />
        )}
      </button>
    </div>
  );

  const sharedOverlay = (
    <>
      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <button
            className="lightbox-close"
            onClick={(e) => {
              e.stopPropagation();
              setLightbox(null);
            }}
            aria-label="关闭大图"
          >
            ✕
          </button>
          <img
            src={lightbox.src}
            alt={lightbox.title}
            onClick={(e) => e.stopPropagation()}
          />
          <div className="lightbox-caption">
            <strong>{lightbox.title}</strong>
            {lightbox.caption ? ` · ${lightbox.caption}` : ''}
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </>
  );

  /* ═══════════════════════════════════════════════════
     PAGE 1: Dedicated Full-Screen Handwritten Chalkboard
     ═══════════════════════════════════════════════════ */
  if (activePage === 'board') {
    return (
      <ChalkboardView
        boardSurface={boardSurface}
        pageSwitch={renderPageSwitch('board')}
        sharedOverlay={sharedOverlay}
        onToggleBoardSurface={toggleBoardSurface}
        domains={domains}
        activeDomain={activeDomain}
        busy={busy}
        sprintMode={sprintMode}
        onSwitchDomain={(domainId) =>
          void mutate('app_switch_domain', { action: 'switch', domainId }, '已切换领域')
        }
        onToggleSprintMode={() => void handleToggleSprintMode()}
        onResetDemo={() =>
          void mutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')
        }
        onSendOrCopy={(prompt, label) => void sendOrCopy(prompt, label)}
        boardHistory={boardHistory}
        viewingHistoryId={viewingHistoryId}
        historyIndex={historyIndex}
        viewingSnapshot={viewingSnapshot}
        isReadOnly={isReadOnly}
        canGoOlder={canGoOlder}
        canGoNewer={canGoNewer}
        showHistoryDrawer={showHistoryDrawer}
        onGoOlder={handleGoOlder}
        onGoNewer={handleGoNewer}
        onToggleHistoryDrawer={() =>
          setShowHistoryDrawer((v) => {
            const next = !v;
            if (next) {
              setShowTrickDrawer(false);
              setShowBiliDrawer(false);
            }
            return next;
          })
        }
        onCloseHistoryDrawer={() => setShowHistoryDrawer(false)}
        onSelectHistory={(snapId) => {
          setViewingHistoryId(snapId);
          setShowHistoryDrawer(false);
        }}
        onBackToCurrent={() => setViewingHistoryId(null)}
        onDeleteHistory={(snapId) => void handleDeleteHistory(snapId)}
        onArchiveNewPage={() => void handleArchiveNewPage()}
        onClearBoard={() => void handleClearBoard()}
        hasCurrentBoardContent={hasCurrentBoardContent}
        hasDisplayedContent={hasDisplayedContent}
        displayedMainline={displayedMainline}
        displayedNotes={displayedNotes}
        displayedProblem={displayedProblem}
        displayedVisuals={displayedVisuals}
        nextNode={nextNode}
        feishuImagesCount={feishuImages.length}
        feishuConfigured={feishu.configured}
        onPullFeishuPhoto={() => void handlePullFeishuPhoto()}
        onSyncActiveNode={() => void handleSyncActiveNode()}
        onSaveNoteAsTrick={(note) => void handleSaveNoteAsTrick(note)}
        canAddBoardNote={!isReadOnly && activeDomain !== null && displayedNotes.length < 6}
        onAddBoardNote={handleAddBoardNote}
        onUpdateBoardNote={handleUpdateBoardNote}
        onDeleteBoardNote={handleDeleteBoardNote}
        onEditingChange={setIsEditingBoardNote}
        onOpenVideoRef={(ref) => void handleOpenVideoRef(ref)}
        onCopyVideoTimestamp={(ref) => void handleCopyVideoTimestamp(ref)}
        onOpenLightbox={setLightbox}
        problemSession={problemSession}
        isProblemOverThreshold={isProblemOverThreshold}
        onProblemThresholdReached={handleProblemThresholdReached}
        stuckNudgeDismissed={stuckNudgeDismissed}
        onDismissStuckNudge={() => setStuckNudgeDismissed(true)}
        onMarkProblemSolved={(problemId) =>
          void mutate(
            'app_problem_map',
            {
              action: 'update_status',
              domainId: activeDomain?.id,
              problemId,
              status: 'solved',
            },
            '已标记打穿'
          )
        }
        onClearActiveProblem={() =>
          void mutate(
            'app_clear_board',
            { target: 'problem', domainId: activeDomain?.id },
            '例题已收起'
          )
        }
        showTrickDrawer={showTrickDrawer}
        trickScope={trickScope}
        allTricksCount={allTricks.length}
        draftTricksCount={draftTricksCount}
        nodeTricksCount={nodeTricksCount}
        visibleTricks={visibleTricks}
        onToggleTrickDrawer={() =>
          setShowTrickDrawer((v) => {
            const next = !v;
            if (next) {
              setShowHistoryDrawer(false);
              setShowBiliDrawer(false);
            }
            return next;
          })
        }
        onCloseTrickDrawer={() => setShowTrickDrawer(false)}
        onChangeTrickScope={setTrickScope}
        onResearchTrick={handleResearchTrick}
        onPromoteTrick={(trick) => void handlePromoteTrick(trick)}
        onTogglePinTrick={(trick) => void handleTogglePinTrick(trick)}
        onPinTrickToBoard={(trick) => void handlePinTrickToBoard(trick)}
        onDeleteTrick={(trickId) => void handleDeleteTrick(trickId)}
        showBiliDrawer={showBiliDrawer}
        biliAuth={biliAuth}
        biliDeps={biliDeps}
        biliQr={biliQr}
        biliAuthLoading={biliAuthLoading}
        biliAuthError={biliAuthError}
        biliInput={biliInput}
        biliRange={biliRange}
        biliImporting={biliImporting}
        biliImportError={biliImportError}
        lastImportedBili={lastImportedBili}
        onToggleBiliDrawer={handleToggleBiliDrawer}
        onCloseBiliDrawer={() => setShowBiliDrawer(false)}
        onStartBiliQr={() => void handleStartBiliQr()}
        onCancelBiliQr={() => setBiliQr(null)}
        onLogoutBili={() => void handleLogoutBili()}
        onChangeBiliInput={setBiliInput}
        onChangeBiliRange={setBiliRange}
        onImportBili={(e) => void handleImportBili(e)}
        onExtractBiliTrick={handleExtractBiliTrick}
        sessionStreak={sessionStreak}
        streakPulse={streakPulse}
        warmupSuggestions={visibleWarmupSuggestions}
        onStartWarmup={(item) => void handleStartWarmup(item)}
        onSnoozeWarmup={(items) => void handleSnoozeWarmup(items)}
      />
    );
  }

  /* ═══════════════════════════════════════════════════
     PAGE 2: Workspace (Attention, Roadmap, Inbox, Settings)
     ═══════════════════════════════════════════════════ */
  return (
    <div className="hud">
      <div className="workspace-nav-row">
        {renderPageSwitch('workspace')}
        <div className="workspace-nav-right">
          {sessionStreak > 0 && (
            <span
              className={`ws-streak-pill ${streakPulse ? 'is-pulsing' : ''}`}
              aria-live="polite"
            >
              ✦ 连击 {sessionStreak} 步
            </span>
          )}
          <button
            type="button"
            className={`ws-sprint-btn ${sprintMode ? 'active' : ''}`}
            aria-pressed={sprintMode}
            disabled={busy}
            title={
              sprintMode
                ? '极速专注模式已开启：AI 每轮 2–3 句短回复、只抛 1 个小步问题（点击关闭）'
                : '开启极速专注模式：把每轮 AI 回复压到 2–3 句，减少等待走神'
            }
            onClick={() => void handleToggleSprintMode()}
          >
            {sprintMode ? '⚡ 极速中' : '⚡ 极速'}
          </button>
          <span className="pill-ver">v1.0</span>
        </div>
      </div>

      {/* 1. 顶部品牌 + 领域切换 + 主线锚点 */}
      <header className="topbar-wrap">
        <div className="brand-row">
          <div className="brand-mark">
            <img className="brand-avatar" src={mascotAvatar} alt="Enkyklios" />
            <div className="brand-text">
              <div className="brand-title-line">
                <span className="brand-title">Enkyklios</span>
                <span className="brand-spark" aria-hidden="true">✦</span>
              </div>
              <div className="brand-sub">ἐγκύκλιος · 学习工作台</div>
            </div>
          </div>
        </div>

        <div className="topbar">
          <select
            className="domain-select"
            value={activeDomain?.id ?? ''}
            disabled={busy || domains.length === 0}
            onChange={(e) =>
              void mutate(
                'app_switch_domain',
                { action: 'switch', domainId: e.target.value },
                '已切换领域'
              )
            }
          >
            {domains.length === 0 && <option value="">尚未创建学习领域</option>}
            {domains.map((d) => (
              <option key={d.id} value={d.id}>
                {d.icon} {d.name}
              </option>
            ))}
          </select>
          <span className="pill">{state.domainStats?.masteryPercent ?? 0}%</span>
          <button
            className="icon-btn"
            title="刷新"
            onClick={() => void refreshState()}
            disabled={busy}
          >
            ↻
          </button>
        </div>

        <div
          className="progress-track"
          aria-label={`掌握度 ${state.domainStats?.masteryPercent ?? 0}%`}
        >
          <div
            className="progress-fill"
            style={{
              width: `${Math.max(0, Math.min(100, state.domainStats?.masteryPercent ?? 0))}%`,
            }}
          />
        </div>

        {activeDomain && hasConceptMap && conceptMap ? (
          <div className="concept-mainline-wrap">
            <div className="mainline-bar concept-mainline-bar" title={conceptMap.oneLiner || mainlineText}>
              <span className="mainline-tag">主线：</span>
              <span className="mainline-text">
                {conceptMap.oneLiner ? (
                  <BoardText text={conceptMap.oneLiner} inline />
                ) : (
                  <BoardText text={mainlineText} inline />
                )}
              </span>
              {conceptMap.coreConcepts.length > 0 && (
                <button
                  type="button"
                  className={`concept-map-toggle ${showConceptMap ? 'active' : ''}`}
                  aria-expanded={showConceptMap}
                  onClick={() => setShowConceptMap((v) => !v)}
                >
                  {showConceptMap ? '收起' : '关系图'}
                </button>
              )}
            </div>
            {showConceptMap && conceptMap.coreConcepts.length > 0 && (
              <ConceptMapGraph
                concepts={conceptMap.coreConcepts}
                nodes={activeDomain.nodes}
                selectedConceptId={selectedConceptId}
                onSelectConcept={(id) => setSelectedConceptId(id || null)}
              />
            )}
          </div>
        ) : activeDomain && mainlineText ? (
          <div className="mainline-bar" title={mainlineText}>
            <span className="mainline-tag">📍 主线</span>
            <span className="mainline-text">
              <BoardText text={mainlineText} inline />
            </span>
          </div>
        ) : null}
      </header>

      {/* 空状态：干净的 30 秒开场引导 */}
      {domains.length === 0 ? (
        <section className="card onboarding-card">
          <div className="mascot-hero-wrap">
            <img className="mascot-hero" src={mascotMini} alt="Enkyklios mascot" />
          </div>
          <div className="onboarding-title">欢迎使用 Enkyklios ✦</div>
          <div className="onboarding-desc">
            拆掉知识门槛、防跑偏主线锚点、注意力节律与弹性时间胶囊。<br />
            零配置即可开始你的第一门学科或技能。
          </div>
          <div className="onboarding-actions">
            <button
              className="btn btn-primary"
              onClick={() =>
                void sendOrCopy(
                  '我想用 Enkyklios 系统学习一门新东西，请用 30 秒极速问我几个问题完成学习画像建档，然后帮我拆解底层逻辑和路线图。',
                  '开始建档'
                )
              }
            >
              ▶ 开始学一门新东西（30 秒建档）
            </button>
            <button
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => void mutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')}
            >
              加载示例先看看
            </button>
          </div>
        </section>
      ) : (
        <>
          {visibleWarmupSuggestions.length > 0 && (
            <WarmupReviewCard
              suggestions={visibleWarmupSuggestions}
              busy={busy}
              onStartWarmup={(item) => void handleStartWarmup(item)}
              onSnoozeWarmup={(items) => void handleSnoozeWarmup(items)}
            />
          )}
          {/* 2. 飞书手机收件箱快览（有数据时自动出现） */}
          {feishu.recentItems.length > 0 && (
            <section className="card">
              <div className="att-header">
                <span className="section-title">📱 手机收件箱（最近 {feishu.recentItems.length} 条）</span>
                <span className="tiny muted">共 {feishu.itemCount} 条</span>
              </div>

              {feishuImages.length > 0 && (
                <div className="visual-grid">
                  {feishuImages.map((item) => (
                    <div key={item.id} className="inbox-tile">
                      {item.imageDataUrl ? (
                        <img
                          className="inbox-thumb"
                          src={item.imageDataUrl}
                          alt="飞书照片"
                          onClick={() =>
                            setLightbox({
                              src: item.imageDataUrl!,
                              title: `手机传图 · ${formatShortTime(item.receivedAt)}`,
                              caption: item.imagePath,
                            })
                          }
                        />
                      ) : (
                        <div className="visual-fallback">{item.imagePath}</div>
                      )}
                      <div className="inbox-footer">
                        <span className="inbox-time">{formatShortTime(item.receivedAt)}</span>
                        <button
                          className="mini-btn"
                          onClick={() =>
                            void sendOrCopy(
                              `我刚通过飞书传了一张照片，文件路径是 ${item.imagePath ?? ''}。请先用 read_file 查看并复述题干与已知常数，把题目通过 open_enkyklios(boardUpdate=...) 同步到 Enkyklios 侧边栏大黑板，然后一次一步带我解。`,
                              '讲这题'
                            )
                          }
                        >
                          讲这题
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {feishuTexts.map((item) => (
                <div key={item.id} className="inbox-text-item">
                  <span>{item.text}</span>
                  <span className="inbox-time">{formatShortTime(item.receivedAt)}</span>
                </div>
              ))}
            </section>
          )}

          {/* 3. 此刻下一步主卡 */}
          <section className="card hero hero-with-mascot">
            <div className="hero-body">
              {snapshot ? (
                <>
                  <div className="hero-label">⏸ 上次断点</div>
                  <div className="hero-stuck">{snapshot.stuckAt}</div>
                  <div className="hero-next">→ {snapshot.nextStep}</div>
                  <div className="hero-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() =>
                        void sendOrCopy(
                          `继续学习「${activeDomain?.name ?? '当前领域'}」。上次断点：${snapshot.stuckAt}；下一步：${snapshot.nextStep}。按短句、一步一步带我继续，末尾保留主线锚点。`,
                          '继续这一步'
                        )
                      }
                    >
                      ▶ 继续这一步
                    </button>
                    <button
                      className="btn btn-ghost"
                      disabled={busy}
                      onClick={() =>
                        void mutate(
                          'app_log_attention',
                          {
                            score: latestScore ?? 7,
                            trigger: 'manual',
                            clearResumeSnapshot: true,
                          },
                          '断点已清除'
                        )
                      }
                    >
                      清除
                    </button>
                  </div>
                </>
              ) : nextNode ? (
                <>
                  <div className="hero-label">🎯 下一步推荐</div>
                  <div className="hero-next">{nextNode.title}</div>
                  <div className="hero-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() =>
                        void sendOrCopy(
                          `开始学习「${activeDomain?.name ?? ''}」的节点「${nextNode.title}」。先问我注意力 1-10 和这次有多少时间，再按短句一步一步带我学。`,
                          nextNode.title
                        )
                      }
                    >
                      ▶ 开始学
                    </button>
                  </div>
                </>
              ) : (
                <div className="muted">还没有学习节点，直接在对话里说「我想学 XXX」即可自动拆解。</div>
              )}
            </div>
            <img className="hero-mascot" src={mascotMini} alt="Enkyklios" />
          </section>

          {/* 4. 弹性时间胶囊（无逾期负罪感） */}
          {capsules.length > 0 && (
            <section className="card">
              <div className="att-header">
                <span className="section-title">⏱ 弹性时间胶囊</span>
                <span className="tiny muted">按你此刻时间选</span>
              </div>
              <div className="capsule-row">
                {capsules.map((cap) => (
                  <button
                    key={cap.duration}
                    className="capsule-btn"
                    onClick={() =>
                      void sendOrCopy(
                        `我现在有 ${cap.duration} 时间学习「${activeDomain?.name ?? ''}」。建议任务：${cap.task}。请按这个时长设好闹钟并开始带我学。`,
                        cap.label
                      )
                    }
                  >
                    <span className="capsule-dur">{cap.duration}</span>
                    <span className="capsule-desc">{cap.task}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {/* 5. 1 秒注意力快评条 */}
      <section className="card">
        <div className="att-header">
          <span className="section-title">注意力 1–10</span>
          <button className="link-btn" onClick={() => setShowSnapForm((v) => !v)}>
            {showSnapForm ? '收起' : '⏸ 存断点'}
          </button>
        </div>
        <div className="score-row">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <button
              key={n}
              className={`score-btn tier-${scoreColorClass(n)} ${latestScore === n ? `active ${scoreColorClass(n)}` : ''}`}
              disabled={busy}
              onClick={() =>
                void mutate(
                  'app_log_attention',
                  {
                    score: n,
                    trigger: 'manual',
                    domainId: activeDomain?.id,
                  },
                  `已记 ${n}/10`
                )
              }
            >
              {n}
            </button>
          ))}
        </div>
        {latestScore !== null && (
          <div className="att-advice att-companion">
            <img className="companion-avatar" src={mascotAvatar} alt="" aria-hidden="true" />
            <div className="companion-text">
              <strong className={scoreColorClass(latestScore)}>
                {latestScore}/10 {advice.label}
              </strong>
              <span> · {advice.restAction}</span>
            </div>
          </div>
        )}

        {showSnapForm && (
          <div className="inline-form">
            <input
              className="input"
              placeholder="卡在哪里？"
              value={snapStuck}
              onChange={(e) => setSnapStuck(e.target.value)}
            />
            <input
              className="input"
              placeholder="回来第一步看什么？"
              value={snapNext}
              onChange={(e) => setSnapNext(e.target.value)}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => void handleSaveSnapshot()}
            >
              保存断点
            </button>
          </div>
        )}
      </section>

      {/* 6. 路线图极简清单 */}
      {activeDomain && activeDomain.nodes.length > 0 && (
        <section className="card list-card">
          <div className="att-header">
            <span className="section-title">
              路线图（{state.domainStats?.masteredCount ?? 0}/{activeDomain.nodes.length}）
            </span>
            {selectedConceptName ? (
              <span className="roadmap-concept-pill">
                <span>主干：{selectedConceptName}</span>
                <button
                  type="button"
                  className="roadmap-concept-clear"
                  aria-label="清除概念高亮"
                  onClick={() => setSelectedConceptId(null)}
                >
                  ×
                </button>
              </span>
            ) : (
              <span className="muted tiny">点击展开</span>
            )}
          </div>
          <div className="node-list">
            {activeDomain.nodes.map((node) => {
              const isOpen = expandedNodeId === node.id;
              const parentName = node.parentConceptId
                ? conceptNameById.get(node.parentConceptId) ?? null
                : null;
              const isConceptMatch =
                selectedConceptId !== null && node.parentConceptId === selectedConceptId;
              const isConceptDim = selectedConceptId !== null && !isConceptMatch;
              return (
                <div
                  key={node.id}
                  className={`node-item ${isConceptMatch ? 'node-concept-match' : ''} ${isConceptDim ? 'node-concept-dim' : ''}`}
                >
                  <div className="node-row" onClick={() => toggleNode(node)}>
                    <span className={`dot ${statusDotClass(node.status)}`} />
                    <span className="node-title">{node.title}</span>
                    {node.tier === 'core' && (
                      <span className="node-tier-core" title="主干核心节点">
                        主干
                      </span>
                    )}
                    {parentName && (
                      <span
                        className="node-concept-tag"
                        title={`归属主干：${parentName}`}
                      >
                        {parentName}
                      </span>
                    )}
                    <span className="node-lvl">{node.masteryLevel}/5</span>
                    <button
                      className="mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void sendOrCopy(
                          `请用苏格拉底方式辅导「${activeDomain.name}」的节点「${node.title}」，一次只推 1 个认知点并只问 1 个核心问题（单步讲透），同时把核心板书通过 open_enkyklios(boardUpdate=...) 同步到侧边栏大黑板，末尾附主线锚点。`,
                          node.title
                        );
                      }}
                    >
                      问AI
                    </button>
                  </div>
                  {isOpen && (
                    <div className="node-detail">
                      <div className="lvl-row">
                        {[0, 1, 2, 3, 4, 5].map((lv) => (
                          <button
                            key={lv}
                            className={`lvl-btn ${node.masteryLevel === lv ? 'active' : ''}`}
                            disabled={busy}
                            onClick={async () => {
                              const wasMastered = node.status === 'mastered';
                              const res = await mutate(
                                'app_update_node',
                                {
                                  domainId: activeDomain.id,
                                  nodeId: node.id,
                                  masteryLevel: lv,
                                  status:
                                    lv >= 4 ? 'mastered' : lv === 0 ? 'todo' : 'learning',
                                },
                                `掌握度 ${lv}/5`
                              );
                              if (res && lv >= 4 && !wasMastered) {
                                bumpStreak(1);
                              }
                            }}
                          >
                            {lv}
                          </button>
                        ))}
                      </div>
                      <div className="note-row">
                        <input
                          className="input"
                          placeholder="一句笔记…"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                        />
                        <button
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              'app_update_node',
                              {
                                domainId: activeDomain.id,
                                nodeId: node.id,
                                notes: noteDraft,
                              },
                              '笔记已存'
                            )
                          }
                        >
                          存
                        </button>
                      </div>
                      <div className="detail-actions">
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            void sendOrCopy(
                              `用大白话+类比重新讲一下「${activeDomain.name}」的「${node.title}」，控制在 200 字内。`,
                              '人话重讲'
                            )
                          }
                        >
                          人话重讲
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            void sendOrCopy(
                              `围绕「${activeDomain.name}」的「${node.title}」给我出 1 道防剧透巩固题。`,
                              '出题'
                            )
                          }
                        >
                          出题
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 7. 底部折叠抽屉 */}
      {activeDomain && (
        <details className="drawer pm-drawer">
          <summary>
            <span className="summary-left">
              <span>📋 考点题库（已打穿 {pmSolved}/{pmTotal}）</span>
              {pmNeedsReview > 0 && (
                <span className="badge pm-review-badge">{pmNeedsReview}</span>
              )}
              {pmTotal > 0 && pmNeedsReview === 0 && (
                <span className="badge pm-ok-badge">{pmPercent}%</span>
              )}
            </span>
            <span className="chevron" aria-hidden="true">▾</span>
          </summary>
          <div className="drawer-body">
            {pmTotal > 0 && (
              <div className="pm-progress-wrap">
                <div className="pm-progress-track" aria-label={`考点题库覆盖率 ${pmPercent}%`}>
                  <div
                    className="pm-progress-fill"
                    style={{ width: `${Math.max(0, Math.min(100, pmPercent))}%` }}
                  />
                </div>
                <span className="pm-progress-label">覆盖 {pmPercent}%</span>
              </div>
            )}

            <div className="pm-filters" role="tablist" aria-label="考点题库筛选">
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'all'}
                className={`pm-filter-btn ${problemFilter === 'all' ? 'active' : ''}`}
                onClick={() => setProblemFilter('all')}
              >
                全部 ({pmTotal})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'todo'}
                className={`pm-filter-btn ${problemFilter === 'todo' ? 'active' : ''}`}
                onClick={() => setProblemFilter('todo')}
              >
                待刷 ({pmTodoCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'needs_review'}
                className={`pm-filter-btn ${problemFilter === 'needs_review' ? 'active' : ''}`}
                onClick={() => setProblemFilter('needs_review')}
              >
                错题 ({pmNeedsReview})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'solved'}
                className={`pm-filter-btn ${problemFilter === 'solved' ? 'active' : ''}`}
                onClick={() => setProblemFilter('solved')}
              >
                已打穿 ({pmSolved})
              </button>
            </div>

            {visibleProblems.length === 0 ? (
              <div className="pm-empty">
                <div className="muted">
                  {pmTotal === 0
                    ? '还没录入考点题库。发教材习题、划重点、真题或作业照片即可自动入库。'
                    : '当前筛选下暂无题目。'}
                </div>
                {pmTotal === 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() =>
                      void sendOrCopy(
                        `请围绕「${activeDomain.name}${nextNode ? ` · ${nextNode.title}` : ''}」整理 3–5 道覆盖核心概念与高频易错点的练习题，调用 save_learning_plan(kind="problem_map", items=[...]) 写入考点题库（不要剧透答案与解析）。`,
                        '生成本节考点题单'
                      )
                    }
                  >
                    ✦ 让 AI 生成本节考点题单
                  </button>
                )}
              </div>
            ) : (
              <div className="pm-list">
                {visibleProblems.map((item) => {
                  const srcLabel = problemSourceLabel(item.source);
                  return (
                    <div
                      key={item.id}
                      className={`sub-card pm-card is-${item.status}`}
                      onClick={() => void handleLoadProblemToBoard(item)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void handleLoadProblemToBoard(item);
                        }
                      }}
                    >
                      <div className="pm-card-head">
                        <div className="pm-tags">
                          <span className={`pm-status-pill is-${item.status}`}>
                            {problemStatusLabel(item.status)}
                          </span>
                          <span className="pm-concept-tag">{item.conceptTag}</span>
                          {srcLabel && <span className="pm-source-tag">{srcLabel}</span>}
                        </div>
                        <span className="pm-attempts">试 {item.attempts} 次</span>
                      </div>
                      <div className="pm-title">{item.title}</div>
                      <BoardText text={item.prompt} className="pm-prompt" />
                      {item.status === 'needs_review' && item.lastErrorReason && (
                        <div className="pm-error-reason">
                          <strong>错因：</strong>
                          {item.lastErrorReason}
                        </div>
                      )}
                      <div className="pm-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="mini-btn pm-load-btn"
                          disabled={busy}
                          onClick={() => void handleLoadProblemToBoard(item)}
                        >
                          📌 上黑板
                        </button>
                        {item.status === 'solved' ? (
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={busy}
                            onClick={() => void handleUpdateProblemStatus(item, 'todo')}
                          >
                            ↺ 重刷
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="mini-btn pm-solve-btn"
                            disabled={busy}
                            onClick={() => void handleUpdateProblemStatus(item, 'solved')}
                          >
                            ✓ 打穿
                          </button>
                        )}
                        <button
                          type="button"
                          className="mini-btn pm-del-btn"
                          disabled={busy}
                          aria-label="删除这道题"
                          title="删除这道题"
                          onClick={() => void handleDeleteProblem(item.id)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </details>
      )}

      {activeDomain && (
        <details className="drawer">
          <summary>
            <span>破壁卡 &amp; 术语人话</span>
            <span className="chevron" aria-hidden="true">▾</span>
          </summary>
          <div className="drawer-body">
            {activeDomain.barrierMap.plainOrigin && (
              <p className="plain-p">{activeDomain.barrierMap.plainOrigin}</p>
            )}
            {activeDomain.barrierMap.fakeDifficulty.length > 0 && (
              <div className="mini-block">
                <div className="mini-label">假难（别被吓到）</div>
                <div className="muted">{activeDomain.barrierMap.fakeDifficulty.join('；')}</div>
              </div>
            )}
            {activeDomain.barrierMap.realDifficulty.length > 0 && (
              <div className="mini-block">
                <div className="mini-label">真难（花精力啃）</div>
                <div>{activeDomain.barrierMap.realDifficulty.join('；')}</div>
              </div>
            )}
            {activeDomain.barrierMap.jargonTranslator.length > 0 && (
              <div className="mini-block">
                <div className="mini-label">术语翻译</div>
                {activeDomain.barrierMap.jargonTranslator.map((j, idx) => (
                  <div key={idx} className="jargon-row">
                    <strong>{j.term}</strong>：{j.plainMeaning}
                  </div>
                ))}
              </div>
            )}
          </div>
        </details>
      )}

      {activeDomain && activeDomain.quizzes.length > 0 && (
        <details className="drawer">
          <summary>
            <span className="summary-left">
              <span>测验题</span>
              <span className="badge quiz-badge">{activeDomain.quizzes.length}</span>
            </span>
            <span className="chevron" aria-hidden="true">▾</span>
          </summary>
          <div className="drawer-body">
            {activeDomain.quizzes.map((q) => {
              const lastAttempt = q.userAttempts[q.userAttempts.length - 1];
              const answered = Boolean(lastAttempt);
              const matchedTricks = getSavedTricksForNode(q.nodeId);
              const draftAns = shortAnswerDrafts[q.id] ?? '';
              const selectedSelfScore = shortAnswerScores[q.id] ?? 3;
              return (
                <div key={q.id} className="sub-card quiz-card">
                  <div className="quiz-card-head">
                    <span className="mini-label">
                      {q.type === 'mcq' ? '选择题' : '简答题'}
                    </span>
                    {answered && (
                      <span
                        className={`quiz-status-pill ${lastAttempt.isCorrect ? 'is-ok' : 'is-bad'}`}
                      >
                        {lastAttempt.isCorrect ? '已答对' : '待巩固'}
                        {q.type === 'short-answer' && typeof lastAttempt.selfScore === 'number'
                          ? ` · ${lastAttempt.selfScore}/5`
                          : ''}
                      </span>
                    )}
                  </div>
                  <BoardText text={q.question} className="quiz-question" />
                  <TrickHint tricks={matchedTricks} />
                  {q.type === 'mcq' && q.options && q.options.length > 0 && (
                    <div className="quiz-options">
                      {q.options.map((opt, idx) => {
                        const choice = opt.match(/^([A-D])/i)?.[1]?.toUpperCase() ?? opt;
                        const isPicked = Boolean(
                          lastAttempt?.userAnswer?.trim().toUpperCase().startsWith(choice)
                        );
                        return (
                          <button
                            key={idx}
                            type="button"
                            className={`quiz-option-btn ${isPicked ? (lastAttempt?.isCorrect ? 'is-correct' : 'is-wrong') : ''}`}
                            disabled={busy}
                            onClick={async () => {
                              const res = await mutate(
                                'app_submit_quiz_answer',
                                {
                                  domainId: activeDomain.id,
                                  quizId: q.id,
                                  userAnswer: choice,
                                },
                                '已提交答案'
                              );
                              if (res) bumpStreak(1);
                            }}
                          >
                            <BoardText text={opt} inline />
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {q.type === 'short-answer' && (
                    <div className="quiz-short-answer">
                      <div className="note-row">
                        <input
                          className="input"
                          placeholder="先写下你的思路…"
                          value={draftAns}
                          onChange={(e) =>
                            setShortAnswerDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={busy || !draftAns.trim()}
                          onClick={async () => {
                            const res = await mutate(
                              'app_submit_quiz_answer',
                              {
                                domainId: activeDomain.id,
                                quizId: q.id,
                                userAnswer: draftAns.trim(),
                                selfScore: selectedSelfScore,
                              },
                              `已提交自检（自评 ${selectedSelfScore}/5）`
                            );
                            if (res) {
                              setShortAnswerDrafts((prev) => ({ ...prev, [q.id]: '' }));
                              bumpStreak(1);
                            }
                          }}
                        >
                          提交
                        </button>
                      </div>
                      <div
                        className="quiz-self-score-row"
                        role="radiogroup"
                        aria-label="简答题自评分数（0 到 5 分）"
                      >
                        <span className="quiz-self-score-label">
                          自评 {selectedSelfScore}/5 · {SHORT_ANSWER_SCORE_LABELS[selectedSelfScore]}
                        </span>
                        <div className="quiz-self-score-btns">
                          {SHORT_ANSWER_SELF_SCORES.map((score) => {
                            const tierClass =
                              score <= 1 ? 'is-tier-low' : score <= 3 ? 'is-tier-mid' : 'is-tier-high';
                            return (
                              <button
                                key={score}
                                type="button"
                                role="radio"
                                aria-checked={selectedSelfScore === score}
                                title={`${score} 分 · ${SHORT_ANSWER_SCORE_LABELS[score]}`}
                                className={`quiz-score-btn ${tierClass} ${selectedSelfScore === score ? 'active' : ''}`}
                                disabled={busy}
                                onClick={() =>
                                  setShortAnswerScores((prev) => ({ ...prev, [q.id]: score }))
                                }
                              >
                                {score}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                  {answered && (q.answer || q.explanation) && (
                    <div className="quiz-feedback">
                      {q.answer && (
                        <div>
                          <strong>参考答案：</strong>
                          <BoardText text={q.answer} inline />
                        </div>
                      )}
                      {q.explanation && (
                        <div className="muted">
                          <strong>解析：</strong>
                          <BoardText text={q.explanation} inline />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}

      <details className="drawer">
        <summary>
          <span className="summary-left">
            <span>待确认建议 &amp; 错题本</span>
            {inboxCount > 0 && <span className="badge">{inboxCount}</span>}
          </span>
          <span className="chevron" aria-hidden="true">▾</span>
        </summary>
        <div className="drawer-body">
          {pendingProposals.length === 0 && unresolvedMistakes.length === 0 && (
            <div className="muted">暂无待处理项</div>
          )}
          {pendingProposals.map((p) => (
            <div key={p.id} className="sub-card">
              <div className="mini-label">画像建议</div>
              <div>{p.reason}</div>
              <div className="detail-actions">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void mutate(
                      'app_decide_proposal',
                      { proposalId: p.id, decision: 'accept' },
                      '已采纳'
                    )
                  }
                >
                  采纳
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={busy}
                  onClick={() =>
                    void mutate(
                      'app_decide_proposal',
                      { proposalId: p.id, decision: 'dismiss' },
                      '已忽略'
                    )
                  }
                >
                  忽略
                </button>
              </div>
            </div>
          ))}
          {unresolvedMistakes.map((m) => (
            <div key={m.id} className="sub-card">
              <div className="mini-label">错题 · {m.errorReason}</div>
              <div>{m.questionSnapshot}</div>
              <TrickHint tricks={getSavedTricksForNode(m.nodeId)} />
              <button
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() =>
                  void mutate(
                    'app_resolve_mistake',
                    { domainId: activeDomain?.id, mistakeId: m.id, resolved: true },
                    '已标记掌握'
                  )
                }
              >
                标记已掌握
              </button>
            </div>
          ))}
        </div>
      </details>

      <details className="drawer">
        <summary>
          <span>复盘 / 导出 / 数据与飞书</span>
          <span className="chevron" aria-hidden="true">▾</span>
        </summary>
        <div className="drawer-body">
          {activeDomain && (
            <>
              <div className="note-row">
                <input
                  className="input"
                  placeholder="一句话收获…"
                  value={recTakeaway}
                  onChange={(e) => setRecTakeaway(e.target.value)}
                />
                <input
                  className="input mins-input"
                  type="number"
                  min={1}
                  max={240}
                  value={recMinutes}
                  onChange={(e) => setRecMinutes(e.target.value)}
                  title="时长（分钟）"
                />
              </div>
              <div className="detail-actions">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => void handleRecordSession()}
                >
                  保存复盘
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={busy}
                  onClick={() => void handleExport()}
                >
                  复制 Markdown 报告
                </button>
              </div>
            </>
          )}

          <div className="status-row">
            <span>飞书手机传图（可选）</span>
            <span
              className={`status-pill ${feishu.enabled ? 'status-on' : 'status-off'}`}
              title={feishu.lastError || undefined}
            >
              {feishu.enabled
                ? `已启用 · ${feishu.itemCount} 条`
                : feishu.configured
                  ? feishu.lastError
                    ? '已配置 · 连接异常'
                    : '已配置 · 连接未就绪'
                  : '未配置'}
            </span>
          </div>
          {!feishu.configured && (
            <div className="feishu-guide-hint">
              <div>
                可选增强：配置{' '}
                <code>~/.gemini/antigravity/plugin_data/enkyklios/feishu.json</code>（或{' '}
                <code>FEISHU_APP_ID</code> / <code>FEISHU_APP_SECRET</code>），通过长连接零公网 IP 手机拍照传题。详见{' '}
                <code>docs/feishu-setup.md</code>。
              </div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      '{\n  "appId": "cli_xxxxx",\n  "appSecret": "xxxxx"\n}\n'
                    );
                    notify('已复制 feishu.json 配置模板');
                  } catch {
                    notify('复制失败，请参考 docs/feishu-setup.md');
                  }
                }}
              >
                复制 feishu.json 模板
              </button>
            </div>
          )}

          <div className="detail-actions">
            <button
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => void mutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')}
            >
              加载示例数据
            </button>
            {confirmReset ? (
              <>
                <button
                  className="btn btn-sm btn-danger"
                  disabled={busy}
                  onClick={() => {
                    setConfirmReset(false);
                    void mutate('app_reset_store', { mode: 'empty' }, '已清空并备份旧数据');
                  }}
                >
                  确认清空
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => setConfirmReset(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() => setConfirmReset(true)}
              >
                清空重置
              </button>
            )}
          </div>
        </div>
      </details>

      {!canMessage && (
        <div className="tiny muted foot-note">全局视图：AI 按钮会自动复制提示词</div>
      )}

      {sharedOverlay}
    </div>
  );
}
