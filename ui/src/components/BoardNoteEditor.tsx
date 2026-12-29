import type { KeyboardEvent } from 'react';
import type { BoardNoteKind } from '../types.ts';

const BOARD_NOTE_KIND_OPTIONS: Array<{ value: BoardNoteKind; label: string }> = [
  { value: 'concept', label: '要点' },
  { value: 'formula', label: '公式' },
  { value: 'step', label: '步骤' },
  { value: 'warning', label: '易错' },
  { value: 'trick', label: '口诀' },
];

export interface BoardNoteEditorProps {
  isNew: boolean;
  targetId?: string;
  busy: boolean;
  kind: BoardNoteKind;
  title: string;
  content: string;
  onChangeKind: (kind: BoardNoteKind) => void;
  onChangeTitle: (title: string) => void;
  onChangeContent: (content: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  onDelete?: (noteId: string) => void;
}

export function BoardNoteEditor({
  isNew,
  targetId,
  busy,
  kind,
  title,
  content,
  onChangeKind,
  onChangeTitle,
  onChangeContent,
  onSubmit,
  onCancel,
  onDelete,
}: BoardNoteEditorProps) {
  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      onSubmit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div className="board-edit-form">
      <div className="board-edit-row">
        <select
          className="board-edit-select"
          value={kind}
          disabled={busy}
          aria-label="板书类型"
          onChange={(e) => onChangeKind(e.target.value as BoardNoteKind)}
        >
          {BOARD_NOTE_KIND_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          className="board-edit-input"
          value={title}
          disabled={busy}
          placeholder="标题（可选）"
          aria-label="板书标题"
          onChange={(e) => onChangeTitle(e.target.value)}
        />
      </div>
      <textarea
        className="board-edit-textarea"
        rows={4}
        value={content}
        disabled={busy}
        placeholder="写下要点、步骤或公式（支持 $...$ / $$...$$ LaTeX 与 **加粗**）"
        aria-label="板书内容"
        onChange={(e) => onChangeContent(e.target.value)}
        onKeyDown={handleKeyDown}
        autoFocus
      />
      <div className="board-edit-actions">
        <span className="board-edit-hint">⌘/Ctrl+Enter 保存 · Esc 取消</span>
        <div className="board-edit-btns">
          <button
            type="button"
            className="board-note-act-btn is-primary"
            disabled={busy || !content.trim()}
            onClick={onSubmit}
          >
            {isNew ? '添加' : '保存'}
          </button>
          <button
            type="button"
            className="board-note-act-btn"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          {!isNew && targetId && onDelete && (
            <button
              type="button"
              className="board-note-act-btn is-danger"
              disabled={busy}
              onClick={() => onDelete(targetId)}
            >
              删除
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
