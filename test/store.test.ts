import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StoreManager, buildTimeCapsules } from '../src/store.ts';
import {
  MAX_IMAGE_DATA_URL_CACHE,
  clearImageDataUrlCache,
  readImageAsDataUrl,
} from '../src/store/board.ts';
import { computeStateHash } from '../ui/src/utils/app-helpers.ts';
import { withFileLock, writeTextFileAtomic } from '../src/store/atomic-fs.ts';
import {
  computeBookkeepingHint,
  ensureMainlineNodeFromBoard,
  inferProblemStatusFromStep,
  parseBoardUpdateInput,
  stripSpoilerFromPrompt,
  syncActiveProblemToProblemMap,
} from '../src/store/bookkeeping.ts';
import {
  computeWarmupSuggestions,
  onSolvedOrMastered,
  onWrongOrNeedsReview,
} from '../src/store/warmup.ts';
import { handleToolCall } from '../src/tools.ts';
import { startDataWatchers } from '../src/watcher.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK_SCRIPT = path.resolve(__dirname, '../hooks/stop-safeguard.mjs');
import { evaluateAttention, computeDomainStats, computeNextReview } from '../src/analytics.ts';

process.env.ENKYKLIOS_DISABLE_BILI_PREFETCH = '1';
process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('StoreManager & Learning Logic', () => {
  it('seeds demo data on first empty run and persists atomically with .bak fallback', () => {
    const dir = makeTempDir('lc-store-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const initial = store.load();
      assert.equal(initial.schemaVersion, 1);
      assert.equal(initial.domains.length, 2);
      assert.equal(initial.attentionSamples.length, 3);
      assert.equal(
        initial.profile.profileProposals.filter((p) => p.status === 'pending').length,
        1
      );
      assert.ok(initial.resumeSnapshot);
      assert.ok(fs.existsSync(store.storePath));

      // Trigger a second write so .bak is created
      store.switchOrCreateDomain({
        action: 'create',
        name: 'Rust 所有权',
        icon: '🦀',
        archetype: 'procedural-build',
      });
      assert.ok(fs.existsSync(store.backupPath));

      // Corrupt primary store.json -> should automatically recover from .bak
      fs.writeFileSync(store.storePath, '{corrupted json!!!', 'utf8');
      const recovered = new StoreManager(dir, { seedIfEmpty: false }).load();
      assert.equal(recovered.schemaVersion, 1);
      assert.equal(recovered.domains.length, 2);
      assert.ok(recovered.domains.some((d) => d.name === '线性代数'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports multi-domain isolation, switching, and deletion', () => {
    const dir = makeTempDir('lc-domain-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const { domain } = store.switchOrCreateDomain({
        action: 'create',
        name: '微观经济学',
        archetype: 'conceptual-system',
      });
      assert.equal(store.load().activeDomainId, domain.id);
      assert.equal(domain.nodes.length, 0);

      // Existing linear algebra domain remains intact
      const la = store.load().domains.find((d) => d.id === 'domain-linear-algebra');
      assert.ok(la);
      assert.equal(la.nodes.length, 6);

      // Deleting active domain falls back cleanly
      const del = store.deleteEntity({ entityType: 'domain', id: domain.id });
      assert.equal(del.deleted, true);
      assert.notEqual(del.activeDomainId, domain.id);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never leaks quiz answers or explanations in get_learning_context', () => {
    const dir = makeTempDir('lc-spoiler-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const ctx = store.buildModelContext('domain-linear-algebra') as {
        activeDomain: { quizzes: Array<Record<string, unknown>> };
      };
      assert.ok(ctx.activeDomain.quizzes.length >= 2);
      for (const q of ctx.activeDomain.quizzes) {
        assert.equal('answer' in q, false);
        assert.equal('explanation' in q, false);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('grades MCQ server-side, updates mastery/review, auto-logs mistakes and resolves them', () => {
    const dir = makeTempDir('lc-quiz-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      // Wrong answer on la-q1 (correct is B)
      const wrong = store.submitQuizAnswer({
        domainId: 'domain-linear-algebra',
        quizId: 'la-q1',
        userAnswer: 'A',
      });
      assert.equal(wrong.isCorrect, false);
      assert.equal(wrong.correctAnswer, 'B');
      assert.ok(wrong.explanation.length > 5);
      assert.ok(wrong.mistake);
      assert.equal(wrong.mistake.resolved, false);

      // Check daily heartbeat created/updated
      const afterWrong = store.load();
      const la = afterWrong.domains.find((d) => d.id === 'domain-linear-algebra')!;
      assert.ok(la.sessions.some((s) => s.source === 'heartbeat'));

      // Resolve mistake with review note
      const resolved = store.resolveMistake({
        domainId: 'domain-linear-algebra',
        mistakeId: wrong.mistake.id,
        resolved: true,
        note: '画图确认了第一列是 î 新终点',
      });
      assert.equal(resolved.mistake.resolved, true);
      assert.equal(resolved.mistake.reviewedCount, 2);

      // Correct answer raises mastery
      const beforeMastery = la.nodes.find((n) => n.id === 'la-n2')!.masteryLevel;
      const right = store.submitQuizAnswer({
        domainId: 'domain-linear-algebra',
        quizId: 'la-q1',
        userAnswer: 'B',
      });
      assert.equal(right.isCorrect, true);
      assert.equal(right.node!.masteryLevel, Math.min(5, beforeMastery + 1));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces proposal gate and applies accepted proposals', () => {
    const dir = makeTempDir('lc-prop-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const beforeBlock = store.load().profile.focusProfile.focusBlockMinutes;
      assert.equal(beforeBlock, 25);

      // Attempt silent onboarding overwrite after onboarded === true
      const commitRes = store.commitLearningUpdate({
        initialOnboarding: {
          dailyMinutes: 180,
          focusProfile: {
            focusBlockMinutes: 60,
            peakEnergyPeriod: 'late-night',
            lowScoreThreshold: 3,
            checkInIntervalMinutes: 45,
          },
        },
        profileProposal: {
          field: 'dailyMinutes',
          suggestedValue: 60,
          reason: '近一周完成度稳定',
          evidence: '连续 5 天达标',
        },
      });
      assert.equal(commitRes.onboardingApplied, false);
      assert.equal(commitRes.proposalCreated, true);
      assert.ok((commitRes.warnings as string[]).length > 0);
      assert.equal(store.load().profile.focusProfile.focusBlockMinutes, 25);

      // Accept seeded focusBlockMinutes proposal -> 25 -> 20
      const accepted = store.decideProposal('prop-demo-focus', 'accept');
      assert.equal(accepted.applied, true);
      assert.equal(accepted.proposal.status, 'accepted');
      assert.equal(store.load().profile.focusProfile.focusBlockMinutes, 20);

      // Dismiss newly created dailyMinutes proposal -> unchanged
      const dismissed = store.decideProposal(String(commitRes.proposalId), 'dismiss');
      assert.equal(dismissed.applied, false);
      assert.equal(store.load().profile.dailyMinutes, 45);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('evaluates 4-tier attention advice, manages resumeSnapshot, and exports markdown report', () => {
    const dir = makeTempDir('lc-att-');
    try {
      assert.equal(evaluateAttention(9).band, 'peak');
      assert.equal(evaluateAttention(6).band, 'steady');
      assert.equal(evaluateAttention(4).band, 'dip');
      assert.match(evaluateAttention(4).restAction, /别刷手机/);
      assert.equal(evaluateAttention(2).band, 'depleted');
      assert.equal(evaluateAttention(2).recommendSnapshot, true);

      const store = new StoreManager(dir, { seedIfEmpty: true });
      const logged = store.logAttention({
        score: 2,
        trigger: 'struggle-detected',
        elapsedMinutes: 30,
        resumeSnapshot: {
          nodeId: 'la-n4',
          stuckAt: '逆矩阵几何意义卡壳',
          nextStep: '先画缩放矩阵的倒放画面',
        },
      });
      assert.equal(logged.advice.band, 'depleted');
      assert.equal(logged.resumeSnapshot?.stuckAt, '逆矩阵几何意义卡壳');

      // Domain stats switch recommendation to offline rest on low score
      const active = store.load().domains.find((d) => d.id === 'domain-linear-algebra')!;
      const ds = computeDomainStats(active, 2);
      assert.equal(ds.recommendedTasks[0].kind, 'rest');

      // Clear snapshot
      const cleared = store.logAttention({ score: 8, clearResumeSnapshot: true });
      assert.equal(cleared.resumeSnapshot, null);

      // FSRS next review progression
      const revGood = computeNextReview(1, 2.5, 4);
      assert.ok(revGood.reviewIntervalDays >= 3);
      const revFail = computeNextReview(10, 2.5, 1);
      assert.equal(revFail.reviewIntervalDays, 1);

      // Markdown report export
      const activeReport = store.exportReport('active');
      assert.match(activeReport, /Enkyklios · 进度报告/);
      assert.match(activeReport, /线性代数/);
      assert.doesNotMatch(activeReport, /引体向上进阶/);

      const allReport = store.exportReport('all');
      assert.match(allReport, /线性代数/);
      assert.match(allReport, /引体向上进阶/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts empty by default with flexible timeMode, manages teachingBoard, and supports resetStore', () => {
    const dir = makeTempDir('enkyklios-board-');
    try {
      const store = new StoreManager(dir);
      const initial = store.load();
      assert.equal(initial.domains.length, 0);
      assert.equal(initial.profile.focusProfile.timeMode, 'flexible');

      // Load demo via resetStore and test boardUpdate capping at 12 visuals
      const demoRes = store.resetStore('demo');
      assert.equal(demoRes.mode, 'demo');
      assert.equal(demoRes.domainCount, 2);

      const imgPaths = Array.from({ length: 13 }, (_, i) => `/tmp/p${i + 1}.png`);
      for (let i = 0; i < imgPaths.length; i++) {
        store.commitLearningUpdate({
          boardUpdate: {
            mainlineGoal: '掌握特征值与特征向量的几何意义',
            activeProblem: {
              title: '例题 1',
              stem: '求矩阵 [[2,0],[0,3]] 的特征值',
              constants: ['dim=2'],
              currentStep: '写特征方程',
            },
            addVisual: { title: `图 ${i + 1}`, imagePath: imgPaths[i] },
          },
        });
      }
      // Duplicate imagePath should dedupe rather than grow
      store.commitLearningUpdate({
        boardUpdate: { addVisual: { title: '图 13 新版', imagePath: '/tmp/p13.png' } },
      });

      const board = store.load().domains[0].teachingBoard!;
      assert.equal(board.mainlineGoal, '掌握特征值与特征向量的几何意义');
      assert.equal(board.activeProblem?.title, '例题 1');
      assert.equal(board.visuals.length, 12);
      assert.equal(board.visuals[0].imagePath, '/tmp/p2.png');
      assert.equal(board.visuals[11].title, '图 13 新版');

      // Model context includes timeCapsules and teachingBoard without base64
      const ctx = store.buildModelContext() as {
        timeMode: string;
        timeCapsules: Array<{ duration: string }>;
        activeDomain: { teachingBoard: { visuals: Array<Record<string, unknown>> } };
      };
      assert.equal(ctx.timeMode, 'flexible');
      assert.equal(ctx.timeCapsules.length, 3);
      assert.equal('imageDataUrl' in ctx.activeDomain.teachingBoard.visuals[0], false);

      // Test board notes (formula/concept/step/warning) and clearBoard('notes')
      store.commitLearningUpdate({
        boardUpdate: {
          notes: [
            { kind: 'formula', title: '特征方程', content: 'det(A - λI) = 0' },
            { kind: 'warning', title: '易错点', content: '先写矩阵减法再求行列式' },
          ],
        },
      });
      store.commitLearningUpdate({
        boardUpdate: {
          addNote: { kind: 'step', title: '第 1 步', content: '展开对角线乘积' },
        },
      });
      assert.equal(store.load().domains[0].teachingBoard?.notes?.length, 3);
      assert.equal(store.load().domains[0].teachingBoard?.notes?.[0].kind, 'formula');

      store.clearBoard('notes');
      assert.equal(store.load().domains[0].teachingBoard?.notes?.length, 0);
      assert.equal(store.load().domains[0].teachingBoard?.visuals.length, 12);

      // Clear problem only, then all
      store.clearBoard('problem');
      assert.equal(store.load().domains[0].teachingBoard?.activeProblem, undefined);
      assert.equal(store.load().domains[0].teachingBoard?.visuals.length, 12);

      store.clearBoard('all');
      assert.equal(store.load().domains[0].teachingBoard?.visuals.length, 0);

      // Reset back to empty and confirm .bak exists
      const emptyRes = store.resetStore('empty');
      assert.equal(emptyRes.domainCount, 0);
      assert.ok(fs.existsSync(store.backupPath));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('archives board snapshots on note replacement, clearBoard(all), and manual archiveBoard with 30-page cap', () => {
    const dir = makeTempDir('enkyklios-bhist-');
    try {
      const store = new StoreManager(dir);
      store.resetStore('demo');

      // 1. Write initial board
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '第一页：向量空间直觉',
          notes: [{ kind: 'concept', title: '基向量', content: '$\\hat{i}, \\hat{j}$ 张成平面' }],
        },
      });
      assert.equal(store.load().domains[0].boardHistory?.length ?? 0, 0);

      // 2. Replace notes -> auto-archives page 1
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '第二页：行列式面积意义',
          notes: [{ kind: 'formula', title: '面积缩放', content: '$$\\det(A) = ad - bc$$' }],
        },
      });
      let hist = store.load().domains[0].boardHistory!;
      assert.equal(hist.length, 1);
      assert.equal(hist[0].title, '第一页：向量空间直觉');
      assert.equal(hist[0].notes.length, 1);

      // 3. Manual archiveBoard -> archives page 2 and clears current board
      const archRes = store.archiveBoard({ clearAfter: true });
      assert.equal(archRes.archived, true);
      assert.equal(archRes.historyCount, 2);
      assert.equal(store.load().domains[0].teachingBoard?.notes?.length, 0);
      hist = store.load().domains[0].boardHistory!;
      assert.equal(hist[0].title, '第二页：行列式面积意义');

      // Archiving an empty board is a no-op
      const emptyArch = store.archiveBoard({ clearAfter: true });
      assert.equal(emptyArch.archived, false);
      assert.equal(emptyArch.historyCount, 2);

      // 4. clearBoard('all') on non-empty board auto-archives
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '第三页：待清空页',
          notes: [{ kind: 'warning', title: '注意', content: '不可交换' }],
        },
      });
      const clearRes = store.clearBoard('all');
      assert.equal(clearRes.cleared, true);
      assert.ok(clearRes.archivedSnapshotId);
      assert.equal(store.load().domains[0].boardHistory?.length, 3);
      assert.equal(store.load().domains[0].boardHistory?.[0].title, '第三页：待清空页');

      // 5. Delete a snapshot
      const delRes = store.deleteBoardHistory({ snapshotId: String(clearRes.archivedSnapshotId) });
      assert.equal(delRes.deleted, true);
      assert.equal(delRes.historyCount, 2);

      // 6. Cap at 30 pages
      for (let i = 1; i <= 32; i++) {
        store.commitLearningUpdate({
          boardUpdate: {
            mainlineGoal: `归档页 ${i}`,
            notes: [{ kind: 'step', content: `步骤 ${i}` }],
          },
        });
        store.archiveBoard({ clearAfter: true });
      }
      hist = store.load().domains[0].boardHistory!;
      assert.equal(hist.length, 30);
      assert.equal(hist[0].title, '归档页 32');
      assert.equal(hist[29].title, '归档页 3');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports boardStatus, auto-archive on clearNotes, watchers, takeover actions, and stop safeguard hook', async () => {
    const dir = makeTempDir('enkyklios-det-');
    const watchers = [];
    try {
      const store = new StoreManager(dir);
      store.resetStore('demo');

      // 1. Empty boardStatus
      let ctx = store.buildModelContext() as {
        boardStatus: {
          state: string;
          visualCount: number;
          pendingInboxCount: number;
          notesCount: number;
        };
      };
      assert.equal(ctx.boardStatus.state, 'empty');
      assert.equal(ctx.boardStatus.visualCount, 0);
      assert.equal(ctx.boardStatus.pendingInboxCount, 0);

      // 2. Fresh boardStatus & stale boardStatus
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '测试状态信号',
          notes: [{ kind: 'concept', title: '要点', content: '内容' }],
        },
      });
      ctx = store.buildModelContext() as typeof ctx;
      assert.equal(ctx.boardStatus.state, 'fresh');
      assert.equal(ctx.boardStatus.notesCount, 1);

      const future = new Date(Date.now() + 31 * 60 * 1000);
      const staleStatus = store.computeBoardStatus(store.load().domains[0], future);
      assert.equal(staleStatus.state, 'stale');

      // 3. Auto-archive on clearNotes: true
      store.commitLearningUpdate({ boardUpdate: { clearNotes: true } });
      assert.equal(store.load().domains[0].boardHistory?.length, 1);
      assert.equal(store.load().domains[0].boardHistory?.[0].title, '测试状态信号');

      // 4. Auto-archive on clearBoard('notes')
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '待清 notes 页',
          notes: [{ kind: 'warning', content: '注意符号' }],
        },
      });
      const clearNotesRes = store.clearBoard('notes');
      assert.ok(clearNotesRes.archivedSnapshotId);
      assert.equal(store.load().domains[0].boardHistory?.length, 2);

      // 5. Real fs.watch auto-ingest for visuals/ and inbox/images/
      const watcher = startDataWatchers(store, dir, { debounceMs: 40 });
      watchers.push(watcher);

      const visualFile = path.join(dir, 'visuals', 'curve.png');
      const inboxFile = path.join(dir, 'inbox', 'images', 'photo1.jpg');
      fs.writeFileSync(visualFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      fs.writeFileSync(inboxFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));

      // Wait briefly for debounce + fs.watch event
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        const cur = store.load().domains[0].teachingBoard?.visuals ?? [];
        if (cur.length >= 2) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      watcher.close();

      // Fallback check: ensure ingestVisualFile/ingestInboxImageFile are idempotent
      store.ingestVisualFile(visualFile);
      store.ingestInboxImageFile(inboxFile);

      const visualsAfter = store.load().domains[0].teachingBoard?.visuals ?? [];
      assert.ok(visualsAfter.some((v) => v.imagePath === path.resolve(visualFile)));
      assert.ok(visualsAfter.some((v) => v.imagePath === path.resolve(inboxFile)));
      assert.equal(visualsAfter.length, 2);

      // inbox/items.jsonl should record photo1.jpg and pendingInboxCount should be >= 1
      ctx = store.buildModelContext() as typeof ctx;
      assert.equal(ctx.boardStatus.visualCount, 2);
      assert.equal(ctx.boardStatus.pendingInboxCount, 1);

      // 6. UI takeover: pullLatestFeishuPhoto resets pendingInboxCount
      const pullRes = store.pullLatestFeishuPhoto();
      assert.equal(pullRes.pulled, true);
      assert.equal(pullRes.filename, 'photo1.jpg');
      assert.equal(store.load().domains[0].teachingBoard?.activeProblem?.title, '飞书拍照题目');
      ctx = store.buildModelContext() as typeof ctx;
      assert.equal(ctx.boardStatus.pendingInboxCount, 0);

      // 7. UI takeover: syncActiveNodeToBoard archives old board and syncs active node
      const beforeHist = store.load().domains[0].boardHistory?.length ?? 0;
      const syncRes = store.syncActiveNodeToBoard();
      assert.equal(syncRes.synced, true);
      assert.equal(store.load().domains[0].boardHistory?.length, beforeHist + 1);
      assert.ok(store.load().domains[0].teachingBoard?.mainlineNodeId);

      // 8. Stop safeguard hook archives non-empty board non-destructively and is idempotent
      const histBeforeHook = store.load().domains[0].boardHistory?.length ?? 0;
      const hookRun1 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(hookRun1.status, 0);
      assert.deepEqual(JSON.parse(hookRun1.stdout.trim()), { decision: 'allow' });
      assert.equal(store.load().domains[0].boardHistory?.length, histBeforeHook + 1);
      assert.ok((store.load().domains[0].teachingBoard?.notes?.length ?? 0) > 0);

      const hookRun2 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(hookRun2.status, 0);
      assert.equal(store.load().domains[0].boardHistory?.length, histBeforeHook + 1);
    } finally {
      for (const w of watchers) w.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports backward-compatible tricks, researchCue, trick-first board sync, and stop-hook draft capture with 10-draft cap', () => {
    const dir = makeTempDir('lc-tricks-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });

      // Simulate legacy store.json without tricks field
      const rawLegacy = store.load();
      for (const d of rawLegacy.domains) {
        delete d.tricks;
      }
      const laDomain = rawLegacy.domains.find((d) => d.id === 'domain-linear-algebra')!;
      const activeNode =
        laDomain.nodes.find((n) => n.status === 'learning') ?? laDomain.nodes[0];
      activeNode.difficultyKind = 'core-hard';
      laDomain.mistakes = [];
      store.save(rawLegacy);

      // Missing tricks -> defensive empty & researchCue triggers core-hard-no-trick
      const ctx1 = store.buildModelContext('domain-linear-algebra') as {
        activeDomain: {
          researchCue: { shouldSearch: boolean; reason?: string; targetNodeId?: string; archetype?: string };
          activeNodeTricks: unknown[];
          pinnedTricks: unknown[];
          tricksCount: number;
        };
      };
      assert.equal(ctx1.activeDomain.tricksCount, 0);
      assert.deepEqual(ctx1.activeDomain.activeNodeTricks, []);
      assert.deepEqual(ctx1.activeDomain.pinnedTricks, []);
      assert.equal(ctx1.activeDomain.researchCue.shouldSearch, true);
      assert.equal(ctx1.activeDomain.researchCue.reason, 'core-hard-no-trick');
      assert.equal(ctx1.activeDomain.researchCue.targetNodeId, activeNode.id);
      assert.equal(ctx1.activeDomain.researchCue.archetype, laDomain.archetype);

      // Save trick via saveLearningPlan with deduplication
      const plan1 = store.saveLearningPlan({
        kind: 'trick',
        domainId: 'domain-linear-algebra',
        payload: {
          tricks: [
            {
              nodeId: activeNode.id,
              kind: 'shortcut',
              title: '口诀A',
              oneLiner: '先看行列式是否为零',
              boundary: '仅限方阵',
              source: '教材',
              pinned: true,
            },
            {
              nodeId: activeNode.id,
              kind: 'shortcut',
              title: '  口诀A ',
              oneLiner: '先看行列式是否为零 ',
            },
          ],
        },
      }) as { addedTrickIds: string[]; totalTricks: number };
      assert.equal(plan1.addedTrickIds.length, 1);
      assert.equal(plan1.totalTricks, 1);

      // Now core-hard node has a trick -> researchCue false
      const ctx2 = store.buildModelContext('domain-linear-algebra') as typeof ctx1;
      assert.equal(ctx2.activeDomain.researchCue.shouldSearch, false);
      assert.equal(ctx2.activeDomain.activeNodeTricks.length, 1);
      assert.equal(ctx2.activeDomain.pinnedTricks.length, 1);

      // Repeated mistakes (>=2 unresolved on active node) trigger researchCue
      const withMistakes = store.load();
      const la2 = withMistakes.domains.find((d) => d.id === 'domain-linear-algebra')!;
      la2.mistakes.push(
        {
          id: 'm-1',
          nodeId: activeNode.id,
          questionSnapshot: 'q1',
          userAnswer: 'A',
          correctAnswer: 'B',
          errorReason: '概念混淆',
          reviewNotes: [],
          reviewedCount: 1,
          resolved: false,
          createdAt: new Date().toISOString(),
        },
        {
          id: 'm-2',
          nodeId: activeNode.id,
          questionSnapshot: 'q2',
          userAnswer: 'C',
          correctAnswer: 'D',
          errorReason: '推导断层',
          reviewNotes: [],
          reviewedCount: 1,
          resolved: false,
          createdAt: new Date().toISOString(),
        }
      );
      store.save(withMistakes);

      const ctx3 = store.buildModelContext('domain-linear-algebra') as typeof ctx1;
      assert.equal(ctx3.activeDomain.researchCue.shouldSearch, true);
      assert.equal(ctx3.activeDomain.researchCue.reason, 'repeated-mistakes');

      // syncActiveNodeToBoard puts matching trick as first board note
      const syncRes = store.syncActiveNodeToBoard('domain-linear-algebra', activeNode.id);
      assert.equal(syncRes.synced, true);
      const boardNotes = store.load().domains.find((d) => d.id === 'domain-linear-algebra')!.teachingBoard!.notes!;
      assert.equal(boardNotes[0].kind, 'trick');
      assert.equal(boardNotes[0].title, '口诀A');
      assert.match(boardNotes[0].content, /仅限方阵/);
      assert.match(boardNotes[0].content, /教材/);

      // saveTrick create/update (draft -> saved) + pinTrickToBoard + deleteTrick
      const draftRes = store.saveTrick({
        domainId: 'domain-linear-algebra',
        title: '草稿口诀',
        oneLiner: '先画图再算式',
        status: 'draft',
      });
      assert.equal(draftRes.created, true);
      assert.equal(draftRes.trick.status, 'draft');
      const promoted = store.saveTrick({
        domainId: 'domain-linear-algebra',
        id: draftRes.trick.id,
        status: 'saved',
        pinned: true,
      });
      assert.equal(promoted.created, false);
      assert.equal(promoted.trick.status, 'saved');
      assert.equal(promoted.trick.pinned, true);

      const pinRes = store.pinTrickToBoard({
        domainId: 'domain-linear-algebra',
        trickId: promoted.trick.id,
      });
      assert.equal(pinRes.pinned, true);
      assert.equal(pinRes.note.kind, 'trick');

      const delRes = store.deleteTrick({
        domainId: 'domain-linear-algebra',
        trickId: promoted.trick.id,
      });
      assert.equal(delRes.deleted, true);

      // Stop hook captures kind="trick" notes as drafts and caps drafts at 10
      const seedForHook = store.load();
      const laHook = seedForHook.domains.find((d) => d.id === 'domain-linear-algebra')!;
      laHook.tricks = Array.from({ length: 10 }, (_, idx) => ({
        id: `draft-old-${idx}`,
        kind: 'mnemonic' as const,
        title: `旧草稿${idx}`,
        oneLiner: `旧内容-${idx}`,
        source: '黑板自动暂存',
        status: 'draft' as const,
        createdAt: `2026-01-01T00:00:${String(idx).padStart(2, '0')}.000Z`,
        updatedAt: `2026-01-01T00:00:${String(idx).padStart(2, '0')}.000Z`,
      }));
      laHook.tricks.push({
        id: 'saved-keep',
        kind: 'analogy',
        title: '正式口诀',
        oneLiner: '必须保留的正式口诀',
        status: 'saved',
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      });
      laHook.teachingBoard = {
        mainlineGoal: '测试草稿上限',
        mainlineNodeId: activeNode.id,
        notes: [
          { id: 'n-t1', title: '新草稿1', content: '新内容-1', kind: 'trick', createdAt: new Date().toISOString() },
          { id: 'n-t2', title: '新草稿2', content: '新内容-2', kind: 'trick', createdAt: new Date().toISOString() },
          { id: 'n-dup', title: '正式口诀', content: '必须保留的正式口诀', kind: 'trick', createdAt: new Date().toISOString() },
        ],
        visuals: [],
        updatedAt: new Date().toISOString(),
      };
      store.save(seedForHook);

      const hookRes = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(hookRes.status, 0);
      assert.deepEqual(JSON.parse(hookRes.stdout.trim()), { decision: 'allow' });

      const afterHook = store.load().domains.find((d) => d.id === 'domain-linear-algebra')!.tricks ?? [];
      const draftsAfter = afterHook.filter((t) => t.status === 'draft');
      const savedAfter = afterHook.filter((t) => t.status === 'saved');
      assert.equal(draftsAfter.length, 10);
      assert.equal(savedAfter.length, 1);
      assert.ok(!draftsAfter.some((d) => d.id === 'draft-old-0'));
      assert.ok(!draftsAfter.some((d) => d.id === 'draft-old-1'));
      assert.ok(draftsAfter.some((d) => d.oneLiner === '新内容-1' && d.nodeId === activeNode.id && d.source === '黑板自动暂存'));
      assert.ok(draftsAfter.some((d) => d.oneLiner === '新内容-2' && d.nodeId === activeNode.id && d.source === '黑板自动暂存'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recommends trick review in 5m time capsules and includes tricks cheat-sheet in markdown reports', () => {
    const dir = makeTempDir('lc-tricks-p2-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const base = store.load();
      const la = base.domains.find((d) => d.id === 'domain-linear-algebra')!;
      la.tricks = [
        {
          id: 't-draft',
          nodeId: 'la-n2',
          kind: 'mnemonic',
          title: '草稿不应出现',
          oneLiner: '仅暂存未转正',
          status: 'draft',
          createdAt: '2026-02-01T00:00:00.000Z',
          updatedAt: '2026-02-10T00:00:00.000Z',
        },
      ];
      store.save(base);

      // Only drafts -> 5m capsule falls back & report omits tricks section
      const draftCapsules = buildTimeCapsules(la, 3);
      assert.doesNotMatch(draftCapsules[0].task, /口诀卡/);
      assert.doesNotMatch(store.exportReport('active'), /口诀与避坑速查本/);

      // Add 4 saved tricks (1 pinned older + 3 unpinned with distinct timestamps)
      const withSaved = store.load();
      const la2 = withSaved.domains.find((d) => d.id === 'domain-linear-algebra')!;
      la2.tricks!.push(
        {
          id: 't-pin',
          nodeId: 'la-n3',
          kind: 'shortcut',
          title: '行列式面积法',
          oneLiner: 'det=0 就是压扁降维',
          boundary: '仅适用于方阵',
          source: '3Blue1Brown',
          pinned: true,
          status: 'saved',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
        {
          id: 't-old',
          nodeId: 'la-n1',
          kind: 'analogy',
          title: '较早口诀',
          oneLiner: '向量是带方向的箭头',
          status: 'saved',
          createdAt: '2026-01-03T00:00:00.000Z',
          updatedAt: '2026-01-04T00:00:00.000Z',
        },
        {
          id: 't-new-1',
          nodeId: 'la-n2',
          kind: 'mnemonic',
          title: '列看落点',
          oneLiner: '第一列是 î 新家，第二列是 ĵ 新家',
          boundary: '标准正交基下',
          source: '教材 p.18',
          status: 'saved',
          createdAt: '2026-01-05T00:00:00.000Z',
          updatedAt: '2026-01-06T00:00:00.000Z',
        },
        {
          id: 't-new-2',
          nodeId: 'la-n3',
          kind: 'pitfall',
          title: '交换变号',
          oneLiner: '两列对调翻一面，符号取反',
          source: '错题总结',
          status: 'saved',
          createdAt: '2026-01-07T00:00:00.000Z',
          updatedAt: '2026-01-08T00:00:00.000Z',
        }
      );
      store.save(withSaved);

      // 5m capsule at normal energy recommends top 3 saved tricks (pinned first, then newest)
      const normalCaps = buildTimeCapsules(la2, 7);
      const cap5mNormal = normalCaps.find((c) => c.duration === '5m')!;
      assert.match(cap5mNormal.task, /5 分钟快刷 3 张口诀卡/);
      assert.match(cap5mNormal.task, /行列式面积法/);
      assert.match(cap5mNormal.task, /交换变号/);
      assert.match(cap5mNormal.task, /列看落点/);
      assert.doesNotMatch(cap5mNormal.task, /较早口诀/);
      assert.doesNotMatch(cap5mNormal.task, /草稿不应出现/);
      assert.equal(cap5mNormal.nodeId, 'la-n3');

      // Low energy (score <= 4) also prioritizes trick review via getFullState & buildModelContext
      store.logAttention({ score: 3, trigger: 'manual', domainId: 'domain-linear-algebra' });
      const stateCap5m = store.getFullState().timeCapsules!.find((c) => c.duration === '5m')!;
      assert.match(stateCap5m.task, /5 分钟快刷 3 张口诀卡/);
      const ctxCap5m = (
        store.buildModelContext('domain-linear-algebra') as {
          timeCapsules: Array<{ duration: string; task: string }>;
        }
      ).timeCapsules.find((c) => c.duration === '5m')!;
      assert.equal(ctxCap5m.task, stateCap5m.task);

      // Exported markdown report includes saved tricks cheat-sheet and excludes drafts
      const activeReport = store.exportReport('active');
      assert.match(activeReport, /## 💡 口诀与避坑速查本/);
      assert.match(activeReport, /\*\*行列式面积法\*\*：det=0 就是压扁降维/);
      assert.match(activeReport, /适用边界：仅适用于方阵/);
      assert.match(activeReport, /出处：3Blue1Brown/);
      assert.match(activeReport, /\*\*列看落点\*\*：第一列是 î 新家，第二列是 ĵ 新家/);
      assert.match(activeReport, /出处：教材 p\.18/);
      assert.match(activeReport, /\*\*交换变号\*\*：两列对调翻一面，符号取反/);
      assert.doesNotMatch(activeReport, /草稿不应出现/);

      // All-domains report also includes it
      const allReport = store.exportReport('all');
      assert.match(allReport, /## 💡 口诀与避坑速查本/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-syncs empty/stale board on get_learning_context and respects ENKYKLIOS_DISABLE_AUTO_SYNC', async () => {
    const dir = makeTempDir('enkyklios-autosync-');
    const prevDisable = process.env.ENKYKLIOS_DISABLE_AUTO_SYNC;
    try {
      const store = new StoreManager(dir);
      store.resetStore('demo');

      // 1. Disable flag skips auto-sync on empty board
      process.env.ENKYKLIOS_DISABLE_AUTO_SYNC = '1';
      const disabledEmptyRes = await handleToolCall(store, 'get_learning_context', {});
      assert.ok(!disabledEmptyRes.isError);
      assert.equal(
        (disabledEmptyRes.structuredContent as { boardStatus: { state: string } }).boardStatus.state,
        'empty'
      );
      assert.equal(store.load().domains[0].teachingBoard, undefined);

      // 2. Enabled auto-sync populates empty board and returns fresh boardStatus
      delete process.env.ENKYKLIOS_DISABLE_AUTO_SYNC;
      const autoEmptyRes = await handleToolCall(store, 'get_learning_context', {});
      assert.ok(!autoEmptyRes.isError);
      const autoEmptyCtx = autoEmptyRes.structuredContent as {
        boardStatus: { state: string; notesCount: number };
        activeDomain: { teachingBoard: { notes: Array<{ content: string }> } };
      };
      assert.equal(autoEmptyCtx.boardStatus.state, 'fresh');
      assert.ok(autoEmptyCtx.boardStatus.notesCount > 0);
      assert.ok(autoEmptyCtx.activeDomain.teachingBoard.notes.length > 0);
      assert.equal(store.computeBoardStatus(store.load().domains[0]).state, 'fresh');

      // 3. Stale board auto-syncs and archives old board into boardHistory
      const staleTime = new Date(Date.now() - 31 * 60 * 1000).toISOString();
      const seeded = store.load();
      seeded.domains[0].teachingBoard = {
        mainlineGoal: '旧的过期板书',
        notes: [
          {
            id: 'note-stale-1',
            title: '过期内容',
            content: '需要被归档保留',
            kind: 'concept',
            createdAt: staleTime,
          },
        ],
        visuals: [],
        updatedAt: staleTime,
      };
      store.save(seeded);

      // Disable flag also skips stale sync
      process.env.ENKYKLIOS_DISABLE_AUTO_SYNC = '1';
      const disabledStaleRes = await handleToolCall(store, 'get_learning_context', {});
      assert.equal(
        (disabledStaleRes.structuredContent as { boardStatus: { state: string } }).boardStatus.state,
        'stale'
      );
      assert.equal(store.load().domains[0].teachingBoard?.mainlineGoal, '旧的过期板书');

      // Enabled auto-sync refreshes stale board and preserves archive
      delete process.env.ENKYKLIOS_DISABLE_AUTO_SYNC;
      const autoStaleRes = await handleToolCall(store, 'get_learning_context', {});
      const autoStaleCtx = autoStaleRes.structuredContent as {
        boardStatus: { state: string; notesCount: number };
      };
      assert.equal(autoStaleCtx.boardStatus.state, 'fresh');
      assert.ok(autoStaleCtx.boardStatus.notesCount > 0);
      const afterStale = store.load().domains[0];
      assert.ok((afterStale.boardHistory?.length ?? 0) >= 1);
      assert.equal(afterStale.boardHistory?.[0].mainlineGoal, '旧的过期板书');
    } finally {
      if (prevDisable === undefined) {
        delete process.env.ENKYKLIOS_DISABLE_AUTO_SYNC;
      } else {
        process.env.ENKYKLIOS_DISABLE_AUTO_SYNC = prevDisable;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-extracts teaching blocks in stop-safeguard without literal \\\\n and ignores casual/code chat', () => {
    const dir = makeTempDir('enkyklios-hook-extract-');
    try {
      const store = new StoreManager(dir);
      store.resetStore('demo');

      // Seed an existing board so we can confirm archiving preserves it
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '原板书页',
          notes: [{ kind: 'concept', title: '旧概念', content: '应当进入历史记录' }],
        },
      });
      const oldUpdatedAt = '2026-01-01T00:00:00.000Z';
      const pre = store.load();
      pre.domains[0].teachingBoard!.updatedAt = oldUpdatedAt;
      store.save(pre);

      // 1. Direct stdin payload with $$...$$, 口诀, 易错, literal \\n, and LaTeX \neq
      const teachingReply = [
        '好的，我们来看可逆矩阵的判定。\\n',
        '行列式判定',
        '$$\\det(A) \\neq 0$$',
        '口诀：满秩非零即可逆，压缩降维就废了\\n易错：矩阵乘法不满足交换律，注意左右乘顺序',
        '希望有帮助，随时问我！',
      ].join('\n');

      const run1 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          lastAssistantMessage: teachingReply,
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(run1.status, 0);
      assert.deepEqual(JSON.parse(run1.stdout.trim()), { decision: 'allow' });

      const after1 = store.load().domains[0];
      assert.notEqual(after1.teachingBoard?.updatedAt, oldUpdatedAt);
      const notes1 = after1.teachingBoard?.notes ?? [];
      assert.ok(notes1.some((n) => n.kind === 'formula' && n.content.includes('\\neq')));
      assert.ok(notes1.some((n) => n.kind === 'trick' && n.content.includes('满秩非零')));
      assert.ok(notes1.some((n) => n.kind === 'warning' && n.content.includes('交换律')));
      for (const n of notes1) {
        if (n.kind === 'formula') {
          assert.equal(/\\n(?![a-zA-Z])/.test(n.content), false, `unexpected literal \\n in ${n.content}`);
        } else {
          assert.equal(n.content.includes('\\n'), false, `unexpected literal \\n in ${n.content}`);
        }
        assert.equal((n.title ?? '').includes('\\n'), false);
      }
      assert.ok(after1.boardHistory?.some((h) => h.mainlineGoal === '原板书页'));

      // 2. Transcript JSONL where open_enkyklios WAS called -> should NOT overwrite
      const transcriptCalled = path.join(dir, 'transcript-called.jsonl');
      fs.writeFileSync(
        transcriptCalled,
        [
          JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '讲讲特征值' }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            source: 'MODEL',
            tool_calls: [{ name: 'open_enkyklios', args: {} }],
            content: '$$A v = \\lambda v$$\n口诀：乘上去只拉伸不转向',
          }),
        ].join('\n'),
        'utf8'
      );
      const notesBeforeCalled = store.load().domains[0].teachingBoard?.notes ?? [];
      const run2 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          transcriptPath: transcriptCalled,
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(run2.status, 0);
      assert.deepEqual(
        store.load().domains[0].teachingBoard?.notes?.map((n) => n.content),
        notesBeforeCalled.map((n) => n.content)
      );

      // 3. Transcript JSONL where open_enkyklios was NOT called -> should update board
      const transcriptAuto = path.join(dir, 'transcript-auto.jsonl');
      fs.writeFileSync(
        transcriptAuto,
        [
          JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '讲讲特征值' }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            source: 'MODEL',
            content: '特征方程\\n$$\\det(A - \\lambda I) = 0$$\\n口诀：减拉姆达算行列式归零',
          }),
        ].join('\n'),
        'utf8'
      );
      const run3 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          transcriptPath: transcriptAuto,
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(run3.status, 0);
      const notes3 = store.load().domains[0].teachingBoard?.notes ?? [];
      assert.ok(notes3.some((n) => n.kind === 'formula' && n.content.includes('\\lambda')));
      assert.ok(notes3.some((n) => n.kind === 'trick' && n.content.includes('拉姆达')));
      for (const n of notes3) {
        assert.equal(n.content.includes('\\n'), false);
      }

      // 4. Casual chat & code debugging replies must NOT overwrite board
      const boardSnapshot = store.load().domains[0].teachingBoard;
      const casualRun = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          lastAssistantMessage: '今天天气不错！晚上建议吃点热腾腾的牛肉面，注意早点休息。',
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(casualRun.status, 0);
      assert.deepEqual(store.load().domains[0].teachingBoard, boardSnapshot);

      const codeRun = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          lastAssistantMessage:
            '报错原因如下：\n```ts\nconst x = 1;\nconst y = 2;\nconsole.log(x + y);\nconsole.log("debug line 1");\nconsole.log("debug line 2");\nconsole.log("debug line 3");\n```\n注意检查变量类型。',
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(codeRun.status, 0);
      assert.deepEqual(store.load().domains[0].teachingBoard, boardSnapshot);

      // 5. No activeDomainId -> must NOT write to any board
      const emptyDir = makeTempDir('enkyklios-hook-nodomain-');
      try {
        const emptyStore = new StoreManager(emptyDir);
        emptyStore.resetStore('empty');
        const noDomainRun = spawnSync('node', [HOOK_SCRIPT], {
          input: JSON.stringify({
            hookEventName: 'Stop',
            terminationReason: 'NO_TOOL_CALL',
            lastAssistantMessage: '$$a^2 + b^2 = c^2$$\n口诀：勾三股四弦五',
          }),
          env: { ...process.env, PLUGIN_DATA: emptyDir },
          encoding: 'utf8',
        });
        assert.equal(noDomainRun.status, 0);
        assert.deepEqual(JSON.parse(noDomainRun.stdout.trim()), { decision: 'allow' });
        assert.equal(emptyStore.load().domains.length, 0);
      } finally {
        fs.rmSync(emptyDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop-safeguard copies newly generated brain/<cid> images to visuals/ with hash dedupe and skips inbox/old/read_file', () => {
    const dir = makeTempDir('enkyklios-hook-brain-img-');
    const brainRoot = path.join(dir, 'brain', 'conv-123');
    const inboxDir = path.join(brainRoot, 'inbox');
    const visualsDir = path.join(dir, 'visuals');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.mkdirSync(visualsDir, { recursive: true });
    try {
      const store = new StoreManager(dir);
      const { domain } = store.switchOrCreateDomain({
        action: 'create',
        name: '高数',
        archetype: 'formal-deductive',
      });
      assert.ok(domain.id);

      const newPlot = path.join(brainRoot, 'sin_curve.png');
      const dupPlot = path.join(brainRoot, 'sin_curve_copy.png');
      const oldPlot = path.join(brainRoot, 'old_plot.png');
      const readOnlyPlot = path.join(brainRoot, 'inspected.png');
      const inboxPhoto = path.join(inboxDir, 'homework.jpg');

      const plotBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
      const oldBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);
      const readBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 7, 7, 7]);
      const inboxBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 5, 5, 5]);

      fs.writeFileSync(newPlot, plotBytes);
      fs.writeFileSync(dupPlot, plotBytes); // identical hash to newPlot
      fs.writeFileSync(oldPlot, oldBytes);
      fs.writeFileSync(readOnlyPlot, readBytes);
      fs.writeFileSync(inboxPhoto, inboxBytes);

      const turnStartIso = '2026-12-28T10:00:00.000Z';
      const oldTime = new Date('2026-12-28T09:50:00.000Z');
      const newTime = new Date('2026-12-28T10:00:05.000Z');
      fs.utimesSync(oldPlot, oldTime, oldTime);
      fs.utimesSync(newPlot, newTime, newTime);
      fs.utimesSync(dupPlot, newTime, newTime);
      fs.utimesSync(readOnlyPlot, newTime, newTime);
      fs.utimesSync(inboxPhoto, newTime, newTime);

      const transcriptPath = path.join(brainRoot, '.system_generated', 'logs', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            timestamp: turnStartIso,
            content: '帮我画正弦曲线',
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            source: 'MODEL',
            tool_calls: [
              {
                name: 'run_command',
                args: {
                  CommandLine: `python3 -c "plt.savefig('${newPlot}'); plt.savefig(\\"${dupPlot}\\"); plt.savefig('${oldPlot}'); plt.savefig('${inboxPhoto}')"`,
                },
              },
              {
                name: 'read_file',
                args: { Path: readOnlyPlot },
              },
            ],
            content: '画好了。',
          }),
        ].join('\n'),
        'utf8'
      );

      const run1 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          transcriptPath,
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(run1.status, 0);
      assert.deepEqual(JSON.parse(run1.stdout.trim()), { decision: 'allow' });

      const files1 = fs.readdirSync(visualsDir).filter((f) => !f.endsWith('.tmp'));
      assert.equal(files1.length, 1, `expected exactly 1 copied image, got: ${files1.join(', ')}`);
      assert.match(files1[0], /sin_curve\.png$/);
      assert.deepEqual(fs.readFileSync(path.join(visualsDir, files1[0])), plotBytes);

      // Re-running on same transcript must not duplicate
      const run2 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          transcriptPath,
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(run2.status, 0);
      assert.deepEqual(fs.readdirSync(visualsDir), files1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop-safeguard isolates visuals directory errors so board auto-extract and archiving still succeed', () => {
    const dir = makeTempDir('enkyklios-hook-visuals-err-');
    const brainRoot = path.join(dir, 'brain', 'conv-perm');
    const visualsPath = path.join(dir, 'visuals');
    fs.mkdirSync(brainRoot, { recursive: true });
    let chmodded = false;
    try {
      const store = new StoreManager(dir);
      const { domain } = store.switchOrCreateDomain({
        action: 'create',
        name: '物理',
        archetype: 'formal-deductive',
      });
      assert.ok(domain.id);

      const blockedPlot = path.join(brainRoot, 'blocked_plot.png');
      fs.writeFileSync(blockedPlot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 3, 5, 7]));
      const turnStartIso = '2026-12-28T10:00:00.000Z';
      const plotTime = new Date('2026-12-28T10:00:05.000Z');
      fs.utimesSync(blockedPlot, plotTime, plotTime);

      const transcriptPath = path.join(brainRoot, '.system_generated', 'logs', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });

      const writeTranscript = (replyText: string) => {
        fs.writeFileSync(
          transcriptPath,
          [
            JSON.stringify({
              type: 'USER_INPUT',
              source: 'USER_EXPLICIT',
              timestamp: turnStartIso,
              content: '讲解核心公式并画图',
            }),
            JSON.stringify({
              type: 'PLANNER_RESPONSE',
              source: 'MODEL',
              tool_calls: [
                {
                  name: 'run_command',
                  args: { CommandLine: `python3 -c "plt.savefig('${blockedPlot}')"` },
                },
              ],
              content: replyText,
            }),
          ].join('\n'),
          'utf8'
        );
      };

      // Subcase A: regular file occupies visuals/ path so mkdirSync throws
      fs.writeFileSync(visualsPath, 'not-a-directory', 'utf8');
      writeTranscript('$$F = ma$$\n\n口诀：合外力决定加速度');
      const runA = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          transcriptPath,
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(runA.status, 0);
      assert.deepEqual(JSON.parse(runA.stdout.trim()), { decision: 'allow' });
      const afterA = store.load().domains.find((d) => d.id === domain.id)!;
      assert.ok((afterA.teachingBoard?.notes?.length ?? 0) >= 1);
      assert.ok((afterA.boardHistory?.length ?? 0) >= 1);

      // Subcase B: non-root POSIX chmod 000 directory throws EACCES on readdir/write
      if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        fs.unlinkSync(visualsPath);
        fs.mkdirSync(visualsPath, { recursive: true });
        fs.chmodSync(visualsPath, 0o000);
        chmodded = true;

        writeTranscript('$$E = mc^2$$\n\n易错点：静止质量与动质量区分');
        const runB = spawnSync('node', [HOOK_SCRIPT], {
          input: JSON.stringify({
            hookEventName: 'Stop',
            terminationReason: 'NO_TOOL_CALL',
            transcriptPath,
          }),
          env: { ...process.env, PLUGIN_DATA: dir },
          encoding: 'utf8',
        });
        assert.equal(runB.status, 0);
        assert.deepEqual(JSON.parse(runB.stdout.trim()), { decision: 'allow' });
        const afterB = store.load().domains.find((d) => d.id === domain.id)!;
        const joinedNotes = (afterB.teachingBoard?.notes ?? []).map((n) => n.content).join('\n');
        assert.match(joinedNotes, /E\s*=\s*mc\^2|静止质量/);
        assert.ok((afterB.boardHistory?.length ?? 0) >= 2);
      }
    } finally {
      if (chmodded && fs.existsSync(visualsPath)) {
        fs.chmodSync(visualsPath, 0o755);
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop-safeguard skips brain/ images in read-only TOOL_RESPONSE and role=tool outputs (read_file, list_dir, batch_search, prefixed MCP, multi-tool queue)', () => {
    const dir = makeTempDir('enkyklios-hook-ro-resp-');
    const brainRoot = path.join(dir, 'brain', 'conv-ro-resp');
    const visualsDir = path.join(dir, 'visuals');
    fs.mkdirSync(brainRoot, { recursive: true });
    fs.mkdirSync(visualsDir, { recursive: true });
    try {
      const store = new StoreManager(dir);
      const { domain } = store.switchOrCreateDomain({
        action: 'create',
        name: '线代',
        archetype: 'formal-deductive',
      });
      assert.ok(domain.id);

      const turnStartIso = '2026-12-28T10:00:00.000Z';
      const newTime = new Date('2026-12-28T10:00:05.000Z');
      const makeImg = (filename: string, tag: number) => {
        const p = path.join(brainRoot, filename);
        fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, tag]));
        fs.utimesSync(p, newTime, newTime);
        return p;
      };

      const roReadFile = makeImg('ro_read_file.png', 1);
      const roListDir = makeImg('ro_list_dir.png', 2);
      const roBatchSearch = makeImg('ro_batch_search.png', 3);
      const roCallMcp = makeImg('ro_call_mcp.png', 4);
      const roQueueFirst = makeImg('ro_queue_first.png', 5);
      const rwRunCmd = makeImg('rw_run_cmd.png', 6);

      const transcriptPath = path.join(brainRoot, '.system_generated', 'logs', 'transcript.jsonl');
      fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            timestamp: turnStartIso,
            content: '检查目录并生成图',
          }),
          JSON.stringify({
            role: 'assistant',
            tool_calls: [
              { id: 'c_rf', name: 'read_file', args: { Path: '/tmp/notes.md' } },
              {
                id: 'c_mcp',
                name: 'call_mcp_tool',
                args: { ServerName: 'agy-fast_fast', ToolName: 'batch_search' },
              },
            ],
          }),
          JSON.stringify({
            type: 'TOOL_RESPONSE',
            tool_call_id: 'c_rf',
            content: `Referenced ${roReadFile}`,
          }),
          JSON.stringify({
            role: 'tool',
            name: 'list_dir',
            content: `Found ${roListDir}`,
          }),
          JSON.stringify({
            role: 'tool',
            tool_name: 'mcp_agy-fast_fast_batch_search',
            content: `Hit ${roBatchSearch}`,
          }),
          JSON.stringify({
            type: 'TOOL_RESPONSE',
            tool_call_id: 'c_mcp',
            content: `Search result ${roCallMcp}`,
          }),
          JSON.stringify({
            role: 'assistant',
            tool_calls: [
              { name: 'read_file', args: { Path: '/tmp/other.md' } },
              { name: 'run_command', args: { CommandLine: 'python3 plot.py' } },
            ],
          }),
          JSON.stringify({
            role: 'tool',
            content: `Inspected ${roQueueFirst}`,
          }),
          JSON.stringify({
            role: 'tool',
            content: `Saved ${rwRunCmd}`,
          }),
        ].join('\n'),
        'utf8'
      );

      const res = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'Stop',
          terminationReason: 'NO_TOOL_CALL',
          transcriptPath,
          calledOpenEnkyklios: true,
        }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(res.status, 0);
      assert.deepEqual(JSON.parse(res.stdout.trim()), { decision: 'allow' });

      const copied = fs.readdirSync(visualsDir).filter((f) => !f.endsWith('.tmp'));
      assert.equal(copied.length, 1, `expected only rw_run_cmd.png, got: ${copied.join(', ')}`);
      assert.match(copied[0], /rw_run_cmd\.png$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('commitLearningUpdate node matching & auto-create', () => {
  it('fuzzy-matches existing nodes by title when nodeId misses, auto-creates and activates new chapter when autoCreateIfMissing=true, and warns when unmatched', () => {
    const dir = makeTempDir('enkyklios-node-match-');
    try {
      const store = new StoreManager(dir);
      const { domain } = store.switchOrCreateDomain({
        action: 'create',
        name: '线性代数',
        archetype: 'formal-deductive',
      });
      store.saveLearningPlan({
        kind: 'decomposition',
        domainId: domain.id,
        payload: {
          nodes: [
            {
              id: 'la-n1',
              title: '第1章 矩阵乘法与线性变换',
              phase: 1,
              stageKind: 'intuition',
              status: 'learning',
              masteryLevel: 2,
            },
            {
              id: 'la-n2',
              title: '第2章 行列式几何意义',
              phase: 1,
              stageKind: 'model',
              status: 'todo',
              masteryLevel: 0,
            },
          ],
        },
      });

      // 1. Missing nodeId + fuzzy title matches existing node
      const fuzzyRes = store.commitLearningUpdate({
        domainId: domain.id,
        nodeUpdates: [
          {
            nodeId: 'wrong-id-999',
            title: '矩阵乘法线性变换',
            masteryLevel: 4,
            status: 'mastered',
            notes: '已吃透列向量视角',
          },
        ],
      });
      assert.equal(fuzzyRes.updatedNodes, 1);
      const afterFuzzy = store.load().domains.find((d) => d.id === domain.id)!;
      const n1 = afterFuzzy.nodes.find((n) => n.id === 'la-n1')!;
      assert.equal(n1.masteryLevel, 4);
      assert.equal(n1.status, 'mastered');
      assert.equal(n1.notes, '已吃透列向量视角');
      assert.ok((fuzzyRes.warnings as string[]).some((w) => w.includes('模糊关联')));

      // Set n1 back to learning so we can verify auto-create switches active node
      store.commitLearningUpdate({
        domainId: domain.id,
        nodeUpdates: [{ nodeId: 'la-n1', status: 'learning' }],
      });

      // 2. Unmatched without autoCreateIfMissing -> updatedNodes=0 + warning
      const missRes = store.commitLearningUpdate({
        domainId: domain.id,
        nodeUpdates: [{ nodeId: 'nonexistent-ch9', title: '奇异值分解 SVD', masteryLevel: 3 }],
      });
      assert.equal(missRes.updatedNodes, 0);
      assert.ok((missRes.warnings as string[]).some((w) => w.includes('autoCreateIfMissing')));

      // 3. Unmatched with autoCreateIfMissing=true -> creates node, switches active node, updates board mainline
      const createRes = store.commitLearningUpdate({
        domainId: domain.id,
        nodeUpdates: [
          {
            nodeId: 'la-svd',
            title: '奇异值分解 SVD',
            phase: 2,
            stageKind: 'formal',
            autoCreateIfMissing: true,
            masteryLevel: 3,
            notes: '学完两小时，几何缩放旋转',
          },
        ],
      });
      assert.equal(createRes.updatedNodes, 1);
      assert.equal(createRes.createdNodes, 1);
      assert.equal(createRes.activeNodeId, 'la-svd');

      const afterCreate = store.load().domains.find((d) => d.id === domain.id)!;
      assert.equal(afterCreate.nodes.length, 3);
      assert.equal(afterCreate.nodes.find((n) => n.id === 'la-n1')?.status, 'needs-review');
      const created = afterCreate.nodes.find((n) => n.id === 'la-svd')!;
      assert.equal(created.title, '奇异值分解 SVD');
      assert.equal(created.phase, 2);
      assert.equal(created.stageKind, 'formal');
      assert.equal(created.status, 'learning');
      assert.equal(created.masteryLevel, 3);
      assert.equal(created.notes, '学完两小时，几何缩放旋转');

      // 4. Direct ensureNode helper is idempotent when called again with same title
      const ensuredAgain = store.ensureNode({
        domainId: domain.id,
        title: '奇异值分解 SVD',
      });
      assert.equal(ensuredAgain.created, false);
      assert.equal(ensuredAgain.node.id, 'la-svd');
      assert.equal(store.load().domains.find((d) => d.id === domain.id)!.nodes.length, 3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to fuzzy title matching using trimmed nodeId when title is omitted and emits fallback warning', () => {
    const dir = makeTempDir('enkyklios-nodeid-fallback-');
    try {
      const store = new StoreManager(dir);
      const { domain } = store.switchOrCreateDomain({
        action: 'create',
        name: '线性代数',
        archetype: 'formal-deductive',
      });
      store.saveLearningPlan({
        kind: 'decomposition',
        domainId: domain.id,
        payload: {
          nodes: [
            {
              id: 'la-n1',
              title: '第1章 矩阵乘法与线性变换',
              phase: 1,
              stageKind: 'intuition',
              status: 'learning',
              masteryLevel: 2,
            },
          ],
        },
      });

      const res = store.commitLearningUpdate({
        domainId: domain.id,
        nodeUpdates: [
          {
            nodeId: '  矩阵乘法与线性变换  ',
            masteryLevel: 3,
            notes: '兜底命中',
          },
        ],
      });

      assert.equal(res.updatedNodes, 1);
      assert.deepEqual(res.matchedNodes, [
        {
          requestedId: '矩阵乘法与线性变换',
          resolvedId: 'la-n1',
          matchedBy: 'title',
        },
      ]);
      assert.ok((res.warnings as string[]).some((w) => w.includes('按标题兜底')));

      const n1 = store.load().domains.find((d) => d.id === domain.id)!.nodes.find((n) => n.id === 'la-n1')!;
      assert.equal(n1.masteryLevel, 3);
      assert.equal(n1.status, 'learning');
      assert.equal(n1.notes, '兜底命中');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-promotes status to mastered when masteryLevel >= 4 without explicit status, while respecting explicit status', () => {
    const dir = makeTempDir('enkyklios-auto-mastered-');
    try {
      const store = new StoreManager(dir);
      const { domain } = store.switchOrCreateDomain({
        action: 'create',
        name: '线性代数',
        archetype: 'formal-deductive',
      });
      store.saveLearningPlan({
        kind: 'decomposition',
        domainId: domain.id,
        payload: {
          nodes: [
            {
              id: 'la-n1',
              title: '第1章 矩阵乘法与线性变换',
              phase: 1,
              stageKind: 'intuition',
              status: 'learning',
              masteryLevel: 2,
            },
            {
              id: 'la-n2',
              title: '第2章 行列式几何意义',
              phase: 1,
              stageKind: 'model',
              status: 'learning',
              masteryLevel: 2,
            },
          ],
        },
      });

      const res = store.commitLearningUpdate({
        domainId: domain.id,
        nodeUpdates: [
          { nodeId: 'la-n1', masteryLevel: 4 },
          { nodeId: 'la-n2', masteryLevel: 5, status: 'needs-review' },
        ],
      });

      assert.equal(res.updatedNodes, 2);
      const nodes = store.load().domains.find((d) => d.id === domain.id)!.nodes;
      const n1 = nodes.find((n) => n.id === 'la-n1')!;
      const n2 = nodes.find((n) => n.id === 'la-n2')!;
      assert.equal(n1.masteryLevel, 4);
      assert.equal(n1.status, 'mastered');
      assert.equal(n2.masteryLevel, 5);
      assert.equal(n2.status, 'needs-review');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists normalized videoRef on board notes and preserves it when pinning tricks', () => {
    const dir = makeTempDir('enkyklios-videoref-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const domainId = 'domain-linear-algebra';

      store.commitLearningUpdate({
        domainId,
        boardUpdate: {
          notes: [
            {
              kind: 'trick',
              title: '矩阵乘法几何直觉',
              content: '矩阵每一列就是基向量落点',
              videoRef: {
                bvid: 'https://www.bilibili.com/video/BV1ys411472E/?p=3',
                page: 3,
                startSec: 125.8,
                endSec: 210,
                title: '线性代数的本质',
                author: '3Blue1Brown',
              },
            },
            {
              kind: 'concept',
              title: '无效引用应被丢弃',
              content: '测试无效 bvid',
              videoRef: { bvid: 'invalid', startSec: -5 },
            },
          ],
        },
      });
      store.commitLearningUpdate({
        domainId,
        boardUpdate: {
          addNote: {
            kind: 'step',
            title: '追问片段',
            content: '顺着原视频基向量旋转看',
            videoRef: { bvid: 'BV1ys411472E', startSec: 60 },
          },
        },
      });

      const notes = store.load().domains.find((d) => d.id === domainId)!.teachingBoard!.notes!;
      assert.equal(notes.length, 3);
      assert.deepEqual(notes[0].videoRef, {
        bvid: 'BV1ys411472E',
        page: 3,
        startSec: 125,
        endSec: 210,
        title: '线性代数的本质',
        author: '3Blue1Brown',
      });
      assert.equal(notes[1].videoRef, undefined);
      assert.deepEqual(notes[2].videoRef, { bvid: 'BV1ys411472E', startSec: 60 });

      const saved = store.saveTrick({
        domainId,
        title: '原片口诀卡',
        oneLiner: '先看面积缩放',
        videoRef: { bvid: 'BV1ys411472E', page: 2, startSec: 95, author: '3Blue1Brown' },
      });
      const pinned = store.pinTrickToBoard({ domainId, trickId: saved.trick.id });
      assert.deepEqual(pinned.note.videoRef, {
        bvid: 'BV1ys411472E',
        page: 2,
        startSec: 95,
        author: '3Blue1Brown',
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Problem Coverage Map', () => {
  it('merges/deduplicates problem_map items, strips spoilers, updates status/errorReason, computes coverage & practiceCue, and manages board loading', () => {
    const dir = makeTempDir('enkyklios-pm-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: false });
      const created = store.saveLearningPlan({
        kind: 'domain',
        payload: {
          name: '微积分',
          archetype: 'formal-deductive',
        },
      });
      const domainId = String(created.domainId);
      store.saveLearningPlan({
        kind: 'decomposition',
        domainId,
        payload: {
          nodes: [
            {
              id: 'calc-n1',
              title: '导数的几何直觉',
              phase: 1,
              stageKind: 'intuition',
              difficultyKind: 'core-hard',
              status: 'todo',
              masteryLevel: 0,
            },
            {
              id: 'calc-n2',
              title: '链式法则',
              phase: 2,
              stageKind: 'formal',
              difficultyKind: 'core-hard',
              status: 'todo',
              masteryLevel: 0,
            },
          ],
        },
      });

      // 1. Fresh todo node -> practiceCue.shouldPractice === false
      const ctxFresh = store.buildModelContext(domainId);
      const freshDomain = ctxFresh.activeDomain as {
        problemCoverage: { total: number; solved: number; needsReview: number };
        practiceCue: { shouldPractice: boolean };
      };
      assert.deepEqual(freshDomain.problemCoverage, { total: 0, solved: 0, needsReview: 0 });
      assert.equal(freshDomain.practiceCue.shouldPractice, false);

      // 2. Teach core concept via board notes (no problems yet) -> practiceCue.shouldPractice === true
      store.commitLearningUpdate({
        domainId,
        boardUpdate: {
          mainlineNodeId: 'calc-n1',
          notes: [
            { kind: 'concept', title: '局部线性化', content: '放大看曲线就是直线' },
            { kind: 'formula', title: '导数定义', content: "$f'(x)=\\lim_{h\\to 0}\\frac{f(x+h)-f(x)}{h}$" },
          ],
        },
      });
      const ctxTaughtNoProb = store.buildModelContext(domainId);
      const taughtNoProb = ctxTaughtNoProb.activeDomain as {
        practiceCue: { shouldPractice: boolean; reason?: string; targetNodeId?: string };
      };
      assert.equal(taughtNoProb.practiceCue.shouldPractice, true);
      assert.equal(taughtNoProb.practiceCue.targetNodeId, 'calc-n1');
      assert.match(taughtNoProb.practiceCue.reason ?? '', /solved=0/);

      // 3. Batch insert problem_map via top-level items (including extra answer/explanation that must be stripped)
      const plan1 = store.saveLearningPlan({
        kind: 'problem_map',
        domainId,
        items: [
          {
            id: 'pm-1',
            nodeId: 'calc-n1',
            conceptTag: '切线斜率',
            title: '求抛物线在 x=2 的切线斜率',
            source: 'textbook',
            prompt: '已知 $f(x)=x^2$，求 $x=2$ 处的瞬时变化率。',
            answer: '4',
            explanation: 'SECRET_EXPLANATION',
          },
          {
            id: 'pm-2',
            nodeId: 'calc-n2',
            conceptTag: '链式法则',
            title: '复合函数 sin(x^2) 求导',
            source: 'past_exam',
            prompt: '求 $\\frac{d}{dx}\\sin(x^2)$。',
          },
        ],
      }) as { addedProblemIds: string[]; updatedProblemIds: string[]; dedupedCount: number; totalProblems: number };
      assert.deepEqual(plan1.addedProblemIds, ['pm-1', 'pm-2']);
      assert.equal(plan1.totalProblems, 2);

      // Verify spoilers stripped from persisted store
      const persisted = store.load().domains.find((d) => d.id === domainId)!.problemMap!;
      assert.equal('answer' in persisted[0], false);
      assert.equal('explanation' in persisted[0], false);

      // 4. Mark pm-1 wrong via isCorrect: false + errorReason
      const updWrong = store.commitLearningUpdate({
        domainId,
        problemUpdates: [
          { id: 'pm-1', isCorrect: false, errorReason: '忘了乘 h→0 约分' },
          { id: 'nonexistent-pm', status: 'solved' },
        ],
      });
      assert.equal(updWrong.updatedProblems, 1);
      assert.ok((updWrong.warnings as string[]).some((w) => w.includes('nonexistent-pm')));

      // 5. Merge/dedup via payload.items (case/whitespace insensitive) must preserve status/attempts/lastErrorReason
      const plan2 = store.saveLearningPlan({
        kind: 'problem_map',
        domainId,
        payload: {
          items: [
            {
              conceptTag: '  切线斜率 ',
              title: '求抛物线在 X=2 的切线斜率',
              source: 'homework',
              prompt: '更新后的题干描述：$f(x)=x^2$ 在 $x=2$ 的切线斜率。',
            },
            {
              id: 'pm-3',
              nodeId: 'calc-n1',
              conceptTag: '导数定义',
              title: '用极限求 1/x 导数',
              source: 'video',
              prompt: '用定义求 $1/x$ 在 $x=1$ 处的导数。',
            },
          ],
        },
      }) as { addedProblemIds: string[]; updatedProblemIds: string[]; dedupedCount: number; totalProblems: number };
      assert.deepEqual(plan2.addedProblemIds, ['pm-3']);
      assert.deepEqual(plan2.updatedProblemIds, ['pm-1']);
      assert.equal(plan2.dedupedCount, 1);
      assert.equal(plan2.totalProblems, 3);

      const afterDedup = store.load().domains.find((d) => d.id === domainId)!.problemMap!;
      const pm1 = afterDedup.find((p) => p.id === 'pm-1')!;
      assert.equal(pm1.status, 'needs_review');
      assert.equal(pm1.attempts, 1);
      assert.equal(pm1.lastErrorReason, '忘了乘 h→0 约分');
      assert.equal(pm1.source, 'homework');
      assert.match(pm1.prompt, /更新后的题干描述/);

      // 6. Check coverage prioritization & practiceCue with problems
      const ctxWithProbs = store.buildModelContext(domainId);
      const activeWithProbs = ctxWithProbs.activeDomain as {
        problemCoverage: {
          total: number;
          solved: number;
          needsReview: number;
          nextRecommended?: { id: string; conceptTag: string; title: string };
        };
        practiceCue: {
          shouldPractice: boolean;
          reason?: string;
          recommendedProblemId?: string;
        };
      };
      assert.equal(activeWithProbs.problemCoverage.total, 3);
      assert.equal(activeWithProbs.problemCoverage.solved, 0);
      assert.equal(activeWithProbs.problemCoverage.needsReview, 1);
      // pm-1 is active node + needs_review -> beats pm-3 (todo) and pm-2 (other node)
      assert.equal(activeWithProbs.problemCoverage.nextRecommended?.id, 'pm-1');
      assert.equal(activeWithProbs.practiceCue.shouldPractice, true);
      assert.match(activeWithProbs.practiceCue.reason ?? '', /0\/2/);
      assert.equal(activeWithProbs.practiceCue.recommendedProblemId, 'pm-1');

      // 7. loadProblemToBoard preserves notes & advances todo -> in_progress (beats needs_review)
      const loaded = store.loadProblemToBoard({ domainId, problemId: 'pm-3' });
      assert.equal(loaded.loaded, true);
      assert.equal(loaded.problem.status, 'in_progress');
      assert.equal(loaded.activeProblem.problemId, 'pm-3');
      const boardAfterLoad = store.load().domains.find((d) => d.id === domainId)!.teachingBoard!;
      assert.equal(boardAfterLoad.notes?.length, 2);
      assert.equal(boardAfterLoad.activeProblem?.problemId, 'pm-3');

      const ctxInProgress = store.buildModelContext(domainId);
      assert.equal(
        (ctxInProgress.activeDomain as { problemCoverage: { nextRecommended?: { id: string } } })
          .problemCoverage.nextRecommended?.id,
        'pm-3'
      );

      // 8. Solve pm-3 via commitLearningUpdate(isCorrect: true) -> practiceCue flips false
      store.commitLearningUpdate({
        domainId,
        problemUpdates: [{ id: 'pm-3', isCorrect: true }],
      });
      const ctxSolved = store.buildModelContext(domainId);
      const activeSolved = ctxSolved.activeDomain as {
        problemCoverage: { total: number; solved: number; needsReview: number };
        practiceCue: { shouldPractice: boolean };
      };
      assert.equal(activeSolved.problemCoverage.solved, 1);
      assert.equal(activeSolved.practiceCue.shouldPractice, false);

      // 9. UI updateProblemStatus & deleteProblemMapItem & markdown report
      const updUi = store.updateProblemStatus({
        domainId,
        problemId: 'pm-2',
        status: 'solved',
      });
      assert.equal(updUi.problem.status, 'solved');
      assert.equal(updUi.problem.attempts, 1);

      const report = store.exportReport('active', domainId);
      assert.match(report, /考点题库覆盖（已打穿 2\/3）/);

      const del = store.deleteProblemMapItem({ domainId, problemId: 'pm-2' });
      assert.equal(del.deleted, true);
      assert.equal(del.totalProblems, 2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Concept Map & Node Backbone Linkage', () => {
  it('writes conceptMap via domain/concept_map/decomposition, preserves node tier/parentConceptId, and returns parentConcept in context', () => {
    const dir = makeTempDir('enkyklios-cm-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      // Demo seed includes linear algebra conceptMap
      const demoCtx = store.buildModelContext('domain-linear-algebra');
      const demoActive = demoCtx.activeDomain as {
        conceptMap: { oneLiner: string; coreConcepts: Array<{ id: string; name: string }> } | null;
        parentConcept: string | null;
        roadmap: Array<{ id: string; tier?: string; parentConceptId?: string; parentConcept?: string }>;
      };
      assert.ok(demoActive.conceptMap);
      assert.ok(demoActive.conceptMap.oneLiner.length > 0);
      assert.equal(demoActive.conceptMap.coreConcepts.length, 5);
      // Demo active node is la-n4 (learning) -> la-c4 (逆矩阵与秩)
      assert.equal(demoActive.parentConcept, '逆矩阵与秩');
      const laN2 = demoActive.roadmap.find((n) => n.id === 'la-n2');
      assert.equal(laN2?.tier, 'core');
      assert.equal(laN2?.parentConceptId, 'la-c2');
      assert.equal(laN2?.parentConcept, '矩阵变换');

      // 1. Create domain with inline conceptMap
      const created = store.saveLearningPlan({
        kind: 'domain',
        payload: {
          name: '微积分入门',
          archetype: 'formal-deductive',
          conceptMap: {
            oneLiner: '先切碎求瞬时变化率，再拼起来求累积总量。',
            coreConcepts: [
              { id: 'c-lim', name: '极限', summary: '逼近但不一定要抵达的值。', relations: [{ to: 'c-der', label: '差商逼近' }] },
              { id: 'c-der', name: '导数', summary: '瞬时变化率与切线斜率。', relations: [{ to: 'c-int', label: '逆运算' }] },
              { id: 'c-int', name: '积分', summary: '无限细切再求和的累积量。' },
            ],
          },
        },
      });
      const domainId = String(created.domainId);
      assert.equal(created.coreConceptsCount, 3);

      // 2. Update conceptMap via kind="concept_map" (also deduplicates ids and trims empty relations)
      const updatedMap = store.saveLearningPlan({
        kind: 'concept_map',
        domainId,
        payload: {
          oneLiner: '用极限搭桥，连起局部斜率（导数）与整体面积（积分）。',
          coreConcepts: [
            { id: 'c-lim', name: '极限', summary: '无限逼近的工具。', relations: [{ to: 'c-der', label: '定义' }, { to: '', label: '忽略' }] },
            { id: 'c-lim', name: '重复ID会被去重', summary: 'dup' },
            { id: 'c-der', name: '导数', summary: '局部变化率。', relations: [{ to: 'c-int', label: '微积分基本定理' }] },
            { id: 'c-int', name: '积分', summary: '全局累积面积。' },
          ],
        },
      });
      assert.equal(updatedMap.coreConceptsCount, 3);

      // 3. Decomposition nodes persist tier and parentConceptId
      store.saveLearningPlan({
        kind: 'decomposition',
        domainId,
        payload: {
          nodes: [
            {
              id: 'calc-n1',
              title: '导数的几何意义',
              phase: 1,
              stageKind: 'intuition',
              tier: 'core',
              parentConceptId: 'c-der',
              status: 'learning',
              dependsOn: [],
              difficultyKind: 'easy-once-seen',
            },
            {
              id: 'calc-n2',
              title: '链式法则速记',
              phase: 2,
              stageKind: 'formal',
              tier: 'derived',
              parentConceptId: 'c-der',
              status: 'todo',
              dependsOn: ['calc-n1'],
              difficultyKind: 'core-hard',
            },
          ],
        },
      });

      const ctx = store.buildModelContext(domainId);
      const active = ctx.activeDomain as {
        conceptMap: { oneLiner: string; coreConcepts: Array<{ id: string; relations?: Array<{ to: string; label: string }> }> };
        parentConcept: string | null;
        roadmap: Array<{ id: string; tier?: string; parentConceptId?: string; parentConcept?: string }>;
      };
      assert.equal(active.conceptMap.oneLiner, '用极限搭桥，连起局部斜率（导数）与整体面积（积分）。');
      assert.equal(active.conceptMap.coreConcepts[0].relations?.length, 1);
      assert.equal(active.parentConcept, '导数');
      const n2 = active.roadmap.find((n) => n.id === 'calc-n2');
      assert.equal(n2?.tier, 'derived');
      assert.equal(n2?.parentConceptId, 'c-der');
      assert.equal(n2?.parentConcept, '导数');

      // 4. commitLearningUpdate can set/update tier & parentConceptId
      store.commitLearningUpdate({
        domainId,
        nodeUpdates: [{ nodeId: 'calc-n2', tier: 'core', parentConceptId: 'c-int' }],
      });
      const afterCommit = store.buildModelContext(domainId).activeDomain as {
        roadmap: Array<{ id: string; tier?: string; parentConceptId?: string; parentConcept?: string }>;
      };
      const n2After = afterCommit.roadmap.find((n) => n.id === 'calc-n2');
      assert.equal(n2After?.tier, 'core');
      assert.equal(n2After?.parentConceptId, 'c-int');
      assert.equal(n2After?.parentConcept, '积分');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists sprintMode via app_save_profile and surfaces sprintModeHint in get_learning_context', async () => {
    const dir = makeTempDir('enkyklios-sprint-mode-');
    try {
      const store = new StoreManager(dir);
      const initial = store.load();
      assert.equal(initial.profile.sprintMode, false);

      const offCtxRes = await handleToolCall(store, 'get_learning_context', {});
      const offCtx = offCtxRes.structuredContent as {
        sprintMode: boolean;
        sprintModeHint?: string;
        profile: { sprintMode: boolean };
      };
      assert.equal(offCtx.sprintMode, false);
      assert.equal(offCtx.profile.sprintMode, false);
      assert.equal(offCtx.sprintModeHint, undefined);

      // Enable sprintMode via app_save_profile
      const enableRes = await handleToolCall(store, 'app_save_profile', {
        profile: { sprintMode: true },
      });
      assert.ok(!enableRes.isError);
      assert.equal(store.load().profile.sprintMode, true);

      // Saving focusProfile should preserve timeMode
      await handleToolCall(store, 'app_save_profile', {
        profile: { focusProfile: { focusBlockMinutes: 20 } },
      });
      assert.equal(store.load().profile.focusProfile.timeMode, 'flexible');
      assert.equal(store.load().profile.focusProfile.focusBlockMinutes, 20);
      assert.equal(store.load().profile.sprintMode, true);

      const onCtxRes = await handleToolCall(store, 'get_learning_context', {});
      const onCtx = onCtxRes.structuredContent as {
        sprintMode: boolean;
        sprintModeHint?: string;
        profile: { sprintMode: boolean };
      };
      assert.equal(onCtx.sprintMode, true);
      assert.equal(onCtx.profile.sprintMode, true);
      assert.ok(typeof onCtx.sprintModeHint === 'string' && onCtx.sprintModeHint.includes('2–3 句'));

      // Disable sprintMode again and confirm sprintModeHint is omitted
      await handleToolCall(store, 'app_save_profile', {
        profile: { sprintMode: false },
      });
      const offAgainCtxRes = await handleToolCall(store, 'get_learning_context', {});
      const offAgainCtx = offAgainCtxRes.structuredContent as {
        sprintMode: boolean;
        sprintModeHint?: string;
      };
      assert.equal(offAgainCtx.sprintMode, false);
      assert.equal(offAgainCtx.sprintModeHint, undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('covers review regression fixes: nodeId-as-title fallback, auto-mastered, videoRef passthrough, stop-hook read-only isolation, practiceCue isolation, and errorReason cleanup', () => {
    const dir = makeTempDir('enkyklios-review-fixes-');
    try {
      const store = new StoreManager(dir);
      const created = store.saveLearningPlan({
        kind: 'domain',
        payload: { name: '概率论', archetype: 'formal-deductive' },
      });
      const domainId = String(created.domainId);
      store.saveLearningPlan({
        kind: 'decomposition',
        domainId,
        payload: {
          nodes: [
            { id: 'prob-n1', title: '条件概率与贝叶斯定理', phase: 1, stageKind: 'intuition', difficultyKind: 'core-hard', status: 'learning', masteryLevel: 2 },
            { id: 'prob-n2', title: '期望与方差', phase: 2, stageKind: 'formal', difficultyKind: 'core-hard', status: 'todo', masteryLevel: 0 },
          ],
        },
      });

      // 1. nodeId mis-populated with fuzzy title (no title field) + masteryLevel >= 4 auto-sets mastered
      const fuzzyRes = store.commitLearningUpdate({
        domainId,
        nodeUpdates: [{ nodeId: '贝叶斯定理', masteryLevel: 4 }],
      });
      assert.equal(fuzzyRes.updatedNodes, 1);
      assert.ok((fuzzyRes.warnings as string[]).some((w) => w.includes('按标题兜底')));
      const n1After = store.load().domains.find((d) => d.id === domainId)!.nodes.find((n) => n.id === 'prob-n1')!;
      assert.equal(n1After.status, 'mastered');

      // 2. autoCreateIfMissing with masteryLevel >= 4 sets status to mastered
      store.commitLearningUpdate({
        domainId,
        nodeUpdates: [{ title: '中心极限定理', autoCreateIfMissing: true, masteryLevel: 5 }],
      });
      const n3After = store.load().domains.find((d) => d.id === domainId)!.nodes.find((n) => n.title === '中心极限定理')!;
      assert.equal(n3After.status, 'mastered');

      // 3. syncActiveNodeToBoard preserves videoRef on matching trick
      const ref = { bvid: 'BV1ANyAzkEfX', page: 1, startSec: 255, title: '贝叶斯直觉' };
      store.saveTrick({
        domainId,
        nodeId: 'prob-n1',
        kind: 'analogy',
        title: '缩小样本空间',
        oneLiner: '条件概率就是把分母缩小到已知事件',
        videoRef: ref,
      });
      store.syncActiveNodeToBoard(domainId, 'prob-n1');
      const boardAfterSync = store.load().domains.find((d) => d.id === domainId)!.teachingBoard!;
      assert.deepEqual(boardAfterSync.notes?.[0]?.videoRef, ref);

      // 4. stop-safeguard preserves videoRef on captured draft tricks & ignores read-only TOOL_RESPONSE brain images
      const brainDir = path.join(dir, 'brain', 'cid-ro-test');
      fs.mkdirSync(brainDir, { recursive: true });
      const roImg = path.join(brainDir, 'ro_only.png');
      fs.writeFileSync(roImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const transcriptPath = path.join(brainDir, 'transcript.jsonl');
      const nowMs = Date.now();
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({ type: 'USER_INPUT', timestamp: new Date(nowMs - 1000).toISOString(), content: '看看这张图' }),
          JSON.stringify({
            role: 'assistant',
            tool_calls: [{ id: 'call_ro_1', name: 'read_file', args: { Path: roImg } }],
          }),
          JSON.stringify({
            type: 'TOOL_RESPONSE',
            tool_call_id: 'call_ro_1',
            content: `Read image ${roImg}`,
          }),
        ].join('\n'),
        'utf8'
      );
      const hookRun = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ transcriptPath, calledOpenEnkyklios: true }),
        env: { ...process.env, PLUGIN_DATA: dir, ENKYKLIOS_DATA_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(hookRun.status, 0);
      const visualsDir = path.join(dir, 'visuals');
      const copiedFiles = fs.existsSync(visualsDir) ? fs.readdirSync(visualsDir) : [];
      assert.equal(copiedFiles.length, 0);
      const draftTrick = store
        .load()
        .domains.find((d) => d.id === domainId)!
        .tricks?.find((t) => t.status === 'draft');
      // Capture test: replace trick note oneLiner so it isn't deduped against saved trick
      store.commitLearningUpdate({
        domainId,
        boardUpdate: {
          notes: [
            {
              kind: 'trick',
              title: '草稿口诀',
              content: '先验乘似然再归一',
              videoRef: ref,
            },
          ],
        },
      });
      assert.equal(draftTrick, undefined);
      const hookRun2 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ calledOpenEnkyklios: true }),
        env: { ...process.env, PLUGIN_DATA: dir, ENKYKLIOS_DATA_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(hookRun2.status, 0);
      const capturedDraft = store
        .load()
        .domains.find((d) => d.id === domainId)!
        .tricks?.find((t) => t.status === 'draft' && t.title === '草稿口诀');
      assert.deepEqual(capturedDraft?.videoRef, ref);

      // Invalid bvid on board note must be dropped by stop-safeguard captureDraftTricks
      store.mutate((s) => {
        const d = s.domains.find((dom) => dom.id === domainId)!;
        d.teachingBoard = {
          notes: [
            {
              id: 'bad-vid-note',
              kind: 'trick',
              title: '非法视频口诀',
              content: '正则收紧测试口诀内容',
              videoRef: { bvid: 'not-a-bvid', startSec: 12 },
              createdAt: new Date().toISOString(),
            },
          ],
          visuals: [],
          updatedAt: new Date().toISOString(),
        };
      });
      const hookRunBadVid = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ calledOpenEnkyklios: true }),
        env: { ...process.env, PLUGIN_DATA: dir, ENKYKLIOS_DATA_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(hookRunBadVid.status, 0);
      const capturedBadVidDraft = store
        .load()
        .domains.find((d) => d.id === domainId)!
        .tricks?.find((t) => t.status === 'draft' && t.title === '非法视频口诀');
      assert.ok(capturedBadVidDraft);
      assert.equal(capturedBadVidDraft?.videoRef, undefined);

      // 5. computePracticeCue not suppressed on prob-n2 when only prob-n1 has a solved problem
      store.saveLearningPlan({
        kind: 'problem_map',
        domainId,
        items: [
          { id: 'pr-1', nodeId: 'prob-n1', conceptTag: '贝叶斯', title: '例题1', status: 'solved', prompt: '求后验' },
          { id: 'pr-2', nodeId: 'prob-n1', conceptTag: '条件概率', title: '例题2', status: 'needs_review', lastErrorReason: '分母漏项', prompt: '求条件概率' },
        ],
      });
      // Switch active learning node to prob-n2 (no bound problems) with board notes explaining it
      store.commitLearningUpdate({
        domainId,
        nodeUpdates: [{ nodeId: 'prob-n2', status: 'learning', masteryLevel: 2 }],
        boardUpdate: {
          mainlineNodeId: 'prob-n2',
          notes: [
            { kind: 'concept', title: '期望', content: '加权平均' },
            { kind: 'formula', title: '方差', content: '$Var(X)=E[X^2]-E[X]^2$' },
          ],
        },
      });
      const n2Ctx = store.buildModelContext(domainId).activeDomain as {
        practiceCue: { shouldPractice: boolean; targetNodeId?: string; recommendedProblemId?: string };
      };
      assert.equal(n2Ctx.practiceCue.targetNodeId, 'prob-n2');
      assert.equal(n2Ctx.practiceCue.shouldPractice, true);
      assert.equal(n2Ctx.practiceCue.recommendedProblemId, 'pr-2');

      // 6. Marking needs_review problem as solved clears stale lastErrorReason
      store.commitLearningUpdate({
        domainId,
        problemUpdates: [{ id: 'pr-2', isCorrect: true }],
      });
      const pr2After = store.load().domains.find((d) => d.id === domainId)!.problemMap!.find((p) => p.id === 'pr-2')!;
      assert.equal(pr2After.status, 'solved');
      assert.equal(pr2After.lastErrorReason, undefined);

      // When all prob-n1 problems are solved and prob-n2 still has no bound problems,
      // prob-n2 practiceCue must stay true (no cross-node suppression)
      const n2CtxAllSolved = store.buildModelContext(domainId).activeDomain as {
        practiceCue: { shouldPractice: boolean; targetNodeId?: string };
      };
      assert.equal(n2CtxAllSolved.practiceCue.targetNodeId, 'prob-n2');
      assert.equal(n2CtxAllSolved.practiceCue.shouldPractice, true);

      // Once prob-n2 itself has a solved bound problem, practiceCue flips false
      store.saveLearningPlan({
        kind: 'problem_map',
        domainId,
        items: [
          {
            id: 'pr-3',
            nodeId: 'prob-n2',
            conceptTag: '期望',
            title: '例题3',
            prompt: '求离散随机变量期望',
          },
        ],
      });
      store.commitLearningUpdate({
        domainId,
        problemUpdates: [{ id: 'pr-3', isCorrect: true }],
      });
      const n2CtxOwnSolved = store.buildModelContext(domainId).activeDomain as {
        practiceCue: { shouldPractice: boolean; targetNodeId?: string };
      };
      assert.equal(n2CtxOwnSolved.practiceCue.targetNodeId, 'prob-n2');
      assert.equal(n2CtxOwnSolved.practiceCue.shouldPractice, false);

      // updateProblemStatus to 'solved' without errorReason clears stale lastErrorReason
      const pr2Reopened = store.updateProblemStatus({
        domainId,
        problemId: 'pr-2',
        status: 'needs_review',
        errorReason: '边界条件漏判',
      });
      assert.equal(pr2Reopened.problem.lastErrorReason, '边界条件漏判');
      const pr2ClearedByStatus = store.updateProblemStatus({
        domainId,
        problemId: 'pr-2',
        status: 'solved',
      });
      assert.equal(pr2ClearedByStatus.problem.status, 'solved');
      assert.equal(pr2ClearedByStatus.problem.lastErrorReason, undefined);

      // problemUpdates explicit status: 'solved' without errorReason also clears stale lastErrorReason
      store.updateProblemStatus({
        domainId,
        problemId: 'pr-2',
        status: 'needs_review',
        errorReason: '公式符号抄反',
      });
      store.commitLearningUpdate({
        domainId,
        problemUpdates: [{ id: 'pr-2', status: 'solved' }],
      });
      const pr2ClearedByExplicitStatus = store
        .load()
        .domains.find((d) => d.id === domainId)!
        .problemMap!.find((p) => p.id === 'pr-2')!;
      assert.equal(pr2ClearedByExplicitStatus.status, 'solved');
      assert.equal(pr2ClearedByExplicitStatus.lastErrorReason, undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Module A: Guilt-Free Warmup Ladder & Snooze', () => {
  it('advances [1, 3, 7, 15, 30] ladder, resets on wrong/needs_review, snoozes silently +2d, caps at <=2 with no overdueCount, and handles legacy data', () => {
    const dir = makeTempDir('enkyklios-mod-a-');
    try {
      const baseIso = '2026-12-01T08:00:00.000Z';
      let sched = onSolvedOrMastered({}, baseIso);
      assert.equal(sched.reviewIntervalDays, 1);
      sched = onSolvedOrMastered(sched, baseIso);
      assert.equal(sched.reviewIntervalDays, 3);
      sched = onSolvedOrMastered(sched, baseIso);
      assert.equal(sched.reviewIntervalDays, 7);
      sched = onSolvedOrMastered(sched, baseIso);
      assert.equal(sched.reviewIntervalDays, 15);
      sched = onSolvedOrMastered(sched, baseIso);
      assert.equal(sched.reviewIntervalDays, 30);
      sched = onSolvedOrMastered(sched, baseIso);
      assert.equal(sched.reviewIntervalDays, 30);

      const resetSched = onWrongOrNeedsReview(baseIso);
      assert.equal(resetSched.reviewIntervalDays, 1);
      assert.equal(resetSched.lastReviewedAt, baseIso);

      const store = new StoreManager(dir, { seedIfEmpty: false });
      const domRes = store.saveLearningPlan({
        kind: 'domain',
        payload: { name: '高等代数', archetype: 'formal-deductive' },
      });
      const domainId = String(domRes.domainId);
      store.saveLearningPlan({
        kind: 'decomposition',
        domainId,
        payload: {
          nodes: [
            {
              id: 'n-pre',
              title: '向量空间基',
              phase: 1,
              stageKind: 'intuition',
              difficultyKind: 'easy-once-seen',
              status: 'mastered',
              masteryLevel: 4,
              reviewIntervalDays: 3,
              nextReviewAt: '2020-01-01T00:00:00.000Z',
            },
            {
              id: 'n-active',
              title: '线性映射核与像',
              phase: 2,
              stageKind: 'formal',
              difficultyKind: 'core-hard',
              dependsOn: ['n-pre'],
              status: 'learning',
              masteryLevel: 1,
            },
            {
              id: 'n-old',
              title: '旧版无间隔节点',
              phase: 3,
              stageKind: 'model',
              difficultyKind: 'easy-once-seen',
              status: 'needs-review',
              masteryLevel: 2,
            },
          ],
        },
      });
      store.saveTrick({
        domainId,
        nodeId: 'n-pre',
        kind: 'mnemonic',
        title: '基向量三步看',
        oneLiner: '无关、张成、定维度',
      });
      store.saveLearningPlan({
        kind: 'problem_map',
        domainId,
        items: [
          {
            id: 'pm-pre',
            nodeId: 'n-pre',
            conceptTag: '基与维数',
            title: '判断一组向量是否为基',
            prompt: '检验三个向量是否线性无关。',
            status: 'solved',
          },
          {
            id: 'pm-slip',
            nodeId: 'n-old',
            conceptTag: '同构',
            title: '同构映射判定',
            prompt: '证明维数相同则同构。',
            status: 'needs_review',
            lastErrorReason: '漏写双射',
          },
        ],
      });

      // Set pm-pre due in the past so both pm-pre (prerequisite) and pm-slip qualify
      store.mutate((s) => {
        const d = s.domains.find((item) => item.id === domainId)!;
        d.problemMap![0].nextReviewAt = '2020-01-01T00:00:00.000Z';
      });

      // updateProblemStatus exercises ladder reset & upgrade
      const pSolved = store.updateProblemStatus({ domainId, problemId: 'pm-pre', status: 'solved' });
      assert.equal(pSolved.problem.reviewIntervalDays, 1);
      const pWrong = store.updateProblemStatus({ domainId, problemId: 'pm-pre', status: 'needs_review', errorReason: '忘了验证张成' });
      assert.equal(pWrong.problem.reviewIntervalDays, 1);
      // Force due again and test ladder across updateNode / commitLearningUpdate / submitQuizAnswer / logDrill
      store.mutate((s) => {
        const d = s.domains.find((item) => item.id === domainId)!;
        const pmPre = d.problemMap!.find((p) => p.id === 'pm-pre')!;
        pmPre.nextReviewAt = '2020-01-01T00:00:00.000Z';
        d.quizzes.push({
          id: 'q-mod-a',
          type: 'mcq',
          nodeId: 'n-pre',
          question: '基向量需要满足？',
          options: ['A. 线性无关且张成', 'B. 全为零'],
          answer: 'A',
          explanation: '定义',
          userAttempts: [],
        });
        d.drills.push({
          id: 'd-mod-a',
          nodeId: 'n-pre',
          title: '基速判',
          targetSkill: '判无关',
          steps: ['排成矩阵'],
          setsOrDuration: '3m',
          regression: '',
          progression: '',
          selfCheckRubric: ['无误'],
          logs: [],
        });
      });

      const uNode = store.updateNode({ domainId, nodeId: 'n-pre', masteryLevel: 5 });
      assert.equal(uNode.node.reviewIntervalDays, 7);
      const cNode = store.commitLearningUpdate({
        domainId,
        nodeUpdates: [{ nodeId: 'n-pre', masteryLevel: 5, status: 'mastered' }],
      });
      assert.equal(cNode.updatedNodes, 1);
      assert.equal(
        store.load().domains.find((d) => d.id === domainId)!.nodes.find((n) => n.id === 'n-pre')!.reviewIntervalDays,
        15
      );
      const qRes = store.submitQuizAnswer({ domainId, quizId: 'q-mod-a', userAnswer: 'A' });
      assert.equal(qRes.node?.reviewIntervalDays, 30);
      store.logDrill({ domainId, drillId: 'd-mod-a', completed: true, feltScore: 1 });
      assert.equal(
        store.load().domains.find((d) => d.id === domainId)!.nodes.find((n) => n.id === 'n-pre')!.reviewIntervalDays,
        1
      );

      // Compute warmup suggestions: <=2, no overdueCount, prerequisite prioritized with trickTitle
      const domLoaded = store.load().domains.find((d) => d.id === domainId)!;
      const activeNode = domLoaded.nodes.find((n) => n.id === 'n-active')!;
      const directWarmup = computeWarmupSuggestions(domLoaded, activeNode, '2026-12-28T00:00:00.000Z');
      assert.ok(directWarmup.length >= 1 && directWarmup.length <= 2);
      assert.equal(directWarmup[0].targetId, 'pm-pre');
      assert.equal(directWarmup[0].relationReason, 'active-prerequisite');
      assert.equal(directWarmup[0].trickTitle, '基向量三步看');

      const fullState = store.getFullState(new Date('2026-12-28T00:00:00.000Z'));
      assert.ok(Array.isArray(fullState.warmupSuggestions));
      assert.ok(fullState.warmupSuggestions!.length <= 2);
      assert.equal('overdueCount' in fullState, false);

      const ctx = store.buildModelContext(domainId, undefined, new Date('2026-12-28T00:00:00.000Z'));
      assert.ok(Array.isArray(ctx.warmupSuggestions));
      assert.equal(typeof ctx.warmupHint, 'string');
      assert.equal('overdueCount' in ctx, false);

      // Snooze silently +2 days without changing status / masteryLevel / reviewIntervalDays
      const preNodeBefore = store.load().domains.find((d) => d.id === domainId)!.nodes.find((n) => n.id === 'n-old')!;
      const preProbBefore = store.load().domains.find((d) => d.id === domainId)!.problemMap!.find((p) => p.id === 'pm-pre')!;
      const snoozeNow = new Date('2026-12-28T00:00:00.000Z');
      store.snoozeWarmup({
        domainId,
        targets: [
          { targetKind: 'problem', targetId: 'pm-pre' },
          { targetKind: 'node', targetId: 'n-old' },
        ],
        now: snoozeNow,
      });
      const afterSnoozeDom = store.load().domains.find((d) => d.id === domainId)!;
      const preProbAfter = afterSnoozeDom.problemMap!.find((p) => p.id === 'pm-pre')!;
      const preNodeAfter = afterSnoozeDom.nodes.find((n) => n.id === 'n-old')!;
      assert.equal(preProbAfter.status, preProbBefore.status);
      assert.equal(preProbAfter.reviewIntervalDays, preProbBefore.reviewIntervalDays);
      assert.equal(preProbAfter.nextReviewAt, '2026-12-30T00:00:00.000Z');
      assert.equal(preNodeAfter.status, preNodeBefore.status);
      assert.equal(preNodeAfter.masteryLevel, preNodeBefore.masteryLevel);
      assert.equal(preNodeAfter.reviewIntervalDays, preNodeBefore.reviewIntervalDays);
      assert.equal(preNodeAfter.nextReviewAt, '2026-12-30T00:00:00.000Z');

      // Snoozing all remaining suggestions omits warmupSuggestions from getFullState & buildModelContext
      store.snoozeWarmup({ domainId, now: snoozeNow });
      const stateEmpty = store.getFullState(snoozeNow);
      assert.equal('warmupSuggestions' in stateEmpty, false);
      const ctxEmpty = store.buildModelContext(domainId, undefined, snoozeNow);
      assert.equal('warmupSuggestions' in ctxEmpty, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Module B: Auto-Bookkeeping, Trick Denoising & Snapshot Refresh', () => {
  it('parses single/double/subfield stringified boardUpdate, strips spoilers, guards malformed JSON, and filters activeProblem allowlist', () => {
    const valid = parseBoardUpdateInput({
      mainlineGoal: '测试目标',
      notes: JSON.stringify([{ kind: 'formula', title: '欧拉', content: '$e^{i\\pi}+1=0$' }]),
      activeProblem: JSON.stringify({
        problemId: 'p-allow',
        title: '例题 A',
        stem: '求 1+1',
        constants: JSON.stringify(['a=1', 'b=1']),
        currentStep: '已讲解完成',
        answer: '2',
        explanation: 'drop',
        solution: 'drop',
        analysis: 'drop',
      }),
    });
    assert.equal(valid.warnings.length, 0);
    assert.equal(valid.value?.notes?.length, 1);
    assert.deepEqual(valid.value?.activeProblem?.constants, ['a=1', 'b=1']);
    assert.equal('answer' in (valid.value?.activeProblem ?? {}), false);
    assert.equal('explanation' in (valid.value?.activeProblem ?? {}), false);
    assert.equal('solution' in (valid.value?.activeProblem ?? {}), false);
    assert.equal('analysis' in (valid.value?.activeProblem ?? {}), false);

    const doubleSer = parseBoardUpdateInput(JSON.stringify(JSON.stringify({ mainlineGoal: '二次解析' })));
    assert.equal(doubleSer.warnings.length, 0);
    assert.equal(doubleSer.value?.mainlineGoal, '二次解析');

    const badJson = parseBoardUpdateInput('{not json');
    assert.equal(badJson.value, undefined);
    assert.ok(badJson.warnings.length > 0);

    const badType = parseBoardUpdateInput(['not', 'an', 'object']);
    assert.equal(badType.value, undefined);
    assert.ok(badType.warnings.length > 0);

    assert.equal(
      stripSpoilerFromPrompt('求 $x^2=4$ 的正根。\n参考答案：2\n详细解析：开平方取正。'),
      '求 $x^2=4$ 的正根。'
    );
    assert.equal(
      stripSpoilerFromPrompt('请从下列选项中选出正确答案。答案：B。'),
      '请从下列选项中选出正确答案。'
    );
  });

  it('infers problem status respecting negations, auto-creates mainline node idempotently, deduplicates activeProblem in 3 tiers without mutating title, and emits bookkeepingHint', () => {
    assert.equal(inferProblemStatusFromStep('尚未完成推导'), 'in_progress');
    assert.equal(inferProblemStatusFromStep('还没讲完第一步'), 'in_progress');
    assert.equal(inferProblemStatusFromStep('未完成'), 'in_progress');
    assert.equal(inferProblemStatusFromStep('待完成验证'), 'in_progress');
    assert.equal(inferProblemStatusFromStep('not yet solved'), 'in_progress');
    assert.equal(inferProblemStatusFromStep('已完成讲解'), 'solved');
    assert.equal(inferProblemStatusFromStep('已讲完本题'), 'solved');
    assert.equal(inferProblemStatusFromStep('推导完成'), 'solved');
    assert.equal(inferProblemStatusFromStep('之前没做完，现在已完成'), 'solved');

    const dir = makeTempDir('enkyklios-mod-b-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: false });
      const created = store.saveLearningPlan({
        kind: 'domain',
        payload: { name: '离散数学', archetype: 'formal-deductive' },
      });
      const domainId = String(created.domainId);
      const freshDom = store.load().domains.find((d) => d.id === domainId)!;
      assert.equal(computeBookkeepingHint(freshDom), undefined);

      // Empty mainlineGoal must not create node
      assert.equal(ensureMainlineNodeFromBoard(freshDom, '   ', '2026-12-28T00:00:00.000Z'), null);
      assert.equal(freshDom.nodes.length, 0);

      // Missing nodes & problemMap with board activity -> bookkeepingHint emitted
      freshDom.teachingBoard = {
        mainlineGoal: '鸽巢原理',
        notes: [],
        visuals: [],
        updatedAt: '2026-12-28T00:00:00.000Z',
      };
      assert.match(computeBookkeepingHint(freshDom) ?? '', /路线图节点与考点题库/);

      const ensured1 = ensureMainlineNodeFromBoard(freshDom, '鸽巢原理', '2026-12-28T00:00:00.000Z');
      assert.equal(ensured1?.created, true);
      assert.equal(ensured1?.node.status, 'learning');
      assert.equal(freshDom.nodes.length, 1);
      // Idempotent second call
      assert.equal(ensureMainlineNodeFromBoard(freshDom, '另一个目标', '2026-12-28T00:00:00.000Z'), null);
      assert.equal(freshDom.nodes.length, 1);
      assert.match(computeBookkeepingHint(freshDom) ?? '', /考点题库为空/);

      // 3-tier dedup + spoiler stripping + generic title non-collision + solved idempotency
      const boardProb1 = {
        title: '例题 1',
        stem: '13 个人中必有两人同月生。\n答案：鸽巢原理。',
        currentStep: '尚未完成',
        updatedAt: '2026-12-28T00:00:00.000Z',
      };
      const s1 = syncActiveProblemToProblemMap(freshDom, boardProb1, '2026-12-28T00:00:00.000Z');
      assert.equal(s1?.action, 'created');
      assert.equal(boardProb1.title, '例题 1');
      assert.doesNotMatch(s1!.problem.prompt, /答案/);
      assert.equal(s1!.problem.status, 'in_progress');
      assert.equal(computeBookkeepingHint(freshDom), undefined);

      // Generic title "例题 1" with DIFFERENT stem must NOT merge
      const s2 = syncActiveProblemToProblemMap(
        freshDom,
        {
          title: '例题 1',
          stem: '把 5 只鸽子放进 4 个笼子，至少一个笼子有 2 只。',
          currentStep: '还没讲完',
          updatedAt: '2026-12-28T00:01:00.000Z',
        },
        '2026-12-28T00:01:00.000Z'
      );
      assert.equal(s2?.action, 'created');
      assert.equal(freshDom.problemMap!.length, 2);

      // Non-generic title matches & marks solved -> attempts=1 & ladder interval=1
      const s3 = syncActiveProblemToProblemMap(
        freshDom,
        {
          title: '同月生日存在性证明',
          stem: '证明任意 13 个人里至少有 2 人同月出生。',
          currentStep: '尚未完成',
          updatedAt: '2026-12-28T00:02:00.000Z',
        },
        '2026-12-28T00:02:00.000Z'
      );
      assert.equal(s3?.action, 'created');
      const s4 = syncActiveProblemToProblemMap(
        freshDom,
        {
          title: '同月生日存在性证明',
          stem: '证明任意 13 个人里至少有 2 人同月出生（完整版）。',
          currentStep: '已完成讲解',
          updatedAt: '2026-12-28T00:03:00.000Z',
        },
        '2026-12-28T00:03:00.000Z'
      );
      assert.equal(s4?.action, 'updated');
      assert.equal(s4?.problem.status, 'solved');
      assert.equal(s4?.problem.attempts, 1);
      assert.equal(s4?.problem.reviewIntervalDays, 1);

      // Repeated solved call must be idempotent (no duplicate attempts or interval jump)
      const s5 = syncActiveProblemToProblemMap(
        freshDom,
        {
          title: '同月生日存在性证明',
          stem: '证明任意 13 个人里至少有 2 人同月出生（完整版）。',
          currentStep: '已讲完',
          updatedAt: '2026-12-28T00:04:00.000Z',
        },
        '2026-12-28T00:04:00.000Z'
      );
      assert.equal(s5?.problem.attempts, 1);
      assert.equal(s5?.problem.reviewIntervalDays, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop-safeguard filters noisy/too-short tricks, dedups normalized title & core body stripping meta lines, preserves valid videoRef, and refreshes stale resumeSnapshot without overwriting with empty strings', () => {
    const dir = makeTempDir('enkyklios-mod-b-hook-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: false });
      const dRes = store.saveLearningPlan({
        kind: 'domain',
        payload: { name: '量子力学入门', archetype: 'formal-deductive' },
      });
      const domainId = String(dRes.domainId);
      const validRef = { bvid: 'BV1xx411c7mD', startSec: 42, title: '波函数直觉' };

      store.saveTrick({
        domainId,
        kind: 'mnemonic',
        title: '概率幅平方',
        oneLiner: '模平方才是概率密度',
        boundary: '需先归一化',
      });

      const nowIso = new Date().toISOString();
      store.mutate((s) => {
        s.resumeSnapshot = {
          domainId: 'old-domain-id',
          stuckAt: '旧领域断点',
          nextStep: '旧领域下一步',
          savedAt: '2025-01-01T00:00:00.000Z',
        };
        const d = s.domains.find((item) => item.id === domainId)!;
        d.teachingBoard = {
          mainlineGoal: '理解波函数与概率解释',
          activeProblem: {
            title: '一维无限深势阱',
            stem: '求基态波函数在正中央的概率密度',
            currentStep: '画驻波节点并检验归一化',
            updatedAt: nowIso,
          },
          notes: [
            { id: 't-noise-1', kind: 'trick', title: '本题思考提示', content: '先看对称性再动笔计算', createdAt: nowIso },
            { id: 't-noise-2', kind: 'trick', title: '一句话口诀', content: '偶对称中点取极大值', createdAt: nowIso },
            { id: 't-noise-3', kind: 'trick', title: '秒杀口诀', content: '看图一眼出答案', createdAt: nowIso },
            { id: 't-noise-4', kind: 'trick', title: '顺便记住…', content: '能量按平方数递增', createdAt: nowIso },
            { id: 't-short', kind: 'trick', title: '过短口诀', content: '一二三！', createdAt: nowIso },
            {
              id: 't-dup-body',
              kind: 'trick',
              title: '另一个写法',
              content: '模平方才是概率密度\n边界：必须归一化\n出处：教科书',
              createdAt: nowIso,
            },
            {
              id: 't-dup-title',
              kind: 'trick',
              title: '概率幅·平方!',
              content: '完全不同的正文描述也应该被标题去重',
              createdAt: nowIso,
            },
            {
              id: 't-valid',
              kind: 'trick',
              title: '驻波节点规律',
              content: '第 n 态恰有 n-1 个内部节点',
              videoRef: validRef,
              createdAt: nowIso,
            },
          ],
          visuals: [],
          updatedAt: nowIso,
        };
      });

      const run1 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ calledOpenEnkyklios: true }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(run1.status, 0);

      const loaded1 = store.load();
      const dom1 = loaded1.domains.find((d) => d.id === domainId)!;
      const drafts1 = (dom1.tricks ?? []).filter((t) => t.status === 'draft');
      assert.equal(drafts1.length, 1);
      assert.equal(drafts1[0].title, '驻波节点规律');
      assert.deepEqual(drafts1[0].videoRef, validRef);

      assert.equal(loaded1.resumeSnapshot?.domainId, domainId);
      assert.match(loaded1.resumeSnapshot?.stuckAt ?? '', /一维无限深势阱/);
      assert.equal(loaded1.resumeSnapshot?.nextStep, '画驻波节点并检验归一化');

      // Empty mainlineGoal & no activeProblem must NEVER overwrite resumeSnapshot with empty strings
      const prevSnap = loaded1.resumeSnapshot!;
      store.mutate((s) => {
        const d = s.domains.find((item) => item.id === domainId)!;
        d.teachingBoard = {
          notes: [],
          visuals: [],
          updatedAt: new Date(Date.now() + 5000).toISOString(),
        };
      });
      const run2 = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ calledOpenEnkyklios: true }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
      });
      assert.equal(run2.status, 0);
      assert.deepEqual(store.load().resumeSnapshot, prevSnap);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Module C: Atomic Persistence Robustness', () => {
  it('writes atomically with zero .tmp.* leftovers and cleans up temp file on injected fault before rename', () => {
    const dir = makeTempDir('enkyklios-mod-c-');
    try {
      const targetPath = path.join(dir, 'sample.json');
      writeTextFileAtomic(targetPath, '{"ok":1}');
      assert.equal(fs.readFileSync(targetPath, 'utf8'), '{"ok":1}');
      assert.deepEqual(
        fs.readdirSync(dir).filter((f) => f.includes('.tmp.')),
        []
      );

      assert.throws(() => {
        writeTextFileAtomic(targetPath, '{"ok":2}', {
          injectFaultBeforeRename: () => {
            throw new Error('simulated crash before rename');
          },
        });
      }, /simulated crash/);

      assert.equal(fs.readFileSync(targetPath, 'utf8'), '{"ok":1}');
      assert.deepEqual(
        fs.readdirSync(dir).filter((f) => f.includes('.tmp.')),
        []
      );

      // StoreManager.save and stop-safeguard leave no .tmp.* files
      const storeDir = path.join(dir, 'store-data');
      const store = new StoreManager(storeDir, { seedIfEmpty: true });
      store.load();
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '原子性验证',
          notes: [{ kind: 'concept', title: '落盘安全', content: '写入并 fsync 后 rename' }],
        },
      });
      const hookRun = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ calledOpenEnkyklios: true }),
        env: { ...process.env, PLUGIN_DATA: storeDir },
        encoding: 'utf8',
      });
      assert.equal(hookRun.status, 0);
      assert.deepEqual(
        fs.readdirSync(storeDir).filter((f) => f.includes('.tmp.')),
        []
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P0–P2 Hardening: File Lock, Board Note Editing & Watcher Stability', () => {
  it('recovers stale .store.lock files automatically and leaves no lock behind', () => {
    const dir = makeTempDir('enkyklios-lock-stale-');
    try {
      const lockPath = path.join(dir, '.store.lock');
      fs.writeFileSync(lockPath, '99999:stale', 'utf8');
      const past = new Date(Date.now() - 15_000);
      fs.utimesSync(lockPath, past, past);

      const res = withFileLock(lockPath, () => 'acquired-after-stale', {
        staleMs: 10_000,
        timeoutMs: 1_000,
      });
      assert.equal(res, 'acquired-after-stale');
      assert.equal(fs.existsSync(lockPath), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prevents lost updates under multi-process StoreManager.mutate contention', async () => {
    const { spawn } = await import('node:child_process');
    const dir = makeTempDir('enkyklios-lock-mp-');
    const storeModuleUrl = new URL('../src/store.ts', import.meta.url).href;
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      store.load();

      const workers = 4;
      const iters = 5;
      await Promise.all(
        Array.from({ length: workers }, (_unused, w) =>
          new Promise<void>((resolve, reject) => {
            const script = `
              import { StoreManager } from ${JSON.stringify(storeModuleUrl)};
              const store = new StoreManager(${JSON.stringify(dir)}, { seedIfEmpty: false });
              for (let i = 0; i < ${iters}; i++) {
                store.recordSession({
                  durationMinutes: 1,
                  nodeIds: [],
                  takeaways: ['w${w}-i' + i],
                  stuckPoints: [],
                  nextRecommendation: '',
                  source: 'ui',
                });
              }
            `;
            const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            let stderr = '';
            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (chunk) => {
              stderr += chunk;
            });
            child.on('error', reject);
            child.on('close', (code) => {
              if (code === 0) resolve();
              else reject(new Error(`worker ${w} exited ${code}: ${stderr}`));
            });
          })
        )
      );

      const finalStore = store.load();
      const active = finalStore.domains.find((d) => d.id === finalStore.activeDomainId)!;
      const markers = new Set(active.sessions.flatMap((s) => s.takeaways));
      for (let w = 0; w < workers; w++) {
        for (let i = 0; i < iters; i++) {
          assert.ok(markers.has(`w${w}-i${i}`), `missing update w${w}-i${i}`);
        }
      }
      const files = fs.readdirSync(dir);
      assert.deepEqual(files.filter((f) => f.includes('.tmp.')), []);
      assert.equal(files.includes('.store.lock'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps stop-safeguard.mjs fail-open when an active unexpired lock is held', () => {
    const dir = makeTempDir('enkyklios-hook-lock-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      store.load();
      fs.writeFileSync(store.lockPath, `${process.pid}:active`, 'utf8');

      const startedAt = Date.now();
      const run = spawnSync('node', [HOOK_SCRIPT], {
        input: JSON.stringify({ calledOpenEnkyklios: true }),
        env: { ...process.env, PLUGIN_DATA: dir },
        encoding: 'utf8',
        timeout: 4500,
      });
      const elapsed = Date.now() - startedAt;
      assert.equal(run.status, 0);
      assert.ok(elapsed < 4500, `hook took too long: ${elapsed}ms`);
      const parsed = JSON.parse(run.stdout.trim()) as { decision?: string };
      assert.equal(parsed.decision, 'allow');
      assert.equal(fs.existsSync(store.lockPath), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports manual board note add/update/delete with caps and metadata preservation', () => {
    const dir = makeTempDir('enkyklios-board-edit-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const activeId = store.load().activeDomainId!;
      store.commitLearningUpdate({
        domainId: activeId,
        boardUpdate: {
          mainlineGoal: '板书编辑单测',
          notes: [
            {
              kind: 'trick',
              title: '初始标题',
              content: '原始内容',
              videoRef: { bvid: 'BV1ys411472E', startSec: 42 },
            },
          ],
        },
      });
      const initialNote = store.load().domains.find((d) => d.id === activeId)!.teachingBoard!.notes[0];

      // Update: preserves id, createdAt, videoRef; clears title when empty string passed
      const upd = store.updateBoardNote({
        action: 'update',
        domainId: activeId,
        noteId: initialNote.id,
        title: '',
        content: '修改后内容 $x^2$',
        kind: 'formula',
      });
      assert.equal(upd.action, 'update');
      if (upd.action === 'update') {
        assert.equal(upd.note.id, initialNote.id);
        assert.equal(upd.note.createdAt, initialNote.createdAt);
        assert.deepEqual(upd.note.videoRef, initialNote.videoRef);
        assert.equal(upd.note.title, undefined);
        assert.equal(upd.note.kind, 'formula');
        assert.equal(upd.note.content, '修改后内容 $x^2$');
      }

      assert.throws(
        () =>
          store.updateBoardNote({
            action: 'update',
            domainId: activeId,
            noteId: 'missing-note',
            content: 'x',
          }),
        /找不到板书条目/
      );

      assert.throws(
        () =>
          store.updateBoardNote({
            action: 'add',
            domainId: activeId,
            content: '   ',
          }),
        /板书内容不能为空/
      );

      // Fill up to 6-note cap, then verify 7th throws
      for (let i = 0; i < 5; i++) {
        store.updateBoardNote({
          action: 'add',
          domainId: activeId,
          title: `补充 ${i + 1}`,
          content: `内容 ${i + 1}`,
          kind: 'step',
        });
      }
      assert.throws(
        () =>
          store.updateBoardNote({
            action: 'add',
            domainId: activeId,
            content: '第 7 块',
          }),
        /最多保留 6 块/
      );

      // Delete existing note and verify idempotent miss
      const delOk = store.updateBoardNote({
        action: 'delete',
        domainId: activeId,
        noteId: initialNote.id,
      });
      assert.equal(delOk.action, 'delete');
      if (delOk.action === 'delete') {
        assert.equal(delOk.deleted, true);
        assert.equal(delOk.boardNotesCount, 5);
      }

      const delMiss = store.updateBoardNote({
        action: 'delete',
        domainId: activeId,
        noteId: initialNote.id,
      });
      if (delMiss.action === 'delete') {
        assert.equal(delMiss.deleted, false);
        assert.equal(delMiss.boardNotesCount, 5);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('waits for file size and mtimeMs stability before ingesting watched images', async () => {
    const dir = makeTempDir('enkyklios-watcher-stable-');
    const store = new StoreManager(dir, { seedIfEmpty: true });
    store.load();
    const visualsDir = path.join(dir, 'visuals');
    fs.mkdirSync(visualsDir, { recursive: true });
    const handle = startDataWatchers(store, dir, { debounceMs: 40, stabilityCheckMs: 40 });
    const imgPath = path.join(visualsDir, 'big-plot.png');
    try {
      const chunk1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const chunk2 = Buffer.alloc(1024, 0x41);
      const chunk3 = Buffer.alloc(2048, 0x42);
      const expectedSize = chunk1.length + chunk2.length + chunk3.length;

      let observedDuringWrite = false;
      fs.writeFileSync(imgPath, chunk1);
      await new Promise((r) => setTimeout(r, 25));
      if (
        (store.load().domains.find((d) => d.id === store.load().activeDomainId)?.teachingBoard?.visuals ?? []).some(
          (v) => v.imagePath === path.resolve(imgPath)
        )
      ) {
        observedDuringWrite = true;
      }
      fs.appendFileSync(imgPath, chunk2);
      await new Promise((r) => setTimeout(r, 25));
      if (
        (store.load().domains.find((d) => d.id === store.load().activeDomainId)?.teachingBoard?.visuals ?? []).some(
          (v) => v.imagePath === path.resolve(imgPath)
        )
      ) {
        observedDuringWrite = true;
      }
      fs.appendFileSync(imgPath, chunk3);
      assert.equal(observedDuringWrite, false, 'image must not be ingested mid-write');

      let ingested = false;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const active = store.load().domains.find((d) => d.id === store.load().activeDomainId);
        const matches = (active?.teachingBoard?.visuals ?? []).filter(
          (v) => v.imagePath === path.resolve(imgPath)
        );
        if (matches.length === 1) {
          ingested = true;
          break;
        }
      }
      assert.equal(ingested, true, 'stable image should be ingested once');
      assert.equal(fs.statSync(imgPath).size, expectedSize);
    } finally {
      handle.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads boardHistory visual imageDataUrl strictly on demand via getFullState and app_get_state', async () => {
    const dir = makeTempDir('enkyklios-hist-ondemand-');
    try {
      clearImageDataUrlCache();
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const activeId = store.load().activeDomainId!;

      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const img1 = path.join(dir, 'hist1.png');
      const img2 = path.join(dir, 'hist2.png');
      const liveImg = path.join(dir, 'live.png');
      fs.writeFileSync(img1, Buffer.concat([pngHeader, Buffer.from('one')]));
      fs.writeFileSync(img2, Buffer.concat([pngHeader, Buffer.from('two')]));
      fs.writeFileSync(liveImg, Buffer.concat([pngHeader, Buffer.from('live')]));

      store.commitLearningUpdate({
        domainId: activeId,
        boardUpdate: {
          mainlineGoal: '历史页 1',
          notes: [{ kind: 'concept', content: '第一页' }],
          addVisual: { title: '图 1', imagePath: img1 },
        },
      });
      store.archiveBoard({ domainId: activeId, clearAfter: true });

      store.commitLearningUpdate({
        domainId: activeId,
        boardUpdate: {
          mainlineGoal: '历史页 2',
          notes: [{ kind: 'concept', content: '第二页' }],
          addVisual: { title: '图 2', imagePath: img2 },
        },
      });
      store.archiveBoard({ domainId: activeId, clearAfter: true });

      store.commitLearningUpdate({
        domainId: activeId,
        boardUpdate: {
          mainlineGoal: '当前页',
          notes: [{ kind: 'concept', content: '当前' }],
          addVisual: { title: '实时图', imagePath: liveImg },
        },
      });

      const defaultState = store.getFullState();
      const defaultDom = defaultState.store.domains.find((d) => d.id === activeId)!;
      assert.ok(defaultDom.teachingBoard?.visuals[0]?.imageDataUrl?.startsWith('data:image/png;base64,'));
      const [snap2, snap1] = defaultDom.boardHistory!;
      assert.equal(snap2.visuals[0].imagePath, img2);
      assert.equal(snap2.visuals[0].imageDataUrl, undefined);
      assert.equal(snap1.visuals[0].imagePath, img1);
      assert.equal(snap1.visuals[0].imageDataUrl, undefined);

      const withSnap1 = store.getFullState(new Date(), { historySnapshotId: snap1.id });
      const dom1 = withSnap1.store.domains.find((d) => d.id === activeId)!;
      const d1Snap2 = dom1.boardHistory!.find((s) => s.id === snap2.id)!;
      const d1Snap1 = dom1.boardHistory!.find((s) => s.id === snap1.id)!;
      assert.ok(d1Snap1.visuals[0].imageDataUrl?.startsWith('data:image/png;base64,'));
      assert.equal(d1Snap2.visuals[0].imageDataUrl, undefined);

      const toolRes = await handleToolCall(store, 'app_get_state', { historySnapshotId: snap2.id });
      assert.ok(!('isError' in toolRes && toolRes.isError));
      const toolState = toolRes.structuredContent as unknown as ReturnType<StoreManager['getFullState']>;
      const toolDom = toolState.store.domains.find((d) => d.id === activeId)!;
      const tSnap2 = toolDom.boardHistory!.find((s) => s.id === snap2.id)!;
      const tSnap1 = toolDom.boardHistory!.find((s) => s.id === snap1.id)!;
      assert.ok(tSnap2.visuals[0].imageDataUrl?.startsWith('data:image/png;base64,'));
      assert.equal(tSnap1.visuals[0].imageDataUrl, undefined);
    } finally {
      clearImageDataUrlCache();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caches readImageAsDataUrl by resolved path, size, and mtimeMs with LRU eviction', () => {
    const dir = makeTempDir('enkyklios-img-cache-');
    const readSpy = mock.method(fs, 'readFileSync');
    try {
      clearImageDataUrlCache();
      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const imgPath = path.join(dir, 'sample.png');
      fs.writeFileSync(imgPath, Buffer.concat([pngHeader, Buffer.from('aaaa')]));

      const first = readImageAsDataUrl(imgPath);
      const second = readImageAsDataUrl(imgPath);
      assert.ok(first?.startsWith('data:image/png;base64,'));
      assert.equal(second, first);
      assert.equal(readSpy.mock.callCount(), 1);

      // Size change invalidates cache
      fs.writeFileSync(imgPath, Buffer.concat([pngHeader, Buffer.from('bbbbbb')]));
      const afterSizeChange = readImageAsDataUrl(imgPath);
      assert.notEqual(afterSizeChange, first);
      assert.equal(readSpy.mock.callCount(), 2);

      // Same size + bumped mtimeMs invalidates cache
      const beforeMtimeSec = fs.statSync(imgPath).mtimeMs / 1000;
      fs.writeFileSync(imgPath, Buffer.concat([pngHeader, Buffer.from('cccccc')]));
      fs.utimesSync(imgPath, beforeMtimeSec + 5, beforeMtimeSec + 5);
      const afterMtimeChange = readImageAsDataUrl(imgPath);
      assert.notEqual(afterMtimeChange, afterSizeChange);
      assert.equal(readSpy.mock.callCount(), 3);

      // LRU eviction past MAX_IMAGE_DATA_URL_CACHE
      clearImageDataUrlCache();
      readSpy.mock.resetCalls();
      const files: string[] = [];
      for (let i = 0; i < MAX_IMAGE_DATA_URL_CACHE + 2; i++) {
        const p = path.join(dir, `lru-${i}.png`);
        fs.writeFileSync(p, Buffer.concat([pngHeader, Buffer.from(`img-${i}`)]));
        files.push(p);
        assert.ok(readImageAsDataUrl(p));
      }
      assert.equal(readSpy.mock.callCount(), MAX_IMAGE_DATA_URL_CACHE + 2);

      // Most recent entry stays cached
      readImageAsDataUrl(files[files.length - 1]);
      assert.equal(readSpy.mock.callCount(), MAX_IMAGE_DATA_URL_CACHE + 2);

      // Oldest entry was evicted and triggers re-read
      readImageAsDataUrl(files[0]);
      assert.equal(readSpy.mock.callCount(), MAX_IMAGE_DATA_URL_CACHE + 3);
    } finally {
      readSpy.mock.restore();
      clearImageDataUrlCache();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('excludes base64 imageDataUrl and includes barrierMap, pendingProposalIds, and viewing history visual flags in computeStateHash', () => {
    const dir = makeTempDir('enkyklios-state-hash-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      const activeId = store.load().activeDomainId!;
      const imgPath = path.join(dir, 'big.png');
      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      fs.writeFileSync(imgPath, Buffer.concat([pngHeader, Buffer.alloc(128, 0x5a)]));

      store.commitLearningUpdate({
        domainId: activeId,
        boardUpdate: {
          mainlineGoal: '哈希测试',
          notes: [{ kind: 'concept', content: '测试' }],
          addVisual: { title: '大图', imagePath: imgPath },
        },
      });
      store.archiveBoard({ domainId: activeId, clearAfter: true });

      const base = store.getFullState();
      const baseDom = base.store.domains.find((d) => d.id === activeId)!;
      const snapId = baseDom.boardHistory![0].id;
      const bigDataUrl = 'data:image/png;base64,' + 'A'.repeat(256);
      baseDom.teachingBoard = {
        mainlineGoal: '哈希测试',
        notes: [],
        visuals: [
          {
            id: 'vis-live',
            title: '实时图',
            imagePath: imgPath,
            createdAt: '2026-12-29T00:00:00.000Z',
            imageDataUrl: bigDataUrl,
          },
        ],
        updatedAt: '2026-12-29T00:00:00.000Z',
      };

      const hBase = computeStateHash(base, snapId);
      assert.equal(hBase.includes(bigDataUrl), false);

      // Mutating barrierMap changes hash
      const withBarrier = structuredClone(base);
      withBarrier.store.domains.find((d) => d.id === activeId)!.barrierMap.plainOrigin =
        '新的破壁起源描述';
      assert.notEqual(computeStateHash(withBarrier, snapId), hBase);

      // Replacing pending proposal ID with same count changes hash
      const withDiffProposal = structuredClone(base);
      withDiffProposal.store.profile.profileProposals =
        withDiffProposal.store.profile.profileProposals.map((p) =>
          p.status === 'pending' ? { ...p, id: 'prop-replaced-id' } : p
        );
      assert.notEqual(computeStateHash(withDiffProposal, snapId), hBase);

      // Toggling viewingHistory snapshot visual imageDataUrl readiness changes hash
      const withLoadedHist = structuredClone(base);
      withLoadedHist.store.domains
        .find((d) => d.id === activeId)!
        .boardHistory![0].visuals[0].imageDataUrl = bigDataUrl;
      assert.notEqual(computeStateHash(withLoadedHist, snapId), hBase);
      assert.equal(computeStateHash(withLoadedHist, null), computeStateHash(base, null));
    } finally {
      clearImageDataUrlCache();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not unlink lock file when release reads empty, malformed, or foreign lock JSON', () => {
    const dir = makeTempDir('enkyklios-lock-release-');
    const lockPath = path.join(dir, '.store.lock');
    try {
      const cases = [
        { name: 'empty', content: '' },
        { name: 'malformed JSON', content: '{incomplete' },
        { name: 'missing token', content: JSON.stringify({ pid: 99999 }) },
        { name: 'foreign token', content: JSON.stringify({ token: 'other-owner' }) },
      ];

      for (const c of cases) {
        if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
        withFileLock(lockPath, () => {
          fs.writeFileSync(lockPath, c.content, 'utf8');
        });
        assert.equal(
          fs.existsSync(lockPath),
          true,
          `lock file must NOT be unlinked for case: ${c.name}`
        );
      }

      // Normal own-lock release still unlinks the lock file
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      withFileLock(lockPath, () => {
        assert.equal(fs.existsSync(lockPath), true);
      });
      assert.equal(fs.existsSync(lockPath), false, 'own valid lock should be unlinked on release');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-ingests recreated file with identical fingerprint and logs stderr on stability timeout', async () => {
    const dir = makeTempDir('enkyklios-watcher-recreate-');
    const store = new StoreManager(dir, { seedIfEmpty: true });
    store.load();
    const visualsDir = path.join(dir, 'visuals');
    fs.mkdirSync(visualsDir, { recursive: true });
    const imgPath = path.join(visualsDir, 'recreate.png');
    const payload = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(256, 0x33),
    ]);

    const handle = startDataWatchers(store, dir, { debounceMs: 30, stabilityCheckMs: 30 });
    try {
      fs.writeFileSync(imgPath, payload);
      let firstVisualId: string | null = null;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 40));
        const active = store.load().domains.find((d) => d.id === store.load().activeDomainId);
        const found = (active?.teachingBoard?.visuals ?? []).find(
          (v) => v.imagePath === path.resolve(imgPath)
        );
        if (found) {
          firstVisualId = found.id;
          break;
        }
      }
      assert.ok(firstVisualId, 'initial image should be ingested');
      const origStat = fs.statSync(imgPath);

      // Delete file and wait for watcher to observe removal and clear seenFiles
      fs.unlinkSync(imgPath);
      await new Promise((r) => setTimeout(r, 180));

      // Recreate with identical bytes and identical atime/mtime (same size:mtimeMs fingerprint)
      fs.writeFileSync(imgPath, payload);
      fs.utimesSync(imgPath, origStat.atime, origStat.mtime);

      let secondVisualId: string | null = null;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 40));
        const active = store.load().domains.find((d) => d.id === store.load().activeDomainId);
        const found = (active?.teachingBoard?.visuals ?? []).find(
          (v) => v.imagePath === path.resolve(imgPath)
        );
        if (found && found.id !== firstVisualId) {
          secondVisualId = found.id;
          break;
        }
      }
      assert.ok(
        secondVisualId && secondVisualId !== firstVisualId,
        'recreated file with same fingerprint should be re-ingested after deletion'
      );
    } finally {
      handle.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // Timeout warning check on persistent 0-byte file
    const dir2 = makeTempDir('enkyklios-watcher-timeout-');
    const store2 = new StoreManager(dir2, { seedIfEmpty: true });
    store2.load();
    const visualsDir2 = path.join(dir2, 'visuals');
    fs.mkdirSync(visualsDir2, { recursive: true });
    const stderrChunks: string[] = [];
    const writeSpy = mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array): boolean => {
        stderrChunks.push(String(chunk));
        return true;
      }
    );
    const handle2 = startDataWatchers(store2, dir2, {
      debounceMs: 20,
      stabilityCheckMs: 20,
      maxStabilityPolls: 2,
    });
    try {
      await new Promise((r) => setTimeout(r, 60));
      const emptyPath = path.join(visualsDir2, 'stuck-empty.png');
      fs.writeFileSync(emptyPath, Buffer.alloc(0));
      let logged = false;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 30));
        const combined = stderrChunks.join('');
        if (combined.includes('stuck-empty.png') && combined.includes('size=0')) {
          logged = true;
          break;
        }
        if (i === 15 && !logged) {
          fs.writeFileSync(emptyPath, Buffer.alloc(0));
        }
      }
      assert.equal(logged, true, `expected stderr timeout warning, got: ${stderrChunks.join('')}`);
    } finally {
      handle2.close();
      writeSpy.mock.restore();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });

  it('waits for concurrent lock and re-checks store.json before falling back to .bak in load()', async () => {
    const { spawn } = await import('node:child_process');
    const dir = makeTempDir('enkyklios-load-race-');
    const atomicModuleUrl = new URL('../src/store/atomic-fs.ts', import.meta.url).href;
    const storeModuleUrl = new URL('../src/store.ts', import.meta.url).href;
    try {
      const store = new StoreManager(dir, { seedIfEmpty: true });
      store.load();
      // Trigger second write so .bak exists (with 2 original domains)
      store.switchOrCreateDomain({
        action: 'create',
        name: '备份前领域',
        icon: '🧪',
        archetype: 'conceptual-system',
      });
      assert.ok(fs.existsSync(store.backupPath));

      // Corrupt primary store.json
      fs.writeFileSync(store.storePath, '{corrupted!!!', 'utf8');

      // Child holds lock, writes a newer recovered store with '并发已恢复领域', then releases lock
      const childScript = `
        import { withFileLock } from ${JSON.stringify(atomicModuleUrl)};
        import { StoreManager } from ${JSON.stringify(storeModuleUrl)};
        import fs from 'node:fs';
        const dir = ${JSON.stringify(dir)};
        const lockPath = ${JSON.stringify(store.lockPath)};
        withFileLock(lockPath, () => {
          process.stdout.write('LOCKED\\n');
          const end = Date.now() + 120;
          while (Date.now() < end) {}
          const bak = JSON.parse(fs.readFileSync(${JSON.stringify(store.backupPath)}, 'utf8'));
          const s = new StoreManager(dir, { seedIfEmpty: false });
          s.save(bak);
          s.switchOrCreateDomain({
            action: 'create',
            name: '并发已恢复领域',
            icon: '🛡️',
            archetype: 'procedural-build',
          });
        });
      `;

      let childError: Error | null = null;
      const childExit = new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => {
          stderr += chunk;
        });
        child.stdout.setEncoding('utf8');
        let resolvedLocked = false;
        child.stdout.on('data', (chunk) => {
          if (!resolvedLocked && String(chunk).includes('LOCKED')) {
            resolvedLocked = true;
            try {
              const recovered = new StoreManager(dir, { seedIfEmpty: false }).load();
              assert.ok(
                recovered.domains.some((d) => d.name === '并发已恢复领域'),
                'load() must re-read store.json inside lock instead of overwriting with stale .bak'
              );
            } catch (err) {
              childError = err instanceof Error ? err : new Error(String(err));
            }
          }
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`child exited ${code}: ${stderr}`));
        });
      });

      await childExit;
      if (childError) throw childError;

      const diskStore = JSON.parse(fs.readFileSync(store.storePath, 'utf8')) as {
        domains: Array<{ name: string }>;
      };
      assert.ok(
        diskStore.domains.some((d) => d.name === '并发已恢复领域'),
        'store.json on disk must retain the concurrently recovered domain'
      );
      const files = fs.readdirSync(dir);
      assert.equal(files.includes('.store.lock'), false);
      assert.deepEqual(files.filter((f) => f.includes('.tmp.')), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
