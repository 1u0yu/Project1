import { useEffect, useMemo, useRef } from "react";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { resolveImageSrc } from "./imageSrc";
import { preserveSoftLineBreaks } from "../notes/noteUtils";

/**
 * 允许常见 Markdown 扩展（表格、删除线、任务列表、图片 title 等），
 * 并关闭原始 HTML 与危险协议；链接仍只允许 http/https/mailto。
 */
const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "del", "input"],
  attributes: {
    ...defaultSchema.attributes,
    input: ["type", "checked", "disabled"],
    code: [...(defaultSchema.attributes?.code ?? []), "className"],
    img: ["src", "alt", "title", "width", "height"],
    a: ["href", "title"],
    th: ["align"],
    td: ["align"],
  },
  protocols: { ...defaultSchema.protocols, src: ["http", "https", "data", "asset", "https"] },
};

interface MarkdownPreviewProps {
  content: string;
  dataDir?: string;
  className?: string;
}

export default function MarkdownPreview({ content, dataDir, className }: MarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // 便签按行随手记录：段内单换行在 Markdown 里会被折叠成空格，渲染前补成硬换行以保留原本的行
  const rendered = useMemo(() => preserveSoftLineBreaks(content || ""), [content]);

  // 外部链接交给系统浏览器/默认程序打开，禁止 webview 内部导航
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const onClick = (event: globalThis.MouseEvent) => {
      const target = (event.target as HTMLElement | null)?.closest?.("a");
      if (!target) return;
      const href = target.getAttribute("href");
      if (!href) return;
      event.preventDefault();
      if (/^(https?:|mailto:)/i.test(href)) {
        void openUrl(href).catch(() => {});
      }
    };
    root.addEventListener("click", onClick);
    return () => root.removeEventListener("click", onClick);
  }, []);

  const components: Components = {
    img({ src, alt, ...rest }) {
      const resolved = resolveImageSrc(typeof src === "string" ? src : "", dataDir, convertFileSrc);
      return <img src={resolved} alt={alt ?? ""} loading="lazy" draggable={false} {...rest} />;
    },
    a({ href, children, ...rest }) {
      return (
        <a href={href} {...rest}>
          {children}
        </a>
      );
    },
  };

  return (
    <div ref={containerRef} className={`markdown-body${className ? ` ${className}` : ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSanitize, sanitizeSchema]]}
        components={components}
      >
        {rendered}
      </ReactMarkdown>
    </div>
  );
}
