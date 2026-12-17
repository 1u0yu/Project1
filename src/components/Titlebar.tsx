import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IconClose, IconMaximize, IconMinimize } from "./Icons";

/**
 * 自绘标题栏：空白区域可拖动窗口，右侧为最小化 / 最大化 / 关闭。
 * 关闭按钮由后端拦截并转为「隐藏到托盘」或退出（取决于设置）。
 */
export function Titlebar(props: { center?: ReactNode } = {}) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    void win.isMaximized().then(setMaximized).catch(() => {});
    void win
      .onResized(() => {
        void win.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((off) => {
        unlisten = off;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  const startDrag = (event: MouseEvent) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".titlebar-controls, .titlebar-center")) return;
    void getCurrentWindow().startDragging().catch(() => {});
  };

  return (
    <header className="titlebar" onMouseDown={startDrag} onDoubleClick={() => void getCurrentWindow().toggleMaximize().catch(() => {})}>
      <div className="titlebar-brand">
        <span className="brand-dot" />
        素 笺
      </div>
      {props.center ? <div className="titlebar-center">{props.center}</div> : null}
      <div className="titlebar-controls">
        <button className="win-btn" title="最小化" onClick={() => void getCurrentWindow().minimize().catch(() => {})}>
          <IconMinimize size={15} />
        </button>
        <button
          className="win-btn"
          title={maximized ? "还原" : "最大化"}
          onClick={() => void getCurrentWindow().toggleMaximize().catch(() => {})}
        >
          <IconMaximize size={13} />
        </button>
        <button className="win-btn close" title="关闭" onClick={() => void getCurrentWindow().close().catch(() => {})}>
          <IconClose size={15} />
        </button>
      </div>
    </header>
  );
}
