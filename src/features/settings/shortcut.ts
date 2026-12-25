/** 快捷键录制：把键盘事件转成后端 parse_shortcut 可识别的写法（如 Ctrl+Alt+K）。 */

export interface ShortcutKeyEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export const MODIFIER_KEYS = ["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"];

const NAMED_KEYS: Record<string, string> = {
  " ": "Space",
  Tab: "Tab",
  Enter: "Enter",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
};

export function modifierLabels(event: ShortcutKeyEvent): string[] {
  const labels: string[] = [];
  if (event.ctrlKey) labels.push("Ctrl");
  if (event.altKey) labels.push("Alt");
  if (event.shiftKey) labels.push("Shift");
  if (event.metaKey) labels.push("Meta");
  return labels;
}

export function eventToShortcut(event: ShortcutKeyEvent): string | null {
  if (MODIFIER_KEYS.includes(event.key)) return null;
  // 至少一个非 Shift 修饰键，避免与普通输入冲突（与后端 parse_shortcut 一致）
  if (!event.ctrlKey && !event.altKey && !event.metaKey) return null;
  const key = event.key.toLowerCase();
  const code = event.code ?? "";
  let main: string | null = null;
  if (/^Key[A-Z]$/.test(code)) main = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) main = code.slice(5);
  else if (/^[a-z]$/.test(key)) main = key.toUpperCase();
  else if (/^[0-9]$/.test(key)) main = key;
  else if (/^f([1-9]|1[0-2])$/.test(key)) main = key.toUpperCase();
  else main = NAMED_KEYS[event.key] ?? null;
  if (!main) return null;
  return [...modifierLabels(event), main].join("+");
}
