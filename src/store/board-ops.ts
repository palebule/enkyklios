import type {
  AppStore,
  BoardNote,
  BoardNoteKind,
  TeachingBoard,
  TeachingBoardSnapshot,
} from '../types.ts';
import { MAX_BOARD_NOTES, archiveBoardIntoHistory, isBoardNonEmpty } from './board.ts';
import { genId } from './helpers.ts';

export interface UpdateBoardNoteArgs {
  action: 'add' | 'update' | 'delete';
  domainId?: string;
  noteId?: string;
  title?: string;
  content?: string;
  kind?: BoardNoteKind;
}

const VALID_BOARD_NOTE_KINDS = new Set<BoardNoteKind>([
  'concept',
  'formula',
  'step',
  'warning',
  'trick',
]);

export function updateBoardNoteInStore(store: AppStore, args: UpdateBoardNoteArgs) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const nowIso = new Date().toISOString();
  const notes: BoardNote[] = Array.isArray(domain.teachingBoard?.notes)
    ? [...domain.teachingBoard.notes]
    : [];
  const board: TeachingBoard = domain.teachingBoard
    ? {
        ...domain.teachingBoard,
        notes,
        visuals: Array.isArray(domain.teachingBoard.visuals)
          ? [...domain.teachingBoard.visuals]
          : [],
      }
    : { notes, visuals: [], updatedAt: nowIso };

  if (args.action === 'add') {
    const content = typeof args.content === 'string' ? args.content.trim() : '';
    if (!content) throw new Error('板书内容不能为空');
    if (notes.length >= MAX_BOARD_NOTES) {
      throw new Error(`单页板书最多保留 ${MAX_BOARD_NOTES} 块，请先归档新页或精简旧块`);
    }
    const kind: BoardNoteKind =
      args.kind && VALID_BOARD_NOTE_KINDS.has(args.kind) ? args.kind : 'concept';
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    const note: BoardNote = {
      id: genId('note'),
      ...(title ? { title } : {}),
      content,
      kind,
      createdAt: nowIso,
    };
    notes.push(note);
    board.notes = notes;
    board.updatedAt = nowIso;
    domain.teachingBoard = board;
    domain.updatedAt = nowIso;
    return {
      action: 'add' as const,
      note: structuredClone(note),
      boardNotesCount: notes.length,
    };
  }

  if (args.action === 'update') {
    const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
    if (!noteId) throw new Error('缺少 noteId');
    const idx = notes.findIndex((n) => n.id === noteId);
    if (idx === -1) throw new Error(`找不到板书条目: ${noteId}`);
    const prev = notes[idx];
    const nextContent = args.content !== undefined ? args.content.trim() : prev.content;
    if (!nextContent) throw new Error('板书内容不能为空');
    const nextKind: BoardNoteKind =
      args.kind && VALID_BOARD_NOTE_KINDS.has(args.kind)
        ? args.kind
        : (prev.kind ?? 'concept');
    const nextTitle = args.title !== undefined ? args.title.trim() : prev.title;
    const updated: BoardNote = {
      id: prev.id,
      ...(nextTitle ? { title: nextTitle } : {}),
      content: nextContent,
      kind: nextKind,
      ...(prev.videoRef ? { videoRef: prev.videoRef } : {}),
      createdAt: prev.createdAt,
    };
    notes[idx] = updated;
    board.notes = notes;
    board.updatedAt = nowIso;
    domain.teachingBoard = board;
    domain.updatedAt = nowIso;
    return {
      action: 'update' as const,
      note: structuredClone(updated),
      boardNotesCount: notes.length,
    };
  }

  if (args.action === 'delete') {
    const noteId = typeof args.noteId === 'string' ? args.noteId.trim() : '';
    if (!noteId) throw new Error('缺少 noteId');
    const before = notes.length;
    const nextNotes = notes.filter((n) => n.id !== noteId);
    const deleted = nextNotes.length !== before;
    board.notes = nextNotes;
    if (deleted) {
      board.updatedAt = nowIso;
      domain.teachingBoard = board;
      domain.updatedAt = nowIso;
    }
    return {
      action: 'delete' as const,
      deleted,
      boardNotesCount: nextNotes.length,
    };
  }

  throw new Error(`不支持的板书操作: ${String(args.action)}`);
}

export function clearBoardInStore(
  store: AppStore,
  target: 'notes' | 'problem' | 'visuals' | 'all' = 'all',
  domainId?: string
) {
  const domain = store.domains.find((d) => d.id === (domainId ?? store.activeDomainId));
  if (!domain) return { cleared: false, archivedSnapshotId: null };
  if (!domain.teachingBoard) return { cleared: true, target, archivedSnapshotId: null };
  const nowIso = new Date().toISOString();
  let archivedSnapshot: TeachingBoardSnapshot | null = null;
  if ((target === 'all' || target === 'notes') && isBoardNonEmpty(domain.teachingBoard)) {
    archivedSnapshot = archiveBoardIntoHistory(domain, nowIso);
  }
  if (target === 'notes' || target === 'all') {
    domain.teachingBoard.notes = [];
  }
  if (target === 'problem' || target === 'all') {
    delete domain.teachingBoard.activeProblem;
  }
  if (target === 'visuals' || target === 'all') {
    domain.teachingBoard.visuals = [];
  }
  domain.teachingBoard.updatedAt = nowIso;
  domain.updatedAt = nowIso;
  return { cleared: true, target, archivedSnapshotId: archivedSnapshot?.id ?? null };
}

export function archiveBoardInStore(
  store: AppStore,
  args?: { domainId?: string; clearAfter?: boolean; title?: string }
) {
  const domain = store.domains.find((d) => d.id === (args?.domainId ?? store.activeDomainId));
  if (!domain) return { archived: false, snapshot: null, historyCount: 0 };
  const nowIso = new Date().toISOString();
  const snapshot = archiveBoardIntoHistory(domain, nowIso, args?.title);
  if (snapshot && args?.clearAfter !== false && domain.teachingBoard) {
    domain.teachingBoard.notes = [];
    delete domain.teachingBoard.activeProblem;
    domain.teachingBoard.visuals = [];
    domain.teachingBoard.updatedAt = nowIso;
    domain.updatedAt = nowIso;
  } else if (snapshot) {
    domain.updatedAt = nowIso;
  }
  return {
    archived: Boolean(snapshot),
    snapshot,
    historyCount: domain.boardHistory?.length ?? 0,
  };
}

export function deleteBoardHistoryInStore(
  store: AppStore,
  args: { snapshotId: string; domainId?: string }
) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain || !Array.isArray(domain.boardHistory)) {
    return { deleted: false, historyCount: 0 };
  }
  const before = domain.boardHistory.length;
  domain.boardHistory = domain.boardHistory.filter((s) => s.id !== args.snapshotId);
  const deleted = domain.boardHistory.length !== before;
  if (deleted) {
    domain.updatedAt = new Date().toISOString();
  }
  return { deleted, historyCount: domain.boardHistory.length };
}
