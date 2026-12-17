import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import type { Point, RenderedEdge } from "./layout";
import { freeEdgePath, treeEdgePath } from "./layout";

export interface EdgeLayerHandle {
  /** 拖动中：只重绘与 nodeId 关联的边（不触发 React 重渲染） */
  moveNode: (nodeId: string, point: Point) => void;
  /** 取消拖动：用最后一次 props 坐标还原所有边 */
  reset: () => void;
}

interface EdgeLayerProps {
  edges: RenderedEdge[];
  /** 可见节点（或全部节点）的世界坐标，用于拖动时计算关联边的另一端 */
  points: Record<string, Point>;
  /** SVG viewBox = 当前可见世界矩形，路径直接使用世界坐标 */
  viewBox: { x: number; y: number; w: number; h: number };
  /** 双击自由连线：删除该连线 */
  onFreeEdgeDoubleClick?: (edgeId: string) => void;
}

interface AttachedEdge {
  el: SVGPathElement;
  kind: "tree" | "free";
  from: string;
  to: string;
}

/**
 * 单张 SVG 连线层：所有树边与自由连线共用一张 svg，viewBox 跟随视口，
 * 路径坐标为世界坐标（非缩放描边保持屏幕线宽恒定）。
 * 拖动时通过 ref 命令式只更新与拖动节点关联的少量 path。
 */
export const EdgeLayer = forwardRef<EdgeLayerHandle, EdgeLayerProps>(function EdgeLayer({ edges, points, viewBox, onFreeEdgeDoubleClick }, ref) {
  const positionsRef = useRef<Record<string, Point>>({});
  const attachedRef = useRef<Map<string, AttachedEdge[]>>(new Map());
  const pathElsRef = useRef<Map<string, SVGPathElement>>(new Map());

  // 每次 React 渲染同步坐标与关联索引（结构变化时）
  const edgeSignature = useMemo(() => edges.map((edge) => `${edge.id}|${edge.kind}|${edge.from}|${edge.to}`).join("\n"), [edges]);
  useEffect(() => {
    positionsRef.current = { ...points };
    const map = new Map<string, AttachedEdge[]>();
    for (const edge of edges) {
      const el = pathElsRef.current.get(edge.id);
      if (!el) continue;
      const push = (nodeId: string) => {
        const list = map.get(nodeId);
        if (list) list.push({ el, kind: edge.kind, from: edge.from, to: edge.to });
        else map.set(nodeId, [{ el, kind: edge.kind, from: edge.from, to: edge.to }]);
      };
      push(edge.from);
      push(edge.to);
    }
    attachedRef.current = map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edgeSignature, points]);

  useImperativeHandle(
    ref,
    () => ({
      moveNode(nodeId: string, point: Point) {
        positionsRef.current[nodeId] = point;
        const attached = attachedRef.current.get(nodeId);
        if (!attached) return;
        for (const item of attached) {
          const from = positionsRef.current[item.from];
          const to = positionsRef.current[item.to];
          if (!from || !to) continue;
          item.el.setAttribute("d", item.kind === "tree" ? treeEdgePath(from, to) : freeEdgePath(from, to));
        }
      },
      reset() {
        positionsRef.current = { ...points };
        for (const edge of edges) {
          const el = pathElsRef.current.get(edge.id);
          if (el) el.setAttribute("d", edge.d);
        }
      },
    }),
    [edges, points],
  );

  return (
    <svg
      className="board-edges"
      style={{ pointerEvents: "none" }}
      viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {edges.map((edge) => (
        <path
          style={edge.kind === "free" && onFreeEdgeDoubleClick ? { pointerEvents: "stroke", cursor: "pointer" } : undefined}
          key={edge.id}
          ref={(el) => {
            if (el) pathElsRef.current.set(edge.id, el);
            else pathElsRef.current.delete(edge.id);
          }}
          className={edge.kind === "tree" ? "board-edge tree" : "board-edge free"}
          d={edge.d}
          vectorEffect="non-scaling-stroke"
          onDoubleClick={
            edge.kind === "free" && onFreeEdgeDoubleClick
              ? (event) => {
                  event.stopPropagation();
                  onFreeEdgeDoubleClick(edge.id);
                }
              : undefined
          }
        />
      ))}
    </svg>
  );
});
