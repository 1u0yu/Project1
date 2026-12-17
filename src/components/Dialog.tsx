import { useEffect, useRef, useState } from "react";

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

/** 文本输入弹窗（新建/重命名分组）。Enter 确认、Esc 取消。 */
export function PromptDialog(props: {
  title: string;
  label?: string;
  initialValue?: string;
  placeholder?: string;
  confirmText?: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}) {
  const { onConfirm, onCancel } = props;
  const [value, setValue] = useState(props.initialValue ?? "");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);
  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  };
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal-card" style={{ maxWidth: 360 }} role="dialog">
        <div className="modal-header">
          <h2>{props.title}</h2>
        </div>
        <div className="modal-body">
          {props.label && <div className="settings-label">{props.label}</div>}
          <input
            ref={inputRef}
            className="text-input"
            value={value}
            maxLength={40}
            placeholder={props.placeholder ?? "输入名称"}
            spellCheck={false}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCancel();
              }
            }}
          />
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onCancel}>
            取消
          </button>
          <button className="btn primary" disabled={!value.trim()} onClick={submit}>
            {props.confirmText ?? "确定"}
          </button>
        </div>
      </div>
    </div>
  );
}
