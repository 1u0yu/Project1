import { invoke } from "@tauri-apps/api/core";
import type { BackupInfo, BackupManifest, RestoreInfo } from "../../types";

/** 导出整库 zip 备份到指定路径（后端会先让所有窗口落盘）。 */
export function exportBackup(destPath: string): Promise<BackupInfo> {
  return invoke("backup_export", { destPath });
}

/** 读取并校验备份清单，供恢复前确认。 */
export function inspectBackup(archivePath: string): Promise<BackupManifest> {
  return invoke("backup_inspect", { archivePath });
}

/** 用备份替换当前整库数据（当前数据会先自动快照到 backups 文件夹）。 */
export function restoreBackup(archivePath: string): Promise<RestoreInfo> {
  return invoke("backup_restore", { archivePath });
}

/** 当前数据目录下的备份文件夹（自动备份与恢复前快照所在位置）。 */
export function getBackupDir(): Promise<string> {
  return invoke("backup_dir");
}
