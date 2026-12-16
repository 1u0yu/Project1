import { useEffect, useRef } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isImageFile } from "../markdown/imageSrc";
import { errorMessage, importImageFromPath } from "../notes/api";

export interface DroppedImage {
  path: string;
  name: string;
}

/**
 * 订阅 Tauri 的原生文件拖放事件（Windows 上 WebView2 的拖放由 Tauri 接管，
 * 前端拿不到 HTML5 drop 事件）。把拖入的图片拷贝到当前便签的资源目录，
 * 返回 Markdown 相对路径。非图片文件忽略。
 */
export function useFileDrop(
  noteId: string | null,
  onDropped: (snippets: string[]) => void,
  onError: (message: string) => void,
) {
  const onDroppedRef = useRef(onDropped);
  const onErrorRef = useRef(onError);
  onDroppedRef.current = onDropped;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!noteId) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await getCurrentWebview().onDragDropEvent((event) => {
          if (event.payload.type !== "drop") return;
          const paths = event.payload.paths ?? [];
          const images = paths.filter((path) => isImageFile({ name: path }));
          if (images.length === 0) return;
          void (async () => {
            const snippets: string[] = [];
            for (const path of images) {
              try {
                const rel = await importImageFromPath(noteId, path);
                const name = path.split(/[\\/]/).pop() ?? "";
                const alt = name.replace(/\.[^.]+$/, "") || "图片";
                snippets.push(`![${alt}](${rel})`);
              } catch (err) {
                onErrorRef.current(errorMessage(err));
              }
            }
            if (snippets.length > 0) onDroppedRef.current(snippets);
          })();
        });
        if (cancelled) off();
        else unlisten = off;
      } catch {
        // 非 Tauri 环境忽略
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [noteId]);
}
