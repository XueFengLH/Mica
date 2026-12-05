# Mica（云母）

> **Local-First 的交互式 HTML 知识库（Artifact Vault）** —— 专为 Claude Artifacts、Gemini Canvas、ChatGPT 等 AI 生成的单文件交互网页资料设计：原件零污染、透明离线固化、伴随 Markdown 笔记与双链全文检索。

## 核心特性（Phase 1a MVP）

- **原件零污染 + Sidecar 伴生架构**
  - 原始 `.html` 文件保持完全纯净，随时可用普通浏览器直接打开。
  - 元数据、标签、Prompt 来源、自动探测特征与学习交互进度（`state`）保存在同级 `*.mica.json`；专属笔记保存在 `*.note.md`。
  - 支持外部文件管理器重命名/移动后的 **SHA-256 指纹自愈迁移**，自动跟随迁徙 Sidecar 与伴随笔记。
- **透明离线固化代理（`AssetCacheProxy`）**
  - 通过自定义协议与网络拦截将外部 CDN / ESM / 字体资源按 SHA-256 内容哈希全局去重缓存至 `.mica/assets/`。
  - 支持 **联网并缓存 / 严格离线 / 仅白名单** 三档网络策略切换与实时状态徽章。
- **安全沙箱 + `mica-bridge.js` 非侵入交互**
  - 每篇文档运行于独立 Origin（`mica-doc://<docId>/`）沙箱 `<iframe>`，完全隔离 `localStorage` 并防跨域/主进程访问。
  - 同步 `localStorage` 预水合代理，完整保留教程中的 Checklist、测验题与滑块参数。
  - 实时提取 `h1~h6` 智能大纲并支持点击平滑跳转；内置 `75% / 90% / 100% / 125%` 缩放与 **原稿 / 柔和暗化 / 智能深色** 三档视觉模式。
- **中文全文检索与伴随笔记双链**
  - 基于 WASM SQLite (`node-sqlite3-wasm`) + FTS5 + 内置 `Intl.Segmenter` 中文分词，零原生 C++ 编译依赖，支持 `Ctrl+K` / `Ctrl+P` 秒级检索正文、伴随笔记、标签与 Prompt。
  - 集成 CodeMirror 6 Markdown 编辑器，支持 `[[双链]]` 跳转与反向链接列表，并兼容普通 `.md` 文件。
- **多通道导入与画廊视图**
  - 支持一键粘贴 AI HTML 源码（自动提取标题与交互特征）、文件导入对话框、全局拖放 `.html/.md` 文件及缩略图画廊卡片视图。

## 技术栈

- **桌面端框架**：Electron + `electron-vite` + React 19 + TypeScript + Tailwind CSS v4
- **编辑器与状态**：CodeMirror 6 + Zustand + Lucide Icons
- **本地引擎**：`node-sqlite3-wasm` (SQLite FTS5) + `Intl.Segmenter` + `parse5` + `chokidar`

## 本地开发与验证

```bash
# 安装依赖
npm install

# 启动开发环境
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
├── src/
│   ├── shared/types.ts             # 共享类型与 Sidecar / IPC 数据契约
│   ├── main/
│   │   ├── vault/                  # Sidecar 管理、导入器、文件监听与改名自愈
│   │   ├── indexer/                # Intl.Segmenter 分词、WASM FTS5 索引与离屏提取
│   │   ├── runtime/                # mica-doc:// 协议、mica-bridge.js 与透明离线代理
│   │   └── ipc/                    # Electron 主进程 IPC 处理器
│   ├── preload/                    # 安全上下文桥接 API (window.mica)
│   └── renderer/                   # React 工作台 UI（文件树、画廊、阅读器、笔记、搜索）
├── sample-vault/                   # 内置示例库（开箱即用）
└── tests/                          # Vitest 单元测试套件
```

## 路线图

详见设计文档 [mica-design-plan.md](./mica-design-plan.md)。
