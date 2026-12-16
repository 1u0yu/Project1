import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Compartment, EditorState, Facet } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  drawSelection,
  keymap,
  placeholder as cmPlaceholder,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  HighlightStyle,
  Language,
  LanguageSupport,
  defineLanguageFacet,
  languageDataProp,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { GFM, parser as markdownParser } from "@lezer/markdown";
import { tags as t } from "@lezer/highlight";
import { convertFileSrc } from "@tauri-apps/api/core";
import { parseMarkdownImage } from "../markdown/imageMarkdown";
import { resolveImageSrc } from "../markdown/imageSrc";

export interface MarkdownEditorProps {
  value: string;
  dataDir?: string;
  placeholder?: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** 返回 true 表示剪贴板里包含图片并已消费该粘贴事件 */
  onPasteImages?: (data: DataTransfer) => void;
}

export interface MarkdownEditorHandle {
  focus: () => void;
  /** 在当前光标/选区处插入文本（自动补换行，光标停在插入内容之后） */
  insertText: (text: string) => void;
}

/** 当前数据目录，用于把 `assets/...` 相对路径解析为 asset 协议地址。 */
const dataDirFacet = Facet.define<string | undefined, string | undefined>({
  combine: (values) => values[0],
});

class ImageEmbedWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly raw: string,
    readonly alt: string,
  ) {
    super();
  }

  eq(other: ImageEmbedWidget): boolean {
    return other.url === this.url && other.raw === this.raw;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-image-embed";
    wrap.title = "点击可编辑图片 Markdown";
    const img = document.createElement("img");
    img.src = this.url;
    img.alt = this.alt;
    img.loading = "lazy";
    img.draggable = false;
    img.addEventListener("error", () => wrap.classList.add("is-broken"));
    const caption = document.createElement("span");
    caption.className = "cm-image-embed-path";
    caption.textContent = this.raw;
    wrap.append(img, caption);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildImageDecorations(view: EditorView): DecorationSet {
  const dataDir = view.state.facet(dataDirFacet);
  const selection = view.state.selection.ranges;
  const items: ReturnType<Decoration["range"]>[] = [];
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (node.name !== "Image") return;
        // 光标所在（或与之相交）的图片显示原始 Markdown，方便编辑
        if (selection.some((range) => range.from <= node.to && range.to >= node.from)) return;
        const raw = view.state.sliceDoc(node.from, node.to);
        const parsed = parseMarkdownImage(raw);
        if (!parsed) return;
        const url = resolveImageSrc(parsed.src, dataDir, convertFileSrc);
        if (!url) return;
        items.push(
          Decoration.replace({
            widget: new ImageEmbedWidget(url, raw.trim(), parsed.alt),
          }).range(node.from, node.to),
        );
      },
    });
  }
  return Decoration.set(items, true);
}

/**
 * 即时预览：文档中的图片在非编辑状态下直接渲染为图片 + 路径说明（类似 Typora），
 * 光标移入该图片范围时恢复显示原始 Markdown 文本。
 */
const imageLivePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildImageDecorations(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.startState.facet(dataDirFacet) !== update.state.facet(dataDirFacet)
      ) {
        this.decorations = buildImageDecorations(update.view);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      mousedown(event, view) {
        const target = event.target as HTMLElement | null;
        const embed = target?.closest?.(".cm-image-embed");
        if (!embed) return false;
        const pos = view.posAtDOM(embed);
        view.dispatch({ selection: { anchor: pos } });
        view.focus();
        return true;
      },
    },
  },
);

const markdownHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.5em", fontWeight: "700" },
  { tag: t.heading2, fontSize: "1.28em", fontWeight: "700" },
  { tag: t.heading3, fontSize: "1.12em", fontWeight: "700" },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: "700" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through", color: "var(--text-muted)" },
  { tag: t.monospace, fontFamily: "var(--font-mono)", fontSize: "0.92em" },
  { tag: [t.link, t.url], color: "var(--accent)" },
  { tag: t.processingInstruction, color: "var(--text-muted)" },
  { tag: t.quote, color: "var(--text-secondary)" },
  { tag: t.contentSeparator, color: "var(--text-muted)" },
  { tag: t.labelName, color: "var(--text-muted)", fontSize: "0.85em" },
]);

/**
 * 仅用 lezer 的 Markdown 解析器 + GFM 扩展构造语言支持，
 * 不引入 @codemirror/lang-markdown（它连带 html/css/javascript 解析器，会让包体增大约 400 KB）。
 */
const markdownData = defineLanguageFacet({});
const gfmParser = markdownParser.configure([
  GFM,
  { props: [languageDataProp.add({ Document: markdownData })] },
]);
const gfmLanguage = new LanguageSupport(new Language(markdownData, gfmParser, [], "markdown"));

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--text)",
    fontSize: "14.5px",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-sans)",
    lineHeight: "1.8",
    padding: "16px 18px",
    overflow: "auto",
  },
  ".cm-content": {
    caretColor: "var(--accent)",
    padding: "0",
    minHeight: "100%",
  },
  ".cm-line": { padding: "0" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
    borderLeftWidth: "1.5px",
  },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
    {
      backgroundColor: "var(--accent-soft)",
    },
  ".cm-placeholder": { color: "var(--text-muted)" },
});

const contentAttributes = EditorView.contentAttributes.of({
  spellcheck: "false",
  autocapitalize: "off",
  "aria-label": "正文",
});

/**
 * 带 Markdown 即时预览的编辑器（CodeMirror 6）。
 * 受控用法：传入 value；用户输入时通过 onChange 回传新文本。
 */
export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor({ value, dataDir, placeholder, onChange, onBlur, onPasteImages }, ref) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const onChangeRef = useRef(onChange);
    const onBlurRef = useRef(onBlur);
    const onPasteRef = useRef(onPasteImages);
    const lastEmittedRef = useRef(value);
    const initialValueRef = useRef(value);
    const dataDirCompartment = useRef(new Compartment()).current;
    // 外部同步文档（切换便签、其它窗口更新）时抑制 onChange，避免误标为"已修改"
    const syncingRef = useRef(false);

    onChangeRef.current = onChange;
    onBlurRef.current = onBlur;
    onPasteRef.current = onPasteImages;

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      const state = EditorState.create({
        doc: initialValueRef.current,
        extensions: [
          history(),
          drawSelection(),
          EditorView.lineWrapping,
          gfmLanguage,
          keymap.of([...defaultKeymap, ...historyKeymap]),
          syntaxHighlighting(markdownHighlight),
          editorTheme,
          contentAttributes,
          cmPlaceholder(placeholder ?? ""),
          dataDirCompartment.of(dataDirFacet.of(dataDir)),
          imageLivePreview,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              if (syncingRef.current) return;
              const text = update.state.doc.toString();
              lastEmittedRef.current = text;
              onChangeRef.current(text);
            }
            if (update.focusChanged && !update.view.hasFocus) {
              onBlurRef.current?.();
            }
          }),
          EditorView.domEventHandlers({
            paste(event) {
              const data = event.clipboardData;
              const hasImage = Array.from(data?.items ?? []).some(
                (item) => item.kind === "file" && item.type.startsWith("image/"),
              );
              if (!hasImage || !data || !onPasteRef.current) return false;
              onPasteRef.current(data);
              return true;
            },
          }),
        ],
      });
      const view = new EditorView({ state, parent: host });
      viewRef.current = view;
      return () => {
        view.destroy();
        if (viewRef.current === view) viewRef.current = null;
      };
      // 仅挂载时创建；dataDir / value 的变化由下面的 effect 同步
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 数据目录变化：重新解析图片地址
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({ effects: dataDirCompartment.reconfigure(dataDirFacet.of(dataDir)) });
    }, [dataDir, dataDirCompartment]);

    // 外部替换内容（例如其它窗口更新了便签）时同步到编辑器
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      if (value !== lastEmittedRef.current) {
        lastEmittedRef.current = value;
        syncingRef.current = true;
        try {
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
        } finally {
          syncingRef.current = false;
        }
      }
    }, [value]);

    useImperativeHandle(
      ref,
      () => ({
        focus() {
          viewRef.current?.focus();
        },
        insertText(text: string) {
          const view = viewRef.current;
          if (!view) return;
          const selection = view.state.selection.main;
          const before = view.state.sliceDoc(0, selection.from);
          const leading = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
          const insertion = leading + text + "\n";
          view.dispatch({
            changes: { from: selection.from, to: selection.to, insert: insertion },
            selection: { anchor: selection.from + insertion.length - 1 },
            scrollIntoView: true,
          });
          view.focus();
        },
      }),
      [],
    );

    return <div ref={hostRef} className="cm-editor-host" />;
  },
);
