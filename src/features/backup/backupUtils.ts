/** 整库备份相关的纯函数工具。 */

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** 生成默认备份文件名：sujian-backup-YYYYMMDD-HHMMSS.zip（本地时间）。 */
export function defaultBackupFileName(now: Date = new Date()): string {
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `sujian-backup-${date}-${time}.zip`;
}

/** 把字节数格式化为便于阅读的大小（B / KB / MB / GB）。 */
export function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
