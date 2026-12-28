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
  FullAppState,
  NodeStatus,
  RoadmapNode,
  TeachingBoardSnapshot,
  TrickCard,
  TrickKind,
} from './types.ts';
import 'katex/dist/katex.min.css';
import { BoardText } from './BoardText.tsx';
import mascotAvatar from './assets/mascot-avatar.webp';
import mascotMini from './assets/mascot-mini.webp';

function extractStructured<T>(result: unknown): T | null {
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

function scoreColorClass(score: number): string {
  if (score >= 8) return 'score-peak';
  if (score >= 5) return 'score-steady';
  if (score >= 3) return 'score-dip';
  return 'score-depleted';
}

function statusDotClass(status: NodeStatus): string {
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

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '';
  }
}

function formatHistoryTime(iso: string): string {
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

function noteKindLabel(kind?: BoardNoteKind): string {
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

function trickKindLabel(kind: TrickKind): string {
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

function TrickHint({ tricks }: { tricks: TrickCard[] }) {
  if (tricks.length === 0) return null;
  return (
    <details className="trick-hint">
      <summary className="trick-hint-toggle">
        <span>💡 看看我的口诀提示</span>
        <span className="trick-hint-count">{tricks.length}</span>
      </summary>
      <div className="trick-hint-body">
        {tricks.map((t) => (
          <div key={t.id} className="trick-hint-item">
            <div className="trick-hint-item-head">
              <span className="trick-hint-kind">{trickKindLabel(t.kind)}</span>
              <span className="trick-hint-title">{t.title}</span>
            </div>
            <BoardText text={t.oneLiner} className="trick-hint-oneliner" />
            {t.boundary?.trim() && (
              <div className="trick-hint-boundary">
                <strong>适用边界：</strong>
                <BoardText text={t.boundary} inline />
              </div>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}

export function AppRoot() {
  const appRef = useRef<App | null>(null);
  const [connected, setConnected] = useState(false);
  const [canMessage, setCanMessage] = useState(false);
  const [state, setState] = useState<FullAppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const lastStateHashRef = useRef<string>('');

  const [activePage, setActivePage] = useState<'board' | 'workspace'>('board');
  const [viewingHistoryId, setViewingHistoryId] = useState<string | null>(null);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showTrickDrawer, setShowTrickDrawer] = useState(false);
  const [showBiliDrawer, setShowBiliDrawer] = useState(false);
  const [trickScope, setTrickScope] = useState<'node' | 'all'>('all');
  const [biliInput, setBiliInput] = useState('');
  const [biliRange, setBiliRange] = useState('');
  const [biliImporting, setBiliImporting] = useState(false);
  const [lastImportedBili, setLastImportedBili] = useState<BiliDigest | null>(null);
  const [biliAuth, setBiliAuth] = useState<{
    loggedIn: boolean;
    uname?: string;
    mid?: number;
    savedAt?: string;
  }>({ loggedIn: false });
  const [biliQr, setBiliQr] = useState<{
    qrcodeKey: string;
    qrDataUrl: string;
    status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';
    message: string;
  } | null>(null);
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

  const [lightbox, setLightbox] = useState<{ src: string; title: string; caption?: string } | null>(
    null
  );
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
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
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

  const refreshState = useCallback(async (silent = false) => {
    try {
      const next = await callTool<FullAppState>('app_get_state', {});
      const active = next.store.domains.find((d) => d.id === next.activeDomainId);
      const tricks = active?.tricks ?? [];
      const latestTrickUpdatedAt = tricks.reduce<string | null>((latest, t) => {
        if (!t.updatedAt) return latest;
        if (!latest || t.updatedAt > latest) return t.updatedAt;
        return latest;
      }, null);
      const hash = JSON.stringify({
        activeDomainId: next.activeDomainId,
        board: active?.teachingBoard ?? null,
        historyCount: active?.boardHistory?.length ?? 0,
        historyTop: active?.boardHistory?.[0]?.id ?? null,
        tricksCount: tricks.length,
        latestTrickUpdatedAt,
        quizzesCount: active?.quizzes.length ?? 0,
        quizAttemptsCount: (active?.quizzes ?? []).reduce(
          (sum, q) => sum + q.userAttempts.length,
          0
        ),
        mistakesCount: active?.mistakes.length ?? 0,
        mastery: next.domainStats?.masteryPercent ?? 0,
        att: next.globalStats.latestAttention?.id ?? null,
        snap: next.store.resumeSnapshot?.savedAt ?? null,
        inbox: next.feishuStatus?.itemCount ?? 0,
        inboxTop: next.feishuStatus?.recentItems[0]?.id ?? null,
        props: next.globalStats.pendingProposalsCount,
      });
      if (!silent || hash !== lastStateHashRef.current) {
        lastStateHashRef.current = hash;
        setState(next);
      }
      if (!silent) setError(null);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : String(err));
    }
  }, [callTool]);

  // Auto-sync live teaching board & mobile inbox every 2.5s while visible
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      if (busy || document.visibilityState !== 'visible') return;
      void refreshState(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [connected, busy, refreshState]);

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
        const initial = await app.callServerTool({ name: 'app_get_state', arguments: {} });
        if (!disposed) {
          const parsed = extractStructured<FullAppState>(initial);
          if (parsed) setState(parsed);
        }
        try {
          const authRes = await app.callServerTool({
            name: 'app_bili_auth',
            arguments: { action: 'status' },
          });
          if (!disposed) {
            const authParsed = extractStructured<{
              auth?: { loggedIn: boolean; uname?: string; mid?: number; savedAt?: string };
            }>(authRes);
            if (authParsed?.auth) setBiliAuth(authParsed.auth);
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
    setBiliInput('');
    setBiliRange('');
    setLastImportedBili(null);
  }, [currentActiveDomainId]);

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
        }>(res);
        if (!parsed) return;
        if (parsed.status === 'confirmed') {
          if (parsed.auth) setBiliAuth(parsed.auth);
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
      setBusy(true);
      try {
        const res = await callTool<R & { state?: FullAppState }>(toolName, args);
        if (res.state) setState(res.state);
        if (okMsg) notify(okMsg);
        return res;
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [callTool, notify]
  );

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
      },
      `已收藏「${title}」到口诀本`
    );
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
      await appRef.current.callServerTool({
        name: 'app_bili_auth',
        arguments: { action: 'logout' },
      });
      setBiliAuth({ loggedIn: false });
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
        setBiliInput('');
        setBiliRange('');
        notify(`已导入 B 站视频：${res.digest.title || res.digest.bvid}`);
      } else if (res) {
        notify(res.error || '导入 B 站视频失败');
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
    const pageIndicator = isReadOnly
      ? `历史 ${historyIndex + 1} / ${boardHistory.length}`
      : boardHistory.length > 0
        ? `当前页 · 已存 ${boardHistory.length} 页`
        : '当前页';

    return (
      <div className={`chalkboard-page surface-${boardSurface}`}>
        <header className="cb-topbar">
          <div className="cb-topbar-row">
            {renderPageSwitch('board')}
            <select
              className="cb-domain-select"
              value={activeDomain?.id ?? ''}
              disabled={busy || domains.length === 0}
              onChange={(e) =>
                void mutate(
                  'app_switch_domain',
                  { action: 'switch', domainId: e.target.value },
                  '已切换领域'
                )
              }
              aria-label="切换领域"
            >
              {domains.length === 0 && <option value="">未建领域</option>}
              {domains.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.icon} {d.name}
                </option>
              ))}
            </select>
            <button
              className="cb-surface-btn"
              title={boardSurface === 'chalkboard' ? '切换为暖米白笔记纸' : '切换为墨绿大黑板'}
              onClick={toggleBoardSurface}
            >
              {boardSurface === 'chalkboard' ? '☀ 笔记纸' : '☾ 黑板'}
            </button>
            <button
              type="button"
              className={`cb-surface-btn cb-bili-top-btn ${showBiliDrawer ? 'active' : ''} ${biliAuth.loggedIn ? 'is-logged-in' : ''}`}
              title={biliAuth.loggedIn ? `B 站已登录：${biliAuth.uname || '用户'}` : '扫码登录 B 站（持久化不掉线）'}
              onClick={handleToggleBiliDrawer}
            >
              {biliAuth.loggedIn ? `📺 ${biliAuth.uname || '已登录'}` : '📺 B站登录'}
            </button>
          </div>

          {activeDomain && (
            <div className="cb-controls-row">
              <div className="cb-pager">
                <button
                  className="cb-tool-btn cb-pager-arrow"
                  disabled={!canGoOlder}
                  onClick={handleGoOlder}
                  title="上一页（更早）"
                  aria-label="上一页"
                >
                  ‹
                </button>
                <button
                  className={`cb-tool-btn cb-history-btn ${showHistoryDrawer ? 'active' : ''}`}
                  onClick={() =>
                    setShowHistoryDrawer((v) => {
                      const next = !v;
                      if (next) {
                        setShowTrickDrawer(false);
                        setShowBiliDrawer(false);
                      }
                      return next;
                    })
                  }
                  title="查看历史板书"
                >
                  历史 ({boardHistory.length})
                </button>
                <button
                  className="cb-tool-btn cb-pager-arrow"
                  disabled={!canGoNewer}
                  onClick={handleGoNewer}
                  title="下一页（更新/回到当前）"
                  aria-label="下一页"
                >
                  ›
                </button>
              </div>
              <div className="cb-actions">
                <button
                  className="cb-tool-btn cb-research-btn"
                  disabled={busy}
                  onClick={handleResearchTrick}
                  title="让 AI 检索名师类比与口诀，验算边界后写上黑板"
                >
                  🔍 查名师口诀
                </button>
                <button
                  className={`cb-tool-btn cb-trick-btn ${showTrickDrawer ? 'active' : ''} ${draftTricksCount > 0 ? 'has-badge' : ''}`}
                  onClick={() =>
                    setShowTrickDrawer((v) => {
                      const next = !v;
                      if (next) {
                        setShowHistoryDrawer(false);
                        setShowBiliDrawer(false);
                      }
                      return next;
                    })
                  }
                  title="打开口诀本抽屉"
                >
                  💡 口诀 ({allTricks.length})
                  {draftTricksCount > 0 && (
                    <span className="cb-btn-badge cb-trick-badge">{draftTricksCount}</span>
                  )}
                </button>
                <button
                  className={`cb-tool-btn cb-takeover-btn ${feishuImages.length > 0 ? 'has-badge' : ''}`}
                  disabled={busy}
                  onClick={() => void handlePullFeishuPhoto()}
                  title="一键拉取最新飞书照片到黑板"
                >
                  📥 飞书图
                  {feishuImages.length > 0 && (
                    <span className="cb-btn-badge">{feishuImages.length}</span>
                  )}
                </button>
                <button
                  className="cb-tool-btn cb-takeover-btn"
                  disabled={busy || !nextNode}
                  onClick={() => void handleSyncActiveNode()}
                  title="一键同步当前学习节点到黑板"
                >
                  🔄 同步节点
                </button>
                <button
                  className="cb-tool-btn cb-new-btn"
                  disabled={busy || !hasCurrentBoardContent}
                  onClick={() => void handleArchiveNewPage()}
                  title="把当前板书存进历史并开启新的一页"
                >
                  + 新页
                </button>
                <button
                  className="cb-tool-btn cb-clear-btn"
                  disabled={busy || !hasCurrentBoardContent}
                  onClick={() => void handleClearBoard()}
                  title="归档当前板书后清空黑板"
                >
                  清空
                </button>
              </div>
            </div>
          )}
        </header>

        {showBiliDrawer && (
          <div className="cb-history-drawer cb-bili-drawer">
            <div className="cb-history-head">
              <span>📺 B 站账号登录</span>
              <button
                type="button"
                className="cb-link-btn"
                onClick={() => setShowBiliDrawer(false)}
              >
                收起
              </button>
            </div>
            {biliAuth.loggedIn ? (
              <div className="cb-bili-drawer-logged">
                <div className="cb-bili-auth-status">
                  ✅ 已登录 · {biliAuth.uname || 'B 站用户'}
                </div>
                <div className="cb-bili-qr-msg">
                  登录态已本地持久化（重启不掉），搜索与字幕抓取将自动复用。
                </div>
                <div className="cb-bili-qr-actions">
                  <button
                    type="button"
                    className="cb-trick-action-btn"
                    disabled={biliAuthLoading}
                    onClick={() => void handleLogoutBili()}
                  >
                    {biliAuthLoading ? '退出中…' : '退出登录'}
                  </button>
                </div>
              </div>
            ) : biliAuthLoading && !biliQr ? (
              <div className="cb-bili-qr-msg">正在生成 B 站登录二维码…</div>
            ) : biliAuthError ? (
              <div className="cb-bili-drawer-logged">
                <div className="cb-bili-auth-error">{biliAuthError}</div>
                <div className="cb-bili-qr-actions">
                  <button
                    type="button"
                    className="cb-trick-action-btn cb-bili-extract-btn"
                    disabled={biliAuthLoading}
                    onClick={() => void handleStartBiliQr()}
                  >
                    重试
                  </button>
                </div>
              </div>
            ) : biliQr ? (
              <div className="cb-bili-qr-box">
                <img
                  src={biliQr.qrDataUrl}
                  alt="B站扫码登录"
                  className="cb-bili-qr-img"
                />
                <div className="cb-bili-qr-meta">
                  <div className="cb-bili-qr-msg">{biliQr.message}</div>
                  <div className="cb-bili-qr-actions">
                    <button
                      type="button"
                      className="cb-trick-action-btn cb-bili-extract-btn"
                      disabled={biliAuthLoading}
                      onClick={() => void handleStartBiliQr()}
                    >
                      刷新二维码
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="cb-bili-qr-actions">
                <button
                  type="button"
                  className="cb-trick-action-btn cb-bili-extract-btn"
                  disabled={biliAuthLoading}
                  onClick={() => void handleStartBiliQr()}
                >
                  生成登录二维码
                </button>
              </div>
            )}
          </div>
        )}

        {showHistoryDrawer && activeDomain && (
          <div className="cb-history-drawer">
            <div className="cb-history-head">
              <span>历史板书（最近 {boardHistory.length}/30 页）</span>
              <button
                className="cb-link-btn"
                onClick={() => setShowHistoryDrawer(false)}
              >
                收起
              </button>
            </div>
            {boardHistory.length === 0 ? (
              <div className="cb-history-empty">还没有存档页，点击「+ 新页」或覆盖更新板书时会自动留存。</div>
            ) : (
              <div className="cb-history-list">
                {boardHistory.map((snap, idx) => (
                  <div
                    key={snap.id}
                    className={`cb-history-item ${viewingHistoryId === snap.id ? 'active' : ''}`}
                    onClick={() => {
                      setViewingHistoryId(snap.id);
                      setShowHistoryDrawer(false);
                    }}
                  >
                    <div className="cb-history-item-main">
                      <span className="cb-history-idx">#{boardHistory.length - idx}</span>
                      <span className="cb-history-title" title={snap.title}>
                        {snap.title}
                      </span>
                    </div>
                    <div className="cb-history-item-meta">
                      <span>{formatHistoryTime(snap.savedAt)}</span>
                      <span>{snap.notes.length} 块</span>
                      <button
                        className="cb-history-del"
                        disabled={busy}
                        title="删除这页历史"
                        aria-label="删除这页历史"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteHistory(snap.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {showTrickDrawer && activeDomain && (
          <div className="cb-trick-drawer">
            <div className="cb-history-head cb-trick-head">
              <div className="cb-trick-head-left">
                <span>口诀本（{allTricks.length}）</span>
                <div className="cb-trick-scope" role="tablist" aria-label="口诀筛选">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={trickScope === 'node'}
                    className={`cb-trick-scope-btn ${trickScope === 'node' ? 'active' : ''}`}
                    onClick={() => setTrickScope('node')}
                  >
                    当前节点 ({nodeTricksCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={trickScope === 'all'}
                    className={`cb-trick-scope-btn ${trickScope === 'all' ? 'active' : ''}`}
                    onClick={() => setTrickScope('all')}
                  >
                    全部 ({allTricks.length})
                  </button>
                </div>
              </div>
              <button
                className="cb-link-btn"
                onClick={() => setShowTrickDrawer(false)}
              >
                收起
              </button>
            </div>
            <details className="cb-bili-bar">
              <summary className="cb-bili-summary">
                <span>📺 导入 B 站视频</span>
                <span
                  className={`cb-bili-badge ${biliAuth.loggedIn ? 'is-ok' : 'is-warn'}`}
                  title={biliAuth.loggedIn ? `已登录 ${biliAuth.uname || ''}` : '未登录 B 站，点开可扫码登录'}
                >
                  {biliAuth.loggedIn ? `已登录${biliAuth.uname ? ` · ${biliAuth.uname}` : ''}` : '未登录'}
                </span>
                {lastImportedBili && (
                  <span className="cb-bili-badge" title={lastImportedBili.title || lastImportedBili.bvid}>
                    已就绪 · {lastImportedBili.bvid}
                  </span>
                )}
              </summary>
              <div className="cb-bili-auth-row">
                <span className="cb-bili-auth-status">
                  {biliAuth.loggedIn
                    ? `✅ 已登录 · ${biliAuth.uname || 'B 站用户'}`
                    : '未登录（扫码可解锁搜索与 CC/AI 字幕）'}
                </span>
                {biliAuth.loggedIn ? (
                  <button
                    type="button"
                    className="cb-trick-action-btn"
                    disabled={biliAuthLoading}
                    onClick={() => void handleLogoutBili()}
                  >
                    {biliAuthLoading ? '退出中…' : '退出'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cb-trick-action-btn cb-bili-extract-btn"
                    disabled={biliAuthLoading}
                    onClick={() => void handleStartBiliQr()}
                  >
                    {biliAuthLoading ? '获取中…' : '扫码登录'}
                  </button>
                )}
              </div>
              {biliQr && (
                <div className="cb-bili-qr-box">
                  <img
                    src={biliQr.qrDataUrl}
                    alt="B站扫码登录"
                    className="cb-bili-qr-img"
                  />
                  <div className="cb-bili-qr-meta">
                    <div className="cb-bili-qr-msg">{biliQr.message}</div>
                    <div className="cb-bili-qr-actions">
                      <button
                        type="button"
                        className="cb-trick-action-btn"
                        disabled={biliAuthLoading}
                        onClick={() => void handleStartBiliQr()}
                      >
                        刷新
                      </button>
                      <button
                        type="button"
                        className="cb-trick-action-btn"
                        onClick={() => setBiliQr(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                </div>
              )}
              <form className="cb-bili-form" onSubmit={(e) => void handleImportBili(e)}>
                <input
                  type="text"
                  className="cb-bili-input"
                  value={biliInput}
                  disabled={busy || biliImporting}
                  placeholder="贴 BV 号或链接"
                  aria-label="B 站 BV 号或链接"
                  onChange={(e) => setBiliInput(e.target.value)}
                />
                <input
                  type="text"
                  className="cb-bili-input cb-bili-range"
                  value={biliRange}
                  disabled={busy || biliImporting}
                  placeholder="08:15-12:40"
                  aria-label="可选时间区间"
                  onChange={(e) => setBiliRange(e.target.value)}
                />
                <button
                  type="submit"
                  className="cb-trick-action-btn cb-bili-submit-btn"
                  disabled={busy || biliImporting || !biliInput.trim()}
                >
                  {biliImporting ? '导入中…' : '导入'}
                </button>
              </form>
              {lastImportedBili && (
                <div className="cb-bili-result">
                  <span
                    className="cb-bili-result-title"
                    title={`${lastImportedBili.title} · ${lastImportedBili.sourceKind}`}
                  >
                    {lastImportedBili.title || lastImportedBili.bvid}
                    {lastImportedBili.timeRange ? ` (${lastImportedBili.timeRange})` : ''}
                  </span>
                  <button
                    type="button"
                    className="cb-trick-action-btn cb-bili-extract-btn"
                    disabled={busy}
                    onClick={handleExtractBiliTrick}
                  >
                    让 AI 提炼口诀
                  </button>
                </div>
              )}
            </details>
            {visibleTricks.length === 0 ? (
              <div className="cb-history-empty">
                {trickScope === 'node'
                  ? '当前节点还没有口诀，可点「🔍 查名师口诀」或在板书右上角点「⭐ 收藏」。'
                  : '还没有收藏口诀，点「🔍 查名师口诀」或在板书右上角点「⭐ 收藏」。'}
              </div>
            ) : (
              <div className="cb-trick-list">
                {visibleTricks.map((t) => {
                  const isDraft = t.status === 'draft';
                  return (
                    <div
                      key={t.id}
                      className={`cb-trick-card ${isDraft ? 'is-draft' : ''} ${t.pinned ? 'is-pinned' : ''}`}
                    >
                      <div className="cb-trick-card-head">
                        <div className="cb-trick-card-title-wrap">
                          <span className="cb-trick-kind-pill">{trickKindLabel(t.kind)}</span>
                          <span className="cb-trick-title">{t.title}</span>
                          {isDraft && <span className="cb-trick-status-draft">待确认</span>}
                        </div>
                        <div className="cb-trick-actions">
                          {isDraft ? (
                            <button
                              type="button"
                              className="cb-trick-action-btn cb-trick-confirm-btn"
                              disabled={busy}
                              title="确认并转正到口诀本"
                              onClick={() => void handlePromoteTrick(t)}
                            >
                              ✓ 转正
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className={`cb-trick-action-btn cb-trick-star-btn ${t.pinned ? 'active' : ''}`}
                                disabled={busy}
                                title={t.pinned ? '取消置顶' : '置顶口诀'}
                                aria-label={t.pinned ? '取消置顶' : '置顶口诀'}
                                onClick={() => void handleTogglePinTrick(t)}
                              >
                                {t.pinned ? '⭐' : '☆'}
                              </button>
                              <button
                                type="button"
                                className="cb-trick-action-btn cb-trick-pin-btn"
                                disabled={busy}
                                title="作为口诀板书贴上黑板"
                                onClick={() => void handlePinTrickToBoard(t)}
                              >
                                📌 贴上黑板
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="cb-history-del cb-trick-del-btn"
                            disabled={busy}
                            title="删除这条口诀"
                            aria-label="删除这条口诀"
                            onClick={() => void handleDeleteTrick(t.id)}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                      <BoardText text={t.oneLiner} className="cb-trick-oneliner" />
                      {(t.boundary || t.source) && (
                        <div className="cb-trick-meta">
                          {t.boundary && (
                            <span className="cb-trick-meta-line">
                              <strong>边界：</strong>
                              <BoardText text={t.boundary} inline />
                            </span>
                          )}
                          {t.source && (
                            <span className="cb-trick-meta-line">
                              <strong>出处：</strong>
                              {t.source}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {isReadOnly && viewingSnapshot && (
          <div className="cb-readonly-bar">
            <span className="cb-readonly-label">
              📜 历史板书（只读）· {formatHistoryTime(viewingSnapshot.savedAt)}
            </span>
            <button
              className="cb-link-btn"
              onClick={() => setViewingHistoryId(null)}
            >
              回到当前
            </button>
          </div>
        )}

        <main className="cb-canvas">
          {domains.length === 0 ? (
            <div className="cb-empty cb-welcome">
              <div className="cb-empty-mark" aria-hidden="true">✦</div>
              <div className="cb-empty-title">大黑板已擦净，随时开讲</div>
              <div className="cb-empty-desc">
                还没创建学习领域。30 秒建档后，AI 老师会把公式、矩阵推导和易错点手写在这块黑板上。
              </div>
              <div className="cb-empty-actions">
                <button
                  className="cb-cta-btn"
                  onClick={() =>
                    void sendOrCopy(
                      '我想用 Enkyklios 系统学习一门新东西，请用 30 秒极速问我几个问题完成学习画像建档，然后帮我拆解底层逻辑和路线图。',
                      '开始建档'
                    )
                  }
                >
                  ▶ 开始学一门新东西
                </button>
                <button
                  className="cb-ghost-btn"
                  disabled={busy}
                  onClick={() => void mutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')}
                >
                  加载示例先看看
                </button>
              </div>
            </div>
          ) : !hasDisplayedContent ? (
            <div className="cb-empty">
              <div className="cb-empty-mark" aria-hidden="true">✎</div>
              <div className="cb-empty-title">这一页还是空白的</div>
              <div className="cb-empty-desc">
                在聊天框提问，老师会把核心概念、公式推导与例题直接写在这块黑板上。
              </div>
              <div className="cb-empty-actions">
                <button
                  className="cb-cta-btn"
                  onClick={() =>
                    void sendOrCopy(
                      `请把我们当前要学的「${activeDomain?.name ?? '主题'}${nextNode ? ` · ${nextNode.title}` : ''}」的核心概念/公式/推导步骤/易错点通过 open_enkyklios(boardUpdate=...) 写到侧边栏大黑板，聊天框只保留简短引导与 1 个提问。`,
                      '写上黑板'
                    )
                  }
                >
                  ✦ 让 AI 写这一页板书
                </button>
                <button
                  className="cb-ghost-btn"
                  disabled={busy || !nextNode}
                  onClick={() => void handleSyncActiveNode()}
                >
                  🔄 同步当前学习节点
                </button>
                <button
                  className="cb-ghost-btn"
                  disabled={busy}
                  onClick={() => void handlePullFeishuPhoto()}
                >
                  📥 拉取最新飞书照片{feishuImages.length > 0 ? ` (${feishuImages.length})` : ''}
                </button>
              </div>
            </div>
          ) : (
            <div className="cb-writing-area">
              {displayedMainline && (
                <div className="cb-mainline">
                  <span className="cb-mainline-chalk">
                    <BoardText text={displayedMainline} inline />
                  </span>
                  {!isReadOnly && (
                    <span className="live-pill cb-live-pill" title="每 2.5 秒自动与 AI 板书同步">
                      <span className="live-dot" />
                      LIVE
                    </span>
                  )}
                </div>
              )}

              {displayedNotes.length > 0 && (
                <div className="board-sheet cb-sheet">
                  {displayedNotes.map((n) => (
                    <article key={n.id} className={`board-section note-${n.kind ?? 'concept'}`}>
                      <div className="board-section-head">
                        <span className={`chalk-marker marker-${n.kind ?? 'concept'}`} aria-hidden="true" />
                        <span className="board-section-title">
                          {n.title || noteKindLabel(n.kind)}
                        </span>
                        <div className="board-section-meta">
                          {n.title && (
                            <span className={`note-tag tag-${n.kind ?? 'concept'}`}>
                              {noteKindLabel(n.kind)}
                            </span>
                          )}
                          {!isReadOnly && n.content.trim() && (
                            <button
                              type="button"
                              className="board-save-trick-btn"
                              disabled={busy}
                              title="收藏到口诀本"
                              onClick={() => void handleSaveNoteAsTrick(n)}
                            >
                              ⭐ 收藏
                            </button>
                          )}
                        </div>
                      </div>
                      <BoardText text={n.content} className="board-section-body" />
                    </article>
                  ))}
                </div>
              )}

              {displayedProblem && (
                <aside className="problem-corner">
                  <div className="att-header problem-corner-head">
                    <span className="problem-corner-badge">
                      📌 {displayedProblem.title || '例题'}
                    </span>
                    {!isReadOnly && (
                      <div className="problem-corner-actions">
                        {displayedProblem.title === '飞书拍照题目' && (
                          <button
                            className="cb-link-btn cb-ai-teach-btn"
                            disabled={busy}
                            onClick={() =>
                              void sendOrCopy(
                                `我刚把飞书拍照题目${displayedProblem.constants?.[0] ? `（${displayedProblem.constants[0]}）` : ''}拉到了 Enkyklios 大黑板，请先复述题干与已知常数，再用苏格拉底式单步引导我解答。`,
                                '让 AI 讲这题'
                              )
                            }
                          >
                            ▶ 让 AI 讲这题
                          </button>
                        )}
                        <button
                          className="cb-link-btn"
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              'app_clear_board',
                              { target: 'problem', domainId: activeDomain?.id },
                              '例题已收起'
                            )
                          }
                        >
                          收起
                        </button>
                      </div>
                    )}
                  </div>
                  <BoardText text={displayedProblem.stem} className="problem-stem" />
                  {displayedProblem.constants && displayedProblem.constants.length > 0 && (
                    <div className="chip-row">
                      {displayedProblem.constants.map((c, idx) => (
                        <span key={idx} className="const-chip">
                          <BoardText text={c} inline />
                        </span>
                      ))}
                    </div>
                  )}
                  {displayedProblem.currentStep && (
                    <div className="problem-step">
                      <strong>当前卡点：</strong>
                      <BoardText text={displayedProblem.currentStep} inline />
                    </div>
                  )}
                </aside>
              )}

              {displayedVisuals.length > 0 && (
                <div className="visual-grid cb-visual-grid">
                  {displayedVisuals.map((v) => (
                    <div
                      key={v.id}
                      className="visual-tile"
                      onClick={() => {
                        if (v.imageDataUrl) {
                          setLightbox({
                            src: v.imageDataUrl,
                            title: v.title,
                            caption: v.caption,
                          });
                        }
                      }}
                    >
                      {v.imageDataUrl ? (
                        <img src={v.imageDataUrl} alt={v.title} />
                      ) : (
                        <div className="visual-fallback">{v.imagePath}</div>
                      )}
                      <div className="visual-meta" title={v.caption || v.title}>
                        {v.title}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>

        <footer className="chalk-tray" aria-label="粉笔槽">
          <div className="chalk-sticks" aria-hidden="true">
            <span className="chalk-stick chalk-white" />
            <span className="chalk-stick chalk-yellow" />
            <span className="chalk-stick chalk-blue" />
            <span className="chalk-eraser" />
          </div>
          <div className="chalk-tray-meta">{pageIndicator}</div>
        </footer>

        {sharedOverlay}
      </div>
    );
  }

  /* ═══════════════════════════════════════════════════
     PAGE 2: Workspace (Attention, Roadmap, Inbox, Settings)
     ═══════════════════════════════════════════════════ */
  return (
    <div className="hud">
      <div className="workspace-nav-row">
        {renderPageSwitch('workspace')}
        <span className="pill-ver">v1.0</span>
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

        {activeDomain && mainlineText && (
          <div className="mainline-bar" title={mainlineText}>
            <span className="mainline-tag">📍 主线</span>
            <span className="mainline-text">
              <BoardText text={mainlineText} inline />
            </span>
          </div>
        )}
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
            <span className="muted tiny">点击展开</span>
          </div>
          <div className="node-list">
            {activeDomain.nodes.map((node) => {
              const isOpen = expandedNodeId === node.id;
              return (
                <div key={node.id} className="node-item">
                  <div className="node-row" onClick={() => toggleNode(node)}>
                    <span className={`dot ${statusDotClass(node.status)}`} />
                    <span className="node-title">{node.title}</span>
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
                            onClick={() =>
                              void mutate(
                                'app_update_node',
                                {
                                  domainId: activeDomain.id,
                                  nodeId: node.id,
                                  masteryLevel: lv,
                                  status:
                                    lv >= 4 ? 'mastered' : lv === 0 ? 'todo' : 'learning',
                                },
                                `掌握度 ${lv}/5`
                              )
                            }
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
                            onClick={() =>
                              void mutate(
                                'app_submit_quiz_answer',
                                {
                                  domainId: activeDomain.id,
                                  quizId: q.id,
                                  userAnswer: choice,
                                },
                                '已提交答案'
                              )
                            }
                          >
                            <BoardText text={opt} inline />
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {q.type === 'short-answer' && (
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
                              selfScore: 3,
                            },
                            '已提交自检'
                          );
                          if (res) {
                            setShortAnswerDrafts((prev) => ({ ...prev, [q.id]: '' }));
                          }
                        }}
                      >
                        提交
                      </button>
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
            <span className={`status-pill ${feishu.enabled ? 'status-on' : 'status-off'}`}>
              {feishu.enabled ? `已启用 · ${feishu.itemCount} 条` : '未配置'}
            </span>
          </div>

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
