import type { NoteMeta, NotePatch } from "../../types";

/**
 * 合并保存补丁：字段为 undefined 表示不改；
 * title 使用"最后写入者胜出"，避免过期窗口用旧标题覆盖新标题。
 */
export function mergePatch(base: NotePatch, incoming: NotePatch): NotePatch {
  return {
    title: incoming.title !== undefined ? incoming.title : base.title,
    content: incoming.content !== undefined ? incoming.content : base.content,
    tags: incoming.tags !== undefined ? incoming.tags : base.tags,
    pinned: incoming.pinned !== undefined ? incoming.pinned : base.pinned,
  };
}

/** 用保存结果替换列表中的对应项并保持原有排序语义（置顶优先、更新时间倒序）。 */
export function upsertMeta(list: NoteMeta[], meta: NoteMeta): NoteMeta[] {
  const rest = list.filter((item) => item.id !== meta.id);
  const next = [...rest, meta];
  next.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  return next;
}

/** 为新便签生成默认导出文件名（去掉文件系统非法字符）。 */
export function exportFileName(title: string): string {
  const cleaned = title.trim().replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
  return (cleaned || "便签") + ".md";
}

/** 便签是否为空（从未输入任何内容），用于快捷便签关闭时清理。 */
export function isBlankNote(note: { title: string; content: string; tags: string[] }): boolean {
  return !note.title.trim() && !note.content.trim() && note.tags.length === 0;
}
