import { getCurrentWindow } from "@tauri-apps/api/window";
import { ToastProvider } from "./components/Toast";
import { MainWindow } from "./pages/MainWindow";
import { QuickNote } from "./pages/QuickNote";
import { TileNote } from "./pages/TileNote";
import { TreeTileNote } from "./pages/TreeTileNote";
import { useAppSettings } from "./features/settings/useAppSettings";

function WindowRouter() {
  const app = useAppSettings();
  const label = getCurrentWindow().label;

  if (label === "quick" || label.startsWith("quick-")) return <QuickNote dataDir={app.dataDir} />;
  // 迷你树磁贴 label 为 `tile-tree`，必须先于单便签磁贴的 `tile-<noteId>` 前缀判断
  if (label === "tile-tree") return <TreeTileNote dataDir={app.dataDir} />;
  if (label.startsWith("tile-")) return <TileNote noteId={label.slice(5)} dataDir={app.dataDir} />;
  return (
    <MainWindow settings={app.settings} dataDir={app.dataDir} updateSettings={app.updateSettings} />
  );
}

export default function App() {
  return (
    <ToastProvider>
      <WindowRouter />
    </ToastProvider>
  );
}
