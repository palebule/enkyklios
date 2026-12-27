import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StoreManager } from '../src/store.ts';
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

      // Load demo via resetStore and test boardUpdate capping at 4 visuals
      const demoRes = store.resetStore('demo');
      assert.equal(demoRes.mode, 'demo');
      assert.equal(demoRes.domainCount, 2);

      const imgPaths = ['/tmp/p1.png', '/tmp/p2.png', '/tmp/p3.png', '/tmp/p4.png', '/tmp/p5.png'];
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
        boardUpdate: { addVisual: { title: '图 5 新版', imagePath: '/tmp/p5.png' } },
      });

      const board = store.load().domains[0].teachingBoard!;
      assert.equal(board.mainlineGoal, '掌握特征值与特征向量的几何意义');
      assert.equal(board.activeProblem?.title, '例题 1');
      assert.equal(board.visuals.length, 4);
      assert.equal(board.visuals[0].imagePath, '/tmp/p2.png');
      assert.equal(board.visuals[3].title, '图 5 新版');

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
      assert.equal(store.load().domains[0].teachingBoard?.visuals.length, 4);

      // Clear problem only, then all
      store.clearBoard('problem');
      assert.equal(store.load().domains[0].teachingBoard?.activeProblem, undefined);
      assert.equal(store.load().domains[0].teachingBoard?.visuals.length, 4);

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
});
