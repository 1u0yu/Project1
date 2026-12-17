import { invoke } from "@tauri-apps/api/core";
import type { Note, NoteMeta, NotePatch, Settings } from "../../types";

/** 把 Tauri 命令返回的错误对象（{ code, message }）转成可直接展示的文本。 */
export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return "操作失败，请重试";
}

export function listNotes(): Promise<NoteMeta[]> {
  return invoke("notes_list");
}

export function getNote(id: string): Promise<Note> {
  return invoke("notes_get", { id });
}

export function createNote(source: string, groupId?: string | null): Promise<Note> {
  return invoke("notes_create", { source, groupId: groupId ?? null });
}

/** 把便签移动到指定分组（null 表示移出分组为未分组）。 */
export function setNoteGroup(id: string, groupId: string | null, source: string): Promise<NoteMeta> {
  return invoke("notes_set_group", { id, groupId, source });
}

export function saveNote(id: string, patch: NotePatch, source: string): Promise<NoteMeta> {
  return invoke("notes_save", { id, patch, source });
}

export function deleteNote(id: string, source: string): Promise<void> {
  return invoke("notes_delete", { id, source });
}

export function searchNotes(query: string): Promise<string[]> {
  return invoke("notes_search", { query });
}

export function getDataDir(): Promise<string> {
  return invoke("notes_data_dir");
}

export function getDefaultDataDir(): Promise<string> {
  return invoke("data_dir_default");
}

export function importMarkdown(path: string, source: string): Promise<Note> {
  return invoke("notes_import_markdown", { path, source });
}

export function exportMarkdown(id: string, destPath: string): Promise<void> {
  return invoke("notes_export_markdown", { id, destPath });
}

/**
 * 以 raw payload 直接上传图片字节（noteId / 扩展名走 headers），
 * 避免二进制经 JSON 数字数组序列化造成的瞬时内存开销。
 */
export function saveImageBytes(noteId: string, data: Uint8Array, extension: string): Promise<string> {
  return invoke("notes_save_image_bytes", data, {
    headers: { "x-note-id": noteId, "x-image-ext": extension },
  });
}

export function importImageFromPath(noteId: string, sourcePath: string): Promise<string> {
  return invoke("notes_import_image", { noteId, sourcePath });
}

export function getSettings(): Promise<Settings> {
  return invoke("settings_get");
}

export function setSettings(settings: Settings): Promise<Settings> {
  return invoke("settings_set", { settings });
}

export function openTileWindow(noteId: string): Promise<void> {
  return invoke("open_tile_window", { noteId });
}

/** 在鼠标位置（物理像素坐标）创建桌面磁贴：从主窗口列表/脑图把便签拖到桌面时使用。 */
export function openTileWindowAt(noteId: string, x: number, y: number): Promise<void> {
  return invoke("open_tile_window_at", { noteId, x, y });
}

/** 显示主窗口并打开脑图：传入 noteId 时切到该便签所在分组并聚焦该便签。 */
export function openBoardView(noteId?: string | null): Promise<void> {
  return invoke("open_board_view", { noteId: noteId ?? null });
}

export function quitNow(): Promise<void> {
  return invoke("quit_now");
}
