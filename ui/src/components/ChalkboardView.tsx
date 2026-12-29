import { memo, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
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
import { WarmupReviewCard } from './WarmupReviewCard.tsx';
import {
  BiliAuthDrawer,
  type BiliAuthState,
  type BiliDepsState,
  type BiliQrState,
} from './BiliAuthDrawer.tsx';
import { HistoryDrawer } from './HistoryDrawer.tsx';
import { TrickDrawer } from './TrickDrawer.tsx';
import { BoardNoteEditor } from './BoardNoteEditor.tsx';
import { ProblemCorner } from './ProblemCorner.tsx';
import {
  formatHistoryTime,
  formatVideoTimestamp,
  noteKindLabel,
} from '../utils/app-helpers.ts';

export type { BiliAuthState, BiliDepsState, BiliQrState };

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

export const ChalkboardView = memo(function ChalkboardView({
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

  const handleDeleteEditedNote = async (targetId: string) => {
    const ok = await onDeleteBoardNote(targetId);
    if (ok) setEditingNoteId(null);
  };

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
        <BiliAuthDrawer
          biliAuth={biliAuth}
          biliDeps={biliDeps}
          biliQr={biliQr}
          biliAuthLoading={biliAuthLoading}
          biliAuthError={biliAuthError}
          biliImportError={biliImportError}
          lastImportedBili={lastImportedBili}
          onClose={onCloseBiliDrawer}
          onStartQr={onStartBiliQr}
          onLogout={onLogoutBili}
        />
      )}

      {showHistoryDrawer && activeDomain && (
        <HistoryDrawer
          boardHistory={boardHistory}
          viewingHistoryId={viewingHistoryId}
          busy={busy}
          onClose={onCloseHistoryDrawer}
          onSelect={onSelectHistory}
          onDelete={onDeleteHistory}
        />
      )}

      {showTrickDrawer && activeDomain && (
        <TrickDrawer
          busy={busy}
          trickScope={trickScope}
          allTricksCount={allTricksCount}
          nodeTricksCount={nodeTricksCount}
          visibleTricks={visibleTricks}
          onClose={onCloseTrickDrawer}
          onChangeTrickScope={onChangeTrickScope}
          onPromoteTrick={onPromoteTrick}
          onTogglePinTrick={onTogglePinTrick}
          onPinTrickToBoard={onPinTrickToBoard}
          onDeleteTrick={onDeleteTrick}
          biliAuth={biliAuth}
          biliDeps={biliDeps}
          biliQr={biliQr}
          biliAuthLoading={biliAuthLoading}
          biliInput={biliInput}
          biliRange={biliRange}
          biliImporting={biliImporting}
          biliImportError={biliImportError}
          lastImportedBili={lastImportedBili}
          onStartBiliQr={onStartBiliQr}
          onCancelBiliQr={onCancelBiliQr}
          onLogoutBili={onLogoutBili}
          onChangeBiliInput={onChangeBiliInput}
          onChangeBiliRange={onChangeBiliRange}
          onImportBili={onImportBili}
          onExtractBiliTrick={onExtractBiliTrick}
        />
      )}

      {isReadOnly && viewingSnapshot && (
        <div className="cb-readonly-bar">
          <span className="cb-readonly-label">
            📜 历史板书（只读）· {formatHistoryTime(viewingSnapshot.savedAt)}
          </span>
          <button className="cb-link-btn" onClick={onBackToCurrent}>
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
                      <BoardNoteEditor
                        isNew={false}
                        targetId={n.id}
                        busy={busy}
                        kind={editKind}
                        title={editTitle}
                        content={editContent}
                        onChangeKind={setEditKind}
                        onChangeTitle={setEditTitle}
                        onChangeContent={setEditContent}
                        onSubmit={() => void submitEditNote()}
                        onCancel={cancelEditNote}
                        onDelete={(id) => void handleDeleteEditedNote(id)}
                      />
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
                    <BoardNoteEditor
                      isNew
                      busy={busy}
                      kind={editKind}
                      title={editTitle}
                      content={editContent}
                      onChangeKind={setEditKind}
                      onChangeTitle={setEditTitle}
                      onChangeContent={setEditContent}
                      onSubmit={() => void submitEditNote()}
                      onCancel={cancelEditNote}
                    />
                  </article>
                )}
              </div>
            )}

            {displayedProblem && (
              <ProblemCorner
                problem={displayedProblem}
                isReadOnly={isReadOnly}
                busy={busy}
                problemSession={problemSession}
                isProblemOverThreshold={isProblemOverThreshold}
                stuckNudgeDismissed={stuckNudgeDismissed}
                onProblemThresholdReached={onProblemThresholdReached}
                onDismissStuckNudge={onDismissStuckNudge}
                onSendOrCopy={onSendOrCopy}
                onMarkProblemSolved={onMarkProblemSolved}
                onClearActiveProblem={onClearActiveProblem}
              />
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
});
