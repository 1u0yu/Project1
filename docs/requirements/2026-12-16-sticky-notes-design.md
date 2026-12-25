# 素笺（Sujian）桌面便签应用 — 设计文档

- 日期：2026-12-16
- 状态：已实现（见文末「实现备注」）
- 参考项目：[Achilng/floral-notepaper](https://github.com/Achilng/floral-notepaper)（花笺，仅借鉴其技术路线与视觉气质，不复制其代码）；[themiskang/margin-study](https://github.com/themiskang/margin-study)（MarginStudy，脑图与卡片化整理思路的参考）

## 1. 目标与范围

做一个轻量、简洁、低占用的跨平台桌面便签工具：

- 便签管理：新建、编辑、删除、置顶、搜索、标签分类、自动保存
- Markdown 编辑与预览（GFM）
- 插入图片：工具栏选图、粘贴截图、拖入图片文件；图片复制到应用数据目录
- 托盘图标 + 全局快捷键（默认 `Ctrl+Space`）呼出快捷便签小窗
- 磁贴/置顶小窗：把某条便签固定为桌面小窗，随时查看
- 深色模式（浅色 / 深色 / 跟随系统）
- 导入/导出 `.md` 文件（导出时带上引用的图片）

不在本期范围：云同步、多端同步、富文本所见即所得、数学公式/图表、多语言、自动更新、手机端。

## 2. 技术选型

| 层 | 选型 | 理由 |
| --- | --- | --- |
| 桌面壳 | Tauri 2（系统 WebView2，不打包 Chromium） | 安装包约 5–10 MB，空闲内存远低于 Electron |
| 前端 | React 19 + TypeScript + Vite | 与参考项目一致，生态成熟 |
| 样式 | 原生 CSS + CSS 变量（不引入 Tailwind / UI 库） | 减少依赖与构建复杂度，样式体积小 |
| Markdown | react-markdown + remark-gfm + rehype-sanitize | 满足 GFM，安全过滤；按需懒加载 |
| 字体 | 系统字体栈（不打包中文字体） | 中文字体动辄数 MB，直接省掉 |
| 状态 | React Hooks，无状态库 | 应用规模小，避免额外运行时 |
| 存储 | 本地文件（每条便签一个 JSON + 图片资源目录） | 无需数据库，透明可备份，单条写入不重写全库 |

## 3. 架构

### 3.1 目录

```text
sujian/
├── index.html                     前端入口
├── package.json / tsconfig.json / vite.config.ts
├── src/                           前端（React + TS）
│   ├── main.tsx                   入口：按窗口类型挂载
│   ├── App.tsx                    主窗口
│   ├── QuickNote.tsx              快捷便签小窗
│   ├── TileNote.tsx               磁贴/置顶小窗
│   ├── pages/MainWindow.tsx       主界面（侧栏 + 列表 + 编辑器）
│   ├── components/                通用组件（编辑器、预览、图标、弹窗等）
│   ├── features/
│   │   ├── notes/                 便签 API 封装、类型、工具函数
│   │   ├── settings/              设置与主题
│   │   ├── markdown/              预览渲染、图片路径解析
│   │   └── images/                插入图片逻辑
│   ├── styles/                    全局样式与主题变量
│   └── lib/                       通用小工具（防抖、时间格式化等）
├── src-tauri/                     Rust 后端（Tauri 约定目录）
│   ├── Cargo.toml / build.rs / tauri.conf.json
│   ├── capabilities/default.json
│   ├── icons/
│   └── src/
│       ├── main.rs / lib.rs       入口、命令注册、托盘与快捷键
│       ├── store.rs               便签/图片/导入导出的纯逻辑（不依赖 Tauri，可单测）
│       ├── settings.rs            应用设置读写
│       ├── windows.rs             主窗/快捷小窗/磁贴窗口的创建与控制
│       └── error.rs               统一错误类型
├── tests/unit/                    前端单元测试（Vitest）
├── docs/requirements/             本设计文档
├── scripts/                       辅助脚本
└── assets/                        应用图标源文件等
```

### 3.2 数据存储

应用数据目录（Tauri `app_data_dir`，Windows 为 `%APPDATA%\com.sujian.app`）：

```text
<data_dir>/
├── notes/<note-id>.json     每条便签一个文件
├── assets/<note-id>/        该便签插入的图片（uuid 命名，不删原图不影响）
└── settings.json            主题、快捷键、关闭到托盘等设置
```

便签 JSON 结构：

```json
{
  "id": "uuid",
  "title": "标题",
  "content": "Markdown 正文",
  "tags": ["工作", "灵感"],
  "pinned": false,
  "created_at": "2026-12-16T09:00:00Z",
  "updated_at": "2026-12-16T09:05:00Z"
}
```

- Markdown 中的图片使用相对路径引用：`![alt](assets/<note-id>/<file>.png)`。
- 渲染时前端把相对路径解析为 `<data_dir>/<src>`，经 Tauri asset 协议（`convertFileSrc`）加载。
- 列表接口只返回元数据（标题、标签、置顶、时间、摘要、字数），不返回正文，避免整库内容常驻内存。

### 3.3 数据流

- 前端通过 `invoke` 调用 Rust 命令；Rust 只做文件读写、图片拷贝、导入导出、窗口管理。
- 写操作完成后，Rust 广播 `notes-changed` 事件（带便签 id 与变更类型），主窗口、快捷小窗、磁贴窗口各自刷新；因此多个窗口始终一致。
- 编辑器自动保存：输入后防抖 600ms 保存；切换便签、失焦、窗口关闭前立即保存。

### 3.4 Rust 命令清单

| 命令 | 说明 |
| --- | --- |
| `notes_list()` | 返回所有便签元数据（按 updated_at 倒序） |
| `notes_get(id)` | 读取单条便签全文 |
| `notes_create()` | 新建空便签 |
| `notes_save(id, patch)` | 保存标题/正文/标签/置顶，更新 updated_at |
| `notes_delete(id)` | 删除便签及其图片目录 |
| `notes_save_image_bytes(note_id, bytes, ext)` | 保存粘贴/拖入的图片，返回相对路径 |
| `notes_import_image(note_id, source_path)` | 拷贝本地图片到数据目录，返回相对路径 |
| `notes_import_markdown(path)` | 从 `.md` 导入为便签，顺带拷贝同目录相对路径图片 |
| `notes_export_markdown(id, dest_path)` | 导出 `.md`，并把引用图片拷到 `<标题>_assets/` 后重写链接 |
| `notes_data_dir()` | 返回数据目录绝对路径（前端拼图片地址用） |
| `settings_get()` / `settings_set(settings)` | 读写设置；变更快捷键时同步重新注册 |
| `open_tile_window(note_id)` / `close_tile_window(note_id)` | 打开/关闭磁贴小窗（已满或已存在则聚焦） |
| `toggle_quick_window()` | 显示/隐藏快捷便签小窗（托盘与全局快捷键共用） |
| `show_main_window()` / `quit_app()` | 托盘菜单使用 |

## 4. 窗口设计

| 窗口 | label | 形态 |
| --- | --- | --- |
| 主窗口 | `main` | 1180×760（最小 900×600），无系统边框、自绘标题栏；关闭按钮默认最小化到托盘（可在设置改为退出） |
| 快捷便签 | `quick` | 360×420，无边框、置顶、不占任务栏；`Ctrl+Space` 呼出/收起，Esc 收起；每次呼出新建一条便签，自动保存，空便签关闭时自动清理 |
| 磁贴 | `tile-<note-id>` | 300×260 左右，无边框、置顶、可拖动可缩放；显示该便签的 Markdown 预览；记录位置与大小以便下次恢复 |

- 所有窗口共用同一份前端产物，启动时读取 `getCurrentWindow().label` 决定渲染哪个根组件。
- 单实例：再次启动时唤起已有主窗口。

## 5. 前端界面（简洁风）

- 主界面三栏：左侧导航（全部、置顶、标签列表、设置入口）+ 中间便签列表（搜索框在列表顶部）+ 右侧编辑区。
- 编辑区：标题输入框、标签编辑行、工具栏（编辑/预览切换、插入图片、置顶为磁贴、更多：导出、删除），下方为文本域或 Markdown 预览。
- 视觉：暖纸色底（`#f7f5f0` 附近）+ 墨色文字 + 单一竹绿色强调色；圆角、细边框、留白为主；深色模式对应深灰暖黑底；过渡动画控制在 150ms 左右。字体使用系统字体栈。
- 图标：内联 SVG 组件，不引图标库。

## 6. 性能优化策略

1. Tauri 2 + 系统 WebView，无 Chromium 运行时。
2. 依赖极简：不引入 UI 库、状态库、i18n、图标库、KaTeX、内置字体。
3. Markdown 预览组件用 `React.lazy` 懒加载，只看编辑态时不解析预览依赖。
4. 列表项用 `memo`；列表只取元数据；搜索防抖（200ms）。
5. 自动保存防抖（600ms），单条便签单文件写入，不重写全库。
6. Rust release 配置：`opt-level = "s"`、`lto = true`、`codegen-units = 1`、`strip = true`、`panic = "abort"`。
7. 空闲时无轮询定时器；窗口隐藏时无渲染活动。

## 7. 错误处理

- Rust 命令统一返回 `Result<T, AppError>`，`AppError { code, message }`，前端封装 `invoke` 并在界面用轻量 Toast 提示。
- 文件损坏/缺失：列表跳过并记录，不阻塞其余便签加载。
- 图片文件过大：前端限制单张不超过 20 MB，超过给出提示。
- 导入文件非 Markdown/读取失败：提示失败原因，不改变现有数据。

## 8. 测试策略

- 前端：Vitest 单元测试覆盖纯函数（标题/摘要/字数、图片路径解析、搜索过滤、时间格式化、导入导出路径重写辅助）。
- Rust：`store.rs` 与 Tauri 解耦，`cargo test` 覆盖便签 CRUD、持久化、图片拷贝、导入导出重写。
- 手工验收：`npm run tauri dev` 后逐项验证主要流程（便签 CRUD、自动保存、插图三种方式、托盘快捷键、磁贴、深色模式、导入导出）。
- 静态检查：`tsc --noEmit`、`vite build`；Rust `cargo clippy` / `cargo fmt`（在安装 Rust 的机器上执行）。

## 9. 构建环境要求（用户本机）

- Node.js 20.19+ / 22.12+（已有 Node 22）
- Rust 工具链（rustup）
- Windows：Visual Studio C++ Build Tools + WebView2（Windows 11 已内置）
- 命令：`npm install` → `npm run tauri dev` / `npm run tauri build`

## 10. 实现备注（2026-12-16）

实现时与上文略有出入或补充的细节：

- **拖入图片**：Windows/Linux 上 WebView2/WebKitGTK 的拖放由 Tauri 接管（`dragDropEnabled: true`），前端收不到 HTML5 `drop` 事件；改为订阅 Tauri 的 `onDragDropEvent`，拿到文件路径后调用 `notes_import_image` 拷贝到 `assets/<id>/`。`MainWindow` 与 `QuickNote` 在编辑态接收拖放。粘贴截图与工具栏选图仍走 `notes_save_image_bytes`（raw payload 直传）。
- **搜索**：为避免「只取元数据」原则被破坏，新增后端命令 `notes_search(query)` 在 Rust 侧扫描标题/标签/正文，只返回命中的 id 集合；前端输入 180ms 防抖后刷新筛选。
- **快捷便签**：窗口首次通过 `Ctrl+Space` 创建（`label = "quick"`）；再次呼出若当前仍是空白便签则复用，否则新建。空便签在收起或卸载时自动删除（删除事件带 `source: "quick"`，快捷便签自身忽略，避免误判为外部删除而重建）。
- **磁贴**：`label = "tile-<noteId>"`，创建时从 `tiles.json` 恢复位置/大小；移动/缩放事件节流 300ms 写回，关闭时再保存一次。删除便签时后端同步关闭对应磁贴。
- **设置**：`settings_set` 先尝试重新注册全局快捷键，注册失败则回滚并返回错误（界面 Toast 提示），保证内存状态与磁盘一致；变更成功后广播 `settings-changed` 给所有窗口。
- **退出**：托盘「退出」或关闭到托盘关闭时，后端发 `flush-and-quit` 让各窗口立即落盘，1.2s 后退出兜底。
- **命令清单变化**：`notes_create` 增加 `source` 参数；`notes_save` 改为 `notes_save(id, patch, source)`；新增 `notes_search`、`notes_import_image`；移除未使用的 `close_tile_window` / `toggle_quick_window` / `show_main_window` / `quit_app`（窗口命令仅保留 `open_tile_window`、`hide_quick_window`、`quit_now`）。
- **测试现状**：后端 `cargo test --lib` 20 项通过；前端 `vitest run` 38 项通过；`tsc --noEmit` 与 `vite build` 通过（MarkdownPreview 独立 chunk 约 174 KB，主 chunk 约 277 KB）。沙箱内用 Xvfb + 真实 Tauri 二进制做了界面冒烟：主窗口 CRUD/自动保存/预览切换/设置弹窗/深色模式、全局快捷键呼出快捷便签与空便签清理、磁贴窗口、图片 asset 协议加载、删除确认均已验证；Windows 上的打包、托盘点击、真实窗口焦点/快捷键需在本机 `npm run tauri dev` 复验。


## 11. 迭代记录（2026-12-16 晚）

用户反馈后追加的三项改动：

1. **编辑态即时预览（Typora 式图片）+ 快捷便签 UI 重做**
   - 引入 CodeMirror 6（`@codemirror/state|view|commands|language` + `@lezer/markdown` + `@lezer/highlight`，不再依赖 `@codemirror/lang-markdown` 以免带入 html/css/js 解析器），编辑器与 Markdown 预览各自拆成独立 chunk 懒加载（主包约 279 KB / gzip 86 KB，编辑器 chunk 约 324 KB / gzip 106 KB，预览 chunk 约 174 KB / gzip 53 KB）。
   - `MarkdownEditor` 通过 `ViewPlugin` 解析语法树里的 `Image` 节点：光标不在该节点范围内时用 `Decoration.replace` 显示自定义 widget（图片 + 下方显示原始 `![alt](路径)` 文本）；点击图片把光标置入该位置，立即恢复原始 Markdown 供修改；解析用纯函数 `parseMarkdownImage`（有单测）。
   - 快捷便签工具栏改为图标按钮（预览/编辑 `IconEye`/`IconEdit`、插入图片 `IconImage`、收起 `IconClose`），品牌标识与主窗口标题栏一致（圆点 + 「快捷便签」）；快捷便签的输入区同样换成 `MarkdownEditor`。
2. **关闭主窗口直接退出 bug**
   - 根因：主窗口前端调用了 `getCurrentWindow().onCloseRequested()`；Tauri JS API 在回调未 `preventDefault()` 时会 `destroy()` 窗口——即使 Rust 端 `api.prevent_close()` 生效，窗口仍被 JS 销毁。
   - 修复：移除前端 `onCloseRequested`；Rust 端在 `WindowEvent::CloseRequested { api }` 里统一 `prevent_close()`，按 `closeToTray` 隐藏或退出，并广播 `flush-notes` 事件让编辑器立刻落盘。
3. **自定义存储位置**
   - `Settings` 新增可选 `dataDir`（settings.json 永远保存在默认应用数据目录，避免自引用）；`AppState` 的 `data_dir`/`store` 改为 `Mutex` 可在运行时切换。
   - 设置面板新增「存储位置」：显示当前路径（`notes_data_dir`）、「打开」按钮（`revealItemInDir`）、「更改…」目录选择框、「恢复默认目录」（`data_dir_default` 命令用于展示默认路径）。
   - `settings_set` 切换目录时：若目标是自定义目录先探测可写；`store::migrate_data_dir` 把当前目录的 notes/assets/tiles.json 复制到新目录（跳过 settings.json，拒绝把新目录选到当前目录内部）；成功后更新 `asset_protocol_scope` 并广播 `data-dir-changed`，各窗口重新加载。


## 12. 迭代记录（2026-12-17）：脑图式自由组合

按「数据层扩展 → 脑图画布与单编辑器核心 → 桌面迷你树联动与性能优化」三阶段实现：

1. **数据层扩展**
   - 新增 `src-tauri/src/board.rs`（纯逻辑可单测）：`Board { version, viewport, nodes: HashMap<noteId, BoardNode{x,y,parentId,collapsed,pinned}>, edges: Vec<BoardEdge{id,from,to}>, treeTile{rootId} }`，文件 `<数据目录>/board.json`（原子写入）；提供 `load_board / save_board / normalize_board / sanitize_board / remove_note_from_board / would_create_cycle / merge_nodes_in_board / default_position`（FNV-1a → 5×4 网格，与前端一致）。
   - `store.rs` 新增 `merge_notes(source_id, target_id)`：合并标签、正文以 `---` 分隔追加并带上源标题，拷贝并重写源便签图片路径，删除源便签。
   - `lib.rs`：`AppState.board: Mutex<Board>`；命令 `notes_merge`、`board_get`、`board_save`、`board_sanitize`、`board_set_collapsed`、`open_tree_tile`、`close_tree_tile`、`focus_note_in_board`；`notes_delete`/`notes_merge` 同步清理拓扑并广播 `board-changed`；切换数据目录时重新载入 board。
   - 桌面单便签磁贴开关与节点 `pinned` 双向同步（`desktop.rs::set_node_pinned`）。
2. **脑图画布与单编辑器核心**
   - 主窗口标题栏中间新增「便签｜脑图」切换；`BoardWorkspaceLazy` 懒加载 `BoardWorkspace`（独立 chunk 约 24–28 KB / gzip ~9–10 KB）。
   - `layout.ts`：默认坐标、子节点排序、可见性（折叠）、成环检测、tidy 树形重排（`layoutTrees` 保持根锚点 / `layoutForest` 全图整理）、视口裁剪、命中/重叠检测、贝塞尔路径（树边父底中→子顶中、自由边侧边中点）、边列表构建、节点同步。
   - `EdgeLayer.tsx`：单张 SVG，viewBox 跟随可见世界矩形，`vector-effect: non-scaling-stroke`；拖动时经 ref 只更新与拖动节点关联的 path。
   - `BoardCard.tsx`：`memo` 卡片，`transform: translate3d` 定位、`contain: layout paint style`；缩放 `< 0.6` 时不渲染正文/标签（LOD）。
   - `BoardWorkspace.tsx`：拖卡片（含子树）用 pointer 事件直接改 DOM transform，松手时若与另一张卡片重叠则挂为其子节点并 `layoutTrees` 重排；自由连线把手、右键菜单、合并选择模式、删除确认、空白拖动平移、`Ctrl+滚轮` 缩放、`fitAll`、视口持久化（防抖 500ms，带回声抑制）。
   - `EditorOverlay.tsx`：双击卡片时在卡片位置覆盖挂载唯一 `MarkdownEditor`；点击外部（document pointerdown 捕获）或 `Esc`、或焦点移出时保存并卸载；懒加载编辑器 focus 用轮询重试。
   - `useBoardState.ts`：加载/与便签列表对齐/防抖 300ms 写盘/订阅 `board-changed` 后先落盘再重读；便签列表未加载完成前不做节点删除推断（`notesReady`）。
3. **桌面迷你树磁贴与性能优化**
   - `desktop.rs`：`open_tree_tile` 复用唯一 `tile-tree` 窗口（280×360，置顶、无边框、不占任务栏，bounds 存 tiles.json `"tree"` 键）；关闭时清空 `treeTile.rootId`；`handle_window_event` 处理 `tile-tree` 关闭。`App.tsx` 先把 `tile-tree` 路由到 `TreeTileNote`，再匹配 `tile-<noteId>`。
   - `TreeTileNote.tsx`：树形列表（缩进引导线、折叠箭头、色条、桌面钉选标记），折叠调用 `board_set_collapsed` 只改单节点并写盘；监听 `board-changed`/`tree-tile-root-changed`/`notes-changed`；双击调用 `focus_note_in_board` 显示主窗口并广播 `tree-tile-focus-note`，主窗口切到脑图并居中该节点。
   - 冒烟验证（Xvfb + release 二进制）：切脑图自动适配视口并持久化、双击卡片编辑失焦保存卸载、拖拽吸附 + 树形重排、右键菜单、钉为迷你树磁贴（窗口创建/折叠写回 board.json/双击定位主窗口）、合并卡片（正文/标签/图片/拓扑）全部通过。


## 13. 迭代记录（2026-12-17 下午）：问题修复 + 分组

1. **编辑模式滚动条**：`.content-editor`/`.cm-editor-host` 补 `flex:1; min-height:0; overflow:hidden` 的 flex 高度约束，`.cm-scroller` 恢复滚动；快捷便签 `.quick-body .cm-editor-host` 同步修正。
2. **预览保留换行**：新增 `preserveSoftLineBreaks`（`noteUtils.ts`，有单测）：渲染前把段内单换行转成行尾双空格硬换行；空行、围栏代码块、标题、分隔线、表格保持原样。`MarkdownPreview` 使用它，主窗口预览 / 快捷便签预览 / 磁贴同时生效。
3. **拖到桌面**：新增 `useDragToDesktop`（列表卡片）与 `BoardWorkspace` 的拖出检测：指针拖出窗口外（clientX/Y 超出 innerWidth/Height）松手时用 `cursorPosition()` 取物理坐标，调用 `open_tile_window_at` 在该位置创建磁贴；列表右键菜单「固定到桌面磁贴」；`open_tile_window_at` 将磁贴左上角放在鼠标左上方并写入 `tiles.json` 记忆位置。能力文件新增 `core:window:allow-cursor-position`。
4. **Windows 磁贴/窗口卡死**：根因是同步 Tauri 命令里直接 `WebviewWindowBuilder::build()` 在 Windows 上创建 WebView2 窗口会阻塞主线程（Tauri 文档明确要求窗口创建用 async 命令/独立线程）。修复：`open_tile_window`、`open_tile_window_at`、`open_tree_tile` 改为 `async fn`；`dispatch_toggle_quick` 改为在独立线程调用 `toggle_quick_window`。这样磁贴/迷你树/快捷便签窗口创建不再阻塞事件循环。
5. **分组**：
   - 新增 `groups.rs`（`groups.json`：`{version, groups:[{id,name,createdAt}]}`，含规范化与 3 项单测）；`store.rs` 的 `Note/NoteMeta` 增加 `groupId: Option<String>`（serde default 兼容旧数据），`NotePatch` 不变，新增 `create_in_group / set_note_group / set_group_for_notes`（含单测）。
   - 分组脑图：`board.rs` 新增 `boards/<groupId>.json` 路径与 `load_board_for / save_board_for / remove_board_for`；`AppState.board` 改为 `boards: Mutex<HashMap<String, Board>>`（key 空串 = 未分组），启动/切换数据目录时 `load_all_boards` 载入全部分组并按组内便签清理；`board_get/save/sanitize` 增加 `group` 参数；`notes_set_group` 在切换分组时同步把节点从旧组脑图移到新组脑图；`notes_merge` 跨组合并只移除源节点；`groups_delete` 把组内便签移回未分组并删除分组脑图文件。
   - 前端：MainWindow 增加 `groups` 状态、侧栏「分组」区（未分组 + 各分组 + 新建分组，右键重命名/删除）、`PromptDialog` 输入弹窗；当前分组过滤便签列表与标签；脑图使用 `group={activeGroup}` 且 `key` 使切换分组时重挂载重新加载 board；编辑区标签行左侧「所属分组」下拉；便签列表右键菜单「固定到桌面磁贴 / 移动到分组」；迷你树磁贴改为 `tree_tile_get` 读取当前钉选根所在分组，双击聚焦事件带 `group` 使主窗口切到对应分组脑图。
   - 冒烟验证（Xvfb + release）：新建分组 `PCB notes` → 新建便签自动归属该分组 → 切到脑图后生成 `boards/<groupId>.json` 并自动适配视口；编辑器滚动与预览换行截图确认。


## 14. 迭代记录（2026-12-17 晚）：磁贴可编辑、多快捷便签、脑图快捷入口

1. **桌面磁贴可编辑**（`TileNote.tsx`）：标题栏新增「编辑/预览」切换、插入图片、在脑图中打开按钮；编辑态渲染标题输入 + 懒加载 `MarkdownEditor`，500ms 防抖 `saveNote(id, {title, content}, "tile")` 自动保存，失焦/切换预览/关闭/退出前立即落盘；`notes-changed` 仅在无未保存修改时回读，避免覆盖正在输入的内容；支持粘贴/拖入图片。窗口尺寸小，编辑态 CSS 约束 `.tile-editor` 高度让编辑器内部滚动。
2. **多快捷便签**（`desktop.rs` / `QuickNote.tsx` / `App.tsx` / capabilities）：
   - `QUICK_LABEL="quick"` 改为前缀 `QUICK_PREFIX="quick-"`；`open_quick_window` 用 `AtomicU64` 序号生成唯一 label（`quick-1`、`quick-2`…），先广播 `flush-notes` 让桌面已有的快捷便签立即落盘（默认分组 `groupId=null` 未分组），新窗口相对上一个快捷窗口向右下错开 28px；窗口仍为 360×420、无边框、置顶、不占任务栏。
   - 所有快捷键/托盘「新建快捷便签」每次都是新建，不再隐藏/复用旧窗口；`quick` 标签保留兼容。
   - 关闭：Rust 拦截 `CloseRequested`（`is_quick_label`）→ `prevent_close` 并全局广播 `quick-close-requested`（载荷为窗口 label）；前端比对 label 后 `flushSave` → 空便签 `deleteNote` → `getCurrentWindow().destroy()`（销毁而非 close，避免再次触发关闭拦截）。`Esc`/×/点空白行为一致；监听 `flush-notes`/`sujian:flush` 保存。空便签清理仍带 `source:"quick"`，其它快捷窗口被外部删除时直接销毁自身。
   - 能力文件 `windows` 增加 `"quick-*"`；`App.tsx` 将 `label === "quick" || label.startsWith("quick-")` 路由到 `QuickNote`（窗口内通过 `getCurrentWindow().label` 区分）。
3. **快捷到达脑图**：`lib.rs` 新增 `open_board_view(note_id?)`：显示主窗口；有 noteId 时复用 `focus_note_in_board`（切分组 + 聚焦），否则广播 `open-board`。入口：快捷便签/磁贴标题栏 `IconBoard` 按钮（带当前便签 id）；主窗口便签右键菜单「在脑图中打开」；编辑工具栏 `IconBoard` 按钮；侧栏当前分组下「本组脑图」；`Ctrl+B` 切换便签/脑图；托盘菜单「打开脑图」（`tray-board`）。
4. **冒烟验证**（Xvfb + release）：Ctrl+Space 两次生成两个 `快捷便签` 窗口（位置 460,190 与 488,218，几何互不重叠），分别输入后两条便签均保存为 `groupId=null` 且互不覆盖；再次输入第一个窗口内容仍可编辑并保存；点 × 关闭有内容窗口 → 窗口消失、内容保留；关闭空窗口 → 窗口消失、便签被删除；连续 3 次开/关循环后仍可正常呼出；快捷便签点「在脑图中打开」→ 主窗口显示并切到脑图并聚焦该便签（卡片可见）；磁贴点编辑按钮进入编辑态，输入后 500ms 自动写入便签 JSON，再点切回预览显示新内容。


## 15. 迭代记录（2026-12-21）：数据可靠性加固 + 主题色

### 15.1 数据可靠性（`dcdf21b`）

1. **原子写入**（`src-tauri/src/atomic.rs`）：`write_bytes_atomic` 统一为「同目录唯一临时文件（进程号 + 序号）→ `sync_all` → rename 替换」，失败清理临时文件、原文件保持原样；便签、图片、设置、分组、脑图、磁贴布局全部改走该函数。
2. **乐观并发校验**：`notes_save` 新增可选 `expectedUpdatedAt`，与磁盘 `updatedAt` 不一致时返回 `code = "conflict"`，不静默覆盖其他窗口刚保存的内容；`updatedAt` 严格递增；主窗口 / 快捷便签 / 磁贴 / 脑图编辑覆盖层均携带版本号。
3. **保存串行化**（`src/features/notes/saveQueue.ts`）：定时保存与失焦/关闭/切换前保存排成串行队列；保存进行中产生的新编辑会继续保存至最新内容；保存失败保留未落盘标记并阻止关闭窗口、切换便签/分组、打开磁贴/导出/导入等操作。
4. **退出与切换数据目录握手**（`flushRegistry.ts` + Rust `flush_all_windows`）：后端向所有窗口发 `flush-request` 并等待 `flush_ack`，任一失败或 4 秒超时即取消；退出时等确认保存成功后再退出；切换数据目录在 `settings_set` 内先握手、失败自动回滚；快捷便签/磁贴在数据目录切换后关闭，避免旧内容写入新目录。
5. **磁贴/快捷便签关闭不再丢最后输入**：关闭请求由后端拦截，先让前端保存，成功才销毁窗口，失败保持打开。
6. **损坏便签隔离**：启动/切换目录时把无法解析的便签移入 `corrupt/<时间戳>-<文件名>`，`data_health` 命令告知前端提示；读取失败（如文件被占用）不误隔离。
7. **数据目录迁移可回滚**：staging + 备份流程（先完整复制到目标临时目录，再备份被覆盖条目后逐个就位，失败回滚；跳过 `settings.json`、`trash/`、`corrupt/` 与迁移临时目录；目标目录已有且源里没有的文件保留）。
8. **回收站**：删除便签时把便签 JSON 与图片目录整体移入 `trash/<时间戳>-<短id>/`；主窗口侧栏底部新增「回收站」（`TrashDialog.tsx`），可逐条恢复（同 id 便签仍在时拒绝覆盖）或二次确认后清空；新增命令 `notes_trash_list / notes_trash_restore / notes_trash_empty`。
9. **测试**：Rust 单测 44 项（+9，含原子写入、冲突校验、回收站、迁移回滚等）；前端单测 62 项（+6，新增 `saveQueue.test.ts`）。

### 15.2 主题色（`d615417`）

- 设置 → 外观新增「主题色」：海蓝（新默认）、紫藤、青碧、莓红、琥珀、松绿（原色），设置面板以色点 + 名称展示。
- 每套分别适配浅色 / 深色（强调色、悬停色、柔底、选中行底色）；`settings.json` 新增 `accent` 字段（旧配置缺省回落 `blue`，非法值规整为 `blue`），所有窗口经 `settings-changed` 同步；`index.html` 首帧脚本从 localStorage 读取 `data-accent` 避免闪烁。
- 新增 `tests/unit/theme.test.ts`（3 项）。

### 15.3 当前测试状态（2026-12-22）

- `cargo test --lib`：44 项通过
- `npx vitest run`：7 个文件 62 项通过
- `npx tsc --noEmit`：无错误
