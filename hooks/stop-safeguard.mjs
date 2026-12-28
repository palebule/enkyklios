import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_BOARD_HISTORY = 30;
const MAX_DRAFT_TRICKS = 10;

function trickKey(title, oneLiner) {
  return `${String(title ?? '').trim().toLowerCase()}\u0000${String(oneLiner ?? '').trim().toLowerCase()}`;
}

function captureDraftTricks(domain, nowIso) {
  const board = domain.teachingBoard;
  const notes = Array.isArray(board?.notes) ? board.notes : [];
  const trickNotes = notes.filter(
    (n) => n && n.kind === 'trick' && typeof n.content === 'string' && n.content.trim()
  );
  if (trickNotes.length === 0) return false;

  const existing = Array.isArray(domain.tricks) ? [...domain.tricks] : [];
  const seenPairs = new Set(existing.map((t) => trickKey(t?.title, t?.oneLiner)));
  const seenOneLiners = new Set(
    existing.map((t) => String(t?.oneLiner ?? '').trim().toLowerCase()).filter(Boolean)
  );
  let changed = false;

  for (const n of trickNotes) {
    const oneLiner = n.content.trim();
    const title = (typeof n.title === 'string' && n.title.trim()) || oneLiner.slice(0, 24);
    const pairKey = trickKey(title, oneLiner);
    const oneLinerKey = oneLiner.toLowerCase();
    if (seenPairs.has(pairKey) || seenOneLiners.has(oneLinerKey)) continue;
    seenPairs.add(pairKey);
    seenOneLiners.add(oneLinerKey);
    existing.push({
      id: `trick-${crypto.randomBytes(4).toString('hex')}`,
      ...(typeof board.mainlineNodeId === 'string' && board.mainlineNodeId.trim()
        ? { nodeId: board.mainlineNodeId.trim() }
        : {}),
      kind: 'mnemonic',
      title,
      oneLiner,
      source: '黑板自动暂存',
      status: 'draft',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    changed = true;
  }

  if (!changed) return false;

  const drafts = existing.filter((t) => t?.status === 'draft');
  if (drafts.length > MAX_DRAFT_TRICKS) {
    const toEvict = new Set(
      drafts
        .sort((a, b) =>
          String(a.createdAt || a.updatedAt || '').localeCompare(
            String(b.createdAt || b.updatedAt || '')
          )
        )
        .slice(0, drafts.length - MAX_DRAFT_TRICKS)
        .map((t) => t.id)
    );
    domain.tricks = existing.filter((t) => !(t?.status === 'draft' && toEvict.has(t.id)));
  } else {
    domain.tricks = existing;
  }
  return true;
}

function allowExit() {
  process.stdout.write('{"decision":"allow"}\n');
  process.exit(0);
}

function resolveDataDir() {
  const envDir =
    process.env.PLUGIN_DATA?.trim() ||
    process.env.ENKYKLIOS_DATA_DIR?.trim() ||
    process.env.LEARN_COMPASS_DATA_DIR?.trim();
  if (envDir) return envDir;
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'enkyklios');
}

function isValidStore(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      value.schemaVersion === 1 &&
      Array.isArray(value.domains) &&
      Array.isArray(value.attentionSamples) &&
      value.profile &&
      typeof value.profile === 'object'
  );
}

function isBoardNonEmpty(board) {
  if (!board || typeof board !== 'object') return false;
  return Boolean(
    (Array.isArray(board.notes) && board.notes.length > 0) ||
      Boolean(board.activeProblem) ||
      (Array.isArray(board.visuals) && board.visuals.length > 0)
  );
}

function boardFingerprint(boardLike) {
  if (!boardLike || typeof boardLike !== 'object') return '';
  const notes = Array.isArray(boardLike.notes)
    ? boardLike.notes.map((n) => ({
        title: n?.title ?? '',
        content: n?.content ?? '',
        kind: n?.kind ?? 'concept',
      }))
    : [];
  const visuals = Array.isArray(boardLike.visuals)
    ? boardLike.visuals.map((v) => ({
        title: v?.title ?? '',
        imagePath: v?.imagePath ?? '',
        caption: v?.caption ?? '',
      }))
    : [];
  const problem = boardLike.activeProblem
    ? {
        title: boardLike.activeProblem.title ?? '',
        stem: boardLike.activeProblem.stem ?? '',
        constants: Array.isArray(boardLike.activeProblem.constants)
          ? boardLike.activeProblem.constants
          : [],
        currentStep: boardLike.activeProblem.currentStep ?? '',
      }
    : null;
  return crypto
    .createHash('sha1')
    .update(
      JSON.stringify({
        mainlineGoal: boardLike.mainlineGoal ?? '',
        notes,
        problem,
        visuals,
      })
    )
    .digest('hex');
}

function deriveTitle(board) {
  if (typeof board.mainlineGoal === 'string' && board.mainlineGoal.trim()) {
    return board.mainlineGoal.trim();
  }
  const noteTitle = board.notes?.[0]?.title?.trim();
  if (noteTitle) return noteTitle;
  const probTitle = board.activeProblem?.title?.trim();
  if (probTitle) return probTitle;
  const firstContent = board.notes?.[0]?.content?.replace(/\s+/g, ' ').trim();
  if (firstContent) return firstContent.slice(0, 28);
  return '随堂板书';
}

function writeAtomic(targetPath, data) {
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 6)}`;
  fs.writeFileSync(tmpPath, data, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

try {
  // Drain stdin quickly (ignore content/errors to stay fail-open & fast).
  try {
    fs.readFileSync(0, 'utf8');
  } catch {
    // ignore empty/closed stdin
  }

  const dataDir = resolveDataDir();
  const storePath = path.join(dataDir, 'store.json');
  if (!fs.existsSync(storePath)) {
    allowExit();
  }

  const raw = fs.readFileSync(storePath, 'utf8');
  const store = JSON.parse(raw);
  if (!isValidStore(store)) {
    allowExit();
  }

  const domain =
    store.domains.find((d) => d.id === store.activeDomainId) ?? store.domains[0] ?? null;
  if (!domain || !isBoardNonEmpty(domain.teachingBoard)) {
    allowExit();
  }

  const nowIso = new Date().toISOString();
  const board = domain.teachingBoard;
  const history = Array.isArray(domain.boardHistory) ? domain.boardHistory : [];
  const currentFp = boardFingerprint(board);
  const latestFp = history[0] ? boardFingerprint(history[0]) : '';
  let historyChanged = false;
  if (currentFp !== latestFp) {
    const snapshot = {
      id: `bhist-${crypto.randomBytes(4).toString('hex')}`,
      title: deriveTitle(board),
      savedAt: nowIso,
      ...(board.mainlineGoal ? { mainlineGoal: board.mainlineGoal } : {}),
      notes: Array.isArray(board.notes) ? structuredClone(board.notes) : [],
      ...(board.activeProblem ? { activeProblem: structuredClone(board.activeProblem) } : {}),
      visuals: (Array.isArray(board.visuals) ? board.visuals : []).map(
        ({ imageDataUrl: _ignored, ...rest }) => ({ ...rest })
      ),
    };
    domain.boardHistory = [snapshot, ...history].slice(0, MAX_BOARD_HISTORY);
    historyChanged = true;
  }

  const tricksChanged = captureDraftTricks(domain, nowIso);
  if (!historyChanged && !tricksChanged) {
    allowExit();
  }

  const backupPath = path.join(dataDir, 'store.json.bak');
  writeAtomic(backupPath, raw);
  writeAtomic(storePath, JSON.stringify(store, null, 2));
} catch {
  // Always fail-open so Stop hook never breaks the session.
}

allowExit();
