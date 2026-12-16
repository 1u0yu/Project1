/** 解析单个 Markdown 图片语法 `![alt](src "title")`（纯函数，便于测试）。 */

export interface ParsedMarkdownImage {
  alt: string;
  src: string;
  title?: string;
}

const IMAGE_RE =
  /^!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*\)$/;

export function parseMarkdownImage(raw: string): ParsedMarkdownImage | null {
  const trimmed = raw.trim();
  if (trimmed.includes("\n")) return null;
  const match = IMAGE_RE.exec(trimmed);
  if (!match) return null;
  const src = (match[2] ?? match[3] ?? "").trim();
  if (!src) return null;
  const title = match[4] ?? match[5] ?? match[6];
  return {
    alt: match[1] ?? "",
    src,
    ...(title ? { title } : {}),
  };
}
