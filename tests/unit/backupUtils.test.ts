import { describe, expect, it } from "vitest";
import { defaultBackupFileName, formatBackupSize } from "../../src/features/backup/backupUtils";

describe("defaultBackupFileName", () => {
  it("formats local date and time with zero padding", () => {
    const date = new Date(2026, 0, 5, 9, 7, 3);
    expect(defaultBackupFileName(date)).toBe("sujian-backup-20260105-090703.zip");
  });

  it("handles end-of-year timestamps", () => {
    const date = new Date(2026, 11, 31, 23, 59, 59);
    expect(defaultBackupFileName(date)).toBe("sujian-backup-20261231-235959.zip");
  });
});

describe("formatBackupSize", () => {
  it("formats bytes and binary units", () => {
    expect(formatBackupSize(0)).toBe("0 B");
    expect(formatBackupSize(512)).toBe("512 B");
    expect(formatBackupSize(1024)).toBe("1.0 KB");
    expect(formatBackupSize(1536)).toBe("1.5 KB");
    expect(formatBackupSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBackupSize(200 * 1024 * 1024)).toBe("200 MB");
  });

  it("guards against invalid values", () => {
    expect(formatBackupSize(-10)).toBe("0 B");
    expect(formatBackupSize(Number.NaN)).toBe("0 B");
  });
});
