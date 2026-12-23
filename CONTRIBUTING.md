# 参与贡献

感谢关注素笺！无论是报告问题、提出建议还是提交代码，都欢迎。

## 报告问题

- 请先搜索现有的 Issue，避免重复。
- 使用 Issue 模板提交，尽量写清：问题描述、复现步骤、系统与版本、相关截图或日志。
- 安全性问题请**不要**公开提交 Issue，请按 [SECURITY.md](SECURITY.md) 的说明私下联系。

## 提出建议

- 这个项目主打**轻量、低占用、本地优先、数据不上云**，新功能会优先考虑这个方向。
- 提交前可以先在 Issue 里讨论思路，再动手实现。

## 开发环境

需要 Node.js 20.19+ 或 22.12+、Rust stable，以及对应平台的 Tauri 依赖（详见 [README](README.md#快速开始)）。

```bash
npm install
npm run tauri dev   # 启动开发版
```

## 提交代码

1. 从 `main` 拉分支：`feature/<简述>` 或 `fix/<简述>`。
2. 保持改动聚焦，不要混入无关重构。
3. 遵循项目现有风格：
   - 前端：React + TypeScript，原生 CSS 变量（不引入 Tailwind / UI 库 / 状态库），图标为内联 SVG。
   - 后端：Rust，业务逻辑尽量放在不依赖 Tauri 的模块里，方便写单元测试。
4. 提交前运行检查：

   ```bash
   npm test
   npm run build
   cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test --lib
   ```

5. 如果有用户可见的改动，请同步更新 `CHANGELOG.md` 的 `[Unreleased]` 部分。
6. 通过 Pull Request 合并，描述里说明改动动机与自测情况。

## 提交信息

建议使用前缀说明类型，例如：

- `feat:` 新功能
- `fix:` 修复问题
- `docs:` 文档
- `refactor:` 重构
- `test:` 测试
- `build:` 构建与打包

## 许可证

提交贡献即表示你同意将代码以本项目的 [MIT License](LICENSE) 发布。
