import { describe, expect, it } from "vitest";
import {
  ACCENT_OPTIONS,
  DEFAULT_ACCENT,
  resolveAccent,
} from "../../src/features/settings/theme";

describe("主题色预设", () => {
  it("每个预设在设置面板里都有唯一的值与名称", () => {
    const values = ACCENT_OPTIONS.map((option) => option.value);
    const labels = ACCENT_OPTIONS.map((option) => option.label);
    expect(new Set(values).size).toBe(values.length);
    expect(new Set(labels).size).toBe(labels.length);
    expect(values).toContain(DEFAULT_ACCENT);
    expect(values).toContain("green");
  });

  it("接受所有内置主题色", () => {
    for (const option of ACCENT_OPTIONS) {
      expect(resolveAccent(option.value)).toBe(option.value);
    }
  });

  it("对缺失或未知的值回落到默认主题色", () => {
    expect(resolveAccent(null)).toBe(DEFAULT_ACCENT);
    expect(resolveAccent(undefined)).toBe(DEFAULT_ACCENT);
    expect(resolveAccent("")).toBe(DEFAULT_ACCENT);
    expect(resolveAccent("neon")).toBe(DEFAULT_ACCENT);
    expect(resolveAccent("BLUE")).toBe(DEFAULT_ACCENT);
  });
});
