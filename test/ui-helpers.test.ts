import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FullAppState } from '../ui/src/types.ts';
import {
  buildBiliJumpUrl,
  computeStateHash,
  extractStructured,
  formatElapsedTimer,
  formatVideoTimestamp,
  noteKindLabel,
  problemStatusLabel,
} from '../ui/src/utils/app-helpers.ts';
import {
  classifyBoardLine,
  splitBlocks,
  tokenizeInline,
} from '../ui/src/utils/board-text-parser.ts';

function makeBaseState(): FullAppState {
  return {
    activeDomainId: 'dom-1',
    store: {
      schemaVersion: 1,
      activeDomainId: 'dom-1',
      profile: {
        onboarded: true,
        preferredStyles: ['visual'],
        explanationDepth: 'balanced',
        dailyMinutes: 30,
        socraticIntensity: 'balanced',
        activeTemplate: 'feynman',
        knowledgeTypeWeights: {
          conceptual: 80,
          procedural: 60,
          factual: 40,
          creative: 50,
        },
        focusProfile: {
          focusBlockMinutes: 25,
          peakEnergyPeriod: 'morning',
          lowScoreThreshold: 5,
          checkInIntervalMinutes: 20,
          timeMode: 'flexible',
        },
        sprintMode: false,
        profileProposals: [
          {
            id: 'prop-1',
            createdAt: '2026-01-01T00:00:00.000Z',
            field: 'focusProfile.focusBlockMinutes',
            suggestedValue: 20,
            reason: '短块更专注',
            evidence: '连续两次 20 分钟反馈良好',
            status: 'pending',
          },
        ],
      },
      domains: [
        {
          id: 'dom-1',
          name: '线性代数',
          icon: '📐',
          goal: '理解矩阵与线性变换',
          status: 'active',
          archetype: 'formal-deductive',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
          barrierMap: {
            plainOrigin: '矩阵是空间变换的说明书',
            fakeDifficulty: ['满屏下标'],
            realDifficulty: ['线性相关与秩'],
            jargonTranslator: [
              {
                term: '特征向量',
                plainMeaning: '只拉伸不转向的方向',
                analogy: '地球自转轴',
                whenToCare: '对角化与主成分分析',
              },
            ],
            hiddenBridges: [
              {
                title: '列视角',
                textbookAssumes: '直接背行乘列公式',
                intuitionBridge: '把矩阵的列看作新基向量',
                quickCheck: '写出单位向量变换后的位置',
              },
            ],
          },
          firstPrinciples: [],
          nodes: [
            {
              id: 'n-1',
              title: '基向量与线性组合',
              phase: 1,
              stageKind: 'intuition',
              dependsOn: [],
              status: 'learning',
              masteryLevel: 2,
              difficultyKind: 'core-hard',
              ease: 2.5,
              notes: '',
              updatedAt: '2026-01-02T00:00:00.000Z',
            },
          ],
          drills: [],
          quizzes: [],
          mistakes: [],
          sessions: [],
          teachingBoard: {
            mainlineGoal: '理解矩阵乘法',
            mainlineNodeId: 'n-1',
            notes: [
              {
                id: 'note-1',
                kind: 'formula',
                title: '线性变换',
                content: '$A v = \\lambda v$',
                createdAt: '2026-01-02T00:00:00.000Z',
              },
            ],
            visuals: [
              {
                id: 'vis-1',
                title: '网格变换图',
                imagePath: '/tmp/grid.png',
                caption: '剪切前后对比',
                createdAt: '2026-01-02T00:00:00.000Z',
                imageDataUrl: 'data:image/png;base64,AAAA1111',
              },
            ],
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
          boardHistory: [
            {
              id: 'hist-1',
              title: '历史第一页',
              savedAt: '2026-01-01T12:00:00.000Z',
              notes: [],
              visuals: [
                {
                  id: 'hvis-1',
                  title: '历史插图',
                  imagePath: '/tmp/old.png',
                  createdAt: '2026-01-01T12:00:00.000Z',
                },
              ],
            },
          ],
          tricks: [],
          problemMap: [],
        },
      ],
      attentionSamples: [],
    },
    globalStats: {
      streakDays: 3,
      latestAttention: null,
      attentionAdvice: {
        band: 'steady',
        label: '稳态',
        strategy: '稳步推进',
        restAction: '正常节奏',
        maxNewChunks: 3,
        stopNewHardConcepts: false,
        recommendSnapshot: false,
        colorToken: 'info',
      },
      attentionByPeriod: [],
      lowScoreByTrigger: {},
      pendingProposalsCount: 1,
    },
    domainStats: {
      masteryPercent: 40,
      masteredCount: 0,
      learningCount: 1,
      totalNodes: 1,
      dueReviewNodes: [],
      unresolvedMistakesCount: 0,
      quizCount: 0,
      drillCount: 0,
      recommendedTasks: [],
    },
  };
}

describe('ui/src/utils/app-helpers unit tests', () => {
  it('computeStateHash excludes base64 imageDataUrl payload while reacting to visuals metadata, barrierMap, and pendingProposals changes', () => {
    const base = makeBaseState();
    const baseHash = computeStateHash(base, 'hist-1');

    // Never leaks raw base64 data into the hash string
    assert.equal(baseHash.includes('AAAA1111'), false);
    assert.equal(baseHash.includes('data:image/png;base64,'), false);

    // Changing only the base64 bytes (while imageDataUrl stays truthy) keeps hash identical
    const diffBase64 = structuredClone(base);
    diffBase64.store.domains[0].teachingBoard!.visuals[0].imageDataUrl =
      'data:image/png;base64,ZZZZ9999999999';
    assert.equal(computeStateHash(diffBase64, 'hist-1'), baseHash);

    // Visuals metadata changes MUST change the hash
    const diffTitle = structuredClone(base);
    diffTitle.store.domains[0].teachingBoard!.visuals[0].title = '旋转前后对比';
    assert.notEqual(computeStateHash(diffTitle, 'hist-1'), baseHash);

    const diffCaption = structuredClone(base);
    diffCaption.store.domains[0].teachingBoard!.visuals[0].caption = '更新图注';
    assert.notEqual(computeStateHash(diffCaption, 'hist-1'), baseHash);

    const diffPath = structuredClone(base);
    diffPath.store.domains[0].teachingBoard!.visuals[0].imagePath = '/tmp/grid-v2.png';
    assert.notEqual(computeStateHash(diffPath, 'hist-1'), baseHash);

    const noImageData = structuredClone(base);
    delete noImageData.store.domains[0].teachingBoard!.visuals[0].imageDataUrl;
    assert.notEqual(computeStateHash(noImageData, 'hist-1'), baseHash);

    // History visual on-demand load triggers hash change only when viewing that history page
    const loadedHistVisual = structuredClone(base);
    loadedHistVisual.store.domains[0].boardHistory![0].visuals[0].imageDataUrl =
      'data:image/png;base64,HISTDATA';
    assert.notEqual(computeStateHash(loadedHistVisual, 'hist-1'), baseHash);
    assert.equal(computeStateHash(loadedHistVisual, null), computeStateHash(base, null));

    // barrierMap changes MUST change the hash
    const diffBarrierOrigin = structuredClone(base);
    diffBarrierOrigin.store.domains[0].barrierMap.plainOrigin = '线性变换的坐标语言';
    assert.notEqual(computeStateHash(diffBarrierOrigin, 'hist-1'), baseHash);

    const diffBarrierJargon = structuredClone(base);
    diffBarrierJargon.store.domains[0].barrierMap.jargonTranslator[0].plainMeaning = '不动方向';
    assert.notEqual(computeStateHash(diffBarrierJargon, 'hist-1'), baseHash);

    const diffBarrierBridge = structuredClone(base);
    diffBarrierBridge.store.domains[0].barrierMap.hiddenBridges[0].intuitionBridge = '几何基底视角';
    assert.notEqual(computeStateHash(diffBarrierBridge, 'hist-1'), baseHash);

    // pendingProposals changes MUST change the hash
    const acceptedProposal = structuredClone(base);
    acceptedProposal.store.profile.profileProposals[0].status = 'accepted';
    assert.notEqual(computeStateHash(acceptedProposal, 'hist-1'), baseHash);

    const extraProposal = structuredClone(base);
    extraProposal.store.profile.profileProposals.push({
      id: 'prop-2',
      createdAt: '2026-01-03T00:00:00.000Z',
      reason: '开启冲刺模式',
      evidence: '考前冲刺',
      status: 'pending',
    });
    assert.notEqual(computeStateHash(extraProposal, 'hist-1'), baseHash);
  });

  it('extractStructured prefers structuredContent, falls back to JSON text, and handles invalid inputs', () => {
    assert.deepEqual(
      extractStructured<{ ok: boolean }>({
        structuredContent: { ok: true },
        content: [{ type: 'text', text: '{"ok":false}' }],
      }),
      { ok: true }
    );
    assert.deepEqual(
      extractStructured<{ count: number }>({
        content: [{ type: 'text', text: '{"count":42}' }],
      }),
      { count: 42 }
    );
    assert.equal(extractStructured({ content: [{ type: 'text', text: '{not-json' }] }), null);
    assert.equal(extractStructured({ content: [] }), null);
    assert.equal(extractStructured(null), null);
    assert.equal(extractStructured('plain'), null);
  });

  it('formatVideoTimestamp formats mm:ss and hh:mm:ss with clamping', () => {
    assert.equal(formatVideoTimestamp(0), '00:00');
    assert.equal(formatVideoTimestamp(-12), '00:00');
    assert.equal(formatVideoTimestamp(59.9), '00:59');
    assert.equal(formatVideoTimestamp(65), '01:05');
    assert.equal(formatVideoTimestamp(3600), '01:00:00');
    assert.equal(formatVideoTimestamp(3661.7), '01:01:01');
  });

  it('buildBiliJumpUrl normalizes page, startSec, and encodes bvid', () => {
    assert.equal(
      buildBiliJumpUrl({ bvid: 'BV1xx411c7mD', startSec: 125 }),
      'https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=125'
    );
    assert.equal(
      buildBiliJumpUrl({ bvid: 'BV1xx411c7mD', page: 3.9, startSec: 42.8 }),
      'https://www.bilibili.com/video/BV1xx411c7mD?p=3&t=42'
    );
    assert.equal(
      buildBiliJumpUrl({ bvid: 'BV1xx411c7mD', page: 0, startSec: -20 }),
      'https://www.bilibili.com/video/BV1xx411c7mD?p=1&t=0'
    );
    assert.equal(
      buildBiliJumpUrl({ bvid: 'BV1a b', startSec: 10 }),
      'https://www.bilibili.com/video/BV1a%20b?p=1&t=10'
    );
  });

  it('formatElapsedTimer formats mm:ss including durations past 60 minutes', () => {
    assert.equal(formatElapsedTimer(0), '00:00');
    assert.equal(formatElapsedTimer(-5), '00:00');
    assert.equal(formatElapsedTimer(90.6), '01:30');
    assert.equal(formatElapsedTimer(3665), '61:05');
  });

  it('noteKindLabel maps all board note kinds and default fallback', () => {
    assert.equal(noteKindLabel('formula'), '公式');
    assert.equal(noteKindLabel('step'), '步骤');
    assert.equal(noteKindLabel('warning'), '易错');
    assert.equal(noteKindLabel('trick'), '口诀');
    assert.equal(noteKindLabel('concept'), '要点');
    assert.equal(noteKindLabel(undefined), '要点');
  });

  it('problemStatusLabel maps all problem statuses accurately', () => {
    assert.equal(problemStatusLabel('solved'), '已打穿');
    assert.equal(problemStatusLabel('needs_review'), '错题');
    assert.equal(problemStatusLabel('in_progress'), '进行中');
    assert.equal(problemStatusLabel('todo'), '待刷');
  });
});

describe('BoardText parser unit tests', () => {
  it('splitBlocks separates $$...$$ and \\[...\\] display math from prose and drops blank display math', () => {
    const input = [
      '先看矩阵：',
      '$$\\begin{bmatrix}1 & 0 \\\\ 0 & 2\\end{bmatrix}$$',
      '再看特征方程：',
      '\\[\\det(A - \\lambda I) = 0\\]',
      '$$   $$',
      '结论收尾',
    ].join('\n');

    const blocks = splitBlocks(input);
    assert.deepEqual(blocks, [
      { type: 'lines', value: '先看矩阵：\n' },
      { type: 'display-math', value: '\\begin{bmatrix}1 & 0 \\\\ 0 & 2\\end{bmatrix}' },
      { type: 'lines', value: '\n再看特征方程：\n' },
      { type: 'display-math', value: '\\det(A - \\lambda I) = 0' },
      { type: 'lines', value: '\n结论收尾' },
    ]);
    assert.deepEqual(splitBlocks('   \n  '), []);
  });

  it('tokenizeInline parses $...$, \\(...\\), **bold**, `code`, and preserves unclosed markers as text', () => {
    assert.deepEqual(
      tokenizeInline('关键式 $E=mc^2$ 与 \\(a^2+b^2=c^2\\)，**记住 `det(A)`**，尾巴 $未闭合'),
      [
        { type: 'text', value: '关键式 ' },
        { type: 'math', value: 'E=mc^2' },
        { type: 'text', value: ' 与 ' },
        { type: 'math', value: 'a^2+b^2=c^2' },
        { type: 'text', value: '，' },
        { type: 'bold', value: '记住 `det(A)`' },
        { type: 'text', value: '，尾巴 $未闭合' },
      ]
    );

    // $...$ must not span across newlines; \(...\) may span lines
    assert.deepEqual(tokenizeInline('价格 $5\n下句 $10'), [
      { type: 'text', value: '价格 $5\n下句 $10' },
    ]);
    assert.deepEqual(tokenizeInline('多行 \\(x +\ny\\)'), [
      { type: 'text', value: '多行 ' },
      { type: 'math', value: 'x +\ny' },
    ]);
  });

  it('classifyBoardLine detects empty, ordered, unordered, and paragraph lines', () => {
    assert.deepEqual(classifyBoardLine('   '), { type: 'empty' });
    assert.deepEqual(classifyBoardLine('  1. 列方程  '), {
      type: 'ordered',
      num: '1',
      body: '列方程',
    });
    assert.deepEqual(classifyBoardLine('2、 消元求解'), {
      type: 'ordered',
      num: '2',
      body: '消元求解',
    });
    assert.deepEqual(classifyBoardLine('3) 检验边界'), {
      type: 'ordered',
      num: '3',
      body: '检验边界',
    });
    assert.deepEqual(classifyBoardLine('- 注意符号'), {
      type: 'unordered',
      body: '注意符号',
    });
    assert.deepEqual(classifyBoardLine('* 不可逆情形'), {
      type: 'unordered',
      body: '不可逆情形',
    });
    assert.deepEqual(classifyBoardLine('• 几何直觉'), {
      type: 'unordered',
      body: '几何直觉',
    });
    // Missing space after marker stays paragraph
    assert.deepEqual(classifyBoardLine('1.无空格不拆'), {
      type: 'paragraph',
      body: '1.无空格不拆',
    });
    assert.deepEqual(classifyBoardLine('-无空格不拆'), {
      type: 'paragraph',
      body: '-无空格不拆',
    });
  });
});
