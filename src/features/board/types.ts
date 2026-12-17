/** 与 Rust 端 `board.rs` 一一对应的脑图拓扑索引类型（board.json）。 */

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface BoardNode {
  /** 节点左上角的世界坐标 */
  x: number;
  y: number;
  /** 父节点 noteId；null 表示根节点 */
  parentId: string | null;
  /** 折叠后其后代在画布与迷你树中隐藏 */
  collapsed: boolean;
  /** 是否以单便签磁贴形式钉在桌面（由桌面磁贴同步） */
  pinned: boolean;
}

export interface BoardEdge {
  id: string;
  from: string;
  to: string;
}

export interface TreeTile {
  rootId: string | null;
}

export interface Board {
  version: number;
  viewport: Viewport;
  nodes: Record<string, BoardNode>;
  edges: BoardEdge[];
  treeTile: TreeTile;
}

export function createEmptyBoard(): Board {
  return {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: {},
    edges: [],
    treeTile: { rootId: null },
  };
}
