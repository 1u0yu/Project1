import { memo } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import type { NoteMeta } from "../../types";
import { displayTitle } from "../notes/noteUtils";
import { IconBranch, IconPinned } from "../../components/Icons";
import { CARD_H, CARD_W, cardColor } from "./layout";
import type { BoardNode } from "./types";

export interface BoardCardProps {
  note: NoteMeta;
  node: BoardNode;
  color: string;
  selected: boolean;
  editing: boolean;
  /** 缩放 < 60% 时隐藏正文与标签 */
  lod: boolean;
  hasChildren: boolean;
  /** 被拖到它上面（将吸附为子节点/合并目标） */
  dropTarget: boolean;
  /** 正在被拖动：用 data-dragging 配合 class 提升合成层 */
  dragging: boolean;
  /** 正在从它拉自由连线 */
  linking: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, noteId: string) => void;
  onDoubleClick: (noteId: string) => void;
  onToggleCollapse: (noteId: string) => void;
  onOpenMenu: (noteId: string, x: number, y: number) => void;
  onLinkHandleDown: (event: ReactPointerEvent<HTMLDivElement>, noteId: string) => void;
}

/**
 * 画布上的静态卡片：纯展示，不挂载任何编辑器。
 * 用 transform: translate3d 定位以走合成层，不改 top/left 触发布局。
 */
export const BoardCard = memo(function BoardCard(props: BoardCardProps) {
  const { note, node, selected, editing, lod, hasChildren, dropTarget, dragging, linking } = props;
  const title = displayTitle(note);
  const style: CSSProperties = {
    width: CARD_W,
    height: CARD_H,
    transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
  };
  const className = [
    "board-card",
    selected ? "selected" : "",
    editing ? "editing" : "",
    dropTarget ? "drop-target" : "",
    dragging ? "dragging" : "",
    node.collapsed ? "collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={className}
      style={style}
      data-note-id={note.id}
      onPointerDown={(event) => props.onPointerDown(event, note.id)}
      onDoubleClick={(event) => {
        event.stopPropagation();
        props.onDoubleClick(note.id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        props.onOpenMenu(note.id, event.clientX, event.clientY);
      }}
    >
      <div className="board-card-bar" style={{ background: cardColor(note.id) }} />
      <div className="board-card-head">
        <span className="board-card-title" title={title}>
          {title}
        </span>
        {node.pinned && (
          <span className="board-card-pin" title="已钉在桌面">
            <IconPinned size={12} />
          </span>
        )}
        <button
          className="board-card-menu-btn"
          title="卡片操作"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
            props.onOpenMenu(note.id, rect.right - 150, rect.bottom + 4);
          }}
        >
          ···
        </button>
      </div>
      {!lod && (
        <>
          <div className="board-card-body">{note.preview || "（空白便签）"}</div>
          <div className="board-card-foot">
            {note.tags.slice(0, 2).map((tag) => (
              <span key={tag} className="board-card-tag">
                {tag}
              </span>
            ))}
          </div>
        </>
      )}
      {hasChildren && (
        <button
          className="board-card-collapse"
          title={node.collapsed ? "展开子节点" : "折叠子节点"}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            props.onToggleCollapse(note.id);
          }}
        >
          <IconBranch size={12} />
          <span>{node.collapsed ? "＋" : "－"}</span>
        </button>
      )}
      <div
        className={`board-card-link-handle${linking ? " active" : ""}`}
        title="拖出自由连线到另一张卡片"
        onPointerDown={(event) => {
          event.stopPropagation();
          props.onLinkHandleDown(event, note.id);
        }}
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </div>
    </div>
  );
});
