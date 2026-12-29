import type { BoardProblem } from '../types.ts';
import { BoardText } from '../BoardText.tsx';
import { ProblemTimer } from './ProblemTimer.tsx';

export interface ProblemCornerProps {
  problem: BoardProblem;
  isReadOnly: boolean;
  busy: boolean;
  problemSession: { key: string; startedAt: number } | null;
  isProblemOverThreshold: boolean;
  stuckNudgeDismissed: boolean;
  onProblemThresholdReached: () => void;
  onDismissStuckNudge: () => void;
  onSendOrCopy: (prompt: string, label: string) => void;
  onMarkProblemSolved: (problemId: string) => void;
  onClearActiveProblem: () => void;
}

export function ProblemCorner({
  problem,
  isReadOnly,
  busy,
  problemSession,
  isProblemOverThreshold,
  stuckNudgeDismissed,
  onProblemThresholdReached,
  onDismissStuckNudge,
  onSendOrCopy,
  onMarkProblemSolved,
  onClearActiveProblem,
}: ProblemCornerProps) {
  return (
    <aside className="problem-corner">
      <div className="att-header problem-corner-head">
        <span className="problem-corner-badge">
          📌 {problem.title || '例题'}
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
            {problem.title === '飞书拍照题目' && (
              <button
                className="cb-link-btn cb-ai-teach-btn"
                disabled={busy}
                onClick={() =>
                  onSendOrCopy(
                    `我刚把飞书拍照题目${problem.constants?.[0] ? `（${problem.constants[0]}）` : ''}拉到了 Enkyklios 大黑板，请先复述题干与已知常数，再用苏格拉底式单步引导我解答。`,
                    '让 AI 讲这题'
                  )
                }
              >
                ▶ 让 AI 讲这题
              </button>
            )}
            {problem.problemId && (
              <>
                <button
                  className="cb-link-btn cb-ai-teach-btn"
                  disabled={busy}
                  onClick={() =>
                    onSendOrCopy(
                      `我刚把考点题库中的「${problem.title}」（ID: ${problem.problemId}）载入到了大黑板，请先复述题干，不要剧透答案与解析，用苏格拉底式单步引导我解答，完成后通过 commit_learning_update(problemUpdates=...) 更新状态。`,
                      '让 AI 讲这题'
                    )
                  }
                >
                  ▶ 让 AI 讲这题
                </button>
                <button
                  className="cb-link-btn"
                  disabled={busy}
                  onClick={() => onMarkProblemSolved(problem.problemId!)}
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
      <BoardText text={problem.stem} className="problem-stem" />
      {problem.constants && problem.constants.length > 0 && (
        <div className="chip-row">
          {problem.constants.map((c, idx) => (
            <span key={idx} className="const-chip">
              <BoardText text={c} inline />
            </span>
          ))}
        </div>
      )}
      {problem.currentStep && (
        <div className="problem-step">
          <strong>当前卡点：</strong>
          <BoardText text={problem.currentStep} inline />
        </div>
      )}
      {!isReadOnly && isProblemOverThreshold && !stuckNudgeDismissed && (
        <div className="problem-stuck-nudge" role="status" aria-live="polite">
          <span className="problem-stuck-label">卡住了吗？</span>
          <div className="problem-stuck-actions">
            <button
              type="button"
              className="problem-stuck-btn"
              onClick={() => {
                onSendOrCopy(
                  `我在「${problem.title || '当前这道题'}」这里卡住了，请不要直接给答案，只给我一个小提示，帮我迈出下一步。`,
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
                  `「${problem.title || '当前这道题'}」我先跳过，请帮我换下一道更顺手的题继续练。`,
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
  );
}
