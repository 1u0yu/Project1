import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

interface ToastItem {
  id: number;
  text: string;
  kind: "info" | "error";
}

interface ToastApi {
  show: (text: string, kind?: "info" | "error") => void;
  error: (text: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const show = useCallback((text: string, kind: "info" | "error" = "info") => {
    const id = ++nextId.current;
    setItems((list) => [...list.slice(-2), { id, text, kind }]);
    window.setTimeout(() => {
      setItems((list) => list.filter((item) => item.id !== id));
    }, kind === "error" ? 3600 : 2200);
  }, []);

  const api = useMemo<ToastApi>(
    () => ({ show, error: (text: string) => show(text, "error") }),
    [show],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className={`toast${item.kind === "error" ? " error" : ""}`}>
            {item.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast 必须在 ToastProvider 内使用");
  return ctx;
}
