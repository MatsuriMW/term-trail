# Term Trail（术语查词与跨站思维链）

[English](./README.md) | 简体中文

一款本地优先的 **Chrome Manifest V3** 扩展（Chrome 142+），将**零 DOM 侵入的语境查词**、**确定性 Tab Groups 自动成组**与**跨网站探索思维链（Side Panel）**整合为一条连贯的阅读调研工作流。

- **零侵入宿主 DOM**：基于原生 `CSS.highlights` 绘制 4 层语义高亮，配合 `highlightsFromPoint()` 坐标命中。
- **端侧优先 + BYOK**：Chrome 内置 Gemini Nano 优先，Wikipedia / MDN 免 Key 兜底，可选 BYOK 直连（OpenAI 兼容网关 / Anthropic / Gemini API / 本地 Ollama）；无开发者自有后端服务器。
- **零竞态成组与思维链**：深挖搜索自动编排进 Chrome Tab Groups，并在侧栏沉淀可交互大纲树与分层 SVG DAG。
- **协议**：[MIT](./LICENSE) · **Chrome Web Store**：`v0.1.0` 已提审 · **隐私政策**：[docs/privacy-policy.md](./docs/privacy-policy.md)（[线上地址](https://matsuri.site/legal/term-trail-privacy/)）

---

## 核心特性

### 1. 零 DOM 侵入的 4 层高亮与隔离悬浮卡
- 通用页采用 **Defuddle**（含文本密度门禁与 `IntersectionObserver` 视口懒加载）与浏览器原生 `Intl.Segmenter` 本地预分词。
- 通过 Light DOM `document.adoptedStyleSheets`（旧环境回退 `<style>`）绘制 4 个 `CSS.highlights` 图层，绝不向宿主正文插入 `<span>`，避免破坏 React/Vue/Next.js 水合与虚拟滚动：
  - `term-trail-hl`：常规预标术语（岩蓝点状下划线）。
  - `term-trail-hl-blindspot`：跨会话查询 `≥ 2` 次的未掌握盲区词（朱砂粗实线 + 轻底晕，扫描优先级最高）。
  - `term-trail-hl-note`：经 W3C `TextQuoteSelector`（`exact + prefix + suffix`）回标的历史微注脚。
  - `term-trail-hl-active`：当前已打开悬浮卡所锚定的术语。
- 悬浮释义卡（固定宽 `312px`、全整像素 `px`、禁 `rem`）运行在 WXT `createShadowRootUi` 内，实现双向样式隔离。

### 2. 防误触交互与右键顶级「组内深挖」
- **默认轻点高亮词**触发语境释义（支持卡片内切换「通俗 / 专业」档）。
- **悬停 450ms 预览**：默认关闭（侧栏底部可切换）。
- **划词自动弹卡片**：默认关闭（侧栏底部与设置页双向实时同步）。关闭时仍提供两种低干扰入口：
  - 按住 **`Option / Alt`** 划选 2–24 个字符，临时呼出释义卡。
  - **选中文字后右键 → 顶级菜单「组内深挖「%s」」**（仅注册单条顶级 `selection` 项，避免被 Chrome 折叠进子菜单；自动忽略折叠光标防止误带无关段落语境，并完整保留页面语境与 X/Twitter 推文锚点）。

### 3. 确定性 Tab Groups 成组与默认后置检索词
- 严格执行三步零竞态流程：`tabs.create({ url: 'about:blank' })` → `safeGroupTabs()`（拖拽锁 `150ms * (i+1)` 退避重试，保护 Pinned Tab 与多主题信息流源页）→ `chrome.search.query({ text, tabId })` 调用用户默认搜索引擎。
- **可配置搜索后置词**：所有 `mode: 'search'` 组内深挖（高亮词、划词、右键菜单、侧栏 PDF）在消歧后统一追加后置词（默认 **`什么意思`**，可在设置页修改或清空恢复原词搜索），自动去重且**绝不污染** `term`、Tab Group 标题或思维链标题。

### 4. 跨网站思维链 Side Panel
- 提供**缩进大纲链**（含注脚回标与收获摘录）与**零重叠分层 SVG DAG** 两种视图。
- 支持折叠搜索中转页（Google / Bing / Kagi / DuckDuckGo / Perplexity / 百度 / MDN）与隐藏 `< 3s` 短停留路过页。
- 支持多窗口焦点隔离（`activeFocusByWindow`）、历史思维链全文检索、认知盲区资产管理（`known` 静默与 `≥ 2` 次聚合），点击已关闭节点一键恢复并拉回对应 Tab Group。
- 支持一键导出 **Mermaid 思维链 Markdown** 与 **盲区复习卡草稿**。

### 5. 端侧优先三级 AI 路由与 BYOK
- **L1（免费默认 · 端侧）**：Chrome 内置 Gemini Nano（`LanguageModel` / `Summarizer`），在 Side Panel 窗口上下文中持有热 Session 并由用户点击触发首次下载。
- **L2（免 Key 兜底）**：Wikipedia / MDN 公开摘要 API，结果在本地 IndexedDB（Dexie.js）缓存 7 天。
- **L3（可选强增强 · BYOK）**：按单域 `optional_host_permissions` 直连 OpenAI 兼容网关、Anthropic、Gemini API 或本地 Ollama；API Key 仅存 `chrome.storage.local`，所有外部 `fetch()` 仅在 Background Service Worker 执行，Content Script 无法读取密钥。
- 内置 **AI 收敛总结**（因果脉络、未解悬念、Obsidian 双链）与 **Ask the Trail**（基于当前组内页面摘要/注脚的流式问答与 `[页面标题]` 引用）。

### 6. X (Twitter) 深度适配与本地 PDF 解析
- **X (Twitter) 适配器（`XAdapter`）**：绑定稳定 `data-testid` 语义锚点，捕获阶段精准拦截命中高亮词的整卡跳转，虚拟滚动清理失效 Range，拼接 Quote Tweet / Thread 语境，`x.com/home` 按推文 `scopeId` 分建独立 Tab Group，并合并 `t.co` 302 重定向。
- **本地 PDF 文本层**：在 Side Panel Window 上下文通过本地打包的 `pdf.worker.min.mjs` 提取文本层（零外部 CDN，严守 CSP `script-src 'self'; object-src 'self';`）。需登录态的远端 PDF 按单域动态授权后携带 Cookie 拉流（上限 25 MB）；本地 `file:///*.pdf` 引导用户开启「允许访问文件网址」。

---

## 隐私与权限边界

| 维度 | 权限 / 规则 | 用途 |
| --- | --- | --- |
| 静态 `host_permissions` | `https://*.wikipedia.org/*`、`https://developer.mozilla.org/*` | 本地缓存未命中时发起只读术语摘要查询 |
| 可选 `optional_host_permissions` | `https://*/*`、`http://localhost/*`、`http://127.0.0.1/*` | 用户配置 BYOK 或解析远端 PDF 时按单域手势授权（可随时撤销） |
| 扩展权限 | `tabs`、`tabGroups`、`webNavigation`、`sidePanel`、`search`、`contextMenus`、`storage`、`activeTab` | 成组编排、导航归因、侧栏、默认搜索引擎、单条顶级选中项右键菜单与本地存储 |
| 默认排除域 | `mail.google.com`、`outlook.live.com`、`*.1password.com`、`*.bitwarden.com`、`localhost`、`127.0.0.1` | Content Script `exclude_matches` 与 SW `isExcludedTrailUrl()` 对称拦截（放行本地 `file:///*.pdf`） |
| 最小上下文 | 术语 + `≤ 200` 字前后语境 | 查词绝不上传整页全文或表单内容 |
| 全本地存储 | Dexie.js v2（6 张 IndexedDB 表）+ `chrome.storage.session`（`SessionStateMutex` 串行锁）+ `chrome.storage.local` | 思维链、注脚、盲区统计与 BYOK 密钥均留在用户本机 |

完整隐私政策：[docs/privacy-policy.md](./docs/privacy-policy.md) · 线上地址：https://matsuri.site/legal/term-trail-privacy/

---

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Alt+T` | 切换当前页术语高亮标注 |
| `Alt+Shift+T` | 展开 / 聚焦思维链侧栏 |
| `Option / Alt` + 划词 | 划词开关关闭时，临时呼出 2–24 字术语释义卡 |
| `Escape` | 关闭当前悬浮释义卡 |

---

## 架构与目录结构

```mermaid
flowchart LR
  subgraph Host["宿主网页（零 DOM 修改）"]
    CS["Content Script\nDefuddle / XAdapter / Intl.Segmenter"]
    HL["CSS.highlights\n4 层语义高亮"]
    SD["Shadow DOM 悬浮卡\n312px / 全 px"]
    CS --> HL
    CS --> SD
  end

  subgraph SW["Background Service Worker"]
    MR["message-router / port-handlers"]
    CM["context-menu\n（单条顶级项）"]
    SDD["search-deep-dive\n（消歧 + 后置词）"]
    TG["tab-group-orchestrator"]
    TE["trail-engine\n（归因 + 隐私守卫）"]
    AI["ai/router & deep-router"]
    MR --> SDD
    CM --> SDD
    SDD --> TG
    TG --> TE
    MR --> AI
  end

  subgraph Store["本地双层存储"]
    SS["chrome.storage.session\n（SessionStateMutex）"]
    IDB["IndexedDB (Dexie v2)\n6 张表"]
    LOC["chrome.storage.local\n（密钥与交互偏好）"]
  end

  subgraph UI["扩展页面"]
    SP["Side Panel\n大纲 / SVG DAG / PDF / Nano 宿主桥"]
    OPT["Options\n双槽 BYOK / 单域授权 / 用量统计"]
  end

  CS <--> MR
  SW <--> SS
  SW <--> IDB
  SW <--> LOC
  SW <--> UI
```

```text
term-trail/
├── .github/workflows/ci.yml        # GitHub Actions ubuntu-latest CI + gitleaks
├── .agents/skills/verify/SKILL.md  # 统一验证入口说明
├── docs/
│   ├── technical-spec.md           # 完整技术规格（v2.3）
│   ├── privacy-policy.md           # Chrome Web Store 隐私政策
│   └── prototype/                  # 零依赖可交互设计原型
├── scripts/
│   ├── verify-loop.mjs             # diff 路由验证器（verify-loop-ops v3）
│   ├── verify-loop.test.mjs        # verify-loop 与纯 Node ZIP 解析单测
│   ├── audit-release-zip.mjs       # 纯 Node 发布包审计（零 unzip 依赖）
│   ├── e2e-chrome-smoke.mjs        # 真实 Chrome CDP 冒烟测试（DAG/回标/PDF/划词/右键）
│   └── check-staged-files.mjs      # staged 大文件门禁（> 1024 KB）
└── extension/
    ├── wxt.config.ts               # MV3 清单、最小权限与本地 pdf.worker.min.mjs
    ├── public/icon/{16,32,48,128}.png
    ├── src/
    │   ├── entrypoints/            # WXT 入口：background、content、sidepanel、options
    │   ├── background/             # context-menu、message-router、port-handlers、search-deep-dive、tab-group-orchestrator、trail-engine
    │   ├── content/                # term-card-ui（312px px-only Shadow DOM 浮卡）
    │   ├── sidepanel/              # nano-bridge、pdf-panel、graph-view、outline-view、mastery-view
    │   ├── ai/                     # slot-runner、router、deep-router、prompts、settings-store、origin-permissions、sse-parser、providers/*
    │   ├── adapters/               # registry、generic（Defuddle）、x-twitter、pdf（动态 pdfjs-dist）
    │   └── shared/                 # constants、interaction-prefs、models、db、highlight-style、term-scanner、text-quote-anchor、trail-graph、trail-search、mastery、export-markdown、url-utils、privacy
    └── tests/                      # 19 个单测、fuzz 与 manifest 守卫套件
```

---

## 本地开发与加载

环境要求：**Node.js 24+**、**Google Chrome 142+**。

```sh
npm --prefix extension ci
npm run build
```

打开 `chrome://extensions` → 开启「开发者模式」→ 加载已解压的扩展程序：`extension/.output/chrome-mv3`。

## 验证命令

```sh
# diff 路由内循环
npm run verify:fast

# 8 步全量闭环（verify-loop 单测、typecheck、build、vitest、fuzz、wxt zip、纯 Node 发布包审计、diff 空白检查）
npm run verify:full

# 真实 Chrome CDP 端到端冒烟测试
npm run test:e2e:chrome

# 确定性核心 Fuzz 测试
FUZZ_SEED=20261228 FUZZ_ITERS=200 npm run test:fuzz
```

每次 `npm run verify:full` 都会自动构建 Chrome 发布包并经纯 Node `scripts/audit-release-zip.mjs` 审计（最小 `host_permissions`、严格 CSP、本地 `pdf.worker.min.mjs`、`128px` 图标、Content Script CSS 零 `rem`、零 CDN、零 `.map`/`.env`、零个人路径、零敏感串泄漏）。

---

## 文档与许可

- [落地技术方案（v2.3）](./docs/technical-spec.md)
- [隐私政策](./docs/privacy-policy.md)
- [MIT License](./LICENSE) © 2026 MatsuriMW
