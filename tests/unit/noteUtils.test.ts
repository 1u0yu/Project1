import { describe, expect, it } from "vitest";
import {
  collectTags,
  countWords,
  displayTitle,
  filterNotes,
  formatRelativeTime,
  imageExtFromMime,
  insertAtCursor,
  normalizeTag,
  preserveSoftLineBreaks,
} from "../../src/features/notes/noteUtils";
import type { NoteMeta } from "../../src/types";

function meta(partial: Partial<NoteMeta> & { id: string }): NoteMeta {
  return {
    title: "",
    tags: [],
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    preview: "",
    wordCount: 0,
    ...partial,
  };
}

describe("displayTitle", () => {
  it("uses trimmed title when present", () => {
    expect(displayTitle({ title: "  周报 ", preview: "x" })).toBe("周报");
  });
  it("falls back to the first word of preview", () => {
    expect(displayTitle({ title: "", preview: "今天天气不错 后面还有很多字" })).toBe("今天天气不错");
  });
  it("returns 无标题 for blank notes", () => {
    expect(displayTitle({ title: "", preview: "" })).toBe("无标题");
  });
});

describe("collectTags", () => {
  it("counts tags and sorts by count then name", () => {
    const tags = collectTags([
      meta({ id: "1", tags: ["工作", "灵感"] }),
      meta({ id: "2", tags: ["工作"] }),
      meta({ id: "3", tags: ["读书", "灵感"] }),
    ]);
    expect(tags[0]).toEqual({ tag: "工作", count: 2 });
    expect(tags.map((t) => t.tag)).toContain("灵感");
    expect(tags.map((t) => t.tag)).toContain("读书");
  });
  it("ignores empty tags", () => {
    expect(collectTags([meta({ id: "1", tags: ["", "  "] })])).toEqual([]);
  });
});

describe("filterNotes", () => {
  const notes = [
    meta({ id: "a", pinned: true, tags: ["工作"] }),
    meta({ id: "b", pinned: false, tags: ["工作", "灵感"] }),
    meta({ id: "c", pinned: false, tags: [] }),
  ];
  it("filters by pinned nav", () => {
    expect(filterNotes(notes, "pinned", null, null).map((n) => n.id)).toEqual(["a"]);
  });
  it("filters by tag", () => {
    expect(filterNotes(notes, "all", "工作", null).map((n) => n.id)).toEqual(["a", "b"]);
    expect(filterNotes(notes, "all", "灵感", null).map((n) => n.id)).toEqual(["b"]);
  });
  it("filters by search id set", () => {
    expect(filterNotes(notes, "all", null, new Set(["a", "c"])).map((n) => n.id)).toEqual(["a", "c"]);
  });
  it("combines conditions", () => {
    expect(filterNotes(notes, "pinned", "工作", new Set(["b"])).map((n) => n.id)).toEqual([]);
  });
});

describe("formatRelativeTime", () => {
  const now = new Date(2026, 11, 16, 15, 30, 0).getTime();
  it("shows 刚刚 within a minute", () => {
    expect(formatRelativeTime(now - 10_000, now)).toBe("刚刚");
  });
  it("shows minutes within an hour", () => {
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5 分钟前");
  });
  it("shows today time", () => {
    const morning = new Date(2026, 11, 16, 9, 5, 0).getTime();
    expect(formatRelativeTime(morning, now)).toBe("今天 09:05");
  });
  it("shows yesterday time", () => {
    const yesterday = new Date(2026, 11, 15, 22, 10, 0).getTime();
    expect(formatRelativeTime(yesterday, now)).toBe("昨天 22:10");
  });
  it("shows month/day for earlier this year and full date for other years", () => {
    expect(formatRelativeTime(new Date(2026, 2, 3, 8, 0).getTime(), now)).toBe("3月3日");
    expect(formatRelativeTime(new Date(2024, 2, 3, 8, 0).getTime(), now)).toBe("2024/3/3");
  });
});

describe("countWords", () => {
  it("counts CJK characters individually and latin words by whitespace", () => {
    expect(countWords("hello world")).toBe(2);
    expect(countWords("你好世界")).toBe(4);
    expect(countWords("hello 世界")).toBe(3);
    expect(countWords("")).toBe(0);
  });
});

describe("insertAtCursor", () => {
  it("inserts on its own line when cursor is mid-line", () => {
    const result = insertAtCursor("abc", 1, 1, "![图](assets/x.png)");
    expect(result.value).toBe("a\n![图](assets/x.png)\nbc");
    expect(result.value.slice(0, result.cursor)).toBe("a\n![图](assets/x.png)");
  });
  it("does not add a leading newline at the start of an empty document", () => {
    const result = insertAtCursor("", 0, 0, "text");
    expect(result.value).toBe("text\n");
  });
  it("replaces the selected range and keeps the snippet on its own line", () => {
    const result = insertAtCursor("hello world", 6, 11, "there");
    expect(result.value).toBe("hello \nthere\n");
  });
});

describe("normalizeTag", () => {
  it("strips # and whitespace, returns null for empty", () => {
    expect(normalizeTag("  #工作 ")).toBe("工作");
    expect(normalizeTag("   ")).toBeNull();
    expect(normalizeTag("###")).toBeNull();
  });
  it("truncates long tags to 32 chars", () => {
    const tag = normalizeTag("字".repeat(50));
    expect(tag).toHaveLength(32);
  });
});

describe("imageExtFromMime", () => {
  it("maps known image types and rejects others", () => {
    expect(imageExtFromMime("image/png")).toBe("png");
    expect(imageExtFromMime("IMAGE/JPEG")).toBe("jpg");
    expect(imageExtFromMime("image/webp")).toBe("webp");
    expect(imageExtFromMime("text/plain")).toBeNull();
  });
});

describe("preserveSoftLineBreaks", () => {
  it("turns single line breaks inside a paragraph into hard breaks", () => {
    const input = "第一行\n第二行\n\n新段落 A\n新段落 B";
    expect(preserveSoftLineBreaks(input)).toBe("第一行  \n第二行\n\n新段落 A  \n新段落 B");
  });
  it("leaves fenced code blocks untouched", () => {
    const input = "```\nline1\nline2\n```\nafter1\nafter2";
    expect(preserveSoftLineBreaks(input)).toBe("```\nline1\nline2\n```\nafter1  \nafter2");
  });
  it("does not append breaks before list items, headings or blank lines", () => {
    const input = "标题\n- 一\n- 二\n正文\n# 小标题\n结尾";
    expect(preserveSoftLineBreaks(input)).toBe("标题\n- 一\n- 二  \n正文\n# 小标题\n结尾");
  });
  it("keeps underline-style paragraphs with hard breaks intact", () => {
    const input = "先忘掉电阻：\n芯片往外发数字信号，\n就像往水管里推水波。";
    expect(preserveSoftLineBreaks(input)).toBe("先忘掉电阻：  \n芯片往外发数字信号，  \n就像往水管里推水波。");
  });
});
