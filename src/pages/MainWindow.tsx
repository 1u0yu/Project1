import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { useToast } from "../components/Toast";
import { Titlebar } from "../components/Titlebar";
import { NoteCard } from "../components/NoteCard";
import { ConfirmDialog, MoreMenu, PromptDialog } from "../components/Dialog";
import { SettingsPanel } from "../components/SettingsPanel";
import { TrashDialog } from "../components/TrashDialog";
import { MarkdownPreviewLazy } from "../features/markdown/MarkdownPreviewLazy";
import { MarkdownEditor, type MarkdownEditorHandle } from "../features/editor/MarkdownEditorLazy";
import { BoardWorkspaceLazy } from "../features/board/BoardWorkspaceLazy";
import "../features/board/board.css";
import { useImageInsert } from "../features/images/useImageInsert";
import { useFileDrop } from "../features/images/useFileDrop";
import { createSerialSaver } from "../features/notes/saveQueue";
import { registerFlushHandler } from "../features/settings/flushRegistry";
import {
  createNote,
  deleteNote,
  errorMessage,
  exportMarkdown,
  getNote,
  importMarkdown,
  listNotes,
  openTileWindow,
  saveNote,
  searchNotes,
  setNoteGroup,
} from "../features/notes/api";
import { useDragToDesktop } from "../features/notes/useDragToDesktop";
import { createGroup, deleteGroup, listGroups, renameGroup, subscribeGroupsChanged } from "../features/groups/api";
import { collectTags, displayTitle, filterNotes, normalizeTag } from "../features/notes/noteUtils";
import { exportFileName, upsertMeta } from "../features/notes/merge";
import {
  IconAll,
  IconBoard,
  IconClose,
  IconEdit,
  IconEye,
  IconFolder,
  IconImage,
  IconLeaf,
  IconMore,
  IconPin,
  IconPinned,
  IconPlus,
  IconSearch,
  IconSettings,
  IconTile,
  IconTrash,
  IconUpload,
} from "../components/Icons";
import type { Group, NavMode, Note, NoteMeta, Settings, ViewMode } from "../types";

const MAIN_SOURCE = "main";
const SAVE_DELAY = 600;

interface MainWindowProps {
  settings: Settings | null;
  dataDir?: string;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
}

export function MainWindow({ settings, dataDir, updateSettings }: MainWindowProps) {
  const toast = useToast();

  // ---- 列表与筛选状态 ----
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [nav, setNav] = useState<NavMode>("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [searchText, setSearchText] = useState("");
  const [searchIds, setSearchIds] = useState<Set<string> | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  // ---- 当前编辑中的便签 ----
  const [draft, setDraft] = useState<Note | null>(null);
  const draftRef = useRef<Note | null>(null);
  draftRef.current = draft;
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  // 保存串行队列：定时保存与失焦/切换/退出前的保存不会并发提交同一份草稿
  const enqueueSaveRef = useRef(createSerialSaver());
  const [viewMode, setViewMode] = useState<ViewMode>("edit");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [tagInput, setTagInput] = useState("");
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<NoteMeta | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // 主窗口双态：便签（列表 + 编辑）｜脑图（按需懒加载）
  const [surface, setSurface] = useState<"notes" | "board">("notes");
  const [boardFocusId, setBoardFocusId] = useState<string | null>(null);
  // ---- 分组：不同分组拥有独立的便签列表与独立脑图（null = 未分组） ----
  const [groups, setGroups] = useState<Group[]>([]);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const activeGroupRef = useRef<string | null>(null);
  activeGroupRef.current = activeGroup;
  const [groupDialog, setGroupDialog] = useState<"create" | "rename" | null>(null);
  const [groupMenu, setGroupMenu] = useState<{ group: Group; x: number; y: number } | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState<Group | null>(null);
  const [dragOutId, setDragOutId] = useState<string | null>(null);
  const [noteMenu, setNoteMenu] = useState<{ noteId: string; x: number; y: number; showMove: boolean } | null>(null);

  const editorRef = useRef<MarkdownEditorHandle>(null);
  const notesRef = useRef<NoteMeta[]>([]);
  notesRef.current = notes;
  const searchTimerRef = useRef<number | null>(null);
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const insertImage = useImageInsert(draft?.id ?? null, (message) => toastRef.current.error(message));

  // ---------------- 数据加载 ----------------
  const reloadList = useCallback(async () => {
    try {
      const list = await listNotes();
      setNotes(list);
    } catch (err) {
      toastRef.current.error(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void reloadList().finally(() => setLoaded(true));
  }, [reloadList]);

  const reloadGroups = useCallback(async () => {
    try {
      const list = await listGroups();
      setGroups(list);
      // 当前所在分组被删除时回到「未分组」
      const current = activeGroupRef.current;
      if (current && !list.some((group) => group.id === current)) setActiveGroup(null);
    } catch (err) {
      toastRef.current.error(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void reloadGroups();
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void subscribeGroupsChanged(() => void reloadGroups())
      .then((off) => {
        if (cancelled) off();
        else unlisten = off;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [reloadGroups]);

  // 订阅其他窗口/后端的变更事件
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<{ id: string; kind: string; source: string }>("notes-changed", (event) => {
          const payload = event.payload;
          void reloadList();
          if (payload.source === MAIN_SOURCE) return;
          const current = draftRef.current;
          if (!current) return;
          if (payload.id === current.id) {
            if (payload.kind === "deleted") {
              // 当前便签被其他窗口删除：切走
              cancelPendingSave();
              dirtyRef.current = false;
              setActiveId(null);
              setDraft(null);
              return;
            }
            if (!dirtyRef.current) {
              void getNote(current.id)
                .then((fresh) => {
                  if (!dirtyRef.current) setDraft(fresh);
                })
                .catch(() => {});
            }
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
  }, [reloadList]);

  // ---------------- 自动保存 ----------------
  const cancelPendingSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  /** 把当前未落盘内容保存完并返回是否成功；保存进行中又有新输入时会继续保存到最新内容。 */
  const flushSave = useCallback(async (): Promise<boolean> => {
    cancelPendingSave();
    return enqueueSaveRef.current(async () => {
      let result = true;
      while (dirtyRef.current) {
        const current = draftRef.current;
        if (!current) return true;
        dirtyRef.current = false;
        setSaveState("saving");
        try {
          const meta = await saveNote(
            current.id,
            { title: current.title, content: current.content, tags: current.tags, pinned: current.pinned },
            MAIN_SOURCE,
            current.updatedAt,
          );
          if (draftRef.current?.id === current.id) {
            // 记录后端版本号，供下一次保存做乐观并发校验；保留保存期间可能发生的新编辑
            draftRef.current = { ...draftRef.current, updatedAt: meta.updatedAt };
            setDraft((prev) => (prev && prev.id === current.id ? { ...prev, updatedAt: meta.updatedAt } : prev));
          }
          setNotes((list) => upsertMeta(list, meta));
          setSaveState("saved");
        } catch (err) {
          dirtyRef.current = true;
          setSaveState("idle");
          toastRef.current.error(errorMessage(err));
          result = false;
          break;
        }
      }
      return result;
    });
  }, [cancelPendingSave]);

  // 退出 / 切换数据目录前，后端会请求所有窗口落盘并等待本窗口回执
  useEffect(() => registerFlushHandler(flushSave), [flushSave]);

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveState("saving");
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave();
    }, SAVE_DELAY);
  }, [flushSave]);

  // 退出/刷新前落盘
  useEffect(() => {
    const onFlush = () => void flushSave();
    window.addEventListener("sujian:flush", onFlush);
    // 注意：不要在这里用 JS 的 onCloseRequested —— Tauri JS API 在回调未 preventDefault 时
    // 会销毁窗口，导致「关闭」直接退出、绕过后端的隐藏到托盘逻辑。关闭由 Rust 端统一拦截，
    // 关闭前后端发 flush-notes 让这里立即保存。
    let unlistenFlushNotes: (() => void) | undefined;
    let cancelled = false;
    void listen("flush-notes", onFlush)
      .then((off) => {
        if (cancelled) off();
        else unlistenFlushNotes = off;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener("sujian:flush", onFlush);
      unlistenFlushNotes?.();
      if (dirtyRef.current && draftRef.current) {
        void saveNote(
          draftRef.current.id,
          { title: draftRef.current.title, content: draftRef.current.content, tags: draftRef.current.tags, pinned: draftRef.current.pinned },
          MAIN_SOURCE,
          draftRef.current.updatedAt,
        ).catch(() => {});
      }
    };
  }, [flushSave]);

  // ---------------- 选择便签 ----------------
  const selectNote = useCallback(
    async (id: string) => {
      if (draftRef.current?.id === id) return;
      const meta = notesRef.current.find((note) => note.id === id);
      // 其他分组的便签：先切到它所在分组
      if (meta && (meta.groupId ?? null) !== activeGroupRef.current) {
        setActiveGroup(meta.groupId ?? null);
        activeGroupRef.current = meta.groupId ?? null;
        setActiveTag(null);
        setSearchText("");
        setSearchIds(null);
        setNav("all");
      }
      // 保存失败（磁盘错误 / 版本冲突）时停留在当前便签，避免把未保存的修改丢掉
      if (!(await flushSave())) return;
      try {
        const loadedNote = await getNote(id);
        dirtyRef.current = false;
        setSaveState("idle");
        setDraft(loadedNote);
        setActiveId(id);
        setTagInput("");
        setViewMode("edit");
      } catch (err) {
        toastRef.current.error(errorMessage(err));
        void reloadList();
      }
    },
    [flushSave, reloadList],
  );

  // 切换分组：先落盘，再清空当前草稿并选中该组第一条
  const switchGroup = useCallback(
    async (groupId: string | null): Promise<boolean> => {
      if (activeGroupRef.current === groupId) return true;
      if (!(await flushSave())) return false;
      cancelPendingSave();
      dirtyRef.current = false;
      setDraft(null);
      setActiveId(null);
      setActiveTag(null);
      setSearchText("");
      setSearchIds(null);
      setNav("all");
      setActiveGroup(groupId);
      activeGroupRef.current = groupId;
      requestAnimationFrame(() => {
        const first = notesRef.current.find((note) => (note.groupId ?? null) === groupId);
        if (first) void selectNote(first.id);
      });
      return true;
    },
    [flushSave, cancelPendingSave, selectNote],
  );

  // 数据目录被切换（设置里更改存储位置）：重新加载列表并刷新当前草稿
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<string>("data-dir-changed", () => {
          cancelPendingSave();
          dirtyRef.current = false;
          setDraft(null);
          setActiveId(null);
          setSearchText("");
          setSearchIds(null);
          setActiveTag(null);
          setNav("all");
          void reloadList().then(async () => {
            try {
              const list = await listNotes();
              if (list.length > 0) void selectNote(list[0].id);
            } catch {
              // 忽略
            }
          });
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
  }, [reloadList, cancelPendingSave, selectNote]);

  // 托盘菜单「打开脑图」/ 其它窗口的「在脑图中打开」：切到脑图视图
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen("open-board", () => {
          void (async () => {
            if (await flushSave()) setSurface("board");
          })();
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
  }, [flushSave]);

  // 迷你树磁贴内双击节点：切到脑图并聚焦该便签
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<{ noteId: string; group: string | null }>("tree-tile-focus-note", (event) => {
          void (async () => {
            // 切走前先保存当前草稿：保存失败则留在原处，避免丢弃未落盘内容
            if (!(await flushSave())) return;
            const target = event.payload;
            // 便签所在分组可能不是当前分组：先切过去
            if ((target.group ?? null) !== activeGroupRef.current) {
              activeGroupRef.current = target.group ?? null;
              setActiveGroup(target.group ?? null);
              setDraft(null);
              setActiveId(null);
            }
            setSurface("board");
            setBoardFocusId(target.noteId);
          })();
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
  }, [flushSave]);

  // 初始：优先选中第一条（或保持上次所选）
  useEffect(() => {
    if (!loaded) return;
    if (activeId && notes.some((n) => n.id === activeId)) return;
    if (draftRef.current) return;
    if (notes.length > 0) {
      void selectNote(notes[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, notes]);

  // 新建便签
  const handleCreate = useCallback(async () => {
    try {
      if (!(await flushSave())) return;
      const created = await createNote(MAIN_SOURCE, activeGroupRef.current);
      dirtyRef.current = false;
      setDraft(created);
      setActiveId(created.id);
      setTagInput("");
      setSearchText("");
      setSearchIds(null);
      setActiveTag(null);
      setNav("all");
      setViewMode("edit");
      requestAnimationFrame(() => {
        editorRef.current?.focus();
      });
      void reloadList();
    } catch (err) {
      toastRef.current.error(errorMessage(err));
    }
  }, [flushSave, reloadList]);

  // 键盘快捷键（Ctrl+N 新建、Ctrl+S 立即保存、Ctrl+F 聚焦搜索）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void handleCreate();
      } else if (ctrl && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void flushSave();
      } else if (ctrl && event.key.toLowerCase() === "f") {
        event.preventDefault();
        document.getElementById("note-search-input")?.focus();
      } else if (ctrl && event.key.toLowerCase() === "b") {
        event.preventDefault();
        void (async () => {
          if (await flushSave()) setSurface((prev) => (prev === "board" ? "notes" : "board"));
        })();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleCreate, flushSave]);

  // ---------------- 草稿编辑 ----------------
  const updateDraft = useCallback(
    (patch: Partial<Note>) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next = { ...prev, ...patch };
        draftRef.current = next;
        return next;
      });
      scheduleSave();
    },
    [scheduleSave],
  );

  const insertSnippets = useCallback(
    (snippets: string[]) => {
      if (snippets.length === 0) return;
      if (!draftRef.current) return;
      // 编辑态由 CodeMirror 在当前光标/选区插入；预览态回退为追加到末尾
      if (editorRef.current) {
        editorRef.current.insertText(snippets.join("\n"));
      } else {
        const current = draftRef.current;
        const text = (current.content.length > 0 && !current.content.endsWith("\n") ? "\n" : "") + snippets.join("\n") + "\n";
        updateDraft({ content: current.content + text });
      }
    },
    [updateDraft],
  );

  // 原生拖放：把拖入的图片文件拷贝进便签资源目录并插入链接（只在编辑态接收）
  useFileDrop(viewMode === "edit" ? (draft?.id ?? null) : null, insertSnippets, (message) =>
    toastRef.current.error(message),
  );

  // 标签操作
  const addTag = () => {
    const tag = normalizeTag(tagInput);
    if (!tag || !draft) {
      setTagInput("");
      return;
    }
    if (!draft.tags.includes(tag)) updateDraft({ tags: [...draft.tags, tag] });
    setTagInput("");
  };
  const removeTag = (tag: string) => {
    if (!draft) return;
    updateDraft({ tags: draft.tags.filter((t) => t !== tag) });
  };

  const togglePin = () => {
    if (!draft) return;
    updateDraft({ pinned: !draft.pinned });
  };

  // 打开磁贴小窗
  const handleOpenTile = async () => {
    if (!draft) return;
    if (!(await flushSave())) return;
    try {
      await openTileWindow(draft.id);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // 导出
  const handleExport = async () => {
    const current = draftRef.current;
    if (!current) return;
    if (!(await flushSave())) return;
    try {
      const target = await saveDialog({
        title: "导出为 Markdown",
        defaultPath: exportFileName(current.title),
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (!target) return;
      await exportMarkdown(current.id, target);
      toast.show("已导出");
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // 导入：主窗口导入，或把其他窗口里选的文件导入
  const importFromPath = useCallback(
    async (path: string) => {
      try {
        if (!(await flushSave())) return;
        const note = await importMarkdown(path, MAIN_SOURCE);
        if (activeGroupRef.current) await setNoteGroup(note.id, activeGroupRef.current, MAIN_SOURCE);
        await reloadList();
        dirtyRef.current = false;
        setDraft(note);
        setActiveId(note.id);
        setViewMode("edit");
        setNav("all");
        setActiveTag(null);
        setSearchText("");
        setSearchIds(null);
        toast.show("已导入");
      } catch (err) {
        toastRef.current.error(errorMessage(err));
      }
    },
    [flushSave, reloadList, toast],
  );

  const handleImport = async () => {
    try {
      const selected = await openDialog({
        title: "导入 Markdown 文件",
        multiple: false,
        directory: false,
        filters: [{ name: "Markdown", extensions: ["md", "markdown", "txt"] }],
      });
      if (typeof selected === "string") await importFromPath(selected);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // 其他窗口请求弹窗（例如快捷便签没有导入入口时不用；保留能力）
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<string>("import-markdown-path", (event) => {
          void importFromPath(event.payload);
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
  }, [importFromPath]);

  // 真正删除
  const performDelete = async (meta: NoteMeta) => {
    try {
      const deletingCurrent = draftRef.current?.id === meta.id;
      if (deletingCurrent) {
        cancelPendingSave();
        dirtyRef.current = false;
      }
      await deleteNote(meta.id, MAIN_SOURCE);
      if (deletingCurrent && draftRef.current?.id === meta.id) {
        draftRef.current = null;
        setDraft(null);
        setActiveId(null);
      }
      const list = await listNotes();
      setNotes(list);
      toast.show("已删除");
      // 删除后自动选中下一条
      if (!draftRef.current && list.length > 0) {
        void selectNote(list[0].id);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // ---------------- 派生数据 ----------------
  const groupNotes = useMemo(
    () => notes.filter((note) => (note.groupId ?? null) === activeGroup),
    [notes, activeGroup],
  );
  const tags = useMemo(() => collectTags(groupNotes), [groupNotes]);
  const visibleNotes = useMemo(
    () => filterNotes(groupNotes, nav, activeTag, searchIds),
    [groupNotes, nav, activeTag, searchIds],
  );
  const allCount = groupNotes.length;
  const pinnedCount = useMemo(() => groupNotes.filter((n) => n.pinned).length, [groupNotes]);
  const groupCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const note of notes) {
      const key = note.groupId ?? "";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [notes]);

  // 拖出主窗口列表 → 在桌面生成磁贴
  const dragToDesktop = useDragToDesktop({
    onDragState: setDragOutId,
    onToast: (message) => toastRef.current.show(message),
    onError: (message) => toastRef.current.error(message),
  });

  const handleCreateGroup = async (name: string) => {
    try {
      const group = await createGroup(name);
      setGroupDialog(null);
      await reloadGroups();
      await switchGroup(group.id);
      toast.show(`已新建分组「${group.name}」`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleRenameGroup = async (name: string) => {
    const target = groupMenu?.group;
    setGroupDialog(null);
    if (!target) return;
    try {
      await renameGroup(target.id, name);
      await reloadGroups();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleDeleteGroup = async (group: Group) => {
    setConfirmDeleteGroup(null);
    try {
      if (activeGroupRef.current === group.id) {
        if (!(await switchGroup(null))) return;
      }
      await deleteGroup(group.id);
      await reloadGroups();
      toast.show(`已删除分组「${group.name}」，组内便签已移回未分组`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  /** 把便签移到其他分组（或移出分组）。 */
  const moveNoteToGroup = async (noteId: string, groupId: string | null) => {
    try {
      if (draftRef.current?.id === noteId) {
        if (!(await flushSave())) return;
        dirtyRef.current = false;
      }
      await setNoteGroup(noteId, groupId, MAIN_SOURCE);
      const list = await listNotes();
      setNotes(list);
      const name = groupId ? groups.find((g) => g.id === groupId)?.name ?? "分组" : "未分组";
      toast.show(`已移动到「${name}」`);
      if (draftRef.current?.id === noteId && (groupId ?? null) !== activeGroupRef.current) {
        cancelPendingSave();
        setDraft(null);
        setActiveId(null);
        const next = list.find((note) => (note.groupId ?? null) === (groupId ?? null));
        if (next) void selectNote(next.id);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // 搜索：输入防抖 180ms，交给后端全文检索（标题/标签/正文）
  const onSearchChange = (value: string) => {
    setSearchText(value);
    if (searchTimerRef.current !== null) window.clearTimeout(searchTimerRef.current);
    const query = value.trim();
    if (!query) {
      setSearchIds(null);
      return;
    }
    searchTimerRef.current = window.setTimeout(async () => {
      try {
        const ids = await searchNotes(query);
        setSearchIds(new Set(ids));
      } catch (err) {
        toastRef.current.error(errorMessage(err));
      }
    }, 180);
  };

  // 便签右键菜单：点击外部关闭
  useEffect(() => {
    if (!noteMenu) return;
    const close = (event: MouseEvent) => {
      if ((event.target as HTMLElement).closest(".note-menu, .menu-pop")) return;
      setNoteMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNoteMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [noteMenu]);

  // 若当前激活标签被删没了，回到全部
  useEffect(() => {
    if (activeTag && !tags.some((t) => t.tag === activeTag)) setActiveTag(null);
  }, [tags, activeTag]);

  const wordCount = draft ? draft.content.replace(/\s/g, "").length : 0;
  const isEditing = draft !== null && draft.id === activeId;

  return (
    <div className="app-shell">
      <Titlebar
        center={
          <div className="mode-switch surface-switch" role="tablist" aria-label="视图切换">
            <button
              className={surface === "notes" ? "active" : ""}
              onClick={() => setSurface("notes")}
              title="便签：列表与编辑"
            >
              <IconAll size={13} />
              便签
            </button>
            <button
              className={surface === "board" ? "active" : ""}
              onClick={() => {
                void (async () => {
                  if (await flushSave()) setSurface("board");
                })();
              }}
              title="脑图：自由组合卡片"
            >
              <IconBoard size={13} />
              脑图
            </button>
          </div>
        }
      />
      {surface === "board" ? (
        <BoardWorkspaceLazy
          key={activeGroup ?? "__ungrouped__"}
          group={activeGroup}
          notes={groupNotes}
          notesReady={loaded}
          dataDir={dataDir}
          reloadNotes={reloadList}
          onCreateNote={() => void handleCreate()}
          focusNoteId={boardFocusId}
          onFocusHandled={() => setBoardFocusId(null)}
          onError={(message) => toastRef.current.error(message)}
          onToast={(message) => toastRef.current.show(message)}
        />
      ) : (
      <div className="main-body">
        {/* ---------- 侧栏 ---------- */}
        <aside className="sidebar">
          <button className="new-note-btn" onClick={() => void handleCreate()} title="新建便签 (Ctrl+N)">
            <IconPlus size={15} />
            新建便签
          </button>

          <div className="sidebar-section-title">分组</div>
          <button
            className={`nav-item group-item${activeGroup === null ? " active" : ""}`}
            onClick={() => void switchGroup(null)}
            title="未分组便签"
          >
            <IconAll size={15} />
            <span className="group-name">未分组</span>
            <span className="nav-count">{groupCount.get("") ?? 0}</span>
          </button>
          {groups.map((group) => (
            <button
              key={group.id}
              className={`nav-item group-item${activeGroup === group.id ? " active" : ""}`}
              onClick={() => void switchGroup(group.id)}
              onContextMenu={(event) => {
                event.preventDefault();
                setGroupMenu({ group, x: event.clientX, y: event.clientY });
              }}
              title="右键重命名 / 删除分组"
            >
              <IconFolder size={15} />
              <span className="group-name">{group.name}</span>
              <span className="nav-count">{groupCount.get(group.id) ?? 0}</span>
            </button>
          ))}
          <button className="new-group-btn" onClick={() => setGroupDialog("create")} title="新建分组">
            <IconPlus size={13} />
            新建分组
          </button>

          <div className="sidebar-section-title">当前分组</div>
          <button
            className={`nav-item${nav === "all" && !activeTag ? " active" : ""}`}
            onClick={() => {
              setNav("all");
              setActiveTag(null);
            }}
          >
            <IconAll size={15} />
            {activeGroup === null ? "未分组便签" : groups.find((g) => g.id === activeGroup)?.name ?? "便签"}
            <span className="nav-count">{allCount}</span>
          </button>
          <button
            className={`nav-item${nav === "pinned" && !activeTag ? " active" : ""}`}
            onClick={() => {
              setNav("pinned");
              setActiveTag(null);
            }}
          >
            <IconPinned size={15} />
            置顶
            <span className="nav-count">{pinnedCount}</span>
          </button>
          <button
            className="nav-item"
            title="打开当前分组的脑图 (Ctrl+B)"
            onClick={() => {
              void (async () => {
                if (await flushSave()) setSurface("board");
              })();
            }}
          >
            <IconBoard size={15} />
            本组脑图
            <span className="nav-count">{groupNotes.length}</span>
          </button>

          <div className="sidebar-section-title">标签</div>
          {tags.length === 0 ? (
            <div className="sidebar-empty-hint">在便签中添加标签后显示在这里</div>
          ) : (
            tags.map(({ tag, count }) => (
              <button
                key={tag}
                className={`tag-item${activeTag === tag ? " active" : ""}`}
                onClick={() => {
                  setActiveTag((prev) => (prev === tag ? null : tag));
                  setNav("all");
                }}
              >
                <span className="tag-hash">#</span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tag}</span>
                <span className="nav-count">{count}</span>
              </button>
            ))
          )}

          <div className="sidebar-footer">
            <button className="icon-btn" title="导入 Markdown" onClick={() => void handleImport()}>
              <IconUpload size={16} />
            </button>
            <button className="icon-btn" title="回收站" onClick={() => setShowTrash(true)}>
              <IconTrash size={16} />
            </button>
            <span className="version-label">素笺 v0.1</span>
            <button className="icon-btn" title="设置" onClick={() => setShowSettings(true)}>
              <IconSettings size={16} />
            </button>
          </div>
        </aside>

        {/* ---------- 便签列表 ---------- */}
        <section className="note-list-pane">
          <div className="list-header">
            <div className="search-box">
              <IconSearch size={15} />
              <input
                id="note-search-input"
                placeholder="搜索便签…  (Ctrl+F)"
                value={searchText}
                spellCheck={false}
                onChange={(e) => onSearchChange(e.target.value)}
              />
              {searchText && (
                <button className="search-clear" title="清除搜索" onClick={() => onSearchChange("")}>
                  <IconClose size={13} />
                </button>
              )}
            </div>
          </div>
          <div className="list-scroll">
            {visibleNotes.length === 0 ? (
              <div className="list-empty">
                {searchText
                  ? "没有匹配的便签"
                  : activeTag
                    ? `「${activeTag}」标签下还没有便签`
                    : nav === "pinned"
                      ? "还没有置顶的便签"
                      : "还没有便签\n点击「新建便签」开始记录"}
              </div>
            ) : (
              visibleNotes.map((note) => (
                <NoteCard
                  key={note.id}
                  note={note}
                  active={note.id === activeId}
                  draggingOut={dragOutId === note.id}
                  onSelect={(id) => void selectNote(id)}
                  onDragOutStart={dragToDesktop.onPointerDown}
                  onContextMenu={(event, id) => setNoteMenu({ noteId: id, x: event.clientX, y: event.clientY, showMove: false })}
                />
              ))
            )}
          </div>
        </section>

        {/* ---------- 编辑区 ---------- */}
        <section className="editor-pane">
          {isEditing && draft ? (
            <>
              <div className="editor-header">
                <input
                  className="title-input"
                  placeholder="无标题"
                  value={draft.title}
                  spellCheck={false}
                  onChange={(e) => updateDraft({ title: e.target.value })}
                  onBlur={() => void flushSave()}
                />
                <div className="tags-row">
                  <select
                    className="group-select"
                    title="所属分组"
                    value={draft.groupId ?? ""}
                    onChange={(event) => void moveNoteToGroup(draft.id, event.target.value || null)}
                  >
                    <option value="">未分组</option>
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                  {draft.tags.map((tag) => (
                    <span key={tag} className="tag-chip">
                      <span>#{tag}</span>
                      <button title="移除标签" onClick={() => removeTag(tag)}>
                        <IconClose size={11} />
                      </button>
                    </span>
                  ))}
                  <input
                    className="tag-add-input"
                    placeholder="+ 添加标签"
                    value={tagInput}
                    spellCheck={false}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addTag();
                      } else if (e.key === "Backspace" && tagInput === "" && draft.tags.length > 0) {
                        removeTag(draft.tags[draft.tags.length - 1]);
                      }
                    }}
                    onBlur={addTag}
                  />
                </div>
              </div>

              <div className="editor-toolbar">
                <div className="mode-switch" role="tablist">
                  <button
                    className={viewMode === "edit" ? "active" : ""}
                    onClick={() => setViewMode("edit")}
                    title="编辑 (Markdown)"
                  >
                    <IconEdit size={13} />
                    编辑
                  </button>
                  <button
                    className={viewMode === "preview" ? "active" : ""}
                    onClick={() => {
                      void flushSave();
                      setViewMode("preview");
                    }}
                    title="预览"
                  >
                    <IconEye size={13} />
                    预览
                  </button>
                </div>
                <button
                  className="icon-btn"
                  title="插入图片（也可直接粘贴截图或拖入图片）"
                  disabled={insertImage.busy}
                  onClick={() => {
                    setViewMode("edit");
                    insertImage.pickImage();
                  }}
                >
                  <IconImage size={17} />
                </button>
                <input
                  ref={insertImage.inputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(e) => void insertImage.onInputChange(e.target.files).then(insertSnippets)}
                />
                <button
                  className={`icon-btn${draft.pinned ? " active" : ""}`}
                  title={draft.pinned ? "取消置顶" : "置顶便签"}
                  onClick={togglePin}
                >
                  {draft.pinned ? <IconPinned size={16} /> : <IconPin size={16} />}
                </button>
                <button className="icon-btn" title="以磁贴固定到桌面（置顶小窗）" onClick={() => void handleOpenTile()}>
                  <IconTile size={16} />
                </button>
                <button
                  className="icon-btn"
                  title="在脑图中打开 (Ctrl+B)"
                  onClick={() => {
                    void (async () => {
                      if (!(await flushSave())) return;
                      setSurface("board");
                      if (draft) setBoardFocusId(draft.id);
                    })();
                  }}
                >
                  <IconBoard size={16} />
                </button>
                <span className="toolbar-spacer" />
                <button
                  className="icon-btn"
                  title="更多"
                  onClick={(e) => {
                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    setMenuAnchor((prev) => (prev ? null : { x: rect.right - 150, y: rect.bottom + 4 }));
                  }}
                >
                  <IconMore size={17} />
                </button>
              </div>

              <div className="editor-content">
                {viewMode === "edit" ? (
                  <div className="content-editor">
                    <MarkdownEditor
                      ref={editorRef}
                      value={draft.content}
                      dataDir={dataDir}
                      placeholder="开始书写…  支持 Markdown 语法；可粘贴截图或把图片拖到这里"
                      onChange={(value) => updateDraft({ content: value })}
                      onBlur={() => void flushSave()}
                      onPasteImages={(data) => {
                        void insertImage.insertFromDataTransfer(data).then(insertSnippets);
                      }}
                    />
                  </div>
                ) : (
                  <div className="content-preview">
                    {draft.content.trim() ? (
                      <MarkdownPreviewLazy content={draft.content} dataDir={dataDir} />
                    ) : (
                      <div className="empty-state" style={{ padding: 20 }}>
                        <div className="hint">还没有内容可以预览</div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="editor-footer">
                <span>{wordCount} 字</span>
                {draft.tags.length > 0 && <span>{draft.tags.length} 个标签</span>}
                <span className="save-state">
                  {saveState === "saving" ? "保存中…" : saveState === "saved" ? "已自动保存" : ""}
                </span>
              </div>
            </>
          ) : (
            <div className="empty-state">
              <IconLeaf size={34} />
              <div className="empty-title">安静地记下每一件事</div>
              <div className="hint">
                在左侧选择一条便签，或点击「新建便签」开始
                <br />
                支持 Markdown 编辑与预览，可插入图片（选图 / 粘贴截图 / 拖入文件）
              </div>
              <button className="btn primary" onClick={() => void handleCreate()}>
                <IconPlus size={14} />
                新建便签
              </button>
            </div>
          )}
        </section>
      </div>
      )}

      {/* ---------- 浮层 ---------- */}
      {menuAnchor && draft && (
        <MoreMenu
          x={menuAnchor.x}
          y={menuAnchor.y}
          onExport={() => void handleExport()}
          onDelete={() => setConfirmDelete(draftMetaFallback(draft))}
          onClose={() => setMenuAnchor(null)}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title="删除便签"
          message={`确定要删除「${displayTitle(confirmDelete)}」吗？删除后无法恢复，便签里的图片也会一并删除。`}
          confirmText="删除"
          danger
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            const target = confirmDelete;
            setConfirmDelete(null);
            void performDelete(target);
          }}
        />
      )}

      {noteMenu && (
        <div
          className="menu-pop"
          style={{ left: Math.min(noteMenu.x, window.innerWidth - 190), top: Math.min(noteMenu.y, window.innerHeight - 220) }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            className="menu-item"
            onClick={() => {
              const id = noteMenu.noteId;
              setNoteMenu(null);
              void openTileWindow(id).then(() => toast.show("已钉到桌面")).catch((err) => toast.error(errorMessage(err)));
            }}
          >
            固定到桌面磁贴
          </button>
          <button
            className="menu-item"
            onClick={() => {
              const id = noteMenu.noteId;
              setNoteMenu(null);
              void (async () => {
                if (!(await flushSave())) return;
                setSurface("board");
                setBoardFocusId(id);
              })();
            }}
          >
            在脑图中打开
          </button>
          <button className="menu-item" onClick={() => setNoteMenu({ ...noteMenu, showMove: !noteMenu.showMove })}>
            移动到分组 {noteMenu.showMove ? "▾" : "▸"}
          </button>
          {noteMenu.showMove && (
            <>
              <button
                className="menu-item"
                disabled={activeGroup === null}
                onClick={() => {
                  const id = noteMenu.noteId;
                  setNoteMenu(null);
                  void moveNoteToGroup(id, null);
                }}
              >
                ↳ 未分组
              </button>
              {groups
                .filter((group) => group.id !== activeGroup)
                .map((group) => (
                  <button
                    key={group.id}
                    className="menu-item"
                    onClick={() => {
                      const id = noteMenu.noteId;
                      setNoteMenu(null);
                      void moveNoteToGroup(id, group.id);
                    }}
                  >
                    ↳ {group.name}
                  </button>
                ))}
            </>
          )}
        </div>
      )}

      {groupDialog === "create" && (
        <PromptDialog
          title="新建分组"
          label="分组名称"
          placeholder="例如：期末复习、PCB 笔记"
          confirmText="创建"
          onConfirm={(value) => void handleCreateGroup(value)}
          onCancel={() => setGroupDialog(null)}
        />
      )}

      {groupDialog === "rename" && groupMenu && (
        <PromptDialog
          title="重命名分组"
          label="分组名称"
          initialValue={groupMenu.group.name}
          confirmText="保存"
          onConfirm={(value) => void handleRenameGroup(value)}
          onCancel={() => setGroupDialog(null)}
        />
      )}

      {groupMenu && groupDialog === null && (
        <div
          className="menu-pop"
          style={{ left: Math.min(groupMenu.x, window.innerWidth - 170), top: Math.min(groupMenu.y, window.innerHeight - 110) }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            className="menu-item"
            onClick={() => {
              setGroupDialog("rename");
            }}
          >
            重命名…
          </button>
          <button
            className="menu-item danger"
            onClick={() => {
              const target = groupMenu.group;
              setGroupMenu(null);
              setConfirmDeleteGroup(target);
            }}
          >
            删除分组
          </button>
        </div>
      )}

      {confirmDeleteGroup && (
        <ConfirmDialog
          title="删除分组"
          message={`确定要删除分组「${confirmDeleteGroup.name}」吗？组内便签不会删除，会移回「未分组」，该分组的脑图布局会被清除。`}
          confirmText="删除"
          danger
          onCancel={() => setConfirmDeleteGroup(null)}
          onConfirm={() => void handleDeleteGroup(confirmDeleteGroup)}
        />
      )}

      {showSettings && (
        <SettingsPanel
          settings={settings}
          onUpdate={updateSettings}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showTrash && <TrashDialog onClose={() => setShowTrash(false)} onRestored={reloadList} />}
    </div>
  );
}

/** 从当前草稿构造列表项所需的元数据（用于删除确认文案）。 */
function draftMetaFallback(draft: Note): NoteMeta {
  return {
    id: draft.id,
    title: draft.title,
    tags: draft.tags,
    pinned: draft.pinned,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    preview: draft.content.slice(0, 80),
    wordCount: 0,
  };
}
