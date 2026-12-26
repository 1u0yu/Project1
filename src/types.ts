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
  /** 启动时是否自动生成整库备份（每天最多一次，保留最近 5 份） */
  autoBackup: boolean;
  /** 自定义数据目录；undefined/null 表示使用默认目录 */
  dataDir?: string | null;
}

/** 整库备份清单（备份 zip 内的 manifest.json）。 */
export interface BackupManifest {
  format: string;
  version: number;
  appVersion: string;
  createdAt: number;
  noteCount: number;
  imageCount: number;
}

export interface BackupInfo {
  path: string;
  noteCount: number;
  imageCount: number;
  totalBytes: number;
  createdAt: number;
}

export interface RestoreInfo {
  noteCount: number;
  imageCount: number;
  /** 恢复前旧数据的安全快照目录；旧数据为空时为 null */
  snapshotPath: string | null;
  restoredAt: number;
  /** 备份内是否包含设置文件 */
  hasSettings: boolean;
  /** 恢复后无法解析、被移入 corrupt/ 的便签文件名 */
  quarantined: string[];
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
