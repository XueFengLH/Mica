# Mica（云母）

> **Local-First 的交互式 HTML / React Artifact 知识库（Artifact Vault）** —— 基于 **Tauri 2.x + Rust** 轻量构建，专为 Claude Artifacts、Gemini Canvas、ChatGPT 等 AI 生成的单文件交互网页与 React 组件设计：原件零污染、透明离线固化、多标签分屏与双链全文检索。

## 核心特性（Tauri 2.x · Phase 1a + Phase 1b）

- **轻量桌面内核（Tauri 2.x + Rust）**
  - 原生 Rust 后端驱动本地引擎、SQLite FTS5 全文检索、文件监听与多线程沙箱 HTTP 服务，告别百兆 Chromium 冗余打包体积。
- **原件零污染 + Sidecar 与改名自愈**
  - 原始 `.html` / `.jsx` / `.tsx` 文件保持完全纯净，随时可用外部工具打开。
  - 元数据、标签、Prompt 来源、自动探测特征与学习交互进度（`state`）保存在同级 `*.mica.json`；专属笔记保存在 `*.note.md`。
  - 支持外部文件管理器重命名/移动后的 **SHA-256 指纹自愈迁移**，自动跟随迁徙 Sidecar 与伴随笔记。
- **独立 Origin 沙箱 + 透明离线固化代理**
  - 每篇文档通过嵌入式本地服务运行在独立 Origin（`http://<docId>.localhost:<port>/`）沙箱 `<iframe>` 中，完全隔离 `localStorage` 并支持 ES Modules。
  - 透明将外部 CDN / ESM / 字体资源按 SHA-256 内容哈希全局去重缓存至 `.mica/assets/`，支持 **联网并缓存 / 严格离线 / 仅白名单** 三档网络策略切换。
- **内置轻量 React JSX / TSX 离线沙箱**
  - 支持直接拖入、导入或粘贴 `.jsx` / `.tsx` 组件，零配置离线运行。
  - 本地预打包 `react`、`react-dom/client`、`lucide-react` 与 `sucrase` 浏览器 ESM，其余第三方依赖自动通过 `esm.sh` 离线固化。
- **`Dockview` 多标签自由拖拽分屏与分级导出**
  - 支持多标签页、任意横纵拖拽分屏（或 `Ctrl+点击` / 悬停按钮在右侧分屏打开），布局自动持久化至 `.mica/cache/workspace-layout.json`。
  - 支持 **导出自包含单文件 `.html`** 与 **导出完整离线 `.zip` 归档包**。
- **中文全文检索、画廊多维筛选与伴随笔记双链**
  - 基于 Rust 原生 `rusqlite`（bundled SQLite FTS5 + BM25）与中英文双字切分索引，支持 `Ctrl+K` / `Ctrl+P` 秒级检索正文、伴随笔记、标签与 Prompt。
  - 集成 CodeMirror 6 Markdown 编辑器，支持 `[[双链]]` 跳转与反向链接列表。

## 快捷键

- `Ctrl+K` / `Ctrl+P`：打开全局全文检索
- `Ctrl+Shift+V`：粘贴 HTML 或 React JSX/TSX 源码入库
- `Ctrl+G`：打开 / 聚焦知识库画廊标签页
- `Ctrl+B`：折叠 / 展开左侧边栏
- `Ctrl+W`：关闭当前活动标签页
- `Ctrl+点击` 侧边栏或画廊卡片：在右侧分屏打开

## 技术栈

- **桌面端框架**：Tauri 2.x（Rust + 系统 WebView2 / WKWebView）
- **前端工作台**：React 19 + TypeScript + Tailwind CSS v4 + `dockview-react` + CodeMirror 6 + Zustand
- **Rust 本地引擎**：`rusqlite` (bundled FTS5) + `notify` + `tiny_http` + `reqwest` + `zip` + `sha2`

## 本地开发与验证

```bash
# 安装前端依赖
npm install

# 运行 Rust 核心引擎单元测试
npm run test:rust

# TypeScript 类型检查
npm run typecheck

# 预打包 JSX 沙箱依赖并启动 Tauri 2 开发窗口
npm run dev

# 生产构建（输出原生安装包）
npm run build
```

> **Windows PowerShell 提示**：若系统 PowerShell 执行策略禁止运行 `.ps1` 脚本，请使用 `npm.cmd`（例如 `npm.cmd run dev`、`npm.cmd run test:rust`）。

## 目录结构

```text
├── scripts/
│   ├── build-jsx-vendor.mjs        # 构建本地 React / lucide-react / sucrase ESM 包
│   └── generate-icons.mjs          # 生成 Tauri 应用图标
├── src-tauri/                      # Tauri 2.x Rust 后端
│   ├── src/
│   │   ├── vault/                  # Sidecar、导入器、分级导出器、文件监听与改名自愈
│   │   ├── indexer/                # 中英文分词器与 rusqlite FTS5 索引
│   │   ├── runtime/                # 本地 *.localhost HTTP 沙箱服务、Bridge SDK 与离线代理
│   │   └── commands.rs             # Tauri IPC 命令暴露
│   ├── Cargo.toml
│   └── tauri.conf.json
├── src/
│   ├── shared/types.ts             # 前后端共享类型契约
│   └── renderer/                   # React + Dockview 多标签分屏工作台 UI
└── sample-vault/                   # 内置示例库（含 HTML、TSX 与 Markdown）
```

## 路线图

详见设计文档 [mica-design-plan.md](./mica-design-plan.md)。
