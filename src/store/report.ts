import type { AppStore } from '../types.ts';
import { computeDomainStats, computeGlobalStats } from '../analytics.ts';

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

    const problemMap = Array.isArray(domain.problemMap) ? domain.problemMap : [];
    if (problemMap.length > 0) {
      const solvedCount = problemMap.filter((p) => p.status === 'solved').length;
      const statusLabel = (s: string) =>
        s === 'solved'
          ? '已打穿'
          : s === 'needs_review'
            ? '待复习'
            : s === 'in_progress'
              ? '进行中'
              : '待刷';
      lines.push('');
      lines.push(`#### 考点题库覆盖（已打穿 ${solvedCount}/${problemMap.length}）`);
      for (const p of problemMap) {
        lines.push(
          `- [${statusLabel(p.status)}] **${p.conceptTag}** · ${p.title}（尝试 ${p.attempts} 次）`
        );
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
