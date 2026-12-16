import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { MarkdownPreviewLazy } from "../features/markdown/MarkdownPreviewLazy";
import { errorMessage, getNote } from "../features/notes/api";
import { displayTitle } from "../features/notes/noteUtils";
import { IconClose, IconPinned } from "../components/Icons";
import type { Note } from "../types";

/**
 * 磁贴/置顶小窗：显示单条便签的 Markdown 预览，无边框、置顶、置底不占任务栏。
 * 窗口 label 为 `tile-<noteId>`；便签内容变化时自动刷新。
 */
export function TileNote({ noteId, dataDir }: { noteId: string; dataDir?: string }) {
  const [note, setNote] = useState<Note | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const loaded = await getNote(noteId);
        if (!cancelled) {
          setNote(loaded);
          setMissing(false);
        }
      } catch (err) {
        if (!cancelled) {
          void errorMessage(err);
          setMissing(true);
        }
      }
    };
    void load();
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const off = await listen<{ id: string; kind: string }>("notes-changed", (event) => {
          if (event.payload.id !== noteId) return;
          if (event.payload.kind === "deleted") {
            setMissing(true);
            setNote(null);
            void getCurrentWindow().close().catch(() => {});
          } else {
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
    };
  }, [noteId]);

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
          className="icon-btn"
          style={{ width: 24, height: 24 }}
          title="关闭磁贴"
          onClick={() => void getCurrentWindow().close().catch(() => {})}
        >
          <IconClose size={13} />
        </button>
      </div>
      <div className="tile-body">
        {missing ? (
          <div className="tile-empty">便签已删除</div>
        ) : note ? (
          note.content.trim() ? (
            <MarkdownPreviewLazy content={note.content} dataDir={dataDir} />
          ) : (
            <div className="tile-empty">（空白便签）</div>
          )
        ) : null}
      </div>
    </div>
  );
}
