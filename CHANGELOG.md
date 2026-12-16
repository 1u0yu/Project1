# 变更日志

本项目所有重要变更都记录在此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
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

<!--
变更类型：Added（新增）/ Changed（变更）/ Deprecated（废弃）/ Removed（移除）/ Fixed（修复）/ Security（安全）
-->
