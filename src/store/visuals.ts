import fs from 'node:fs';
import path from 'node:path';
import type { AppStore, BoardNote, BoardVisual, TeachingBoard } from '../types.ts';
import {
  MAX_BOARD_VISUALS,
  WATCH_IMAGE_EXTS,
  archiveBoardIntoHistory,
  isBoardNonEmpty,
  loadFeishuStatus,
  resolveLegacyInboxPath,
} from './board.ts';
import { formatTrickNoteContent, genId, sortTricksByPriority } from './helpers.ts';

type StoreMutator = <T>(fn: (store: AppStore) => T) => T;

export function ingestVisualFileWithMutator(mutate: StoreMutator, filePath: string) {
  let absPath: string;
  try {
    absPath = path.resolve(filePath);
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size <= 0) {
      return { ingested: false, reason: 'invalid-file' as const };
    }
  } catch {
    return { ingested: false, reason: 'missing-file' as const };
  }

  return mutate((store) => {
    const domain =
      store.domains.find((d) => d.id === store.activeDomainId) ?? store.domains[0] ?? null;
    if (!domain) {
      return { ingested: false, reason: 'no-active-domain' as const };
    }
    const nowIso = new Date().toISOString();
    const board: TeachingBoard = domain.teachingBoard
      ? {
          ...domain.teachingBoard,
          notes: Array.isArray(domain.teachingBoard.notes) ? [...domain.teachingBoard.notes] : [],
          visuals: [...domain.teachingBoard.visuals],
        }
      : { notes: [], visuals: [], updatedAt: nowIso };
    const title = path.basename(absPath);
    const visual: BoardVisual = {
      id: genId('vis'),
      title,
      imagePath: absPath,
      createdAt: nowIso,
    };
    const deduped = board.visuals.filter((v) => v.imagePath !== absPath);
    deduped.push(visual);
    board.visuals = deduped.slice(-MAX_BOARD_VISUALS);
    board.updatedAt = nowIso;
    domain.teachingBoard = board;
    domain.updatedAt = nowIso;
    return {
      ingested: true,
      domainId: domain.id,
      imagePath: absPath,
      visualCount: board.visuals.length,
    };
  });
}

export function ingestInboxImageFileWithMutator(
  dataDir: string,
  mutate: StoreMutator,
  filePath: string
) {
  let absPath: string;
  try {
    absPath = path.resolve(filePath);
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size <= 0) {
      return { ingested: false, reason: 'invalid-file' as const };
    }
  } catch {
    return { ingested: false, reason: 'missing-file' as const };
  }

  const nowIso = new Date().toISOString();
  const filename = path.basename(absPath);
  const inboxDir = path.join(dataDir, 'inbox');
  const jsonlPath = path.join(inboxDir, 'items.jsonl');
  let alreadyLogged = false;

  if (fs.existsSync(jsonlPath)) {
    try {
      const lines = fs
        .readFileSync(jsonlPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-50);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as { filePath?: string };
          if (parsed.filePath && path.resolve(parsed.filePath) === absPath) {
            alreadyLogged = true;
            break;
          }
        } catch {
          // skip malformed line
        }
      }
    } catch {
      // ignore read error
    }
  }

  return mutate((store) => {
    const domain =
      store.domains.find((d) => d.id === store.activeDomainId) ?? store.domains[0] ?? null;

    let jsonlAppended = false;
    if (!alreadyLogged) {
      try {
        fs.mkdirSync(inboxDir, { recursive: true });
        const record = {
          id: genId('inbox'),
          source: 'feishu',
          kind: 'image',
          createdAt: nowIso,
          filePath: absPath,
          ...(domain ? { domainId: domain.id } : {}),
        };
        fs.appendFileSync(jsonlPath, `${JSON.stringify(record)}\n`, 'utf8');
        jsonlAppended = true;
      } catch {
        // ignore append error
      }
    }

    let boardUpdated = false;
    let visualCount = 0;
    if (domain) {
      const board: TeachingBoard = domain.teachingBoard
        ? {
            ...domain.teachingBoard,
            notes: Array.isArray(domain.teachingBoard.notes) ? [...domain.teachingBoard.notes] : [],
            visuals: [...domain.teachingBoard.visuals],
          }
        : { notes: [], visuals: [], updatedAt: nowIso };
      const visual: BoardVisual = {
        id: genId('vis'),
        title: `飞书照片 · ${filename}`,
        imagePath: absPath,
        caption: '来自飞书收件箱 · 待讲解',
        createdAt: nowIso,
      };
      const deduped = board.visuals.filter((v) => v.imagePath !== absPath);
      deduped.push(visual);
      board.visuals = deduped.slice(-MAX_BOARD_VISUALS);
      board.updatedAt = nowIso;
      domain.teachingBoard = board;
      domain.updatedAt = nowIso;
      boardUpdated = true;
      visualCount = board.visuals.length;
    }

    return {
      ingested: true,
      jsonlAppended,
      boardUpdated,
      domainId: domain?.id ?? null,
      imagePath: absPath,
      visualCount,
    };
  });
}

function findLatestInboxImagePath(dataDir: string): string | null {
  const status = loadFeishuStatus(dataDir);
  for (const item of status.recentItems) {
    if (item.type === 'image' && item.imagePath && fs.existsSync(item.imagePath)) {
      return path.resolve(item.imagePath);
    }
  }

  const jsonlPath = path.join(dataDir, 'inbox', 'items.jsonl');
  if (fs.existsSync(jsonlPath)) {
    try {
      const lines = fs
        .readFileSync(jsonlPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .reverse();
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as { kind?: string; filePath?: string };
          if (parsed.kind === 'image' && parsed.filePath) {
            const resolved = resolveLegacyInboxPath(dataDir, parsed.filePath);
            if (resolved && fs.existsSync(resolved)) {
              return path.resolve(resolved);
            }
          }
        } catch {
          // skip malformed line
        }
      }
    } catch {
      // ignore read error
    }
  }

  const imgDir = path.join(dataDir, 'inbox', 'images');
  if (fs.existsSync(imgDir)) {
    try {
      const candidates = fs
        .readdirSync(imgDir)
        .filter(
          (name) =>
            !name.startsWith('.') && WATCH_IMAGE_EXTS.has(path.extname(name).toLowerCase())
        )
        .map((name) => {
          const full = path.join(imgDir, name);
          try {
            const st = fs.statSync(full);
            return st.isFile() && st.size > 0
              ? { full: path.resolve(full), mtimeMs: st.mtimeMs }
              : null;
          } catch {
            return null;
          }
        })
        .filter((x): x is { full: string; mtimeMs: number } => Boolean(x))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (candidates.length > 0) return candidates[0].full;
    } catch {
      // ignore readdir error
    }
  }
  return null;
}

export function pullLatestFeishuPhotoWithMutator(
  dataDir: string,
  mutate: StoreMutator,
  domainId?: string
) {
  const imagePath = findLatestInboxImagePath(dataDir);
  if (!imagePath) {
    const status = loadFeishuStatus(dataDir);
    if (!status.configured) {
      return {
        pulled: false as const,
        message:
          '尚未配置飞书长连接（feishu.json 或 FEISHU_APP_ID / FEISHU_APP_SECRET），详见 docs/feishu-setup.md',
      };
    }
    return {
      pulled: false as const,
      message: '收件箱暂无飞书照片（向飞书机器人发送照片后会自动落入收件箱）',
    };
  }
  const filename = path.basename(imagePath);
  return mutate((store) => {
    const domain =
      store.domains.find((d) => d.id === (domainId ?? store.activeDomainId)) ??
      store.domains[0] ??
      null;
    if (!domain) {
      return { pulled: false as const, message: '请先创建或选择一个学习领域' };
    }
    const nowIso = new Date().toISOString();
    const board: TeachingBoard = domain.teachingBoard
      ? {
          ...domain.teachingBoard,
          notes: Array.isArray(domain.teachingBoard.notes) ? [...domain.teachingBoard.notes] : [],
          visuals: [...domain.teachingBoard.visuals],
        }
      : { notes: [], visuals: [], updatedAt: nowIso };
    const visual: BoardVisual = {
      id: genId('vis'),
      title: `飞书照片 · ${filename}`,
      imagePath,
      caption: '来自飞书收件箱 · 待讲解',
      createdAt: nowIso,
    };
    const deduped = board.visuals.filter((v) => v.imagePath !== imagePath);
    deduped.push(visual);
    board.visuals = deduped.slice(-MAX_BOARD_VISUALS);
    board.activeProblem = {
      title: '飞书拍照题目',
      stem: '已从飞书收件箱拉取最新照片，点击下方「让 AI 讲这题」即可开始分步引导。',
      constants: [filename],
      currentStep: '待复述题干与拆解',
      updatedAt: nowIso,
    };
    board.updatedAt = nowIso;
    domain.teachingBoard = board;
    domain.lastInboxAckAt = nowIso;
    domain.updatedAt = nowIso;
    return { pulled: true as const, imagePath, filename, domainId: domain.id };
  });
}

export function syncActiveNodeToBoardInStore(
  store: AppStore,
  domainId?: string,
  nodeId?: string
) {
  const domain =
    store.domains.find((d) => d.id === (domainId ?? store.activeDomainId)) ??
    store.domains[0] ??
    null;
  if (!domain) {
    return { synced: false as const, message: '请先创建或选择一个学习领域' };
  }
  const node =
    (nodeId ? domain.nodes.find((n) => n.id === nodeId) : undefined) ??
    domain.nodes.find((n) => n.status === 'learning') ??
    domain.nodes.find((n) => n.status === 'needs-review') ??
    domain.nodes.find((n) => n.status === 'todo') ??
    domain.nodes[0] ??
    null;
  if (!node) {
    return { synced: false as const, message: '当前领域暂无可同步节点' };
  }

  const nowIso = new Date().toISOString();
  if (isBoardNonEmpty(domain.teachingBoard)) {
    archiveBoardIntoHistory(domain, nowIso);
  }

  const summaryText = node.summary?.trim() || '';
  const notesText = node.notes?.trim() || '';
  const dependsOn = Array.isArray(node.dependsOn) ? node.dependsOn : [];
  const firstPrinciples = Array.isArray(domain.firstPrinciples) ? domain.firstPrinciples : [];
  const phaseLabel = node.phase ?? 1;
  const masteryLabel = node.masteryLevel ?? 0;
  const domainTricks = Array.isArray(domain.tricks) ? domain.tricks : [];
  const matchingTricks = sortTricksByPriority(domainTricks.filter((t) => t.nodeId === node.id));
  const boardNotes: BoardNote[] = [];
  if (matchingTricks[0]) {
    boardNotes.push({
      id: genId('note'),
      title: matchingTricks[0].title,
      content: formatTrickNoteContent(matchingTricks[0]),
      kind: 'trick',
      ...(matchingTricks[0].videoRef ? { videoRef: matchingTricks[0].videoRef } : {}),
      createdAt: nowIso,
    });
  }
  boardNotes.push({
    id: genId('note'),
    title: node.title,
    content:
      summaryText ||
      notesText ||
      `当前阶段第 ${phaseLabel} 步，待展开核心直觉与例题。`,
    kind: 'concept',
    createdAt: nowIso,
  });

  if (summaryText && notesText && notesText !== summaryText) {
    boardNotes.push({
      id: genId('note'),
      title: '学习笔记',
      content: notesText,
      kind: 'step',
      createdAt: nowIso,
    });
  } else if (dependsOn.length > 0) {
    const depTitles = dependsOn
      .map((depId) => domain.nodes.find((n) => n.id === depId)?.title ?? depId)
      .filter(Boolean);
    if (depTitles.length > 0) {
      boardNotes.push({
        id: genId('note'),
        title: '前置依赖',
        content: depTitles.join(' → '),
        kind: 'step',
        createdAt: nowIso,
      });
    }
  } else if (firstPrinciples[0]) {
    const fp = firstPrinciples[0];
    boardNotes.push({
      id: genId('note'),
      title: fp.title,
      content: fp.coreIdea,
      kind: 'formula',
      createdAt: nowIso,
    });
  }

  const prevVisuals = domain.teachingBoard?.visuals ? [...domain.teachingBoard.visuals] : [];
  const prevProblem = domain.teachingBoard?.activeProblem;
  domain.teachingBoard = {
    mainlineGoal: `${node.title}（阶段 ${phaseLabel} · 掌握度 ${masteryLabel}/5）`,
    mainlineNodeId: node.id,
    notes: boardNotes,
    ...(prevProblem ? { activeProblem: prevProblem } : {}),
    visuals: prevVisuals,
    updatedAt: nowIso,
  };
  domain.updatedAt = nowIso;
  return { synced: true as const, domainId: domain.id, nodeId: node.id, nodeTitle: node.title };
}
