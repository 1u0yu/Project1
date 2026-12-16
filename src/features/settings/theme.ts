import type { ThemeOption } from "../../types";

const THEME_KEY = "sujian-theme";

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(option: ThemeOption): "light" | "dark" {
  if (option === "system") return systemPrefersDark() ? "dark" : "light";
  return option;
}

export function applyTheme(option: ThemeOption): void {
  const resolved = resolveTheme(option);
  const root = document.documentElement;
  if (root.getAttribute("data-theme") !== resolved) {
    root.classList.add("theme-transition");
    root.setAttribute("data-theme", resolved);
    window.setTimeout(() => root.classList.remove("theme-transition"), 260);
  }
  try {
    localStorage.setItem(THEME_KEY, option);
  } catch {
    // 忽略存储失败
  }
}

/** 跟随系统主题变化；返回取消监听函数。 */
export function watchSystemTheme(option: ThemeOption): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = () => {
    if (option === "system") applyTheme("system");
  };
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
