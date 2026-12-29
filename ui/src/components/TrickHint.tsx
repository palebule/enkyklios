import type { TrickCard } from '../types.ts';
import { BoardText } from '../BoardText.tsx';
import { trickKindLabel } from '../utils/app-helpers.ts';

export function TrickHint({ tricks }: { tricks: TrickCard[] }) {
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
