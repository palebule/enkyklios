import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Archetype, BiliDigest, BiliSourceKind } from './types.ts';
import { getBiliCookieFilePath, getBiliCookieHeader } from './bili-auth.ts';
import { getWbiMixinKey, signWbiParams } from './bili-wbi.ts';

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

export interface BiliVideoMeta {
  bvid: string;
  aid?: number;
  title: string;
  author: string;
  desc: string;
  durationSec: number;
  chapters: Array<{ timeSec: number; label: string }>;
  comments: string[];
}

const inFlight = new Set<string>();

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

export function scoreBiliCandidate(item: BiliCandidate, teachers: string[]): number {
  const authorLower = item.author.toLowerCase();
  let score = 0;

  const teacherIdx = teachers.findIndex((t) => {
    const tl = t.trim().toLowerCase();
    return tl.length > 0 && (authorLower === tl || authorLower.includes(tl));
  });
  if (teacherIdx !== -1) {
    score += 1_000_000 - teacherIdx * 1000;
  }

  const favRatio = item.favorites / Math.max(item.play, 1);
  score += Math.min(favRatio, 0.5) * 1000;

  const dur = item.durationSec;
  if (dur >= 180 && dur <= 2700) {
    score += 120;
  } else if (dur > 2700 && dur <= 7200) {
    score += 40;
  } else if (dur > 0 && dur < 60) {
    score -= 200;
  } else if (dur > 7200) {
    score -= 100;
  }

  return score;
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
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(digest, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

async function commandExists(bin: string): Promise<boolean> {
  try {
    await execFileAsync('which', [bin], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function fetchJson(
  url: string,
  timeoutMs = 6000,
  dataDir?: string
): Promise<Record<string, unknown> | null> {
  if (process.env.ENKYKLIOS_DISABLE_BILI_NETWORK === '1') return null;
  try {
    const cookieHeader = getBiliCookieHeader(dataDir);
    const headers: Record<string, string> = cookieHeader
      ? { ...DEFAULT_HEADERS, Cookie: cookieHeader }
      : { ...DEFAULT_HEADERS };
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const text = await res.text();
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

function stripHtmlTags(s: string): string {
  return s.replace(/<[^>]+>/g, '').trim();
}

export async function searchBestBiliVideo(
  query: string,
  archetype?: Archetype | string,
  dataDir?: string
): Promise<{ bvid: string; title: string; author: string; durationSec: number } | null> {
  const keyword = query.trim();
  if (!keyword) return null;
  if (process.env.ENKYKLIOS_DISABLE_BILI_NETWORK === '1') return null;
  const mixinKey = await getWbiMixinKey(() =>
    fetchJson('https://api.bilibili.com/x/web-interface/nav', 6000, dataDir)
  );
  if (!mixinKey) return null;
  const { query: signedQuery } = signWbiParams({ search_type: 'video', keyword }, mixinKey);
  const url = `https://api.bilibili.com/x/web-interface/wbi/search/type?${signedQuery}`;
  const json = await fetchJson(url, 6000, dataDir);
  if (!json || (typeof json.code === 'number' && json.code !== 0)) return null;
  const data = json?.data as { result?: Array<Record<string, unknown>> } | undefined;
  const results = Array.isArray(data?.result) ? data.result : [];
  const candidates: BiliCandidate[] = [];

  for (const r of results) {
    const bvid = extractBvid(String(r.bvid ?? r.arcurl ?? ''));
    if (!bvid) continue;
    candidates.push({
      bvid,
      title: stripHtmlTags(String(r.title ?? '')),
      author: String(r.author ?? '').trim(),
      play: Number(r.play ?? 0),
      favorites: Number(r.favorites ?? 0),
      durationSec: parseDurationText(r.duration),
    });
  }

  if (candidates.length === 0) return null;
  const teachers = dataDir ? loadTeacherList(dataDir, archetype) : loadTeacherList('', archetype);
  const top = rankBiliCandidates(candidates, teachers)[0];
  return {
    bvid: top.bvid,
    title: top.title,
    author: top.author,
    durationSec: top.durationSec,
  };
}

async function fetchVideoMeta(bvid: string, dataDir?: string): Promise<BiliVideoMeta> {
  const fallback: BiliVideoMeta = {
    bvid,
    title: bvid,
    author: '未知 UP 主',
    desc: '',
    durationSec: 0,
    chapters: [],
    comments: [],
  };

  const viewJson = await fetchJson(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    6000,
    dataDir
  );
  const d = viewJson?.data as Record<string, unknown> | undefined;
  if (!d) return fallback;

  const owner = d.owner as { name?: string } | undefined;
  const aid = typeof d.aid === 'number' ? d.aid : undefined;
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
    const replyJson = await fetchJson(
      `https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=2&ps=15`,
      6000,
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

  return {
    bvid,
    aid,
    title: String(d.title ?? bvid).trim(),
    author: String(owner?.name ?? '未知 UP 主').trim(),
    desc: String(d.desc ?? '').trim(),
    durationSec: Number(d.duration ?? 0),
    chapters,
    comments,
  };
}

async function runYtDlp(
  args: string[],
  mode: 'file' | 'chrome' | 'none',
  timeoutMs = 60000,
  dataDir?: string
): Promise<boolean> {
  let fullArgs = args;
  if (mode === 'file') {
    if (!dataDir) return false;
    const cookiePath = getBiliCookieFilePath(dataDir);
    if (!fs.existsSync(cookiePath)) return false;
    fullArgs = ['--cookies', cookiePath, ...args];
  } else if (mode === 'chrome') {
    fullArgs = ['--cookies-from-browser', 'chrome', ...args];
  }
  try {
    await execFileAsync('yt-dlp', fullArgs, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
    return true;
  } catch {
    return false;
  }
}

async function runYtDlpWithAuthFallback(
  args: string[],
  timeoutMs: number,
  dataDir?: string
): Promise<boolean> {
  if (await runYtDlp(args, 'file', timeoutMs, dataDir)) return true;
  if (await runYtDlp(args, 'chrome', timeoutMs, dataDir)) return true;
  return runYtDlp(args, 'none', timeoutMs, dataDir);
}

async function tryFetchSubtitle(
  url: string,
  tmpDir: string,
  range: TimeRangeWindow | null,
  dataDir?: string
): Promise<string | null> {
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

  await runYtDlpWithAuthFallback(args, 45000, dataDir);

  const files = fs.existsSync(subDir) ? fs.readdirSync(subDir) : [];
  const subFile = files.find((f) => /\.(srt|vtt|json3|json)$/i.test(f));
  if (!subFile) return null;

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
  if (cues.length === 0) return null;
  const text = cropAndDedupeSubtitle(cues, range, 6000);
  return text || null;
}

async function tryWhisperFallback(
  url: string,
  tmpDir: string,
  range: TimeRangeWindow | null,
  whisperBin: 'mlx_whisper' | 'whisper',
  dataDir?: string
): Promise<string | null> {
  const audioDir = path.join(tmpDir, 'audio');
  fs.mkdirSync(audioDir, { recursive: true });
  const outTmpl = path.join(audioDir, 'clip.%(ext)s');
  const args = ['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '-o', outTmpl];
  if (range) {
    args.push('--download-sections', `*${formatSeconds(range.startSec)}-${formatSeconds(range.endSec)}`);
  }
  args.push(url);

  await runYtDlpWithAuthFallback(args, 90000, dataDir);

  const audioFile = fs.existsSync(audioDir)
    ? fs.readdirSync(audioDir).find((f) => /\.(mp3|m4a|wav|opus|webm)$/i.test(f))
    : undefined;
  if (!audioFile) return null;

  const audioPath = path.join(audioDir, audioFile);
  const whisperOut = path.join(tmpDir, 'whisper');
  fs.mkdirSync(whisperOut, { recursive: true });
  try {
    const wArgs =
      whisperBin === 'mlx_whisper'
        ? [audioPath, '--language', 'zh', '--output-format', 'txt', '--output-dir', whisperOut]
        : [audioPath, '--language', 'Chinese', '--output_format', 'txt', '--output_dir', whisperOut];
    await execFileAsync(whisperBin, wArgs, { timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    const txtFile = fs.readdirSync(whisperOut).find((f) => f.endsWith('.txt'));
    if (!txtFile) return null;
    const text = fs.readFileSync(path.join(whisperOut, txtFile), 'utf8').trim();
    if (!text) return null;
    return text.length <= 3000 ? text : text.slice(0, 2999).trimEnd() + '…';
  } catch {
    return null;
  }
}

async function tryGenerateContactSheet(
  dataDir: string,
  bvid: string,
  url: string,
  tmpDir: string,
  range: TimeRangeWindow | null
): Promise<string | undefined> {
  const hasFfmpeg = await commandExists('ffmpeg');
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

  await runYtDlpWithAuthFallback(dlArgs, 90000, dataDir);
  const clipFile = fs.existsSync(clipDir)
    ? fs.readdirSync(clipDir).find((f) => /\.(mp4|mkv|webm|flv)$/i.test(f))
    : undefined;
  if (!clipFile) return undefined;

  const visualsDir = path.join(dataDir, 'visuals');
  fs.mkdirSync(visualsDir, { recursive: true });
  const outPath = path.join(visualsDir, `bili-${bvid}-${Date.now()}.png`);
  const inputPath = path.join(clipDir, clipFile);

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
      { timeout: 60000 }
    );
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) return outPath;
  } catch {
    // Fallback to uniform sampling below
  }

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
      { timeout: 60000 }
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

async function ingestByBvid(
  dataDir: string,
  params: { bvid: string; timeRange?: string; topicKeywords?: string[]; nodeId?: string }
): Promise<BiliDigest> {
  const url = `https://www.bilibili.com/video/${params.bvid}`;
  const meta = await fetchVideoMeta(params.bvid, dataDir);
  const explicitRange = parseTimeRange(params.timeRange);
  const chapterLines = meta.chapters.map((c) => `${formatSeconds(c.timeSec)} ${c.label}`);
  const range =
    explicitRange ??
    extractCommentTimeRange([...chapterLines, ...meta.comments], params.topicKeywords ?? [], meta.durationSec);

  const hasYtDlp = await commandExists('yt-dlp');
  const hasMlxWhisper = await commandExists('mlx_whisper');
  const hasWhisper = await commandExists('whisper');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-'));

  let transcript: string | null = null;
  let sourceKind: BiliSourceKind = 'comments-fallback';
  let note: string | undefined;
  let contactSheetPath: string | undefined;

  try {
    if (hasYtDlp) {
      transcript = await tryFetchSubtitle(url, tmpDir, range, dataDir);
      if (transcript) {
        sourceKind = 'subtitle';
      } else if (hasMlxWhisper || hasWhisper) {
        const bin = hasMlxWhisper ? 'mlx_whisper' : 'whisper';
        transcript = await tryWhisperFallback(url, tmpDir, range, bin, dataDir);
        if (transcript) {
          sourceKind = 'whisper';
          note = `未获取到 CC/AI 字幕，已使用本地 ${bin} 转写。`;
        } else {
          note = `未获取到字幕，且本地 ${bin} 转写失败，已降级为简介与评论摘要。`;
        }
      } else {
        note = '未获取到 CC/AI 字幕，且本机未安装 mlx_whisper/whisper，已降级为简介与评论摘要。';
      }

      if (range || meta.durationSec > 0) {
        contactSheetPath = await tryGenerateContactSheet(dataDir, params.bvid, url, tmpDir, range);
      }
    } else {
      note = '本机未检测到 yt-dlp，已降级为视频简介与高赞评论摘要。';
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const finalTranscript = transcript ?? buildCommentsFallback(meta, note ?? '无可用字幕/转写来源。');

  const nextTimeRange =
    range && meta.durationSec > range.endSec + 5
      ? `${formatSeconds(range.endSec)}-${formatSeconds(Math.min(range.endSec + 360, meta.durationSec))}`
      : undefined;

  const digest: BiliDigest = {
    bvid: params.bvid,
    title: meta.title,
    author: meta.author,
    url,
    ...(range ? { timeRange: range.normalized } : {}),
    ...(meta.durationSec > 0 ? { totalDurationSec: meta.durationSec } : {}),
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
    });
    return { imported: true, digest };
  } catch (err) {
    return { imported: false, error: err instanceof Error ? err.message : String(err) };
  }
}
