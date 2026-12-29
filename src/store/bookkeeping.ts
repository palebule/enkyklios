import type {
  BoardNoteKind,
  BoardProblem,
  BoardVideoRef,
  LearningDomain,
  ProblemMapItem,
  RoadmapNode,
} from '../types.ts';
import { MAX_BOARD_NOTES } from './board.ts';
import { genId, normalizeNodeTitle, normalizeVideoRef } from './helpers.ts';
import { onSolvedOrMastered } from './warmup.ts';

const VALID_BOARD_NOTE_KINDS = new Set<BoardNoteKind>([
  'formula',
  'concept',
  'step',
  'warning',
  'trick',
]);

const MAX_BOARD_NOTE_TITLE_LEN = 80;
const PLAIN_TEXT_MATRIX_RE = /\[\s*\[[^\[\]]+,[^\[\]]+\]\s*,\s*\[[^\[\]]+,[^\[\]]+\]/;

function hasPlainTextMatrixOutsideLatex(text: string): boolean {
  const withoutLatex = text
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]+?\$/g, ' ');
  return PLAIN_TEXT_MATRIX_RE.test(withoutLatex);
}

export interface BoardNoteInput {
  title?: string;
  content: string;
  kind?: BoardNoteKind;
  videoRef?: BoardVideoRef;
}

export interface BoardActiveProblemInput {
  problemId?: string;
  title?: string;
  stem: string;
  constants?: string[];
  currentStep?: string;
  updatedAt?: string;
}

export interface BoardVisualInput {
  id?: string;
  title: string;
  imagePath: string;
  caption?: string;
}

export interface BoardUpdateInput {
  mainlineGoal?: string;
  mainlineNodeId?: string;
  notes?: BoardNoteInput[];
  addNote?: BoardNoteInput;
  clearNotes?: boolean;
  activeProblem?: BoardActiveProblemInput;
  addVisual?: BoardVisualInput;
  clearProblem?: boolean;
  clearVisuals?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tryParseJsonValue(
  raw: unknown,
  maxDepth = 3
): { ok: true; value: unknown } | { ok: false } {
  let current = raw;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (typeof current !== 'string') {
      return { ok: true, value: current };
    }
    const trimmed = current.trim();
    if (!trimmed) return { ok: false };
    try {
      current = JSON.parse(trimmed) as unknown;
    } catch {
      return { ok: false };
    }
  }
  if (typeof current === 'string') {
    return { ok: false };
  }
  return { ok: true, value: current };
}

function sanitizeNoteItem(raw: unknown, warnings: string[], label: string): BoardNoteInput | null {
  const parsed = typeof raw === 'string' ? tryParseJsonValue(raw) : { ok: true as const, value: raw };
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    warnings.push(`boardUpdate.${label} 条目格式无效（需为对象），已跳过。`);
    return null;
  }
  const obj = parsed.value;
  const content = typeof obj.content === 'string' ? obj.content.trim() : '';
  if (!content) {
    warnings.push(`boardUpdate.${label} 缺少有效 content，已跳过。`);
    return null;
  }
  const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
  const title = rawTitle ? rawTitle.slice(0, MAX_BOARD_NOTE_TITLE_LEN) : undefined;
  let kind: BoardNoteKind | undefined;
  if (obj.kind !== undefined && obj.kind !== null) {
    if (typeof obj.kind === 'string' && VALID_BOARD_NOTE_KINDS.has(obj.kind as BoardNoteKind)) {
      kind = obj.kind as BoardNoteKind;
    } else {
      kind = 'concept';
      warnings.push(`boardUpdate.${label}.kind "${String(obj.kind)}" 无效，已规范为 "concept"。`);
    }
  }

  if (hasPlainTextMatrixOutsideLatex(content)) {
    warnings.push(`boardUpdate.${label} 含疑似纯文本矩阵，请改用标准 LaTeX（$$\\begin{bmatrix}...\\end{bmatrix}$$）。`);
  }

  let videoRef: BoardVideoRef | undefined;
  if (obj.videoRef !== undefined && obj.videoRef !== null) {
    const rawVideoRef =
      typeof obj.videoRef === 'string' ? tryParseJsonValue(obj.videoRef) : { ok: true as const, value: obj.videoRef };
    if (rawVideoRef.ok) {
      videoRef = normalizeVideoRef(rawVideoRef.value);
      if (!videoRef) {
        warnings.push(`boardUpdate.${label}.videoRef 无效（需合法 BV 号与非负 startSec），已忽略。`);
      }
    } else {
      warnings.push(`boardUpdate.${label}.videoRef JSON 格式无效，已忽略。`);
    }
  }

  return {
    ...(title ? { title } : {}),
    content,
    ...(kind ? { kind } : {}),
    ...(videoRef ? { videoRef } : {}),
  };
}

function sanitizeActiveProblem(
  raw: unknown,
  warnings: string[]
): BoardActiveProblemInput | undefined {
  const parsed = typeof raw === 'string' ? tryParseJsonValue(raw) : { ok: true as const, value: raw };
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    warnings.push('boardUpdate.activeProblem 格式无效（需为对象或合法 JSON 对象字符串），已跳过。');
    return undefined;
  }
  const obj = parsed.value;
  const rawStem = typeof obj.stem === 'string' ? obj.stem.trim() : '';
  const stem = stripSpoilerFromPrompt(rawStem);
  if (!stem) {
    warnings.push('boardUpdate.activeProblem 缺少有效 stem，已跳过。');
    return undefined;
  }
  const problemId =
    typeof obj.problemId === 'string' && obj.problemId.trim() ? obj.problemId.trim() : undefined;
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;
  const currentStep =
    typeof obj.currentStep === 'string' && obj.currentStep.trim()
      ? obj.currentStep.trim()
      : undefined;

  let constants: string[] | undefined;
  if (obj.constants !== undefined && obj.constants !== null) {
    const parsedConsts =
      typeof obj.constants === 'string'
        ? tryParseJsonValue(obj.constants)
        : { ok: true as const, value: obj.constants };
    if (parsedConsts.ok && Array.isArray(parsedConsts.value)) {
      constants = parsedConsts.value
        .map((c) => String(c).trim())
        .filter((c) => c.length > 0);
    } else {
      warnings.push('boardUpdate.activeProblem.constants 格式无效（需为数组），已忽略。');
    }
  }

  // Strict allowlist: discard answer, explanation, solution, analysis, and any extra fields.
  return {
    ...(problemId ? { problemId } : {}),
    ...(title ? { title } : {}),
    stem,
    ...(constants !== undefined ? { constants } : {}),
    ...(currentStep ? { currentStep } : {}),
  };
}

function sanitizeAddVisual(raw: unknown, warnings: string[]): BoardVisualInput | undefined {
  const parsed = typeof raw === 'string' ? tryParseJsonValue(raw) : { ok: true as const, value: raw };
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    warnings.push('boardUpdate.addVisual 格式无效（需为对象或合法 JSON 对象字符串），已跳过。');
    return undefined;
  }
  const obj = parsed.value;
  const imagePath = typeof obj.imagePath === 'string' ? obj.imagePath.trim() : '';
  if (!imagePath) {
    warnings.push('boardUpdate.addVisual 缺少有效 imagePath，已跳过。');
    return undefined;
  }
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : undefined;
  const title =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : '随堂图示';
  const caption =
    typeof obj.caption === 'string' && obj.caption.trim() ? obj.caption.trim() : undefined;

  return {
    ...(id ? { id } : {}),
    title,
    imagePath,
    ...(caption ? { caption } : {}),
  };
}

export function parseBoardUpdateInput(raw: unknown): {
  value?: BoardUpdateInput;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (raw === undefined || raw === null) {
    return { warnings };
  }

  const parsedTop =
    typeof raw === 'string' ? tryParseJsonValue(raw) : { ok: true as const, value: raw };
  if (!parsedTop.ok || !isPlainObject(parsedTop.value)) {
    warnings.push('boardUpdate 参数格式无效（需为对象或合法 JSON 对象字符串），已跳过板书更新。');
    return { warnings };
  }

  const obj = parsedTop.value;
  const out: BoardUpdateInput = {};

  if (typeof obj.mainlineGoal === 'string') {
    out.mainlineGoal = obj.mainlineGoal;
  }
  if (typeof obj.mainlineNodeId === 'string') {
    out.mainlineNodeId = obj.mainlineNodeId;
  }
  if (typeof obj.clearNotes === 'boolean') {
    out.clearNotes = obj.clearNotes;
  }
  if (typeof obj.clearProblem === 'boolean') {
    out.clearProblem = obj.clearProblem;
  }
  if (typeof obj.clearVisuals === 'boolean') {
    out.clearVisuals = obj.clearVisuals;
  }

  if (obj.notes !== undefined && obj.notes !== null) {
    const parsedNotes =
      typeof obj.notes === 'string'
        ? tryParseJsonValue(obj.notes)
        : { ok: true as const, value: obj.notes };
    if (parsedNotes.ok && Array.isArray(parsedNotes.value)) {
      const cleanedNotes: BoardNoteInput[] = [];
      for (const item of parsedNotes.value) {
        const note = sanitizeNoteItem(item, warnings, 'notes');
        if (note) cleanedNotes.push(note);
      }
      if (cleanedNotes.length > MAX_BOARD_NOTES) {
        warnings.push(
          `boardUpdate.notes 超过单页上限（${MAX_BOARD_NOTES} 块），已自动保留最新 ${MAX_BOARD_NOTES} 块。`
        );
      }
      out.notes = cleanedNotes.slice(-MAX_BOARD_NOTES);
    } else {
      warnings.push('boardUpdate.notes 格式无效（需为数组或合法 JSON 数组字符串），已跳过。');
    }
  }

  if (obj.addNote !== undefined && obj.addNote !== null) {
    const note = sanitizeNoteItem(obj.addNote, warnings, 'addNote');
    if (note) out.addNote = note;
  }

  if (obj.activeProblem !== undefined && obj.activeProblem !== null) {
    const problem = sanitizeActiveProblem(obj.activeProblem, warnings);
    if (problem) out.activeProblem = problem;
  }

  if (obj.addVisual !== undefined && obj.addVisual !== null) {
    const visual = sanitizeAddVisual(obj.addVisual, warnings);
    if (visual) out.addVisual = visual;
  }

  if (Object.keys(out).length === 0) {
    return { warnings };
  }
  return { value: out, warnings };
}

const SPOILER_LABEL_PATTERN =
  '(?:参考答案|标准答案|正确答案|最终答案|答案与解析|答案|详细解析|思路解析|题目解析|解析|参考解答|详细解答|解答过程|解答|answer|solution|explanation)';

const LINE_SPOILER_RE = new RegExp(
  `\\n\\s*(?:#{1,6}\\s*)?(?:\\*\\*|【|\\[)?\\s*${SPOILER_LABEL_PATTERN}\\s*(?:\\*\\*|】|\\])?\\s*[：:]`,
  'i'
);

const INLINE_SENTENCE_SPOILER_RE = new RegExp(
  `([。？！?!；;])\\s*(?:\\*\\*|【|\\[)?\\s*${SPOILER_LABEL_PATTERN}\\s*(?:\\*\\*|】|\\])?\\s*[：:][\\s\\S]*$`,
  'i'
);

const TRAILING_PAREN_SPOILER_RE = new RegExp(
  `\\s*[（(]\\s*(?:参考答案|标准答案|正确答案|最终答案|答案|解析|answer|solution|explanation)\\s*[：:][\\s\\S]*?[）)]\\s*$`,
  'i'
);

export function stripSpoilerFromPrompt(rawStem: string): string {
  if (typeof rawStem !== 'string') return '';
  let text = rawStem.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) return '';

  const lineMatch = LINE_SPOILER_RE.exec(text);
  if (lineMatch && lineMatch.index > 0) {
    text = text.slice(0, lineMatch.index).replace(/\n\s*-{3,}\s*$/, '').trim();
  }

  text = text.replace(INLINE_SENTENCE_SPOILER_RE, '$1').trim();
  text = text.replace(TRAILING_PAREN_SPOILER_RE, '').trim();
  return text;
}

const NEGATED_STEP_ZH_RE =
  /(?:还?没(?:有)?|尚未|暂未|还未|并未|仍未|未曾|未能|未|不曾|不太|不|待|无须|无需|还没来得及|准备|打算|即将|计划|下一步(?:要|去)?|需要|还需|还要|继续)\s*(?:完全|彻底|真正|全部)?\s*(?:完成|讲完|做完|解完|推完|打穿|解决|搞定|通关|掌握|验证|通过|讲解完毕|讲解完成|推导完成|答对|算完|正确|懂|会)/g;

const NEGATED_STEP_EN_RE =
  /\b(?:not\s+(?:yet\s+)?(?:done|solved|completed|finished|mastered|verified)|incomplete|unfinished|unsolved|pending)\b/gi;

const SOLVED_STEP_RE =
  /已(?:完成|讲完|讲解|做完|解完|推完|算完|打穿|解决|搞定|通关|掌握|验证|通过|答对|做出|推导)|(?:全部|完全|顺利|独立|成功)\s*(?:完成|讲完|做完|解完|推完|打穿|解决|搞定|通关|掌握|答对)|(?:讲解|解答|推导|求解|计算|练习|本题)\s*(?:完成|完毕|结束|通过|已完)|(?:验证|自检)\s*(?:通过|完成)|(?:完成|讲完|做完|解完|推完|打穿|通关|搞定|解决)(?:啦|了|完毕|求解|推导|解答|本题|全部|！|!|。|$|\s|，|,)|答对了|做对了|\b(?:solved|completed|finished|done|mastered)\b/i;

export function inferProblemStatusFromStep(currentStep?: string): 'solved' | 'in_progress' {
  if (typeof currentStep !== 'string') return 'in_progress';
  const trimmed = currentStep.trim();
  if (!trimmed) return 'in_progress';

  const stripped = trimmed
    .replace(NEGATED_STEP_ZH_RE, ' ')
    .replace(NEGATED_STEP_EN_RE, ' ');
  return SOLVED_STEP_RE.test(stripped) ? 'solved' : 'in_progress';
}

export function ensureMainlineNodeFromBoard(
  domain: LearningDomain,
  mainlineGoal: string | undefined,
  nowIso: string
): { node: RoadmapNode; created: boolean } | null {
  if (!Array.isArray(domain.nodes) || domain.nodes.length > 0) {
    return null;
  }
  const goal = typeof mainlineGoal === 'string' ? mainlineGoal.trim() : '';
  if (!goal) {
    return null;
  }

  const node: RoadmapNode = {
    id: genId('node'),
    title: goal.slice(0, 60),
    phase: 1,
    stageKind: 'intuition',
    tier: 'core',
    dependsOn: [],
    status: 'learning',
    masteryLevel: 0,
    difficultyKind: 'core-hard',
    ease: 2.5,
    notes: '',
    summary: goal,
    updatedAt: nowIso,
  };
  domain.nodes.push(node);
  if (domain.teachingBoard && !domain.teachingBoard.mainlineNodeId) {
    domain.teachingBoard.mainlineNodeId = node.id;
  }
  domain.updatedAt = nowIso;
  return { node, created: true };
}

function normalizeStemForDedup(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\s$\p{P}\p{S}]+/gu, '');
}

const GENERIC_PROBLEM_TITLE_RE =
  /^(?:当前例题|随堂例题|飞书拍照题目|例题|习题|练习|题目|真题|作业题|巩固题|变式题|思考题|例题\s*\d+|习题\s*\d+|练习\s*\d+|第\s*[0-9一二三四五六七八九十百]+\s*题|problem\s*\d*|exercise\s*\d*|question\s*\d*|example\s*\d*|q\s*\d*)$/i;

function isGenericProblemTitle(raw: string): boolean {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return true;
  if (GENERIC_PROBLEM_TITLE_RE.test(trimmed)) return true;
  const norm = normalizeNodeTitle(trimmed);
  return norm.length < 3 || GENERIC_PROBLEM_TITLE_RE.test(norm);
}

function titleMatchKeys(rawTitle: string): string[] {
  const trimmed = String(rawTitle ?? '').trim();
  if (!trimmed) return [];
  const parts = [trimmed];
  const sepIdx = trimmed.indexOf('·');
  if (sepIdx !== -1) {
    const tail = trimmed.slice(sepIdx + 1).trim();
    if (tail) parts.push(tail);
  }
  const keys: string[] = [];
  for (const part of parts) {
    if (isGenericProblemTitle(part)) continue;
    const norm = normalizeNodeTitle(part);
    if (norm.length >= 3 && !keys.includes(norm)) {
      keys.push(norm);
    }
  }
  return keys;
}

function deriveConceptTagFromBoard(
  domain: LearningDomain,
  activeProblem: BoardProblem,
  boundNodeId?: string
): string {
  if (Array.isArray(activeProblem.constants)) {
    for (const c of activeProblem.constants) {
      const m = String(c).match(/^\s*考点\s*[：:]\s*(.+?)\s*$/);
      if (m && m[1].trim()) return m[1].trim();
    }
  }
  if (boundNodeId) {
    const node = domain.nodes.find((n) => n.id === boundNodeId);
    if (node?.title?.trim()) return node.title.trim();
  }
  const goal = domain.teachingBoard?.mainlineGoal?.trim();
  if (goal) return goal.slice(0, 32);
  if (domain.name?.trim()) return domain.name.trim();
  return '随堂例题';
}

export function syncActiveProblemToProblemMap(
  domain: LearningDomain,
  activeProblem: BoardProblem,
  nowIso: string
): { problem: ProblemMapItem; action: 'created' | 'updated' } | null {
  const cleanPrompt = stripSpoilerFromPrompt(activeProblem.stem);
  if (!cleanPrompt) return null;

  if (
    activeProblem.title === '飞书拍照题目' &&
    cleanPrompt.startsWith('已从飞书收件箱拉取最新照片')
  ) {
    return null;
  }

  const items: ProblemMapItem[] = Array.isArray(domain.problemMap) ? [...domain.problemMap] : [];
  const requestedId =
    typeof activeProblem.problemId === 'string' && activeProblem.problemId.trim()
      ? activeProblem.problemId.trim()
      : undefined;
  const stemKey = normalizeStemForDedup(cleanPrompt);
  const incomingTitleKeys = titleMatchKeys(activeProblem.title);

  // 3-tier deduplication: problemId -> normalized stem -> non-generic title
  let matchIdx = requestedId ? items.findIndex((p) => p.id === requestedId) : -1;
  if (matchIdx === -1 && stemKey.length >= 4) {
    matchIdx = items.findIndex((p) => {
      const existingStem = normalizeStemForDedup(stripSpoilerFromPrompt(p.prompt));
      return existingStem.length >= 4 && existingStem === stemKey;
    });
  }
  if (matchIdx === -1 && incomingTitleKeys.length > 0) {
    matchIdx = items.findIndex((p) => {
      const existingKeys = titleMatchKeys(p.title);
      return existingKeys.some((k) => incomingTitleKeys.includes(k));
    });
  }

  const inferredStatus = inferProblemStatusFromStep(activeProblem.currentStep);

  if (matchIdx !== -1) {
    const prev = items[matchIdx];
    let updated: ProblemMapItem;
    if (inferredStatus === 'solved') {
      if (prev.status === 'solved') {
        // Idempotent: do not increment attempts or advance review ladder again.
        updated = {
          ...prev,
          prompt: cleanPrompt,
          updatedAt: nowIso,
        };
        delete updated.lastErrorReason;
      } else {
        const schedule = onSolvedOrMastered(prev, nowIso);
        updated = {
          ...prev,
          prompt: cleanPrompt,
          status: 'solved',
          attempts: Math.max(0, prev.attempts + 1),
          ...schedule,
          updatedAt: nowIso,
        };
        delete updated.lastErrorReason;
      }
    } else {
      updated = {
        ...prev,
        prompt: cleanPrompt,
        status: prev.status === 'todo' ? 'in_progress' : prev.status,
        updatedAt: nowIso,
      };
    }
    items[matchIdx] = updated;
    domain.problemMap = items;
    domain.updatedAt = nowIso;
    return { problem: updated, action: 'updated' };
  }

  const activeNode =
    domain.nodes.find((n) => n.status === 'learning') ??
    domain.nodes.find((n) => n.status === 'needs-review') ??
    domain.nodes.find((n) => n.status === 'todo') ??
    domain.nodes[0];
  const boundNodeId = domain.teachingBoard?.mainlineNodeId || activeNode?.id || undefined;
  const conceptTag = deriveConceptTagFromBoard(domain, activeProblem, boundNodeId);
  const title = activeProblem.title?.trim() || '随堂例题';
  const schedule = inferredStatus === 'solved' ? onSolvedOrMastered({}, nowIso) : undefined;

  const created: ProblemMapItem = {
    id: requestedId ?? genId('pm'),
    ...(boundNodeId ? { nodeId: boundNodeId } : {}),
    conceptTag,
    title,
    source: 'ai',
    prompt: cleanPrompt,
    status: inferredStatus,
    attempts: inferredStatus === 'solved' ? 1 : 0,
    ...(schedule ?? {}),
    updatedAt: nowIso,
  };
  items.push(created);
  domain.problemMap = items;
  domain.updatedAt = nowIso;
  return { problem: created, action: 'created' };
}

export function computeBookkeepingHint(
  domain: LearningDomain | null | undefined
): string | undefined {
  if (!domain || typeof domain !== 'object') return undefined;
  const board = domain.teachingBoard;
  const hasBoardActivity = Boolean(
    board &&
      (Boolean(board.mainlineGoal?.trim()) ||
        (board.notes?.length ?? 0) > 0 ||
        Boolean(board.activeProblem) ||
        (board.visuals?.length ?? 0) > 0)
  );
  const hasOtherActivity = Boolean(
    (domain.sessions?.length ?? 0) > 0 ||
      (domain.boardHistory?.length ?? 0) > 0 ||
      (domain.tricks?.length ?? 0) > 0 ||
      (domain.quizzes?.length ?? 0) > 0 ||
      (domain.mistakes?.length ?? 0) > 0
  );
  if (!hasBoardActivity && !hasOtherActivity) return undefined;

  const missingNodes = !Array.isArray(domain.nodes) || domain.nodes.length === 0;
  const missingProblems = !Array.isArray(domain.problemMap) || domain.problemMap.length === 0;
  if (missingNodes && missingProblems) {
    return '记账提醒：当前领域已有学习活动但路线图节点与考点题库均为空，请及时补齐主线节点与例题状态。';
  }
  if (missingNodes) {
    return '记账提醒：当前领域已有学习活动但路线图节点为空，请通过 save_learning_plan(kind="decomposition") 或 commit_learning_update(nodeUpdates=...) 建档主线节点。';
  }
  if (missingProblems) {
    return '记账提醒：当前领域已有学习活动但考点题库为空，请用 save_learning_plan(kind="problem_map") 录入例题并在讲完后更新状态。';
  }
  return undefined;
}
