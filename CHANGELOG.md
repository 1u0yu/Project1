# 变更日志

本项目所有重要变更都记录在此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
- 整库备份与恢复：设置 → 备份与恢复支持导出单个 `.zip`（含全部便签、图片、分组、脑图、磁贴布局与去掉 `dataDir` 的外观设置）；恢复前校验 `manifest.json` 格式版本、拒绝路径穿越/符号链接/非受管条目并限制条目数与解压体积（4 GiB），解压到 staging 校验后先把当前数据移入 `backups/pre-restore-<时间>` 安全快照再整体换入，失败自动回滚；恢复后重新载入便签/分组/脑图、隔离损坏便签、关闭迷你树磁贴并广播刷新，保留当前存储位置，快捷键冲突时沿用原快捷键
- 每日自动备份：`settings.json` 新增 `autoBackup` 字段（默认开启，旧配置缺省为 true）；启动时后台线程检查距上次自动备份是否超过 24 小时，自动在 `<数据目录>/backups/auto/` 生成备份并保留最近 5 份；设置面板提供「每日自动备份」开关与「打开备份文件夹」
- 新增后端命令 `backup_export / backup_inspect / backup_restore / backup_dir` 与 `src-tauri/src/backup.rs`（5 项单测）；新增 `src/features/backup/api.ts`、`backupUtils.ts` 与 `tests/unit/backupUtils.test.ts`（4 项）
- 数据目录迁移跳过 `backups/` 与恢复临时目录

## [0.1.0] - 2026-12-25

### Added
- 主题色切换：设置 → 外观新增「主题色」，内置海蓝（新默认）、紫藤、青碧、莓红、琥珀、松绿（原色）六套强调色；每套分别适配浅色 / 深色（强调色、悬停色、柔底与选中行底色），设置面板以色点 + 名称展示；`settings.json` 新增 `accent` 字段（旧配置缺省回落 `blue`，非法值规整为 `blue`），所有窗口通过 `settings-changed` 同步；`index.html` 首帧脚本从 localStorage 读取 `data-accent` 避免闪烁；新增 `tests/unit/theme.test.ts`
- 回收站：删除便签时把便签 JSON 与图片目录整体移入 `trash/`；主窗口侧栏底部新增「回收站」，可逐条恢复（同 id 便签仍在时拒绝覆盖）或二次确认后清空；新增命令 `notes_trash_list / notes_trash_restore / notes_trash_empty`
- 数据可靠性：
  - 写盘改为「同目录唯一临时文件（进程号 + 序号）→ `sync_all` → rename 原子替换」，便签、图片、设置、分组、脑图、磁贴布局统一走 `atomic.rs::write_bytes_atomic`；失败自动清理临时文件，原文件保持原样
  - 便签保存增加乐观并发校验：`notes_save` 接受可选 `expectedUpdatedAt`，与磁盘 `updatedAt` 不一致时返回 `code = "conflict"`，不静默覆盖其他窗口刚保存的内容；`updatedAt` 保证严格递增；主窗口/快捷便签/磁贴/脑图编辑覆盖层均携带版本号
  - 保存串行化：主窗口、快捷便签、磁贴的定时保存与失焦/关闭/切换前保存排成串行队列，保存进行中产生的新编辑会继续保存到最新内容；保存失败保留未落盘标记并阻止关闭窗口、切换便签/分组、打开磁贴/导出/导入等操作
  - 退出与切换数据目录握手：后端 `flush_all_windows` 向所有窗口发 `flush-request` 并等待 `flush_ack`（任一失败或 4 秒超时则取消）；退出现在等待确认保存成功后再退出，失败时取消退出并提示；切换数据目录在 `settings_set` 中先握手、迁移失败自动回滚；快捷便签/磁贴在数据目录切换后关闭，避免把旧内容写进新目录
  - 磁贴关闭请求由后端拦截后先让前端保存，成功才销毁窗口（失败保持打开）；磁贴/快捷便签在未落盘状态收到关闭请求时不再直接关闭
  - 损坏便签启动/切换目录时自动移入 `corrupt/<时间戳>-<文件名>`，并通过 `data_health` 命令告知前端提示用户；读取失败（如文件被占用）不误隔离
  - 数据目录迁移改为 staging + 备份的可回滚流程：先完整复制到目标目录临时目录，再把被覆盖条目移入备份后逐个就位，任一步失败回滚；跳过 `settings.json`、`trash/`、`corrupt/` 与迁移临时目录；目标目录已有且源里没有的文件保留
- 新增 `src/features/settings/flushRegistry.ts`（窗口落盘处理函数登记与 `flushAllWindows()`）、`src/features/notes/saveQueue.ts`（串行保存队列）及对应单测

- 桌面磁贴可切换「预览 / 编辑」：从主窗口/脑图拖出到桌面的便签磁贴标题栏新增编辑（预览）切换、插入图片、在脑图中打开按钮；编辑模式带标题输入与 CodeMirror 即时预览，500ms 防抖自动保存，空磁贴也可直接填写
- 快捷便签支持同时呼出多个：每次按快捷键（或托盘「新建快捷便签」）都新开一个独立窗口（label `quick-1`、`quick-2`…，依次向右下错开 28px）；已在桌面的快捷便签保持显示并自动保存到默认分组（未分组），可同时编辑多条；关闭时保存并销毁窗口，空便签自动清理
- 快捷到达脑图的入口：快捷便签与桌面磁贴标题栏新增「在脑图中打开」按钮；主窗口便签右键菜单新增「在脑图中打开」、编辑工具栏新增脑图按钮、侧栏新增「本组脑图」入口、`Ctrl+B` 切换便签/脑图；托盘菜单新增「打开脑图」；`open_board_view` 命令（可带 noteId，切到该便签所在分组并聚焦）
- 便签分组：侧栏新增「分组」区，可新建/右键重命名/删除分组；不同分组拥有独立的便签列表与独立脑图（未分组用 `board.json`，分组用 `boards/<groupId>.json`，分组元数据存 `groups.json`，便签 JSON 增加 `groupId` 字段，旧数据默认未分组）
  - 在某个分组下「新建便签」/导入会自动归属该分组；编辑区标签行左侧可切换便签所属分组；便签列表右键菜单支持「移动到分组」「固定到桌面磁贴」
  - 删除分组时组内便签移回「未分组」，该分组脑图文件删除；迷你树磁贴可钉住任意分组的节点，双击后主窗口自动切到对应分组脑图并定位
- 拖到桌面：按住主窗口便签列表中的卡片（或脑图中拖动卡片）移出应用窗口后松手，会在鼠标位置生成桌面磁贴；也可通过列表右键「固定到桌面磁贴」。
- 后端新增 `groups_list / groups_create / groups_rename / groups_delete`、`notes_set_group`、`open_tile_window_at`、`tree_tile_get`；`board_get / board_save / board_sanitize` 增加 `group` 参数

- 脑图式自由组合（「便签｜脑图」双态）：
  - 数据层：新增 `board.json` 拓扑索引（节点坐标、`parentId`、`collapsed`、自由连线 `edges`、`pinned`、视口），与便签正文存储解耦；新增命令 `notes_merge`、`board_get`、`board_save`、`board_sanitize`、`board_set_collapsed`、`open_tree_tile`、`close_tree_tile`、`focus_note_in_board`，广播 `board-changed` 事件；桌面单便签磁贴与 `pinned` 状态双向同步；删除/合并便签时自动清理拓扑
  - 脑图画布（`src/features/board/`，懒加载独立 chunk）：平移/缩放、卡片 `translate3d` 定位 + 单张 SVG 贝塞尔连线（拖动时只重绘关联边）、视口裁剪、缩放 `< 60%` 时 LOD 降级、拖动卡片吸附为子节点并自动树形重排、折叠/展开、解除父子、自由连线（双击删除）、一键树形整理、卡片右键菜单、合并卡片
  - 全局唯一编辑器覆盖层：双击卡片挂载 `MarkdownEditor`，点击外部或 `Esc` 保存并卸载
  - 桌面迷你树磁贴（`tile-tree` 单窗口）：以可折叠树形列表展示分支，折叠态写回 `board.json` 并与主窗口双向同步；双击节点在主窗口脑图中定位；支持记忆位置大小
- 后端单元测试 31 项（新增 `board` 模块与 `store::merge_notes` 用例）；前端单元测试 52 项（新增 `boardLayout.test.ts` 11 项）

- 初始化标准项目结构。
- 素笺便签应用（Tauri 2 + React + TypeScript）：
  - 便签增删改查、置顶、自动保存；侧栏导航与标签汇总
  - Markdown 编辑 / 预览（GFM，预览组件懒加载）
  - 插入图片：工具栏选图、粘贴截图、拖入图片文件；图片存入应用数据目录 `assets/<便签id>/`
  - 全文搜索（标题 / 标签 / 正文）
  - 系统托盘 + 全局快捷键（默认 `Ctrl+Space`）呼出快捷便签小窗，空便签自动清理
  - 磁贴置顶小窗：固定便签到桌面，可拖动缩放并记忆位置
  - 深色模式（浅色 / 深色 / 跟随系统）
  - 导入 / 导出 `.md`，同步拷贝并重写引用图片的路径
  - Rust 存储层单元测试 20 项、前端单元测试 38 项

### Changed
- 设置面板精简：移除主题色、存储位置、快捷键、最小化到托盘下的冗长说明文字；快捷键输入改为直接按下组合键录制（点击输入框后按下如 `Ctrl+Alt+K` 即填入，Esc 退出录制，Backspace / Delete 清空），新增 `src/features/settings/shortcut.ts` 与 `tests/unit/shortcut.test.ts`
- 脑图卡片连线把手：由被卡片裁剪的圆形「＋」改为悬停 / 选中时从卡片右侧滑出的蓝色半圆按钮，修复「＋」只显示一半的问题；移除画布底部常驻的玩法说明文字
- 打包分发：`tauri.conf.json` 增加 `bundle.windows.webviewInstallMode = embedBootstrapper`，NSIS 安装包自动检测并引导安装 WebView2；`output/` 下提供 `Sujian_0.1.0_x64-setup.exe` 安装包与 `Sujian-0.1.0-win-x64-portable.zip` 免安装版

- 编辑态改为即时预览编辑器（CodeMirror 6）：图片在未聚焦时直接渲染为「图片 + 路径」（Typora 式），光标移入后恢复原始 Markdown 编辑；编辑器与预览分别懒加载，主包体保持轻量
- 快捷便签窗口工具栏重做：改为风格统一的图标按钮（预览/编辑、插入图片、收起），品牌标识与主窗口一致
- 设置中新增「存储位置」：显示当前数据目录，可打开目录、选择自定义文件夹或恢复默认；切换时自动复制便签与图片

### Fixed
- 编辑模式没有滚动条：为 `.content-editor / .cm-editor-host` 补齐 flex 约束高度，`.cm-scroller` 正常滚动
- 预览模式把便签里的段内换行全部折叠成了一整段：渲染前把段内单换行转为 Markdown 硬换行（空行、代码块、标题、表格、列表保持原样），磁贴预览同样生效
- 桌面迷你树磁贴内双击节点、快捷便签呼出时在 Windows 上创建 WebView2 窗口可能阻塞主线程导致卡死的问题：窗口创建/打开类命令改为 `async` 命令，全局快捷键呼出快捷便签改在独立线程执行
- 点击主窗口「固定到桌面磁贴」卡死/拖不动关不掉：根因同上是同步命令里创建 WebView2 窗口导致主线程死锁，现已改为 async
- 编辑器内嵌图片（Typora 式图片 + 路径）补齐样式（此前缺少样式导致图片与路径排版异常）

- 修复主窗口点「关闭」直接退出而不是隐藏到托盘：移除前端 `onCloseRequested` 对关闭事件的抢占，统一由 Rust 端拦截并按「关闭到托盘」设置处理，同时通过 `flush-notes` 事件让编辑器立即落盘

<!--
变更类型：Added（新增）/ Changed（变更）/ Deprecated（废弃）/ Removed（移除）/ Fixed（修复）/ Security（安全）
-->
