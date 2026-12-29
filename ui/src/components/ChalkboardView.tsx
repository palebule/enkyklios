import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type {
  BiliDigest,
  BoardNote,
  BoardNoteKind,
  BoardProblem,
  BoardVideoRef,
  BoardVisual,
  LearningDomain,
  RoadmapNode,
  TeachingBoardSnapshot,
  TrickCard,
  WarmupSuggestion,
} from '../types.ts';
import { BoardText } from '../BoardText.tsx';
import { ProblemTimer } from './ProblemTimer.tsx';
import { WarmupReviewCard } from './WarmupReviewCard.tsx';
import {
  formatHistoryTime,
  formatVideoTimestamp,
  noteKindLabel,
  trickKindLabel,
} from '../utils/app-helpers.ts';

export interface BiliDepsState {
  ytDlp: boolean;
  whisper: 'mlx_whisper' | 'whisper' | null;
  ffmpeg: boolean;
}

const BOARD_NOTE_KIND_OPTIONS: Array<{ value: BoardNoteKind; label: string }> = [
  { value: 'concept', label: '要点' },
  { value: 'formula', label: '公式' },
  { value: 'step', label: '步骤' },
  { value: 'warning', label: '易错' },
  { value: 'trick', label: '口诀' },
];

function biliSourceKindLabel(sourceKind: BiliDigest['sourceKind']): string {
  switch (sourceKind) {
    case 'subtitle':
      return 'CC/AI 字幕';
    case 'whisper':
      return '本地 Whisper 转写';
    default:
      return '评论与简介降级';
  }
}

export interface BiliAuthState {
  loggedIn: boolean;
  uname?: string;
  mid?: number;
  savedAt?: string;
}

export interface BiliQrState {
  qrcodeKey: string;
  qrDataUrl: string;
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';
  message: string;
}

export interface LightboxImage {
  src: string;
  title: string;
  caption?: string;
}

export interface ChalkboardViewProps {
  // Chrome & surface
  boardSurface: 'chalkboard' | 'paper';
  pageSwitch: ReactNode;
  sharedOverlay: ReactNode;
  onToggleBoardSurface: () => void;

  // Domain & global controls
  domains: LearningDomain[];
  activeDomain: LearningDomain | null;
  busy: boolean;
  sprintMode: boolean;
  onSwitchDomain: (domainId: string) => void;
  onToggleSprintMode: () => void;
  onResetDemo: () => void;
  onSendOrCopy: (prompt: string, label: string) => void;

  // History & pagination
  boardHistory: TeachingBoardSnapshot[];
  viewingHistoryId: string | null;
  historyIndex: number;
  viewingSnapshot: TeachingBoardSnapshot | null;
  isReadOnly: boolean;
  canGoOlder: boolean;
  canGoNewer: boolean;
  showHistoryDrawer: boolean;
  onGoOlder: () => void;
  onGoNewer: () => void;
  onToggleHistoryDrawer: () => void;
  onCloseHistoryDrawer: () => void;
  onSelectHistory: (snapId: string) => void;
  onBackToCurrent: () => void;
  onDeleteHistory: (snapId: string) => void;
  onArchiveNewPage: () => void;
  onClearBoard: () => void;

  // Board display & actions
  hasCurrentBoardContent: boolean;
  hasDisplayedContent: boolean;
  displayedMainline: string;
  displayedNotes: BoardNote[];
  displayedProblem?: BoardProblem;
  displayedVisuals: BoardVisual[];
  nextNode: RoadmapNode | null;
  feishuImagesCount: number;
  feishuConfigured: boolean;
  onPullFeishuPhoto: () => void;
  onSyncActiveNode: () => void;
  onSaveNoteAsTrick: (note: BoardNote) => void;
  canAddBoardNote: boolean;
  onAddBoardNote: (draft: { title?: string; content: string; kind: BoardNoteKind }) => Promise<boolean>;
  onUpdateBoardNote: (
    noteId: string,
    patch: { title: string; content: string; kind: BoardNoteKind }
  ) => Promise<boolean>;
  onDeleteBoardNote: (noteId: string) => Promise<boolean>;
  onEditingChange?: (editing: boolean) => void;
  onOpenVideoRef: (ref: BoardVideoRef) => void;
  onCopyVideoTimestamp: (ref: BoardVideoRef) => void;
  onOpenLightbox: (img: LightboxImage) => void;

  // Problem corner
  problemSession: { key: string; startedAt: number } | null;
  isProblemOverThreshold: boolean;
  onProblemThresholdReached: () => void;
  stuckNudgeDismissed: boolean;
  onDismissStuckNudge: () => void;
  onMarkProblemSolved: (problemId: string) => void;
  onClearActiveProblem: () => void;

  // Tricks drawer
  showTrickDrawer: boolean;
  trickScope: 'node' | 'all';
  allTricksCount: number;
  draftTricksCount: number;
  nodeTricksCount: number;
  visibleTricks: TrickCard[];
  onToggleTrickDrawer: () => void;
  onCloseTrickDrawer: () => void;
  onChangeTrickScope: (scope: 'node' | 'all') => void;
  onResearchTrick: () => void;
  onPromoteTrick: (trick: TrickCard) => void;
  onTogglePinTrick: (trick: TrickCard) => void;
  onPinTrickToBoard: (trick: TrickCard) => void;
  onDeleteTrick: (trickId: string) => void;

  // Bilibili drawer & import bar
  showBiliDrawer: boolean;
  biliAuth: BiliAuthState;
  biliDeps: BiliDepsState | null;
  biliQr: BiliQrState | null;
  biliAuthLoading: boolean;
  biliAuthError: string | null;
  biliInput: string;
  biliRange: string;
  biliImporting: boolean;
  biliImportError: string | null;
  lastImportedBili: BiliDigest | null;
  onToggleBiliDrawer: () => void;
  onCloseBiliDrawer: () => void;
  onStartBiliQr: () => void;
  onCancelBiliQr: () => void;
  onLogoutBili: () => void;
  onChangeBiliInput: (value: string) => void;
  onChangeBiliRange: (value: string) => void;
  onImportBili: (e?: FormEvent<HTMLFormElement>) => void;
  onExtractBiliTrick: () => void;

  // Chalk tray footer
  sessionStreak: number;
  streakPulse: boolean;

  // Guilt-free warmup
  warmupSuggestions: WarmupSuggestion[];
  onStartWarmup: (item: WarmupSuggestion) => void;
  onSnoozeWarmup: (items: WarmupSuggestion[]) => void;
}

export function ChalkboardView({
  boardSurface,
  pageSwitch,
  sharedOverlay,
  onToggleBoardSurface,
  domains,
  activeDomain,
  busy,
  sprintMode,
  onSwitchDomain,
  onToggleSprintMode,
  onResetDemo,
  onSendOrCopy,
  boardHistory,
  viewingHistoryId,
  historyIndex,
  viewingSnapshot,
  isReadOnly,
  canGoOlder,
  canGoNewer,
  showHistoryDrawer,
  onGoOlder,
  onGoNewer,
  onToggleHistoryDrawer,
  onCloseHistoryDrawer,
  onSelectHistory,
  onBackToCurrent,
  onDeleteHistory,
  onArchiveNewPage,
  onClearBoard,
  hasCurrentBoardContent,
  hasDisplayedContent,
  displayedMainline,
  displayedNotes,
  displayedProblem,
  displayedVisuals,
  nextNode,
  feishuImagesCount,
  feishuConfigured,
  onPullFeishuPhoto,
  onSyncActiveNode,
  onSaveNoteAsTrick,
  canAddBoardNote,
  onAddBoardNote,
  onUpdateBoardNote,
  onDeleteBoardNote,
  onEditingChange,
  onOpenVideoRef,
  onCopyVideoTimestamp,
  onOpenLightbox,
  problemSession,
  isProblemOverThreshold,
  onProblemThresholdReached,
  stuckNudgeDismissed,
  onDismissStuckNudge,
  onMarkProblemSolved,
  onClearActiveProblem,
  showTrickDrawer,
  trickScope,
  allTricksCount,
  draftTricksCount,
  nodeTricksCount,
  visibleTricks,
  onToggleTrickDrawer,
  onCloseTrickDrawer,
  onChangeTrickScope,
  onResearchTrick,
  onPromoteTrick,
  onTogglePinTrick,
  onPinTrickToBoard,
  onDeleteTrick,
  showBiliDrawer,
  biliAuth,
  biliDeps,
  biliQr,
  biliAuthLoading,
  biliAuthError,
  biliInput,
  biliRange,
  biliImporting,
  biliImportError,
  lastImportedBili,
  onToggleBiliDrawer,
  onCloseBiliDrawer,
  onStartBiliQr,
  onCancelBiliQr,
  onLogoutBili,
  onChangeBiliInput,
  onChangeBiliRange,
  onImportBili,
  onExtractBiliTrick,
  sessionStreak,
  streakPulse,
  warmupSuggestions,
  onStartWarmup,
  onSnoozeWarmup,
}: ChalkboardViewProps) {
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editKind, setEditKind] = useState<BoardNoteKind>('concept');
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const onEditingChangeRef = useRef(onEditingChange);
  onEditingChangeRef.current = onEditingChange;
  const isEditingBoardNote = editingNoteId !== null;

  useEffect(() => {
    setEditingNoteId(null);
  }, [isReadOnly, activeDomain?.id]);

  useEffect(() => {
    onEditingChangeRef.current?.(isEditingBoardNote);
  }, [isEditingBoardNote]);

  useEffect(() => {
    return () => {
      onEditingChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    setShowMoreMenu(false);
  }, [activeDomain?.id, showHistoryDrawer, showTrickDrawer, showBiliDrawer]);

  useEffect(() => {
    if (!showMoreMenu) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (e.target instanceof Node && moreMenuRef.current?.contains(e.target)) {
        return;
      }
      setShowMoreMenu(false);
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showMoreMenu]);

  const startNewNote = () => {
    setEditingNoteId('__new__');
    setEditTitle('');
    setEditContent('');
    setEditKind('concept');
  };

  const startEditNote = (note: BoardNote) => {
    setEditingNoteId(note.id);
    setEditTitle(note.title ?? '');
    setEditContent(note.content);
    setEditKind(note.kind ?? 'concept');
  };

  const cancelEditNote = () => {
    setEditingNoteId(null);
  };

  const submitEditNote = async () => {
    const trimmed = editContent.trim();
    if (!trimmed || busy) return;
    const ok =
      editingNoteId === '__new__'
        ? await onAddBoardNote({
            title: editTitle.trim() || undefined,
            content: trimmed,
            kind: editKind,
          })
        : editingNoteId
          ? await onUpdateBoardNote(editingNoteId, {
              title: editTitle.trim(),
              content: trimmed,
              kind: editKind,
            })
          : false;
    if (ok) {
      setEditingNoteId(null);
    }
  };

  const handleEditKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void submitEditNote();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEditNote();
    }
  };

  const renderBiliDepsBar = () => {
    if (!biliDeps) return null;
    return (
      <div className="cb-bili-deps" aria-label="B 站抓取依赖状态">
        <span className={`cb-bili-dep-pill ${biliAuth.loggedIn ? 'is-ok' : 'is-warn'}`}>
          {biliAuth.loggedIn ? '登录态：已登录' : '登录态：未登录 · 易触发 412'}
        </span>
        <span className={`cb-bili-dep-pill ${biliDeps.ytDlp ? 'is-ok' : 'is-warn'}`}>
          {biliDeps.ytDlp ? 'yt-dlp：已就绪' : 'yt-dlp：未安装 · 无法拉字幕'}
        </span>
        <span className={`cb-bili-dep-pill ${biliDeps.whisper ? 'is-ok' : 'is-muted'}`}>
          {biliDeps.whisper
            ? `Whisper：已就绪 (${biliDeps.whisper})`
            : 'Whisper：未安装 · 无字幕时降级评论'}
        </span>
      </div>
    );
  };

  const renderBiliDiagnostics = () => {
    const showDigestDiag =
      lastImportedBili && (lastImportedBili.sourceKind !== 'subtitle' || Boolean(lastImportedBili.note));
    if (!biliImportError && !showDigestDiag) return null;
    return (
      <>
        {biliImportError && (
          <div className="cb-bili-diag is-error" role="alert">
            <div className="cb-bili-diag-head">导入失败</div>
            <div className="cb-bili-diag-body">{biliImportError}</div>
            <div className="cb-bili-diag-hint">
              {/412|风控|登录/.test(biliImportError)
                ? '下一步：请点击上方扫码登录 B 站后重试导入。'
                : '下一步：请检查 BV 号/链接格式或时间区间（如 08:15-12:40）。'}
            </div>
          </div>
        )}
        {showDigestDiag && lastImportedBili && (
          <div
            className={`cb-bili-diag ${lastImportedBili.sourceKind === 'comments-fallback' ? 'is-warn' : 'is-info'}`}
          >
            <div className="cb-bili-diag-head">
              来源：{biliSourceKindLabel(lastImportedBili.sourceKind)}
            </div>
            {lastImportedBili.note && (
              <div className="cb-bili-diag-body">{lastImportedBili.note}</div>
            )}
            <div className="cb-bili-diag-hint">
              {!biliAuth.loggedIn && /412|风控|登录/.test(lastImportedBili.note ?? '')
                ? '建议操作：扫码登录 B 站后重新导入以解锁字幕与详情。'
                : biliDeps && !biliDeps.ytDlp
                  ? '建议操作：本机执行 brew install yt-dlp 安装字幕抓取工具。'
                  : biliDeps && !biliDeps.whisper && lastImportedBili.sourceKind === 'comments-fallback'
                    ? '建议操作：可安装 mlx-whisper（pipx install mlx-whisper）解锁无字幕视频本地转写。'
                    : '可直接点「让 AI 提炼口诀」复用当前摘要。'}
            </div>
          </div>
        )}
      </>
    );
  };

  const renderNoteEditor = (isNew: boolean, targetId?: string) => (
    <div className="board-edit-form">
      <div className="board-edit-row">
        <select
          className="board-edit-select"
          value={editKind}
          disabled={busy}
          aria-label="板书类型"
          onChange={(e) => setEditKind(e.target.value as BoardNoteKind)}
        >
          {BOARD_NOTE_KIND_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          className="board-edit-input"
          value={editTitle}
          disabled={busy}
          placeholder="标题（可选）"
          aria-label="板书标题"
          onChange={(e) => setEditTitle(e.target.value)}
        />
      </div>
      <textarea
        className="board-edit-textarea"
        rows={4}
        value={editContent}
        disabled={busy}
        placeholder="写下要点、步骤或公式（支持 $...$ / $$...$$ LaTeX 与 **加粗**）"
        aria-label="板书内容"
        onChange={(e) => setEditContent(e.target.value)}
        onKeyDown={handleEditKeyDown}
        autoFocus
      />
      <div className="board-edit-actions">
        <span className="board-edit-hint">⌘/Ctrl+Enter 保存 · Esc 取消</span>
        <div className="board-edit-btns">
          <button
            type="button"
            className="board-note-act-btn is-primary"
            disabled={busy || !editContent.trim()}
            onClick={() => void submitEditNote()}
          >
            {isNew ? '添加' : '保存'}
          </button>
          <button
            type="button"
            className="board-note-act-btn"
            disabled={busy}
            onClick={cancelEditNote}
          >
            取消
          </button>
          {!isNew && targetId && (
            <button
              type="button"
              className="board-note-act-btn is-danger"
              disabled={busy}
              onClick={async () => {
                const ok = await onDeleteBoardNote(targetId);
                if (ok) setEditingNoteId(null);
              }}
            >
              删除
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const pageIndicator = isReadOnly
    ? `历史 ${historyIndex + 1} / ${boardHistory.length}`
    : boardHistory.length > 0
      ? `当前页 · 已存 ${boardHistory.length} 页`
      : '当前页';

  return (
    <div className={`chalkboard-page surface-${boardSurface}`}>
      <header className="cb-topbar">
        <div className="cb-topbar-row">
          {pageSwitch}
          <select
            className="cb-domain-select"
            value={activeDomain?.id ?? ''}
            disabled={busy || domains.length === 0}
            onChange={(e) => onSwitchDomain(e.target.value)}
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
            onClick={onToggleBoardSurface}
          >
            {boardSurface === 'chalkboard' ? '☀ 笔记纸' : '☾ 黑板'}
          </button>
          <button
            type="button"
            className={`cb-surface-btn cb-sprint-btn ${sprintMode ? 'active' : ''}`}
            aria-pressed={sprintMode}
            disabled={busy}
            title={
              sprintMode
                ? '极速专注模式已开启：AI 每轮 2–3 句短回复、只抛 1 个小步问题（点击关闭）'
                : '开启极速专注模式：把每轮 AI 回复压到 2–3 句，减少等待走神'
            }
            onClick={onToggleSprintMode}
          >
            {sprintMode ? '⚡ 极速中' : '⚡ 极速'}
          </button>
          <button
            type="button"
            className={`cb-surface-btn cb-bili-top-btn ${showBiliDrawer ? 'active' : ''} ${biliAuth.loggedIn ? 'is-logged-in' : ''}`}
            title={biliAuth.loggedIn ? `B 站已登录：${biliAuth.uname || '用户'}` : '扫码登录 B 站（持久化不掉线）'}
            onClick={onToggleBiliDrawer}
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
                onClick={onGoOlder}
                title="上一页（更早）"
                aria-label="上一页"
              >
                ‹
              </button>
              <button
                className={`cb-tool-btn cb-history-btn ${showHistoryDrawer ? 'active' : ''}`}
                onClick={onToggleHistoryDrawer}
                title="查看历史板书"
              >
                历史 ({boardHistory.length})
              </button>
              <button
                className="cb-tool-btn cb-pager-arrow"
                disabled={!canGoNewer}
                onClick={onGoNewer}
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
                onClick={onResearchTrick}
                title="让 AI 检索名师类比与口诀，验算边界后写上黑板"
              >
                🔍 查名师口诀
              </button>
              <button
                className={`cb-tool-btn cb-trick-btn ${showTrickDrawer ? 'active' : ''} ${draftTricksCount > 0 ? 'has-badge' : ''}`}
                onClick={onToggleTrickDrawer}
                title="打开口诀本抽屉"
              >
                💡 口诀 ({allTricksCount})
                {draftTricksCount > 0 && (
                  <span className="cb-btn-badge cb-trick-badge">{draftTricksCount}</span>
                )}
              </button>
              {!isReadOnly && (
                <button
                  type="button"
                  className="cb-tool-btn cb-new-btn"
                  disabled={busy || !canAddBoardNote}
                  onClick={startNewNote}
                  title={
                    canAddBoardNote
                      ? '在当前黑板手写新增一条板书'
                      : '单页板书最多保留 6 块，请先归档新页或精简旧块'
                  }
                >
                  + 写板书
                </button>
              )}
              <button
                className="cb-tool-btn cb-new-btn"
                disabled={busy || !hasCurrentBoardContent}
                onClick={onArchiveNewPage}
                title="把当前板书存进历史并开启新的一页"
              >
                + 新页
              </button>
              <div className="cb-more-menu-wrap" ref={moreMenuRef}>
                <button
                  type="button"
                  className={`cb-tool-btn cb-more-btn ${showMoreMenu ? 'active' : ''} ${feishuImagesCount > 0 ? 'has-dot' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={showMoreMenu}
                  aria-label="更多操作"
                  title={
                    feishuImagesCount > 0
                      ? `更多操作（有 ${feishuImagesCount} 张飞书照片）`
                      : '更多操作'
                  }
                  onClick={() => setShowMoreMenu((v) => !v)}
                >
                  ···
                  {feishuImagesCount > 0 && (
                    <span
                      className="cb-more-dot"
                      aria-label={`有 ${feishuImagesCount} 张飞书照片`}
                    />
                  )}
                </button>
                {showMoreMenu && (
                  <div className="cb-more-menu" role="menu" aria-label="更多黑板操作">
                    <button
                      type="button"
                      role="menuitem"
                      className={`cb-more-item ${feishuImagesCount > 0 ? 'has-badge' : ''}`}
                      disabled={busy}
                      title={
                        !feishuConfigured && feishuImagesCount === 0
                          ? '尚未配置飞书长连接（可在「工作台 → 复盘/导出/数据与飞书」查看 docs/feishu-setup.md 指引）'
                          : '一键拉取最新飞书照片到黑板'
                      }
                      onClick={() => {
                        setShowMoreMenu(false);
                        onPullFeishuPhoto();
                      }}
                    >
                      <span className="cb-more-item-label">📥 飞书图</span>
                      {feishuImagesCount > 0 && (
                        <span className="cb-btn-badge">{feishuImagesCount}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="cb-more-item"
                      disabled={busy || !nextNode}
                      title="一键同步当前学习节点到黑板"
                      onClick={() => {
                        setShowMoreMenu(false);
                        onSyncActiveNode();
                      }}
                    >
                      <span className="cb-more-item-label">🔄 同步节点</span>
                    </button>
                    <div className="cb-more-divider" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      className="cb-more-item is-danger"
                      disabled={busy || !hasCurrentBoardContent}
                      title="归档当前板书后清空黑板"
                      onClick={() => {
                        setShowMoreMenu(false);
                        onClearBoard();
                      }}
                    >
                      <span className="cb-more-item-label">清空</span>
                    </button>
                  </div>
                )}
              </div>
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
              onClick={onCloseBiliDrawer}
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
                  onClick={onLogoutBili}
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
                  onClick={onStartBiliQr}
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
                    onClick={onStartBiliQr}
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
                onClick={onStartBiliQr}
              >
                生成登录二维码
              </button>
            </div>
          )}
          {renderBiliDepsBar()}
          {renderBiliDiagnostics()}
        </div>
      )}

      {showHistoryDrawer && activeDomain && (
        <div className="cb-history-drawer">
          <div className="cb-history-head">
            <span>历史板书（最近 {boardHistory.length}/30 页）</span>
            <button
              className="cb-link-btn"
              onClick={onCloseHistoryDrawer}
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
                  onClick={() => onSelectHistory(snap.id)}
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
                        onDeleteHistory(snap.id);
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
              <span>口诀本（{allTricksCount}）</span>
              <div className="cb-trick-scope" role="tablist" aria-label="口诀筛选">
                <button
                  type="button"
                  role="tab"
                  aria-selected={trickScope === 'node'}
                  className={`cb-trick-scope-btn ${trickScope === 'node' ? 'active' : ''}`}
                  onClick={() => onChangeTrickScope('node')}
                >
                  当前节点 ({nodeTricksCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={trickScope === 'all'}
                  className={`cb-trick-scope-btn ${trickScope === 'all' ? 'active' : ''}`}
                  onClick={() => onChangeTrickScope('all')}
                >
                  全部 ({allTricksCount})
                </button>
              </div>
            </div>
            <button
              className="cb-link-btn"
              onClick={onCloseTrickDrawer}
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
                  onClick={onLogoutBili}
                >
                  {biliAuthLoading ? '退出中…' : '退出'}
                </button>
              ) : (
                <button
                  type="button"
                  className="cb-trick-action-btn cb-bili-extract-btn"
                  disabled={biliAuthLoading}
                  onClick={onStartBiliQr}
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
                      onClick={onStartBiliQr}
                    >
                      刷新
                    </button>
                    <button
                      type="button"
                      className="cb-trick-action-btn"
                      onClick={onCancelBiliQr}
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>
            )}
            <form className="cb-bili-form" onSubmit={onImportBili}>
              <input
                type="text"
                className="cb-bili-input"
                value={biliInput}
                disabled={busy || biliImporting}
                placeholder="贴 BV 号或链接"
                aria-label="B 站 BV 号或链接"
                onChange={(e) => onChangeBiliInput(e.target.value)}
              />
              <input
                type="text"
                className="cb-bili-input cb-bili-range"
                value={biliRange}
                disabled={busy || biliImporting}
                placeholder="08:15-12:40"
                aria-label="可选时间区间"
                onChange={(e) => onChangeBiliRange(e.target.value)}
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
                  onClick={onExtractBiliTrick}
                >
                  让 AI 提炼口诀
                </button>
              </div>
            )}
            {renderBiliDepsBar()}
            {renderBiliDiagnostics()}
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
                            onClick={() => onPromoteTrick(t)}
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
                              onClick={() => onTogglePinTrick(t)}
                            >
                              {t.pinned ? '⭐' : '☆'}
                            </button>
                            <button
                              type="button"
                              className="cb-trick-action-btn cb-trick-pin-btn"
                              disabled={busy}
                              title="作为口诀板书贴上黑板"
                              onClick={() => onPinTrickToBoard(t)}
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
                          onClick={() => onDeleteTrick(t.id)}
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
            onClick={onBackToCurrent}
          >
            回到当前
          </button>
        </div>
      )}

      <main className="cb-canvas">
        {domains.length > 0 && !isReadOnly && !displayedProblem && warmupSuggestions.length > 0 && (
          <WarmupReviewCard
            suggestions={warmupSuggestions}
            busy={busy}
            onStartWarmup={onStartWarmup}
            onSnoozeWarmup={onSnoozeWarmup}
          />
        )}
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
                  onSendOrCopy(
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
                onClick={onResetDemo}
              >
                加载示例先看看
              </button>
            </div>
          </div>
        ) : !hasDisplayedContent && editingNoteId !== '__new__' ? (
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
                  onSendOrCopy(
                    `请把我们当前要学的「${activeDomain?.name ?? '主题'}${nextNode ? ` · ${nextNode.title}` : ''}」的核心概念/公式/推导步骤/易错点通过 open_enkyklios(boardUpdate=...) 写到侧边栏大黑板，聊天框只保留简短引导与 1 个提问。`,
                    '写上黑板'
                  )
                }
              >
                ✦ 让 AI 写这一页板书
              </button>
              {!isReadOnly && canAddBoardNote && (
                <button
                  type="button"
                  className="cb-ghost-btn"
                  disabled={busy}
                  onClick={startNewNote}
                >
                  + 手写一条板书
                </button>
              )}
              <button
                className="cb-ghost-btn"
                disabled={busy || !nextNode}
                onClick={onSyncActiveNode}
              >
                🔄 同步当前学习节点
              </button>
              <button
                className="cb-ghost-btn"
                disabled={busy}
                onClick={onPullFeishuPhoto}
              >
                📥 拉取最新飞书照片{feishuImagesCount > 0 ? ` (${feishuImagesCount})` : ''}
              </button>
            </div>
          </div>
        ) : (
          <div className="cb-writing-area">
            {(displayedMainline || (!isReadOnly && isEditingBoardNote)) && (
              <div className={`cb-mainline ${!displayedMainline ? 'is-status-only' : ''}`}>
                {displayedMainline && (
                  <span className="cb-mainline-chalk">
                    <BoardText text={displayedMainline} inline />
                  </span>
                )}
                {!isReadOnly && (
                  <div className="cb-live-wrap">
                    {isEditingBoardNote && (
                      <span className="cb-sync-paused-hint" role="status" aria-live="polite">
                        编辑中 · 暂停同步
                      </span>
                    )}
                    <span
                      className={`live-pill cb-live-pill ${isEditingBoardNote ? 'is-paused' : ''}`}
                      title={
                        isEditingBoardNote
                          ? '编辑板书期间已暂停自动同步，保存或取消后自动恢复'
                          : '每 2.5 秒自动与 AI 板书同步'
                      }
                    >
                      <span className="live-dot" />
                      LIVE
                    </span>
                  </div>
                )}
              </div>
            )}

            {(displayedNotes.length > 0 || editingNoteId === '__new__') && (
              <div className="board-sheet cb-sheet">
                {displayedNotes.map((n) => (
                  <article key={n.id} className={`board-section note-${n.kind ?? 'concept'}`}>
                    {!isReadOnly && editingNoteId === n.id ? (
                      renderNoteEditor(false, n.id)
                    ) : (
                      <>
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
                                onClick={() => onSaveNoteAsTrick(n)}
                              >
                                ⭐ 收藏
                              </button>
                            )}
                            {!isReadOnly && (
                              <>
                                <button
                                  type="button"
                                  className="board-note-act-btn"
                                  disabled={busy}
                                  title="编辑这条板书"
                                  onClick={() => startEditNote(n)}
                                >
                                  ✎ 编辑
                                </button>
                                <button
                                  type="button"
                                  className="board-note-act-btn is-danger"
                                  disabled={busy}
                                  title="删除这条板书"
                                  aria-label="删除这条板书"
                                  onClick={() => void onDeleteBoardNote(n.id)}
                                >
                                  ×
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        <BoardText text={n.content} className="board-section-body" />
                      </>
                    )}
                    {n.videoRef?.bvid && (() => {
                      const vr = n.videoRef;
                      const startLabel = formatVideoTimestamp(vr.startSec);
                      const rangeLabel =
                        vr.endSec && vr.endSec > vr.startSec
                          ? `${startLabel}-${formatVideoTimestamp(vr.endSec)}`
                          : startLabel;
                      const pageLabel = vr.page && vr.page > 1 ? ` · P${Math.floor(vr.page)}` : '';
                      const metaText = [vr.author ? `@${vr.author}` : '', vr.title ?? '']
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <div className="board-video-ref">
                          <button
                            type="button"
                            className="board-video-pill board-video-jump"
                            title={`打开 B 站原片 ${vr.bvid}${pageLabel}（${startLabel}）`}
                            onClick={() => onOpenVideoRef(vr)}
                          >
                            ▶ 空降原片 {rangeLabel}{pageLabel}
                          </button>
                          <button
                            type="button"
                            className="board-video-pill board-video-copy"
                            title={`复制「${startLabel} 这句没听懂」`}
                            onClick={() => onCopyVideoTimestamp(vr)}
                          >
                            📋 复制时间戳
                          </button>
                          {metaText && (
                            <span className="board-video-meta" title={metaText}>
                              {metaText}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </article>
                ))}
                {!isReadOnly && editingNoteId === '__new__' && (
                  <article className={`board-section note-${editKind} is-editing-new`}>
                    {renderNoteEditor(true)}
                  </article>
                )}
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
                      {problemSession && (
                        <ProblemTimer
                          problemKey={problemSession.key}
                          startedAt={problemSession.startedAt}
                          onThresholdReached={onProblemThresholdReached}
                        />
                      )}
                      {displayedProblem.title === '飞书拍照题目' && (
                        <button
                          className="cb-link-btn cb-ai-teach-btn"
                          disabled={busy}
                          onClick={() =>
                            onSendOrCopy(
                              `我刚把飞书拍照题目${displayedProblem.constants?.[0] ? `（${displayedProblem.constants[0]}）` : ''}拉到了 Enkyklios 大黑板，请先复述题干与已知常数，再用苏格拉底式单步引导我解答。`,
                              '让 AI 讲这题'
                            )
                          }
                        >
                          ▶ 让 AI 讲这题
                        </button>
                      )}
                      {displayedProblem.problemId && (
                        <>
                          <button
                            className="cb-link-btn cb-ai-teach-btn"
                            disabled={busy}
                            onClick={() =>
                              onSendOrCopy(
                                `我刚把考点题库中的「${displayedProblem.title}」（ID: ${displayedProblem.problemId}）载入到了大黑板，请先复述题干，不要剧透答案与解析，用苏格拉底式单步引导我解答，完成后通过 commit_learning_update(problemUpdates=...) 更新状态。`,
                                '让 AI 讲这题'
                              )
                            }
                          >
                            ▶ 让 AI 讲这题
                          </button>
                          <button
                            className="cb-link-btn"
                            disabled={busy}
                            onClick={() => onMarkProblemSolved(displayedProblem.problemId!)}
                          >
                            ✓ 打穿
                          </button>
                        </>
                      )}
                      <button
                        className="cb-link-btn"
                        disabled={busy}
                        onClick={onClearActiveProblem}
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
                {!isReadOnly &&
                  isProblemOverThreshold &&
                  !stuckNudgeDismissed && (
                    <div className="problem-stuck-nudge" role="status" aria-live="polite">
                      <span className="problem-stuck-label">卡住了吗？</span>
                      <div className="problem-stuck-actions">
                        <button
                          type="button"
                          className="problem-stuck-btn"
                          onClick={() => {
                            onSendOrCopy(
                              `我在「${displayedProblem.title || '当前这道题'}」这里卡住了，请不要直接给答案，只给我一个小提示，帮我迈出下一步。`,
                              '给个小提示'
                            );
                            onDismissStuckNudge();
                          }}
                        >
                          💡 给个小提示
                        </button>
                        <button
                          type="button"
                          className="problem-stuck-btn"
                          onClick={() => {
                            onSendOrCopy(
                              `「${displayedProblem.title || '当前这道题'}」我先跳过，请帮我换下一道更顺手的题继续练。`,
                              '先跳过换下一题'
                            );
                            onDismissStuckNudge();
                          }}
                        >
                          ⏭ 先跳过换下一题
                        </button>
                      </div>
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
                        onOpenLightbox({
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
        <div className="chalk-tray-meta">
          {sessionStreak > 0 && (
            <span
              className={`cb-streak-pill ${streakPulse ? 'is-pulsing' : ''}`}
              aria-live="polite"
            >
              ✦ 连击 {sessionStreak} 步
            </span>
          )}
          <span>{pageIndicator}</span>
        </div>
      </footer>

      {sharedOverlay}
    </div>
  );
}
