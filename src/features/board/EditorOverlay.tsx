import { useCallback, useEffect, useRef, useState } from "react";
import type { Note, NoteMeta } from "../../types";
import { IconClose, IconImage } from "../../components/Icons";
import { MarkdownEditor, type MarkdownEditorHandle } from "../editor/MarkdownEditorLazy";
import { useImageInsert } from "../images/useImageInsert";
import { errorMessage, getNote, saveNote } from "../notes/api";

/** 画布节点的保存来源标记 */
const BOARD_SOURCE = "board";

export interface EditorOverlayProps {
  noteId: string;
  dataDir?: string;
  /** 屏幕坐标（相对画布容器） */
  left: number;
  top: number;
  width: number;
  height: number;
  color: string;
  onSaved: (meta: NoteMeta) => void;
  onClose: () => void;
  onError: (message: string) => void;
}

/**
 * 单编辑器覆盖层：画布节点平时是静态卡片，仅双击时在此挂载唯一一个
 * MarkdownEditor 实例；失焦/按 Esc/点「完成」即保存并立刻卸载。
 */
export function EditorOverlay(props: EditorOverlayProps) {
  const { noteId, dataDir, left, top, width, height, color, onSaved, onClose, onError } = props;
  const [note, setNote] = useState<Note | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [missing, setMissing] = useState(false);

  const editorRef = useRef<MarkdownEditorHandle>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  const contentRef = useRef(content);
  contentRef.current = content;
  const closingRef = useRef(false);
  const noteRef = useRef<Note | null>(null);
  noteRef.current = note;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const insertImage = useImageInsert(noteId, (message) => onErrorRef.current(message));

  useEffect(() => {
    let cancelled = false;
    let focusTimer: number | null = null;
    closingRef.current = false;
    void getNote(noteId)
      .then((loaded) => {
        if (cancelled) return;
        setTitle(loaded.title);
        setContent(loaded.content);
        setNote(loaded);
        // 编辑器是懒加载组件：等内容渲染、chunk 就绪后轮询拿到 ref 再聚焦
        let tries = 0;
        const tryFocus = () => {
          if (cancelled) return;
          if (editorRef.current) {
            editorRef.current.focus();
            return;
          }
          if (tries++ < 60) focusTimer = window.setTimeout(tryFocus, 30);
        };
        focusTimer = window.setTimeout(tryFocus, 0);
      })
      .catch((err) => {
        if (cancelled) return;
        if (errorMessage(err).includes("不存在") || /not found/i.test(errorMessage(err))) {
          setMissing(true);
        }
        onErrorRef.current(errorMessage(err));
      });
    return () => {
      cancelled = true;
      if (focusTimer !== null) window.clearTimeout(focusTimer);
    };
  }, [noteId]);

  const saveAndClose = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    const current = noteRef.current;
    if (!current) {
      onCloseRef.current();
      return;
    }
    setSaving(true);
    const nextTitle = titleRef.current;
    const nextContent = contentRef.current;
    const dirty = nextTitle !== current.title || nextContent !== current.content;
    try {
      if (dirty) {
        const meta = await saveNote(
          noteId,
          { title: nextTitle, content: nextContent },
          BOARD_SOURCE,
          current.updatedAt,
        );
        onSavedRef.current(meta);
      }
    } catch (err) {
      closingRef.current = false;
      setSaving(false);
      onErrorRef.current(errorMessage(err));
      return;
    }
    setSaving(false);
    onCloseRef.current();
  }, [noteId]);

  const handleBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    // 点击覆盖层外部由下面的 pointerdown 监听统一处理（卡片/画布不是可聚焦元素，relatedTarget 为空）
    if (!next) return;
    if (rootRef.current?.contains(next)) return;
    void saveAndClose();
  };

  // 点击覆盖层外部任意位置：保存并卸载编辑器
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (!root) return;
      if (root.contains(event.target as Node)) return;
      void saveAndClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [saveAndClose]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      event.preventDefault();
      void saveAndClose();
    }
  };

  return (
    <div
      ref={rootRef}
      className="board-editor-overlay"
      style={{ left, top, width, height }}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="board-editor-bar" style={{ background: color }} />
      <div className="board-editor-head">
        <input
          className="board-editor-title"
          placeholder="无标题"
          value={title}
          spellCheck={false}
          onChange={(event) => setTitle(event.target.value)}
          onPointerDown={(event) => event.stopPropagation()}
        />
        <button
          className="icon-btn"
          title="插入图片（也可粘贴截图）"
          disabled={insertImage.busy}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => insertImage.pickImage()}
        >
          <IconImage size={16} />
        </button>
        <button
          className="icon-btn"
          title="完成（失焦自动保存）
Esc"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void saveAndClose()}
        >
          <IconClose size={15} />
        </button>
        <input
          ref={insertImage.inputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            void insertImage.onInputChange(event.target.files).then((snippets) => {
              if (snippets.length > 0) editorRef.current?.insertText(snippets.join("\n"));
            });
          }}
        />
      </div>
      <div className="board-editor-body">
        {missing ? (
          <div className="board-editor-loading">便签已不存在</div>
        ) : !note ? (
          <div className="board-editor-loading">载入中…</div>
        ) : (
          <MarkdownEditor
            ref={editorRef}
            value={content}
            dataDir={dataDir}
            placeholder="开始书写… 支持 Markdown、粘贴截图；失焦自动保存"
            onChange={(value) => setContent(value)}
            onPasteImages={(data) => {
              void insertImage.insertFromDataTransfer(data).then((snippets) => {
                if (snippets.length > 0) editorRef.current?.insertText(snippets.join("\n"));
              });
            }}
          />
        )}
      </div>
      <div className="board-editor-foot">{saving ? "保存中…" : "失焦或按 Esc 保存并收起编辑"}</div>
    </div>
  );
}
