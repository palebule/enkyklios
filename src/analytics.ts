import type {
  AppStore,
  AttentionAdvice,
  AttentionSample,
  DomainStats,
  EnergyPeriod,
  GlobalStats,
  LearnerProfile,
  LearningDomain,
  PeriodAttentionStat,
  RecommendedTask,
  RoadmapNode,
} from './types.ts';

export function evaluateAttention(score: number): AttentionAdvice {
  const s = Math.max(1, Math.min(10, Math.round(score)));
  if (s >= 8) {
    return {
      band: 'peak',
      label: '黄金专注态',
      strategy: '主攻 core-hard 真难节点、苏格拉底深度推导、高压变式题；单节最多 3–4 个新信息块。',
      restAction: '无需打断，完成当前节点或到达专注块时限后再评估一次。',
      maxNewChunks: 4,
      stopNewHardConcepts: false,
      recommendSnapshot: false,
      colorToken: 'success',
    };
  }
  if (s >= 5) {
    return {
      band: 'steady',
      label: '平稳 / 轻度耗散',
      strategy: '切换中等负荷：破壁人话阅读、术语词典回顾、已有错题复盘或轻量实操；单问更短。',
      restAction: '保持节奏，适当增加正向反馈与小步验证。',
      maxNewChunks: 2,
      stopNewHardConcepts: false,
      recommendSnapshot: false,
      colorToken: 'info',
    };
  }
  if (s >= 3) {
    return {
      band: 'dip',
      label: '注意力滑坡态',
      strategy: '停止引入新硬核概念！仅允许 1 道极轻回顾题或简短收尾总结。',
      restAction: '强烈建议立刻做 2–5 分钟微休息（闭眼 / 远眺 / 拉伸，别刷手机）。',
      maxNewChunks: 1,
      stopNewHardConcepts: true,
      recommendSnapshot: false,
      colorToken: 'warning',
    };
  }
  return {
    band: 'depleted',
    label: '耗竭 / 走神态',
    strategy: '立即暂停推进，不要把注意力耗竭误判成「自己学不会」。',
    restAction: '用 10 秒保存断点快照，然后进行 10–20 分钟离线真恢复（走动 / 喝水 / 发呆，别刷手机）。',
    maxNewChunks: 0,
    stopNewHardConcepts: true,
    recommendSnapshot: true,
    colorToken: 'danger',
  };
}

export function getEnergyPeriod(hourOfDay: number): EnergyPeriod {
  const h = ((hourOfDay % 24) + 24) % 24;
  if (h >= 6 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'afternoon';
  if (h >= 18 && h < 23) return 'evening';
  return 'late-night';
}

export function getLatestAttention(samples: AttentionSample[]): AttentionSample | null {
  if (!samples.length) return null;
  let latest = samples[0];
  let latestTs = Date.parse(latest.timestamp) || 0;
  for (let i = 1; i < samples.length; i++) {
    const ts = Date.parse(samples[i].timestamp) || 0;
    if (ts >= latestTs) {
      latest = samples[i];
      latestTs = ts;
    }
  }
  return latest;
}

export function computeNextReview(
  currentInterval: number,
  currentEase: number,
  quality0to5: number,
  now = new Date()
): { reviewIntervalDays: number; ease: number; nextReviewAt: string } {
  const q = Math.max(0, Math.min(5, Math.round(quality0to5)));
  let ease = Number.isFinite(currentEase) ? currentEase : 2.5;
  let interval = Math.max(1, Number.isFinite(currentInterval) ? Math.round(currentInterval) : 1);

  if (q < 3) {
    interval = 1;
    ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
  } else {
    const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02);
    ease = Math.max(1.3, Math.min(3.0, Number((ease + delta).toFixed(2))));
    if (interval <= 1) {
      interval = q >= 4 ? 3 : 2;
    } else {
      const mult = q === 5 ? ease * 1.15 : q === 4 ? ease : Math.max(1.2, ease * 0.85);
      interval = Math.max(interval + 1, Math.min(180, Math.round(interval * mult)));
    }
  }

  const next = new Date(now.getTime() + interval * 24 * 60 * 60 * 1000);
  return {
    reviewIntervalDays: interval,
    ease,
    nextReviewAt: next.toISOString(),
  };
}

export function isNodeDueForReview(node: RoadmapNode, now = new Date()): boolean {
  if (node.status === 'needs-review') return true;
  if (!node.nextReviewAt) return false;
  const ts = Date.parse(node.nextReviewAt);
  if (Number.isNaN(ts)) return false;
  return ts <= now.getTime();
}

export function computeDomainStats(
  domain: LearningDomain,
  latestScore: number | null,
  now = new Date()
): DomainStats {
  const totalNodes = domain.nodes.length;
  const masterySum = domain.nodes.reduce((acc, n) => acc + Math.max(0, Math.min(5, n.masteryLevel)), 0);
  const masteryPercent = totalNodes > 0 ? Math.round((masterySum / (totalNodes * 5)) * 100) : 0;
  const masteredCount = domain.nodes.filter((n) => n.status === 'mastered' || n.masteryLevel >= 4).length;
  const learningCount = domain.nodes.filter((n) => n.status === 'learning').length;
  const dueReviewNodes = domain.nodes.filter((n) => isNodeDueForReview(n, now));
  const unresolvedMistakes = domain.mistakes.filter((m) => !m.resolved);

  const recommendedTasks: RecommendedTask[] = [];
  const score = latestScore ?? 7;

  if (score <= 2) {
    recommendedTasks.push({
      id: 'rec-rest',
      kind: 'rest',
      title: '先存断点快照，离线真休息 10–20 分钟',
      reason: `当前注意力 ${score}/10（耗竭态）：离开屏幕喝水走动，别刷手机。`,
      priority: 100,
      targetTab: 'roadmap',
    });
  } else if (score <= 4) {
    if (dueReviewNodes.length > 0) {
      const lightest =
        dueReviewNodes.find((n) => n.difficultyKind === 'easy-once-seen') ?? dueReviewNodes[0];
      recommendedTasks.push({
        id: `rec-light-${lightest.id}`,
        kind: 'review',
        title: `极轻回顾：${lightest.title}`,
        reason: `当前注意力 ${score}/10：只看 1 个人话要点后，微休息 2–5 分钟。`,
        nodeId: lightest.id,
        priority: 90,
        targetTab: 'roadmap',
      });
    } else if (unresolvedMistakes.length > 0) {
      const m = unresolvedMistakes[0];
      recommendedTasks.push({
        id: `rec-mistake-${m.id}`,
        kind: 'mistake',
        title: `轻看 1 条错题笔记（${m.errorReason}）`,
        reason: `当前注意力 ${score}/10：停止开新硬核节点，先收尾微休息。`,
        nodeId: m.nodeId,
        priority: 85,
        targetTab: 'practice',
        targetSubTab: 'mistakes',
      });
    }
    recommendedTasks.push({
      id: 'rec-micro-rest',
      kind: 'rest',
      title: '安排 2–5 分钟闭眼 / 远眺 / 拉伸微休息',
      reason: '注意力处于滑坡态，短暂离线能快速恢复工作记忆。',
      priority: 80,
      targetTab: 'roadmap',
    });
  } else if (score >= 8) {
    const hardNodes = domain.nodes
      .filter((n) => n.difficultyKind === 'core-hard' && n.status !== 'mastered')
      .sort((a, b) => (a.status === 'learning' ? -1 : b.status === 'learning' ? 1 : a.phase - b.phase));
    for (const n of hardNodes.slice(0, 2)) {
      recommendedTasks.push({
        id: `rec-hard-${n.id}`,
        kind: 'node',
        title: `攻坚真难：${n.title}`,
        reason: `黄金专注态 (${score}/10)：最适合啃 core-hard 节点与深度推导。`,
        nodeId: n.id,
        priority: 95 - n.phase,
        targetTab: 'roadmap',
      });
    }
    if (dueReviewNodes.length > 0) {
      const n = dueReviewNodes[0];
      recommendedTasks.push({
        id: `rec-rev-${n.id}`,
        kind: 'review',
        title: `待复习巩固：${n.title}`,
        reason: `掌握度 ${n.masteryLevel}/5，已到复习窗口。`,
        nodeId: n.id,
        priority: 75,
        targetTab: 'roadmap',
      });
    }
  } else {
    for (const n of dueReviewNodes.slice(0, 2)) {
      recommendedTasks.push({
        id: `rec-rev-${n.id}`,
        kind: 'review',
        title: `复习巩固：${n.title}`,
        reason: `平稳态 (${score}/10)：适合中负荷回顾与术语对齐。`,
        nodeId: n.id,
        priority: 85,
        targetTab: 'roadmap',
      });
    }
    if (unresolvedMistakes.length > 0) {
      const m = unresolvedMistakes[0];
      recommendedTasks.push({
        id: `rec-m-${m.id}`,
        kind: 'mistake',
        title: `错题复盘：${m.errorReason}（${m.questionSnapshot.slice(0, 20)}…）`,
        reason: '修复薄弱点比开新章节的注意力 ROI 更高。',
        nodeId: m.nodeId,
        priority: 80,
        targetTab: 'practice',
        targetSubTab: 'mistakes',
      });
    }
    if (domain.drills.length > 0) {
      const d = domain.drills[0];
      recommendedTasks.push({
        id: `rec-d-${d.id}`,
        kind: 'drill',
        title: `轻量实操：${d.title}`,
        reason: `切换动觉/实操模式（${d.setsOrDuration}），防止纯阅读耗散。`,
        nodeId: d.nodeId,
        priority: 74,
        targetTab: 'practice',
        targetSubTab: 'drill',
      });
    }
    const easyNext = domain.nodes.find((n) => n.difficultyKind === 'easy-once-seen' && n.status === 'todo');
    if (easyNext) {
      recommendedTasks.push({
        id: `rec-easy-${easyNext.id}`,
        kind: 'node',
        title: `轻推进：${easyNext.title}`,
        reason: '一捅就破型节点，适合平稳专注度。',
        nodeId: easyNext.id,
        priority: 70,
        targetTab: 'roadmap',
      });
    }
  }

  return {
    masteryPercent,
    masteredCount,
    learningCount,
    totalNodes,
    dueReviewNodes,
    unresolvedMistakesCount: unresolvedMistakes.length,
    quizCount: domain.quizzes.length,
    drillCount: domain.drills.length,
    recommendedTasks: recommendedTasks.sort((a, b) => b.priority - a.priority).slice(0, 4),
  };
}

function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function computeStreakDays(store: AppStore, now = new Date()): number {
  const activeDates = new Set<string>();
  for (const domain of store.domains) {
    for (const s of domain.sessions) {
      if (s.date) activeDates.add(s.date.slice(0, 10));
    }
    for (const d of domain.drills) {
      for (const l of d.logs) {
        if (l.date) activeDates.add(l.date.slice(0, 10));
      }
    }
  }
  if (activeDates.size === 0) return 0;

  let cursor = new Date(now);
  let todayStr = dateKey(cursor);
  if (!activeDates.has(todayStr)) {
    cursor = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    if (!activeDates.has(dateKey(cursor))) return 0;
  }

  let streak = 0;
  while (activeDates.has(dateKey(cursor))) {
    streak++;
    cursor = new Date(cursor.getTime() - 24 * 60 * 60 * 1000);
  }
  return streak;
}

export function computeGlobalStats(store: AppStore, now = new Date()): GlobalStats {
  const latestAttention = getLatestAttention(store.attentionSamples);
  const attentionAdvice = evaluateAttention(latestAttention?.score ?? 7);
  const lowThreshold = store.profile.focusProfile.lowScoreThreshold ?? 5;

  const buckets: Record<EnergyPeriod, { label: string; sum: number; count: number; lowCount: number }> = {
    morning: { label: '早 (6–11)', sum: 0, count: 0, lowCount: 0 },
    afternoon: { label: '午 (12–17)', sum: 0, count: 0, lowCount: 0 },
    evening: { label: '晚 (18–22)', sum: 0, count: 0, lowCount: 0 },
    'late-night': { label: '深夜 (23–5)', sum: 0, count: 0, lowCount: 0 },
  };
  const lowScoreByTrigger: Record<string, number> = {};

  for (const s of store.attentionSamples) {
    const p = getEnergyPeriod(s.hourOfDay);
    buckets[p].sum += s.score;
    buckets[p].count += 1;
    if (s.score <= lowThreshold) {
      buckets[p].lowCount += 1;
      lowScoreByTrigger[s.trigger] = (lowScoreByTrigger[s.trigger] ?? 0) + 1;
    }
  }

  const order: EnergyPeriod[] = ['morning', 'afternoon', 'evening', 'late-night'];
  const attentionByPeriod: PeriodAttentionStat[] = order.map((period) => {
    const b = buckets[period];
    return {
      period,
      label: b.label,
      avgScore: b.count > 0 ? Number((b.sum / b.count).toFixed(1)) : null,
      count: b.count,
      lowCount: b.lowCount,
    };
  });

  const pendingProposalsCount = store.profile.profileProposals.filter(
    (p) => p.status === 'pending'
  ).length;

  return {
    streakDays: computeStreakDays(store, now),
    latestAttention,
    attentionAdvice,
    attentionByPeriod,
    lowScoreByTrigger,
    pendingProposalsCount,
  };
}

export function applyProfileFieldUpdate(
  profile: LearnerProfile,
  field: string | undefined,
  suggestedValue: unknown
): boolean {
  if (!field) return false;
  if (field === 'focusProfile.focusBlockMinutes' && typeof suggestedValue === 'number') {
    profile.focusProfile.focusBlockMinutes = Math.max(10, Math.min(90, Math.round(suggestedValue)));
    return true;
  }
  if (field === 'focusProfile.checkInIntervalMinutes' && typeof suggestedValue === 'number') {
    profile.focusProfile.checkInIntervalMinutes = Math.max(10, Math.min(60, Math.round(suggestedValue)));
    return true;
  }
  if (field === 'focusProfile.lowScoreThreshold' && typeof suggestedValue === 'number') {
    profile.focusProfile.lowScoreThreshold = Math.max(2, Math.min(7, Math.round(suggestedValue)));
    return true;
  }
  if (
    field === 'focusProfile.peakEnergyPeriod' &&
    typeof suggestedValue === 'string' &&
    ['morning', 'afternoon', 'evening', 'late-night'].includes(suggestedValue)
  ) {
    profile.focusProfile.peakEnergyPeriod = suggestedValue as EnergyPeriod;
    return true;
  }
  if (field === 'dailyMinutes' && typeof suggestedValue === 'number') {
    profile.dailyMinutes = Math.max(10, Math.min(360, Math.round(suggestedValue)));
    return true;
  }
  if (
    field === 'explanationDepth' &&
    typeof suggestedValue === 'string' &&
    ['concise', 'balanced', 'deep'].includes(suggestedValue)
  ) {
    profile.explanationDepth = suggestedValue as LearnerProfile['explanationDepth'];
    return true;
  }
  if (
    field === 'socraticIntensity' &&
    typeof suggestedValue === 'string' &&
    ['gentle', 'balanced', 'strict'].includes(suggestedValue)
  ) {
    profile.socraticIntensity = suggestedValue as LearnerProfile['socraticIntensity'];
    return true;
  }
  if (
    field === 'activeTemplate' &&
    typeof suggestedValue === 'string' &&
    ['feynman', 'top-down', 'project-driven', 'exam-sprint', 'socratic-core', 'custom'].includes(suggestedValue)
  ) {
    profile.activeTemplate = suggestedValue as LearnerProfile['activeTemplate'];
    return true;
  }
  if (field === 'preferredStyles' && Array.isArray(suggestedValue)) {
    const allowed = new Set(['visual', 'first-principles', 'example-first', 'project-driven', 'socratic']);
    const next = suggestedValue.filter((v): v is LearnerProfile['preferredStyles'][number] =>
      typeof v === 'string' && allowed.has(v)
    );
    if (next.length > 0) {
      profile.preferredStyles = next;
      return true;
    }
  }
  if (field.startsWith('knowledgeTypeWeights.') && typeof suggestedValue === 'number') {
    const key = field.split('.')[1] as keyof LearnerProfile['knowledgeTypeWeights'];
    if (key in profile.knowledgeTypeWeights) {
      profile.knowledgeTypeWeights[key] = Math.max(0, Math.min(100, Math.round(suggestedValue)));
      return true;
    }
  }
  return false;
}

export function buildMarkdownReport(
  store: AppStore,
  scope: 'active' | 'all' = 'active',
  domainId?: string,
  now = new Date()
): string {
  const global = computeGlobalStats(store, now);
  const targetDomains =
    scope === 'all'
      ? store.domains
      : store.domains.filter((d) => d.id === (domainId ?? store.activeDomainId));

  const lines: string[] = [];
  lines.push(`# Enkyklios · 进度报告`);
  lines.push('');
  lines.push(`> 生成时间：${now.toISOString().slice(0, 19).replace('T', ' ')} | 统计范围：${scope === 'all' ? '全部领域' : '当前领域'} | 连续学习：**${global.streakDays} 天**`);
  lines.push('');
  lines.push(`## 一、学习画像与注意力概况`);
  lines.push(`- 解释深度：\`${store.profile.explanationDepth}\` | 苏格拉底强度：\`${store.profile.socraticIntensity}\` | 每日目标：**${store.profile.dailyMinutes} 分钟**`);
  lines.push(`- 专注节奏：单次 **${store.profile.focusProfile.focusBlockMinutes} 分钟** | 高峰时段：\`${store.profile.focusProfile.peakEnergyPeriod}\` | 低分阈值：**${store.profile.focusProfile.lowScoreThreshold} 分**`);
  if (global.latestAttention) {
    lines.push(`- 最新注意力：**${global.latestAttention.score}/10**（${global.attentionAdvice.label}）— ${global.attentionAdvice.strategy}`);
  } else {
    lines.push(`- 最新注意力：暂无样本`);
  }
  lines.push(`- 待确认画像建议：**${global.pendingProposalsCount}** 条`);
  lines.push('');

  if (store.resumeSnapshot) {
    const snapDomain = store.domains.find((d) => d.id === store.resumeSnapshot?.domainId);
    lines.push(`### 上次断点快照`);
    lines.push(`- 领域：${snapDomain?.name ?? store.resumeSnapshot.domainId}`);
    lines.push(`- 卡点：${store.resumeSnapshot.stuckAt}`);
    lines.push(`- 下一步：${store.resumeSnapshot.nextStep}`);
    lines.push('');
  }

  lines.push(`## 二、领域明细`);
  if (targetDomains.length === 0) {
    lines.push('');
    lines.push('_当前暂无匹配的学习领域。_');
    return lines.join('\n');
  }

  for (const domain of targetDomains) {
    const stats = computeDomainStats(domain, global.latestAttention?.score ?? null, now);
    lines.push('');
    lines.push(`### ${domain.icon} ${domain.name}（\`${domain.archetype}\`）`);
    lines.push(`- 目标：${domain.goal}`);
    lines.push(`- 整体掌握度：**${stats.masteryPercent}%**（已掌握 ${stats.masteredCount}/${stats.totalNodes}，待复习 ${stats.dueReviewNodes.length}，未解决错题 ${stats.unresolvedMistakesCount}）`);
    if (domain.barrierMap.plainOrigin) {
      lines.push(`- 人话痛点引入：${domain.barrierMap.plainOrigin}`);
    }
    lines.push('');
    lines.push(`#### 阶段路线图`);
    lines.push(`| 阶段 | 节点 | 类型 | 难度 | 掌握度 | 状态 |`);
    lines.push(`| :--- | :--- | :--- | :--- | :--- | :--- |`);
    for (const node of [...domain.nodes].sort((a, b) => a.phase - b.phase)) {
      const diff = node.difficultyKind === 'core-hard' ? '真难硬骨头' : '一捅就破';
      lines.push(`| P${node.phase} | ${node.title} | ${node.stageKind} | ${diff} | ${node.masteryLevel}/5 | ${node.status} |`);
    }

    if (domain.mistakes.length > 0) {
      lines.push('');
      lines.push(`#### 错题本摘要（共 ${domain.mistakes.length} 条）`);
      for (const m of domain.mistakes) {
        lines.push(`- [${m.resolved ? '已解决' : '待复盘'}] **${m.errorReason}**：${m.questionSnapshot}（已复习 ${m.reviewedCount} 次）`);
      }
    }

    if (domain.drills.length > 0) {
      lines.push('');
      lines.push(`#### 辅助训练卡（${domain.drills.length} 张）`);
      for (const d of domain.drills) {
        const lastLog = d.logs[d.logs.length - 1];
        lines.push(`- **${d.title}**（${d.setsOrDuration}，已记录 ${d.logs.length} 次${lastLog ? `，最近体感 ${lastLog.feltScore}/5` : ''}）`);
      }
    }

    if (domain.sessions.length > 0) {
      lines.push('');
      lines.push(`#### 近期复盘（最近 5 条）`);
      for (const s of [...domain.sessions].slice(-5).reverse()) {
        lines.push(`- \`${s.date}\`（${s.durationMinutes} min，${s.source}）：收获 ${s.takeaways.join('；') || '—'}${s.stuckPoints.length ? ` ｜ 卡点：${s.stuckPoints.join('；')}` : ''}`);
      }
    }

    const savedTricks = (Array.isArray(domain.tricks) ? domain.tricks : []).filter(
      (t) => t.status !== 'draft'
    );
    if (savedTricks.length > 0) {
      const sortedTricks = [...savedTricks].sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      });
      lines.push('');
      lines.push(`## 💡 口诀与避坑速查本`);
      for (const t of sortedTricks) {
        const meta: string[] = [];
        if (t.boundary?.trim()) meta.push(`适用边界：${t.boundary.trim()}`);
        if (t.source?.trim()) meta.push(`出处：${t.source.trim()}`);
        const pinMark = t.pinned ? '⭐ ' : '';
        const suffix = meta.length > 0 ? `（${meta.join(' ｜ ')}）` : '';
        lines.push(`- ${pinMark}**${t.title}**：${t.oneLiner}${suffix}`);
      }
    }
  }

  lines.push('');
  lines.push(`---`);
  lines.push(`_由 Enkyklios (v1.0.0) 生成_`);
  return lines.join('\n');
}
