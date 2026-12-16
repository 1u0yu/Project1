import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "../components/Toast";
import { MarkdownPreviewLazy } from "../features/markdown/MarkdownPreviewLazy";
import { useImageInsert } from "../features/images/useImageInsert";
import { useFileDrop } from "../features/images/useFileDrop";
import { createNote, deleteNote, errorMessage, getNote, hideQuickWindow, saveNote } from "../features/notes/api";
import { countWords, insertAtCursor } from "../features/notes/noteUtils";
import type { Note } from "../types";

const QUICK_SOURCE = "quick";
const SAVE_DELAY = 500;

function isBlank(note: Note): boolean {
  return !note.title.trim() && !note.content.trim();
}

/**
 * 快捷便签小窗：呼出即是一条新便签，输入自动保存；
 * Esc / 点 × 时收起窗口；空便签收起时自动删除，避免留下垃圾条目。
 * 再次呼出时若当前仍是空白便签则直接复用，否则新建一条。
 */
export function QuickNote({ dataDir }: { dataDir?: string }) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [note, setNote] = useState<Note | null>(null);
  const noteRef = useRef<Note | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // 防重入：StrictMode 会重复执行挂载 effect，或事件与挂载同时触发，
  // 没有这个守卫时并发调用 prepareForShow 会各建一条便签。
  const preparingRef = useRef<Promise<void> | null>(null);

  const insertImage = useImageInsert(note?.id ?? null, (message) => toastRef.current.error(message));

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const flushSave = useCallback(async () => {
    clearTimer();
    const current = noteRef.current;
    if (!current || !dirtyRef.current) return;
    dirtyRef.current = false;
    try {
      await saveNote(current.id, { content: current.content, title: current.title }, QUICK_SOURCE);
    } catch (err) {
      dirtyRef.current = true;
      toastRef.current.error(errorMessage(err));
    }
  }, []);

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushSave();
    }, SAVE_DELAY);
  }, [flushSave]);

  /** 窗口被呼出：空白便签复用，否则新建。可被重复调用，同一时刻只会有一次创建。 */
  const prepareForShow = useCallback((): Promise<void> => {
    if (preparingRef.current) return preparingRef.current;
    const task = (async () => {
      const current = noteRef.current;
      if (current && isBlank(current) && !dirtyRef.current) {
        setMode("edit");
        requestAnimationFrame(() => textareaRef.current?.focus());
        return;
      }
      try {
        await flushSave();
        const created = await createNote(QUICK_SOURCE);
        noteRef.current = created;
        setNote(created);
        setMode("edit");
        requestAnimationFrame(() => textareaRef.current?.focus());
      } catch (err) {
        toastRef.current.error(errorMessage(err));
      }
    })();
    preparingRef.current = task;
    void task.finally(() => {
      if (preparingRef.current === task) preparingRef.current = null;
    });
    return task;
  }, [flushSave]);

  /** 窗口收起：保存；空便签直接删除。 */
  const handleHidden = useCallback(async () => {
    await flushSave();
    const current = noteRef.current;
    if (current && isBlank(current) && !dirtyRef.current) {
      try {
        await deleteNote(current.id, QUICK_SOURCE);
      } catch {
        // 清理失败忽略
      }
      noteRef.current = null;
      setNote(null);
    }
  }, [flushSave]);

  // 首次挂载：新建便签并聚焦
  useEffect(() => {
    void prepareForShow();
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 后端事件：窗口显示/隐藏、退出前落盘；卸载时保存
  useEffect(() => {
    let offs: Array<() => void> = [];
    let cancelled = false;
    const onFlush = () => void flushSave();
    window.addEventListener("sujian:flush", onFlush);
    void (async () => {
      try {
        const shown = await listen("quick-window-shown", () => void prepareForShow());
        const hidden = await listen("quick-window-hidden", () => void handleHidden());
        if (cancelled) {
          shown();
          hidden();
        } else {
          offs = [shown, hidden];
        }
      } catch {
        // 忽略
      }
    })();
    return () => {
      cancelled = true;
      offs.forEach((off) => off());
      window.removeEventListener("sujian:flush", onFlush);
      void flushSave();
    };
  }, [prepareForShow, handleHidden, flushSave]);

  // 其他窗口的变更：当前便签被删则重建；被外部保存且本地无未保存修改则同步
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<{ id: string; kind: string; source?: string }>("notes-changed", (event) => {
          const current = noteRef.current;
          if (!current || event.payload.id !== current.id) return;
          if (event.payload.kind === "deleted") {
            // 自己收起时清理空便签也会触发 deleted 事件，不能误判为"被他处删除"再新建
            if (event.payload.source === QUICK_SOURCE) return;
            noteRef.current = null;
            setNote(null);
            void prepareForShow();
            return;
          }
          if (event.payload.source !== QUICK_SOURCE && !dirtyRef.current) {
            void getNote(current.id)
              .then((fresh) => {
                if (noteRef.current?.id === fresh.id && !dirtyRef.current) {
                  noteRef.current = fresh;
                  setNote(fresh);
                }
              })
              .catch(() => {});
          }
        });
        if (cancelled) off();
        else unlisten = off;
      } catch {
        // 忽略
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [prepareForShow]);

  const updateContent = (value: string) => {
    setNote((prev) => (prev ? { ...prev, content: value } : prev));
    if (noteRef.current) noteRef.current = { ...noteRef.current, content: value };
    scheduleSave();
  };

  const insertSnippets = (snippets: string[]) => {
    const current = noteRef.current;
    const textarea = textareaRef.current;
    if (!current || !textarea || snippets.length === 0) return;
    const { value, cursor } = insertAtCursor(
      current.content,
      textarea.selectionStart,
      textarea.selectionEnd,
      snippets.join("\n"),
    );
    updateContent(value);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
    });
  };

  // 原生拖放：拖入的图片文件拷贝进便签资源目录并插入链接（只在编辑态接收）
  useFileDrop(mode === "edit" ? (note?.id ?? null) : null, insertSnippets, (message) =>
    toastRef.current.error(message),
  );

  const hideWindow = async () => {
    await flushSave();
    await hideQuickWindow().catch(() => {});
  };

  const onPaste = (event: React.ClipboardEvent) => {
    const data = event.clipboardData;
    const hasImage = Array.from(data?.items ?? []).some(
      (item) => item.kind === "file" && item.type.startsWith("image/"),
    );
    if (!hasImage) return;
    event.preventDefault();
    void insertImage.insertFromDataTransfer(data).then(insertSnippets);
  };

  return (
    <div
      className="quick-shell"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          void hideWindow();
        }
      }}
    >
      <div
        className="quick-header"
        onMouseDown={(event) => {
          if ((event.target as HTMLElement).closest("button")) return;
          void getCurrentWindow().startDragging().catch(() => {});
        }}
      >
        <span className="quick-title">快捷便签</span>
        <span style={{ flex: 1 }} />
        <button
          className={`quick-text-btn${mode === "preview" ? " active" : ""}`}
          title={mode === "edit" ? "预览 Markdown" : "返回编辑"}
          onClick={() => {
            void flushSave();
            setMode((m) => (m === "edit" ? "preview" : "edit"));
          }}
        >
          {mode === "edit" ? "预览" : "编辑"}
        </button>
        <button
          className="icon-btn"
          title="插入图片（或直接粘贴截图）"
          disabled={insertImage.busy || !note}
          onClick={() => {
            setMode("edit");
            insertImage.pickImage();
          }}
        >
          图
        </button>
        <button className="icon-btn" title="收起 (Esc)" onClick={() => void hideWindow()}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
        <input
          ref={insertImage.inputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => void insertImage.onInputChange(e.target.files).then(insertSnippets)}
        />
      </div>

      <div className="quick-body">
        {mode === "preview" ? (
          <div className="quick-preview">
            {note?.content.trim() ? (
              <MarkdownPreviewLazy content={note.content} dataDir={dataDir} />
            ) : (
              <div className="quick-placeholder">还没有内容可以预览</div>
            )}
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            className="quick-input"
            placeholder="随手记点什么…（支持 Markdown，可直接粘贴截图或拖入图片）"
            value={note?.content ?? ""}
            disabled={!note}
            spellCheck={false}
            onChange={(e) => updateContent(e.target.value)}
            onPaste={onPaste}
            onBlur={() => void flushSave()}
          />
        )}
      </div>

      <div className="quick-footer">
        <span className="quick-hint">自动保存 · 空便签自动清理</span>
        <span>{note ? countWords(note.content) : 0} 字</span>
      </div>
    </div>
  );
}
