import { useEffect } from "react";

/** 全屏遮罩下的确认框。 */
export function ConfirmDialog(props: {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { onConfirm, onCancel } = props;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
      if (event.key === "Enter") onConfirm();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onConfirm, onCancel]);

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal-card" style={{ maxWidth: 380 }} role="alertdialog">
        <div className="modal-header">
          <h2>{props.title}</h2>
        </div>
        <div className="modal-body">
          <p className="confirm-text">{props.message}</p>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onCancel}>
            取消
          </button>
          <button className={`btn ${props.danger ? "danger" : "primary"}`} onClick={onConfirm}>
            {props.confirmText ?? "确定"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 编辑区「更多」菜单：导出、删除。点击外部或按 Esc 关闭。 */
export function MoreMenu(props: { x: number; y: number; onExport: () => void; onDelete: () => void; onClose: () => void }) {
  const { onClose } = props;
  useEffect(() => {
    const close = () => onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      className="menu-pop"
      style={{ left: props.x, top: props.y }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        className="menu-item"
        onClick={() => {
          props.onExport();
          onClose();
        }}
      >
        导出为 Markdown…
      </button>
      <button
        className="menu-item danger"
        onClick={() => {
          props.onDelete();
          onClose();
        }}
      >
        删除便签
      </button>
    </div>
  );
}
