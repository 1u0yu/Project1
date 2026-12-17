import type { NavMode, NoteMeta } from "../../types";

/** 便签列表展示标题：无标题时退回到正文摘要首行。 */
export function displayTitle(note: Pick<NoteMeta, "title" | "preview">): string {
  if (note.title.trim()) return note.title.trim();
  const firstLine = note.preview.trim().split(/\s+/)[0] ?? "";
  return firstLine.slice(0, 24) || "无标题";
}

export interface TagCount {
  tag: string;
  count: number;
}

/** 汇总所有便签的标签及出现次数，按次数降序、名称升序。 */
export function collectTags(notes: NoteMeta[]): TagCount[] {
  const map = new Map<string, number>();
  for (const note of notes) {
    for (const tag of note.tags) {
      const key = tag.trim();
      if (!key) continue;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
  }
  return [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"));
}

/**
 * 按导航（全部/置顶）、标签、搜索命中集合筛选便签。
 * `searchIds` 为 null 表示没有搜索条件；否则只保留命中的 id。
 */
export function filterNotes(
  notes: NoteMeta[],
  nav: NavMode,
  tag: string | null,
  searchIds: Set<string> | null,
): NoteMeta[] {
  return notes.filter((note) => {
    if (nav === "pinned" && !note.pinned) return false;
    if (tag && !note.tags.includes(tag)) return false;
    if (searchIds && !searchIds.has(note.id)) return false;
    return true;
  });
}

/** 相对时间：刚刚 / N 分钟前 / 今天 HH:mm / 昨天 HH:mm / M月D日 / YYYY/M/D */
export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const diff = now - timestamp;
  if (diff < 0) return "刚刚";
  const minute = 60_000;
  const hour = 3_600_000;
  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  const date = new Date(timestamp);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * hour;
  const hm = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (timestamp >= startOfToday) return `今天 ${hm}`;
  if (timestamp >= startOfYesterday) return `昨天 ${hm}`;
  if (date.getFullYear() === today.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

/** 字数统计（与后端 count_words 规则一致）：CJK 逐字、拉丁文按空白分词。 */
export function countWords(text: string): number {
  let count = 0;
  let inWord = false;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      inWord = false;
    } else if (/[　-〿぀-ヿ㐀-䶿一-鿿가-힯豈-﫿＀-￯]/.test(ch)) {
      count += 1;
      inWord = false;
    } else if (!inWord) {
      count += 1;
      inWord = true;
    }
  }
  return count;
}

/** 在光标处插入文本（必要时前后补换行），返回新内容与插入后的光标位置。 */
export function insertAtCursor(
  content: string,
  start: number,
  end: number,
  text: string,
): { value: string; cursor: number } {
  const before = content.slice(0, start);
  const after = content.slice(end);
  const leading = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
  const trailing = after.startsWith("\n") || after.length === 0 ? "\n" : "\n";
  const insertion = leading + text + trailing;
  const value = before + insertion + after;
  // 光标停在插入文本末尾（trailing 换行之前）
  const cursor = before.length + leading.length + text.length;
  return { value, cursor };
}

/** 规范化标签输入：去掉 # 前缀与空白，空串或过长返回 null。 */
export function normalizeTag(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#+/, "").trim();
  if (!cleaned) return null;
  if (cleaned.length > 32) return cleaned.slice(0, 32);
  return cleaned;
}

/** 根据 MIME 推断图片扩展名；不支持的返回 null。 */
export function imageExtFromMime(mime: string): string | null {
  const map: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
  };
  return map[mime.toLowerCase()] ?? null;
}

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * 预览渲染前把「段内单换行」转成 Markdown 硬换行（行尾两个空格）。
 * 便签是按行随手写的（回车即新行），而标准 Markdown 会把段内单换行折叠成空格，
 * 导致预览/磁贴里所有句子挤成一整段。空行、围栏代码块、表格、标题、分隔线保持原样。
 */
export function preserveSoftLineBreaks(content: string): string {
  if (!content.includes("\n")) return content;
  const lines = content.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceMarker = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1][0];
      } else if (fence[1][0] === fenceMarker) {
        inFence = false;
      }
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    const next = lines[i + 1];
    const currentIsBlock = /^\s*#/.test(line) || /^\s*\|/.test(line) || /^\s*([-*_]\s*){3,}$/.test(line.trim());
    const nextStartsBlock =
      /^\s*([-*+]|\d+[.)])\s/.test(next ?? "") ||
      /^\s*[#>|]/.test(next ?? "") ||
      /^\s*(`{3,}|~{3,})/.test(next ?? "") ||
      /^\s*([-*_]\s*){3,}$/.test((next ?? "").trim());
    if (next === undefined || currentIsBlock || !line.trim() || !next.trim() || nextStartsBlock) {
      out.push(line);
      continue;
    }
    out.push(`${line.replace(/\s+$/, "")}  `);
  }
  return out.join("\n");
}
