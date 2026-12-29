import type {
  AppStore,
  BoardNote,
  BoardVideoRef,
  TeachingBoard,
  TrickCard,
  TrickKind,
  TrickStatus,
} from '../types.ts';
import { MAX_BOARD_NOTES } from './board.ts';
import {
  formatTrickNoteContent,
  genId,
  normalizeTrickKind,
  normalizeVideoRef,
} from './helpers.ts';

export interface SaveTrickArgs {
  domainId?: string;
  id?: string;
  nodeId?: string;
  kind?: TrickKind;
  title?: string;
  oneLiner?: string;
  detail?: string;
  boundary?: string;
  source?: string;
  pinned?: boolean;
  status?: TrickStatus;
  videoRef?: BoardVideoRef;
}

export function saveTrickInStore(store: AppStore, args: SaveTrickArgs) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const nowIso = new Date().toISOString();
  const tricks = Array.isArray(domain.tricks) ? [...domain.tricks] : [];

  if (args.id) {
    const idx = tricks.findIndex((t) => t.id === args.id);
    if (idx !== -1) {
      const prev = tricks[idx];
      const updated: TrickCard = {
        ...prev,
        ...(typeof args.nodeId === 'string'
          ? { nodeId: args.nodeId.trim() || undefined }
          : {}),
        ...(args.kind !== undefined ? { kind: normalizeTrickKind(args.kind) } : {}),
        ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
        ...(typeof args.oneLiner === 'string' && args.oneLiner.trim()
          ? { oneLiner: args.oneLiner.trim() }
          : {}),
        ...(typeof args.detail === 'string'
          ? { detail: args.detail.trim() || undefined }
          : {}),
        ...(typeof args.boundary === 'string'
          ? { boundary: args.boundary.trim() || undefined }
          : {}),
        ...(typeof args.source === 'string'
          ? { source: args.source.trim() || undefined }
          : {}),
        ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
        ...(args.status === 'saved' || args.status === 'draft' ? { status: args.status } : {}),
        ...(args.videoRef !== undefined ? { videoRef: normalizeVideoRef(args.videoRef) } : {}),
        updatedAt: nowIso,
      };
      tricks[idx] = updated;
      domain.tricks = tricks;
      domain.updatedAt = nowIso;
      return { trick: structuredClone(updated), created: false };
    }
  }

  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const oneLiner = typeof args.oneLiner === 'string' ? args.oneLiner.trim() : '';
  if (!title || !oneLiner) {
    throw new Error('新建口诀需要非空的 title 和 oneLiner');
  }
  const videoRef = normalizeVideoRef(args.videoRef);
  const created: TrickCard = {
    id: typeof args.id === 'string' && args.id.trim() ? args.id.trim() : genId('trick'),
    ...(typeof args.nodeId === 'string' && args.nodeId.trim()
      ? { nodeId: args.nodeId.trim() }
      : {}),
    kind: normalizeTrickKind(args.kind),
    title,
    oneLiner,
    ...(typeof args.detail === 'string' && args.detail.trim() ? { detail: args.detail.trim() } : {}),
    ...(typeof args.boundary === 'string' && args.boundary.trim()
      ? { boundary: args.boundary.trim() }
      : {}),
    ...(typeof args.source === 'string' && args.source.trim() ? { source: args.source.trim() } : {}),
    ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
    ...(videoRef ? { videoRef } : {}),
    status: args.status === 'draft' ? 'draft' : 'saved',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  tricks.push(created);
  domain.tricks = tricks;
  domain.updatedAt = nowIso;
  return { trick: structuredClone(created), created: true };
}

export function deleteTrickInStore(store: AppStore, args: { domainId?: string; trickId: string }) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const prev = Array.isArray(domain.tricks) ? domain.tricks : [];
  const next = prev.filter((t) => t.id !== args.trickId);
  const deleted = next.length !== prev.length;
  if (deleted) {
    domain.tricks = next;
    domain.updatedAt = new Date().toISOString();
  }
  return { deleted, totalTricks: next.length };
}

export function pinTrickToBoardInStore(
  store: AppStore,
  args: { domainId?: string; trickId: string }
) {
  const domain = store.domains.find((d) => d.id === (args.domainId ?? store.activeDomainId));
  if (!domain) throw new Error('找不到目标领域');
  const tricks = Array.isArray(domain.tricks) ? domain.tricks : [];
  const trick = tricks.find((t) => t.id === args.trickId);
  if (!trick) throw new Error(`找不到口诀: ${args.trickId}`);

  const nowIso = new Date().toISOString();
  const board: TeachingBoard = domain.teachingBoard
    ? {
        ...domain.teachingBoard,
        notes: Array.isArray(domain.teachingBoard.notes)
          ? [...domain.teachingBoard.notes]
          : [],
        visuals: Array.isArray(domain.teachingBoard.visuals)
          ? [...domain.teachingBoard.visuals]
          : [],
      }
    : { notes: [], visuals: [], updatedAt: nowIso };

  const note: BoardNote = {
    id: genId('note'),
    title: trick.title,
    content: formatTrickNoteContent(trick),
    kind: 'trick',
    ...(trick.videoRef ? { videoRef: trick.videoRef } : {}),
    createdAt: nowIso,
  };
  board.notes = [...(board.notes ?? []), note].slice(-MAX_BOARD_NOTES);
  board.updatedAt = nowIso;
  domain.teachingBoard = board;
  domain.updatedAt = nowIso;
  return { pinned: true, note: structuredClone(note), boardNotesCount: board.notes.length };
}
