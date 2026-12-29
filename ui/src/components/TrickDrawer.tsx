import type { FormEvent } from 'react';
import type { BiliDigest, TrickCard } from '../types.ts';
import { BoardText } from '../BoardText.tsx';
import { trickKindLabel } from '../utils/app-helpers.ts';
import {
  BiliDepsBar,
  BiliDiagnostics,
  type BiliAuthState,
  type BiliDepsState,
  type BiliQrState,
} from './BiliAuthDrawer.tsx';

export interface TrickDrawerProps {
  busy: boolean;
  trickScope: 'node' | 'all';
  allTricksCount: number;
  nodeTricksCount: number;
  visibleTricks: TrickCard[];
  onClose: () => void;
  onChangeTrickScope: (scope: 'node' | 'all') => void;
  onPromoteTrick: (trick: TrickCard) => void;
  onTogglePinTrick: (trick: TrickCard) => void;
  onPinTrickToBoard: (trick: TrickCard) => void;
  onDeleteTrick: (trickId: string) => void;
  biliAuth: BiliAuthState;
  biliDeps: BiliDepsState | null;
  biliQr: BiliQrState | null;
  biliAuthLoading: boolean;
  biliInput: string;
  biliRange: string;
  biliImporting: boolean;
  biliImportError: string | null;
  lastImportedBili: BiliDigest | null;
  onStartBiliQr: () => void;
  onCancelBiliQr: () => void;
  onLogoutBili: () => void;
  onChangeBiliInput: (value: string) => void;
  onChangeBiliRange: (value: string) => void;
  onImportBili: (e?: FormEvent<HTMLFormElement>) => void;
  onExtractBiliTrick: () => void;
}

export function TrickDrawer({
  busy,
  trickScope,
  allTricksCount,
  nodeTricksCount,
  visibleTricks,
  onClose,
  onChangeTrickScope,
  onPromoteTrick,
  onTogglePinTrick,
  onPinTrickToBoard,
  onDeleteTrick,
  biliAuth,
  biliDeps,
  biliQr,
  biliAuthLoading,
  biliInput,
  biliRange,
  biliImporting,
  biliImportError,
  lastImportedBili,
  onStartBiliQr,
  onCancelBiliQr,
  onLogoutBili,
  onChangeBiliInput,
  onChangeBiliRange,
  onImportBili,
  onExtractBiliTrick,
}: TrickDrawerProps) {
  return (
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
        <button className="cb-link-btn" onClick={onClose}>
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
        <BiliDepsBar biliAuth={biliAuth} biliDeps={biliDeps} />
        <BiliDiagnostics
          biliAuth={biliAuth}
          biliDeps={biliDeps}
          biliImportError={biliImportError}
          lastImportedBili={lastImportedBili}
        />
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
  );
}
