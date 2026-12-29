import type { WarmupSuggestion } from '../types.ts';
import { BoardText } from '../BoardText.tsx';

export interface WarmupReviewCardProps {
  suggestions: WarmupSuggestion[];
  busy: boolean;
  onStartWarmup: (item: WarmupSuggestion) => void;
  onSnoozeWarmup: (items: WarmupSuggestion[]) => void;
}

export function WarmupReviewCard({
  suggestions,
  busy,
  onStartWarmup,
  onSnoozeWarmup,
}: WarmupReviewCardProps) {
  if (suggestions.length === 0) return null;
  const visible = suggestions.slice(0, 2);

  return (
    <section className="warmup-card" aria-label="顺手热身推荐">
      <div className="warmup-card-head">
        <span className="warmup-card-title">🌿 顺手热身 · 1 分钟</span>
        <button
          type="button"
          className="warmup-skip-btn"
          disabled={busy}
          onClick={() => onSnoozeWarmup(visible)}
        >
          今天先跳过
        </button>
      </div>
      <div className="warmup-card-list">
        {visible.map((item) => (
          <div key={item.id} className="warmup-item">
            <div className="warmup-item-body">
              <div className="warmup-item-meta">
                <span className="warmup-reason-chip">{item.reasonLabel}</span>
                {item.conceptTag && <span className="warmup-concept-tag">{item.conceptTag}</span>}
              </div>
              <div className="warmup-item-title">{item.title}</div>
              <div className="warmup-item-summary">
                <BoardText text={item.promptSummary} inline />
              </div>
              {item.trickTitle && (
                <div className="warmup-trick-cue" title={item.trickOneLiner || item.trickTitle}>
                  💡 口诀：{item.trickTitle}
                </div>
              )}
            </div>
            <button
              type="button"
              className="warmup-start-btn"
              disabled={busy}
              onClick={() => onStartWarmup(item)}
            >
              ▶ 顺手来 1 题
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
