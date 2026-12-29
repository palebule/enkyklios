import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Archetype, BiliDigest, BiliSourceKind } from './types.ts';
import { getBiliCookieFilePath, getBiliCookieHeader } from './bili-auth.ts';
import { getWbiMixinKey, signWbiParams } from './bili-wbi.ts';
import { writeTextFileAtomic } from './store/atomic-fs.ts';

const execFileAsync = promisify(execFile);

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
};

export interface BiliTeacherConfig {
  byArchetype: Record<string, string[]>;
  global?: string[];
}

export const DEFAULT_TEACHER_CONFIG: BiliTeacherConfig = {
  byArchetype: {
    'formal-deductive': [
      '3Blue1Brown',
      '宋浩老师官方',
      '宋浩',
      '漫士沉思录',
      '李永乐老师',
      '李永乐',
      '妈咪说MommyTalk',
      '可汗学院',
    ],
    'conceptual-system': [
      '李永乐老师',
      '回形针',
      '毕导',
      '芳斯塔芙',
      '无穷小亮的科普日常',
      '一席',
    ],
    'procedural-build': [
      '黑马程序员',
      '尚硅谷',
      '技术胖',
      '遇见狂神说',
      'Fireship',
      '正月点灯笼',
    ],
    'memory-linguistic': ['英语兔', '小约翰可汗', '渤海小吏'],
    'creative-expression': ['doyoudo', '影视飓风', 'Oeasy'],
    'embodied-practice': ['卓叔增重', '欧阳春晓', '周六野'],
  },
  global: ['3Blue1Brown', '李永乐老师', '宋浩老师官方', '漫士沉思录'],
};

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface TimeRangeWindow {
  startSec: number;
  endSec: number;
  normalized: string;
}

export interface BiliCandidate {
  bvid: string;
  title: string;
  author: string;
  play: number;
  favorites: number;
  durationSec: number;
}

export interface BiliSearchItem {
  bvid: string;
  title: string;
  author: string;
  durationSec: number;
  duration: string;
  desc: string;
  play: number;
  favorites: number;
}

export interface BiliPageInfo {
  page: number;
  cid: number;
  part: string;
  durationSec: number;
}

export interface BiliVideoMeta {
  bvid: string;
  aid?: number;
  title: string;
  author: string;
  desc: string;
  durationSec: number;
  pages: BiliPageInfo[];
  chapters: Array<{ timeSec: number; label: string }>;
  comments: string[];
  riskBlocked?: boolean;
  errorHint?: string;
}

export interface BiliRuntimeDeps {
  ytDlp: boolean;
  whisper: 'mlx_whisper' | 'whisper' | null;
  ffmpeg: boolean;
}

export const DEFAULT_BILI_BUDGET_MS = 90_000;
export const MIN_BILI_STEP_BUDGET_MS = 2_000;
export const activeTmpDirs = new Set<string>();

const inFlight = new Set<string>();

function createTrackedTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  activeTmpDirs.add(dir);
  return dir;
}

function removeTrackedTmpDir(tmpDir: string): void {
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

function resolveDeadlineMs(budgetMs?: number): number {
  const effective =
    typeof budgetMs === 'number' && Number.isFinite(budgetMs)
      ? Math.max(0, budgetMs)
      : DEFAULT_BILI_BUDGET_MS;
  return Date.now() + effective;
}

function getRemainingBudgetMs(deadlineMs: number): number {
  return deadlineMs - Date.now();
}

function computeStepTimeoutMs(stepTimeoutMs: number, deadlineMs: number): number | null {
  const remaining = getRemainingBudgetMs(deadlineMs);
  if (remaining < MIN_BILI_STEP_BUDGET_MS) return null;
  return Math.min(stepTimeoutMs, remaining);
}

export function loadTeacherList(dataDir: string, archetype?: Archetype | string): string[] {
  const cfgPath = path.join(dataDir, 'bili-teachers.json');
  let config: BiliTeacherConfig = DEFAULT_TEACHER_CONFIG;
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<BiliTeacherConfig>;
      if (parsed && typeof parsed === 'object' && parsed.byArchetype && typeof parsed.byArchetype === 'object') {
        config = {
          byArchetype: { ...DEFAULT_TEACHER_CONFIG.byArchetype, ...parsed.byArchetype },
          global: Array.isArray(parsed.global) ? parsed.global : DEFAULT_TEACHER_CONFIG.global,
        };
      }
    } catch {
      // Fallback to built-in config when local JSON is malformed
    }
  }
  const primary = archetype ? config.byArchetype[archetype] ?? [] : [];
  const global = config.global ?? [];
  return Array.from(new Set([...primary, ...global]));
}

export function extractBvid(bvidOrUrl: string): string | null {
  const m = String(bvidOrUrl ?? '').match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : null;
}

export function parseTimeToSeconds(ts: string): number | null {
  const clean = ts.trim().replace(/：/g, ':');
  const m = clean.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,]\d+)?$/);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  if (min >= 60 || sec >= 60) return null;
  return h * 3600 + min * 60 + sec;
}

export function parseTimestampOrSeconds(raw: string): number | null {
  const clean = String(raw ?? '').trim();
  if (!clean) return null;
  if (/^\d+(?:\.\d+)?$/.test(clean)) {
    const val = Math.floor(Number(clean));
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  return parseTimeToSeconds(clean);
}

export function formatSeconds(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function parseTimeRange(range?: string): TimeRangeWindow | null {
  if (!range || typeof range !== 'string') return null;
  const parts = range
    .trim()
    .replace(/：/g, ':')
    .split(/\s*[-~–—]\s*/);
  if (parts.length !== 2) return null;
  const startSec = parseTimeToSeconds(parts[0]);
  const endSec = parseTimeToSeconds(parts[1]);
  if (startSec === null || endSec === null || startSec < 0 || endSec <= startSec) {
    return null;
  }
  return {
    startSec,
    endSec,
    normalized: `${formatSeconds(startSec)}-${formatSeconds(endSec)}`,
  };
}

function parseDurationText(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  if (typeof raw !== 'string') return 0;
  const s = raw.trim();
  const parsed = parseTimeToSeconds(s);
  if (parsed !== null) return parsed;
  const parts = s.split(':').map(Number);
  if (parts.length === 2 && parts.every(Number.isFinite)) return parts[0] * 60 + parts[1];
  if (parts.length === 3 && parts.every(Number.isFinite)) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function clampWindow(startSec: number, rawEndSec: number | null, videoDurationSec?: number): TimeRangeWindow {
  let endSec = rawEndSec && rawEndSec > startSec ? rawEndSec : startSec + 480;
  const span = endSec - startSec;
  if (span < 360) endSec = startSec + 360;
  if (span > 600) endSec = startSec + 600;
  if (videoDurationSec && videoDurationSec > startSec) {
    endSec = Math.min(endSec, videoDurationSec);
  }
  if (endSec <= startSec) endSec = startSec + 60;
  return {
    startSec,
    endSec,
    normalized: `${formatSeconds(startSec)}-${formatSeconds(endSec)}`,
  };
}

export function extractCommentTimeRange(
  comments: string[],
  topicKeywords: string[],
  videoDurationSec?: number
): TimeRangeWindow | null {
  const entries: Array<{ timeSec: number; label: string }> = [];
  const lineRe = /(?:^|[\s\u3000\[\(（【])((?:\d{1,2}:)?\d{1,2}:\d{2})(?:[\]\)\)）】]?)\s*([^\n]{0,80})/g;

  for (const comment of comments) {
    for (const rawLine of comment.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      lineRe.lastIndex = 0;
      const m = lineRe.exec(line);
      if (!m) continue;
      const timeSec = parseTimeToSeconds(m[1]);
      if (timeSec === null) continue;
      if (videoDurationSec && timeSec >= videoDurationSec) continue;
      entries.push({ timeSec, label: (m[2] ?? '').trim() });
    }
  }

  if (entries.length === 0) return null;
  entries.sort((a, b) => a.timeSec - b.timeSec);

  const keywords = topicKeywords
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2);

  let matchedIdx = -1;
  if (keywords.length > 0) {
    matchedIdx = entries.findIndex((e) => {
      const lower = e.label.toLowerCase();
      return keywords.some((kw) => lower.includes(kw));
    });
  }
  if (matchedIdx === -1) {
    matchedIdx = entries.length >= 2 ? 0 : 0;
  }

  const chosen = entries[matchedIdx];
  const next = entries.slice(matchedIdx + 1).find((e) => e.timeSec > chosen.timeSec);
  return clampWindow(chosen.timeSec, next ? next.timeSec : null, videoDurationSec);
}

const EXPLAINER_TITLE_KEYWORDS = [
  '直观',
  '本质',
  '3分钟',
  '三分钟',
  '5分钟',
  '五分钟',
  '速通',
  '口诀',
  '可视化',
  '几何意义',
  '通俗',
];

export function scoreBiliCandidate(item: BiliCandidate, teachers: string[]): number {
  const authorLower = item.author.toLowerCase();
  const titleLower = item.title.toLowerCase();
  let score = 0;

  const teacherIdx = teachers.findIndex((t) => {
    const tl = t.trim().toLowerCase();
    return tl.length > 0 && (authorLower === tl || authorLower.includes(tl));
  });
  if (teacherIdx !== -1) {
    score += Math.max(200, 800 - teacherIdx * 20);
  }

  const favRatio = item.favorites / Math.max(item.play, 1);
  score += Math.min(favRatio, 0.5) * 1000;

  const dur = item.durationSec;
  if (dur >= 180 && dur <= 1500) {
    score += 300;
  } else if (dur > 1500 && dur <= 2700) {
    score += 120;
  } else if (dur >= 60 && dur < 180) {
    score += 40;
  } else if (dur > 2700 && dur <= 7200) {
    score += 20;
  } else if (dur > 0 && dur < 60) {
    score -= 250;
  } else if (dur > 7200 && dur <= 36000) {
    score -= 180;
  } else if (dur > 36000) {
    score -= 1500;
  }

  let kwHits = 0;
  for (const kw of EXPLAINER_TITLE_KEYWORDS) {
    if (titleLower.includes(kw.toLowerCase())) {
      kwHits += 1;
    }
  }
  score += Math.min(kwHits * 180, 360);

  return score;
}

export function matchBestBiliPage(
  pages: BiliPageInfo[],
  topicKeywords: string[]
): BiliPageInfo | null {
  if (!Array.isArray(pages) || pages.length <= 1 || !Array.isArray(topicKeywords) || topicKeywords.length === 0) {
    return null;
  }
  const fullKeywords = new Set<string>();
  const terms = new Set<string>();
  for (const rawKw of topicKeywords) {
    const trimmed = String(rawKw ?? '').trim().toLowerCase();
    if (!trimmed) continue;
    if (trimmed.length >= 2 || /[\u4e00-\u9fff]/.test(trimmed)) {
      fullKeywords.add(trimmed);
      terms.add(trimmed);
    }
    for (const tok of trimmed.split(/[\s、，,。:：/()（）\-—·与和的及]+/)) {
      if (tok.length >= 2) {
        terms.add(tok);
      }
    }
  }
  if (terms.size === 0) return null;

  let bestPage: BiliPageInfo | null = null;
  let bestScore = 0;
  for (const p of pages) {
    const partLower = String(p.part ?? '').toLowerCase();
    if (!partLower) continue;
    let pScore = 0;
    for (const term of terms) {
      if (partLower.includes(term)) {
        pScore += term.length * 10 + (fullKeywords.has(term) ? 20 : 0);
      }
    }
    if (pScore > bestScore || (pScore === bestScore && pScore > 0 && bestPage && p.page < bestPage.page)) {
      bestScore = pScore;
      bestPage = p;
    }
  }
  return bestScore > 0 ? bestPage : null;
}

export function rankBiliCandidates(candidates: BiliCandidate[], teachers: string[]): BiliCandidate[] {
  return [...candidates].sort((a, b) => scoreBiliCandidate(b, teachers) - scoreBiliCandidate(a, teachers));
}

function normalizeForDedupe(text: string): string {
  return text.toLowerCase().replace(/[\s，。！？；：、,.!?;:'"“”‘’()（）\[\]【】]/g, '');
}

export function cropAndDedupeSubtitle(
  cues: SubtitleCue[],
  range?: { startSec: number; endSec: number } | null,
  maxChars = 3000
): string {
  const filtered = range
    ? cues.filter((c) => c.endSec > range.startSec && c.startSec < range.endSec)
    : cues;

  const out: string[] = [];
  let prevNorm = '';

  for (const cue of filtered) {
    const cleaned = cue.text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const norm = normalizeForDedupe(cleaned);
    if (!norm) continue;
    if (norm === prevNorm) continue;
    if (prevNorm && norm.startsWith(prevNorm) && norm.length - prevNorm.length <= 24) {
      out[out.length - 1] = cleaned;
      prevNorm = norm;
      continue;
    }
    out.push(cleaned);
    prevNorm = norm;
  }

  const joined = out.join('\n');
  if (joined.length <= maxChars) return joined;
  return joined.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
}

export function formatSubtitleAround(
  cues: SubtitleCue[],
  range: { startSec: number; endSec: number },
  maxChars = 4000
): { transcript: string; cueCount: number } {
  const filtered = cues.filter((c) => c.endSec > range.startSec && c.startSec < range.endSec);
  const out: Array<{ startSec: number; text: string }> = [];
  let prevNorm = '';

  for (const cue of filtered) {
    const cleaned = cue.text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const norm = normalizeForDedupe(cleaned);
    if (!norm || norm === prevNorm) continue;
    if (prevNorm && norm.startsWith(prevNorm) && norm.length - prevNorm.length <= 24) {
      out[out.length - 1].text = cleaned;
      prevNorm = norm;
      continue;
    }
    out.push({ startSec: cue.startSec, text: cleaned });
    prevNorm = norm;
  }

  const joined = out.map((item) => `[${formatSeconds(item.startSec)}] ${item.text}`).join('\n');
  const transcript =
    joined.length <= maxChars ? joined : joined.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
  return { transcript, cueCount: out.length };
}

export function parseSrtOrVtt(content: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const blocks = content.replace(/\r/g, '').split(/\n{2,}/);
  const timeRe = /((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d+)\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d+)/;

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    const tIdx = lines.findIndex((l) => timeRe.test(l));
    if (tIdx === -1) continue;
    const m = lines[tIdx].match(timeRe);
    if (!m) continue;
    const startSec = parseTimeToSeconds(m[1]);
    const endSec = parseTimeToSeconds(m[2]);
    if (startSec === null || endSec === null) continue;
    const text = lines.slice(tIdx + 1).join(' ').trim();
    if (text) cues.push({ startSec, endSec, text });
  }
  return cues;
}

export function parseBiliJsonSubtitle(json: unknown): SubtitleCue[] {
  if (!json || typeof json !== 'object') return [];
  const obj = json as {
    body?: Array<{ from?: number; to?: number; content?: string }>;
    events?: Array<{ tStartMs?: number; dDurationMs?: number; segs?: Array<{ utf8?: string }> }>;
  };
  const cues: SubtitleCue[] = [];
  if (Array.isArray(obj.body)) {
    for (const item of obj.body) {
      const startSec = Number(item.from ?? 0);
      const endSec = Number(item.to ?? startSec + 1);
      const text = String(item.content ?? '').trim();
      if (text) cues.push({ startSec, endSec, text });
    }
  } else if (Array.isArray(obj.events)) {
    for (const ev of obj.events) {
      const startSec = Number(ev.tStartMs ?? 0) / 1000;
      const endSec = startSec + Number(ev.dDurationMs ?? 1000) / 1000;
      const text = (ev.segs ?? []).map((s) => s.utf8 ?? '').join('').trim();
      if (text) cues.push({ startSec, endSec, text });
    }
  }
  return cues;
}

function sanitizeNodeId(nodeId: string): string {
  return nodeId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'default';
}

export function getBiliCachePath(dataDir: string, nodeId: string): string {
  return path.join(dataDir, 'bili_cache', `${sanitizeNodeId(nodeId)}.json`);
}

export function readBiliCache(dataDir: string, nodeId: string): BiliDigest | null {
  try {
    const filePath = getBiliCachePath(dataDir, nodeId);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as BiliDigest;
    if (!parsed || typeof parsed.bvid !== 'string' || typeof parsed.transcript !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeBiliCache(dataDir: string, nodeId: string, digest: BiliDigest): void {
  const filePath = getBiliCachePath(dataDir, nodeId);
  writeTextFileAtomic(filePath, JSON.stringify(digest, null, 2));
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

interface FetchJsonDetailedResult {
  json: Record<string, unknown> | null;
  httpStatus?: number;
  networkError?: string;
}

async function fetchJsonDetailed(
  url: string,
  timeoutMs = 6000,
  dataDir?: string
): Promise<FetchJsonDetailedResult> {
  if (process.env.ENKYKLIOS_DISABLE_BILI_NETWORK === '1') return { json: null };
  try {
    const cookieHeader = getBiliCookieHeader(dataDir);
    const headers: Record<string, string> = cookieHeader
      ? { ...DEFAULT_HEADERS, Cookie: cookieHeader }
      : { ...DEFAULT_HEADERS };
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(text);
      json = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { json, httpStatus: res.status };
  } catch (err) {
    return {
      json: null,
      networkError: err instanceof Error ? err.message : String(err),
    };
  }
}

async function fetchJson(
  url: string,
  timeoutMs = 6000,
  dataDir?: string
): Promise<Record<string, unknown> | null> {
  const { json, httpStatus } = await fetchJsonDetailed(url, timeoutMs, dataDir);
  if (httpStatus === undefined || httpStatus < 200 || httpStatus >= 300) return null;
  return json;
}

function stripHtmlTags(s: string): string {
  return s.replace(/<[^>]+>/g, '').trim();
}

export interface BiliSearchResult {
  items: BiliSearchItem[];
  error?: string;
  code?: number;
}

export async function searchBiliVideosWithMeta(
  query: string,
  options?: { archetype?: Archetype | string; dataDir?: string; limit?: number; rankByTeacher?: boolean }
): Promise<BiliSearchResult> {
  const keyword = query.trim();
  if (!keyword) return { items: [], error: '搜索关键词为空' };
  if (process.env.ENKYKLIOS_DISABLE_BILI_NETWORK === '1') {
    return { items: [], error: '当前环境已禁用 B 站网络请求（ENKYKLIOS_DISABLE_BILI_NETWORK=1）' };
  }
  const dataDir = options?.dataDir;
  const limit = Math.max(1, Math.min(20, Math.floor(options?.limit ?? 5)));
  const mixinKey = await getWbiMixinKey(() =>
    fetchJson('https://api.bilibili.com/x/web-interface/nav', 6000, dataDir)
  );
  if (!mixinKey) {
    return { items: [], error: '获取 B 站 WBI 签名密钥失败（可能网络异常、Cookie 失效或接口限流）' };
  }
  const { query: signedQuery } = signWbiParams({ search_type: 'video', keyword }, mixinKey);
  const url = `https://api.bilibili.com/x/web-interface/wbi/search/type?${signedQuery}`;
  const { json, httpStatus, networkError } = await fetchJsonDetailed(url, 6000, dataDir);
  if (networkError) {
    return { items: [], error: `B 站搜索接口网络请求失败：${networkError}` };
  }
  if (json && typeof json.code === 'number' && json.code !== 0) {
    const msg = typeof json.message === 'string' && json.message.trim() ? json.message.trim() : '接口返回异常';
    return { items: [], code: json.code, error: `B 站搜索接口返回错误（code=${json.code}）：${msg}` };
  }
  if (httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300)) {
    return {
      items: [],
      code: httpStatus,
      error: `B 站搜索接口返回 HTTP ${httpStatus}${httpStatus === 412 ? '（触发风控限流）' : ''}`,
    };
  }
  if (!json) {
    return { items: [], error: 'B 站搜索接口返回非 JSON 响应' };
  }
  const data = json?.data as { result?: Array<Record<string, unknown>> } | undefined;
  const results = Array.isArray(data?.result) ? data.result : [];
  const byBvid = new Map<string, BiliSearchItem>();
  const candidates: BiliCandidate[] = [];

  for (const r of results) {
    const bvid = extractBvid(String(r.bvid ?? r.arcurl ?? ''));
    if (!bvid || byBvid.has(bvid)) continue;
    const durationSec = parseDurationText(r.duration);
    const item: BiliSearchItem = {
      bvid,
      title: stripHtmlTags(String(r.title ?? '')),
      author: String(r.author ?? '').trim(),
      durationSec,
      duration: formatSeconds(durationSec),
      desc: stripHtmlTags(String(r.description ?? r.desc ?? '')),
      play: Number(r.play ?? 0),
      favorites: Number(r.favorites ?? 0),
    };
    byBvid.set(bvid, item);
    candidates.push({
      bvid: item.bvid,
      title: item.title,
      author: item.author,
      play: item.play,
      favorites: item.favorites,
      durationSec: item.durationSec,
    });
  }

  if (candidates.length === 0) return { items: [] };
  if (options?.rankByTeacher === false) {
    return { items: Array.from(byBvid.values()).slice(0, limit) };
  }
  const teachers = dataDir ? loadTeacherList(dataDir, options?.archetype) : loadTeacherList('', options?.archetype);
  return {
    items: rankBiliCandidates(candidates, teachers)
      .slice(0, limit)
      .map((c) => byBvid.get(c.bvid)!)
      .filter(Boolean),
  };
}

export async function searchBiliVideos(
  query: string,
  options?: { archetype?: Archetype | string; dataDir?: string; limit?: number; rankByTeacher?: boolean }
): Promise<BiliSearchItem[]> {
  const res = await searchBiliVideosWithMeta(query, options);
  return res.items;
}

export async function searchBestBiliVideo(
  query: string,
  archetype?: Archetype | string,
  dataDir?: string
): Promise<{ bvid: string; title: string; author: string; durationSec: number } | null> {
  const items = await searchBiliVideos(query, { archetype, dataDir, limit: 1 });
  const top = items[0];
  if (!top) return null;
  return {
    bvid: top.bvid,
    title: top.title,
    author: top.author,
    durationSec: top.durationSec,
  };
}

async function fetchVideoMeta(
  bvid: string,
  dataDir?: string,
  deadlineMs?: number
): Promise<BiliVideoMeta> {
  const fallback: BiliVideoMeta = {
    bvid,
    title: bvid,
    author: '未知 UP 主',
    desc: '',
    durationSec: 0,
    pages: [],
    chapters: [],
    comments: [],
  };

  let viewTimeoutMs = 6000;
  if (deadlineMs !== undefined) {
    const remaining = getRemainingBudgetMs(deadlineMs);
    if (remaining <= 0) {
      return fallback;
    }
    viewTimeoutMs = Math.min(6000, remaining);
  }

  const viewRes = await fetchJsonDetailed(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    viewTimeoutMs,
    dataDir
  );
  const apiCode = typeof viewRes.json?.code === 'number' ? viewRes.json.code : undefined;
  if (viewRes.httpStatus === 412 || apiCode === -412 || apiCode === -352) {
    return {
      ...fallback,
      riskBlocked: true,
      errorHint:
        '触发 B 站 412 风控拦截（未登录或请求频繁），请在顶部「📺 B站登录」扫码登录后重试。',
    };
  }
  if (viewRes.httpStatus !== undefined && (viewRes.httpStatus < 200 || viewRes.httpStatus >= 300)) {
    return {
      ...fallback,
      errorHint: `B 站视频详情接口返回 HTTP ${viewRes.httpStatus}。`,
    };
  }
  if (apiCode !== undefined && apiCode !== 0) {
    const apiMsg =
      typeof viewRes.json?.message === 'string' && viewRes.json.message.trim()
        ? viewRes.json.message.trim()
        : '接口返回异常';
    return {
      ...fallback,
      errorHint: `B 站视频详情接口返回错误（code=${apiCode}）：${apiMsg}`,
    };
  }
  const d = viewRes.json?.data as Record<string, unknown> | undefined;
  if (!d) return fallback;

  const owner = d.owner as { name?: string } | undefined;
  const aid = typeof d.aid === 'number' ? d.aid : undefined;
  const pages: BiliPageInfo[] = [];
  if (Array.isArray(d.pages)) {
    for (const p of d.pages as Array<Record<string, unknown>>) {
      const pageNum = Number(p.page ?? 0);
      const cid = Number(p.cid ?? 0);
      if (!Number.isFinite(pageNum) || pageNum <= 0) continue;
      pages.push({
        page: Math.floor(pageNum),
        cid: Number.isFinite(cid) ? cid : 0,
        part: String(p.part ?? '').trim(),
        durationSec: Math.max(0, Math.floor(Number(p.duration ?? 0))),
      });
    }
  }
  const chapters: Array<{ timeSec: number; label: string }> = [];
  if (Array.isArray(d.view_points)) {
    for (const vp of d.view_points as Array<Record<string, unknown>>) {
      const from = Number(vp.from ?? NaN);
      if (Number.isFinite(from) && from >= 0) {
        chapters.push({ timeSec: from, label: String(vp.content ?? '').trim() });
      }
    }
  }

  const comments: string[] = [];
  if (aid) {
    const replyTimeoutMs =
      deadlineMs !== undefined ? computeStepTimeoutMs(6000, deadlineMs) : 6000;
    if (replyTimeoutMs !== null) {
      const replyJson = await fetchJson(
        `https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=2&ps=15`,
        replyTimeoutMs,
        dataDir
      );
      const rData = replyJson?.data as { replies?: Array<{ content?: { message?: string } }> } | undefined;
      if (Array.isArray(rData?.replies)) {
        for (const rep of rData.replies) {
          const msg = String(rep.content?.message ?? '').trim();
          if (msg) comments.push(msg);
        }
      }
    }
  }

  return {
    bvid,
    aid,
    title: String(d.title ?? bvid).trim(),
    author: String(owner?.name ?? '未知 UP 主').trim(),
    desc: String(d.desc ?? '').trim(),
    durationSec: Number(d.duration ?? 0),
    pages,
    chapters,
    comments,
  };
}

export type YtDlpFailureKind =
  | 'timeout'
  | 'not-found'
  | 'unavailable'
  | 'network'
  | 'auth'
  | 'unknown';

export interface YtDlpRunResult {
  ok: boolean;
  skipped?: boolean;
  timedOut?: boolean;
  stderr?: string;
  failureKind?: YtDlpFailureKind;
  shouldAbortFallback?: boolean;
}

const YTDLP_AUTH_RE =
  /\b(401|403|412|-412|-352|-101)\b|precondition failed|cookie|cookies|login|log in|sign in|logged in|unauthorized|forbidden|csrf|sessdata|buvid|risk control|keyring|decrypt|风控|需要登录|请先登录|未登录|大会员|鉴权|权限不足/i;
const YTDLP_TIMEOUT_RE = /timed?\s*out|etimedout|deadline exceeded/i;
const YTDLP_NETWORK_RE =
  /\b(enotfound|econnrefused|econnreset|enetunreach|ehostunreach|eai_again|err_connection)\b|connection (refused|reset|aborted|closed)|name or service not known|temporary failure in name resolution|failed to resolve|getaddrinfo|network is unreachable|max retries exceeded|proxyerror|unable to connect to proxy|remote end closed connection/i;
const YTDLP_NOT_FOUND_RE =
  /\b(404|-404)\b|http error 404|video (not found|does not exist|has been (removed|deleted)|was deleted)|unable to find video|啥都木有|稿件不存在|视频不存在|视频已删除/i;
const YTDLP_UNAVAILABLE_RE =
  /video (is )?unavailable|this video is not available|unavailable in your country|geo[- ]?restricted|copyright|视频不可用|已失效|已下架|稿件不可见|\b(62002|62004|62012)\b/i;

export function classifyYtDlpFailure(err: unknown): {
  kind: YtDlpFailureKind;
  shouldAbortFallback: boolean;
  timedOut: boolean;
  stderr: string;
} {
  const e = err && typeof err === 'object'
    ? (err as { killed?: boolean; code?: string | number; stderr?: string | Buffer; message?: string })
    : {};
  const rawStderr =
    typeof e.stderr === 'string'
      ? e.stderr
      : Buffer.isBuffer(e.stderr)
        ? e.stderr.toString('utf8')
        : '';
  const stderr = rawStderr.trim();

  if (e.killed === true || e.code === 'ETIMEDOUT') {
    return { kind: 'timeout', shouldAbortFallback: true, timedOut: true, stderr };
  }

  const fallbackMsg =
    !stderr && typeof e.message === 'string'
      ? e.message.replace(/^Command failed:[^\n]*\n?/i, '').trim()
      : '';
  const text = stderr || fallbackMsg;

  if (YTDLP_AUTH_RE.test(text)) {
    return { kind: 'auth', shouldAbortFallback: false, timedOut: false, stderr };
  }
  if (YTDLP_TIMEOUT_RE.test(text)) {
    return { kind: 'timeout', shouldAbortFallback: true, timedOut: true, stderr };
  }
  if (YTDLP_NETWORK_RE.test(text)) {
    return { kind: 'network', shouldAbortFallback: true, timedOut: false, stderr };
  }
  if (YTDLP_NOT_FOUND_RE.test(text)) {
    return { kind: 'not-found', shouldAbortFallback: true, timedOut: false, stderr };
  }
  if (YTDLP_UNAVAILABLE_RE.test(text)) {
    return { kind: 'unavailable', shouldAbortFallback: true, timedOut: false, stderr };
  }
  return { kind: 'unknown', shouldAbortFallback: false, timedOut: false, stderr };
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

async function runYtDlpWithAuthFallback(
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

async function tryFetchSubtitleCues(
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

async function tryFetchSubtitle(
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

async function tryWhisperFallback(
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

async function tryGenerateContactSheet(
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

function buildCommentsFallback(meta: BiliVideoMeta, reason: string): string {
  const parts: string[] = [];
  parts.push(`【降级说明】${reason}`);
  if (meta.desc) parts.push(`【视频简介】\n${meta.desc.slice(0, 800)}`);
  if (meta.chapters.length > 0) {
    const chLines = meta.chapters
      .slice(0, 12)
      .map((c) => `${formatSeconds(c.timeSec)} ${c.label}`);
    parts.push(`【章节目录】\n${chLines.join('\n')}`);
  }
  if (meta.comments.length > 0) {
    const topComments = meta.comments.slice(0, 6).map((c) => `- ${c.slice(0, 260)}`);
    parts.push(`【高赞评论/课代表摘要】\n${topComments.join('\n')}`);
  }
  const combined = parts.join('\n\n');
  return combined.length <= 3000 ? combined : combined.slice(0, 2999).trimEnd() + '…';
}

function resolvePageMeta(
  meta: BiliVideoMeta,
  rawPage?: number,
  topicKeywords?: string[]
): { page: number; pageUrl: string; totalDurationSec: number; partTitle?: string } {
  let page = 1;
  if (Number.isFinite(rawPage) && (rawPage ?? 0) >= 1) {
    page = Math.floor(rawPage!);
  } else if (meta.pages.length > 1 && topicKeywords && topicKeywords.length > 0) {
    const matched = matchBestBiliPage(meta.pages, topicKeywords);
    page = matched?.page ?? 1;
  }
  const pageInfo = meta.pages.find((p) => p.page === page);
  const totalDurationSec = pageInfo?.durationSec || meta.durationSec || 0;
  const pageUrl =
    page > 1 ? `https://www.bilibili.com/video/${meta.bvid}?p=${page}` : `https://www.bilibili.com/video/${meta.bvid}`;
  return {
    page,
    pageUrl,
    totalDurationSec,
    ...(pageInfo?.part ? { partTitle: pageInfo.part } : {}),
  };
}

export async function ingestByBvid(
  dataDir: string,
  params: {
    bvid: string;
    page?: number;
    timeRange?: string;
    topicKeywords?: string[];
    nodeId?: string;
    skipContactSheet?: boolean;
    defaultWindowIfMissing?: boolean;
    budgetMs?: number;
  }
): Promise<BiliDigest & { page?: number; partTitle?: string }> {
  const deadlineMs = resolveDeadlineMs(params.budgetMs);
  const meta = await fetchVideoMeta(params.bvid, dataDir, deadlineMs);
  const { page, pageUrl: url, totalDurationSec, partTitle } = resolvePageMeta(
    meta,
    params.page,
    params.topicKeywords
  );
  const explicitRange = parseTimeRange(params.timeRange);
  const chapterLines = meta.chapters.map((c) => `${formatSeconds(c.timeSec)} ${c.label}`);
  let range =
    explicitRange ??
    extractCommentTimeRange([...chapterLines, ...meta.comments], params.topicKeywords ?? [], totalDurationSec);
  if (!range && params.defaultWindowIfMissing) {
    range = clampWindow(0, 480, totalDurationSec > 0 ? totalDurationSec : undefined);
  }

  const deps = await probeBiliRuntimeDeps(true);
  const hasYtDlp = deps.ytDlp;
  const whisperBin = deps.whisper;
  const tmpDir = createTrackedTmpDir('enkyklios-bili-');

  let transcript: string | null = null;
  let sourceKind: BiliSourceKind = 'comments-fallback';
  let note: string | undefined;
  let contactSheetPath: string | undefined;

  try {
    if (hasYtDlp) {
      if (getRemainingBudgetMs(deadlineMs) < MIN_BILI_STEP_BUDGET_MS) {
        note = '抓取超时（总时间预算耗尽），已降级为简介与评论摘要。';
      } else {
        const subRes = await tryFetchSubtitle(url, tmpDir, range, deadlineMs, dataDir);
        transcript = subRes.text;
        if (transcript) {
          sourceKind = 'subtitle';
        } else if (getRemainingBudgetMs(deadlineMs) < MIN_BILI_STEP_BUDGET_MS || subRes.timedOut) {
          note = '抓取超时（总时间预算耗尽），已降级为简介与评论摘要。';
        } else if (whisperBin) {
          const wRes = await tryWhisperFallback(url, tmpDir, range, whisperBin, deadlineMs, dataDir);
          transcript = wRes.text;
          if (transcript) {
            sourceKind = 'whisper';
            note = `未获取到 CC/AI 字幕，已使用本地 ${whisperBin} 转写。`;
          } else if (wRes.timedOut || getRemainingBudgetMs(deadlineMs) < MIN_BILI_STEP_BUDGET_MS) {
            note = '抓取超时（总时间预算耗尽），已降级为简介与评论摘要。';
          } else {
            note = `未获取到字幕，且本地 ${whisperBin} 转写失败，已降级为简介与评论摘要。`;
          }
        } else {
          note =
            '未获取到 CC/AI 字幕，且本机未安装 mlx_whisper/whisper（可安装 mlx-whisper 解锁本地转写），已降级为简介与评论摘要。';
        }

        if (
          !params.skipContactSheet &&
          (range || totalDurationSec > 0) &&
          getRemainingBudgetMs(deadlineMs) >= MIN_BILI_STEP_BUDGET_MS
        ) {
          contactSheetPath = await tryGenerateContactSheet(
            dataDir,
            params.bvid,
            url,
            tmpDir,
            range,
            deadlineMs,
            deps.ffmpeg
          );
        }
      }
    } else {
      note =
        '本机未检测到 yt-dlp（可运行 brew install yt-dlp 安装），已降级为视频简介与高赞评论摘要。';
    }
  } finally {
    removeTrackedTmpDir(tmpDir);
  }

  if (sourceKind === 'comments-fallback' && meta.errorHint) {
    note = note ? `${meta.errorHint} ${note}` : meta.errorHint;
  }

  const finalTranscript = transcript ?? buildCommentsFallback(meta, note ?? '无可用字幕/转写来源。');

  const nextTimeRange =
    range && totalDurationSec > range.endSec + 5
      ? `${formatSeconds(range.endSec)}-${formatSeconds(Math.min(range.endSec + 480, totalDurationSec))}`
      : undefined;

  const digest: BiliDigest & { page?: number; partTitle?: string } = {
    bvid: params.bvid,
    ...(page > 1 ? { page } : {}),
    ...(partTitle ? { partTitle } : {}),
    title: meta.title,
    author: meta.author,
    url,
    ...(range ? { timeRange: range.normalized } : {}),
    ...(totalDurationSec > 0 ? { totalDurationSec } : {}),
    ...(nextTimeRange ? { nextTimeRange } : {}),
    transcript: finalTranscript,
    ...(contactSheetPath ? { contactSheetPath } : {}),
    sourceKind,
    fetchedAt: new Date().toISOString(),
    ...(note ? { note } : {}),
  };

  if (params.nodeId) {
    writeBiliCache(dataDir, params.nodeId, digest);
  }
  return digest;
}

export async function fetchBiliPageWindow(
  dataDir: string,
  params: { bvidOrUrl: string; page?: number; timeRange?: string; budgetMs?: number }
): Promise<BiliDigest & { page: number; partTitle?: string }> {
  const bvid = extractBvid(params.bvidOrUrl);
  if (!bvid) {
    throw new Error('无效的 B 站视频 BV 号或链接（未找到 BVxxxxxxxxxx）');
  }
  if (params.timeRange && !parseTimeRange(params.timeRange)) {
    throw new Error(`无效的时间区间格式：${params.timeRange}（示例：00:00-08:00）`);
  }
  const page = Number.isFinite(params.page) && (params.page ?? 0) >= 1 ? Math.floor(params.page!) : 1;
  const digest = await ingestByBvid(dataDir, {
    bvid,
    page,
    timeRange: params.timeRange,
    skipContactSheet: true,
    defaultWindowIfMissing: true,
    budgetMs: params.budgetMs,
  });
  return { ...digest, page };
}

export interface BiliAroundResult {
  bvid: string;
  page: number;
  partTitle?: string;
  title: string;
  author: string;
  targetSec: number;
  startSec: number;
  endSec: number;
  radiusSec: number;
  timeRange: string;
  url: string;
  totalDurationSec?: number;
  sourceKind: BiliSourceKind;
  cueCount: number;
  transcript: string;
  note?: string;
}

export async function fetchBiliAround(
  dataDir: string,
  params: { bvidOrUrl: string; at: string | number; page?: number; radiusSec?: number; budgetMs?: number }
): Promise<BiliAroundResult> {
  const deadlineMs = resolveDeadlineMs(params.budgetMs);
  const bvid = extractBvid(params.bvidOrUrl);
  if (!bvid) {
    throw new Error('无效的 B 站视频 BV 号或链接（未找到 BVxxxxxxxxxx）');
  }
  const targetSec =
    typeof params.at === 'number'
      ? Number.isFinite(params.at) && params.at >= 0
        ? Math.floor(params.at)
        : null
      : parseTimestampOrSeconds(params.at);
  if (targetSec === null) {
    throw new Error(`无效的时间戳：${String(params.at)}（示例：05:30 或 330）`);
  }
  const radiusSec =
    Number.isFinite(params.radiusSec) && (params.radiusSec ?? 0) > 0
      ? Math.min(600, Math.floor(params.radiusSec!))
      : 90;
  const meta = await fetchVideoMeta(bvid, dataDir, deadlineMs);
  const { page, pageUrl, totalDurationSec, partTitle } = resolvePageMeta(meta, params.page);
  const startSec = Math.max(0, targetSec - radiusSec);
  const endSec = totalDurationSec > 0 ? Math.min(totalDurationSec, targetSec + radiusSec) : targetSec + radiusSec;
  const directUrl = `https://www.bilibili.com/video/${bvid}?p=${page}&t=${targetSec}`;

  const deps = await probeBiliRuntimeDeps(true);
  const hasYtDlp = deps.ytDlp;
  const whisperBin = deps.whisper;
  const tmpDir = createTrackedTmpDir('enkyklios-bili-around-');
  const window: TimeRangeWindow = {
    startSec,
    endSec,
    normalized: `${formatSeconds(startSec)}-${formatSeconds(endSec)}`,
  };
  let sourceKind: BiliSourceKind = 'comments-fallback';
  let transcript = '';
  let cueCount = 0;
  let note: string | undefined;

  try {
    if (hasYtDlp) {
      if (getRemainingBudgetMs(deadlineMs) < MIN_BILI_STEP_BUDGET_MS) {
        note = '抓取超时（总时间预算耗尽），已降级为简介与评论摘要。';
        transcript = buildCommentsFallback(meta, note);
      } else {
        const subRes = await tryFetchSubtitleCues(pageUrl, tmpDir, deadlineMs, dataDir);
        const cues = subRes.cues;
        if (cues) {
          const formatted = formatSubtitleAround(cues, { startSec, endSec }, 4000);
          transcript = formatted.transcript;
          cueCount = formatted.cueCount;
          sourceKind = 'subtitle';
          if (!transcript) {
            note = `该时间窗口 ${window.normalized} 内无匹配字幕行。`;
          }
        } else if (subRes.timedOut || getRemainingBudgetMs(deadlineMs) < MIN_BILI_STEP_BUDGET_MS) {
          note = '抓取超时（总时间预算耗尽），已降级为简介与评论摘要。';
          transcript = buildCommentsFallback(meta, note);
        } else if (whisperBin) {
          const wRes = await tryWhisperFallback(pageUrl, tmpDir, window, whisperBin, deadlineMs, dataDir);
          const whispered = wRes.text;
          if (whispered) {
            transcript = whispered;
            cueCount = whispered.split('\n').filter(Boolean).length;
            sourceKind = 'whisper';
            note = `未获取到 CC/AI 字幕，已使用本地 ${whisperBin} 转写。`;
          } else if (wRes.timedOut || getRemainingBudgetMs(deadlineMs) < MIN_BILI_STEP_BUDGET_MS) {
            note = '抓取超时（总时间预算耗尽），已降级为简介与评论摘要。';
            transcript = buildCommentsFallback(meta, note);
          } else {
            note = `未获取到字幕，且本地 ${whisperBin} 转写失败，已降级为简介与评论摘要。`;
            transcript = buildCommentsFallback(meta, note);
          }
        } else {
          note =
            '未获取到 CC/AI 字幕，且本机未安装 mlx_whisper/whisper（可安装 mlx-whisper 解锁本地转写），已降级为简介与评论摘要。';
          transcript = buildCommentsFallback(meta, note);
        }
      }
    } else {
      note =
        '本机未检测到 yt-dlp（可运行 brew install yt-dlp 安装），已降级为简介与评论摘要。';
      transcript = buildCommentsFallback(meta, note);
    }
  } finally {
    removeTrackedTmpDir(tmpDir);
  }

  return {
    bvid,
    page,
    ...(partTitle ? { partTitle } : {}),
    title: meta.title,
    author: meta.author,
    targetSec,
    startSec,
    endSec,
    radiusSec,
    timeRange: `${formatSeconds(startSec)}-${formatSeconds(endSec)}`,
    url: directUrl,
    ...(totalDurationSec > 0 ? { totalDurationSec } : {}),
    sourceKind,
    cueCount,
    transcript,
    ...(note ? { note } : {}),
  };
}

export function prefetchBiliForNode(
  dataDir: string,
  params: { domainName: string; archetype?: Archetype; nodeId: string; nodeTitle: string }
): void {
  if (process.env.ENKYKLIOS_DISABLE_BILI_PREFETCH === '1') return;
  if (!params.nodeId) return;
  if (readBiliCache(dataDir, params.nodeId)) return;

  const lockKey = `${dataDir}::${params.nodeId}`;
  if (inFlight.has(lockKey)) return;
  inFlight.add(lockKey);

  void (async () => {
    try {
      const query = `${params.domainName} ${params.nodeTitle}`.trim();
      const top = await searchBestBiliVideo(query, params.archetype, dataDir);
      if (!top) return;
      const keywords = params.nodeTitle
        .split(/[\s、，,。:：/()（）]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await ingestByBvid(dataDir, {
        bvid: top.bvid,
        topicKeywords: keywords,
        nodeId: params.nodeId,
      });
    } catch {
      // Never surface unhandled rejection from background prefetch
    } finally {
      inFlight.delete(lockKey);
    }
  })();
}

export async function importBiliManual(
  dataDir: string,
  params: {
    bvidOrUrl: string;
    timeRange?: string;
    nodeId?: string;
    topicKeywords?: string[];
    budgetMs?: number;
  }
): Promise<{ imported: boolean; digest?: BiliDigest; error?: string }> {
  const bvid = extractBvid(params.bvidOrUrl);
  if (!bvid) {
    return { imported: false, error: '无效的 B 站视频 BV 号或链接（未找到 BVxxxxxxxxxx）' };
  }
  if (params.timeRange && !parseTimeRange(params.timeRange)) {
    return { imported: false, error: `无效的时间区间格式：${params.timeRange}（示例：08:15-12:40）` };
  }
  try {
    const digest = await ingestByBvid(dataDir, {
      bvid,
      timeRange: params.timeRange,
      topicKeywords: params.topicKeywords,
      nodeId: params.nodeId,
      budgetMs: params.budgetMs,
    });
    return { imported: true, digest };
  } catch (err) {
    return { imported: false, error: err instanceof Error ? err.message : String(err) };
  }
}
