import { describe, expect, it } from "vitest";
import { exportFileName, mergePatch, upsertMeta } from "../../src/features/notes/merge";
import type { NoteMeta } from "../../src/types";

function meta(id: string, pinned: boolean, updatedAt: number): NoteMeta {
  return {
    id,
    title: "",
    tags: [],
    pinned,
    createdAt: 0,
    updatedAt,
    preview: "",
    wordCount: 0,
  };
}

describe("mergePatch", () => {
  it("keeps base fields when incoming fields are undefined", () => {
    const merged = mergePatch({ title: "a", content: "b" }, { content: "c" });
    expect(merged).toEqual({ title: "a", content: "c", tags: undefined, pinned: undefined });
  });
  it("lets incoming fields win when defined", () => {
    const merged = mergePatch({ title: "old", pinned: false }, { title: "new", pinned: true });
    expect(merged.title).toBe("new");
    expect(merged.pinned).toBe(true);
  });
});

describe("upsertMeta", () => {
  it("replaces existing meta and keeps pinned-first ordering", () => {
    const list = [meta("a", true, 1), meta("b", false, 5), meta("c", false, 3)];
    const next = upsertMeta(list, meta("c", false, 9));
    expect(next.map((m) => m.id)).toEqual(["a", "c", "b"]);
  });
  it("inserts new meta into the right place", () => {
    const list = [meta("a", false, 5)];
    const next = upsertMeta(list, meta("n", true, 1));
    expect(next.map((m) => m.id)).toEqual(["n", "a"]);
  });
});

describe("exportFileName", () => {
  it("replaces illegal filesystem characters", () => {
    expect(exportFileName('a/b:c*?"<>|d')).toBe("a_b_c______d.md");
  });
  it("falls back to 便签 for empty titles", () => {
    expect(exportFileName("   ")).toBe("便签.md");
  });
  it("keeps an existing extension-free title and truncates long ones", () => {
    expect(exportFileName("周报")).toBe("周报.md");
    expect(exportFileName("长".repeat(100))).toHaveLength(63);
  });
});
