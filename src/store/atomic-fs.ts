import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface FileLockOptions {
  staleMs?: number;
  timeoutMs?: number;
  retryDelayMs?: number;
  maxRetryDelayMs?: number;
}

const DEFAULT_LOCK_STALE_MS = 10_000;
const DEFAULT_LOCK_TIMEOUT_MS = 2_500;
const DEFAULT_LOCK_RETRY_MS = 8;
const DEFAULT_LOCK_MAX_RETRY_MS = 40;
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
const activeLocks = new Set<string>();

function sleepSync(ms: number): void {
  const safeMs = Math.max(1, Math.floor(ms));
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, safeMs);
  } catch {
    const end = Date.now() + safeMs;
    while (Date.now() < end) {
      // fallback busy wait when Atomics.wait is unavailable
    }
  }
}

function isErrCode(err: unknown, code: string): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === code);
}

export function withFileLock<T>(lockPath: string, fn: () => T, options?: FileLockOptions): T {
  const resolvedLockPath = path.resolve(lockPath);
  if (activeLocks.has(resolvedLockPath)) {
    return fn();
  }

  const staleMs = options?.staleMs ?? DEFAULT_LOCK_STALE_MS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const maxRetryDelayMs = options?.maxRetryDelayMs ?? DEFAULT_LOCK_MAX_RETRY_MS;
  let delay = options?.retryDelayMs ?? DEFAULT_LOCK_RETRY_MS;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const token = `${process.pid}:${Date.now()}:${crypto.randomBytes(6).toString('hex')}`;

  fs.mkdirSync(path.dirname(resolvedLockPath), { recursive: true });

  let acquired = false;
  while (!acquired) {
    let fd: number | null = null;
    try {
      fd = fs.openSync(resolvedLockPath, 'wx', 0o600);
      const payload = JSON.stringify({ pid: process.pid, createdAt: Date.now(), token });
      fs.writeFileSync(fd, payload, 'utf8');
      fs.closeSync(fd);
      fd = null;
      acquired = true;
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore secondary close error
        }
        try {
          fs.unlinkSync(resolvedLockPath);
        } catch {
          // ignore secondary unlink error
        }
      }
      if (!isErrCode(err, 'EEXIST')) {
        throw err;
      }

      let st: fs.Stats;
      try {
        st = fs.statSync(resolvedLockPath);
      } catch {
        continue;
      }

      if (Date.now() - st.mtimeMs > staleMs) {
        try {
          fs.unlinkSync(resolvedLockPath);
        } catch {
          // ignore concurrent unlink / ENOENT
        }
        continue;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const timeoutErr = new Error(`Timeout acquiring file lock: ${resolvedLockPath}`) as NodeJS.ErrnoException;
        timeoutErr.code = 'ELOCKTIMEOUT';
        throw timeoutErr;
      }

      sleepSync(Math.min(delay, remaining));
      delay = Math.min(maxRetryDelayMs, Math.floor(delay * 1.5) + 1);
    }
  }

  activeLocks.add(resolvedLockPath);
  try {
    return fn();
  } finally {
    activeLocks.delete(resolvedLockPath);
    try {
      const raw = fs.readFileSync(resolvedLockPath, 'utf8');
      let shouldUnlink = false;
      try {
        const parsed = JSON.parse(raw) as { token?: unknown };
        if (parsed && typeof parsed === 'object' && typeof parsed.token === 'string') {
          shouldUnlink = parsed.token === token;
        }
      } catch {
        shouldUnlink = false;
      }
      if (shouldUnlink) {
        fs.unlinkSync(resolvedLockPath);
      }
    } catch {
      // ignore ENOENT or secondary cleanup error
    }
  }
}

export function buildAtomicTempPath(targetPath: string): string {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const nonce = crypto.randomBytes(4).toString('hex');
  return path.join(dir, `.${base}.tmp.${process.pid}.${Date.now()}.${nonce}`);
}

export function writeTextFileAtomic(
  targetPath: string,
  content: string,
  options?: { injectFaultBeforeRename?: () => void }
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = buildAtomicTempPath(targetPath);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      // Virtual or tmp filesystems may not support fsync on regular files
    }
    fs.closeSync(fd);
    fd = null;
    options?.injectFaultBeforeRename?.();
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore secondary close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore secondary unlink error
    }
    throw err;
  }
}

export function copyFileAtomic(srcPath: string, destPath: string): void {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = buildAtomicTempPath(destPath);
  let fd: number | null = null;
  try {
    const content = fs.readFileSync(srcPath);
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, content);
    try {
      fs.fsyncSync(fd);
    } catch {
      // Virtual or tmp filesystems may not support fsync on regular files
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore secondary close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignore secondary unlink error
    }
    throw err;
  }
}
