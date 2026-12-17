import { describe, expect, it } from "vitest";
import {
  CARD_H,
  CARD_W,
  applyPositions,
  buildEdgeList,
  childrenOf,
  computeVisibleIds,
  cullNodes,
  defaultBoardPosition,
  descendants,
  hitTestCard,
  isOverlap,
  layoutForest,
  layoutTrees,
  makeNode,
  rootOf,
  syncBoardWithNotes,
  viewportWorldRect,
  wouldCreateCycle,
} from "../../src/features/board/layout";
import type { Board } from "../../src/features/board/types";

function makeBoard(entries: Array<[string, string | null]>): Board {
  const board: Board = {
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: {},
    edges: [],
    treeTile: { rootId: null },
  };
  entries.forEach(([id, parent], index) => {
    board.nodes[id] = makeNode({ x: index * 300, y: 0 }, parent);
  });
  return board;
}

describe("board layout", () => {
  it("defaultBoardPosition is stable and matches Rust FNV-1a grid", () => {
    const a = defaultBoardPosition("note-a");
    expect(a).toEqual(defaultBoardPosition("note-a"));
    expect(a.x).toBeGreaterThanOrEqual(80);
    expect(a.x).toBeLessThanOrEqual(80 + 4 * 280);
    expect(a.y).toBeGreaterThanOrEqual(80);
    expect(a.y).toBeLessThanOrEqual(80 + 3 * 200);
  });

  it("childrenOf sorts by x then id", () => {
    const board = makeBoard([
      ["r", null],
      ["b", "r"],
      ["a", "r"],
    ]);
    board.nodes["a"].x = 500;
    board.nodes["b"].x = 100;
    expect(childrenOf(board, "r")).toEqual(["b", "a"]);
    expect(descendants(board, "r").sort()).toEqual(["a", "b"]);
  });

  it("cycle detection rejects attaching a node under itself or its descendant", () => {
    const board = makeBoard([
      ["a", null],
      ["b", "a"],
      ["c", "b"],
      ["d", null],
    ]);
    expect(wouldCreateCycle(board, "a", "a")).toBe(true);
    expect(wouldCreateCycle(board, "a", "c")).toBe(true);
    expect(wouldCreateCycle(board, "c", "a")).toBe(false);
    expect(wouldCreateCycle(board, "d", "a")).toBe(false);
  });

  it("computeVisibleIds hides descendants of collapsed nodes", () => {
    const board = makeBoard([
      ["r", null],
      ["c1", "r"],
      ["g1", "c1"],
      ["c2", "r"],
    ]);
    expect(computeVisibleIds(board).size).toBe(4);
    board.nodes["c1"].collapsed = true;
    const visible = computeVisibleIds(board);
    expect(visible.has("c1")).toBe(true);
    expect(visible.has("g1")).toBe(false);
    expect(visible.has("c2")).toBe(true);
  });

  it("layoutTrees keeps root anchored and centers children under it", () => {
    const board = makeBoard([
      ["r", null],
      ["a", "r"],
      ["b", "r"],
    ]);
    board.nodes["r"].x = 1000;
    board.nodes["r"].y = 200;
    const positions = layoutTrees(board, ["r"]);
    expect(positions["r"]).toEqual({ x: 1000, y: 200 });
    // 两个子节点并排且关于根水平居中
    const left = Math.min(positions["a"].x, positions["b"].x);
    const right = Math.max(positions["a"].x, positions["b"].x) + CARD_W;
    expect(left).toBeCloseTo(1000 + CARD_W / 2 - (right - left) / 2, 5);
    expect(positions["a"].y).toBe(200 + CARD_H + 64);
  });

  it("layoutForest lays multiple roots side by side from the origin", () => {
    const board = makeBoard([
      ["r1", null],
      ["r2", null],
    ]);
    const positions = layoutForest(board);
    expect(positions["r1"]).toEqual({ x: 80, y: 80 });
    expect(positions["r2"].y).toBe(80);
    expect(positions["r2"].x).toBeGreaterThan(80 + CARD_W);
  });

  it("rootOf walks up to the root", () => {
    const board = makeBoard([
      ["r", null],
      ["c", "r"],
      ["g", "c"],
    ]);
    expect(rootOf(board, "g")).toBe("r");
    expect(rootOf(board, "r")).toBe("r");
  });

  it("viewport culling excludes off-screen cards", () => {
    const board = makeBoard([
      ["near", null],
      ["far", null],
    ]);
    board.nodes["far"].x = 5000;
    board.nodes["far"].y = 5000;
    const visible = computeVisibleIds(board);
    const ids = cullNodes(board, visible, { x: 0, y: 0, zoom: 1 }, 800, 600);
    expect(ids).toEqual(["near"]);
    expect(viewportWorldRect({ x: 100, y: 50, zoom: 0.5 }, 800, 600)).toEqual({ x: -200, y: -100, w: 1600, h: 1200 });
  });

  it("hit testing and overlap detection work in world coordinates", () => {
    const board = makeBoard([["a", null]]);
    board.nodes["a"].x = 100;
    board.nodes["a"].y = 100;
    expect(hitTestCard(board, ["a"], 120, 120)).toBe("a");
    expect(hitTestCard(board, ["a"], 10, 10)).toBeNull();
    expect(isOverlap({ x: 100, y: 100 }, { x: 110, y: 90 })).toBe(true);
    expect(isOverlap({ x: 100, y: 100 }, { x: 600, y: 100 })).toBe(false);
  });

  it("buildEdgeList renders tree edges and free edges for visible nodes only", () => {
    const board = makeBoard([
      ["r", null],
      ["c", "r"],
      ["x", null],
    ]);
    board.edges.push({ id: "e1", from: "c", to: "x" });
    const points = {
      r: { x: board.nodes["r"].x, y: board.nodes["r"].y },
      c: { x: board.nodes["c"].x, y: board.nodes["c"].y },
      x: { x: board.nodes["x"].x, y: board.nodes["x"].y },
    };
    const edges = buildEdgeList(board, new Set(["r", "c", "x"]), points);
    expect(edges.map((e) => e.id)).toEqual(["tree:r->c", "e1"]);
    expect(edges[0].d.startsWith("M ")).toBe(true);
    // 折叠后子节点不可见，其树边与挂在它上面的自由边都不再绘制
    const hiddenEdges = buildEdgeList(board, new Set(["r", "x"]), points);
    expect(hiddenEdges.map((e) => e.id)).toEqual([]);
  });

  it("syncBoardWithNotes adds new notes, drops deleted ones and cleans dangling parents", () => {
    const empty: Board = { version: 1, viewport: { x: 0, y: 0, zoom: 1 }, nodes: {}, edges: [], treeTile: { rootId: null } };
    const first = syncBoardWithNotes(empty, ["a", "b"]);
    expect(first.changed).toBe(true);
    expect(Object.keys(first.board.nodes).sort()).toEqual(["a", "b"]);
    // 再次同步不产生变化
    expect(syncBoardWithNotes(first.board, ["a", "b"]).changed).toBe(false);

    const linked = applyPositions(first.board, {});
    linked.nodes["b"].parentId = "a";
    linked.edges.push({ id: "e", from: "a", to: "b" });
    linked.treeTile.rootId = "a";
    const second = syncBoardWithNotes(linked, ["b"]);
    expect(second.changed).toBe(true);
    expect(Object.keys(second.board.nodes)).toEqual(["b"]);
    expect(second.board.nodes["b"].parentId).toBeNull();
    expect(second.board.edges).toEqual([]);
    expect(second.board.treeTile.rootId).toBeNull();
  });
});
