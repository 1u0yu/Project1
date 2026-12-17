import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { NoteMeta } from "../../types";
import type { Board } from "./types";

/** 读取脑图拓扑索引（后端内存中的最新副本）。 */
export function boardGet(): Promise<Board> {
  return invoke("board_get");
}

/** 保存脑图拓扑索引；后端会先 sanitize，返回清理后的 board。 */
export function boardSave(board: Board, source?: string): Promise<Board> {
  return invoke("board_save", { board, source });
}

/** 对齐 board 与便签现状（清理悬空引用）。 */
export function boardSanitize(): Promise<Board> {
  return invoke("board_sanitize");
}

/** 合并便签：把 sourceId 的内容并入 targetId，并整理脑图节点。 */
export function mergeNotes(sourceId: string, targetId: string, source?: string): Promise<NoteMeta> {
  return invoke("notes_merge", { sourceId, targetId, source });
}

/** 在桌面钉出（或复用）以 rootId 为根的迷你树磁贴窗口。 */
export function openTreeTile(rootId: string): Promise<void> {
  return invoke("open_tree_tile", { rootId });
}

/** 关闭桌面迷你树磁贴。 */
export function closeTreeTile(): Promise<void> {
  return invoke("close_tree_tile");
}

/** 迷你树磁贴内折叠/展开单个节点（只改该节点并写盘）。 */
export function boardSetCollapsed(noteId: string, collapsed: boolean, source?: string): Promise<void> {
  return invoke("board_set_collapsed", { noteId, collapsed, source });
}

/** 迷你树磁贴内双击节点：显示主窗口并切换到脑图聚焦该便签。 */
export function focusNoteInBoard(noteId: string): Promise<void> {
  return invoke("focus_note_in_board", { noteId });
}

/** 订阅后端广播的 board-changed 事件，返回取消函数。 */
export async function subscribeBoardChanged(handler: (source: string) => void): Promise<() => void> {
  return listen<string>("board-changed", (event) => handler(event.payload ?? ""));
}
