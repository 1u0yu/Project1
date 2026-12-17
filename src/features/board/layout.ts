//! 脑图画布的纯计算逻辑（无 DOM 依赖，可单测）：默认坐标、树形重排、
//! 折叠可见性、成环检测、视口裁剪与连线路径。

import type { Board, BoardEdge, BoardNode } from "./types";

/** 卡片尺寸（世界坐标，单位 px） */
export const CARD_W = 236;
export const CARD_H = 132;
/** LOD 降级阈值：缩放小于该值时隐藏正文，仅显示标题与色条 */
export const LOD_ZOOM = 0.6;

const H_GAP = 26;
const V_GAP = 64;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** 与 Rust `board::default_position` 相同的 FNV-1a 哈希 → 5 列 × 4 行网格。 */
export function defaultBoardPosition(noteId: string): Point {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < noteId.length; i++) {
    hash ^= noteId.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const col = hash % 5;
  const row = Math.floor(hash / 5) % 4;
  return { x: 80 + col * 280, y: 80 + row * 200 };
}

/** 节点的子节点列表（保持稳定顺序：按 x 再按 id）。 */
export function childrenOf(board: Board, id: string | null): string[] {
  const result: string[] = [];
  for (const [nodeId, node] of Object.entries(board.nodes)) {
    if (node.parentId === id) result.push(nodeId);
  }
  result.sort((a, b) => {
    const ax = board.nodes[a].x;
    const bx = board.nodes[b].x;
    return ax !== bx ? ax - bx : a < b ? -1 : a > b ? 1 : 0;
  });
  return result;
}

/** 收集某节点的全部后代 id（不含自身）。 */
export function descendants(board: Board, id: string): string[] {
  const out: string[] = [];
  const stack = childrenOf(board, id);
  while (stack.length > 0) {
    const current = stack.pop() as string;
    out.push(current);
    for (const child of childrenOf(board, current)) stack.push(child);
  }
  return out;
}

/** 把 child 挂到 newParent 下是否成环（newParent 是自己或自己的后代）。 */
export function wouldCreateCycle(board: Board, child: string, newParent: string): boolean {
  if (child === newParent) return true;
  let cursor: string | null = newParent;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor === child) return true;
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = board.nodes[cursor]?.parentId ?? null;
  }
  return false;
}

/**
 * 可见节点集合：自身存在，且从根到它的路径上没有任何祖先处于折叠态。
 */
export function computeVisibleIds(board: Board): Set<string> {
  const visible = new Set<string>();
  for (const id of Object.keys(board.nodes)) {
    let cursor: string | null = id;
    let ok = true;
    const seen = new Set<string>();
    while (cursor) {
      if (seen.has(cursor)) {
        ok = false;
        break;
      }
      seen.add(cursor);
      if (!board.nodes[cursor]) {
        ok = false;
        break;
      }
      if (cursor !== id) {
        const ancestor = board.nodes[cursor];
        if (ancestor.collapsed) {
          ok = false;
          break;
        }
      }
      cursor = board.nodes[cursor].parentId;
    }
    if (ok) visible.add(id);
  }
  return visible;
}

/** 树形 tidy 布局的通用实现：根卡片的目标左上角由 anchorFor 决定。 */
function tidyWithAnchors(board: Board, anchorFor: (root: string, width: number) => Point, anchorOnly: Set<string> | null): Record<string, Point> {
  const positions: Record<string, Point> = {};
  const measured = new Map<string, number>();

  const measure = (id: string): number => {
    const cached = measured.get(id);
    if (cached !== undefined) return cached;
    const node = board.nodes[id];
    if (!node) return 0;
    const kids = node.collapsed ? [] : childrenOf(board, id);
    let width = CARD_W;
    if (kids.length > 0) {
      let total = 0;
      for (const kid of kids) total += measure(kid);
      total += H_GAP * (kids.length - 1);
      width = Math.max(CARD_W, total);
    }
    measured.set(id, width);
    return width;
  };

  const place = (id: string, left: number, top: number) => {
    const node = board.nodes[id];
    if (!node) return;
    const width = measured.get(id) ?? CARD_W;
    positions[id] = { x: left + (width - CARD_W) / 2, y: top };
    const kids = node.collapsed ? [] : childrenOf(board, id);
    if (kids.length === 0) return;
    let total = 0;
    for (const kid of kids) total += measured.get(kid) ?? CARD_W;
    total += H_GAP * (kids.length - 1);
    let kidLeft = left + (width - total) / 2;
    for (const kid of kids) {
      place(kid, kidLeft, top + CARD_H + V_GAP);
      kidLeft += (measured.get(kid) ?? CARD_W) + H_GAP;
    }
  };

  for (const root of rootsSorted(board)) {
    if (anchorOnly && !anchorOnly.has(root)) continue;
    const width = measure(root);
    const anchor = anchorFor(root, width);
    place(root, anchor.x - (width - CARD_W) / 2, anchor.y);
  }
  return positions;
}

/** 根节点列表（parentId 为空或指向不存在节点），按 x 再按 id 排序。 */
export function rootsSorted(board: Board): string[] {
  const roots: string[] = [];
  for (const [id, node] of Object.entries(board.nodes)) {
    if (!node.parentId || !board.nodes[node.parentId] || node.parentId === id) roots.push(id);
  }
  roots.sort((a, b) => {
    const ax = board.nodes[a].x;
    const bx = board.nodes[b].x;
    return ax !== bx ? ax - bx : a < b ? -1 : a > b ? 1 : 0;
  });
  return roots;
}

/**
 * 自顶向下的树形重排（tidy 布局）：每个子树占一段水平区间，
 * 叶子按顺序排开，父节点居中于子节点之上。返回需要移动的节点目标坐标。
 *
 * 传入的 `roots` 保持各自当前的 (x, y) 作为锚点，其后代围绕根居中展开。
 */
export function layoutTrees(board: Board, roots: string[]): Record<string, Point> {
  return tidyWithAnchors(board, (root) => {
    const node = board.nodes[root];
    return { x: node.x, y: node.y };
  }, new Set(roots));
}

/** 全图整理：所有根从左上角开始按行排开，每棵树各自紧凑展开。 */
export function layoutForest(board: Board): Record<string, Point> {
  let cursor = 80;
  return tidyWithAnchors(board, (_root, width) => {
    const point = { x: cursor, y: 80 };
    cursor += width + H_GAP * 3;
    return point;
  }, null);
}

/** 找到某节点所属的根（沿 parentId 向上）。 */
export function rootOf(board: Board, id: string): string {
  let cursor = id;
  const seen = new Set<string>();
  while (true) {
    const parent = board.nodes[cursor]?.parentId;
    if (!parent || seen.has(parent) || !board.nodes[parent]) return cursor;
    seen.add(cursor);
    cursor = parent;
  }
}

/** 可见画布的世界坐标矩形（视口中心 + 缩放）。 */
export function viewportWorldRect(viewport: { x: number; y: number; zoom: number }, viewW: number, viewH: number): Rect {
  return {
    x: -viewport.x / viewport.zoom,
    y: -viewport.y / viewport.zoom,
    w: viewW / viewport.zoom,
    h: viewH / viewport.zoom,
  };
}

/** 视口裁剪：只返回与可见世界矩形相交（留出边距）的节点。 */
export function cullNodes(board: Board, visibleIds: Set<string>, viewport: { x: number; y: number; zoom: number }, viewW: number, viewH: number, margin = 120): string[] {
  const rect = viewportWorldRect(viewport, viewW, viewH);
  const left = rect.x - margin;
  const top = rect.y - margin;
  const right = rect.x + rect.w + margin;
  const bottom = rect.y + rect.h + margin;
  const result: string[] = [];
  for (const id of visibleIds) {
    const node = board.nodes[id];
    if (!node) continue;
    if (node.x + CARD_W >= left && node.x <= right && node.y + CARD_H >= top && node.y <= bottom) {
      result.push(id);
    }
  }
  return result;
}

/** 命中测试：世界坐标点落在哪张卡片上（后绘制的优先，即数组末尾优先）。 */
export function hitTestCard(board: Board, ids: string[], wx: number, wy: number): string | null {
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i];
    const node = board.nodes[id];
    if (!node) continue;
    if (wx >= node.x && wx <= node.x + CARD_W && wy >= node.y && wy <= node.y + CARD_H) return id;
  }
  return null;
}

/** 卡片在某个点下的命中矩形（用于拖拽吸附测试），item 为世界坐标的卡片左上角。 */
export function cardRectAt(point: Point): Rect {
  return { x: point.x, y: point.y, w: CARD_W, h: CARD_H };
}

/** 两张卡片中心距小于阈值即判定为「拖到另一张卡片上」。 */
export function isOverlap(a: Point, b: Point): boolean {
  const acx = a.x + CARD_W / 2;
  const acy = a.y + CARD_H / 2;
  const bcx = b.x + CARD_W / 2;
  const bcy = b.y + CARD_H / 2;
  return Math.abs(acx - bcx) < CARD_W * 0.62 && Math.abs(acy - bcy) < CARD_H * 0.62;
}

/** 树边：父底中 → 子顶中的三次贝塞尔路径。 */
export function treeEdgePath(parent: Point, child: Point): string {
  const x1 = parent.x + CARD_W / 2;
  const y1 = parent.y + CARD_H;
  const x2 = child.x + CARD_W / 2;
  const y2 = child.y;
  const dy = Math.max(24, Math.abs(y2 - y1) * 0.5);
  return `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
}

/** 自由连线：从两张卡片相邻侧边中点引出的水平三次贝塞尔路径。 */
export function freeEdgePath(from: Point, to: Point): string {
  const fcx = from.x + CARD_W / 2;
  const fcy = from.y + CARD_H / 2;
  const tcx = to.x + CARD_W / 2;
  const tcy = to.y + CARD_H / 2;
  const toRight = tcx >= fcx;
  const x1 = toRight ? from.x + CARD_W : from.x;
  const y1 = fcy;
  const x2 = toRight ? to.x : to.x + CARD_W;
  const y2 = tcy;
  const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + (toRight ? dx : -dx)} ${y1}, ${x2 - (toRight ? dx : -dx)} ${y2}, ${x2} ${y2}`;
}

/** 计算所有可见连线的路径：树边 + 自由边（任一端不可见或折叠隐藏则跳过）。 */
export interface RenderedEdge {
  id: string;
  kind: "tree" | "free";
  from: string;
  to: string;
  d: string;
}

export function buildEdgeList(board: Board, visibleIds: Set<string>, nodePoints: Record<string, Point>): RenderedEdge[] {
  const edges: RenderedEdge[] = [];
  for (const id of visibleIds) {
    const node = board.nodes[id];
    if (!node || !node.parentId) continue;
    if (!visibleIds.has(node.parentId)) continue;
    const parentPoint = nodePoints[node.parentId];
    const childPoint = nodePoints[id];
    if (!parentPoint || !childPoint) continue;
    edges.push({ id: `tree:${node.parentId}->${id}`, kind: "tree", from: node.parentId, to: id, d: treeEdgePath(parentPoint, childPoint) });
  }
  for (const edge of board.edges) {
    if (!visibleIds.has(edge.from) || !visibleIds.has(edge.to)) continue;
    const fromPoint = nodePoints[edge.from];
    const toPoint = nodePoints[edge.to];
    if (!fromPoint || !toPoint) continue;
    edges.push({ id: edge.id, kind: "free", from: edge.from, to: edge.to, d: freeEdgePath(fromPoint, toPoint) });
  }
  return edges;
}

/** 拿到一个节点的所有自由连线（拖动时只重绘这些）。 */
export function edgesTouching(edges: BoardEdge[], id: string): BoardEdge[] {
  return edges.filter((edge) => edge.from === id || edge.to === id);
}

/** 把节点 point（左上角世界坐标）平移到视口中心后的 viewport x/y。 */
export function viewportCentering(zoom: number, viewW: number, viewH: number, point: Point): { x: number; y: number } {
  return {
    x: viewW / 2 - (point.x + CARD_W / 2) * zoom,
    y: viewH / 2 - (point.y + CARD_H / 2) * zoom,
  };
}

/** 构造单个节点对象（新便签加入脑图时使用）。 */
export function makeNode(point: Point, parentId: string | null = null): BoardNode {
  return { x: point.x, y: point.y, parentId, collapsed: false, pinned: false };
}

/** 卡片顶部色条配色（按 noteId 哈希稳定选取，明暗主题通用） */
const CARD_COLORS = ["#7c9a6d", "#c98b5a", "#6e8fb5", "#b07aa8", "#c2a04a", "#5fa39a"];

export function cardColor(noteId: string): string {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < noteId.length; i++) {
    hash ^= noteId.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return CARD_COLORS[hash % CARD_COLORS.length];
}

/**
 * 把 board 与便签列表对齐：为没有节点的便签补默认坐标节点，丢弃已删除便签的节点，
 * 并清理悬空父子引用、连线和迷你树根。返回新 board 与是否发生变化。
 */
export function syncBoardWithNotes(board: Board, noteIds: string[]): { board: Board; changed: boolean } {
  const valid = new Set(noteIds);
  const nodes: Record<string, BoardNode> = {};
  let changed = false;
  for (const id of noteIds) {
    const existing = board.nodes[id];
    if (existing) {
      nodes[id] = existing;
    } else {
      nodes[id] = makeNode(defaultBoardPosition(id));
      changed = true;
    }
  }
  for (const id of Object.keys(board.nodes)) {
    if (!valid.has(id)) changed = true;
  }
  for (const id of Object.keys(nodes)) {
    const node = nodes[id];
    if (node.parentId && (!nodes[node.parentId] || node.parentId === id)) {
      nodes[id] = { ...node, parentId: null };
      changed = true;
    }
  }
  const edges = board.edges.filter((edge) => nodes[edge.from] && nodes[edge.to] && edge.from !== edge.to);
  if (edges.length !== board.edges.length) changed = true;
  let rootId = board.treeTile.rootId;
  if (rootId && !nodes[rootId]) {
    rootId = null;
    changed = true;
  }
  if (!changed) return { board, changed: false };
  return {
    board: { ...board, nodes, edges, treeTile: { ...board.treeTile, rootId } },
    changed: true,
  };
}

/** 把一批布局坐标应用到 board 的节点上（返回新 board，不修改入参）。 */
export function applyPositions(board: Board, positions: Record<string, Point>): Board {
  const nodes: Record<string, BoardNode> = {};
  for (const [id, node] of Object.entries(board.nodes)) {
    const point = positions[id];
    nodes[id] = point ? { ...node, x: point.x, y: point.y } : node;
  }
  return { ...board, nodes };
}
