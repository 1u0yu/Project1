import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useToast } from "../../components/Toast";
import { errorMessage, getDataDir, getDataHealth, getSettings, setSettings } from "../notes/api";
import { applyAccent, applyTheme, resolveAccent, watchSystemTheme } from "./theme";
import { flushAllWindows } from "./flushRegistry";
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
        applyAccent(resolveAccent(loaded.accent));
      } catch (err) {
        if (!cancelled) toastRef.current.error(errorMessage(err));
      }
      // 启动时若有损坏的便签文件被隔离，明确告诉用户文件在哪，而不是静默消失
      try {
        const health = await getDataHealth();
        if (!cancelled && health.corruptFiles.length > 0) {
          toastRef.current.error(
            `发现 ${health.corruptFiles.length} 个无法读取的便签文件（${health.corruptFiles.join("、")}），已移入数据目录的 corrupt 文件夹保留。`,
          );
        }
      } catch {
        // 健康检查失败不影响使用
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
          applyAccent(resolveAccent(event.payload.accent));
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

  // 后端在退出 / 切换数据目录前发 "flush-request"：保存本窗口所有未落盘内容后回执。
  // 回执成功与否决定后端是否继续退出 / 迁移，避免任何窗口的最后输入丢失。
  useEffect(() => {
    let unlistenFlush: (() => void) | undefined;
    let unlistenQuitBlocked: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        const offFlush = await listen<{ id: number }>("flush-request", (event) => {
          void (async () => {
            let ok = false;
            try {
              ok = await flushAllWindows();
            } catch {
              ok = false;
            }
            void invoke("flush_ack", { id: event.payload.id, ok }).catch(() => {});
          })();
        });
        const offQuitBlocked = await listen("quit-blocked", () => {
          toastRef.current.error("有窗口的内容未能保存，已取消退出。请检查磁盘空间或权限后重试。");
        });
        if (cancelled) {
          offFlush();
          offQuitBlocked();
        } else {
          unlistenFlush = offFlush;
          unlistenQuitBlocked = offQuitBlocked;
        }
      } catch {
        // 忽略
      }
    })();
    return () => {
      cancelled = true;
      unlistenFlush?.();
      unlistenQuitBlocked?.();
    };
  }, []);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    const current = settingsRef.current;
    if (!current) return;
    const next: Settings = { ...current, ...patch };
    // 切换数据目录前，先把本窗口所有未落盘内容保存成功；失败则取消切换（后端还会再握手所有窗口）
    const switchingDataDir = patch.dataDir !== undefined && patch.dataDir !== current.dataDir;
    if (switchingDataDir) {
      if (!(await flushAllWindows())) {
        toastRef.current.error("有内容未能保存，已取消切换数据目录。请稍后重试。");
        return;
      }
    }
    // 主题 / 主题色先在本地生效，避免等待往返造成闪烁
    const appearanceChanged =
      (patch.theme !== undefined && patch.theme !== current.theme) ||
      (patch.accent !== undefined && patch.accent !== current.accent);
    if (appearanceChanged) {
      applyTheme(next.theme);
      applyAccent(resolveAccent(next.accent));
      setLocalSettings(next);
    }
    try {
      const saved = await setSettings(next);
      setLocalSettings(saved);
      applyTheme(saved.theme);
      applyAccent(resolveAccent(saved.accent));
    } catch (err) {
      // 保存失败（如快捷键被其他程序占用）：回退本地状态并提示原因
      setLocalSettings(current);
      applyTheme(current.theme);
      applyAccent(resolveAccent(current.accent));
      toastRef.current.error(errorMessage(err));
    }
  }, []);

  return { settings, dataDir, updateSettings };
}
