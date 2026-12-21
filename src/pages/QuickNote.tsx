import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "../components/Toast";
import { IconBoard, IconClose, IconEdit, IconEye, IconImage } from "../components/Icons";
import { MarkdownPreviewLazy } from "../features/markdown/MarkdownPreviewLazy";
import { MarkdownEditor, type MarkdownEditorHandle } from "../features/editor/MarkdownEditorLazy";
import { useImageInsert } from "../features/images/useImageInsert";
import { useFileDrop } from "../features/images/useFileDrop";
import { createNote, deleteNote, errorMessage, getNote, openBoardView, saveNote } from "../features/notes/api";
import { createSerialSaver } from "../features/notes/saveQueue";
import { registerFlushHandler } from "../features/settings/flushRegistry";
import { countWords } from "../features/notes/noteUtils";
import type { Note } from "../types";

const QUICK_SOURCE = "quick";
const SAVE_DELAY = 500;

function isBlank(note: Note): boolean {
  return !note.title.trim() && !note.content.trim();
}

/**
 * 快捷便签小窗：每次快捷键呼出都新建一个独立窗口（label 为 `quick-<序号>`）。
 * - 已在桌面上的快捷便签保持显示、继续自动保存到默认分组（未分组），可同时编辑多条；
 * - 本窗口输入自动保存；Esc / 点 × 时保存并关闭，空便签自动删除，避免留下垃圾条目；
 * - 顶栏「脑图」按钮可把当前便签所在分组在脑图中打开并定位到它。
 */
export function QuickNote({ dataDir }: { dataDir?: string }) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const [note, setNote] = useState<Note | null>(null);
  const noteRef = useRef<Note | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [saveHint, setSaveHint] = useState<"idle" | "saved">("idle");
  // 防重入：StrictMode 会重复执行挂载 effect，没有这个守卫时并发调用会各建一条便签。
  const creatingRef = useRef<Promise<void> | null>(null);
  // 保存串行队列：定时保存与失焦/关闭/退出前的保存不会并发提交同一份草稿
  const enqueueSaveRef = useRef(createSerialSaver());

  const insertImage = useImageInsert(note?.id ?? null, (message) => toastRef.current.error(message));

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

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
            { content: current.content, title: current.title },
            QUICK_SOURCE,
            current.updatedAt,
          );
          if (noteRef.current?.id === current.id) {
            // 记录后端版本号，供下一次保存做乐观并发校验；保留保存期间可能发生的新编辑
            noteRef.current = { ...noteRef.current, updatedAt: meta.updatedAt };
            setNote((prev) => (prev && prev.id === current.id ? { ...prev, updatedAt: meta.updatedAt } : prev));
          }
          setSaveHint("saved");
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
    setSaveHint("idle");
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushSave();
    }, SAVE_DELAY);
  }, [flushSave]);

  // 编辑器按需懒加载，挂载可能稍晚于窗口出现：重试几次直到拿到句柄再聚焦
  const focusEditor = () => {
    let tries = 0;
    const attempt = () => {
      if (editorRef.current) {
        editorRef.current.focus();
        return;
      }
      if (tries++ < 30) window.setTimeout(attempt, 50);
    };
    requestAnimationFrame(attempt);
  };

  /** 窗口挂载：在默认分组（未分组）新建一条便签并聚焦。可被重复调用，同一时刻只创建一次。 */
  const createForWindow = useCallback((): Promise<void> => {
    if (noteRef.current) return Promise.resolve();
    if (creatingRef.current) return creatingRef.current;
    const task = (async () => {
      try {
        // 不传分组：groupId = null，即默认的「未分组」
        const created = await createNote(QUICK_SOURCE);
        if (!noteRef.current) {
          noteRef.current = created;
          setNote(created);
          setMode("edit");
          focusEditor();
        }
      } catch (err) {
        toastRef.current.error(errorMessage(err));
      }
    })();
    creatingRef.current = task;
    void task.finally(() => {
      if (creatingRef.current === task) creatingRef.current = null;
    });
    return task;
  }, []);

  /** 保存并关闭本快捷便签窗口：空便签自动清理。 */
  const closeWindow = useCallback(async () => {
    // 保存失败（磁盘错误 / 版本冲突）时不关闭窗口，保留用户输入
    if (!(await flushSave())) return;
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
    await getCurrentWindow().destroy().catch(() => {});
  }, [flushSave]);

  // 首次挂载：新建便签并聚焦
  useEffect(() => {
    void createForWindow();
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 后端事件：新呼出时落盘（保持旧窗口在桌面）、关闭请求、退出前落盘；卸载时保存
  useEffect(() => {
    let offs: Array<() => void> = [];
    let cancelled = false;
    const onFlush = () => void flushSave();
    window.addEventListener("sujian:flush", onFlush);
    void (async () => {
      try {
        const flushNotes = await listen("flush-notes", onFlush);
        const myLabel = getCurrentWindow().label;
        const closeRequested = await listen<string>("quick-close-requested", (event) => {
          if (event.payload === myLabel) void closeWindow();
        });
        const dirChanged = await listen("data-dir-changed", () => {
          // 数据目录已切换：本窗口绑定的是旧目录里的便签，关闭以免把旧内容写进新目录
          void getCurrentWindow().destroy().catch(() => {});
        });
        if (cancelled) {
          flushNotes();
          closeRequested();
          dirChanged();
        } else {
          offs = [flushNotes, closeRequested, dirChanged];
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
  }, [closeWindow, flushSave]);

  // 其他窗口的变更：当前便签被他处删除则关闭窗口；被外部保存且本地无未保存修改则同步
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<{ id: string; kind: string; source?: string }>("notes-changed", (event) => {
          const current = noteRef.current;
          if (!current || event.payload.id !== current.id) return;
          if (event.payload.kind === "deleted") {
            // 自己关闭时清理空便签也会触发 deleted 事件，不能误判为"被他处删除"
            if (event.payload.source === QUICK_SOURCE) return;
            noteRef.current = null;
            setNote(null);
            void getCurrentWindow().destroy().catch(() => {});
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
  }, []);

  const updateContent = (value: string) => {
    setNote((prev) => (prev ? { ...prev, content: value } : prev));
    if (noteRef.current) noteRef.current = { ...noteRef.current, content: value };
    scheduleSave();
  };

  const insertSnippets = useCallback((snippets: string[]) => {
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
  }, []);

  // 原生拖放：拖入的图片文件拷贝进便签资源目录并插入链接（只在编辑态接收）
  useFileDrop(mode === "edit" ? (note?.id ?? null) : null, insertSnippets, (message) =>
    toastRef.current.error(message),
  );

  const toggleMode = () => {
    void flushSave();
    setMode((m) => (m === "edit" ? "preview" : "edit"));
  };

  const openInBoard = async () => {
    await flushSave();
    await openBoardView(noteRef.current?.id).catch((err) => toastRef.current.error(errorMessage(err)));
  };

  return (
    <div
      className="quick-shell"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          void closeWindow();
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
        <span className="quick-brand">
          <span className="brand-dot" />
          快捷便签
        </span>
        <span className="quick-header-spacer" />
        <button
          className="quick-tool-btn"
          title={mode === "edit" ? "预览排版" : "返回编辑"}
          aria-label={mode === "edit" ? "预览排版" : "返回编辑"}
          onClick={toggleMode}
        >
          {mode === "edit" ? <IconEye size={16} /> : <IconEdit size={15} />}
        </button>
        <button
          className="quick-tool-btn"
          title="插入图片（也可直接粘贴截图或拖入图片）"
          aria-label="插入图片"
          disabled={insertImage.busy || !note}
          onClick={() => {
            setMode("edit");
            insertImage.pickImage();
          }}
        >
          <IconImage size={16} />
        </button>
        <button
          className="quick-tool-btn"
          title="在脑图中打开（快捷到达脑图）"
          aria-label="在脑图中打开"
          disabled={!note}
          onClick={() => void openInBoard()}
        >
          <IconBoard size={16} />
        </button>
        <button
          className="quick-tool-btn subtle"
          title="保存并关闭 (Esc)"
          aria-label="关闭"
          onClick={() => void closeWindow()}
        >
          <IconClose size={15} />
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
          <MarkdownEditor
            ref={editorRef}
            value={note?.content ?? ""}
            dataDir={dataDir}
            placeholder="随手记点什么…（支持 Markdown，可直接粘贴截图或拖入图片）"
            onChange={updateContent}
            onBlur={() => void flushSave()}
            onPasteImages={(data) => {
              void insertImage.insertFromDataTransfer(data).then(insertSnippets);
            }}
          />
        )}
      </div>

      <div className="quick-footer">
        <span className="quick-hint">
          {saveHint === "saved" ? "已自动保存 · 存入未分组" : "自动保存到未分组 · 可同时开多条"}
        </span>
        <span>{note ? countWords(note.content) : 0} 字</span>
      </div>
    </div>
  );
}
