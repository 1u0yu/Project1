import { useCallback, useEffect, useState } from "react";
import type { TrashItem } from "../types";
import { emptyTrash, errorMessage, listTrash, restoreFromTrash } from "../features/notes/api";
import { ConfirmDialog } from "./Dialog";
import { IconClose, IconTrash } from "./Icons";
import { useToast } from "./Toast";

interface TrashDialogProps {
  onClose: () => void;
  /** 恢复成功后通知主窗口刷新列表 */
  onRestored: () => void | Promise<void>;
}

/**
 * 回收站：删除的便签（含图片）会先移到这里，可逐条恢复或清空。
 * 清空是不可恢复的物理删除，需要二次确认。
 */
export function TrashDialog({ onClose, onRestored }: TrashDialogProps) {
  const toast = useToast();
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setItems(await listTrash());
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !confirmEmpty) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, confirmEmpty]);

  const restore = async (item: TrashItem) => {
    if (busy) return;
    setBusy(true);
    try {
      await restoreFromTrash(item.trashId);
      toast.show(`已恢复便签「${item.title.trim() || "无标题"}」`);
      await onRestored();
      await refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await emptyTrash();
      setConfirmEmpty(false);
      await refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal-card" style={{ maxWidth: 560 }} role="dialog" aria-label="回收站">
          <div className="modal-header">
            <h2>回收站</h2>
            <button className="icon-btn" title="关闭" onClick={onClose}>
              <IconClose size={16} />
            </button>
          </div>
          <div className="modal-body">
            <div className="settings-desc" style={{ marginBottom: 12 }}>
              删除的便签与其中的图片会先保留在这里，可以随时恢复；恢复时不会覆盖同名的现有便签。
            </div>
            {loading ? (
              <div className="settings-desc">载入中…</div>
            ) : items.length === 0 ? (
              <div className="trash-empty">
                <IconTrash size={28} />
                <div>回收站是空的</div>
              </div>
            ) : (
              <div className="trash-list">
                {items.map((item) => (
                  <div key={item.trashId} className="trash-item">
                    <div className="trash-item-main">
                      <div className="trash-item-title">{item.title.trim() || "无标题"}</div>
                      {item.preview && <div className="trash-item-preview">{item.preview}</div>}
                      <div className="trash-item-time">
                        删除于 {item.deletedAt > 0 ? new Date(item.deletedAt).toLocaleString("zh-CN") : "未知时间"}
                      </div>
                    </div>
                    <button className="btn" disabled={busy} onClick={() => void restore(item)}>
                      恢复
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="modal-footer">
            {items.length > 0 && (
              <button
                className="btn danger"
                disabled={busy}
                onClick={() => setConfirmEmpty(true)}
                style={{ marginRight: "auto" }}
              >
                清空回收站
              </button>
            )}
            <button className="btn" onClick={onClose}>
              完成
            </button>
          </div>
        </div>
      </div>
      {confirmEmpty && (
        <ConfirmDialog
          title="清空回收站"
          message={`将永久删除回收站中的 ${items.length} 条便签及其图片，无法恢复。`}
          confirmText="永久删除"
          danger
          onCancel={() => setConfirmEmpty(false)}
          onConfirm={() => void clearAll()}
        />
      )}
    </>
  );
}
