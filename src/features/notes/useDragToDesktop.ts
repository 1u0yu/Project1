import { useCallback, useEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { cursorPosition } from "@tauri-apps/api/window";
import { errorMessage, openTileWindowAt } from "./api";

interface DragToDesktopOptions {
  /** 拖出窗口时回调（id 为正在拖出的便签，移回窗口内或松手后为 null） */
  onDragState?: (id: string | null) => void;
  onToast: (message: string) => void;
  onError: (message: string) => void;
  enabled?: boolean;
}

/**
 * 「把便签拖到桌面」：按住列表卡片/脑图卡片向外拖出应用窗口后松手，
 * 在鼠标位置创建一个桌面磁贴窗口（等价于把便签钉回桌面）。
 * 指针回到窗口内不触发；拖动距离小于阈值按普通点击处理。
 */
export function useDragToDesktop(options: DragToDesktopOptions) {
  const optsRef = useRef(options);
  optsRef.current = options;
  const stateRef = useRef<{ cleanup: (() => void) | null; activeId: string | null }>({ cleanup: null, activeId: null });

  useEffect(() => {
    return () => {
      stateRef.current.cleanup?.();
      if (stateRef.current.activeId) optsRef.current.onDragState?.(null);
    };
  }, []);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>, noteId: string) => {
    const opts = optsRef.current;
    if (event.button !== 0 || opts.enabled === false) return;
    stateRef.current.cleanup?.();
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let outside = false;

    const setOutside = (next: boolean) => {
      if (next === outside) return;
      outside = next;
      stateRef.current.activeId = next ? noteId : null;
      optsRef.current.onDragState?.(next ? noteId : null);
    };

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      moved = true;
      setOutside(
        ev.clientX < 0 || ev.clientY < 0 || ev.clientX > window.innerWidth || ev.clientY > window.innerHeight,
      );
    };

    const finish = () => {
      cleanup();
      const dropped = outside;
      setOutside(false);
      if (!moved || !dropped) return;
      void (async () => {
        try {
          const pos = await cursorPosition();
          await openTileWindowAt(noteId, pos.x, pos.y);
          optsRef.current.onToast("已拖到桌面生成磁贴");
        } catch (err) {
          optsRef.current.onError(errorMessage(err));
        }
      })();
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      stateRef.current.cleanup = null;
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    stateRef.current.cleanup = cleanup;
  }, []);

  return { onPointerDown };
}
