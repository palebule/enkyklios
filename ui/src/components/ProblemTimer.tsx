import { memo, useEffect, useState } from 'react';
import { STUCK_THRESHOLD_SEC, formatElapsedTimer } from '../utils/app-helpers.ts';

export interface ProblemTimerProps {
  problemKey: string;
  startedAt: number;
  onThresholdReached?: () => void;
}

function ProblemTimerInner({
  problemKey,
  startedAt,
  onThresholdReached,
}: ProblemTimerProps) {
  const [elapsedSec, setElapsedSec] = useState(() =>
    Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
  );

  useEffect(() => {
    setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [problemKey, startedAt]);

  useEffect(() => {
    if (elapsedSec >= STUCK_THRESHOLD_SEC) {
      onThresholdReached?.();
    }
  }, [elapsedSec, onThresholdReached]);

  const isOver = elapsedSec >= STUCK_THRESHOLD_SEC;
  return (
    <span
      className={`problem-timer ${isOver ? 'is-over' : ''}`}
      title={isOver ? '已超过 90 秒，需要提示或先跳过吗？' : '当前题轻节奏计时'}
    >
      {formatElapsedTimer(elapsedSec)}
    </span>
  );
}

export const ProblemTimer = memo(ProblemTimerInner);
