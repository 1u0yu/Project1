import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "../components/Toast";
import { MarkdownPreviewLazy } from "../features/markdown/MarkdownPreviewLazy";
import { MarkdownEditor, type MarkdownEditorHandle } from "../features/editor/MarkdownEditorLazy";
import { useImageInsert } from "../features/images/useImageInsert";
import { useFileDrop } from "../features/images/useFileDrop";
import { errorMessage, getNote, openBoardView, saveNote } from "../features/notes/api";
import { createSerialSaver } from "../features/notes/saveQueue";
import { registerFlushHandler } from "../features/settings/flushRegistry";
import { displayTitle } from "../features/notes/noteUtils";
import { IconBoard, IconClose, IconEdit, IconEye, IconImage, IconPinned } from "../components/Icons";
import type { Note } from "../types";

const TILE_SOURCE = "tile";
const SAVE_DELAY = 500;

/**
 * 磁贴/置顶小窗：显示单条便签，可切换「预览 / 编辑」两种模式并在编辑后自动保存。
 * 窗口 label 为 `tile-<noteId>`，无边框、置顶、不占任务栏。
 */
export function TileNote({ noteId, dataDir }: { noteId: string; dataDir?: string }) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [note, setNote] = useState<Note | null>(null);
  const [missing, setMissing] = useState(false);
  const [mode, setMode] = useState<"preview" | "edit">("preview");
  const noteRef = useRef<Note | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const enqueueSaveRef = useRef(createSerialSaver());

  const insertImage = useImageInsert(noteId, (message) => toastRef.current.error(message));

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const load = useCallback(async () => {
    try {
      const loaded = await getNote(noteId);
      if (!dirtyRef.current) {
        noteRef.current = loaded;
        setNote(loaded);
      }
      setMissing(false);
    } catch {
      setMissing(true);
    }
  }, [noteId]);

  /** 把当前未落盘内容保存完并返回是否成功；保存进行中又有新输入时会继续保存到最新内容。 */
  const flushSave = useCallback(async (): Promise<boolean> => {
    clearTimer();
    return enqueueSaveRef.current(async () => {
      while (dirtyRef.current) {
        const current = noteRef.current;
        if (!current) return true;
        dirtyRef.current = false;
        try {
          const meta = await saveNote(
            current.id,
            { title: current.title, content: current.content },
            TILE_SOURCE,
            current.updatedAt,
          );
          if (noteRef.current?.id === current.id) {
            // 记录后端版本号，供下一次保存做乐观并发校验；保留保存期间可能发生的新编辑
            noteRef.current = { ...noteRef.current, updatedAt: meta.updatedAt };
            setNote((prev) => (prev && prev.id === current.id ? { ...prev, updatedAt: meta.updatedAt } : prev));
          }
        } catch (err) {
          dirtyRef.current = true;
          toastRef.current.error(errorMessage(err));
          return false;
        }
      }
      return true;
    });
  }, []);

  // 退出 / 切换数据目录前，后端会请求所有窗口落盘并等待本窗口回执
  useEffect(() => registerFlushHandler(flushSave), [flushSave]);

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushSave();
    }, SAVE_DELAY);
  }, [flushSave]);

  const updateNote = useCallback(
    (patch: Partial<Pick<Note, "title" | "content">>) => {
      const current = noteRef.current;
      if (!current) return;
      const next = { ...current, ...patch };
      noteRef.current = next;
      setNote(next);
      scheduleSave();
    },
    [scheduleSave],
  );

  useEffect(() => {
    void load();
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<{ id: string; kind: string; source?: string }>("notes-changed", (event) => {
          if (event.payload.id !== noteId) return;
          if (event.payload.source === TILE_SOURCE) return;
          if (event.payload.kind === "deleted") {
            setMissing(true);
            setNote(null);
            noteRef.current = null;
            void getCurrentWindow().close().catch(() => {});
          } else if (!dirtyRef.current) {
            void load();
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
      clearTimer();
      if (dirtyRef.current && noteRef.current) {
        void saveNote(
          noteRef.current.id,
          { title: noteRef.current.title, content: noteRef.current.content },
          TILE_SOURCE,
          noteRef.current.updatedAt,
        ).catch(() => {});
      }
    };
  }, [noteId, load]);

  // 退出前落盘
  useEffect(() => {
    const onFlush = () => void flushSave();
    window.addEventListener("sujian:flush", onFlush);
    let unlistenFlush: (() => void) | undefined;
    let cancelled = false;
    void listen("flush-notes", onFlush)
      .then((off) => {
        if (cancelled) off();
        else unlistenFlush = off;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener("sujian:flush", onFlush);
      unlistenFlush?.();
    };
  }, [flushSave]);

  // 后端拦截磁贴的关闭请求：先保存，成功后再真正销毁窗口；失败则保持窗口打开，避免丢内容
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen<string>("tile-close-requested", (event) => {
      if (event.payload !== getCurrentWindow().label) return;
      void (async () => {
        if (await flushSave()) await getCurrentWindow().destroy().catch(() => {});
      })();
    })
      .then((off) => {
        if (cancelled) off();
        else unlisten = off;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [flushSave]);

  // 数据目录已切换：本窗口绑定的是旧目录里的便签，关闭以免把旧内容写进新目录
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen("data-dir-changed", () => {
      void getCurrentWindow().destroy().catch(() => {});
    })
      .then((off) => {
        if (cancelled) off();
        else unlisten = off;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const insertSnippets = useCallback(
    (snippets: string[]) => {
      if (snippets.length === 0 || !noteRef.current) return;
      setMode("edit");
      let tries = 0;
      const attempt = () => {
        if (editorRef.current) {
          editorRef.current.insertText(snippets.join("\n"));
        } else if (tries++ < 30) {
          window.setTimeout(attempt, 50);
        }
      };
      requestAnimationFrame(attempt);
    },
    [],
  );

  useFileDrop(mode === "edit" ? noteId : null, insertSnippets, (message) => toastRef.current.error(message));

  // 编辑器按需懒加载，挂载可能稍晚于状态切换：重试几次直到拿到句柄再聚焦
  const focusEditor = useCallback(() => {
    let tries = 0;
    const attempt = () => {
      if (editorRef.current) {
        editorRef.current.focus();
        return;
      }
      if (tries++ < 30) window.setTimeout(attempt, 50);
    };
    requestAnimationFrame(attempt);
  }, []);

  const toggleMode = () => {
    void flushSave();
    if (mode === "preview") {
      setMode("edit");
      focusEditor();
    } else {
      setMode("preview");
    }
  };

  const closeTile = async () => {
    if (!(await flushSave())) return;
    await getCurrentWindow().close().catch(() => {});
  };

  const openInBoard = async () => {
    await flushSave();
    await openBoardView(noteId).catch((err) => toastRef.current.error(errorMessage(err)));
  };

  const title = note ? displayTitle({ title: note.title, preview: note.content.slice(0, 40) }) : "磁贴";

  return (
    <div className="tile-shell">
      <div
        className="tile-header"
        onMouseDown={(event) => {
          if ((event.target as HTMLElement).closest("button")) return;
          void getCurrentWindow().startDragging().catch(() => {});
        }}
      >
        <IconPinned size={13} className="pin-mark" />
        <span className="tile-title">{title}</span>
        <button
          className="quick-tool-btn tile-tool-btn"
          title={mode === "preview" ? "编辑便签" : "预览排版"}
          aria-label={mode === "preview" ? "编辑便签" : "预览排版"}
          disabled={missing}
          onClick={toggleMode}
        >
          {mode === "preview" ? <IconEdit size={13} /> : <IconEye size={14} />}
        </button>
        <button
          className="quick-tool-btn tile-tool-btn"
          title="插入图片（也可直接粘贴截图或拖入图片）"
          aria-label="插入图片"
          disabled={missing || insertImage.busy}
          onClick={() => {
            setMode("edit");
            insertImage.pickImage();
          }}
        >
          <IconImage size={14} />
        </button>
        <button
          className="quick-tool-btn tile-tool-btn"
          title="在脑图中打开"
          aria-label="在脑图中打开"
          disabled={missing}
          onClick={() => void openInBoard()}
        >
          <IconBoard size={14} />
        </button>
        <button
          className="quick-tool-btn tile-tool-btn subtle"
          title="关闭磁贴"
          onClick={() => void closeTile()}
        >
          <IconClose size={13} />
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
      <div className={`tile-body${mode === "edit" ? " editing" : ""}`}>
        {missing ? (
          <div className="tile-empty">便签已删除</div>
        ) : note ? (
          mode === "edit" ? (
            <div className="tile-edit">
              <input
                className="tile-title-input"
                placeholder="无标题"
                value={note.title}
                spellCheck={false}
                onChange={(e) => updateNote({ title: e.target.value })}
                onBlur={() => void flushSave()}
              />
              <div className="tile-editor">
                <MarkdownEditor
                  ref={editorRef}
                  value={note.content}
                  dataDir={dataDir}
                  placeholder="开始书写… 支持 Markdown，可粘贴或拖入图片"
                  onChange={(value) => updateNote({ content: value })}
                  onBlur={() => void flushSave()}
                  onPasteImages={(data) => {
                    void insertImage.insertFromDataTransfer(data).then(insertSnippets);
                  }}
                />
              </div>
            </div>
          ) : note.content.trim() ? (
            <MarkdownPreviewLazy content={note.content} dataDir={dataDir} />
          ) : (
            <div className="tile-empty">（空白便签 · 点右上角编辑）</div>
          )
        ) : null}
      </div>
    </div>
  );
}
