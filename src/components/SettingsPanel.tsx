import { useEffect, useState } from "react";
import type { Settings, ThemeOption } from "../types";
import { IconClose, IconMonitor, IconMoon, IconSettings, IconSun } from "./Icons";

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

  useEffect(() => {
    setShortcutDraft(settings?.shortcut ?? "");
  }, [settings?.shortcut]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!settings) return null;

  async function applyShortcut() {
    if (shortcutBusy) return;
    setShortcutBusy(true);
    try {
      await onUpdate({ shortcut: shortcutDraft.trim() });
    } finally {
      setShortcutBusy(false);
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
            <div className="settings-label">呼出快捷便签的全局快捷键</div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="text-input"
                style={{ flex: 1 }}
                value={shortcutDraft}
                placeholder="如 Ctrl+Space（留空则关闭）"
                spellCheck={false}
                onChange={(e) => setShortcutDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void applyShortcut();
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
            <div className="settings-desc">
              写法示例：Ctrl+Space、Ctrl+Alt+K、Ctrl+Shift+F1。至少包含一个 Ctrl / Alt / Win 修饰键。
              若快捷键被其他程序占用，会提示注册失败。
            </div>
          </div>

          <div className="switch-row">
            <div>
              <div className="settings-label">关闭主窗口时最小化到托盘</div>
              <div className="settings-desc">
                关闭后应用仍在托盘运行，全局快捷键随时可用。关闭此项后，点关闭按钮会直接退出。
              </div>
            </div>
            <button
              className={`switch${settings.closeToTray ? " on" : ""}`}
              role="switch"
              aria-checked={settings.closeToTray}
              onClick={() => void onUpdate({ closeToTray: !settings.closeToTray })}
              title="切换"
            />
          </div>

          <div className="settings-desc">
            便签与图片都保存在本机应用数据目录，不联网、不上传。修改会立即生效。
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
