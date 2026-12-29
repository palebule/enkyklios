import { useEffect, useState, type ReactNode } from 'react';
import type {
  FullAppState,
  LearningDomain,
  ProblemMapItem,
  ProblemStatus,
  RoadmapNode,
  TrickCard,
  WarmupSuggestion,
} from '../types.ts';
import { BoardText } from '../BoardText.tsx';
import { ConceptMapGraph } from '../ConceptMapGraph.tsx';
import { TrickHint } from './TrickHint.tsx';
import { WarmupReviewCard } from './WarmupReviewCard.tsx';
import type { LightboxImage } from './ChalkboardView.tsx';
import {
  formatShortTime,
  problemSourceLabel,
  problemStatusLabel,
  scoreColorClass,
  statusDotClass,
} from '../utils/app-helpers.ts';
import mascotAvatar from '../assets/mascot-avatar.webp';
import mascotMini from '../assets/mascot-mini.webp';

const SHORT_ANSWER_SELF_SCORES = [0, 1, 2, 3, 4, 5] as const;
const SHORT_ANSWER_SCORE_LABELS: Record<number, string> = {
  0: '完全不会',
  1: '没把握',
  2: '偏模糊',
  3: '模糊',
  4: '较熟练',
  5: '完全掌握',
};

export interface WorkspaceViewProps {
  pageSwitch: ReactNode;
  sharedOverlay: ReactNode;
  state: FullAppState;
  domains: LearningDomain[];
  activeDomain: LearningDomain | null;
  busy: boolean;
  canMessage: boolean;
  sprintMode: boolean;
  sessionStreak: number;
  streakPulse: boolean;
  warmupSuggestions: WarmupSuggestion[];
  nextNode: RoadmapNode | null;
  mainlineText: string;
  onToggleSprintMode: () => void;
  onRefreshState: () => void;
  onMutate: <R>(toolName: string, args: Record<string, unknown>, okMsg?: string) => Promise<R | null>;
  onCallTool: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  onSendOrCopy: (prompt: string, label: string) => void;
  onNotify: (msg: string) => void;
  onOpenLightbox: (img: LightboxImage) => void;
  onBumpStreak: (delta?: number) => void;
  onStartWarmup: (item: WarmupSuggestion) => void;
  onSnoozeWarmup: (items: WarmupSuggestion[]) => void;
  onLoadProblemToBoard: (item: ProblemMapItem) => void;
  onUpdateProblemStatus: (item: ProblemMapItem, status: ProblemStatus) => void;
  onDeleteProblem: (problemId: string) => void;
}

export function WorkspaceView({
  pageSwitch,
  sharedOverlay,
  state,
  domains,
  activeDomain,
  busy,
  canMessage,
  sprintMode,
  sessionStreak,
  streakPulse,
  warmupSuggestions,
  nextNode,
  mainlineText,
  onToggleSprintMode,
  onRefreshState,
  onMutate,
  onCallTool,
  onSendOrCopy,
  onNotify,
  onOpenLightbox,
  onBumpStreak,
  onStartWarmup,
  onSnoozeWarmup,
  onLoadProblemToBoard,
  onUpdateProblemStatus,
  onDeleteProblem,
}: WorkspaceViewProps) {
  const [showConceptMap, setShowConceptMap] = useState(false);
  const [selectedConceptId, setSelectedConceptId] = useState<string | null>(null);
  const [problemFilter, setProblemFilter] = useState<'all' | 'todo' | 'needs_review' | 'solved'>(
    'all'
  );
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [showSnapForm, setShowSnapForm] = useState(false);
  const [snapStuck, setSnapStuck] = useState('');
  const [snapNext, setSnapNext] = useState('');
  const [recTakeaway, setRecTakeaway] = useState('');
  const [recMinutes, setRecMinutes] = useState('20');
  const [confirmReset, setConfirmReset] = useState(false);
  const [shortAnswerDrafts, setShortAnswerDrafts] = useState<Record<string, string>>({});
  const [shortAnswerScores, setShortAnswerScores] = useState<Record<string, number>>({});

  const activeDomainId = activeDomain?.id ?? null;
  useEffect(() => {
    setShowConceptMap(false);
    setSelectedConceptId(null);
    setProblemFilter('all');
  }, [activeDomainId]);

  const feishu = state.feishuStatus ?? {
    configured: false,
    enabled: false,
    itemCount: 0,
    recentItems: [],
  };
  const capsules = state.timeCapsules ?? [];
  const latestScore = state.globalStats.latestAttention?.score ?? null;
  const advice = state.globalStats.attentionAdvice;
  const snapshot = state.store.resumeSnapshot;
  const pendingProposals = state.store.profile.profileProposals.filter(
    (p) => p.status === 'pending'
  );
  const unresolvedMistakes = activeDomain
    ? activeDomain.mistakes.filter((m) => !m.resolved)
    : [];

  const conceptMap = activeDomain?.conceptMap ?? null;
  const hasConceptMap = Boolean(
    conceptMap && (conceptMap.oneLiner?.trim() || conceptMap.coreConcepts.length > 0)
  );
  const conceptNameById = new Map(
    (conceptMap?.coreConcepts ?? []).map((c) => [c.id, c.name])
  );
  const selectedConceptName =
    selectedConceptId && conceptNameById.has(selectedConceptId)
      ? conceptNameById.get(selectedConceptId)!
      : null;

  const allTricks: TrickCard[] = activeDomain?.tricks ?? [];
  const getSavedTricksForNode = (nodeId?: string): TrickCard[] => {
    if (!nodeId) return [];
    return allTricks
      .filter((t) => t.status !== 'draft' && t.nodeId === nodeId)
      .slice()
      .sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      });
  };

  const feishuImages = feishu.recentItems.filter((it) => it.type === 'image');
  const feishuTexts = feishu.recentItems.filter((it) => it.type === 'text');
  const allProblems: ProblemMapItem[] = activeDomain?.problemMap ?? [];
  const pmTotal = allProblems.length;
  const pmSolved = allProblems.filter((p) => p.status === 'solved').length;
  const pmNeedsReview = allProblems.filter((p) => p.status === 'needs_review').length;
  const pmTodoCount = allProblems.filter(
    (p) => p.status === 'todo' || p.status === 'in_progress'
  ).length;
  const pmPercent = pmTotal > 0 ? Math.round((pmSolved / pmTotal) * 100) : 0;
  const visibleProblems = allProblems.filter((p) => {
    if (problemFilter === 'todo') return p.status === 'todo' || p.status === 'in_progress';
    if (problemFilter === 'needs_review') return p.status === 'needs_review';
    if (problemFilter === 'solved') return p.status === 'solved';
    return true;
  });
  const inboxCount = pendingProposals.length + unresolvedMistakes.length;

  const toggleNode = (node: RoadmapNode) => {
    if (expandedNodeId === node.id) {
      setExpandedNodeId(null);
      return;
    }
    setExpandedNodeId(node.id);
    setNoteDraft(node.notes ?? '');
  };

  const handleSaveSnapshot = async () => {
    if (!snapStuck.trim() && !snapNext.trim()) return;
    await onMutate(
      'app_log_attention',
      {
        score: latestScore ?? 5,
        trigger: 'switch-away',
        domainId: activeDomain?.id,
        resumeSnapshot: {
          stuckAt: snapStuck.trim() || '暂存当前进度',
          nextStep: snapNext.trim() || '回来从当前节点继续',
        },
      },
      '断点已保存'
    );
    setSnapStuck('');
    setSnapNext('');
    setShowSnapForm(false);
  };

  const handleRecordSession = async () => {
    const mins = Math.max(1, Number.parseInt(recMinutes, 10) || 20);
    await onMutate(
      'app_record_session',
      {
        domainId: activeDomain?.id,
        durationMinutes: mins,
        takeaways: recTakeaway.trim() ? [recTakeaway.trim()] : [],
      },
      '复盘已记录'
    );
    setRecTakeaway('');
  };

  const handleExport = async () => {
    try {
      const res = await onCallTool<{ markdown: string }>('app_export_report', {
        scope: 'active',
        domainId: activeDomain?.id,
      });
      await navigator.clipboard.writeText(res.markdown);
      onNotify('Markdown 报告已复制');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导出失败');
    }
  };

  return (
    <div className="hud">
      <div className="workspace-nav-row">
        {pageSwitch}
        <div className="workspace-nav-right">
          {sessionStreak > 0 && (
            <span
              className={`ws-streak-pill ${streakPulse ? 'is-pulsing' : ''}`}
              aria-live="polite"
            >
              ✦ 连击 {sessionStreak} 步
            </span>
          )}
          <button
            type="button"
            className={`ws-sprint-btn ${sprintMode ? 'active' : ''}`}
            aria-pressed={sprintMode}
            disabled={busy}
            title={
              sprintMode
                ? '极速专注模式已开启：AI 每轮 2–3 句短回复、只抛 1 个小步问题（点击关闭）'
                : '开启极速专注模式：把每轮 AI 回复压到 2–3 句，减少等待走神'
            }
            onClick={onToggleSprintMode}
          >
            {sprintMode ? '⚡ 极速中' : '⚡ 极速'}
          </button>
          <span className="pill-ver">v1.0</span>
        </div>
      </div>

      {/* 1. 顶部品牌 + 领域切换 + 主线锚点 */}
      <header className="topbar-wrap">
        <div className="brand-row">
          <div className="brand-mark">
            <img className="brand-avatar" src={mascotAvatar} alt="Enkyklios" />
            <div className="brand-text">
              <div className="brand-title-line">
                <span className="brand-title">Enkyklios</span>
                <span className="brand-spark" aria-hidden="true">✦</span>
              </div>
              <div className="brand-sub">ἐγκύκλιος · 学习工作台</div>
            </div>
          </div>
        </div>

        <div className="topbar">
          <select
            className="domain-select"
            value={activeDomain?.id ?? ''}
            disabled={busy || domains.length === 0}
            onChange={(e) =>
              void onMutate(
                'app_switch_domain',
                { action: 'switch', domainId: e.target.value },
                '已切换领域'
              )
            }
          >
            {domains.length === 0 && <option value="">尚未创建学习领域</option>}
            {domains.map((d) => (
              <option key={d.id} value={d.id}>
                {d.icon} {d.name}
              </option>
            ))}
          </select>
          <span className="pill">{state.domainStats?.masteryPercent ?? 0}%</span>
          <button
            className="icon-btn"
            title="刷新"
            onClick={onRefreshState}
            disabled={busy}
          >
            ↻
          </button>
        </div>

        <div
          className="progress-track"
          aria-label={`掌握度 ${state.domainStats?.masteryPercent ?? 0}%`}
        >
          <div
            className="progress-fill"
            style={{
              width: `${Math.max(0, Math.min(100, state.domainStats?.masteryPercent ?? 0))}%`,
            }}
          />
        </div>

        {activeDomain && hasConceptMap && conceptMap ? (
          <div className="concept-mainline-wrap">
            <div className="mainline-bar concept-mainline-bar" title={conceptMap.oneLiner || mainlineText}>
              <span className="mainline-tag">主线：</span>
              <span className="mainline-text">
                {conceptMap.oneLiner ? (
                  <BoardText text={conceptMap.oneLiner} inline />
                ) : (
                  <BoardText text={mainlineText} inline />
                )}
              </span>
              {conceptMap.coreConcepts.length > 0 && (
                <button
                  type="button"
                  className={`concept-map-toggle ${showConceptMap ? 'active' : ''}`}
                  aria-expanded={showConceptMap}
                  onClick={() => setShowConceptMap((v) => !v)}
                >
                  {showConceptMap ? '收起' : '关系图'}
                </button>
              )}
            </div>
            {showConceptMap && conceptMap.coreConcepts.length > 0 && (
              <ConceptMapGraph
                concepts={conceptMap.coreConcepts}
                nodes={activeDomain.nodes}
                selectedConceptId={selectedConceptId}
                onSelectConcept={(id) => setSelectedConceptId(id || null)}
              />
            )}
          </div>
        ) : activeDomain && mainlineText ? (
          <div className="mainline-bar" title={mainlineText}>
            <span className="mainline-tag">📍 主线</span>
            <span className="mainline-text">
              <BoardText text={mainlineText} inline />
            </span>
          </div>
        ) : null}
      </header>

      {/* 空状态：干净的 30 秒开场引导 */}
      {domains.length === 0 ? (
        <section className="card onboarding-card">
          <div className="mascot-hero-wrap">
            <img className="mascot-hero" src={mascotMini} alt="Enkyklios mascot" />
          </div>
          <div className="onboarding-title">欢迎使用 Enkyklios ✦</div>
          <div className="onboarding-desc">
            拆掉知识门槛、防跑偏主线锚点、注意力节律与弹性时间胶囊。<br />
            零配置即可开始你的第一门学科或技能。
          </div>
          <div className="onboarding-actions">
            <button
              className="btn btn-primary"
              onClick={() =>
                onSendOrCopy(
                  '我想用 Enkyklios 系统学习一门新东西，请用 30 秒极速问我几个问题完成学习画像建档，然后帮我拆解底层逻辑和路线图。',
                  '开始建档'
                )
              }
            >
              ▶ 开始学一门新东西（30 秒建档）
            </button>
            <button
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => void onMutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')}
            >
              加载示例先看看
            </button>
          </div>
        </section>
      ) : (
        <>
          {warmupSuggestions.length > 0 && (
            <WarmupReviewCard
              suggestions={warmupSuggestions}
              busy={busy}
              onStartWarmup={onStartWarmup}
              onSnoozeWarmup={onSnoozeWarmup}
            />
          )}
          {/* 2. 飞书手机收件箱快览（有数据时自动出现） */}
          {feishu.recentItems.length > 0 && (
            <section className="card">
              <div className="att-header">
                <span className="section-title">📱 手机收件箱（最近 {feishu.recentItems.length} 条）</span>
                <span className="tiny muted">共 {feishu.itemCount} 条</span>
              </div>

              {feishuImages.length > 0 && (
                <div className="visual-grid">
                  {feishuImages.map((item) => (
                    <div key={item.id} className="inbox-tile">
                      {item.imageDataUrl ? (
                        <img
                          className="inbox-thumb"
                          src={item.imageDataUrl}
                          alt="飞书照片"
                          onClick={() =>
                            onOpenLightbox({
                              src: item.imageDataUrl!,
                              title: `手机传图 · ${formatShortTime(item.receivedAt)}`,
                              caption: item.imagePath,
                            })
                          }
                        />
                      ) : (
                        <div className="visual-fallback">{item.imagePath}</div>
                      )}
                      <div className="inbox-footer">
                        <span className="inbox-time">{formatShortTime(item.receivedAt)}</span>
                        <button
                          className="mini-btn"
                          onClick={() =>
                            onSendOrCopy(
                              `我刚通过飞书传了一张照片，文件路径是 ${item.imagePath ?? ''}。请先用 read_file 查看并复述题干与已知常数，把题目通过 open_enkyklios(boardUpdate=...) 同步到 Enkyklios 侧边栏大黑板，然后一次一步带我解。`,
                              '讲这题'
                            )
                          }
                        >
                          讲这题
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {feishuTexts.map((item) => (
                <div key={item.id} className="inbox-text-item">
                  <span>{item.text}</span>
                  <span className="inbox-time">{formatShortTime(item.receivedAt)}</span>
                </div>
              ))}
            </section>
          )}

          {/* 3. 此刻下一步主卡 */}
          <section className="card hero hero-with-mascot">
            <div className="hero-body">
              {snapshot ? (
                <>
                  <div className="hero-label">⏸ 上次断点</div>
                  <div className="hero-stuck">{snapshot.stuckAt}</div>
                  <div className="hero-next">→ {snapshot.nextStep}</div>
                  <div className="hero-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() =>
                        onSendOrCopy(
                          `继续学习「${activeDomain?.name ?? '当前领域'}」。上次断点：${snapshot.stuckAt}；下一步：${snapshot.nextStep}。按短句、一步一步带我继续，末尾保留主线锚点。`,
                          '继续这一步'
                        )
                      }
                    >
                      ▶ 继续这一步
                    </button>
                    <button
                      className="btn btn-ghost"
                      disabled={busy}
                      onClick={() =>
                        void onMutate(
                          'app_log_attention',
                          {
                            score: latestScore ?? 7,
                            trigger: 'manual',
                            clearResumeSnapshot: true,
                          },
                          '断点已清除'
                        )
                      }
                    >
                      清除
                    </button>
                  </div>
                </>
              ) : nextNode ? (
                <>
                  <div className="hero-label">🎯 下一步推荐</div>
                  <div className="hero-next">{nextNode.title}</div>
                  <div className="hero-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() =>
                        onSendOrCopy(
                          `开始学习「${activeDomain?.name ?? ''}」的节点「${nextNode.title}」。先问我注意力 1-10 和这次有多少时间，再按短句一步一步带我学。`,
                          nextNode.title
                        )
                      }
                    >
                      ▶ 开始学
                    </button>
                  </div>
                </>
              ) : (
                <div className="muted">还没有学习节点，直接在对话里说「我想学 XXX」即可自动拆解。</div>
              )}
            </div>
            <img className="hero-mascot" src={mascotMini} alt="Enkyklios" />
          </section>

          {/* 4. 弹性时间胶囊（无逾期负罪感） */}
          {capsules.length > 0 && (
            <section className="card">
              <div className="att-header">
                <span className="section-title">⏱ 弹性时间胶囊</span>
                <span className="tiny muted">按你此刻时间选</span>
              </div>
              <div className="capsule-row">
                {capsules.map((cap) => (
                  <button
                    key={cap.duration}
                    className="capsule-btn"
                    onClick={() =>
                      onSendOrCopy(
                        `我现在有 ${cap.duration} 时间学习「${activeDomain?.name ?? ''}」。建议任务：${cap.task}。请按这个时长设好闹钟并开始带我学。`,
                        cap.label
                      )
                    }
                  >
                    <span className="capsule-dur">{cap.duration}</span>
                    <span className="capsule-desc">{cap.task}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {/* 5. 1 秒注意力快评条 */}
      <section className="card">
        <div className="att-header">
          <span className="section-title">注意力 1–10</span>
          <button className="link-btn" onClick={() => setShowSnapForm((v) => !v)}>
            {showSnapForm ? '收起' : '⏸ 存断点'}
          </button>
        </div>
        <div className="score-row">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <button
              key={n}
              className={`score-btn tier-${scoreColorClass(n)} ${latestScore === n ? `active ${scoreColorClass(n)}` : ''}`}
              disabled={busy}
              onClick={() =>
                void onMutate(
                  'app_log_attention',
                  {
                    score: n,
                    trigger: 'manual',
                    domainId: activeDomain?.id,
                  },
                  `已记 ${n}/10`
                )
              }
            >
              {n}
            </button>
          ))}
        </div>
        {latestScore !== null && (
          <div className="att-advice att-companion">
            <img className="companion-avatar" src={mascotAvatar} alt="" aria-hidden="true" />
            <div className="companion-text">
              <strong className={scoreColorClass(latestScore)}>
                {latestScore}/10 {advice.label}
              </strong>
              <span> · {advice.restAction}</span>
            </div>
          </div>
        )}

        {showSnapForm && (
          <div className="inline-form">
            <input
              className="input"
              placeholder="卡在哪里？"
              value={snapStuck}
              onChange={(e) => setSnapStuck(e.target.value)}
            />
            <input
              className="input"
              placeholder="回来第一步看什么？"
              value={snapNext}
              onChange={(e) => setSnapNext(e.target.value)}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => void handleSaveSnapshot()}
            >
              保存断点
            </button>
          </div>
        )}
      </section>

      {/* 6. 路线图极简清单 */}
      {activeDomain && activeDomain.nodes.length > 0 && (
        <section className="card list-card">
          <div className="att-header">
            <span className="section-title">
              路线图（{state.domainStats?.masteredCount ?? 0}/{activeDomain.nodes.length}）
            </span>
            {selectedConceptName ? (
              <span className="roadmap-concept-pill">
                <span>主干：{selectedConceptName}</span>
                <button
                  type="button"
                  className="roadmap-concept-clear"
                  aria-label="清除概念高亮"
                  onClick={() => setSelectedConceptId(null)}
                >
                  ×
                </button>
              </span>
            ) : (
              <span className="muted tiny">点击展开</span>
            )}
          </div>
          <div className="node-list">
            {activeDomain.nodes.map((node) => {
              const isOpen = expandedNodeId === node.id;
              const parentName = node.parentConceptId
                ? conceptNameById.get(node.parentConceptId) ?? null
                : null;
              const isConceptMatch =
                selectedConceptId !== null && node.parentConceptId === selectedConceptId;
              const isConceptDim = selectedConceptId !== null && !isConceptMatch;
              return (
                <div
                  key={node.id}
                  className={`node-item ${isConceptMatch ? 'node-concept-match' : ''} ${isConceptDim ? 'node-concept-dim' : ''}`}
                >
                  <div className="node-row" onClick={() => toggleNode(node)}>
                    <span className={`dot ${statusDotClass(node.status)}`} />
                    <span className="node-title">{node.title}</span>
                    {node.tier === 'core' && (
                      <span className="node-tier-core" title="主干核心节点">
                        主干
                      </span>
                    )}
                    {parentName && (
                      <span
                        className="node-concept-tag"
                        title={`归属主干：${parentName}`}
                      >
                        {parentName}
                      </span>
                    )}
                    <span className="node-lvl">{node.masteryLevel}/5</span>
                    <button
                      className="mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSendOrCopy(
                          `请用苏格拉底方式辅导「${activeDomain.name}」的节点「${node.title}」，一次只推 1 个认知点并只问 1 个核心问题（单步讲透），同时把核心板书通过 open_enkyklios(boardUpdate=...) 同步到侧边栏大黑板，末尾附主线锚点。`,
                          node.title
                        );
                      }}
                    >
                      问AI
                    </button>
                  </div>
                  {isOpen && (
                    <div className="node-detail">
                      <div className="lvl-row">
                        {[0, 1, 2, 3, 4, 5].map((lv) => (
                          <button
                            key={lv}
                            className={`lvl-btn ${node.masteryLevel === lv ? 'active' : ''}`}
                            disabled={busy}
                            onClick={async () => {
                              const wasMastered = node.status === 'mastered';
                              const res = await onMutate(
                                'app_update_node',
                                {
                                  domainId: activeDomain.id,
                                  nodeId: node.id,
                                  masteryLevel: lv,
                                  status:
                                    lv >= 4 ? 'mastered' : lv === 0 ? 'todo' : 'learning',
                                },
                                `掌握度 ${lv}/5`
                              );
                              if (res && lv >= 4 && !wasMastered) {
                                onBumpStreak(1);
                              }
                            }}
                          >
                            {lv}
                          </button>
                        ))}
                      </div>
                      <div className="note-row">
                        <input
                          className="input"
                          placeholder="一句笔记…"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                        />
                        <button
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() =>
                            void onMutate(
                              'app_update_node',
                              {
                                domainId: activeDomain.id,
                                nodeId: node.id,
                                notes: noteDraft,
                              },
                              '笔记已存'
                            )
                          }
                        >
                          存
                        </button>
                      </div>
                      <div className="detail-actions">
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            onSendOrCopy(
                              `用大白话+类比重新讲一下「${activeDomain.name}」的「${node.title}」，控制在 200 字内。`,
                              '人话重讲'
                            )
                          }
                        >
                          人话重讲
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            onSendOrCopy(
                              `围绕「${activeDomain.name}」的「${node.title}」给我出 1 道防剧透巩固题。`,
                              '出题'
                            )
                          }
                        >
                          出题
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 7. 底部折叠抽屉 */}
      {activeDomain && (
        <details className="drawer pm-drawer">
          <summary>
            <span className="summary-left">
              <span>📋 考点题库（已打穿 {pmSolved}/{pmTotal}）</span>
              {pmNeedsReview > 0 && (
                <span className="badge pm-review-badge">{pmNeedsReview}</span>
              )}
              {pmTotal > 0 && pmNeedsReview === 0 && (
                <span className="badge pm-ok-badge">{pmPercent}%</span>
              )}
            </span>
            <span className="chevron" aria-hidden="true">▾</span>
          </summary>
          <div className="drawer-body">
            {pmTotal > 0 && (
              <div className="pm-progress-wrap">
                <div className="pm-progress-track" aria-label={`考点题库覆盖率 ${pmPercent}%`}>
                  <div
                    className="pm-progress-fill"
                    style={{ width: `${Math.max(0, Math.min(100, pmPercent))}%` }}
                  />
                </div>
                <span className="pm-progress-label">覆盖 {pmPercent}%</span>
              </div>
            )}

            <div className="pm-filters" role="tablist" aria-label="考点题库筛选">
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'all'}
                className={`pm-filter-btn ${problemFilter === 'all' ? 'active' : ''}`}
                onClick={() => setProblemFilter('all')}
              >
                全部 ({pmTotal})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'todo'}
                className={`pm-filter-btn ${problemFilter === 'todo' ? 'active' : ''}`}
                onClick={() => setProblemFilter('todo')}
              >
                待刷 ({pmTodoCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'needs_review'}
                className={`pm-filter-btn ${problemFilter === 'needs_review' ? 'active' : ''}`}
                onClick={() => setProblemFilter('needs_review')}
              >
                错题 ({pmNeedsReview})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={problemFilter === 'solved'}
                className={`pm-filter-btn ${problemFilter === 'solved' ? 'active' : ''}`}
                onClick={() => setProblemFilter('solved')}
              >
                已打穿 ({pmSolved})
              </button>
            </div>

            {visibleProblems.length === 0 ? (
              <div className="pm-empty">
                <div className="muted">
                  {pmTotal === 0
                    ? '还没录入考点题库。发教材习题、划重点、真题或作业照片即可自动入库。'
                    : '当前筛选下暂无题目。'}
                </div>
                {pmTotal === 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() =>
                      onSendOrCopy(
                        `请围绕「${activeDomain.name}${nextNode ? ` · ${nextNode.title}` : ''}」整理 3–5 道覆盖核心概念与高频易错点的练习题，调用 save_learning_plan(kind="problem_map", items=[...]) 写入考点题库（不要剧透答案与解析）。`,
                        '生成本节考点题单'
                      )
                    }
                  >
                    ✦ 让 AI 生成本节考点题单
                  </button>
                )}
              </div>
            ) : (
              <div className="pm-list">
                {visibleProblems.map((item) => {
                  const srcLabel = problemSourceLabel(item.source);
                  return (
                    <div
                      key={item.id}
                      className={`sub-card pm-card is-${item.status}`}
                      onClick={() => onLoadProblemToBoard(item)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onLoadProblemToBoard(item);
                        }
                      }}
                    >
                      <div className="pm-card-head">
                        <div className="pm-tags">
                          <span className={`pm-status-pill is-${item.status}`}>
                            {problemStatusLabel(item.status)}
                          </span>
                          <span className="pm-concept-tag">{item.conceptTag}</span>
                          {srcLabel && <span className="pm-source-tag">{srcLabel}</span>}
                        </div>
                        <span className="pm-attempts">试 {item.attempts} 次</span>
                      </div>
                      <div className="pm-title">{item.title}</div>
                      <BoardText text={item.prompt} className="pm-prompt" />
                      {item.status === 'needs_review' && item.lastErrorReason && (
                        <div className="pm-error-reason">
                          <strong>错因：</strong>
                          {item.lastErrorReason}
                        </div>
                      )}
                      <div className="pm-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="mini-btn pm-load-btn"
                          disabled={busy}
                          onClick={() => onLoadProblemToBoard(item)}
                        >
                          📌 上黑板
                        </button>
                        {item.status === 'solved' ? (
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={busy}
                            onClick={() => onUpdateProblemStatus(item, 'todo')}
                          >
                            ↺ 重刷
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="mini-btn pm-solve-btn"
                            disabled={busy}
                            onClick={() => onUpdateProblemStatus(item, 'solved')}
                          >
                            ✓ 打穿
                          </button>
                        )}
                        <button
                          type="button"
                          className="mini-btn pm-del-btn"
                          disabled={busy}
                          aria-label="删除这道题"
                          title="删除这道题"
                          onClick={() => onDeleteProblem(item.id)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </details>
      )}

      {activeDomain && (
        <details className="drawer">
          <summary>
            <span>破壁卡 &amp; 术语人话</span>
            <span className="chevron" aria-hidden="true">▾</span>
          </summary>
          <div className="drawer-body">
            {activeDomain.barrierMap.plainOrigin && (
              <p className="plain-p">{activeDomain.barrierMap.plainOrigin}</p>
            )}
            {activeDomain.barrierMap.fakeDifficulty.length > 0 && (
              <div className="mini-block">
                <div className="mini-label">假难（别被吓到）</div>
                <div className="muted">{activeDomain.barrierMap.fakeDifficulty.join('；')}</div>
              </div>
            )}
            {activeDomain.barrierMap.realDifficulty.length > 0 && (
              <div className="mini-block">
                <div className="mini-label">真难（花精力啃）</div>
                <div>{activeDomain.barrierMap.realDifficulty.join('；')}</div>
              </div>
            )}
            {activeDomain.barrierMap.jargonTranslator.length > 0 && (
              <div className="mini-block">
                <div className="mini-label">术语翻译</div>
                {activeDomain.barrierMap.jargonTranslator.map((j, idx) => (
                  <div key={idx} className="jargon-row">
                    <strong>{j.term}</strong>：{j.plainMeaning}
                  </div>
                ))}
              </div>
            )}
          </div>
        </details>
      )}

      {activeDomain && activeDomain.quizzes.length > 0 && (
        <details className="drawer">
          <summary>
            <span className="summary-left">
              <span>测验题</span>
              <span className="badge quiz-badge">{activeDomain.quizzes.length}</span>
            </span>
            <span className="chevron" aria-hidden="true">▾</span>
          </summary>
          <div className="drawer-body">
            {activeDomain.quizzes.map((q) => {
              const lastAttempt = q.userAttempts[q.userAttempts.length - 1];
              const answered = Boolean(lastAttempt);
              const matchedTricks = getSavedTricksForNode(q.nodeId);
              const draftAns = shortAnswerDrafts[q.id] ?? '';
              const selectedSelfScore = shortAnswerScores[q.id] ?? 3;
              return (
                <div key={q.id} className="sub-card quiz-card">
                  <div className="quiz-card-head">
                    <span className="mini-label">
                      {q.type === 'mcq' ? '选择题' : '简答题'}
                    </span>
                    {answered && (
                      <span
                        className={`quiz-status-pill ${lastAttempt.isCorrect ? 'is-ok' : 'is-bad'}`}
                      >
                        {lastAttempt.isCorrect ? '已答对' : '待巩固'}
                        {q.type === 'short-answer' && typeof lastAttempt.selfScore === 'number'
                          ? ` · ${lastAttempt.selfScore}/5`
                          : ''}
                      </span>
                    )}
                  </div>
                  <BoardText text={q.question} className="quiz-question" />
                  <TrickHint tricks={matchedTricks} />
                  {q.type === 'mcq' && q.options && q.options.length > 0 && (
                    <div className="quiz-options">
                      {q.options.map((opt, idx) => {
                        const choice = opt.match(/^([A-D])/i)?.[1]?.toUpperCase() ?? opt;
                        const isPicked = Boolean(
                          lastAttempt?.userAnswer?.trim().toUpperCase().startsWith(choice)
                        );
                        return (
                          <button
                            key={idx}
                            type="button"
                            className={`quiz-option-btn ${isPicked ? (lastAttempt?.isCorrect ? 'is-correct' : 'is-wrong') : ''}`}
                            disabled={busy}
                            onClick={async () => {
                              const res = await onMutate(
                                'app_submit_quiz_answer',
                                {
                                  domainId: activeDomain.id,
                                  quizId: q.id,
                                  userAnswer: choice,
                                },
                                '已提交答案'
                              );
                              if (res) onBumpStreak(1);
                            }}
                          >
                            <BoardText text={opt} inline />
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {q.type === 'short-answer' && (
                    <div className="quiz-short-answer">
                      <div className="note-row">
                        <input
                          className="input"
                          placeholder="先写下你的思路…"
                          value={draftAns}
                          onChange={(e) =>
                            setShortAnswerDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={busy || !draftAns.trim()}
                          onClick={async () => {
                            const res = await onMutate(
                              'app_submit_quiz_answer',
                              {
                                domainId: activeDomain.id,
                                quizId: q.id,
                                userAnswer: draftAns.trim(),
                                selfScore: selectedSelfScore,
                              },
                              `已提交自检（自评 ${selectedSelfScore}/5）`
                            );
                            if (res) {
                              setShortAnswerDrafts((prev) => ({ ...prev, [q.id]: '' }));
                              onBumpStreak(1);
                            }
                          }}
                        >
                          提交
                        </button>
                      </div>
                      <div
                        className="quiz-self-score-row"
                        role="radiogroup"
                        aria-label="简答题自评分数（0 到 5 分）"
                      >
                        <span className="quiz-self-score-label">
                          自评 {selectedSelfScore}/5 · {SHORT_ANSWER_SCORE_LABELS[selectedSelfScore]}
                        </span>
                        <div className="quiz-self-score-btns">
                          {SHORT_ANSWER_SELF_SCORES.map((score) => {
                            const tierClass =
                              score <= 1 ? 'is-tier-low' : score <= 3 ? 'is-tier-mid' : 'is-tier-high';
                            return (
                              <button
                                key={score}
                                type="button"
                                role="radio"
                                aria-checked={selectedSelfScore === score}
                                title={`${score} 分 · ${SHORT_ANSWER_SCORE_LABELS[score]}`}
                                className={`quiz-score-btn ${tierClass} ${selectedSelfScore === score ? 'active' : ''}`}
                                disabled={busy}
                                onClick={() =>
                                  setShortAnswerScores((prev) => ({ ...prev, [q.id]: score }))
                                }
                              >
                                {score}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                  {answered && (q.answer || q.explanation) && (
                    <div className="quiz-feedback">
                      {q.answer && (
                        <div>
                          <strong>参考答案：</strong>
                          <BoardText text={q.answer} inline />
                        </div>
                      )}
                      {q.explanation && (
                        <div className="muted">
                          <strong>解析：</strong>
                          <BoardText text={q.explanation} inline />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      )}

      <details className="drawer">
        <summary>
          <span className="summary-left">
            <span>待确认建议 &amp; 错题本</span>
            {inboxCount > 0 && <span className="badge">{inboxCount}</span>}
          </span>
          <span className="chevron" aria-hidden="true">▾</span>
        </summary>
        <div className="drawer-body">
          {pendingProposals.length === 0 && unresolvedMistakes.length === 0 && (
            <div className="muted">暂无待处理项</div>
          )}
          {pendingProposals.map((p) => (
            <div key={p.id} className="sub-card">
              <div className="mini-label">画像建议</div>
              <div>{p.reason}</div>
              <div className="detail-actions">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() =>
                    void onMutate(
                      'app_decide_proposal',
                      { proposalId: p.id, decision: 'accept' },
                      '已采纳'
                    )
                  }
                >
                  采纳
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={busy}
                  onClick={() =>
                    void onMutate(
                      'app_decide_proposal',
                      { proposalId: p.id, decision: 'dismiss' },
                      '已忽略'
                    )
                  }
                >
                  忽略
                </button>
              </div>
            </div>
          ))}
          {unresolvedMistakes.map((m) => (
            <div key={m.id} className="sub-card">
              <div className="mini-label">错题 · {m.errorReason}</div>
              <div>{m.questionSnapshot}</div>
              <TrickHint tricks={getSavedTricksForNode(m.nodeId)} />
              <button
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() =>
                  void onMutate(
                    'app_resolve_mistake',
                    { domainId: activeDomain?.id, mistakeId: m.id, resolved: true },
                    '已标记掌握'
                  )
                }
              >
                标记已掌握
              </button>
            </div>
          ))}
        </div>
      </details>

      <details className="drawer">
        <summary>
          <span>复盘 / 导出 / 数据与飞书</span>
          <span className="chevron" aria-hidden="true">▾</span>
        </summary>
        <div className="drawer-body">
          {activeDomain && (
            <>
              <div className="note-row">
                <input
                  className="input"
                  placeholder="一句话收获…"
                  value={recTakeaway}
                  onChange={(e) => setRecTakeaway(e.target.value)}
                />
                <input
                  className="input mins-input"
                  type="number"
                  min={1}
                  max={240}
                  value={recMinutes}
                  onChange={(e) => setRecMinutes(e.target.value)}
                  title="时长（分钟）"
                />
              </div>
              <div className="detail-actions">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={busy}
                  onClick={() => void handleRecordSession()}
                >
                  保存复盘
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={busy}
                  onClick={() => void handleExport()}
                >
                  复制 Markdown 报告
                </button>
              </div>
            </>
          )}

          <div className="status-row">
            <span>飞书手机传图（可选）</span>
            <span
              className={`status-pill ${feishu.enabled ? 'status-on' : 'status-off'}`}
              title={feishu.lastError || undefined}
            >
              {feishu.enabled
                ? `已启用 · ${feishu.itemCount} 条`
                : feishu.configured
                  ? feishu.lastError
                    ? '已配置 · 连接异常'
                    : '已配置 · 连接未就绪'
                  : '未配置'}
            </span>
          </div>
          {!feishu.configured && (
            <div className="feishu-guide-hint">
              <div>
                可选增强：配置{' '}
                <code>~/.gemini/antigravity/plugin_data/enkyklios/feishu.json</code>（或{' '}
                <code>FEISHU_APP_ID</code> / <code>FEISHU_APP_SECRET</code>），通过长连接零公网 IP 手机拍照传题。详见{' '}
                <code>docs/feishu-setup.md</code>。
              </div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      '{\n  "appId": "cli_xxxxx",\n  "appSecret": "xxxxx"\n}\n'
                    );
                    onNotify('已复制 feishu.json 配置模板');
                  } catch {
                    onNotify('复制失败，请参考 docs/feishu-setup.md');
                  }
                }}
              >
                复制 feishu.json 模板
              </button>
            </div>
          )}

          <div className="detail-actions">
            <button
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => void onMutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')}
            >
              加载示例数据
            </button>
            {confirmReset ? (
              <>
                <button
                  className="btn btn-sm btn-danger"
                  disabled={busy}
                  onClick={() => {
                    setConfirmReset(false);
                    void onMutate('app_reset_store', { mode: 'empty' }, '已清空并备份旧数据');
                  }}
                >
                  确认清空
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => setConfirmReset(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() => setConfirmReset(true)}
              >
                清空重置
              </button>
            )}
          </div>
        </div>
      </details>

      {!canMessage && (
        <div className="tiny muted foot-note">全局视图：AI 按钮会自动复制提示词</div>
      )}

      {sharedOverlay}
    </div>
  );
}
