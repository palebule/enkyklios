import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_BOARD_HISTORY = 30;
const MAX_DRAFT_TRICKS = 10;
const MAX_AUTO_NOTES = 4;
const MAX_NOTE_CONTENT_LEN = 420;
const MAX_TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const READ_ONLY_TOOL_NAMES = new Set([
  'read_file',
  'view_file',
  'list_dir',
  'grep_search',
  'find_by_name',
  'read_slices',
  'quick_outline',
  'batch_search',
]);
const BRAIN_IMAGE_PATH_RE =
  /(?:~|\/[^\s"'`<>(),;\\]*?)?\/brain\/[^/\s"'`<>()\\]+\/[^\s"'`<>(),;\\]+?\.(?:png|jpe?g|webp)(?=$|[\s"'`<>(),;\\])/gi;
const BRAIN_DIR_RE = /^(.*\/brain\/[^/]+)(?:\/|$)/i;
const MATPLOTLIB_HINT_RE = /matplotlib|savefig|\bplt\./i;

const NOISY_TRICK_EXACT_TITLES = new Set([
  '本题思考提示',
  '思考提示',
  '解题提示',
  '本题提示',
  '思路提示',
  '小提示',
  '提示',
  '温馨提示',
  '一句话口诀',
  '秒杀口诀',
  '口诀',
  '速记口诀',
  '记忆口诀',
  '核心口诀',
  '万能口诀',
  '顺口溜',
  '顺便记住',
  '顺便一提',
  '顺带记住',
  '注意事项',
  '注意点',
  '补充说明',
]);

const NOISY_TRICK_PREFIX_RE = /^(?:顺[便带](?:记住|一提|记一下)|本题思考提示|思考提示|温馨提示)/;
const TRICK_META_LINE_RE = /^\s*(?:适用边界|边界|出处|来源)\s*[：:]/;
const TRICK_META_INLINE_RE = /(?:[。；;，,\s]|^)(?:适用边界|边界|出处|来源)\s*[：:][^。\n]*$/g;
const SNAPSHOT_STALE_MS = 60 * 60 * 1000;

function trickKey(title, oneLiner) {
  return `${String(title ?? '').trim().toLowerCase()}\u0000${String(oneLiner ?? '').trim().toLowerCase()}`;
}

function normalizeTrickText(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function stripTrickMetaLines(raw) {
  if (typeof raw !== 'string') return '';
  const lines = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !TRICK_META_LINE_RE.test(line));
  if (lines.length === 0) return '';
  let core = lines.join('\n').trim();
  let prev;
  do {
    prev = core;
    core = core.replace(TRICK_META_INLINE_RE, '').trim();
  } while (core !== prev && core.length > 0);
  return core;
}

function isNoisyTrickTitle(rawTitle) {
  const cleaned = String(rawTitle ?? '')
    .trim()
    .replace(/[。！!？?….~～：:、，,\s]+$/g, '');
  if (!cleaned) return true;
  if (NOISY_TRICK_EXACT_TITLES.has(cleaned)) return true;
  if (NOISY_TRICK_PREFIX_RE.test(cleaned)) return true;
  return false;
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
  const seenNormTitles = new Set(
    existing
      .map((t) => normalizeTrickText(t?.title))
      .filter((k) => k.length >= 2)
  );
  const seenCoreBodies = new Set(
    existing
      .map((t) => normalizeTrickText(stripTrickMetaLines(t?.oneLiner)))
      .filter((k) => k.length >= 4)
  );
  let changed = false;

  for (const n of trickNotes) {
    const oneLiner = n.content.trim();
    const coreText = stripTrickMetaLines(oneLiner);
    const coreNorm = normalizeTrickText(coreText);
    if (coreNorm.length < 4) continue;

    const rawTitle = typeof n.title === 'string' ? n.title.trim() : '';
    if (rawTitle && isNoisyTrickTitle(rawTitle)) continue;

    const title = rawTitle || coreText.slice(0, 24);
    if (isNoisyTrickTitle(title)) continue;

    const titleNorm = normalizeTrickText(title);
    const pairKey = trickKey(title, oneLiner);
    const oneLinerKey = oneLiner.toLowerCase();
    if (
      seenPairs.has(pairKey) ||
      seenOneLiners.has(oneLinerKey) ||
      (titleNorm.length >= 2 && seenNormTitles.has(titleNorm)) ||
      seenCoreBodies.has(coreNorm)
    ) {
      continue;
    }
    seenPairs.add(pairKey);
    seenOneLiners.add(oneLinerKey);
    if (titleNorm.length >= 2) seenNormTitles.add(titleNorm);
    seenCoreBodies.add(coreNorm);
    const trimmedBvid =
      typeof n.videoRef?.bvid === 'string' ? n.videoRef.bvid.trim() : '';
    const validVideoRef =
      n.videoRef &&
      typeof n.videoRef === 'object' &&
      /^BV[0-9A-Za-z]{10}$/.test(trimmedBvid) &&
      typeof n.videoRef.startSec === 'number' &&
      Number.isFinite(n.videoRef.startSec) &&
      n.videoRef.startSec >= 0
        ? { ...n.videoRef, bvid: trimmedBvid }
        : undefined;
    existing.push({
      id: `trick-${crypto.randomBytes(4).toString('hex')}`,
      ...(typeof board.mainlineNodeId === 'string' && board.mainlineNodeId.trim()
        ? { nodeId: board.mainlineNodeId.trim() }
        : {}),
      kind: 'mnemonic',
      title,
      oneLiner,
      source: '黑板自动暂存',
      ...(validVideoRef ? { videoRef: validVideoRef } : {}),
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

function refreshResumeSnapshotIfStale(store, domain, nowIso) {
  const board = domain?.teachingBoard;
  if (!board || typeof board !== 'object') return false;

  const goal = typeof board.mainlineGoal === 'string' ? board.mainlineGoal.trim() : '';
  const problem = board.activeProblem && typeof board.activeProblem === 'object' ? board.activeProblem : null;
  const probTitle = typeof problem?.title === 'string' ? problem.title.trim() : '';
  const probStem = typeof problem?.stem === 'string' ? problem.stem.trim() : '';
  const probStep = typeof problem?.currentStep === 'string' ? problem.currentStep.trim() : '';
  const hasValidProblem = Boolean(probTitle || probStem);

  if (!goal && !hasValidProblem) {
    return false;
  }

  const existing = store.resumeSnapshot && typeof store.resumeSnapshot === 'object'
    ? store.resumeSnapshot
    : null;
  const nowMs = Date.parse(nowIso) || Date.now();
  const boardUpdatedMs = Date.parse(String(board.updatedAt ?? '')) || 0;
  const savedMs = existing ? Date.parse(String(existing.savedAt ?? '')) || 0 : 0;
  const existingEmpty =
    !existing ||
    !String(existing.stuckAt ?? '').trim() ||
    !String(existing.nextStep ?? '').trim();
  const wrongDomain = Boolean(existing && existing.domainId !== domain.id);
  const boardNewer = Boolean(existing && boardUpdatedMs > 0 && boardUpdatedMs > savedMs);
  const tooOld = Boolean(existing && savedMs > 0 && nowMs - savedMs > SNAPSHOT_STALE_MS);

  if (existing && !existingEmpty && !wrongDomain && !boardNewer && !tooOld) {
    return false;
  }

  const stuckAt = hasValidProblem
    ? probTitle && probStem
      ? `正在处理「${probTitle}」：${probStem.replace(/\s+/g, ' ').slice(0, 72)}`
      : `正在处理：${(probTitle || probStem).replace(/\s+/g, ' ').slice(0, 72)}`
    : `当前主线：${goal.replace(/\s+/g, ' ').slice(0, 72)}`;

  const nextStep = probStep
    ? probStep.replace(/\s+/g, ' ').slice(0, 88)
    : hasValidProblem
      ? `继续推进「${probTitle || goal || domain.name}」并完成自检落库`
      : `继续围绕「${goal}」推进下一步并做 1 题验证`;

  if (!stuckAt.trim() || !nextStep.trim()) {
    return false;
  }

  const activeNode = Array.isArray(domain.nodes)
    ? domain.nodes.find((n) => n.status === 'learning') ??
      domain.nodes.find((n) => n.status === 'needs-review') ??
      domain.nodes[0] ??
      null
    : null;
  const nodeId =
    (typeof board.mainlineNodeId === 'string' && board.mainlineNodeId.trim()) ||
    activeNode?.id ||
    undefined;

  store.resumeSnapshot = {
    domainId: domain.id,
    ...(nodeId ? { nodeId } : {}),
    stuckAt,
    nextStep,
    savedAt: nowIso,
  };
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

function archiveBoardIfChanged(domain, nowIso) {
  const board = domain.teachingBoard;
  if (!isBoardNonEmpty(board)) return false;
  const history = Array.isArray(domain.boardHistory) ? domain.boardHistory : [];
  const currentFp = boardFingerprint(board);
  const latestFp = history[0] ? boardFingerprint(history[0]) : '';
  if (currentFp === latestFp) return false;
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
  return true;
}

function buildAtomicTempPath(targetPath) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const nonce = crypto.randomBytes(4).toString('hex');
  return path.join(dir, `.${base}.tmp.${process.pid}.${Date.now()}.${nonce}`);
}

function writeAtomic(targetPath, data) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = buildAtomicTempPath(targetPath);
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, data, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      // Virtual or tmp filesystems may not support fsync
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore secondary close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore secondary unlink error
    }
    throw err;
  }
}

function parseJsonSafely(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function unquoteArg(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function isOpenEnkykliosName(name) {
  if (typeof name !== 'string') return false;
  const cleaned = unquoteArg(name).trim();
  return cleaned === 'open_enkyklios' || /(^|[:_/.-])open_enkyklios$/.test(cleaned);
}

function isToolCallOpenEnkyklios(tc) {
  if (typeof tc === 'string') return isOpenEnkykliosName(tc);
  if (!tc || typeof tc !== 'object') return false;
  const rawName = tc.name ?? tc.toolName ?? tc.tool;
  if (isOpenEnkykliosName(rawName)) return true;
  if (rawName === 'call_mcp_tool') {
    const args = tc.args ?? tc.arguments ?? {};
    if (args && typeof args === 'object') {
      const toolName = args.ToolName ?? args.toolName ?? args.name;
      if (isOpenEnkykliosName(toolName)) return true;
    }
  }
  return false;
}

function readTailLines(filePath, maxBytes = MAX_TRANSCRIPT_TAIL_BYTES) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) return [];
  const start = Math.max(0, stat.size - maxBytes);
  const length = stat.size - start;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    let text = buf.toString('utf8');
    if (start > 0) {
      const firstNl = text.indexOf('\n');
      if (firstNl !== -1) text = text.slice(firstNl + 1);
    }
    return text.split('\n').map((l) => l.trim()).filter(Boolean);
  } finally {
    fs.closeSync(fd);
  }
}

function findFullEntryContent(transcriptPath, stepIndex) {
  try {
    const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    if (!fs.existsSync(fullPath)) return null;
    const lines = readTailLines(fullPath, MAX_TRANSCRIPT_TAIL_BYTES * 2);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const entry = parseJsonSafely(lines[i]);
      if (entry && entry.step_index === stepIndex && typeof entry.content === 'string') {
        return entry.content;
      }
    }
  } catch {
    // fail-open to truncated content
  }
  return null;
}

function isUserBoundary(entry) {
  return (
    entry.type === 'USER_INPUT' ||
    entry.role === 'user' ||
    entry.source === 'USER_EXPLICIT'
  );
}

function extractEntryAssistantText(entry, transcriptPath) {
  const isModelEntry =
    entry.role === 'assistant' ||
    (entry.source === 'MODEL' &&
      (!entry.type ||
        entry.type === 'PLANNER_RESPONSE' ||
        entry.type === 'ASSISTANT_MESSAGE' ||
        entry.type === 'RESPONSE'));
  if (!isModelEntry) return '';
  let text = '';
  if (typeof entry.content === 'string') text = entry.content;
  else if (typeof entry.text === 'string') text = entry.text;
  else if (typeof entry.response === 'string') text = entry.response;
  if (!text.trim()) return '';
  const truncated = Array.isArray(entry.truncated_fields)
    ? entry.truncated_fields.includes('content')
    : false;
  if (truncated && transcriptPath && typeof entry.step_index === 'number') {
    const full = findFullEntryContent(transcriptPath, entry.step_index);
    if (full && full.trim()) text = full;
  }
  return text;
}

function parseEntryTimestampMs(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const key of ['timestamp', 'created_at', 'createdAt', 'time']) {
    const val = entry[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return val < 1e12 ? val * 1000 : val;
    }
    if (typeof val === 'string' && val.trim()) {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function normalizeCandidatePath(rawPath) {
  let cleaned = String(rawPath ?? '').trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('~/')) {
    cleaned = path.join(os.homedir(), cleaned.slice(2));
  }
  if (!path.isAbsolute(cleaned)) return '';
  return path.resolve(cleaned);
}

function isEligibleBrainImagePath(absPath) {
  if (!absPath) return false;
  const posix = absPath.replace(/\\/g, '/');
  if (!/\/brain\/[^/]+\//i.test(posix)) return false;
  if (/\/(?:inbox|\.system_generated|browser_sandbox|visuals)\//i.test(posix)) return false;
  const base = path.basename(absPath);
  if (!base || base.startsWith('.')) return false;
  const lower = base.toLowerCase();
  if (lower.endsWith('.tmp') || lower.endsWith('.part') || lower.endsWith('.crdownload')) {
    return false;
  }
  return IMAGE_EXTS.has(path.extname(lower));
}

function extractBrainImagePathsFromText(text, targetSet) {
  if (typeof text !== 'string' || !text.includes('brain/')) return;
  BRAIN_IMAGE_PATH_RE.lastIndex = 0;
  let match;
  while ((match = BRAIN_IMAGE_PATH_RE.exec(text)) !== null) {
    const absPath = normalizeCandidatePath(match[0]);
    if (isEligibleBrainImagePath(absPath)) {
      targetSet.add(absPath);
    }
  }
}

function isReadOnlyToolName(name) {
  if (typeof name !== 'string') return false;
  const cleaned = unquoteArg(name).trim();
  if (!cleaned) return false;
  const baseName = cleaned.split(/[:/.]/).pop() ?? cleaned;
  if (READ_ONLY_TOOL_NAMES.has(baseName)) return true;
  for (const roName of READ_ONLY_TOOL_NAMES) {
    if (baseName.endsWith(`_${roName}`) || baseName.endsWith(`-${roName}`)) {
      return true;
    }
  }
  return false;
}

function isReadOnlyToolCall(tc) {
  if (typeof tc === 'string') return isReadOnlyToolName(tc);
  if (!tc || typeof tc !== 'object') return false;
  const rawName = unquoteArg(
    String(tc.name ?? tc.tool_name ?? tc.toolName ?? tc.tool ?? tc.function?.name ?? '')
  ).trim();
  if (isReadOnlyToolName(rawName)) return true;
  if (rawName === 'call_mcp_tool') {
    const args = tc.args ?? tc.arguments ?? {};
    if (args && typeof args === 'object') {
      const toolName = args.ToolName ?? args.toolName ?? args.tool_name ?? args.name;
      if (isReadOnlyToolName(String(toolName ?? ''))) return true;
    }
  }
  return false;
}

function fileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function collectExistingVisualHashes(visualsDir) {
  const hashes = new Set();
  if (!fs.existsSync(visualsDir)) return hashes;
  for (const name of fs.readdirSync(visualsDir)) {
    if (!name || name.startsWith('.')) continue;
    const ext = path.extname(name).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) continue;
    const full = path.join(visualsDir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.size > 0) {
        hashes.add(fileSha256(full));
      }
    } catch {
      // skip unreadable file
    }
  }
  return hashes;
}

function copyAtomic(srcPath, destPath) {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = buildAtomicTempPath(destPath);
  let fd = null;
  try {
    const content = fs.readFileSync(srcPath);
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, content);
    try {
      fs.fsyncSync(fd);
    } catch {
      // Virtual or tmp filesystems may not support fsync
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore secondary close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore secondary unlink error
    }
    throw err;
  }
}

function syncTurnBrainImages(dataDir, turnInfo) {
  const candidates = new Set(turnInfo?.brainImageCandidates ?? []);
  const readOnlySet = new Set(turnInfo?.readOnlyBrainImages ?? []);
  const turnStartMs = typeof turnInfo?.turnStartMs === 'number' ? turnInfo.turnStartMs : null;

  if (turnInfo?.sawPlotCommand && turnInfo?.brainDir && fs.existsSync(turnInfo.brainDir)) {
    try {
      for (const name of fs.readdirSync(turnInfo.brainDir)) {
        const absPath = path.resolve(path.join(turnInfo.brainDir, name));
        if (isEligibleBrainImagePath(absPath) && !readOnlySet.has(absPath)) {
          candidates.add(absPath);
        }
      }
    } catch {
      // fail-open
    }
  }

  if (candidates.size === 0) return 0;

  const visualsDir = path.join(dataDir, 'visuals');
  fs.mkdirSync(visualsDir, { recursive: true });
  const existingHashes = collectExistingVisualHashes(visualsDir);
  let copied = 0;

  for (const srcPath of candidates) {
    try {
      if (!fs.existsSync(srcPath)) continue;
      const st = fs.statSync(srcPath);
      if (!st.isFile() || st.size <= 0) continue;
      if (turnStartMs !== null && st.mtimeMs < turnStartMs - 2000) continue;

      const hash = fileSha256(srcPath);
      if (existingHashes.has(hash)) continue;

      const ext = path.extname(srcPath).toLowerCase();
      const base = path
        .basename(srcPath, path.extname(srcPath))
        .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]+/g, '_')
        .slice(0, 60) || 'plot';
      const destPath = path.join(visualsDir, `brain-${hash.slice(0, 8)}-${base}${ext}`);
      if (!fs.existsSync(destPath)) {
        copyAtomic(srcPath, destPath);
        copied += 1;
      }
      existingHashes.add(hash);
    } catch {
      // fail-open per file
    }
  }
  return copied;
}

function inspectTranscript(transcriptPath) {
  const result = {
    assistantText: '',
    openEnkykliosCalled: false,
    brainImageCandidates: [],
    readOnlyBrainImages: [],
    sawPlotCommand: false,
    brainDir: '',
    turnStartMs: null,
  };
  if (!transcriptPath || typeof transcriptPath !== 'string') return result;
  try {
    const normalizedTranscript = path.resolve(transcriptPath).replace(/\\/g, '/');
    const brainMatch = normalizedTranscript.match(BRAIN_DIR_RE);
    if (brainMatch) {
      result.brainDir = brainMatch[1];
    }
    if (!fs.existsSync(transcriptPath)) return result;
    const lines = readTailLines(transcriptPath);
    const entries = [];
    for (const line of lines) {
      const parsed = parseJsonSafely(line);
      if (parsed) entries.push(parsed);
    }
    let startIdx = 0;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (isUserBoundary(entries[i])) {
        startIdx = i + 1;
        result.turnStartMs = parseEntryTimestampMs(entries[i]);
        break;
      }
    }
    const candidateSet = new Set();
    const readOnlySet = new Set();
    const callIdToReadOnly = new Map();
    const pendingToolCalls = [];
    let lastToolWasReadOnly = false;
    for (let i = startIdx; i < entries.length; i += 1) {
      const entry = entries[i];
      const toolCalls = entry.tool_calls ?? entry.toolCalls;
      if (Array.isArray(toolCalls)) {
        for (const tc of toolCalls) {
          if (isToolCallOpenEnkyklios(tc)) {
            result.openEnkykliosCalled = true;
          }
          const rawTc = JSON.stringify(tc);
          const isRo = isReadOnlyToolCall(tc);
          lastToolWasReadOnly = isRo;
          const callId =
            tc && typeof tc === 'object'
              ? String(tc.id ?? tc.call_id ?? tc.tool_call_id ?? '')
              : '';
          if (callId) callIdToReadOnly.set(callId, isRo);
          pendingToolCalls.push({ id: callId, isRo });
          if (isRo) {
            extractBrainImagePathsFromText(rawTc, readOnlySet);
          } else {
            extractBrainImagePathsFromText(rawTc, candidateSet);
            if (MATPLOTLIB_HINT_RE.test(rawTc)) {
              result.sawPlotCommand = true;
            }
          }
        }
      }
      if (
        entry.role === 'tool' ||
        entry.source === 'TOOL' ||
        entry.type === 'TOOL_RESPONSE' ||
        entry.type === 'COMMAND_RESULT'
      ) {
        const respCallId = String(
          entry.tool_call_id ?? entry.call_id ?? entry.callId ?? ''
        );
        const respToolName =
          entry.name ?? entry.tool_name ?? entry.toolName ?? entry.tool ?? '';
        let isRoResponse = false;
        if (respCallId && callIdToReadOnly.has(respCallId)) {
          isRoResponse = callIdToReadOnly.get(respCallId) === true;
          const qIdx = pendingToolCalls.findIndex((p) => p.id === respCallId);
          if (qIdx !== -1) pendingToolCalls.splice(qIdx, 1);
        } else if (respToolName && unquoteArg(String(respToolName)).trim() !== 'call_mcp_tool') {
          isRoResponse = isReadOnlyToolName(String(respToolName));
          if (pendingToolCalls.length > 0) pendingToolCalls.shift();
        } else if (pendingToolCalls.length > 0) {
          isRoResponse = pendingToolCalls.shift().isRo;
        } else {
          isRoResponse = lastToolWasReadOnly;
        }
        const rawOut =
          typeof entry.content === 'string'
            ? entry.content
            : typeof entry.output === 'string'
              ? entry.output
              : JSON.stringify(entry);
        extractBrainImagePathsFromText(rawOut, isRoResponse ? readOnlySet : candidateSet);
      }
      const text = extractEntryAssistantText(entry, transcriptPath);
      if (text) result.assistantText = text;
    }
    result.brainImageCandidates = Array.from(candidateSet);
    result.readOnlyBrainImages = Array.from(readOnlySet).filter((p) => !candidateSet.has(p));
  } catch {
    // fail-open
  }
  return result;
}

function extractTurnInfo(payload) {
  const fromTranscript = inspectTranscript(payload?.transcriptPath);
  const directTextCandidates = [
    payload?.lastAssistantMessage,
    payload?.assistantMessage,
    payload?.assistantReply,
    payload?.response,
    payload?.finalResponse,
    payload?.message,
  ];
  const directText =
    directTextCandidates.find((v) => typeof v === 'string' && v.trim().length > 0) ?? '';

  let directCalled = payload?.calledOpenEnkyklios === true;
  const candidateSet = new Set(fromTranscript.brainImageCandidates);
  const readOnlySet = new Set(fromTranscript.readOnlyBrainImages);
  let sawPlotCommand = fromTranscript.sawPlotCommand;
  const directCalls = payload?.toolCalls ?? payload?.toolsUsed;
  if (Array.isArray(directCalls)) {
    if (!directCalled) {
      directCalled = directCalls.some(isToolCallOpenEnkyklios);
    }
    for (const tc of directCalls) {
      const rawTc = JSON.stringify(tc);
      if (isReadOnlyToolCall(tc)) {
        extractBrainImagePathsFromText(rawTc, readOnlySet);
      } else {
        extractBrainImagePathsFromText(rawTc, candidateSet);
        if (MATPLOTLIB_HINT_RE.test(rawTc)) sawPlotCommand = true;
      }
    }
  }

  return {
    assistantText: directText || fromTranscript.assistantText,
    openEnkykliosCalled: directCalled || fromTranscript.openEnkykliosCalled,
    brainImageCandidates: Array.from(candidateSet),
    readOnlyBrainImages: Array.from(readOnlySet).filter((p) => !candidateSet.has(p)),
    sawPlotCommand,
    brainDir: fromTranscript.brainDir,
    turnStartMs: fromTranscript.turnStartMs,
  };
}

const MATH_SEGMENT_RE = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\$)[^\n$]+?\$)/g;

function cleanBoardText(text) {
  if (typeof text !== 'string') return '';
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let out = '';
  let lastIndex = 0;
  MATH_SEGMENT_RE.lastIndex = 0;
  let match;
  while ((match = MATH_SEGMENT_RE.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      out += normalized
        .slice(lastIndex, match.index)
        .replace(/\\r\\n/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, ' ');
    }
    // Preserve LaTeX commands starting with \n (e.g. \neq, \nabla, \nu, \not).
    out += match[0].replace(/\\r\\n/g, '\n').replace(/\\n(?![a-zA-Z])/g, '\n');
    lastIndex = MATH_SEGMENT_RE.lastIndex;
  }
  if (lastIndex < normalized.length) {
    out += normalized
      .slice(lastIndex)
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, ' ');
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const FILLER_LINE_RE =
  /^(?:好的|好哒|当然|没问题|明白了|收到|太好了|很棒|下面(?:我们|我)?来|接下来(?:我们|我)?(?:来)?|希望(?:这些|以上|这能)?(?:对你有)?帮助|如果(?:你)?还有(?:其他)?问题|随时(?:问我|告诉我)|有疑问(?:可以)?随时|祝你学习顺利|我们下(?:一)?步|📍\s*主线)[，,。!！~～…\s\S]{0,36}$/;

function isFillerLine(line) {
  const plain = line.replace(/^[#>*\-\s]+/, '').replace(/\*\*/g, '').trim();
  if (!plain) return true;
  if (plain.startsWith('📍 主线') || plain.startsWith('📍主线')) return true;
  if (plain.length <= 40 && FILLER_LINE_RE.test(plain)) return true;
  return false;
}

function stripHeadingMarkdown(text) {
  return String(text ?? '')
    .replace(/^[#>*\-\d.、)\s•]+/, '')
    .replace(/\*\*/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[：:]\s*$/, '')
    .trim();
}

function truncateClean(text, maxLen = MAX_NOTE_CONTENT_LEN) {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const slice = trimmed.slice(0, maxLen - 1);
  const lastBreak = Math.max(
    slice.lastIndexOf('\n'),
    slice.lastIndexOf('。'),
    slice.lastIndexOf('；'),
    slice.lastIndexOf(';')
  );
  const cut = lastBreak > maxLen * 0.5 ? slice.slice(0, lastBreak + 1) : slice;
  return `${cut.trim()}…`;
}

const LABEL_START_RE =
  /^(?:[-*•>#\d.、)\s]*)(?:\*\*|【|\[)?(口诀|秒杀|速记|易错点|易错|避坑|坑点|误区|注意事项|注意点|注意|解题步骤|推导步骤|操作步骤|步骤|核心结论|结论|定理)(?:提示|总结|技巧|公式)?(?:\*\*|】|\])?\s*(?:[：:]|\s+[-—])/u;

const TRICK_RE = /口诀|秒杀|速记/;
const STRONG_WARN_RE = /易错|避坑|坑点|误区/;
const GENERIC_WARN_RE = /^(?:[-*•>#\s]*)(?:\*\*|【|\[)?注意(?:事项|点)?(?:\*\*|】|\])?\s*[：:]/;
const STRONG_STEP_RE = /解题步骤|推导步骤|操作步骤/;
const STEP_RE = /步骤/;
const CONCEPT_RE = /核心结论|结论|定理/;
const INLINE_MATH_RE = /\$(?!\$)[^\n$]+?\$|\\\([\s\S]+?\\\)/;
const DISPLAY_MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g;
const CODE_FENCE_RE = /```[\s\S]*?```/g;

function classifyChunk(chunkText) {
  const firstLine = chunkText.split('\n')[0] ?? '';
  const hasInlineMath = INLINE_MATH_RE.test(chunkText);
  const hasNumberedSteps = /(?:^|\n)\s*\d+[.、)]\s+/.test(chunkText) && /(?:^|\n)\s*2[.、)]\s+/.test(chunkText);

  if (TRICK_RE.test(firstLine) || TRICK_RE.test(chunkText.slice(0, 48))) {
    return { kind: 'trick', defaultTitle: '秒杀口诀', highSpecificity: true };
  }
  if (STRONG_WARN_RE.test(firstLine) || STRONG_WARN_RE.test(chunkText.slice(0, 48))) {
    return { kind: 'warning', defaultTitle: '易错避坑', highSpecificity: true };
  }
  if (GENERIC_WARN_RE.test(firstLine)) {
    return { kind: 'warning', defaultTitle: '注意事项', highSpecificity: false };
  }
  if (STRONG_STEP_RE.test(firstLine) || STRONG_STEP_RE.test(chunkText.slice(0, 48))) {
    return { kind: 'step', defaultTitle: '推导步骤', highSpecificity: true };
  }
  if (STEP_RE.test(firstLine) || hasNumberedSteps) {
    return {
      kind: 'step',
      defaultTitle: '解题步骤',
      highSpecificity: hasNumberedSteps || hasInlineMath,
    };
  }
  if (CONCEPT_RE.test(firstLine) || CONCEPT_RE.test(chunkText.slice(0, 48))) {
    return {
      kind: 'concept',
      defaultTitle: '核心结论',
      highSpecificity: hasInlineMath,
    };
  }
  return null;
}

function deriveChunkTitleAndBody(chunkText, defaultTitle) {
  const lines = chunkText.split('\n').map((l) => l.trim()).filter((l) => l && !isFillerLine(l));
  if (lines.length === 0) return null;

  const first = lines[0];
  const labelMatch = first.match(
    /^(?:[-*•>#\d.、)\s]*)(?:\*\*|【|\[)?([^：:\n]{1,20}?)(?:\*\*|】|\])?\s*[：:]\s*(.*)$/
  );
  if (labelMatch) {
    const candidateTitle = stripHeadingMarkdown(labelMatch[1]);
    const restFirst = labelMatch[2].trim();
    const restLines = lines.slice(1);
    const body = [restFirst, ...restLines].filter(Boolean).join('\n').trim();
    if (body) {
      return {
        title: candidateTitle || defaultTitle,
        content: truncateClean(body),
      };
    }
    return null;
  }

  if (/^#{1,4}\s+/.test(first) && lines.length >= 2) {
    const title = stripHeadingMarkdown(first).slice(0, 24) || defaultTitle;
    const body = lines.slice(1).join('\n').trim();
    return body ? { title, content: truncateClean(body) } : null;
  }

  const body = lines.join('\n').trim();
  return body ? { title: defaultTitle, content: truncateClean(body) } : null;
}

function extractTeachingBlocks(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  const cleaned = cleanBoardText(rawText);
  if (!cleaned) return [];

  let codeLen = 0;
  const nonCodeText = cleaned.replace(CODE_FENCE_RE, (m) => {
    codeLen += m.length;
    return '\n\n';
  });
  const totalLen = cleaned.length;
  const hasDisplayMath = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]/.test(nonCodeText);
  if (nonCodeText.trim().length < 20) return [];
  if (totalLen > 0 && codeLen / totalLen > 0.65 && !hasDisplayMath) return [];

  const candidates = [];

  // 1. Extract display math formulas in document order.
  DISPLAY_MATH_RE.lastIndex = 0;
  let match;
  while ((match = DISPLAY_MATH_RE.exec(nonCodeText)) !== null) {
    const tex = (match[1] ?? match[2] ?? '').trim();
    if (!tex) continue;
    const before = nonCodeText.slice(0, match.index);
    const prevLines = before
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !isFillerLine(l));
    let title = '核心公式';
    const prevLine = prevLines[prevLines.length - 1] ?? '';
    const strippedPrev = stripHeadingMarkdown(prevLine);
    if (
      strippedPrev &&
      strippedPrev.length <= 24 &&
      !strippedPrev.includes('$$') &&
      !strippedPrev.includes('\\[')
    ) {
      title = strippedPrev;
    }
    candidates.push({
      order: match.index,
      kind: 'formula',
      title,
      content: truncateClean(`$$${tex}$$`),
      highSpecificity: true,
    });
  }

  // 2. Replace display math with separators and split remaining text into labeled chunks.
  const proseText = nonCodeText.replace(DISPLAY_MATH_RE, '\n\n');
  const rawLines = proseText.split('\n');
  const chunks = [];
  let current = [];
  let currentOffset = 0;
  let chunkStartOffset = 0;

  const flushCurrent = () => {
    const text = current.join('\n').trim();
    if (text) chunks.push({ text, offset: chunkStartOffset });
    current = [];
  };

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushCurrent();
    } else if (/^#{1,4}\s+/.test(trimmed) || LABEL_START_RE.test(trimmed)) {
      flushCurrent();
      chunkStartOffset = currentOffset;
      current.push(trimmed);
    } else if (!isFillerLine(trimmed)) {
      if (current.length === 0) chunkStartOffset = currentOffset;
      current.push(trimmed);
    }
    currentOffset += line.length + 1;
  }
  flushCurrent();

  for (const chunk of chunks) {
    const cls = classifyChunk(chunk.text);
    if (!cls) continue;
    const parsed = deriveChunkTitleAndBody(chunk.text, cls.defaultTitle);
    if (!parsed || !parsed.content) continue;
    // Skip empty/stub formula labels left after removing $$...$$.
    if (parsed.content.length < 3) continue;
    candidates.push({
      order: chunk.offset,
      kind: cls.kind,
      title: parsed.title,
      content: parsed.content,
      highSpecificity: cls.highSpecificity,
    });
  }

  // Deduplicate by kind + normalized content.
  const seen = new Set();
  const deduped = [];
  for (const c of candidates) {
    const key = `${c.kind}\u0000${c.content.replace(/\s+/g, ' ').trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }

  const hasFormula = deduped.some((c) => c.kind === 'formula');
  const hasHighSpecificity = deduped.some((c) => c.highSpecificity);
  if (!hasFormula && !(deduped.length >= 2 && hasHighSpecificity)) {
    return [];
  }

  // Keep up to MAX_AUTO_NOTES with kind diversity (formula, trick, warning, step, concept).
  let selected;
  if (deduped.length <= MAX_AUTO_NOTES) {
    selected = deduped;
  } else {
    selected = [];
    const used = new Set();
    for (const preferredKind of ['formula', 'trick', 'warning', 'step', 'concept']) {
      if (selected.length >= MAX_AUTO_NOTES) break;
      const idx = deduped.findIndex((c, i) => !used.has(i) && c.kind === preferredKind);
      if (idx !== -1) {
        used.add(idx);
        selected.push(deduped[idx]);
      }
    }
    for (let i = 0; i < deduped.length && selected.length < MAX_AUTO_NOTES; i += 1) {
      if (!used.has(i)) {
        used.add(i);
        selected.push(deduped[i]);
      }
    }
  }

  return selected
    .sort((a, b) => a.order - b.order)
    .map(({ kind, title, content }) => ({
      kind,
      title: cleanBoardText(title),
      content: cleanBoardText(content),
    }));
}

function notesMatch(existingNotes, extractedNotes) {
  if (!Array.isArray(existingNotes) || existingNotes.length !== extractedNotes.length) {
    return false;
  }
  return existingNotes.every(
    (n, i) =>
      n &&
      n.kind === extractedNotes[i].kind &&
      (n.title ?? '') === (extractedNotes[i].title ?? '') &&
      (n.content ?? '') === extractedNotes[i].content
  );
}

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  const safeMs = Math.max(1, Math.floor(ms));
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, safeMs);
  } catch {
    const end = Date.now() + safeMs;
    while (Date.now() < end) {
      // fallback wait
    }
  }
}

function withFileLock(lockPath, fn, options = {}) {
  const resolvedLockPath = path.resolve(lockPath);
  const staleMs = options.staleMs ?? 10_000;
  const timeoutMs = options.timeoutMs ?? 1_200;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 40;
  let delay = options.retryDelayMs ?? 8;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const token = `${process.pid}:${Date.now()}:${crypto.randomBytes(6).toString('hex')}`;

  fs.mkdirSync(path.dirname(resolvedLockPath), { recursive: true });

  let acquired = false;
  while (!acquired) {
    let fd = null;
    try {
      fd = fs.openSync(resolvedLockPath, 'wx', 0o600);
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }),
        'utf8'
      );
      fs.closeSync(fd);
      fd = null;
      acquired = true;
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
        try {
          fs.unlinkSync(resolvedLockPath);
        } catch {
          // ignore
        }
      }
      if (!err || err.code !== 'EEXIST') {
        throw err;
      }
      let st;
      try {
        st = fs.statSync(resolvedLockPath);
      } catch {
        continue;
      }
      if (Date.now() - st.mtimeMs > staleMs) {
        try {
          fs.unlinkSync(resolvedLockPath);
        } catch {
          // ignore concurrent unlink
        }
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const timeoutErr = new Error(`Timeout acquiring file lock: ${resolvedLockPath}`);
        timeoutErr.code = 'ELOCKTIMEOUT';
        throw timeoutErr;
      }
      sleepSync(Math.min(delay, remaining));
      delay = Math.min(maxRetryDelayMs, Math.floor(delay * 1.5) + 1);
    }
  }

  try {
    return fn();
  } finally {
    try {
      const rawLock = fs.readFileSync(resolvedLockPath, 'utf8');
      let shouldUnlink = false;
      try {
        const parsed = JSON.parse(rawLock);
        if (parsed && typeof parsed === 'object' && typeof parsed.token === 'string') {
          shouldUnlink = parsed.token === token;
        }
      } catch {
        shouldUnlink = false;
      }
      if (shouldUnlink) {
        fs.unlinkSync(resolvedLockPath);
      }
    } catch {
      // ignore ENOENT or secondary cleanup error
    }
  }
}

try {
  let stdinRaw = '';
  try {
    stdinRaw = fs.readFileSync(0, 'utf8');
  } catch {
    // ignore empty/closed stdin
  }
  const payload = parseJsonSafely(stdinRaw) ?? {};

  const dataDir = resolveDataDir();
  const storePath = path.join(dataDir, 'store.json');
  if (!fs.existsSync(storePath)) {
    allowExit();
  }

  // Lightweight lock-free pre-check and slow read-only image sync outside lock.
  let preStore = null;
  try {
    preStore = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  } catch {
    allowExit();
  }
  if (!isValidStore(preStore) || preStore.domains.length === 0) {
    allowExit();
  }

  const preActiveDomain = preStore.activeDomainId
    ? preStore.domains.find((d) => d.id === preStore.activeDomainId) ?? null
    : null;
  const terminationReason =
    typeof payload.terminationReason === 'string' ? payload.terminationReason : '';
  const skipAutoExtract =
    terminationReason === 'ERROR' || terminationReason === 'USER_CANCELED';

  let turn = null;
  if (preActiveDomain && !skipAutoExtract) {
    turn = extractTurnInfo(payload);
    try {
      syncTurnBrainImages(dataDir, turn);
    } catch {
      // fail-open so visuals directory permission errors never block board sync/archive
    }
  }

  const lockPath = path.join(dataDir, '.store.lock');
  withFileLock(
    lockPath,
    () => {
      if (!fs.existsSync(storePath)) return;
      const raw = fs.readFileSync(storePath, 'utf8');
      const store = JSON.parse(raw);
      if (!isValidStore(store)) return;

      const activeDomain = store.activeDomainId
        ? store.domains.find((d) => d.id === store.activeDomainId) ?? null
        : null;
      const domain = activeDomain ?? store.domains[0] ?? null;
      if (!domain) return;

      const nowIso = new Date().toISOString();
      let boardAutoUpdated = false;
      let historyChanged = false;

      if (activeDomain && !skipAutoExtract && turn) {
        if (!turn.openEnkykliosCalled && turn.assistantText) {
          const extracted = extractTeachingBlocks(turn.assistantText);
          if (extracted.length > 0 && !notesMatch(activeDomain.teachingBoard?.notes, extracted)) {
            if (archiveBoardIfChanged(activeDomain, nowIso)) {
              historyChanged = true;
            }
            const prevBoard = activeDomain.teachingBoard;
            const activeNode = Array.isArray(activeDomain.nodes)
              ? activeDomain.nodes.find((n) => n.status === 'learning') ??
                activeDomain.nodes.find((n) => n.status === 'needs-review') ??
                activeDomain.nodes[0] ??
                null
              : null;
            activeDomain.teachingBoard = {
              ...(prevBoard && typeof prevBoard === 'object' ? prevBoard : {}),
              mainlineGoal:
                (typeof prevBoard?.mainlineGoal === 'string' && prevBoard.mainlineGoal.trim()) ||
                activeNode?.title ||
                extracted[0].title ||
                '随堂板书',
              ...(prevBoard?.mainlineNodeId
                ? { mainlineNodeId: prevBoard.mainlineNodeId }
                : activeNode?.id
                  ? { mainlineNodeId: activeNode.id }
                  : {}),
              notes: extracted.map((item) => ({
                id: `note-${crypto.randomBytes(4).toString('hex')}`,
                title: item.title,
                content: item.content,
                kind: item.kind,
                createdAt: nowIso,
              })),
              visuals: Array.isArray(prevBoard?.visuals) ? prevBoard.visuals : [],
              updatedAt: nowIso,
            };
            activeDomain.updatedAt = nowIso;
            boardAutoUpdated = true;
          }
        }
      }

      const snapshotChanged = refreshResumeSnapshotIfStale(store, domain, nowIso);

      if (
        !isBoardNonEmpty(domain.teachingBoard) &&
        !historyChanged &&
        !boardAutoUpdated &&
        !snapshotChanged
      ) {
        return;
      }

      if (archiveBoardIfChanged(domain, nowIso)) {
        historyChanged = true;
      }

      const tricksChanged = captureDraftTricks(domain, nowIso);
      if (!boardAutoUpdated && !historyChanged && !tricksChanged && !snapshotChanged) {
        return;
      }

      const backupPath = path.join(dataDir, 'store.json.bak');
      writeAtomic(backupPath, raw);
      writeAtomic(storePath, JSON.stringify(store, null, 2));
    },
    { staleMs: 10_000, timeoutMs: 1_200 }
  );
} catch {
  // Always fail-open so Stop hook never breaks the session.
}

allowExit();
