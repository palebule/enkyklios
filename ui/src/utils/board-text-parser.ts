export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'math'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'code'; value: string };

const INLINE_RE =
  /\\\(([\s\S]+?)\\\)|\$([^\n$]+?)\$|\*\*([^*\n]+?)\*\*|`([^`\n]+?)`/g;

export function tokenizeInline(input: string): InlineToken[] {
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

export type BlockSegment =
  | { type: 'display-math'; value: string }
  | { type: 'lines'; value: string };

const DISPLAY_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g;

export function splitBlocks(input: string): BlockSegment[] {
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

export type BoardLine =
  | { type: 'empty' }
  | { type: 'ordered'; num: string; body: string }
  | { type: 'unordered'; body: string }
  | { type: 'paragraph'; body: string };

export function classifyBoardLine(rawLine: string): BoardLine {
  const line = rawLine.trim();
  if (!line) return { type: 'empty' };

  const ordMatch = line.match(/^(\d+)[\.、\)]\s+(.*)$/);
  if (ordMatch) {
    return { type: 'ordered', num: ordMatch[1], body: ordMatch[2] };
  }

  const ulMatch = line.match(/^[-*•]\s+(.*)$/);
  if (ulMatch) {
    return { type: 'unordered', body: ulMatch[1] };
  }

  return { type: 'paragraph', body: line };
}
