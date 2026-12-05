# Mica（云母）— 面向 AI 生成 HTML 资料的本地优先知识库设计方案

> **定位**：Local-First 的交互式 HTML 知识库（Artifact Vault）——本地文件零锁定、自动离线固化、非侵入式批注与双链知识网络。

---

## 一、产品命名方案

Obsidian（黑曜石）用**矿石/材质意象**传达了「本地、坚固、纯文本知识库」的气质。面向「AI 生成的交互式 HTML 资料」，候选命名方案如下：

| 候选名称 | 中文名 | 命名隐喻与气质 | 推荐理由 |
| :--- | :--- | :--- | :--- |
| **Mica**（主推） | **云母** | 黑曜石是深邃坚硬的整块岩石（纯文本）；**云母是层叠、半透明的晶体薄片** | 完美致敬 Obsidian 的矿石系命名，同时隐喻「HTML 交互层 + 非侵入批注层 + 伴随笔记层」的多层架构，辨识度极高 |
| **Amber**（主推） | **琥珀** | 将易逝的瞬间永久封存 | 精准对应核心卖点——把依赖外网 CDN、散落在对话里的 AI HTML **永久离线封存**，随时查阅交互 |
| **Vitra** | **琉璃** | 源自拉丁语 *vitrum*（玻璃） | 强调每个 HTML 页面都是一扇独立、精美、可视化且可交互的透明展窗 |
| **LiveFolio** | **活页** | Living + Folio（对开页/画册） | 强调 AI 教程不是死板的静态 PDF，而是可以点击、演算、串联的「活页知识册」 |
| **HyperVault** | **超文本库** | HyperText (HTML) + Vault (知识库) | 最直白极客，一眼看懂是「HTML 版的 Obsidian Vault」，适合开源社区传播 |

> **首推组合**：**Mica（云母）**（偏产品格调、延展性强）或 **Amber（琥珀）**（偏「永久离线收藏 AI 产出」的心智）。下文方案暂以 **Mica** 作为代称。

---

## 二、背景与核心痛点

当前通过 Claude Artifacts、Gemini Canvas、ChatGPT 等生成的 HTML 资料/教程，往往自带交互图表、动画演示、代码演练场和测验题，体验远超静态 Markdown，但管理方式仍停留在「下载文件夹 + 浏览器双击」阶段。

核心痛点集中在四个方面：

1. **外链脆弱**：AI 极爱引入 Tailwind CDN、Chart.js、KaTeX、Mermaid、Google Fonts 等外部资源，一旦断网或 CDN 变动，页面就会崩坏。
2. **难以批注与沉淀**：不像 Markdown 可以随手改写，直接修改 AI 生成的几百行 HTML + Tailwind 来记笔记成本极高。
3. **信息孤岛**：文件散落各处，无法跨 HTML 全文检索、建立双向链接或形成知识图谱。
4. **版本爆炸**：与 AI 多轮迭代出 `v1.html`、`v2.html`、`final.html`，难以对比差异或保留历史批注。

---

## 三、核心产品设计方案

### 1. 本地优先存储架构（原件零污染 + Sidecar 伴生模式）

延续 Obsidian「数据完全归用户所有、不锁死在私有数据库」的核心哲学，针对 HTML 采用 **原件 + Sidecar 伴生文件** 设计：

```text
MyKnowledgeVault/
├── .mica/
│   ├── cache/                          # 可丢弃/可全量重建的本地缓存（建议加入 .gitignore）
│   │   ├── index.db                    # SQLite + FTS5 全文索引 + 双链图谱 + 可选向量索引
│   │   └── thumbnails/                 # 页面首屏缩略图缓存
│   ├── assets/                         # 持久离线资产（不可变、按内容哈希去重，可随库同步）
│   │   ├── url-index.json              # URL -> contentHash / 重定向 / Content-Type 映射表
│   │   └── <sha256>                    # 本地化的 CDN / ESM / 字体资源实体
│   └── history/                        # 历史版本归档快照（v1 / v2 / v3）
├── MachineLearning/
│   ├── Attention机制交互图解.html       # 原始 HTML，保持纯净，离开软件双击浏览器也能打开
│   ├── Attention机制交互图解.mica.json  # Sidecar：标签、高亮锚点、批注、Prompt 来源、交互状态(state)、文件指纹(sha256)
│   ├── Attention机制交互图解.note.md    # 可选：与该 HTML 绑定的个人 Markdown 伴随笔记
│   └── 深度学习总纲.md                  # 原生兼容普通 Markdown，可与 HTML 自由互链
```

- **天然支持自由同步**：所有数据均为普通文件夹下的纯文本、JSON 与 HTML，`.mica/cache/` 可安全忽略重建，`.mica/assets/` 与 `.mica.json`（含学习进度 `state` 与 `sha256` 指纹）可借助 Git、iCloud、OneDrive、Syncthing 跨端同步，并支持外部改名/移动自动自愈迁移。
- **分级导出能力**：支持导出**轻量自包含单文件 `.html`**（内联静态脚本/样式/图片），或**完整离线 `.zip` 归档包**（完整保留动态 ESM 与字体切片）。

### 2. 专为 AI 打造的「导入与离线固化」流水线

- **多通道极速捕获**：
  - **拖入 / 目录监听**：拖拽文件、批量导入文件夹，或自动监控下载目录捕获新生成的 HTML。
  - **一键粘贴源码**：直接复制 AI 对话中的 `<!DOCTYPE html>...` 代码，软件自动识别 `<title>` 命名入库。
  - **浏览器扩展（Clipper）**：一键从 Claude / Gemini / ChatGPT 抓取生成的 HTML 成品，并**顺带保存当时提问的 Prompt 与模型信息**。
- **全自动离线固化（Asset Localization）**：
  - 在独立沙箱 Session 中通过 `protocol.handle('https', ...)` 拦截外链请求（内部转发使用 `bypassCustomProtocolHandlers: true` 与 `redirect: 'manual'` 避免死循环并保持 `esm.sh` 相对路径语义），将下载资源按内容哈希去重写入 `.mica/assets/`，并在 `url-index.json` 中记录 `URL -> contentHash / status / headers` 映射，确保断网时 100% 还原交互。
- **三合一后台静默渲染管线**：
  - 先用 `parse5` 做静态快速抽取实现导入即秒搜；再通过隐藏离屏窗口静默渲染一次页面，解决 React/Vue 单文件空壳 HTML 问题，同时完成**动态正文/大纲回写 FTS5、ESM/字体切片预热缓存、首屏缩略图截取**；自动检测页面特征打标（`含图表`、`数学公式`、`可交互`、`SVG矢量`）。

### 3. 安全沙箱 + 非侵入交互层（Bridge SDK）

在不修改原始 HTML 文件的前提下，通过本地自定义协议（如 `mica-doc://<doc-id>/`）加载页面，并在加载阶段动态注入轻量的桥接脚本（`mica-bridge.js`），提供以下核心能力：

1. **划词高亮与行内批注**：选中 HTML 内任意文字，弹出悬浮工具栏支持多色高亮、写批注、提取引用、插入 `[[双链]]`。高亮渲染优先采用 **CSS Custom Highlight API（`CSS.highlights`）** 实现零 DOM 节点侵入，避免破坏 React/Vue 虚拟 DOM；批注数据保存在 `.mica.json`，原 HTML 零污染。
2. **智能大纲同步**：自动解析标题层级，在右侧边栏生成可点击跳转的 Outline 目录。
3. **交互状态持久化**：针对 AI 教程中常见的 Checklist 勾选、模拟测验答题与自定义参数滑块，桥接层在页面脚本执行前从 `.mica.json` 的 `state` 字段预水合内存代理，同步响应原页面 `localStorage` 读写并防抖落盘，再次打开时完整保留上次学习进度。
4. **伴随笔记分屏（Side-by-Side Note）**：一键在右侧滑出该 HTML 专属的 `.note.md` 编辑器，边操作左侧交互教程，边在右侧用 Markdown 记笔记、摘录高亮、关联其他概念。
5. **概念悬浮预览**：支持开启「库内术语自动识别」，HTML 正文中出现已有文档标题时呈现轻量虚线下划线，悬停即可弹出预览卡片。
6. **源码热修模式**：当 AI 生成的 HTML 存在小 Bug（如按钮无响应、文字错误）时，可一键切出分屏源码编辑器实时修改并热重载。

### 4. 类 Obsidian 知识管理与可视化视图

- **自由工作区**：多标签页 + 任意横纵分屏（例如左屏开 A 教程、右屏开 B 教程对比或开伴随笔记）。
- **双向链接与知识图谱**：HTML 与 HTML、HTML 与 Markdown 之间通过 `[[文档名]]` 或 `[[文档名#章节]]` 自由互链；图谱节点悬停可预览页面缩略图，并支持按标签、主题、掌握程度着色。
- **画廊/卡片墙视图（Gallery View）**：AI HTML 视觉丰富，除文件树外提供类似 Eagle / Notion Gallery 的缩略图卡片墙视图，浏览教程库更直观。
- **AI 版本迭代管理**：支持将新生成的 HTML「作为新版本覆盖导入」，自动归档旧版，支持一键切换 `v1 / v2 / v3` 或双栏并排对比，同时自动尝试迁移旧版批注。
- **无限白板（Canvas）**：类似 Obsidian Canvas，将多个交互式 HTML 卡片与 Markdown 便签拖入同一画布连线，编排成完整的「学习路线图（Learning Roadmap）」。
- **全局命令面板与极速搜索（`Ctrl+K` / `Ctrl+P`）**：同时检索 HTML 正文、批注、伴随笔记和 Prompt 原文，点击结果直接打开并高亮滚动到对应段落。

---

## 四、技术架构与选型建议

### 1. 系统分层架构

```text
+-----------------------------------------------------------------------+
|                       Workspace UI (React + TS)                       |
|  [文件树/画廊]  [Dockview 多标签分屏]  [大纲/反链/批注/属性]  [图谱/白板]  |
+----------------------------------+------------------------------------+
                                   | IPC / postMessage Bridge
+----------------------------------v------------------------------------+
|                      Sandboxed HTML Runtime                           |
| **独立 Origin 沙箱** (`http://<docId>.localhost:<port>/`) + 注入 `mica-bridge.js` |
+----------------------------------+------------------------------------+
                                   | Custom Protocol Intercept
+----------------------------------v------------------------------------+
|                         Core Engine (Local)                           |
|  [导入与离线缓存器]  [HTML/JSX 解析器]  [rusqlite FTS5 + 关系索引]  [notify监听] |
+----------------------------------+------------------------------------+
                                   |
+----------------------------------v------------------------------------+
|                Local Vault Directory (普通文件系统)                     |
|           *.html  |  *.mica.json  |  *.md  |  .mica/cache             |
+-----------------------------------------------------------------------+
```

### 2. 桌面框架选型权衡

| 维度 | 方案 A：Electron（推荐 MVP 优先） | 方案 B：Tauri 2.x（追求极致轻量） |
| :--- | :--- | :--- |
| **渲染一致性** | **极佳**（内置统一 Chromium，复杂 CSS / WebGL / Canvas 教程跨平台零差异） | 依赖系统 WebView（Windows WebView2 / macOS WKWebView），存在细微差异 |
| **沙箱与网络拦截** | `WebContentsView` / `session.protocol.handle` 成熟稳定，进程级防卡死与离线代理易实现 | 支持自定义协议，但拦截二级动态请求与隔离进程崩溃的跨平台细节较多 |
| **性能与体积** | 安装包 ~120MB，多开重度页面内存偏高 | 安装包 ~15MB，Rust 后端处理全文解析与文件监听速度极快 |
| **适用建议** | Obsidian 同源架构，**适合快速构建高稳定性桌面产品** | 有 Rust 经验、看重极致体积或规划移动端（iOS/Android）同构时优先选择 |

### 3. 核心技术栈清单

- **桌面端与前端**：**Tauri 2.x**（Rust 后端 + 系统 WebView2 / WKWebView，已全面采用）+ Vite + React 19 + TypeScript + Tailwind CSS v4
- **多标签/分屏布局引擎**：`Dockview`（原生支持 VS Code / Obsidian 级自由拖拽分屏）
- **伴随笔记 & HTML 源码编辑器**：`CodeMirror 6`（Obsidian 同款，轻量且可扩展 Markdown Live Preview）
- **知识图谱 & 白板**：`Sigma.js` 或 `Cytoscape.js`（图谱）+ `React Flow`（无限白板）
- **本地索引与搜索**：Rust `rusqlite`（`bundled` SQLite + `FTS5` + `BM25`）+ 中英文双字切分；进阶可加向量索引支持本地语义检索
- **沙箱与离线缓存**：嵌入式本地服务（`tiny_http` + `http://<docId>.localhost:<port>/` 独立 Origin）+ HTML/CSS/Fetch 外链透明代理重写（`.mica/assets/`）+ 本地预打包 `sucrase.mjs` / `react.mjs` 驱动 `.jsx/.tsx` 离线运行

---

## 五、关键技术难点与应对方案

1. **动态 CDN 资源离线化（Tailwind CDN / ESM / 字体切片）**
   - **难点**：静态解析 HTML 源码只能捕获显式 `<script src>`，无法捕获运行时动态 `import()` 或 CSS 内嵌套加载的 `.woff2` 字体。
   - **方案**：在自定义协议/网络拦截层实现 **Transparent Cache Proxy**——首次打开文档时放行外部静态资源请求并按 URL 哈希落盘缓存，后续请求直接命中本地磁盘；同时提供「严格离线模式 / 联网并缓存 / 仅放行白名单」三档隐私开关。
2. **动态 DOM 的批注高亮恢复**
   - **难点**：许多 AI HTML 采用 React/Vue/JS 动态渲染 DOM，`DOMContentLoaded` 时正文尚未生成；单纯用 XPath 定位高亮易因源码微调而错位。
   - **方案**：采用 W3C Web Annotation 标准，结合 `TextQuoteSelector`（高亮正文 + 前后上下文锚点）与 `MutationObserver` 防抖机制，待 DOM 稳定后模糊匹配恢复高亮。
3. **安全隔离**
   - **难点**：原始 HTML 内含任意 JS，严禁其接触本地文件系统或主进程权限。
   - **方案**：为每篇文档分配独立自定义 Origin（`mica-doc://<doc-id>/`），彻底隔离文档间的 `Cookie`/`localStorage`；禁用 Node 集成，文档与宿主仅通过受限 `postMessage` 白名单通信；借助独立渲染进程防止单个死循环页面拖垮主应用。
4. **深色模式适配冲突**
   - **难点**：各 AI HTML 配色风格不统一，强行注入全局深色 CSS 容易破坏图表配色或原自带深色主题。
   - **方案**：提供页面级三档视觉模式——**原稿样式（默认）** / **柔和暗化（仅降亮护眼）** / **智能深色覆写**，按单篇文档记忆用户选择。

---

## 六、分阶段落地路线图

### Phase 1a：核心闭环 MVP（第 1–2 周）
- Vault 目录管理、文件树 + 缩略图画廊基础视图、Sidecar 外部改名/移动自愈。
- 拖拽 / 粘贴 HTML 源码导入 + 透明离线缓存代理（三档网络模式 + 状态可见化）。
- 跨 Origin `<iframe sandbox>` 安全预览（缩放控制 + 三档深色模式）+ 自动大纲提取 + 交互状态持久化。
- 中文全文搜索（`Intl.Segmenter` + SQLite FTS5）与 CodeMirror 6 伴随 Markdown 笔记（支持 `[[双链]]` 与反链）。

### Phase 1b：视图增强与多形态支持（第 3–4 周）
- `Dockview` 多标签自由拖拽分屏与工作区布局持久化。
- 内置轻量 React 沙箱壳，直接支持 `.jsx` / `.tsx`（Claude/Gemini React Artifact）离线导入运行。
- 完善标签筛选视图、分级离线导出（自包含 HTML / ZIP 包）与全局快捷键优化。

### Phase 2：深度知识网络与学习体验（4–6 周）
- `mica-bridge.js` 划词高亮、行内批注与交互状态持久化。
- 双向链接面板、反向链接、悬浮预览、知识图谱视图。
- 版本历史切换对比 + 内置源码热修模式。

### Phase 3：AI 工作流闭环与生态扩展（长期）
- 浏览器采集插件（一键从主流 AI 对话捕获 HTML + Prompt）。
- **AI 局部修补（DOM Patch）**：在页面上点选不满意的交互块，直接调用 LLM 局部改写对应代码并保存为新版本。
- 无限白板 Canvas、间隔复习提醒（支持导出 Anki 卡片）、开放插件 API。
