import { useCallback, useEffect, useRef, useState } from "react";
import type { Rect, Point } from "./layout";
import { CARD_H, CARD_W } from "./layout";
import type { Viewport } from "./types";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export interface ViewportApi {
  viewport: Viewport;
  viewportRef: React.MutableRefObject<Viewport>;
  /** 立即设置视口（渲染通过 rAF 合并） */
  set: (next: Viewport) => void;
  /** 以屏幕坐标 (px, py) 为锚点缩放 */
  zoomAt: (px: number, py: number, factor: number) => void;
  /** 按屏幕像素平移 */
  panBy: (dx: number, dy: number) => void;
  /** 把世界坐标 (wx, wy) 移到视口中心（不传 zoom 则保持当前缩放） */
  centerOn: (wx: number, wy: number, viewW: number, viewH: number, zoom?: number) => void;
  /** 适配全部节点到视口；bounds 为空时回到原点 100% */
  fitAll: (bounds: Rect | null, viewW: number, viewH: number) => void;
  /** 同步外部（后端）读到的视口，不触发持久化 */
  syncFrom: (vp: Viewport) => void;
}

/**
 * 画布视口：平移 / 缩放 / 适配。视口变化通过 rAF 合并为一次 React 渲染，
 * 停止变化 `persistDelay` 毫秒后持久化到 board.viewport。
 */
export function useViewport(initial: Viewport, onPersist: (vp: Viewport) => void, persistDelay = 500): ViewportApi {
  const [viewport, setViewportState] = useState<Viewport>(initial);
  const viewportRef = useRef<Viewport>(initial);
  const rafRef = useRef<number | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  const onPersistRef = useRef(onPersist);
  onPersistRef.current = onPersist;

  const flushRender = useCallback(() => {
    rafRef.current = null;
    setViewportState({ ...viewportRef.current });
  }, []);

  const schedulePersist = useCallback(() => {
    if (persistTimerRef.current !== null) window.clearTimeout(persistTimerRef.current);
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      onPersistRef.current({ ...viewportRef.current });
    }, persistDelay);
  }, [persistDelay]);

  const set = useCallback(
    (next: Viewport) => {
      const clamped: Viewport = { x: next.x, y: next.y, zoom: clampZoom(next.zoom) };
      viewportRef.current = clamped;
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushRender);
      schedulePersist();
    },
    [flushRender, schedulePersist],
  );

  const zoomAt = useCallback(
    (px: number, py: number, factor: number) => {
      const current = viewportRef.current;
      const zoom = clampZoom(current.zoom * factor);
      if (zoom === current.zoom) return;
      const ratio = zoom / current.zoom;
      set({
        zoom,
        x: px - (px - current.x) * ratio,
        y: py - (py - current.y) * ratio,
      });
    },
    [set],
  );

  const panBy = useCallback(
    (dx: number, dy: number) => {
      const current = viewportRef.current;
      set({ ...current, x: current.x + dx, y: current.y + dy });
    },
    [set],
  );

  const centerOn = useCallback(
    (wx: number, wy: number, viewW: number, viewH: number, zoom?: number) => {
      const nextZoom = zoom === undefined ? viewportRef.current.zoom : clampZoom(zoom);
      set({
        zoom: nextZoom,
        x: viewW / 2 - wx * nextZoom,
        y: viewH / 2 - wy * nextZoom,
      });
    },
    [set],
  );

  const fitAll = useCallback(
    (bounds: Rect | null, viewW: number, viewH: number) => {
      if (!bounds) {
        set({ x: 0, y: 0, zoom: 1 });
        return;
      }
      const pad = 60;
      const zoom = clampZoom(Math.min((viewW - pad * 2) / bounds.w, (viewH - pad * 2) / bounds.h, 1.15));
      const cx = bounds.x + bounds.w / 2;
      const cy = bounds.y + bounds.h / 2;
      set({ zoom, x: viewW / 2 - cx * zoom, y: viewH / 2 - cy * zoom });
    },
    [set],
  );

  const syncFrom = useCallback((vp: Viewport) => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    viewportRef.current = { ...vp };
    setViewportState({ ...vp });
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
        // 卸载前把最后一次视口传给持久化回调
        onPersistRef.current({ ...viewportRef.current });
      }
    };
  }, []);

  return { viewport, viewportRef, set, zoomAt, panBy, centerOn, fitAll, syncFrom };
}

/** 计算一批节点（世界坐标）的包围盒。 */
export function boundsOfPoints(points: Point[]): Rect | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + CARD_W);
    maxY = Math.max(maxY, p.y + CARD_H);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
