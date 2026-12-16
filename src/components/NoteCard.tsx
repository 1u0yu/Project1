import { memo } from "react";
import type { NoteMeta } from "../types";
import { displayTitle, formatRelativeTime } from "../features/notes/noteUtils";
import { IconPinned } from "./Icons";

interface NoteCardProps {
  note: NoteMeta;
  active: boolean;
  onSelect: (id: string) => void;
}

export const NoteCard = memo(function NoteCard({ note, active, onSelect }: NoteCardProps) {
  return (
    <div
      className={`note-card${active ? " active" : ""}`}
      role="button"
      tabIndex={0}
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
