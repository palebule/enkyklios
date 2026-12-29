import React from 'react';
import katex from 'katex';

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

type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'math'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'code'; value: string };

const INLINE_RE =
  /\\\(([\s\S]+?)\\\)|\$([^\n$]+?)\$|\*\*([^*\n]+?)\*\*|`([^`\n]+?)`/g;

function tokenizeInline(input: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let lastIndex = 0;
  INLINE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_RE.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: input.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      tokens.push({ type: 'math', value: match[1] });
    } else if (match[2] !== undefined) {
      tokens.push({ type: 'math', value: match[2] });
    } else if (match[3] !== undefined) {
      tokens.push({ type: 'bold', value: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ type: 'code', value: match[4] });
    }
    lastIndex = INLINE_RE.lastIndex;
  }
  if (lastIndex < input.length) {
    tokens.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return tokens;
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

type BlockSegment =
  | { type: 'display-math'; value: string }
  | { type: 'lines'; value: string };

const DISPLAY_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g;

function splitBlocks(input: string): BlockSegment[] {
  const segs: BlockSegment[] = [];
  let lastIndex = 0;
  DISPLAY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DISPLAY_RE.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const chunk = input.slice(lastIndex, match.index);
      if (chunk.trim()) segs.push({ type: 'lines', value: chunk });
    }
    const tex = match[1] ?? match[2] ?? '';
    if (tex.trim()) {
      segs.push({ type: 'display-math', value: tex });
    }
    lastIndex = DISPLAY_RE.lastIndex;
  }
  if (lastIndex < input.length) {
    const tail = input.slice(lastIndex);
    if (tail.trim()) segs.push({ type: 'lines', value: tail });
  }
  return segs;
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
            const line = rawLine.trim();
            if (!line) {
              if (nodes.length > 0) {
                nodes.push(<div key={`sp-${bi}-${li}`} className="bt-gap" />);
              }
              return;
            }

            const ordMatch = line.match(/^(\d+)[\.、\)]\s+(.*)$/);
            if (ordMatch) {
              nodes.push(
                <div key={`ol-${bi}-${li}`} className="bt-step-line">
                  <span className="bt-step-num">{ordMatch[1]}</span>
                  <span className="bt-step-body">
                    {renderInlineNodes(ordMatch[2], `olb-${bi}-${li}`)}
                  </span>
                </div>
              );
              return;
            }

            const ulMatch = line.match(/^[-*•]\s+(.*)$/);
            if (ulMatch) {
              nodes.push(
                <div key={`ul-${bi}-${li}`} className="bt-bullet-line">
                  <span className="bt-bullet-dot" aria-hidden="true">•</span>
                  <span className="bt-step-body">
                    {renderInlineNodes(ulMatch[1], `ulb-${bi}-${li}`)}
                  </span>
                </div>
              );
              return;
            }

            nodes.push(
              <p key={`p-${bi}-${li}`} className="bt-p">
                {renderInlineNodes(line, `pb-${bi}-${li}`)}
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
