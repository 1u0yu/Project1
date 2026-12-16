# 素笺（Sujian）桌面便签应用 — 设计文档

- 日期：2026-12-16
- 状态：待评审
- 参考项目：[Achilng/floral-notepaper](https://github.com/Achilng/floral-notepaper)（花笺，仅借鉴其技术路线与视觉气质，不复制其代码）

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
Project_0/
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
