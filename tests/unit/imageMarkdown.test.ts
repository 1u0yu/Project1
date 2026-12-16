import { describe, expect, it } from "vitest";
import { parseMarkdownImage } from "../../src/features/markdown/imageMarkdown";

describe("parseMarkdownImage", () => {
  it("parses a plain image with relative src", () => {
    expect(parseMarkdownImage("![截图](assets/abc/x.png)")).toEqual({
      alt: "截图",
      src: "assets/abc/x.png",
    });
  });
  it("parses angle-bracket src and titles", () => {
    expect(parseMarkdownImage('![a](<assets/a b.png> "标题")')).toEqual({
      alt: "a",
      src: "assets/a b.png",
      title: "标题",
    });
    expect(parseMarkdownImage("![](x.png 'single')")).toEqual({
      alt: "",
      src: "x.png",
      title: "single",
    });
  });
  it("rejects non-image syntax or empty src", () => {
    expect(parseMarkdownImage("[链接](https://example.com)")).toBeNull();
    expect(parseMarkdownImage("![]()")).toBeNull();
    expect(parseMarkdownImage("![a](x.png)\n![b](y.png)")).toBeNull();
    expect(parseMarkdownImage("plain text")).toBeNull();
  });
});
