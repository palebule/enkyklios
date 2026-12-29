import crypto from 'node:crypto';
import type {
  AppStore,
  BoardVideoRef,
  ConceptMap,
  ConceptRelation,
  CoreConcept,
  NodeTier,
  RoadmapNode,
  TrickCard,
  TrickKind,
} from '../types.ts';

const TRICK_KINDS = new Set<TrickKind>(['mnemonic', 'analogy', 'shortcut', 'pitfall']);

export function genId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

export function todayKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidStore(value: unknown): value is AppStore {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.schemaVersion === 1 &&
    Array.isArray(v.domains) &&
    Array.isArray(v.attentionSamples) &&
    typeof v.profile === 'object' &&
    v.profile !== null
  );
}

export function normalizeMcqChoice(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^([A-Za-z])[\.\、\)\s:：]?/);
  if (match) return match[1].toUpperCase();
  return trimmed.toUpperCase();
}

export function normalizeTrickKind(kind?: unknown): TrickKind {
  return typeof kind === 'string' && TRICK_KINDS.has(kind as TrickKind)
    ? (kind as TrickKind)
    : 'mnemonic';
}

export function normalizeVideoRef(raw: unknown): BoardVideoRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const bvidMatch = String(obj.bvid ?? '').match(/BV[0-9A-Za-z]{10}/);
  if (!bvidMatch) return undefined;
  const startRaw = Number(obj.startSec);
  if (!Number.isFinite(startRaw) || startRaw < 0) return undefined;
  const startSec = Math.floor(startRaw);
  const pageRaw = Number(obj.page);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : undefined;
  const endRaw = Number(obj.endSec);
  const endSec =
    Number.isFinite(endRaw) && Math.floor(endRaw) > startSec ? Math.floor(endRaw) : undefined;
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;
  const author =
    typeof obj.author === 'string' && obj.author.trim() ? obj.author.trim() : undefined;
  return {
    bvid: bvidMatch[0],
    ...(page !== undefined ? { page } : {}),
    startSec,
    ...(endSec !== undefined ? { endSec } : {}),
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
  };
}

export function trickDedupKey(title: string, oneLiner: string): string {
  return `${title.trim().toLowerCase()}\u0000${oneLiner.trim().toLowerCase()}`;
}

export function formatTrickNoteContent(trick: TrickCard): string {
  const parts = [trick.oneLiner.trim()];
  if (trick.boundary?.trim()) {
    parts.push(`边界：${trick.boundary.trim()}`);
  }
  if (trick.source?.trim()) {
    parts.push(`来源：${trick.source.trim()}`);
  }
  return parts.join('\n');
}

export function sortTricksByPriority(tricks: TrickCard[]): TrickCard[] {
  return [...tricks].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    const savedDiff = (b.status !== 'draft' ? 1 : 0) - (a.status !== 'draft' ? 1 : 0);
    if (savedDiff !== 0) return savedDiff;
    return (b.updatedAt || '').localeCompare(a.updatedAt || '');
  });
}

export function normalizeNodeTier(raw?: unknown): NodeTier | undefined {
  return raw === 'core' || raw === 'derived' ? raw : undefined;
}

export function normalizeConceptMap(raw: unknown, nowIso: string): ConceptMap | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const oneLiner = typeof obj.oneLiner === 'string' ? obj.oneLiner.trim() : '';
  const rawConcepts = Array.isArray(obj.coreConcepts) ? obj.coreConcepts : [];
  const seenIds = new Set<string>();
  const coreConcepts: CoreConcept[] = [];

  for (let i = 0; i < rawConcepts.length; i += 1) {
    const item = rawConcepts[i];
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    if (!name) continue;
    const id =
      typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `c${i + 1}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const summary = typeof c.summary === 'string' ? c.summary.trim() : '';
    const relations: ConceptRelation[] = [];
    if (Array.isArray(c.relations)) {
      for (const rel of c.relations) {
        if (!rel || typeof rel !== 'object') continue;
        const r = rel as Record<string, unknown>;
        const to = typeof r.to === 'string' ? r.to.trim() : '';
        const label = typeof r.label === 'string' ? r.label.trim() : '';
        if (!to || !label) continue;
        relations.push({ to, label });
      }
    }
    coreConcepts.push({
      id,
      name,
      summary,
      ...(relations.length > 0 ? { relations } : {}),
    });
  }

  if (!oneLiner && coreConcepts.length === 0) return undefined;
  return {
    oneLiner,
    coreConcepts,
    updatedAt: nowIso,
  };
}

export function normalizeNodeTitle(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\s\-_—·.,，。:：;；/()（）\[\]【】]+/g, '');
}

export function stripChapterPrefix(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^(?:第[0-9一二三四五六七八九十百]+[章节课讲部分]|ch(?:apter)?\s*\d+|p\d+|\d+(?:\.\d+)*)\s*[-_:：.、]?\s*/i, '');
}

export function charBigramDice(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const prev = counts.get(bg) ?? 0;
    if (prev > 0) {
      overlap += 1;
      counts.set(bg, prev - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export function findFuzzyNodeByTitle(nodes: RoadmapNode[], rawTitle?: string): RoadmapNode | null {
  const title = String(rawTitle ?? '').trim();
  if (!title || nodes.length === 0) return null;
  const targetNorm = normalizeNodeTitle(title);
  const targetStripped = normalizeNodeTitle(stripChapterPrefix(title));
  if (!targetNorm) return null;

  let best: RoadmapNode | null = null;
  let bestScore = 0;

  for (const node of nodes) {
    const candNorm = normalizeNodeTitle(node.title);
    const candStripped = normalizeNodeTitle(stripChapterPrefix(node.title));
    if (!candNorm) continue;

    let score = 0;
    if (candNorm === targetNorm) {
      score = 100;
    } else if (targetStripped && candStripped && targetStripped === candStripped) {
      score = 95;
    } else {
      const pairA = targetStripped.length >= 2 ? targetStripped : targetNorm;
      const pairB = candStripped.length >= 2 ? candStripped : candNorm;
      const shorter = Math.min(pairA.length, pairB.length);
      const longer = Math.max(pairA.length, pairB.length);
      if (shorter >= 2 && (pairA.includes(pairB) || pairB.includes(pairA))) {
        score = 80 + (shorter / Math.max(longer, 1)) * 10;
      } else if (shorter >= 2) {
        const dice = charBigramDice(pairA, pairB);
        if (dice >= 0.5) {
          score = dice * 75;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = node;
    }
  }

  return bestScore >= 40 ? best : null;
}
