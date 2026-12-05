# Mica（云母）

> **Local-First 的交互式 HTML / React Artifact 知识库（Artifact Vault）** —— 专为 Claude Artifacts、Gemini Canvas、ChatGPT 等 AI 生成的单文件交互网页与 React 组件设计：原件零污染、透明离线固化、多标签分屏与双链全文检索。

## 核心特性（Phase 1a + Phase 1b）

- **原件零污染 + Sidecar 与改名自愈**
  - 原始 `.html` / `.jsx` / `.tsx` 文件保持完全纯净，随时可用外部工具打开。
  - 元数据、标签、Prompt 来源、自动探测特征与学习交互进度（`state`）保存在同级 `*.mica.json`；专属笔记保存在 `*.note.md`。
  - 支持外部文件管理器重命名/移动后的 **SHA-256 指纹自愈迁移**，自动跟随迁徙 Sidecar 与伴随笔记。
- **内置轻量 React JSX / TSX 离线沙箱**
  - 支持直接拖入、导入或粘贴 Claude / Gemini 生成的 `.jsx` / `.tsx` 组件，无需用户手动配置构建工具。
  - 通过 `sucrase` 实时转译、本地预打包 `react` / `react-dom/client` / `lucide-react` 单例 ESM（`resources/jsx-vendor/`），其余第三方依赖自动走 `esm.sh` + 透明离线缓存。
- **`Dockview` 多标签自由拖拽分屏与布局持久化**
  - 支持多标签页、任意横纵拖拽分屏（或 `Ctrl+点击` / 悬停按钮在右侧分屏打开）、每标签页独立文档与伴随笔记视图，布局自动持久化至 `.mica/cache/workspace-layout.json`。
- **透明离线固化代理（`AssetCacheProxy`）与分级导出**
  - 通过自定义协议与网络拦截将外部 CDN / ESM / 字体资源按 SHA-256 内容哈希全局去重缓存至 `.mica/assets/`。
  - 支持 **联网并缓存 / 严格离线 / 仅白名单** 三档网络策略切换与实时统计徽章。
  - 支持 **导出自包含单文件 `.html`**（内联缓存 JS / CSS / CSS 内嵌字体 / 图片与元信息）及 **导出完整离线 `.zip` 归档包**。
- **中文全文检索、画廊多维筛选与伴随笔记双链**
  - 基于 WASM SQLite (`node-sqlite3-wasm`) + FTS5 + 内置 `Intl.Segmenter` 中文分词（零原生 C++ 编译依赖）。
  - 画廊支持按类型（HTML / React JSX / Markdown）、自动特征（`React组件`、`可交互`、`含图表`、`数学公式`、`SVG矢量`）、多标签交集与关键词快速筛选。
  - 集成 CodeMirror 6 Markdown 编辑器，支持 `[[双链]]` 跳转与反向链接列表。

## 快捷键

- `Ctrl+K` / `Ctrl+P`：打开全局全文检索
- `Ctrl+Shift+V`：粘贴 HTML 或 React JSX/TSX 源码入库
- `Ctrl+G`：打开 / 聚焦知识库画廊标签页
- `Ctrl+B`：折叠 / 展开左侧边栏
- `Ctrl+W`：关闭当前活动标签页
- `Ctrl+点击` 侧边栏或画廊卡片：在右侧分屏打开

## 技术栈

- **桌面端框架**：Electron + `electron-vite` + React 19 + TypeScript + Tailwind CSS v4
- **分屏与编辑器**：`dockview-react` + CodeMirror 6 + Zustand + Lucide Icons
- **本地引擎**：`node-sqlite3-wasm` (SQLite FTS5) + `Intl.Segmenter` + `parse5` + `sucrase` + `fflate` + `chokidar`

## 本地开发与验证

```bash
# 安装依赖
npm install

# 预打包本地 JSX 沙箱依赖并启动开发环境
npm run dev

# 运行单元测试
npm test

# TypeScript 类型检查
npm run typecheck

# 生产构建（输出到 out/）
npm run build
```

> **Windows PowerShell 提示**：若系统 PowerShell 执行策略禁止运行 `.ps1` 脚本，请使用 `npm.cmd`（例如 `npm.cmd run dev`、`npm.cmd test`）。

## 目录结构

```text
├── scripts/
│   └── build-jsx-vendor.mjs        # 构建本地 React / lucide-react ESM 单例包
├── src/
│   ├── shared/types.ts             # 共享类型与 Sidecar / IPC 数据契约
│   ├── main/
│   │   ├── vault/                  # Sidecar、导入器、分级导出器、文件监听与改名自愈
│   │   ├── indexer/                # Intl.Segmenter 分词、WASM FTS5 索引与离屏提取
│   │   ├── runtime/                # mica-doc:// 协议、JSX 沙箱、mica-bridge.js 与离线代理
│   │   └── ipc/                    # Electron 主进程 IPC 处理器
│   ├── preload/                    # 安全上下文桥接 API (window.mica)
│   └── renderer/                   # Dockview 多标签分屏工作台 UI
├── sample-vault/                   # 内置示例库（含 HTML、TSX 与 Markdown）
└── tests/                          # Vitest 单元测试套件
```

## 路线图

详见设计文档 [mica-design-plan.md](./mica-design-plan.md)。
