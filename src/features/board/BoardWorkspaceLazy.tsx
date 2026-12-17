import { lazy, Suspense } from "react";
import type { BoardWorkspaceProps } from "./BoardWorkspace";

// 脑图画布模块按需懒加载（Code Splitting）：停留在便签编辑态时不下载、不解析画布代码。
const LazyBoardWorkspace = lazy(() => import("./BoardWorkspace"));

export function BoardWorkspaceLazy(props: BoardWorkspaceProps) {
  return (
    <Suspense
      fallback={
        <div className="board-loading">
          <span>正在载入脑图…</span>
        </div>
      }
    >
      <LazyBoardWorkspace {...props} />
    </Suspense>
  );
}
