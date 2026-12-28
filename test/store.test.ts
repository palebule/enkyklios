import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StoreManager, buildTimeCapsules } from '../src/store.ts';
import { startDataWatchers } from '../src/watcher.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK_SCRIPT = path.resolve(__dirname, '../hooks/stop-safeguard.mjs');
import { evaluateAttention, computeDomainStats, computeNextReview } from '../src/analytics.ts';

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
});
