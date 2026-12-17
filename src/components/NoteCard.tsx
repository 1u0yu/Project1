import { memo } from "react";
import type { NoteMeta } from "../types";
import { displayTitle, formatRelativeTime } from "../features/notes/noteUtils";
import { IconPinned } from "./Icons";

interface NoteCardProps {
  note: NoteMeta;
  active: boolean;
  /** 正在被拖出窗口（准备生成桌面磁贴） */
  draggingOut?: boolean;
  onSelect: (id: string) => void;
  /** 按住卡片拖出应用窗口 → 松手在桌面生成磁贴 */
  onDragOutStart?: (event: React.PointerEvent<HTMLDivElement>, id: string) => void;
  onContextMenu?: (event: React.MouseEvent<HTMLDivElement>, id: string) => void;
}

export const NoteCard = memo(function NoteCard({ note, active, draggingOut, onSelect, onDragOutStart, onContextMenu }: NoteCardProps) {
  return (
    <div
      className={`note-card${active ? " active" : ""}${draggingOut ? " dragging-out" : ""}`}
      role="button"
      tabIndex={0}
      title="按住拖出窗口可变成桌面磁贴"
      onPointerDown={(event) => onDragOutStart?.(event, note.id)}
      onContextMenu={(event) => {
        if (!onContextMenu) return;
        event.preventDefault();
        onContextMenu(event, note.id);
      }}
      onClick={() => onSelect(note.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(note.id);
        }
      }}
    >
      <div className="note-card-title-row">
        {note.pinned && (
          <span className="pin-mark" title="已置顶">
            <IconPinned size={13} />
          </span>
        )}
        <span className="note-card-title">{displayTitle(note)}</span>
      </div>
      <div className="note-card-preview">{note.preview || "（空白便签）"}</div>
      <div className="note-card-meta">
        <div className="note-card-tags">
          {note.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="mini-tag">
              {tag}
            </span>
          ))}
        </div>
        <span className="note-card-time">{formatRelativeTime(note.updatedAt)}</span>
      </div>
    </div>
  );
});
