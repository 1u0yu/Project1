import { lazy, Suspense } from "react";

// Markdown 预览体积较大（react-markdown + remark-gfm + 解析器），
// 单独打成一个 chunk 并按需加载：只看编辑态时不下载、不解析。
const LazyPreview = lazy(() => import("./MarkdownPreview"));

export interface MarkdownPreviewLazyProps {
  content: string;
  dataDir?: string;
  className?: string;
}

export function MarkdownPreviewLazy(props: MarkdownPreviewLazyProps) {
  return (
    <Suspense fallback={<div className="markdown-body" />}>
      <LazyPreview {...props} />
    </Suspense>
  );
}
