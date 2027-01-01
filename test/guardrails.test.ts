import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StoreManager } from '../src/store.ts';
import { parseBoardUpdateInput } from '../src/store/bookkeeping.ts';
import { TOOL_DEFINITIONS, handleToolCall } from '../src/tools.ts';

process.env.ENKYKLIOS_DISABLE_BILI_PREFETCH = '1';
process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Stage 6: Hard LLM Guardrails & State-Driven Cues', () => {
  it('enforces strictly 4 model-visible + 26 app-only tools with hard JSON Schema bounds', () => {
    const modelVisible = TOOL_DEFINITIONS.filter((t) => {
      const vis = (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility;
      return !Array.isArray(vis) || vis.length === 0 || vis.includes('model');
    });
    const appOnly = TOOL_DEFINITIONS.filter((t) => {
      const vis = (t._meta as { ui?: { visibility?: string[] } } | undefined)?.ui?.visibility;
      return Array.isArray(vis) && vis.length === 1 && vis[0] === 'app';
    });

    assert.deepEqual(
      modelVisible.map((t) => t.name).sort(),
      ['commit_learning_update', 'get_learning_context', 'open_enkyklios', 'save_learning_plan']
    );
    assert.equal(appOnly.length, 26);

    const openDef = TOOL_DEFINITIONS.find((t) => t.name === 'open_enkyklios')!;
    const boardProps = (
      openDef.inputSchema.properties as {
        boardUpdate: {
          properties: {
            notes: {
              maxItems: number;
              items: {
                properties: {
                  title: { maxLength: number };
                  content: { maxLength: number };
                  videoRef: { properties: { bvid: { pattern: string } } };
                };
              };
            };
          };
        };
      }
    ).boardUpdate.properties;

    assert.equal(boardProps.notes.maxItems, 6);
    assert.equal(boardProps.notes.items.properties.title.maxLength, 60);
    assert.equal(boardProps.notes.items.properties.content.maxLength, 2000);
    assert.equal(boardProps.notes.items.properties.videoRef.properties.bvid.pattern, '^BV[0-9A-Za-z]{10}$');
  });

  it('locks initialOnboarding once profile.onboarded === true and guides profileProposal', async () => {
    const dir = makeTempDir('enky-guard-onboard-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: false });
      assert.equal(store.load().profile.onboarded, false);

      // First onboarding succeeds
      const first = await handleToolCall(store, 'commit_learning_update', {
        initialOnboarding: {
          dailyMinutes: 50,
          socraticIntensity: 'strict',
          focusProfile: {
            focusBlockMinutes: 30,
            peakEnergyPeriod: 'morning',
            lowScoreThreshold: 4,
            checkInIntervalMinutes: 25,
          },
        },
      });
      assert.ok(!first.isError);
      assert.equal(first.structuredContent?.onboardingApplied, true);
      assert.equal(store.load().profile.onboarded, true);
      assert.equal(store.load().profile.dailyMinutes, 50);
      assert.equal(store.load().profile.focusProfile.focusBlockMinutes, 30);

      // Second silent overwrite is rejected
      const second = await handleToolCall(store, 'commit_learning_update', {
        initialOnboarding: {
          dailyMinutes: 120,
          socraticIntensity: 'gentle',
          focusProfile: {
            focusBlockMinutes: 60,
            peakEnergyPeriod: 'late-night',
            lowScoreThreshold: 2,
            checkInIntervalMinutes: 45,
          },
        },
      });
      assert.ok(!second.isError);
      assert.equal(second.structuredContent?.onboardingApplied, false);
      assert.equal(second.structuredContent?.onboardingRejected, true);
      const warnings = (second.structuredContent?.warnings as string[]) ?? [];
      assert.ok(warnings.some((w) => w.includes('profileProposal')));
      assert.equal(store.load().profile.dailyMinutes, 50);
      assert.equal(store.load().profile.socraticIntensity, 'strict');
      assert.equal(store.load().profile.focusProfile.focusBlockMinutes, 30);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('strips spoilers across problem_map, activeProblem, load_to_board, and get_learning_context', async () => {
    const dir = makeTempDir('enky-guard-spoiler-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: false });
      await handleToolCall(store, 'save_learning_plan', {
        kind: 'domain',
        payload: { name: '高等数学', archetype: 'formal-deductive' },
      });

      // 1. save_learning_plan(kind="problem_map") strips inline & multiline spoilers + drops extra keys
      const pmRes = await handleToolCall(store, 'save_learning_plan', {
        kind: 'problem_map',
        items: [
          {
            id: 'pm-sp-1',
            conceptTag: '极限',
            title: '重要极限',
            prompt: '求 $\\lim_{x\\to 0} \\frac{\\sin x}{x}$。\n参考答案：1\n详细解析：夹逼准则。',
            answer: '1',
            explanation: '夹逼准则',
          },
        ],
      });
      assert.ok(!pmRes.isError);
      const savedPm = store.load().domains[0].problemMap![0];
      assert.equal(savedPm.prompt, '求 $\\lim_{x\\to 0} \\frac{\\sin x}{x}$。');
      assert.equal('answer' in savedPm, false);
      assert.equal('explanation' in savedPm, false);

      // 2. open_enkyklios(boardUpdate.activeProblem) strips spoilers directly on activeProblem.stem
      const boardRes = await handleToolCall(store, 'open_enkyklios', {
        boardUpdate: {
          activeProblem: {
            problemId: 'pm-sp-2',
            title: '导数定义',
            stem: '求 $f(x)=x^2$ 在 $x=1$ 处的导数。（答案：2）',
            answer: '2',
            solution: '2x',
          },
        },
      });
      assert.ok(!boardRes.isError);
      const boardProblem = store.load().domains[0].teachingBoard?.activeProblem;
      assert.equal(boardProblem?.stem, '求 $f(x)=x^2$ 在 $x=1$ 处的导数。');
      assert.equal('answer' in (boardProblem ?? {}), false);
      assert.equal('solution' in (boardProblem ?? {}), false);

      // 3. Quiz & activeProblem & problemCoverage in get_learning_context never leak spoilers
      await handleToolCall(store, 'save_learning_plan', {
        kind: 'quiz',
        payload: {
          questions: [
            {
              type: 'mcq',
              question: '下列哪个极限等于 1？',
              options: ['A. sin(x)/x', 'B. cos(x)/x'],
              answer: 'A',
              explanation: '第一重要极限',
            },
          ],
        },
      });
      const ctxRes = await handleToolCall(store, 'get_learning_context', {});
      const ctx = ctxRes.structuredContent as {
        activeDomain: {
          quizzes: Array<Record<string, unknown>>;
          teachingBoard: { activeProblem: Record<string, unknown> };
        };
      };
      assert.equal('answer' in ctx.activeDomain.quizzes[0], false);
      assert.equal('explanation' in ctx.activeDomain.quizzes[0], false);
      assert.doesNotMatch(String(ctx.activeDomain.teachingBoard.activeProblem.stem), /答案|解析/);

      // 4. load_to_board strips spoilers even if raw store.json had legacy spoiler text
      const raw = store.load();
      raw.domains[0].problemMap![0].prompt = '旧数据题干。\n标准答案：42';
      store.save(raw);
      const loadRes = await handleToolCall(store, 'app_problem_map', {
        action: 'load_to_board',
        problemId: 'pm-sp-1',
      });
      assert.ok(!loadRes.isError);
      const loadedStem = (loadRes.structuredContent as { activeProblem: { stem: string } }).activeProblem.stem;
      assert.equal(loadedStem, '旧数据题干。');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('normalizes boardUpdate constraints and emits warnings only on violations', () => {
    // Clean input produces zero warnings
    const clean = parseBoardUpdateInput({
      notes: [
        {
          kind: 'formula',
          title: '矩阵',
          content: '$$\\begin{bmatrix}1 & 2 \\\\ 3 & 4\\end{bmatrix}$$',
          videoRef: { bvid: 'BV1ys411472E', startSec: 120 },
        },
      ],
    });
    assert.equal(clean.warnings.length, 0);
    assert.equal(clean.value?.notes?.length, 1);
    assert.equal(clean.value?.notes?.[0].videoRef?.bvid, 'BV1ys411472E');

    // Over-cap notes (>6), invalid kind, invalid videoRef, plain-text matrix, blank title
    const noisy = parseBoardUpdateInput({
      notes: [
        { kind: 'bad-kind', title: '   ', content: 'A = [[1, 2], [3, 4]]', videoRef: { bvid: 'invalid', startSec: 5 } },
        { kind: 'concept', content: 'note 2' },
        { kind: 'concept', content: 'note 3' },
        { kind: 'concept', content: 'note 4' },
        { kind: 'concept', content: 'note 5' },
        { kind: 'concept', content: 'note 6' },
        { kind: 'concept', content: 'note 7' },
      ],
    });
    assert.equal(noisy.value?.notes?.length, 6);
    assert.equal(noisy.value?.notes?.[0].content, 'note 2');
    assert.ok(noisy.warnings.some((w) => w.includes('超过单页上限')));
    assert.ok(noisy.warnings.some((w) => w.includes('kind')));
    assert.ok(noisy.warnings.some((w) => w.includes('videoRef')));
    assert.ok(noisy.warnings.some((w) => w.includes('纯文本矩阵')));

    // Single invalid note normalizes blank title & invalid kind cleanly
    const single = parseBoardUpdateInput({
      addNote: { kind: 'oops', title: '   ', content: '普通文本内容' },
    });
    assert.equal(single.value?.addNote?.kind, 'concept');
    assert.equal(single.value?.addNote?.title, undefined);
    assert.equal(single.warnings.length, 1);
  });

  it('emits state-driven actionCue / *Hint only when triggered (zero tokens when idle)', () => {
    const dir = makeTempDir('enky-guard-cues-');
    try {
      const store = new StoreManager(dir, { seedIfEmpty: false });
      store.saveLearningPlan({
        kind: 'domain',
        payload: { name: '英语', archetype: 'memory-linguistic' },
      });
      store.saveLearningPlan({
        kind: 'decomposition',
        payload: {
          nodes: [
            {
              id: 'en-n1',
              title: '现在完成时',
              phase: 1,
              stageKind: 'intuition',
              difficultyKind: 'easy-once-seen',
              status: 'learning',
              masteryLevel: 0,
            },
          ],
        },
      });
      // Populate 1 solved problem and 1 fresh note (so board is fresh, practiceCue=false, researchCue=false, warmup=empty)
      store.saveLearningPlan({
        kind: 'problem_map',
        items: [
          {
            id: 'en-p1',
            nodeId: 'en-n1',
            conceptTag: '时态',
            title: '练习1',
            prompt: 'I have lived here since 2020.',
            status: 'solved',
          },
        ],
      });
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '现在完成时',
          notes: [{ kind: 'concept', title: '核心', content: '过去发生并持续到现在' }],
        },
      });

      // Idle state: NO actionCue, NO sprintModeHint, NO warmupHint
      const idleCtx = store.buildModelContext();
      assert.equal('actionCue' in idleCtx, false);
      assert.equal('sprintModeHint' in idleCtx, false);
      assert.equal('warmupHint' in idleCtx, false);

      // Trigger practiceCue + researchCue (core-hard node without tricks + 2 board notes + 0 solved problems)
      store.saveLearningPlan({
        kind: 'decomposition',
        payload: {
          replaceNodes: true,
          nodes: [
            {
              id: 'en-n2',
              title: '虚拟语气',
              phase: 1,
              stageKind: 'formal',
              difficultyKind: 'core-hard',
              status: 'learning',
              masteryLevel: 2,
            },
          ],
        },
      });
      store.commitLearningUpdate({
        boardUpdate: {
          mainlineGoal: '虚拟语气',
          notes: [
            { kind: 'concept', title: '规则1', content: '与现在事实相反' },
            { kind: 'formula', title: '规则2', content: 'If + did, would + do' },
          ],
        },
      });
      store.saveProfile({ sprintMode: true });

      const activeCtx = store.buildModelContext();
      assert.equal(typeof activeCtx.actionCue, 'string');
      assert.match(String(activeCtx.actionCue), /做题验证/);
      assert.match(String(activeCtx.actionCue), /口诀/);
      assert.equal(typeof activeCtx.sprintModeHint, 'string');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
