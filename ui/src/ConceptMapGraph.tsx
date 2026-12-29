import { useMemo } from 'react';
import type { CoreConcept, RoadmapNode } from './types.ts';

interface ConceptMapGraphProps {
  concepts: CoreConcept[];
  nodes: RoadmapNode[];
  selectedConceptId: string | null;
  onSelectConcept: (id: string) => void;
}

interface PositionedNode {
  concept: CoreConcept;
  x: number;
  y: number;
  layer: number;
  derivedCount: number;
}

interface EdgeLayout {
  key: string;
  from: string;
  to: string;
  label: string;
  path: string;
  labelX: number;
  labelY: number;
}

const SVG_WIDTH = 440;
const NODE_W = 112;
const NODE_H = 38;
const MAX_PER_ROW = 3;
const PAD_X = 14;
const PAD_Y = 14;
const ROW_GAP = 42;
const COL_GAP = 22;
const EXTRA_ARC_PAD = 18;

function truncateLabel(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
}

function buildLayout(
  concepts: CoreConcept[],
  nodes: RoadmapNode[]
): { positioned: PositionedNode[]; edges: EdgeLayout[]; height: number } {
  const byId = new Map<string, CoreConcept>();
  const indexById = new Map<string, number>();
  concepts.forEach((c, i) => {
    byId.set(c.id, c);
    indexById.set(c.id, i);
  });

  // Count roadmap nodes attached to each core concept
  const derivedCounts = new Map<string, number>();
  for (const n of nodes) {
    if (n.parentConceptId && byId.has(n.parentConceptId)) {
      derivedCounts.set(n.parentConceptId, (derivedCounts.get(n.parentConceptId) ?? 0) + 1);
    }
  }

  // Build adjacency & in-degree for topological layering (with cycle guard)
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const c of concepts) {
    inDegree.set(c.id, 0);
    outgoing.set(c.id, []);
  }

  const rawEdges: Array<{ from: string; to: string; label: string }> = [];
  for (const c of concepts) {
    if (!Array.isArray(c.relations)) continue;
    for (const rel of c.relations) {
      if (!rel?.to || !byId.has(rel.to) || rel.to === c.id) continue;
      rawEdges.push({ from: c.id, to: rel.to, label: rel.label?.trim() ?? '' });
      outgoing.get(c.id)!.push(rel.to);
      inDegree.set(rel.to, (inDegree.get(rel.to) ?? 0) + 1);
    }
  }

  // Kahn's topological layering
  const layerMap = new Map<string, number>();
  const queue: string[] = [];
  for (const c of concepts) {
    if ((inDegree.get(c.id) ?? 0) === 0) {
      queue.push(c.id);
      layerMap.set(c.id, 0);
    }
  }
  const visited = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    visited.add(id);
    const curLayer = layerMap.get(id) ?? 0;
    for (const next of outgoing.get(id) ?? []) {
      const candidate = Math.min(curLayer + 1, concepts.length - 1);
      if (candidate > (layerMap.get(next) ?? -1)) {
        layerMap.set(next, candidate);
      }
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0 && !visited.has(next)) {
        queue.push(next);
      }
    }
  }
  // Fallback layer for nodes inside cycles
  for (const c of concepts) {
    if (!layerMap.has(c.id)) {
      const idx = indexById.get(c.id) ?? 0;
      layerMap.set(c.id, Math.floor(idx / MAX_PER_ROW));
    }
  }

  // Group into rows of at most MAX_PER_ROW
  const byLayer = new Map<number, CoreConcept[]>();
  for (const c of concepts) {
    const lv = layerMap.get(c.id) ?? 0;
    if (!byLayer.has(lv)) byLayer.set(lv, []);
    byLayer.get(lv)!.push(c);
  }
  const sortedLayers = Array.from(byLayer.keys()).sort((a, b) => a - b);
  const rows: CoreConcept[][] = [];
  for (const lv of sortedLayers) {
    const group = byLayer.get(lv)!;
    for (let i = 0; i < group.length; i += MAX_PER_ROW) {
      rows.push(group.slice(i, i + MAX_PER_ROW));
    }
  }

  const positioned: PositionedNode[] = [];
  const posById = new Map<string, PositionedNode>();
  rows.forEach((row, rowIdx) => {
    const count = row.length;
    const totalW = count * NODE_W + (count - 1) * COL_GAP;
    const startX = Math.max(PAD_X, (SVG_WIDTH - totalW) / 2);
    const y = PAD_Y + rowIdx * (NODE_H + ROW_GAP);
    row.forEach((concept, colIdx) => {
      const item: PositionedNode = {
        concept,
        x: startX + colIdx * (NODE_W + COL_GAP),
        y,
        layer: rowIdx,
        derivedCount: derivedCounts.get(concept.id) ?? 0,
      };
      positioned.push(item);
      posById.set(concept.id, item);
    });
  });

  const edges: EdgeLayout[] = [];
  const edgePairSet = new Set(rawEdges.map((r) => `${r.from}->${r.to}`));
  const lastRowIdx = Math.max(0, rows.length - 1);
  let needsTopPad = false;
  let needsBottomPad = false;
  for (const rel of rawEdges) {
    const a = posById.get(rel.from);
    const b = posById.get(rel.to);
    if (!a || !b || a.layer !== b.layer) continue;
    const spansMiddle = Math.abs(b.x - a.x) > NODE_W + COL_GAP + 10;
    if (!spansMiddle) continue;
    const goingRight = b.x > a.x;
    const isBidirectional = edgePairSet.has(`${rel.to}->${rel.from}`);
    const arcOffset = isBidirectional ? (goingRight ? -58 : 58) : -58;
    if (a.layer === 0 && arcOffset < 0) needsTopPad = true;
    if (a.layer === lastRowIdx && arcOffset > 0) needsBottomPad = true;
  }
  const extraTopPad = needsTopPad ? EXTRA_ARC_PAD : 0;
  const extraBottomPad = needsBottomPad ? EXTRA_ARC_PAD : 0;
  if (extraTopPad > 0) {
    for (const item of positioned) {
      item.y += extraTopPad;
    }
  }

  rawEdges.forEach((rel, idx) => {
    const a = posById.get(rel.from);
    const b = posById.get(rel.to);
    if (!a || !b) return;
    const isBidirectional = edgePairSet.has(`${rel.to}->${rel.from}`);

    const aCx = a.x + NODE_W / 2;
    const aCy = a.y + NODE_H / 2;
    const bCx = b.x + NODE_W / 2;
    const bCy = b.y + NODE_H / 2;

    let x1 = aCx;
    let y1 = aCy;
    let x2 = bCx;
    let y2 = bCy;
    let qx = (x1 + x2) / 2;
    let qy = (y1 + y2) / 2;

    if (a.layer === b.layer) {
      // Horizontal edge on same row
      const goingRight = b.x > a.x;
      x1 = goingRight ? a.x + NODE_W : a.x;
      y1 = aCy;
      x2 = goingRight ? b.x : b.x + NODE_W;
      y2 = bCy;
      const spansMiddle = Math.abs(b.x - a.x) > NODE_W + COL_GAP + 10;
      const arcOffset = isBidirectional
        ? goingRight
          ? spansMiddle
            ? -58
            : -18
          : spansMiddle
            ? 58
            : 18
        : spansMiddle
          ? -58
          : 0;
      qx = (x1 + x2) / 2;
      qy = (y1 + y2) / 2 + arcOffset;
    } else if (b.layer > a.layer) {
      // Downward edge
      x1 = aCx;
      y1 = a.y + NODE_H;
      x2 = bCx;
      y2 = b.y;
      const dx = x2 - x1;
      qx =
        (x1 + x2) / 2 +
        (isBidirectional ? -18 : Math.abs(dx) < 8 ? 0 : dx > 0 ? 12 : -12);
      qy = (y1 + y2) / 2;
    } else {
      // Back edge (upward)
      x1 = a.x + NODE_W;
      y1 = aCy;
      x2 = b.x + NODE_W;
      y2 = bCy;
      qx = Math.min(SVG_WIDTH - 10, Math.max(x1, x2) + 28);
      qy = (y1 + y2) / 2;
    }

    const labelX = 0.25 * x1 + 0.5 * qx + 0.25 * x2;
    const labelY = 0.25 * y1 + 0.5 * qy + 0.25 * y2;
    const path = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;

    edges.push({
      key: `${rel.from}->${rel.to}-${idx}`,
      from: rel.from,
      to: rel.to,
      label: rel.label,
      path,
      labelX,
      labelY,
    });
  });

  const rowCount = Math.max(1, rows.length);
  const height =
    PAD_Y * 2 + extraTopPad + extraBottomPad + rowCount * NODE_H + (rowCount - 1) * ROW_GAP;
  return { positioned, edges, height };
}

export function ConceptMapGraph({
  concepts,
  nodes,
  selectedConceptId,
  onSelectConcept,
}: ConceptMapGraphProps) {
  const { positioned, edges, height } = useMemo(
    () => buildLayout(concepts, nodes),
    [concepts, nodes]
  );

  const selected = selectedConceptId
    ? concepts.find((c) => c.id === selectedConceptId) ?? null
    : null;

  if (concepts.length === 0) {
    return (
      <div className="concept-map-panel">
        <div className="concept-map-detail muted">暂无核心概念节点</div>
      </div>
    );
  }

  return (
    <div className="concept-map-panel">
      <svg
        className="concept-map-svg"
        viewBox={`0 0 ${SVG_WIDTH} ${height}`}
        role="img"
        aria-label="核心概念关系图"
      >
        <defs>
          <marker
            id="cm-arrow"
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 7 4 L 0 7 z" className="cm-arrow-head" />
          </marker>
          <marker
            id="cm-arrow-active"
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 7 4 L 0 7 z" className="cm-arrow-head-active" />
          </marker>
        </defs>

        {edges.map((edge) => {
          const isRelated =
            selectedConceptId !== null &&
            (edge.from === selectedConceptId || edge.to === selectedConceptId);
          const isDim = selectedConceptId !== null && !isRelated;
          const shortLabel = edge.label ? truncateLabel(edge.label, 8) : '';
          const labelW = Math.max(24, shortLabel.length * 9 + 10);
          return (
            <g
              key={edge.key}
              className={`cm-edge ${isRelated ? 'active' : ''} ${isDim ? 'dim' : ''}`}
            >
              <path
                d={edge.path}
                fill="none"
                markerEnd={isRelated ? 'url(#cm-arrow-active)' : 'url(#cm-arrow)'}
              />
              {shortLabel && (
                <g transform={`translate(${edge.labelX.toFixed(1)}, ${edge.labelY.toFixed(1)})`}>
                  <title>{edge.label}</title>
                  <rect
                    x={-labelW / 2}
                    y={-7.5}
                    width={labelW}
                    height={15}
                    rx={4}
                    className="cm-edge-label-bg"
                  />
                  <text textAnchor="middle" dominantBaseline="central" className="cm-edge-label">
                    {shortLabel}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {positioned.map(({ concept, x, y, derivedCount }) => {
          const isActive = selectedConceptId === concept.id;
          const isDim =
            selectedConceptId !== null &&
            !isActive &&
            !edges.some(
              (e) =>
                (e.from === selectedConceptId && e.to === concept.id) ||
                (e.to === selectedConceptId && e.from === concept.id)
            );
          const titleText = truncateLabel(concept.name, 7);
          return (
            <g
              key={concept.id}
              transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)})`}
              className={`cm-node ${isActive ? 'active' : ''} ${isDim ? 'dim' : ''}`}
              role="button"
              tabIndex={0}
              aria-pressed={isActive}
              aria-label={`${concept.name}${concept.summary ? `：${concept.summary}` : ''}`}
              onClick={() => onSelectConcept(isActive ? '' : concept.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectConcept(isActive ? '' : concept.id);
                }
              }}
            >
              <title>
                {concept.name}
                {concept.summary ? `\n${concept.summary}` : ''}
              </title>
              <rect width={NODE_W} height={NODE_H} rx={8} className="cm-node-rect" />
              <text
                x={NODE_W / 2}
                y={NODE_H / 2}
                textAnchor="middle"
                dominantBaseline="central"
                className="cm-node-text"
              >
                {titleText}
              </text>
              {derivedCount > 0 && (
                <g transform={`translate(${NODE_W - 8}, 8)`}>
                  <circle r={7} className="cm-node-badge-bg" />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    className="cm-node-badge-text"
                  >
                    {derivedCount}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>

      <div className="concept-map-detail">
        {selected ? (
          <>
            <span className="concept-map-detail-text">
              <strong>{selected.name}</strong>
              {selected.summary ? `：${selected.summary}` : ''}
            </span>
            <button
              type="button"
              className="link-btn concept-map-clear"
              onClick={() => onSelectConcept('')}
            >
              清除
            </button>
          </>
        ) : (
          <span className="concept-map-detail-text muted">
            点击核心概念，高亮下方路线图中的衍生节点
          </span>
        )}
      </div>
    </div>
  );
}
