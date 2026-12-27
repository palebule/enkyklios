import { useCallback, useEffect, useRef, useState } from 'react';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { BoardNoteKind, FullAppState, NodeStatus, RoadmapNode } from './types.ts';
import 'katex/dist/katex.min.css';
import { BoardText } from './BoardText.tsx';
import mascotAvatar from './assets/mascot-avatar.webp';
import mascotMini from './assets/mascot-mini.webp';

function extractStructured<T>(result: unknown): T | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as {
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as T;
  }
  const text = r.content?.[0]?.text;
  if (typeof text === 'string') {
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }
  return null;
}

function scoreColorClass(score: number): string {
  if (score >= 8) return 'score-peak';
  if (score >= 5) return 'score-steady';
  if (score >= 3) return 'score-dip';
  return 'score-depleted';
}

function statusDotClass(status: NodeStatus): string {
  switch (status) {
    case 'mastered':
      return 'dot-mastered';
    case 'learning':
      return 'dot-learning';
    case 'needs-review':
      return 'dot-review';
    default:
      return 'dot-todo';
  }
}

function formatShortTime(iso: string): string {
  try {
    const d = new Date(iso);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '';
  }
}

function noteKindLabel(kind?: BoardNoteKind): string {
  switch (kind) {
    case 'formula':
      return '公式';
    case 'step':
      return '步骤';
    case 'warning':
      return '易错';
    default:
      return '要点';
  }
}

export function AppRoot() {
  const appRef = useRef<App | null>(null);
  const [connected, setConnected] = useState(false);
  const [canMessage, setCanMessage] = useState(false);
  const [state, setState] = useState<FullAppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const lastStateHashRef = useRef<string>('');

  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const [showSnapForm, setShowSnapForm] = useState(false);
  const [snapStuck, setSnapStuck] = useState('');
  const [snapNext, setSnapNext] = useState('');

  const [recTakeaway, setRecTakeaway] = useState('');
  const [recMinutes, setRecMinutes] = useState('20');
  const [confirmReset, setConfirmReset] = useState(false);

  const [lightbox, setLightbox] = useState<{ src: string; title: string; caption?: string } | null>(
    null
  );

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
      const app = appRef.current;
      if (!app) throw new Error('尚未连接到宿主');
      const result = await app.callServerTool({ name, arguments: args });
      if (result?.isError) {
        const msg = (result.content?.[0] as { text?: string } | undefined)?.text ?? '操作失败';
        throw new Error(msg);
      }
      const parsed = extractStructured<T>(result);
      if (!parsed) throw new Error(`工具 ${name} 返回异常`);
      return parsed;
    },
    []
  );

  const refreshState = useCallback(async (silent = false) => {
    try {
      const next = await callTool<FullAppState>('app_get_state', {});
      const hash = JSON.stringify({
        activeDomainId: next.activeDomainId,
        board: next.store.domains.find((d) => d.id === next.activeDomainId)?.teachingBoard ?? null,
        mastery: next.domainStats?.masteryPercent ?? 0,
        att: next.globalStats.latestAttention?.id ?? null,
        snap: next.store.resumeSnapshot?.savedAt ?? null,
        inbox: next.feishuStatus?.itemCount ?? 0,
        inboxTop: next.feishuStatus?.recentItems[0]?.id ?? null,
        props: next.globalStats.pendingProposalsCount,
      });
      if (!silent || hash !== lastStateHashRef.current) {
        lastStateHashRef.current = hash;
        setState(next);
      }
      if (!silent) setError(null);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : String(err));
    }
  }, [callTool]);

  // Auto-sync live teaching board & mobile inbox every 2.5s while visible
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(() => {
      if (busy || document.visibilityState !== 'visible') return;
      void refreshState(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [connected, busy, refreshState]);

  useEffect(() => {
    let disposed = false;
    const app = new App({ name: 'enkyklios', version: '1.0.0' }, {});
    appRef.current = app;

    const applyHostCtx = (
      ctx:
        | {
            theme?: 'light' | 'dark';
            styles?: { variables?: Parameters<typeof applyHostStyleVariables>[0] };
          }
        | null
        | undefined
    ) => {
      if (!ctx) return;
      if (ctx.theme) {
        applyDocumentTheme(ctx.theme);
        document.documentElement.dataset.theme = ctx.theme;
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables);
      }
    };

    app.ontoolinput = () => {};
    app.ontoolresult = () => {
      void refreshState();
    };
    app.onhostcontextchanged = (ctx) => applyHostCtx(ctx);

    (async () => {
      try {
        await app.connect();
        if (disposed) return;
        applyHostCtx(app.getHostContext());
        setCanMessage(Boolean(app.getHostCapabilities()?.message));
        setConnected(true);
        const initial = await app.callServerTool({ name: 'app_get_state', arguments: {} });
        if (!disposed) {
          const parsed = extractStructured<FullAppState>(initial);
          if (parsed) setState(parsed);
        }
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      disposed = true;
    };
  }, [refreshState]);

  const sendOrCopy = useCallback(
    async (prompt: string, label: string) => {
      const app = appRef.current;
      if (canMessage && app) {
        try {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          });
          notify(`已发送：${label}`);
          return;
        } catch {
          // fallback to clipboard
        }
      }
      try {
        await navigator.clipboard.writeText(prompt);
        notify(`已复制提示词：${label}`);
      } catch {
        notify('当前视图不支持直发消息，请在对话侧边栏打开');
      }
    },
    [canMessage, notify]
  );

  const mutate = useCallback(
    async <R,>(toolName: string, args: Record<string, unknown>, okMsg?: string): Promise<R | null> => {
      setBusy(true);
      try {
        const res = await callTool<R & { state?: FullAppState }>(toolName, args);
        if (res.state) setState(res.state);
        if (okMsg) notify(okMsg);
        return res;
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [callTool, notify]
  );

  if (error && !state) {
    return (
      <div className="hud">
        <div className="card">
          <div className="muted">连接失败：{error}</div>
          <button className="btn" onClick={() => void refreshState()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!connected || !state) {
    return (
      <div className="hud">
        <div className="card muted">加载 Enkyklios 随堂白板…</div>
      </div>
    );
  }

  const domains = state.store.domains;
  const activeDomain =
    domains.find((d) => d.id === state.activeDomainId) ?? domains[0] ?? null;
  const board = activeDomain?.teachingBoard ?? null;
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
  const nextNode: RoadmapNode | null =
    activeDomain?.nodes.find((n) => n.status === 'learning') ??
    activeDomain?.nodes.find((n) => n.status === 'needs-review') ??
    activeDomain?.nodes.find((n) => n.status === 'todo') ??
    activeDomain?.nodes[0] ??
    null;

  const mainlineText = board?.mainlineGoal || nextNode?.title || activeDomain?.goal || '';
  const boardNotes = board?.notes ?? [];
  const hasBoardContent = Boolean(
    boardNotes.length > 0 || board?.activeProblem || (board?.visuals?.length ?? 0) > 0
  );
  const feishuImages = feishu.recentItems.filter((it) => it.type === 'image');
  const feishuTexts = feishu.recentItems.filter((it) => it.type === 'text');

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
    await mutate(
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
    await mutate(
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
      const res = await callTool<{ markdown: string }>('app_export_report', {
        scope: 'active',
        domainId: activeDomain?.id,
      });
      await navigator.clipboard.writeText(res.markdown);
      notify('Markdown 报告已复制');
    } catch (err) {
      notify(err instanceof Error ? err.message : '导出失败');
    }
  };

  const inboxCount = pendingProposals.length + unresolvedMistakes.length;

  return (
    <div className="hud">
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
              <div className="brand-sub">ἐγκύκλιος · 随堂白板</div>
            </div>
          </div>
          <span className="pill-ver">v1.0</span>
        </div>

        <div className="topbar">
          <select
            className="domain-select"
            value={activeDomain?.id ?? ''}
            disabled={busy || domains.length === 0}
            onChange={(e) =>
              void mutate(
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
            onClick={() => void refreshState()}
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

        {activeDomain && mainlineText && (
          <div className="mainline-bar" title={mainlineText}>
            <span className="mainline-tag">📍 主线</span>
            <span className="mainline-text">
              <BoardText text={mainlineText} inline />
            </span>
          </div>
        )}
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
                void sendOrCopy(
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
              onClick={() => void mutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')}
            >
              加载示例先看看
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* 2. 常驻 C 位：实时随堂白板（板书要点 / 公式 / 题卡 / AI 图示） */}
          <section className="card board-card board-live">
            <div className="att-header">
              <span className="section-title board-title-wrap">
                <span className="brand-spark" aria-hidden="true">✦</span>
                <span>随堂白板</span>
                <span className="live-pill" title="每 2.5 秒自动与 AI 板书同步">
                  <span className="live-dot" />
                  LIVE
                </span>
              </span>
              {hasBoardContent && (
                <button
                  className="link-btn"
                  disabled={busy}
                  onClick={() =>
                    void mutate(
                      'app_clear_board',
                      { target: 'all', domainId: activeDomain?.id },
                      '白板已清空'
                    )
                  }
                >
                  清空
                </button>
              )}
            </div>

            {!hasBoardContent ? (
              <div className="board-empty">
                <div className="board-empty-title">黑板已就绪 · 等待板书同步</div>
                <div className="board-empty-desc">
                  聊天框听短句讲解，这里会自动同步<strong>公式要点、当前题卡与 AI 图示</strong>。
                </div>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() =>
                    void sendOrCopy(
                      `请把我们当前要学的「${activeDomain?.name ?? '主题'}${nextNode ? ` · ${nextNode.title}` : ''}」的核心概念/公式/题卡通过 commit_learning_update(boardUpdate=...) 写到侧边栏随堂白板，聊天框只保留简短引导与 1 个提问。`,
                      '同步当前板书'
                    )
                  }
                >
                  ✦ 让 AI 把当前内容写上白板
                </button>
              </div>
            ) : (
              <>
                {boardNotes.length > 0 && (
                  <div className="board-sheet">
                    {boardNotes.map((n) => (
                      <article key={n.id} className={`board-section note-${n.kind ?? 'concept'}`}>
                        <div className="board-section-head">
                          <span className={`chalk-marker marker-${n.kind ?? 'concept'}`} aria-hidden="true" />
                          <span className="board-section-title">
                            {n.title || noteKindLabel(n.kind)}
                          </span>
                          {n.title && (
                            <span className={`note-tag tag-${n.kind ?? 'concept'}`}>
                              {noteKindLabel(n.kind)}
                            </span>
                          )}
                        </div>
                        <BoardText text={n.content} className="board-section-body" />
                      </article>
                    ))}
                  </div>
                )}

                {board?.activeProblem && (
                  <div className="problem-sheet">
                    <div className="att-header">
                      <span className="problem-title">{board.activeProblem.title}</span>
                      <button
                        className="link-btn"
                        disabled={busy}
                        onClick={() =>
                          void mutate(
                            'app_clear_board',
                            { target: 'problem', domainId: activeDomain?.id },
                            '题卡已收起'
                          )
                        }
                      >
                        收起
                      </button>
                    </div>
                    <BoardText text={board.activeProblem.stem} className="problem-stem" />
                    {board.activeProblem.constants && board.activeProblem.constants.length > 0 && (
                      <div className="chip-row">
                        {board.activeProblem.constants.map((c, idx) => (
                          <span key={idx} className="const-chip">
                            <BoardText text={c} inline />
                          </span>
                        ))}
                      </div>
                    )}
                    {board.activeProblem.currentStep && (
                      <div className="problem-step">
                        <strong>当前卡点：</strong>
                        <BoardText text={board.activeProblem.currentStep} inline />
                      </div>
                    )}
                  </div>
                )}

                {board?.visuals && board.visuals.length > 0 && (
                  <div className="visual-grid">
                    {board.visuals.map((v) => (
                      <div
                        key={v.id}
                        className="visual-tile"
                        onClick={() => {
                          if (v.imageDataUrl) {
                            setLightbox({
                              src: v.imageDataUrl,
                              title: v.title,
                              caption: v.caption,
                            });
                          }
                        }}
                      >
                        {v.imageDataUrl ? (
                          <img src={v.imageDataUrl} alt={v.title} />
                        ) : (
                          <div className="visual-fallback">{v.imagePath}</div>
                        )}
                        <div className="visual-meta" title={v.caption || v.title}>
                          {v.title}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>

          {/* 3. 飞书手机收件箱快览（有数据时自动出现） */}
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
                            setLightbox({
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
                            void sendOrCopy(
                              `我刚通过飞书传了一张照片，文件路径是 ${item.imagePath ?? ''}。请先用 read_file 查看并复述题干与已知常数，把题目同步到 Enkyklios 随堂白板，然后一次一步带我解。`,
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

          {/* 4. 此刻下一步主卡 */}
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
                        void sendOrCopy(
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
                        void mutate(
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
                        void sendOrCopy(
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

          {/* 5. 弹性时间胶囊（无逾期负罪感） */}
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
                      void sendOrCopy(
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

      {/* 6. 1 秒注意力快评条 */}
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
                void mutate(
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

      {/* 7. 路线图极简清单 */}
      {activeDomain && activeDomain.nodes.length > 0 && (
        <section className="card list-card">
          <div className="att-header">
            <span className="section-title">
              路线图（{state.domainStats?.masteredCount ?? 0}/{activeDomain.nodes.length}）
            </span>
            <span className="muted tiny">点击展开</span>
          </div>
          <div className="node-list">
            {activeDomain.nodes.map((node) => {
              const isOpen = expandedNodeId === node.id;
              return (
                <div key={node.id} className="node-item">
                  <div className="node-row" onClick={() => toggleNode(node)}>
                    <span className={`dot ${statusDotClass(node.status)}`} />
                    <span className="node-title">{node.title}</span>
                    <span className="node-lvl">{node.masteryLevel}/5</span>
                    <button
                      className="mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void sendOrCopy(
                          `请用苏格拉底方式辅导「${activeDomain.name}」的节点「${node.title}」，一次只问 1 个问题，短句不超过 250 字，末尾附主线锚点。`,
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
                            onClick={() =>
                              void mutate(
                                'app_update_node',
                                {
                                  domainId: activeDomain.id,
                                  nodeId: node.id,
                                  masteryLevel: lv,
                                  status:
                                    lv >= 4 ? 'mastered' : lv === 0 ? 'todo' : 'learning',
                                },
                                `掌握度 ${lv}/5`
                              )
                            }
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
                            void mutate(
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
                            void sendOrCopy(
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
                            void sendOrCopy(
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

      {/* 8. 底部折叠抽屉 */}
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
                    void mutate(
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
                    void mutate(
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
              <button
                className="btn btn-sm btn-ghost"
                disabled={busy}
                onClick={() =>
                  void mutate(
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
            <span className={`status-pill ${feishu.enabled ? 'status-on' : 'status-off'}`}>
              {feishu.enabled ? `已启用 · ${feishu.itemCount} 条` : '未配置'}
            </span>
          </div>

          <div className="detail-actions">
            <button
              className="btn btn-sm btn-ghost"
              disabled={busy}
              onClick={() => void mutate('app_reset_store', { mode: 'demo' }, '已加载示例数据')}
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
                    void mutate('app_reset_store', { mode: 'empty' }, '已清空并备份旧数据');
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

      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <button
            className="lightbox-close"
            onClick={(e) => {
              e.stopPropagation();
              setLightbox(null);
            }}
            aria-label="关闭大图"
          >
            ✕
          </button>
          <img
            src={lightbox.src}
            alt={lightbox.title}
            onClick={(e) => e.stopPropagation()}
          />
          <div className="lightbox-caption">
            <strong>{lightbox.title}</strong>
            {lightbox.caption ? ` · ${lightbox.caption}` : ''}
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
