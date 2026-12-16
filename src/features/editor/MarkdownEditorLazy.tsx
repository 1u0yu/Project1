import { lazy } from "react";
import type { MarkdownEditorHandle } from "./MarkdownEditor";

export type { MarkdownEditorHandle };

// CodeMirror 编辑器体积较大（约 320 KB），单独打成 chunk 延迟加载，
// 让主窗口首屏不等待编辑器代码解析；进入编辑态时再加载。
// 注意：lazy 组件需要显式透传 ref（React 19 下 ref 作为普通 prop 传递）。
export const MarkdownEditor = lazy(() => import("./MarkdownEditor").then((mod) => ({ default: mod.MarkdownEditor })));
