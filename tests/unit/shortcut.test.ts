import { describe, expect, it } from "vitest";
import { eventToShortcut, modifierLabels, type ShortcutKeyEvent } from "../../src/features/settings/shortcut";

function keyEvent(patch: Partial<ShortcutKeyEvent>): ShortcutKeyEvent {
  return { key: "", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...patch };
}

describe("快捷键录制", () => {
  it("把字母、数字与功能键组合转成后端写法", () => {
    expect(eventToShortcut(keyEvent({ key: "k", code: "KeyK", ctrlKey: true, altKey: true }))).toBe("Ctrl+Alt+K");
    expect(eventToShortcut(keyEvent({ key: "1", code: "Digit1", ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+1");
    expect(eventToShortcut(keyEvent({ key: "F12", ctrlKey: true }))).toBe("Ctrl+F12");
    expect(eventToShortcut(keyEvent({ key: " ", code: "Space", ctrlKey: true }))).toBe("Ctrl+Space");
    expect(eventToShortcut(keyEvent({ key: "ArrowUp", ctrlKey: true }))).toBe("Ctrl+ArrowUp");
  });

  it("大小写不敏感，并保留修饰键顺序", () => {
    expect(eventToShortcut(keyEvent({ key: "K", ctrlKey: true, shiftKey: true, metaKey: true }))).toBe("Ctrl+Shift+Meta+K");
    expect(modifierLabels(keyEvent({ ctrlKey: true, altKey: true }))).toEqual(["Ctrl", "Alt"]);
  });

  it("拒绝不合法输入（无修饰键、仅修饰键、未知键）", () => {
    expect(eventToShortcut(keyEvent({ key: "k" }))).toBeNull();
    expect(eventToShortcut(keyEvent({ key: "k", shiftKey: true }))).toBeNull();
    expect(eventToShortcut(keyEvent({ key: "Control", ctrlKey: true }))).toBeNull();
    expect(eventToShortcut(keyEvent({ key: "F13", ctrlKey: true }))).toBeNull();
    expect(eventToShortcut(keyEvent({ key: "Unidentified", ctrlKey: true }))).toBeNull();
  });
});
