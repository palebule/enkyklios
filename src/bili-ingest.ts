import type { Archetype, BiliDigest, BiliSourceKind } from './types.ts';
import { getBiliCookieHeader } from './bili-auth.ts';
import { getWbiMixinKey, signWbiParams } from './bili-wbi.ts';
import {
  buildCommentsFallback,
  clampWindow,
  classifyYtDlpFailure,
  cropAndDedupeSubtitle,
  extractBvid,
  extractCommentTimeRange,
  formatSeconds,
  formatSubtitleAround,
  matchBestBiliPage,
  parseBiliJsonSubtitle,
  parseDurationText,
  parseSrtOrVtt,
  parseTimeRange,
  parseTimeToSeconds,
  parseTimestampOrSeconds,
  rankBiliCandidates,
  resolvePageMeta,
  scoreBiliCandidate,
  stripHtmlTags,
  type BiliCandidate,
  type BiliPageInfo,
  type BiliSearchItem,
  type BiliVideoMeta,
  type SubtitleCue,
  type TimeRangeWindow,
  type YtDlpFailureKind,
} from './bili/parsing.ts';
import {
  DEFAULT_TEACHER_CONFIG,
  getBiliCachePath,
  loadTeacherList,
  readBiliCache,
  writeBiliCache,
  type BiliTeacherConfig,
} from './bili/cache.ts';
import {
  DEFAULT_BILI_BUDGET_MS,
  MIN_BILI_STEP_BUDGET_MS,
  activeTmpDirs,
  cleanupBiliTempDirs,
  computeStepTimeoutMs,
  createTrackedTmpDir,
  getCommandLookupBin,
  getRemainingBudgetMs,
  probeBiliRuntimeDeps,
  removeTrackedTmpDir,
  resolveDeadlineMs,
  tryFetchSubtitle,
  tryFetchSubtitleCues,
  tryGenerateContactSheet,
  tryWhisperFallback,
  type BiliRuntimeDeps,
  type YtDlpRunResult,
} from './bili/media.ts';

export {
  DEFAULT_BILI_BUDGET_MS,
  DEFAULT_TEACHER_CONFIG,
  MIN_BILI_STEP_BUDGET_MS,
  activeTmpDirs,
  classifyYtDlpFailure,
  cleanupBiliTempDirs,
  cropAndDedupeSubtitle,
  extractBvid,
  extractCommentTimeRange,
  formatSeconds,
  formatSubtitleAround,
  getBiliCachePath,
  getCommandLookupBin,
  loadTeacherList,
  matchBestBiliPage,
  parseBiliJsonSubtitle,
  parseSrtOrVtt,
  parseTimeRange,
  parseTimeToSeconds,
  parseTimestampOrSeconds,
  probeBiliRuntimeDeps,
  rankBiliCandidates,
  readBiliCache,
  scoreBiliCandidate,
  writeBiliCache,
  type BiliCandidate,
  type BiliPageInfo,
  type BiliRuntimeDeps,
  type BiliSearchItem,
  type BiliTeacherConfig,
  type BiliVideoMeta,
  type SubtitleCue,
  type TimeRangeWindow,
  type YtDlpFailureKind,
  type YtDlpRunResult,
};

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
};

const inFlight = new Set<string>();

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
  if (
    process.env.ENKYKLIOS_DISABLE_BILI_PREFETCH === '1' ||
    process.env.ENKYKLIOS_DISABLE_BILI_NETWORK === '1'
  ) {
    return;
  }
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
