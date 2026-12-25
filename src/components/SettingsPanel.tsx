import { useEffect, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { Settings, ThemeOption } from "../types";
import { getDataDir, getDefaultDataDir } from "../features/notes/api";
import { ACCENT_OPTIONS, resolveAccent } from "../features/settings/theme";
import { eventToShortcut, MODIFIER_KEYS, modifierLabels } from "../features/settings/shortcut";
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

  useEffect(() => {
    setShortcutDraft(settings?.shortcut ?? "");
  }, [settings?.shortcut]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [cur, def] = await Promise.all([getDataDir(), getDefaultDataDir()]);
        if (!cancelled) {
          setCurrentDir(cur);
          setDefaultDir(def);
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
      const target = event.target as HTMLElement | null;
      if (target?.classList.contains("shortcut-input")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
    </div>
  );
}
