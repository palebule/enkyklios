import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getBiliCookieFilePath } from '../bili-auth.ts';
import {
  classifyYtDlpFailure,
  cropAndDedupeSubtitle,
  formatSeconds,
  parseBiliJsonSubtitle,
  parseSrtOrVtt,
  type SubtitleCue,
  type TimeRangeWindow,
  type YtDlpFailureKind,
} from './parsing.ts';

const execFileAsync = promisify(execFile);

export interface BiliRuntimeDeps {
  ytDlp: boolean;
  whisper: 'mlx_whisper' | 'whisper' | null;
  ffmpeg: boolean;
}

export interface YtDlpRunResult {
  ok: boolean;
  skipped?: boolean;
  timedOut?: boolean;
  stderr?: string;
  failureKind?: YtDlpFailureKind;
  shouldAbortFallback?: boolean;
}

export const DEFAULT_BILI_BUDGET_MS = 90_000;
export const MIN_BILI_STEP_BUDGET_MS = 2_000;
export const activeTmpDirs = new Set<string>();

export function createTrackedTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  activeTmpDirs.add(dir);
  return dir;
}

export function removeTrackedTmpDir(tmpDir: string): void {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors on already-removed or locked temp dirs
  } finally {
    activeTmpDirs.delete(tmpDir);
  }
}

export function cleanupBiliTempDirs(): number {
  const dirs = Array.from(activeTmpDirs);
  let cleaned = 0;
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      cleaned += 1;
    } catch {
      // Ignore cleanup errors during process shutdown
    } finally {
      activeTmpDirs.delete(dir);
    }
  }
  return cleaned;
}

export function resolveDeadlineMs(budgetMs?: number): number {
  const effective =
    typeof budgetMs === 'number' && Number.isFinite(budgetMs)
      ? Math.max(0, budgetMs)
      : DEFAULT_BILI_BUDGET_MS;
  return Date.now() + effective;
}

export function getRemainingBudgetMs(deadlineMs: number): number {
  return deadlineMs - Date.now();
}

export function computeStepTimeoutMs(stepTimeoutMs: number, deadlineMs: number): number | null {
  const remaining = getRemainingBudgetMs(deadlineMs);
  if (remaining < MIN_BILI_STEP_BUDGET_MS) return null;
  return Math.min(stepTimeoutMs, remaining);
}

export function getCommandLookupBin(platform: NodeJS.Platform = process.platform): 'where' | 'which' {
  return platform === 'win32' ? 'where' : 'which';
}

async function commandExists(bin: string): Promise<boolean> {
  try {
    await execFileAsync(getCommandLookupBin(), [bin], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

const DEPS_CACHE_TTL_MS = 15_000;
let cachedRuntimeDeps: { pathKey: string; checkedAt: number; value: BiliRuntimeDeps } | null = null;

export async function probeBiliRuntimeDeps(force = false): Promise<BiliRuntimeDeps> {
  const pathKey = process.env.PATH ?? '';
  const now = Date.now();
  if (
    !force &&
    cachedRuntimeDeps &&
    cachedRuntimeDeps.pathKey === pathKey &&
    now - cachedRuntimeDeps.checkedAt < DEPS_CACHE_TTL_MS
  ) {
    return cachedRuntimeDeps.value;
  }
  const [ytDlp, hasMlxWhisper, hasWhisper, ffmpeg] = await Promise.all([
    commandExists('yt-dlp'),
    commandExists('mlx_whisper'),
    commandExists('whisper'),
    commandExists('ffmpeg'),
  ]);
  const value: BiliRuntimeDeps = {
    ytDlp,
    whisper: hasMlxWhisper ? 'mlx_whisper' : hasWhisper ? 'whisper' : null,
    ffmpeg,
  };
  cachedRuntimeDeps = { pathKey, checkedAt: now, value };
  return value;
}

async function runYtDlp(
  args: string[],
  mode: 'file' | 'chrome' | 'none',
  timeoutMs = 60000,
  dataDir?: string
): Promise<YtDlpRunResult> {
  let fullArgs = args;
  if (mode === 'file') {
    if (!dataDir) return { ok: false, skipped: true };
    const cookiePath = getBiliCookieFilePath(dataDir);
    if (!fs.existsSync(cookiePath)) return { ok: false, skipped: true };
    fullArgs = ['--cookies', cookiePath, ...args];
  } else if (mode === 'chrome') {
    fullArgs = ['--cookies-from-browser', 'chrome', ...args];
  }
  try {
    await execFileAsync('yt-dlp', fullArgs, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
    return { ok: true };
  } catch (err) {
    const classified = classifyYtDlpFailure(err);
    return {
      ok: false,
      timedOut: classified.timedOut,
      stderr: classified.stderr,
      failureKind: classified.kind,
      shouldAbortFallback: classified.shouldAbortFallback,
    };
  }
}

export async function runYtDlpWithAuthFallback(
  args: string[],
  stepTimeoutMs: number,
  deadlineMs: number,
  dataDir?: string
): Promise<YtDlpRunResult> {
  const modes: Array<'file' | 'chrome' | 'none'> = ['file', 'chrome', 'none'];
  let lastResult: YtDlpRunResult = { ok: false, skipped: true };

  for (const mode of modes) {
    if (mode === 'file') {
      if (!dataDir || !fs.existsSync(getBiliCookieFilePath(dataDir))) {
        continue;
      }
    }
    const timeoutMs = computeStepTimeoutMs(stepTimeoutMs, deadlineMs);
    if (timeoutMs === null) {
      return {
        ok: false,
        timedOut: true,
        shouldAbortFallback: true,
        failureKind: 'timeout',
      };
    }
    const res = await runYtDlp(args, mode, timeoutMs, dataDir);
    if (res.ok) return res;
    lastResult = res;
    if (res.shouldAbortFallback) return res;
  }

  return lastResult;
}

export async function tryFetchSubtitleCues(
  url: string,
  tmpDir: string,
  deadlineMs: number,
  dataDir?: string
): Promise<{ cues: SubtitleCue[] | null; timedOut?: boolean }> {
  const subDir = path.join(tmpDir, 'subs');
  fs.mkdirSync(subDir, { recursive: true });
  const args = [
    '--skip-download',
    '--write-subs',
    '--write-auto-subs',
    '--sub-lang',
    'zh-Hans,zh-CN,zh,ai-zh',
    '--sub-format',
    'srt/vtt/json3',
    '-o',
    path.join(subDir, 'sub.%(ext)s'),
    url,
  ];

  const runRes = await runYtDlpWithAuthFallback(args, 45000, deadlineMs, dataDir);

  const files = fs.existsSync(subDir) ? fs.readdirSync(subDir) : [];
  const subFile = files.find((f) => /\.(srt|vtt|json3|json)$/i.test(f));
  if (!subFile) return { cues: null, ...(runRes.timedOut ? { timedOut: true } : {}) };

  const fullPath = path.join(subDir, subFile);
  const raw = fs.readFileSync(fullPath, 'utf8');
  let cues: SubtitleCue[];
  if (/\.json3?$/i.test(subFile)) {
    try {
      cues = parseBiliJsonSubtitle(JSON.parse(raw));
    } catch {
      cues = [];
    }
  } else {
    cues = parseSrtOrVtt(raw);
  }
  return { cues: cues.length > 0 ? cues : null, ...(runRes.timedOut ? { timedOut: true } : {}) };
}

export async function tryFetchSubtitle(
  url: string,
  tmpDir: string,
  range: TimeRangeWindow | null,
  deadlineMs: number,
  dataDir?: string
): Promise<{ text: string | null; timedOut?: boolean }> {
  const { cues, timedOut } = await tryFetchSubtitleCues(url, tmpDir, deadlineMs, dataDir);
  if (!cues) return { text: null, ...(timedOut ? { timedOut: true } : {}) };
  const text = cropAndDedupeSubtitle(cues, range, 6000);
  return { text: text || null, ...(timedOut ? { timedOut: true } : {}) };
}

export async function tryWhisperFallback(
  url: string,
  tmpDir: string,
  range: TimeRangeWindow | null,
  whisperBin: 'mlx_whisper' | 'whisper',
  deadlineMs: number,
  dataDir?: string
): Promise<{ text: string | null; timedOut?: boolean }> {
  const audioDir = path.join(tmpDir, 'audio');
  fs.mkdirSync(audioDir, { recursive: true });
  const outTmpl = path.join(audioDir, 'clip.%(ext)s');
  const args = ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '-o', outTmpl];
  if (range) {
    args.push('--download-sections', `*${formatSeconds(range.startSec)}-${formatSeconds(range.endSec)}`);
  }
  args.push(url);

  const runRes = await runYtDlpWithAuthFallback(args, 90000, deadlineMs, dataDir);

  const audioFile = fs.existsSync(audioDir)
    ? fs.readdirSync(audioDir).find((f) => /\.(mp3|m4a|wav|opus|webm)$/i.test(f))
    : undefined;
  if (!audioFile) return { text: null, ...(runRes.timedOut ? { timedOut: true } : {}) };

  const whisperTimeoutMs = computeStepTimeoutMs(120000, deadlineMs);
  if (whisperTimeoutMs === null) {
    return { text: null, timedOut: true };
  }

  const audioPath = path.join(audioDir, audioFile);
  const whisperOut = path.join(tmpDir, 'whisper');
  fs.mkdirSync(whisperOut, { recursive: true });
  try {
    const wArgs =
      whisperBin === 'mlx_whisper'
        ? [audioPath, '--language', 'zh', '--output-format', 'txt', '--output-dir', whisperOut]
        : [audioPath, '--language', 'Chinese', '--output_format', 'txt', '--output_dir', whisperOut];
    await execFileAsync(whisperBin, wArgs, { timeout: whisperTimeoutMs, maxBuffer: 8 * 1024 * 1024 });
    const txtFile = fs.readdirSync(whisperOut).find((f) => f.endsWith('.txt'));
    if (!txtFile) return { text: null };
    const text = fs.readFileSync(path.join(whisperOut, txtFile), 'utf8').trim();
    if (!text) return { text: null };
    return { text: text.length <= 3000 ? text : text.slice(0, 2999).trimEnd() + '…' };
  } catch (err) {
    const { timedOut } = classifyYtDlpFailure(err);
    return { text: null, ...(timedOut ? { timedOut: true } : {}) };
  }
}

export async function tryGenerateContactSheet(
  dataDir: string,
  bvid: string,
  url: string,
  tmpDir: string,
  range: TimeRangeWindow | null,
  deadlineMs: number,
  hasFfmpegOverride?: boolean
): Promise<string | undefined> {
  if (getRemainingBudgetMs(deadlineMs) < MIN_BILI_STEP_BUDGET_MS) return undefined;
  const hasFfmpeg = hasFfmpegOverride ?? (await commandExists('ffmpeg'));
  if (!hasFfmpeg) return undefined;

  const clipDir = path.join(tmpDir, 'clip');
  fs.mkdirSync(clipDir, { recursive: true });
  const win = range ?? { startSec: 0, endSec: 180, normalized: '00:00-03:00' };
  const dlArgs = [
    '-f',
    'bestvideo[height<=480]/best[height<=480]/worst',
    '--download-sections',
    `*${formatSeconds(win.startSec)}-${formatSeconds(win.endSec)}`,
    '-o',
    path.join(clipDir, 'seg.%(ext)s'),
    url,
  ];

  await runYtDlpWithAuthFallback(dlArgs, 90000, deadlineMs, dataDir);
  const clipFile = fs.existsSync(clipDir)
    ? fs.readdirSync(clipDir).find((f) => /\.(mp4|mkv|webm|flv)$/i.test(f))
    : undefined;
  if (!clipFile) return undefined;

  const visualsDir = path.join(dataDir, 'visuals');
  fs.mkdirSync(visualsDir, { recursive: true });
  const outPath = path.join(visualsDir, `bili-${bvid}-${Date.now()}.png`);
  const inputPath = path.join(clipDir, clipFile);

  const sceneTimeoutMs = computeStepTimeoutMs(60000, deadlineMs);
  if (sceneTimeoutMs === null) return undefined;

  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-vf',
        "select='gt(scene,0.25)',scale=480:-1,tile=4x3",
        '-frames:v',
        '1',
        outPath,
      ],
      { timeout: sceneTimeoutMs }
    );
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return outPath;
  } catch {
    // Fallback to uniform sampling below
  }

  const uniformTimeoutMs = computeStepTimeoutMs(60000, deadlineMs);
  if (uniformTimeoutMs === null) return undefined;

  try {
    const span = Math.max(12, win.endSec - win.startSec);
    const fps = (12 / span).toFixed(4);
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        inputPath,
        '-vf',
        `fps=${fps},scale=480:-1,tile=4x3`,
        '-frames:v',
        '1',
        outPath,
      ],
      { timeout: uniformTimeoutMs }
    );
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return outPath;
  } catch {
    return undefined;
  }
  return undefined;
}
