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

export type YtDlpFailureKind =
  | 'timeout'
  | 'not-found'
  | 'unavailable'
  | 'network'
  | 'auth'
  | 'unknown';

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

export function parseDurationText(raw: unknown): number {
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

export function clampWindow(
  startSec: number,
  rawEndSec: number | null,
  videoDurationSec?: number
): TimeRangeWindow {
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

export function stripHtmlTags(s: string): string {
  return s.replace(/<[^>]+>/g, '').trim();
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

export function buildCommentsFallback(meta: BiliVideoMeta, reason: string): string {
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

export function resolvePageMeta(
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
