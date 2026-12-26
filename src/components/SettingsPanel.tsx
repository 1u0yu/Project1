import { useEffect, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { BackupManifest, Settings, ThemeOption } from "../types";
import { errorMessage, getDataDir, getDefaultDataDir } from "../features/notes/api";
import { exportBackup, getBackupDir, inspectBackup, restoreBackup } from "../features/backup/api";
import { defaultBackupFileName, formatBackupSize } from "../features/backup/backupUtils";
import { ACCENT_OPTIONS, resolveAccent } from "../features/settings/theme";
import { eventToShortcut, MODIFIER_KEYS, modifierLabels } from "../features/settings/shortcut";
import { ConfirmDialog } from "./Dialog";
import { useToast } from "./Toast";
import { IconCheck, IconClose, IconMonitor, IconMoon, IconSettings, IconSun } from "./Icons";

interface SettingsPanelProps {
  settings: Settings | null;
  onUpdate: (patch: Partial<Settings>) => Promise<void>;
  onClose: () => void;
}

const THEME_OPTIONS: { value: ThemeOption; label: string; icon: typeof IconSun }[] = [
  { value: "light", label: "浅色", icon: IconSun },
  { value: "dark", label: "深色", icon: IconMoon },
  { value: "system", label: "跟随系统", icon: IconMonitor },
];

export function SettingsPanel({ settings, onUpdate, onClose }: SettingsPanelProps) {
  const [shortcutDraft, setShortcutDraft] = useState(settings?.shortcut ?? "");
  const [shortcutBusy, setShortcutBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingHint, setRecordingHint] = useState("");
  const [currentDir, setCurrentDir] = useState("");
  const [defaultDir, setDefaultDir] = useState("");
  const [dirBusy, setDirBusy] = useState(false);
  const [backupDir, setBackupDir] = useState("");
  const [backupBusy, setBackupBusy] = useState<"export" | "restore" | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{ path: string; manifest: BackupManifest } | null>(null);
  const toast = useToast();

  useEffect(() => {
    setShortcutDraft(settings?.shortcut ?? "");
  }, [settings?.shortcut]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [cur, def, bak] = await Promise.all([getDataDir(), getDefaultDataDir(), getBackupDir()]);
        if (!cancelled) {
          setCurrentDir(cur);
          setDefaultDir(def);
          setBackupDir(bak);
        }
      } catch {
        // 忽略
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [settings?.dataDir]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (pendingRestore) return;
      const target = event.target as HTMLElement | null;
      if (target?.classList.contains("shortcut-input")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pendingRestore]);

  if (!settings) return null;

  const isCustom = !!settings.dataDir;
  const activeAccent = resolveAccent(settings.accent);

  async function applyShortcut() {
    if (shortcutBusy) return;
    setShortcutBusy(true);
    try {
      await onUpdate({ shortcut: shortcutDraft.trim() });
    } finally {
      setShortcutBusy(false);
    }
  }

  function handleShortcutKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      event.currentTarget.blur();
      return;
    }
    if (MODIFIER_KEYS.includes(event.key)) {
      const mods = modifierLabels(event.nativeEvent);
      setRecordingHint(mods.length ? `${mods.join("+")}+` : "");
      return;
    }
    if ((event.key === "Backspace" || event.key === "Delete") && !event.ctrlKey && !event.altKey && !event.metaKey) {
      setShortcutDraft("");
      setRecordingHint("");
      return;
    }
    const combos = eventToShortcut(event.nativeEvent);
    if (combos) {
      setShortcutDraft(combos);
      setRecordingHint(combos);
    }
  }

  async function chooseDataDir() {
    if (dirBusy) return;
    try {
      const selected = await openDialog({
        title: "选择便签存储目录",
        directory: true,
        multiple: false,
        defaultPath: currentDir || defaultDir || undefined,
      });
      if (typeof selected !== "string" || !selected) return;
      if (selected === currentDir) return;
      setDirBusy(true);
      try {
        await onUpdate({ dataDir: selected });
      } finally {
        setDirBusy(false);
      }
    } catch {
      // 取消选择或对话框不可用时忽略
      setDirBusy(false);
    }
  }

  async function resetDataDir() {
    if (dirBusy) return;
    setDirBusy(true);
    try {
      await onUpdate({ dataDir: null });
    } finally {
      setDirBusy(false);
    }
  }

  function revealDir() {
    if (!currentDir) return;
    void revealItemInDir(currentDir).catch(() => {});
  }

  async function handleExportBackup() {
    if (backupBusy) return;
    try {
      const selected = await saveDialog({
        title: "导出整库备份",
        defaultPath: defaultBackupFileName(),
        filters: [{ name: "素笺备份 (*.zip)", extensions: ["zip"] }],
      });
      if (typeof selected !== "string" || !selected) return;
      const dest = selected.toLowerCase().endsWith(".zip") ? selected : `${selected}.zip`;
      setBackupBusy("export");
      try {
        const info = await exportBackup(dest);
        toast.show(
          `已导出备份：${info.noteCount} 条便签、${info.imageCount} 张图片（${formatBackupSize(info.totalBytes)}）`,
        );
      } finally {
        setBackupBusy(null);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleChooseRestore() {
    if (backupBusy) return;
    try {
      const selected = await openDialog({
        title: "选择要恢复的备份文件",
        multiple: false,
        directory: false,
        filters: [{ name: "素笺备份 (*.zip)", extensions: ["zip"] }],
      });
      if (typeof selected !== "string" || !selected) return;
      setBackupBusy("restore");
      try {
        const manifest = await inspectBackup(selected);
        setPendingRestore({ path: selected, manifest });
      } finally {
        setBackupBusy(null);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleConfirmRestore() {
    const target = pendingRestore;
    if (!target || backupBusy) return;
    setPendingRestore(null);
    setBackupBusy("restore");
    try {
      const info = await restoreBackup(target.path);
      const base = `已从备份恢复 ${info.noteCount} 条便签、${info.imageCount} 张图片`;
      toast.show(info.snapshotPath ? `${base}，旧数据已保存到 backups 文件夹` : base);
      if (info.quarantined.length > 0) {
        toast.error(`有 ${info.quarantined.length} 个无法读取的便签文件已移入 corrupt 文件夹`);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBackupBusy(null);
    }
  }

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-card" role="dialog" aria-label="设置">
        <div className="modal-header">
          <h2>
            <IconSettings size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
            设置
          </h2>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <IconClose size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="settings-field">
            <div className="settings-label">外观主题</div>
            <div className="segmented">
              {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  className={settings.theme === value ? "active" : ""}
                  onClick={() => void onUpdate({ theme: value })}
                >
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-field">
            <div className="settings-label">主题色</div>
            <div className="accent-grid" role="group" aria-label="主题色">
              {ACCENT_OPTIONS.map(({ value, label, color }) => {
                const active = activeAccent === value;
                return (
                  <button
                    key={value}
                    type="button"
                    className={`accent-option${active ? " active" : ""}`}
                    aria-pressed={active}
                    title={label}
                    onClick={() => void onUpdate({ accent: value })}
                  >
                    <span className="accent-dot" style={{ background: color }}>
                      {active && <IconCheck size={11} />}
                    </span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="settings-field">
            <div className="settings-label">存储位置</div>
            <div className="dir-box">
              <div className="dir-path" title={currentDir}>
                {currentDir || "读取中…"}
              </div>
              <div className="dir-actions">
                <button className="btn" onClick={() => revealDir()} disabled={!currentDir} title="在文件管理器中打开">
                  打开
                </button>
                <button className="btn" onClick={() => void chooseDataDir()} disabled={dirBusy}>
                  更改…
                </button>
              </div>
            </div>
            {isCustom && (
              <div>
                <button className="link-btn" onClick={() => void resetDataDir()} disabled={dirBusy}>
                  恢复默认目录
                </button>
                <span className="settings-desc" style={{ marginLeft: 8 }}>
                  {defaultDir}
                </span>
              </div>
            )}
          </div>

          <div className="settings-field">
            <div className="settings-label">备份与恢复</div>
            <div className="settings-desc">
              整库备份包含全部便签、图片、分组、脑图与磁贴布局。恢复会替换当前全部数据，替换前会先把当前数据保存到 backups 文件夹作为安全快照。
            </div>
            <div className="backup-actions">
              <button className="btn" onClick={() => void handleExportBackup()} disabled={backupBusy !== null}>
                {backupBusy === "export" ? "导出中…" : "导出备份…"}
              </button>
              <button className="btn" onClick={() => void handleChooseRestore()} disabled={backupBusy !== null}>
                {backupBusy === "restore" ? "恢复中…" : "从备份恢复…"}
              </button>
              <button
                className="btn"
                onClick={() => backupDir && void revealItemInDir(backupDir).catch(() => {})}
                disabled={!backupDir}
                title="在文件管理器中打开备份文件夹"
              >
                打开备份文件夹
              </button>
            </div>
            {backupDir && (
              <div className="dir-path" title={backupDir}>
                {backupDir}
              </div>
            )}
          </div>

          <div className="switch-row">
            <div>
              <div className="settings-label">每日自动备份</div>
              <div className="settings-desc">
                启动时若距上次自动备份超过 24 小时，自动在 backups/auto 生成整库备份，保留最近 5 份
              </div>
            </div>
            <button
              className={`switch${settings.autoBackup ? " on" : ""}`}
              role="switch"
              aria-checked={settings.autoBackup}
              onClick={() => void onUpdate({ autoBackup: !settings.autoBackup })}
              title="切换"
            />
          </div>

          <div className="settings-field">
            <div className="settings-label">快捷便签快捷键</div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className={`text-input shortcut-input${recording ? " recording" : ""}`}
                style={{ flex: 1 }}
                value={recording ? recordingHint : shortcutDraft}
                placeholder={recording ? "按下组合键…" : "点击后按下快捷键"}
                readOnly
                spellCheck={false}
                onFocus={() => {
                  setRecording(true);
                  setRecordingHint("");
                }}
                onBlur={() => {
                  setRecording(false);
                  setRecordingHint("");
                }}
                onKeyDown={handleShortcutKeyDown}
                onKeyUp={(event) => {
                  if (MODIFIER_KEYS.includes(event.key) && modifierLabels(event.nativeEvent).length === 0) {
                    setRecordingHint("");
                  }
                }}
              />
              <button
                className="btn primary"
                disabled={shortcutBusy || shortcutDraft.trim() === settings.shortcut}
                onClick={() => void applyShortcut()}
              >
                应用
              </button>
            </div>
          </div>

          <div className="switch-row">
            <div className="settings-label">关闭时最小化到托盘</div>
            <button
              className={`switch${settings.closeToTray ? " on" : ""}`}
              role="switch"
              aria-checked={settings.closeToTray}
              onClick={() => void onUpdate({ closeToTray: !settings.closeToTray })}
              title="切换"
            />
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
      {pendingRestore && (
        <ConfirmDialog
          title="恢复整库备份"
          message={`将用该备份（${new Date(pendingRestore.manifest.createdAt).toLocaleString("zh-CN", { hour12: false })} 导出，含 ${pendingRestore.manifest.noteCount} 条便签、${pendingRestore.manifest.imageCount} 张图片）替换当前全部数据。当前数据会先自动保存到 backups 文件夹作为安全快照，确定继续吗？`}
          confirmText="恢复备份"
          danger
          onConfirm={() => void handleConfirmRestore()}
          onCancel={() => setPendingRestore(null)}
        />
      )}
    </div>
  );
}
