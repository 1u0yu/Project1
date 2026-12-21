/** 与 Rust 端结构体一一对应的共享类型。 */

export interface NoteMeta {
  id: string;
  title: string;
  tags: string[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  preview: string;
  wordCount: number;
  /** 所属分组 id；null/undefined 表示未分组 */
  groupId?: string | null;
}

export interface Group {
  id: string;
  name: string;
  createdAt: number;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  tags: string[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  groupId?: string | null;
}

export interface NotePatch {
  title?: string;
  content?: string;
  tags?: string[];
  pinned?: boolean;
}

export type ThemeOption = "system" | "light" | "dark";

/** 主题色（强调色）预设，与 global.css 中的 data-accent 配色一一对应。 */
export type AccentOption = "blue" | "violet" | "teal" | "rose" | "amber" | "green";

export interface Settings {
  theme: ThemeOption;
  accent: AccentOption;
  shortcut: string;
  closeToTray: boolean;
  /** 自定义数据目录；undefined/null 表示使用默认目录 */
  dataDir?: string | null;
}

export type ChangedKind = "created" | "saved" | "deleted";

export interface NotesChangedPayload {
  id: string;
  kind: ChangedKind;
  source: string;
}

export type ViewMode = "edit" | "preview";
export type NavMode = "all" | "pinned";

/** 回收站条目（来自后端 TrashItem）。 */
export interface TrashItem {
  trashId: string;
  noteId: string;
  title: string;
  preview: string;
  deletedAt: number;
}
