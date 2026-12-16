import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "../../components/Toast";
import { errorMessage, getDataDir, getSettings, quitNow, setSettings } from "../notes/api";
import { applyTheme, watchSystemTheme } from "./theme";
import type { Settings } from "../../types";

/**
 * 应用级共享状态：设置（主题/快捷键/关闭行为）与数据目录。
 * 在所有窗口（主窗口、快捷便签、磁贴）顶层调用，保证主题一致。
 */
export function useAppSettings() {
  const [settings, setLocalSettings] = useState<Settings | null>(null);
  const [dataDir, setDataDir] = useState<string | undefined>(undefined);
  const toast = useToast();
  const settingsRef = useRef<Settings | null>(null);
  settingsRef.current = settings;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [loaded, dir] = await Promise.all([getSettings(), getDataDir()]);
        if (cancelled) return;
        setLocalSettings(loaded);
        setDataDir(dir);
        applyTheme(loaded.theme);
      } catch (err) {
        if (!cancelled) toastRef.current.error(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 设置变更广播（本窗口保存成功后后端也会广播，统一在这里落地）
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<Settings>("settings-changed", (event) => {
          setLocalSettings(event.payload);
          applyTheme(event.payload.theme);
        });
        if (cancelled) off();
        else unlisten = off;
      } catch {
        // 非 Tauri 环境忽略
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // 数据目录被切换（可能是本窗口或其它窗口）：刷新 dataDir，触发各窗口重新加载
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const off = await listen<string>("data-dir-changed", (event) => {
          setDataDir(event.payload);
        });
        if (cancelled) off();
        else unlisten = off;
      } catch {
        // 非 Tauri 环境忽略
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // 跟随系统主题变化
  const themeOption = settings?.theme;
  useEffect(() => {
    if (!themeOption) return;
    return watchSystemTheme(themeOption);
  }, [themeOption]);

  // 退出前：后端先发 flush-and-quit 让各窗口保存未落盘内容，稍后强制退出
  useEffect(() => {
    let unlistenFlush: (() => void) | undefined;
    let unlistenQuit: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const offFlush = await listen("flush-and-quit", () => {
          window.dispatchEvent(new CustomEvent("sujian:flush"));
        });
        const offQuit = await listen("quit-now", () => {
          void quitNow();
        });
        if (cancelled) {
          offFlush();
          offQuit();
        } else {
          unlistenFlush = offFlush;
          unlistenQuit = offQuit;
        }
      } catch {
        // 忽略
      }
    })();
    return () => {
      cancelled = true;
      unlistenFlush?.();
      unlistenQuit?.();
    };
  }, []);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    const current = settingsRef.current;
    if (!current) return;
    const next: Settings = { ...current, ...patch };
    // 主题先在本地生效，避免等待往返造成闪烁
    if (patch.theme && patch.theme !== current.theme) {
      applyTheme(next.theme);
      setLocalSettings(next);
    }
    try {
      const saved = await setSettings(next);
      setLocalSettings(saved);
      applyTheme(saved.theme);
    } catch (err) {
      // 保存失败（如快捷键被其他程序占用）：回退本地状态并提示原因
      setLocalSettings(current);
      applyTheme(current.theme);
      toastRef.current.error(errorMessage(err));
    }
  }, []);

  return { settings, dataDir, updateSettings };
}
