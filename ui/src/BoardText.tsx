import React from 'react';
import katex from 'katex';
import {
  classifyBoardLine,
  splitBlocks,
  tokenizeInline,
} from './utils/board-text-parser.ts';

export { classifyBoardLine, splitBlocks, tokenizeInline };
export type { BlockSegment, BoardLine, InlineToken } from './utils/board-text-parser.ts';

interface BoardTextProps {
  text: string;
  inline?: boolean;
  className?: string;
}

const KATEX_CACHE_MAX = 256;
const katexCache = new Map<string, string>();

function renderKatex(tex: string, displayMode: boolean): string {
  const trimmed = tex.trim();
  if (!trimmed) return '';
  const cacheKey = `${displayMode ? 'D' : 'I'}:${trimmed}`;
  if (katexCache.has(cacheKey)) {
    const cached = katexCache.get(cacheKey)!;
    katexCache.delete(cacheKey);
    katexCache.set(cacheKey, cached);
    return cached;
  }
  try {
    const rendered = katex.renderToString(trimmed, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
    });
    if (katexCache.size >= KATEX_CACHE_MAX) {
      const oldest = katexCache.keys().next().value;
      if (oldest !== undefined) katexCache.delete(oldest);
    }
    katexCache.set(cacheKey, rendered);
    return rendered;
  } catch {
    return '';
  }
}

function renderInlineNodes(input: string, keyPrefix: string): React.ReactNode[] {
  return tokenizeInline(input).map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (tok.type === 'math') {
      const html = renderKatex(tok.value, false);
      if (html) {
        return (
          <span
            key={key}
            className="katex-inline-wrap"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      }
      return (
        <code key={key} className="bt-code">
          {tok.value}
        </code>
      );
    }
    if (tok.type === 'bold') {
      return (
        <strong key={key} className="bt-bold">
          {renderInlineNodes(tok.value, key)}
        </strong>
      );
    }
    if (tok.type === 'code') {
      return (
        <code key={key} className="bt-code">
          {tok.value}
        </code>
      );
    }
    return <React.Fragment key={key}>{tok.value}</React.Fragment>;
  });
}

function BoardTextInner({ text, inline = false, className }: BoardTextProps) {
  return React.useMemo(() => {
    if (!text) return null;
    if (inline) {
      return <span className={className}>{renderInlineNodes(text, 'in')}</span>;
    }

    const blocks = splitBlocks(text);
    return (
      <div className={className ? `board-richtext ${className}` : 'board-richtext'}>
        {blocks.map((block, bi) => {
          if (block.type === 'display-math') {
            const html = renderKatex(block.value, true);
            return html ? (
              <div
                key={`dm-${bi}`}
                className="bt-math-block"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            ) : (
              <pre key={`dm-${bi}`} className="bt-math-fallback">
                {block.value}
              </pre>
            );
          }

          const lines = block.value.split('\n');
          const nodes: React.ReactNode[] = [];
          lines.forEach((rawLine, li) => {
            const parsed = classifyBoardLine(rawLine);
            if (parsed.type === 'empty') {
              if (nodes.length > 0) {
                nodes.push(<div key={`sp-${bi}-${li}`} className="bt-gap" />);
              }
              return;
            }

            if (parsed.type === 'ordered') {
              nodes.push(
                <div key={`ol-${bi}-${li}`} className="bt-step-line">
                  <span className="bt-step-num">{parsed.num}</span>
                  <span className="bt-step-body">
                    {renderInlineNodes(parsed.body, `olb-${bi}-${li}`)}
                  </span>
                </div>
              );
              return;
            }

            if (parsed.type === 'unordered') {
              nodes.push(
                <div key={`ul-${bi}-${li}`} className="bt-bullet-line">
                  <span className="bt-bullet-dot" aria-hidden="true">•</span>
                  <span className="bt-step-body">
                    {renderInlineNodes(parsed.body, `ulb-${bi}-${li}`)}
                  </span>
                </div>
              );
              return;
            }

            nodes.push(
              <p key={`p-${bi}-${li}`} className="bt-p">
                {renderInlineNodes(parsed.body, `pb-${bi}-${li}`)}
              </p>
            );
          });

          return (
            <div key={`blk-${bi}`} className="bt-text-block">
              {nodes}
            </div>
          );
        })}
      </div>
    );
  }, [text, inline, className]);
}

export const BoardText = React.memo(BoardTextInner);
