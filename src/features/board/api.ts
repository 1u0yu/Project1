import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { NoteMeta } from "../../types";
import type { Board } from "./types";

/** 分组作用域：空串表示未分组（board.json）；后端把空串统一视为 None。 */
export function groupKey(group: string | null | undefined): string {
  return group ?? "";
}

/** 读取脑图拓扑索引（group 为 null 表示未分组；后端内存中的最新副本）。 */
export function boardGet(group?: string | null): Promise<Board> {
  return invoke("board_get", { group: groupKey(group) });
}

/** 保存脑图拓扑索引；后端会先按该组便签 sanitize，返回清理后的 board。 */
export function boardSave(board: Board, source?: string, group?: string | null): Promise<Board> {
  return invoke("board_save", { board, group: groupKey(group), source });
}

/** 对齐 board 与便签现状（清理悬空引用）。 */
export function boardSanitize(group?: string | null): Promise<Board> {
  return invoke("board_sanitize", { group: groupKey(group) });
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

export interface TreeTileState {
  group: string | null;
  board: Board;
}

/** 迷你树磁贴当前展示的分组与脑图（没有钉选根时返回 null）。 */
export function treeTileGet(): Promise<TreeTileState | null> {
  return invoke("tree_tile_get");
}

/** 订阅后端广播的 board-changed 事件，返回取消函数。 */
export async function subscribeBoardChanged(handler: (source: string) => void): Promise<() => void> {
  return listen<string>("board-changed", (event) => handler(event.payload ?? ""));
}
