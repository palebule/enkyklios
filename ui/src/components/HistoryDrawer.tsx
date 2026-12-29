import type { TeachingBoardSnapshot } from '../types.ts';
import { formatHistoryTime } from '../utils/app-helpers.ts';

export interface HistoryDrawerProps {
  boardHistory: TeachingBoardSnapshot[];
  viewingHistoryId: string | null;
  busy: boolean;
  onClose: () => void;
  onSelect: (snapId: string) => void;
  onDelete: (snapId: string) => void;
}

export function HistoryDrawer({
  boardHistory,
  viewingHistoryId,
  busy,
  onClose,
  onSelect,
  onDelete,
}: HistoryDrawerProps) {
  return (
    <div className="cb-history-drawer">
      <div className="cb-history-head">
        <span>历史板书（最近 {boardHistory.length}/30 页）</span>
        <button className="cb-link-btn" onClick={onClose}>
          收起
        </button>
      </div>
      {boardHistory.length === 0 ? (
        <div className="cb-history-empty">
          还没有存档页，点击「+ 新页」或覆盖更新板书时会自动留存。
        </div>
      ) : (
        <div className="cb-history-list">
          {boardHistory.map((snap, idx) => (
            <div
              key={snap.id}
              className={`cb-history-item ${viewingHistoryId === snap.id ? 'active' : ''}`}
              onClick={() => onSelect(snap.id)}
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
                    onDelete(snap.id);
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
  );
}
