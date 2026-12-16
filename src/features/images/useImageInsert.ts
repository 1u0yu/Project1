import { useRef, useState } from "react";
import { MAX_IMAGE_BYTES, imageExtFromMime } from "../notes/noteUtils";
import { imageAlt, isImageFile } from "../markdown/imageSrc";
import { errorMessage, saveImageBytes } from "../notes/api";

const EXT_FROM_NAME: Record<string, string> = {
  png: "png",
  jpg: "jpg",
  jpeg: "jpg",
  gif: "gif",
  webp: "webp",
  bmp: "bmp",
  svg: "svg",
};

function extFromFileName(name: string): string | null {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  if (!match) return null;
  return EXT_FROM_NAME[match[1].toLowerCase()] ?? null;
}

export interface ImageInsertApi {
  inputRef: React.RefObject<HTMLInputElement | null>;
  busy: boolean;
  /** 打开系统文件选择框 */
  pickImage: () => void;
  /** 文件选择框选中后调用，返回要插入的 Markdown 片段 */
  onInputChange: (files: FileList | null) => Promise<string[]>;
  /** 从剪贴板/拖放事件里的 DataTransfer 中提取图片并保存 */
  insertFromDataTransfer: (data: DataTransfer | null) => Promise<string[]>;
}

/**
 * 图片插入逻辑：统一把图片字节保存到应用数据目录（assets/<note-id>/），
 * 返回可写入 Markdown 的相对路径 `assets/<note-id>/<uuid>.<ext>`。
 * 工具栏选图、粘贴截图、拖入文件三种来源最终都走同一个上傳通道。
 */
export function useImageInsert(noteId: string | null, onError: (message: string) => void): ImageInsertApi {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  async function insertFiles(files: File[]): Promise<string[]> {
    if (!noteId) {
      onError("请先创建便签");
      return [];
    }
    const images = files.filter((file) => isImageFile(file));
    if (images.length === 0) return [];
    setBusy(true);
    const snippets: string[] = [];
    try {
      for (const file of images) {
        if (file.size > MAX_IMAGE_BYTES) {
          onError(`图片过大（${(file.size / 1024 / 1024).toFixed(1)} MB），上限 20 MB`);
          continue;
        }
        const ext = imageExtFromMime(file.type) ?? extFromFileName(file.name);
        if (!ext) {
          onError("不支持的图片格式");
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const relPath = await saveImageBytes(noteId, bytes, ext);
        snippets.push(`![${imageAlt(file.name)}](${relPath})`);
      }
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
    return snippets;
  }

  function pickImage() {
    inputRef.current?.click();
  }

  async function onInputChange(files: FileList | null): Promise<string[]> {
    const snippets = files && files.length > 0 ? await insertFiles(Array.from(files)) : [];
    if (inputRef.current) inputRef.current.value = "";
    return snippets;
  }

  async function insertFromDataTransfer(data: DataTransfer | null): Promise<string[]> {
    if (!data) return [];
    const files: File[] = [];
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    // 某些平台拖入文件时 items 为空，退回到 files 列表
    if (files.length === 0 && data.files && data.files.length > 0) {
      for (const file of Array.from(data.files)) {
        if (isImageFile(file)) files.push(file);
      }
    }
    return insertFiles(files);
  }

  return { inputRef, busy, pickImage, onInputChange, insertFromDataTransfer };
}
