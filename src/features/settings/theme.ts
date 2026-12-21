import type { AccentOption, ThemeOption } from "../../types";

const THEME_KEY = "sujian-theme";
const ACCENT_KEY = "sujian-accent";

export const DEFAULT_ACCENT: AccentOption = "blue";

/** 主题色选项；color 用于设置面板里的色点预览（取浅色模式下的强调色）。 */
export const ACCENT_OPTIONS: { value: AccentOption; label: string; color: string }[] = [
  { value: "blue", label: "海蓝", color: "#2563eb" },
  { value: "violet", label: "紫藤", color: "#7c3aed" },
  { value: "teal", label: "青碧", color: "#0f766e" },
  { value: "rose", label: "莓红", color: "#be185d" },
  { value: "amber", label: "琥珀", color: "#c2410c" },
  { value: "green", label: "松绿", color: "#2f6b4a" },
];

const ACCENT_VALUES = new Set<string>(ACCENT_OPTIONS.map((option) => option.value));

/** 把来自设置文件 / 本地存储的任意值规整为合法的主题色。 */
export function resolveAccent(value: string | null | undefined): AccentOption {
  return value && ACCENT_VALUES.has(value) ? (value as AccentOption) : DEFAULT_ACCENT;
}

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

export function applyAccent(option: AccentOption): void {
  const accent = resolveAccent(option);
  const root = document.documentElement;
  if (root.getAttribute("data-accent") !== accent) {
    root.classList.add("theme-transition");
    root.setAttribute("data-accent", accent);
    window.setTimeout(() => root.classList.remove("theme-transition"), 260);
  }
  try {
    localStorage.setItem(ACCENT_KEY, accent);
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
