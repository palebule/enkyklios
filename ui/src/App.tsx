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
import {
  ChalkboardView,
  type BiliAuthState,
  type BiliDepsState,
  type BiliQrState,
  type LightboxImage,
} from './components/ChalkboardView.tsx';
import { WorkspaceView } from './components/WorkspaceView.tsx';
import {
  buildBiliJumpUrl,
  computeStateHash,
  extractStructured,
  formatVideoTimestamp,
  noteKindLabel,
} from './utils/app-helpers.ts';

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
  const [trickScope, setTrickScope] = useState<'node' | 'all'>('all');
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

  // Reset history & drawer state when switching domain
  const currentActiveDomainId = state?.activeDomainId ?? null;
  useEffect(() => {
    setViewingHistoryId(null);
    setShowHistoryDrawer(false);
    setShowTrickDrawer(false);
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
  const allTricks: TrickCard[] = activeDomain?.tricks ?? [];
  const draftTricksCount = allTricks.filter((t) => t.status === 'draft').length;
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
    <WorkspaceView
      pageSwitch={renderPageSwitch('workspace')}
      sharedOverlay={sharedOverlay}
      state={state}
      domains={domains}
      activeDomain={activeDomain}
      busy={busy}
      canMessage={canMessage}
      sprintMode={sprintMode}
      sessionStreak={sessionStreak}
      streakPulse={streakPulse}
      warmupSuggestions={visibleWarmupSuggestions}
      nextNode={nextNode}
      mainlineText={mainlineText}
      onToggleSprintMode={() => void handleToggleSprintMode()}
      onRefreshState={() => void refreshState()}
      onMutate={mutate}
      onCallTool={callTool}
      onSendOrCopy={(prompt, label) => void sendOrCopy(prompt, label)}
      onNotify={notify}
      onOpenLightbox={setLightbox}
      onBumpStreak={bumpStreak}
      onStartWarmup={(item) => void handleStartWarmup(item)}
      onSnoozeWarmup={(items) => void handleSnoozeWarmup(items)}
      onLoadProblemToBoard={(item) => void handleLoadProblemToBoard(item)}
      onUpdateProblemStatus={(item, status) => void handleUpdateProblemStatus(item, status)}
      onDeleteProblem={(problemId) => void handleDeleteProblem(problemId)}
    />
  );
}
