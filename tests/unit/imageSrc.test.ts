import { describe, expect, it } from "vitest";
import { imageAlt, isImageFile, resolveImageSrc } from "../../src/features/markdown/imageSrc";

const convert = (path: string) => `asset://localhost/${path}`;

describe("resolveImageSrc", () => {
  it("returns empty string for missing src", () => {
    expect(resolveImageSrc(undefined, "/data", convert)).toBe("");
  });
  it("leaves remote and data urls unchanged", () => {
    expect(resolveImageSrc("https://example.com/a.png", "/data", convert)).toBe(
      "https://example.com/a.png",
    );
    expect(resolveImageSrc("data:image/png;base64,abc", "/data", convert)).toBe("data:image/png;base64,abc");
  });
  it("resolves assets/ paths relative to the data dir", () => {
    const src = resolveImageSrc("assets/note-1/pic.png", "C:\\Users\\me\\AppData\\sujian", convert);
    expect(src).toBe("asset://localhost/C:/Users/me/AppData/sujian/assets/note-1/pic.png");
  });
  it("normalizes backslashes", () => {
    const src = resolveImageSrc("assets/note-1/pic.png", "/data/", convert);
    expect(src).toContain("/data/assets/note-1/pic.png");
  });
  it("returns relative path untouched without dataDir", () => {
    expect(resolveImageSrc("assets/note-1/pic.png", undefined, convert)).toBe("assets/note-1/pic.png");
  });
  it("leaves relative paths outside assets/ unchanged", () => {
    expect(resolveImageSrc("images/a.png", "/data", convert)).toBe("images/a.png");
  });
});

describe("isImageFile", () => {
  it("detects images by mime", () => {
    expect(isImageFile({ type: "image/png", name: "x.bin" })).toBe(true);
  });
  it("falls back to extension when mime is empty", () => {
    expect(isImageFile({ type: "", name: "photo.JPEG" })).toBe(true);
    expect(isImageFile({ type: "", name: "notes.txt" })).toBe(false);
  });
  it("rejects non-image mime with non-image name", () => {
    expect(isImageFile({ type: "text/plain", name: "a.txt" })).toBe(false);
  });
});

describe("imageAlt", () => {
  it("strips extension and falls back to 图片", () => {
    expect(imageAlt("screenshot 2026.png")).toBe("screenshot 2026");
    expect(imageAlt("")).toBe("图片");
    expect(imageAlt(undefined)).toBe("图片");
  });
});
