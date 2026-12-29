import fs from 'node:fs';
import path from 'node:path';
import type {
  FeishuStatus,
  InboxPreviewItem,
  LearningDomain,
  TeachingBoard,
  TeachingBoardSnapshot,
  TimeCapsule,
} from '../types.ts';
import { getFeishuBridgeRuntimeState } from '../feishu-bridge.ts';
import { genId, sortTricksByPriority } from './helpers.ts';

export const MAX_BOARD_NOTES = 6;
export const MAX_BOARD_VISUALS = 12;
export const MAX_BOARD_HISTORY = 30;
export const BOARD_STALE_MS = 30 * 60 * 1000;
export const WATCH_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_DATA_URL_CACHE = 48;
export const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const LEGACY_DATA_SEGMENTS = ['/plugin_data/learn-compass/', '/plugin_data/paideia/'];

const imageDataUrlCache = new Map<string, string>();

export function clearImageDataUrlCache(): void {
  imageDataUrlCache.clear();
}

export function readImageAsDataUrl(filePath?: string): string | undefined {
  if (!filePath || typeof filePath !== 'string') return undefined;
  try {
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_BY_EXT[ext];
    if (!mime) return undefined;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0 || st.size > MAX_INLINE_IMAGE_BYTES) return undefined;
    const cacheKey = `${path.resolve(filePath)}\0${st.size}\0${st.mtimeMs}`;
    const cached = imageDataUrlCache.get(cacheKey);
    if (cached !== undefined) {
      imageDataUrlCache.delete(cacheKey);
      imageDataUrlCache.set(cacheKey, cached);
      return cached;
    }
    const buf = fs.readFileSync(filePath);
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    if (imageDataUrlCache.size >= MAX_IMAGE_DATA_URL_CACHE) {
      const oldestKey = imageDataUrlCache.keys().next().value;
      if (oldestKey !== undefined) {
        imageDataUrlCache.delete(oldestKey);
      }
    }
    imageDataUrlCache.set(cacheKey, dataUrl);
    return dataUrl;
  } catch {
    return undefined;
  }
}

export function resolveLegacyInboxPath(dataDir: string, rawPath?: string): string | undefined {
  if (!rawPath || typeof rawPath !== 'string') return undefined;
  if (fs.existsSync(rawPath)) return rawPath;
  for (const legacy of LEGACY_DATA_SEGMENTS) {
    if (rawPath.includes(legacy)) {
      const tailPath = rawPath.split(legacy)[1];
      if (!tailPath) continue;
      const candidate = path.join(dataDir, tailPath);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return rawPath;
}

export function loadFeishuStatus(dataDir: string): FeishuStatus {
  const configPath = path.join(dataDir, 'feishu.json');
  let configured = false;
  let configEnabled = false;
  let configError: string | null = null;

  const envId = process.env.FEISHU_APP_ID?.trim();
  const envSecret = process.env.FEISHU_APP_SECRET?.trim();
  if (envId && envSecret) {
    configured = true;
    configEnabled = true;
  } else if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        appId?: string;
        appSecret?: string;
        enabled?: boolean;
      };
      configured = Boolean(raw.appId && raw.appSecret);
      configEnabled = configured && raw.enabled !== false;
    } catch (err) {
      configured = false;
      configEnabled = false;
      configError = err instanceof Error ? err.message : String(err);
    }
  }

  const runtime = getFeishuBridgeRuntimeState();
  const runtimeApplies = runtime.dataDir === null || runtime.dataDir === path.resolve(dataDir);
  const started = runtimeApplies ? runtime.started : false;
  const lastError = (runtimeApplies ? runtime.lastError : null) ?? configError;
  const enabled = configured && configEnabled && started && !lastError;

  const jsonlPath = path.join(dataDir, 'inbox', 'items.jsonl');
  if (!fs.existsSync(jsonlPath)) {
    return { configured, enabled, started, lastError, itemCount: 0, recentItems: [] };
  }

  try {
    const lines = fs
      .readFileSync(jsonlPath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const tail = lines.slice(-4).reverse();
    const recentItems: InboxPreviewItem[] = [];
    for (const line of tail) {
      try {
        const parsed = JSON.parse(line) as {
          id?: string;
          createdAt?: string;
          kind?: string;
          text?: string;
          filePath?: string;
        };
        const isImage = parsed.kind === 'image' && Boolean(parsed.filePath);
        const resolvedPath = isImage ? resolveLegacyInboxPath(dataDir, parsed.filePath) : parsed.filePath;
        const imageDataUrl = isImage ? readImageAsDataUrl(resolvedPath) : undefined;
        recentItems.push({
          id: parsed.id ?? genId('inbox'),
          receivedAt: parsed.createdAt ?? new Date().toISOString(),
          type: isImage ? 'image' : 'text',
          ...(parsed.text ? { text: parsed.text } : {}),
          ...(resolvedPath ? { imagePath: resolvedPath } : {}),
          ...(imageDataUrl ? { imageDataUrl } : {}),
        });
      } catch {
        // skip malformed line
      }
    }
    return { configured, enabled, started, lastError, itemCount: lines.length, recentItems };
  } catch {
    return { configured, enabled, started, lastError, itemCount: 0, recentItems: [] };
  }
}

export function buildTimeCapsules(
  domain: LearningDomain | null,
  latestScore: number | null
): TimeCapsule[] {
  if (!domain) {
    return [
      { duration: '5m', label: '5 分钟破冰', task: '告诉 AI 你想学什么，完成 30 秒建档' },
      { duration: '20m', label: '20 分钟起步', task: '拆解核心第一性原理 + 跑通第 1 个直觉节点' },
      { duration: '45m+', label: '45 分钟深学', task: '建立完整路线图 + 完成 2 个概念节点与即时测验' },
    ];
  }
  const activeNode =
    domain.nodes.find((n) => n.status === 'learning') ??
    domain.nodes.find((n) => n.status === 'needs-review') ??
    domain.nodes.find((n) => n.status === 'todo') ??
    domain.nodes[0];
  const mistake = domain.mistakes.find((m) => !m.resolved);
  const lowEnergy = latestScore !== null && latestScore <= 4;

  const savedTricks = sortTricksByPriority(
    (Array.isArray(domain.tricks) ? domain.tricks : []).filter((t) => t.status !== 'draft')
  );
  const topTricks = savedTricks.slice(0, 3);
  const trickTask =
    topTricks.length > 0
      ? `5 分钟快刷 ${topTricks.length} 张口诀卡：${topTricks.map((t) => `「${t.title}」`).join('、')}`
      : null;

  return [
    {
      duration: '5m',
      label: '5 分钟微胶囊',
      task:
        trickTask ??
        (mistake
          ? `回顾 1 条错题：${mistake.questionSnapshot.slice(0, 28)}`
          : activeNode
            ? `用 3 句话费曼复述「${activeNode.title}」`
            : '浏览破壁卡里 1 条术语人话'),
      nodeId: topTricks[0]?.nodeId ?? mistake?.nodeId ?? activeNode?.id,
    },
    {
      duration: '20m',
      label: '20 分钟专注块',
      task: lowEnergy
        ? `低负荷温习「${activeNode?.title ?? domain.name}」并记录断点`
        : activeNode
          ? `推进「${activeNode.title}」核心步骤 + 1 道即时自检`
          : `完成 ${domain.name} 1 个薄弱节点`,
      nodeId: activeNode?.id,
    },
    {
      duration: '45m+',
      label: '45 分钟深度块',
      task: lowEnergy
        ? '建议拆成 2 个 15 分钟块，中间离线休息 5 分钟'
        : activeNode
          ? `打穿「${activeNode.title}」并做变式迁移 + 复盘落库`
          : `系统推进 ${domain.name} 2 个连续节点 + 测验验收`,
      nodeId: activeNode?.id,
    },
  ];
}

export function stripBoardDataUrls(board?: TeachingBoard): TeachingBoard | undefined {
  if (!board) return undefined;
  return {
    ...board,
    visuals: board.visuals.map(({ imageDataUrl: _ignored, ...rest }) => rest),
  };
}

export function isBoardNonEmpty(board?: TeachingBoard): boolean {
  if (!board) return false;
  return Boolean(
    (board.notes?.length ?? 0) > 0 ||
      Boolean(board.activeProblem) ||
      (board.visuals?.length ?? 0) > 0
  );
}

export function deriveBoardSnapshotTitle(board: TeachingBoard): string {
  const goal = board.mainlineGoal?.trim();
  if (goal) return goal;
  const noteTitle = board.notes?.[0]?.title?.trim();
  if (noteTitle) return noteTitle;
  const problemTitle = board.activeProblem?.title?.trim();
  if (problemTitle) return problemTitle;
  const firstContent = board.notes?.[0]?.content?.replace(/\s+/g, ' ').trim();
  if (firstContent) return firstContent.slice(0, 28);
  return '随堂板书';
}

export function archiveBoardIntoHistory(
  domain: LearningDomain,
  nowIso: string,
  titleOverride?: string
): TeachingBoardSnapshot | null {
  const board = domain.teachingBoard;
  if (!board || !isBoardNonEmpty(board)) return null;
  const snapshot: TeachingBoardSnapshot = {
    id: genId('bhist'),
    title: titleOverride?.trim() || deriveBoardSnapshotTitle(board),
    savedAt: nowIso,
    ...(board.mainlineGoal ? { mainlineGoal: board.mainlineGoal } : {}),
    notes: Array.isArray(board.notes) ? structuredClone(board.notes) : [],
    ...(board.activeProblem ? { activeProblem: structuredClone(board.activeProblem) } : {}),
    visuals: (board.visuals ?? []).map(({ imageDataUrl: _ignored, ...rest }) => ({ ...rest })),
  };
  const prev = Array.isArray(domain.boardHistory) ? domain.boardHistory : [];
  domain.boardHistory = [snapshot, ...prev].slice(0, MAX_BOARD_HISTORY);
  return snapshot;
}
