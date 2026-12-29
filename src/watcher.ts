import fs from 'node:fs';
import path from 'node:path';
import type { StoreManager } from './store.ts';

const WATCH_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function isCandidateImageName(name: string): boolean {
  if (!name || name.startsWith('.')) return false;
  const lower = name.toLowerCase();
  if (lower.endsWith('.tmp') || lower.endsWith('.part') || lower.endsWith('.crdownload')) {
    return false;
  }
  return WATCH_IMAGE_EXTS.has(path.extname(lower));
}

export interface DataWatchersHandle {
  close: () => void;
}

export function startDataWatchers(
  store: StoreManager,
  dataDir: string,
  options?: { debounceMs?: number; stabilityCheckMs?: number; maxStabilityPolls?: number }
): DataWatchersHandle {
  const debounceMs = options?.debounceMs ?? 250;
  const stabilityCheckMs =
    options?.stabilityCheckMs ?? Math.max(25, Math.min(150, Math.floor(debounceMs)));
  const maxStabilityPolls = options?.maxStabilityPolls ?? 40;
  const watchers: fs.FSWatcher[] = [];
  const timers = new Map<string, NodeJS.Timeout>();
  const lastObservedStats = new Map<string, { size: number; mtimeMs: number }>();
  const seenFiles = new Map<string, string>();
  let closed = false;

  const scheduleTimer = (fullPath: string, delayMs: number, fn: () => void) => {
    if (closed) return;
    const prev = timers.get(fullPath);
    if (prev) clearTimeout(prev);

    const timer = setTimeout(() => {
      timers.delete(fullPath);
      fn();
    }, delayMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    timers.set(fullPath, timer);
  };

  const pollFileStability = (
    fullPath: string,
    label: string,
    onReady: (absPath: string) => void,
    attempt: number
  ) => {
    if (closed) return;
    try {
      const st = fs.statSync(fullPath);
      if (!st.isFile()) {
        lastObservedStats.delete(fullPath);
        seenFiles.delete(fullPath);
        return;
      }
      if (st.size <= 0) {
        lastObservedStats.delete(fullPath);
        if (attempt + 1 < maxStabilityPolls) {
          scheduleTimer(fullPath, stabilityCheckMs, () => {
            pollFileStability(fullPath, label, onReady, attempt + 1);
          });
        } else {
          process.stderr.write(
            `[enkyklios:watcher:${label}] 文件稳定性检查超时，已跳过: path=${fullPath} size=${st.size} polls=${maxStabilityPolls}\n`
          );
        }
        return;
      }

      const prevStat = lastObservedStats.get(fullPath);
      if (!prevStat || prevStat.size !== st.size || prevStat.mtimeMs !== st.mtimeMs) {
        lastObservedStats.set(fullPath, { size: st.size, mtimeMs: st.mtimeMs });
        if (attempt + 1 < maxStabilityPolls) {
          scheduleTimer(fullPath, stabilityCheckMs, () => {
            pollFileStability(fullPath, label, onReady, attempt + 1);
          });
        } else {
          lastObservedStats.delete(fullPath);
          process.stderr.write(
            `[enkyklios:watcher:${label}] 文件稳定性检查超时，已跳过: path=${fullPath} size=${st.size} polls=${maxStabilityPolls}\n`
          );
        }
        return;
      }

      lastObservedStats.delete(fullPath);
      const fingerprint = `${st.size}:${st.mtimeMs}`;
      if (seenFiles.get(fullPath) === fingerprint) return;
      seenFiles.set(fullPath, fingerprint);
      if (seenFiles.size > 500) {
        const oldest = seenFiles.keys().next().value;
        if (oldest) seenFiles.delete(oldest);
      }
      onReady(fullPath);
    } catch {
      lastObservedStats.delete(fullPath);
      seenFiles.delete(fullPath);
      // File removed or still inaccessible; clear seen cache so recreation re-ingests.
    }
  };

  const scheduleFile = (fullPath: string, label: string, onReady: (absPath: string) => void) => {
    if (closed) return;
    lastObservedStats.delete(fullPath);
    scheduleTimer(fullPath, debounceMs, () => {
      pollFileStability(fullPath, label, onReady, 0);
    });
  };

  const watchDir = (dirPath: string, label: string, onReady: (absPath: string) => void) => {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
      const watcher = fs.watch(dirPath, { persistent: false }, (_eventType, filename) => {
        if (closed || !filename) return;
        const name = String(filename);
        if (!isCandidateImageName(name)) return;
        const fullPath = path.resolve(path.join(dirPath, name));
        scheduleFile(fullPath, label, onReady);
      });
      watcher.on('error', (err) => {
        process.stderr.write(`[enkyklios:watcher:${label}] ${String(err)}\n`);
      });
      watchers.push(watcher);
    } catch (err) {
      process.stderr.write(`[enkyklios:watcher:${label}] 启动监听失败: ${String(err)}\n`);
    }
  };

  const visualsDir = path.join(dataDir, 'visuals');
  const inboxImagesDir = path.join(dataDir, 'inbox', 'images');

  watchDir(visualsDir, 'visuals', (absPath) => {
    try {
      store.ingestVisualFile(absPath);
    } catch (err) {
      process.stderr.write(`[enkyklios:watcher:visuals] 入板失败: ${String(err)}\n`);
    }
  });

  watchDir(inboxImagesDir, 'inbox', (absPath) => {
    try {
      store.ingestInboxImageFile(absPath);
    } catch (err) {
      process.stderr.write(`[enkyklios:watcher:inbox] 入板失败: ${String(err)}\n`);
    }
  });

  return {
    close: () => {
      if (closed) return;
      closed = true;
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      lastObservedStats.clear();
      seenFiles.clear();
      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch {
          // ignore close errors
        }
      }
      watchers.length = 0;
    },
  };
}
