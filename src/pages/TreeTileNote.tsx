import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { IconChevron, IconClose, IconPinned } from "../components/Icons";
import { boardSetCollapsed, focusNoteInBoard, subscribeBoardChanged, treeTileGet } from "../features/board/api";
import { cardColor, childrenOf, computeVisibleIds, descendants } from "../features/board/layout";
import type { Board } from "../features/board/types";
import { errorMessage, listNotes } from "../features/notes/api";
import { displayTitle } from "../features/notes/noteUtils";
import type { NoteMeta } from "../types";
import "../features/board/board.css";

const TILE_SOURCE = "tree-tile";

interface TreeNodeRow {
  id: string;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
  isLast: boolean;
  ancestorLines: boolean[];
}

/** 只为可见节点生成扁平行列表（折叠节点的后代不展开）。 */
function flattenVisible(board: Board, visible: Set<string>, rootId: string): TreeNodeRow[] {
  const rows: TreeNodeRow[] = [];
  const walk = (id: string, depth: number, ancestorLines: boolean[], isLast: boolean) => {
    if (!visible.has(id)) return;
    const node = board.nodes[id];
    if (!node) return;
    const kids = node.collapsed ? [] : childrenOf(board, id).filter((kid) => visible.has(kid));
    rows.push({
      id,
      depth,
      hasChildren: childrenOf(board, id).length > 0,
      collapsed: node.collapsed,
      isLast,
      ancestorLines,
    });
    kids.forEach((kid, index) => {
      walk(kid, depth + 1, [...ancestorLines, !isLast], index === kids.length - 1);
    });
  };
  walk(rootId, 0, [], true);
  return rows;
}

const TreeRow = memo(function TreeRow(props: {
  row: TreeNodeRow;
  title: string;
  color: string;
  pinned: boolean;
  onToggle: (id: string, collapsed: boolean) => void;
  onFocus: (id: string) => void;
}) {
  const { row, title, color, pinned } = props;
  const collapsed = row.collapsed;
  return (
    <div
      className={`tree-row${row.depth === 0 ? " root" : ""}`}
      data-node-id={row.id}
      onDoubleClick={() => props.onFocus(row.id)}
    >
      {row.depth > 0 && (
        <div className="tree-indent" aria-hidden="true">
          {row.ancestorLines.map((line, index) => (
            <span key={index} className={line ? "tree-guide line" : "tree-guide"} />
          ))}
          <span className={row.isLast ? "tree-guide elbow" : "tree-guide elbow with-line"} />
        </div>
      )}
      <button
        className={`tree-toggle${row.hasChildren ? "" : " leaf"}${collapsed ? " collapsed" : ""}`}
        title={row.hasChildren ? (collapsed ? "展开分支" : "折叠分支") : undefined}
        disabled={!row.hasChildren}
        onClick={(event) => {
          event.stopPropagation();
          if (row.hasChildren) props.onToggle(row.id, !collapsed);
        }}
      >
        {row.hasChildren ? <IconChevron size={11} /> : <span className="tree-dot" style={{ background: color }} />}
      </button>
      <span className="tree-bar" style={{ background: color }} />
      <span className="tree-title" title={title}>
        {title}
      </span>
      {pinned && (
        <span className="tree-pin" title="已钉为桌面磁贴">
          <IconPinned size={11} />
        </span>
      )}
    </div>
  );
});

/**
 * 桌面迷你树磁贴：全应用唯一一个（window label `tile-tree`），
 * 以可折叠的树形列表展示 board 中某个分支；折叠状态直接写回 board，
 * 与主窗口脑图画布双向同步。双击节点 → 在主窗口脑图中聚焦该便签。
 */
// dataDir 由 App 统一传入（保持与 TileNote 一致的主题/资源上下文），迷你树本身只用便签元数据。
export function TreeTileNote(_props: { dataDir?: string }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [notes, setNotes] = useState<Record<string, NoteMeta>>({});
  const [rootId, setRootId] = useState<string | null>(null);
  const [missingRoot, setMissingRoot] = useState(false);
  const boardRef = useRef<Board | null>(null);
  boardRef.current = board;

  const load = useCallback(async () => {
    try {
      // 迷你树可能属于任意分组：后端直接返回「当前钉选了根节点的那个分组的脑图」
      const [state, list] = await Promise.all([treeTileGet(), listNotes()]);
      const map: Record<string, NoteMeta> = {};
      for (const meta of list) map[meta.id] = meta;
      setNotes(map);
      if (!state) {
        setBoard(null);
        setRootId(null);
        setMissingRoot(true);
        return;
      }
      setBoard(state.board);
      const nextRoot = state.board.treeTile.rootId;
      setRootId(nextRoot);
      setMissingRoot(!nextRoot || !state.board.nodes[nextRoot]);
    } catch (err) {
      void errorMessage(err);
    }
  }, []);

  useEffect(() => {
    void load();
    let unlistenBoard: (() => void) | undefined;
    let unlistenRoot: (() => void) | undefined;
    let unlistenNotes: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const offBoard = await subscribeBoardChanged((source) => {
          if (source === TILE_SOURCE) return;
          void load();
        });
        const offRoot = await listen("tree-tile-root-changed", () => void load());
        const offNotes = await listen("notes-changed", () => void load());
        if (cancelled) {
          offBoard();
          offRoot();
          offNotes();
        } else {
          unlistenBoard = offBoard;
          unlistenRoot = offRoot;
          unlistenNotes = offNotes;
        }
      } catch {
        // 忽略（非 Tauri 环境）
      }
    })();
    return () => {
      cancelled = true;
      unlistenBoard?.();
      unlistenRoot?.();
      unlistenNotes?.();
    };
  }, [load]);

  const toggleCollapse = useCallback((noteId: string, collapsed: boolean) => {
    const current = boardRef.current;
    if (!current || !current.nodes[noteId]) return;
    // 本地先行更新保证手感即时，随后写回后端（只改这一个节点的折叠态）
    const next: Board = {
      ...current,
      nodes: { ...current.nodes, [noteId]: { ...current.nodes[noteId], collapsed } },
    };
    boardRef.current = next;
    setBoard(next);
    void boardSetCollapsed(noteId, collapsed, TILE_SOURCE).catch((err) => {
      void errorMessage(err);
    });
  }, []);

  const focusNote = useCallback((noteId: string) => {
    void focusNoteInBoard(noteId).catch((err) => void errorMessage(err));
  }, []);

  const rows = useMemo(() => {
    if (!board || !rootId || !board.nodes[rootId]) return [];
    const visible = computeVisibleIds(board);
    return flattenVisible(board, visible, rootId);
  }, [board, rootId]);

  const totalBranch = useMemo(() => {
    if (!board || !rootId) return 0;
    return 1 + descendants(board, rootId).length;
  }, [board, rootId]);

  const rootNote = rootId ? notes[rootId] : undefined;
  const rootTitle = rootNote ? displayTitle(rootNote) : "分支磁贴";

  return (
    <div className="tile-shell tree-tile-shell">
      <div
        className="tile-header"
        onMouseDown={(event) => {
          if ((event.target as HTMLElement).closest("button")) return;
          void getCurrentWindow().startDragging().catch(() => {});
        }}
      >
        <IconPinned size={13} className="pin-mark" />
        <span className="tile-title">{rootTitle}</span>
        <span className="tree-count">{totalBranch} 项</span>
        <button
          className="icon-btn"
          style={{ width: 24, height: 24 }}
          title="关闭迷你树磁贴"
          onClick={() => void getCurrentWindow().close().catch(() => {})}
        >
          <IconClose size={13} />
        </button>
      </div>
      <div className="tree-tile-body">
        {missingRoot ? (
          <div className="tile-empty">暂未钉选分支（在脑图中右键卡片 → 钉为迷你树磁贴）</div>
        ) : rows.length === 0 ? (
          <div className="tile-empty">载入中…</div>
        ) : (
          rows.map((row) => {
            const meta = notes[row.id];
            return (
              <TreeRow
                key={row.id}
                row={row}
                title={meta ? displayTitle(meta) : "…"}
                color={cardColor(row.id)}
                pinned={board?.nodes[row.id]?.pinned ?? false}
                onToggle={toggleCollapse}
                onFocus={focusNote}
              />
            );
          })
        )}
      </div>
      <div className="tree-tile-foot">单击 ▸ 折叠 · 双击标题在主窗口脑图中定位</div>
    </div>
  );
}
