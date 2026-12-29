# 术语探索思维链 Chrome 插件（Term Trail）落地技术方案

> 说明：本文为公开架构设计参考；贡献规范、冻结边界与 PR 审查入口以根目录 [CONTRIBUTING.md](../CONTRIBUTING.md) 为准。
> 版本：v2.3 · 2026-12-29（开源公开基线、右键顶级深挖、划词防误触与后置检索词全量对齐版）
> 环境基线：本机实测 `Google Chrome 159.0.8154.113`（macOS）· `Node v24.12.0` · `WXT 0.21.5` · `TypeScript 5.9.3` · `pdfjs-dist 5.4.624`
> 目标：把 **Wiseone 式术语预标与信源**、**X (Twitter) 深度适配**、**BYOK 隐私直连与思维链增强 AI**、**Chrome 原生 Tab Groups 自动成组**、**PDF 本地文本层**、**认知盲区资产** 与 **跨网站浏览思维链（Side Panel）** 打通为一条完整可验证的 Manifest V3 工程方案。

---

## 0. 成熟参考方案与避坑基线

### 0.1 成熟参考方案与可复用开源底座

不重复造轮子，按 7 个核心子模块明确「直接复用 / 借鉴 / 超越」策略：

| 子模块 | 成熟方案 / 开源项目 | 定位与特点 | 本项目取舍 |
| --- | --- | --- | --- |
| **扩展工程框架** | **WXT**（对比 Plasmo / CRXJS） | Vite 驱动、文件路由自动生成 Side Panel、内置 `createShadowRootUi` 样式隔离、HMR 活跃（CRXJS 维护放缓） | **直接采用** |
| **现代正文抽取** | **Defuddle**（Obsidian Web Clipper 引擎） | 相比保守老旧的 `@mozilla/readability`，保留代码块/公式/脚注与 `schema.org` 元数据，更适应 SPA | **通用页直接采用** |
| **文本持久化锚定** | **Hypothesis / W3C Web Annotation Data Model** | `TextQuoteSelector`（`exact + prefix + suffix`）与 `TextPositionSelector`，网页微调后仍能精准回标 | **借鉴算法 + 改用 `CSS.highlights` 渲染** |
| **页内点查与 PDF** | **Wiseone** | Focus 预标复杂实体/专名、悬浮卡附权威信源、文本密度门禁、内置 PDF 文本层支持（`pdfjs-dist`） | **吸收前半程体验，替代 `<span>` 注入与强制云端** |
| **标签树 / 思维链 DAG** | `provenance-graph/tab-dag`、`jwt625/TabTreeTracker`、`tumuyan/Tree-Style-History`、`xingtanzjr/Tree-Style-Tab`、`lawand.io / Tree of Tabs` | 将浏览历史映射为父子来源树/DAG，Side Panel 垂直树镜像原生 Tab Groups | **借鉴拓扑与侧栏编排，叠加“语义触发意图边”超越纯 URL 树** |
| **自动成组编排** | `Tabius`、`nitzanpap/auto-tab-groups`、`metaory/smart-tab-groups` | 按 opener 归组、尊重手动组、折叠非活跃组、持久化分组配色 | **借鉴防干扰边界规则** |
| **本地分词与存储** | Chrome 原生 `Intl.Segmenter` + **Dexie.js** | 零包体积中英文预分词；强类型 IndexedDB 索引与事务 | **直接采用** |

### 0.2 Wiseone 实坑避雷对照（固化为工程红线）

Wiseone 无公开代码级工程博客，以下 6 项综合自其创始人访谈与 Reddit / Chrome Web Store 真实高频用户反馈，直接转化为本项目硬纪律：

| Wiseone 踩过的坑 | 真实症状（社区高频反馈） | 本项目工程规避红线 |
| --- | --- | --- |
| **1. `<span>` 改宿主 DOM + 全页扫描** | 超长文章/PDF 卡顿，重度动态网站排版抖动，且至今不原生支持 X 信息流 | 视口懒加载（`IntersectionObserver`）+ 原生 `CSS.highlights` 零 DOM 侵入 + `XAdapter` |
| **2. 悬停即弹 + 页面常驻浮标** | 鼠标滚动路过频繁误触弹窗遮挡正文，浮标在杂乱网站显挤 | 默认**轻点触发**（`450ms` 延迟悬停作可选开关），控制入口收进工具栏与 Side Panel |
| **3. 全文上传自家云端（隐私黑盒）** | 社区对比帖中隐私评分偏低，内网/私密文档不敢开启 | **端侧 Gemini Nano 优先 + BYOK 直连用户模型（无中转服务器）** + 仅传「术语 + 200 字语境」 |
| **4. 免费额度墙太紧** | 商店差评重灾区：日常轻度查词频繁撞订阅墙，打断阅读心流 | 端侧 Nano + Wiki/MDN 免费本地缓存 + BYOK 按量直付，不做人为次数墙 |
| **5. 专业词过度简化 & Cross-check 跑偏** | 学术/工程词解释过泛，小众技术帖容易拉出无关大众新闻 | 释义卡支持切换「通俗 / 专业」档；深挖搜索直接走用户默认搜索引擎（`chrome.search.query`）并自动成组 |
| **6. 只管单页，不管跳出去之后** | 查完点开 8 个外链后标签散落一地，忘了推理过程 | 用 **Tab Group 自动成组 + 跨网站思维链** 接棒后半程 |

---

## 1. 目标定位与 Chrome 现状基线矩阵

推荐将插件的 **`minimum_chrome_version` 设为 `"142"`**（若需向下兼容到 Chrome 140，仅需对 `chrome.sidePanel.onClosed` 做能力探测降级）。

| 能力 / API | Chrome 支持现状 | 本机与工程约束 | 降级 / 规避策略 |
| --- | --- | --- | --- |
| **`CSS.highlights` + `highlightsFromPoint(x, y)`** | Chrome 140+ 原生 Shipped（常规 DOM 与 Shadow DOM 均支持） | 零 DOM 侵入绘制术语点状下划线，直接按坐标命中 Custom Highlight | 仅在旧浏览器或特殊节点上用 `Range.getClientRects()` 回退命中 |
| **`chrome.sidePanel.open()`** | Chrome 116+ | 严格要求 **user gesture**。从 Content Script 发消息给 Service Worker 时，消息监听回调内**必须零 `await` 同步调用 `open()`** | 禁止在 `open()` 之前 `await` storage 或 `setOptions`；异步配置放 `open()` 之后或并发执行 |
| **`chrome.sidePanel.close()` / `getLayout()`** | Chrome 140+ | 原生控制侧栏开关与布局探测 | 通过 `typeof chrome.sidePanel.close === 'function'` 探测 |
| **`chrome.sidePanel.onOpened` / `onClosed`** | Chrome 142+（Chrome 145+ 优化全局/标签页级回退） | 可直接同步侧栏开关态，不再依赖 `runtime.connect` 端口断开 hack | Chrome 140–141 可选保留轻量 `Port.onDisconnect` 监听 |
| **`chrome.search.query({ text, tabId })`** | Chrome 96+（MV3 返回 Promise） | 直接调用用户默认搜索引擎（Google / Kagi / Bing / Perplexity / 百度等）；`tabId` 与 `disposition` **互斥** | 严禁硬编码搜索引擎 URL；若未来允许自定义参考源（如 MDN/Wiki）走独立 URL 模板 |
| **`chrome.tabs.group()` + `chrome.tabGroups`** | 9 色枚举（`grey/blue/red/yellow/green/pink/purple/cyan/orange`），Chrome 137+ 新增 `shared: boolean` | Tab Group ID 仅在当前浏览器会话有效；原生 Saved Tab Groups / 共享组同步可能改变或移除运行时组 ID | **持久主键与 `tabId / groupId` 解耦**；组被移除时只清活跃绑定，不删思维链记录 |
| **Built-in AI：`Summarizer` API** | Chrome 138+ 桌面稳定版 | 需 Win 10+/macOS 13+/Linux、≥22 GB 可用磁盘、≥4 GB 显存；无可用模型时返回非 `"available"` | 仅在可用时调用；否则回退至规则摘要或用户配置的 BYOK LLM |
| **Built-in AI：`LanguageModel` Prompt API** | Chrome Extensions 广泛可用；Chrome 148+ 支持结构化 JSON Schema 约束与多模态输入 | `availability()` 返回 `"available" \| "downloadable" \| "downloading" \| "unavailable"`；`"downloadable"` 时首次 `create()` **必须在可见扩展页面用户点击手势内触发**，后台静默触发抛 `NotAllowedError` | 三级引擎：端侧 Gemini Nano → Wikipedia/MDN 公开摘要 → BYOK（OpenAI 兼容 / 本地 Ollama） |
| **MV3 Service Worker 生命周期** | 约 30 秒空闲自动终止 | 内存变量随时清空，长轮询或内存中 `Map` 不可靠 | 运行态热映射全部存 **`chrome.storage.session`**（Chrome 112+ 配额 **10 MB**）；持久图谱存 **IndexedDB（Dexie.js）** |

---

## 2. Manifest V3 清单与隐私边界

```json
{
  "manifest_version": 3,
  "name": "Term Trail — 术语查词与思维链",
  "version": "0.1.0",
  "minimum_chrome_version": "142",
  "description": "在网页阅读中轻点术语即得语境释义，自动用 Tab Groups 组织深挖路径并在侧栏沉淀跨站思维链。",
  "icons": {
    "16": "icon/16.png",
    "32": "icon/32.png",
    "48": "icon/48.png",
    "128": "icon/128.png"
  },
  "permissions": [
    "tabs",
    "tabGroups",
    "webNavigation",
    "sidePanel",
    "search",
    "contextMenus",
    "storage",
    "activeTab"
  ],
  "host_permissions": [
    "https://*.wikipedia.org/*",
    "https://developer.mozilla.org/*"
  ],
  "optional_host_permissions": [
    "https://*/*",
    "http://localhost/*",
    "http://127.0.0.1/*"
  ],
  "content_security_policy": {
    "extension_pages": "script-src 'self'; object-src 'self';"
  },
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "side_panel": {
    "default_path": "sidepanel.html"
  },
  "action": {
    "default_title": "打开思维链侧栏",
    "default_icon": {
      "16": "icon/16.png",
      "32": "icon/32.png",
      "48": "icon/48.png",
      "128": "icon/128.png"
    }
  },
  "content_scripts": [
    {
      "matches": ["http://*/*", "https://*/*"],
      "exclude_matches": [
        "*://mail.google.com/*",
        "*://outlook.live.com/*",
        "*://*.1password.com/*",
        "*://*.bitwarden.com/*",
        "*://localhost/*",
        "*://127.0.0.1/*"
      ],
      "js": ["content.js"],
      "run_at": "document_idle"
    }
  ],
  "commands": {
    "toggle-term-highlights": {
      "suggested_key": { "default": "Alt+T" },
      "description": "切换当前页术语高亮标注"
    },
    "toggle-side-panel": {
      "suggested_key": { "default": "Alt+Shift+T" },
      "description": "展开/收起思维链侧栏"
    }
  }
}
```

### 默认隐私与安全边界
- **最小静态权限**：`host_permissions` 仅静态声明免 Key 只读百科源（Wikipedia / MDN）；`contextMenus` 仅用于在用户选中文字时注册单条顶级右键菜单「组内深挖「%s」」，不扩大任何主机访问范围；`content_scripts.matches` 仅负责在 `http(s)` 页面被动注入脚本，不赋予 Service Worker 任意跨域 `fetch` 权限。所有 BYOK 云端/自定义网关及需要跨域拉流的 PDF，一律通过 `optional_host_permissions` 在用户点击手势里按单域动态授权。
- **本地 PDF Worker（零 CDN）**：`wxt.config.ts` 通过 `build:publicAssets` hook 将 `node_modules/pdfjs-dist/build/pdf.worker.min.mjs` 原样打包至扩展根目录 `pdf.worker.min.mjs`（严禁 CDN，严守 `script-src 'self'; object-src 'self';`）；由 `tests/manifest-guard.test.ts` 与 `scripts/audit-release-zip.mjs` 双重机检。
- **默认排除域与后台落库拦截**：邮箱、密码管理器、网银/支付、内网地址及用户自定义黑名单不注入正文扫描，也不上传任何内容到外部接口。Background 侧同步经 `src/shared/privacy.ts` 的 `isExcludedTrailUrl()` 拦截敏感/内部 URL 落库，仅通过 `parsed.pathname.toLowerCase().endsWith('.pdf')` 显式放行本地 `file:///*.pdf` 以便侧栏解析。
- **最小上下文传输**：调用端侧或 BYOK LLM 释义时，仅发送「术语 + 所在段落前后 1–2 句（≤ 200 字）」，不发送整页全文或表单输入。
- **全本地存储**：思维链图谱仅保存于本地 IndexedDB（6 张表），无云端账号依赖；提供一键导出 Markdown 与复习卡草稿。
- **BYOK API Key 隔离红线**：用户填写的 OpenAI / Anthropic / Gemini / 兼容网关 API Key **仅存 `chrome.storage.local`**（严禁存入 `localStorage`），**绝不暴露给 Content Script**；一切外部 LLM 请求一律由 Background Service Worker 发起并仅通过消息/Port 返回结果。
- **隐私政策与发布包审计**：仓库说明见 `docs/privacy-policy.md`，线上公开 HTTPS 隐私政策已部署于 `https://matsuri.site/legal/term-trail-privacy/`；每次 `npm run verify:full` 自动执行 `wxt zip` 与纯 Node `scripts/audit-release-zip.mjs`（校验零 `rem`、零 CDN、零 `.map`/`.env`、零个人路径、零 Content Script 敏感串，并校验 `128px` 商店图标）。

---

## 3. 总体架构与通信契约

```mermaid
flowchart LR
  subgraph Host["宿主网页（隔离注入）"]
    CS["Content Script\n正文抽取 / 视口懒加载"]
    HL["CSS.highlights\nhighlightsFromPoint()"]
    SD["WXT Shadow Root UI\n悬浮释义卡 (312px / px单位)"]
    CS --> HL
    CS --> SD
  end

  subgraph SW["Background Service Worker（无状态编排）"]
    IC["Intent Correlator\n3-5s PendingIntent 队列"]
    TG["Tab Group Orchestrator\ncreate → group → search"]
    GE["Trail Graph Engine\nDAG / 搜索页折叠 / dwellMs"]
    AI["Term Resolver\nNano → Wiki/MDN → BYOK"]
  end

  subgraph Store["持久化双层存储"]
    SS["chrome.storage.session\n10MB 热映射"]
    IDB["IndexedDB (Dexie.js)\n思维链持久图谱"]
  end

  subgraph UI["扩展可见视图（合法用户手势上下文）"]
    SP["Chrome Side Panel\n大纲链 / SVG DAG / 导出"]
    OPT["Options / AI 下载引导页"]
  end

  CS -- "runtime.sendMessage\n(零 await 调 sidePanel.open)" --> SW
  SW <--> SS
  SW <--> IDB
  SW <--> UI
  SP -- "tabs.create / group / search" --> TG
```

### Typed Message & Port Contract（已落地核心协议）

- **单次请求（`chrome.runtime.sendMessage`）与发送方守卫**：
  - Content Script / Side Panel → SW：`TERM_LOOKUP_REQUEST`、`TERM_NOTE_SAVE`（含 `selector` / `engine` / `sources`）、`PAGE_SAVED_LOOKUPS_REQUEST`、`PAGE_SUMMARY_REPORT`、`TERM_SEARCH_OPEN`（含可选 `windowId`，供 Side Panel PDF 场景解析活跃标签）、`LINK_CLICK_INTENT`、`MASTERY_GET_SNAPSHOT`、`TERM_MASTERY_SET`、`OPEN_SIDE_PANEL`（SW 零 `await` 同步调 `chrome.sidePanel.open({ windowId })`）。
  - Side Panel → SW：`PANEL_FOCUS_OR_RESTORE_NODE`（带 `windowId`）、`PANEL_ADD_TAKEAWAY`、`PANEL_RENAME_TRAIL`、`PANEL_TOGGLE_HIGHLIGHTS`（带 `windowId`）、`TERM_MASTERY_SET`、`PDF_FETCH_BYTES`（校验 `optional_host_permissions` 后 `credentials: 'include'` 返回 base64，25 MB 上限）、`PANEL_STORE_PAGE_SUMMARY`。
  - Options → SW：`AI_TEST_CONNECTION`、`AI_GET_PUBLIC_PREFS`。
  - 诊断通道（规范命名）：`DIAG_SESSION_GET`、`DIAG_SESSION_UPSERT`、`DIAG_DB_COUNTS`（由原 `M0_*` 统一收口重命名）。
  - 扩展页权限守卫：`isExtensionPageSender()`（`src/background/message-router.ts`）先校验 `sender.id === chrome.runtime.id` 再检查 `!sender.tab`，若存在 `sender.tab`（如在浏览器标签页中直接打开的 `options.html` / `sidepanel.html`），则额外校验 `sender.url` 以 `chrome.runtime.getURL('')` 开头，既兼容标签页托管扩展页又拒绝宿主网页与跨扩展伪造调用。
  - SW → Content / Panel 广播：`TOGGLE_HIGHLIGHTS`、`SPA_NAVIGATED`、`SETTINGS_UPDATED`（含 `hoverPreview`、`selectionPopup`、`publicAiPrefs`）、`TRAIL_UPDATED`、`ACTIVE_TAB_CHANGED`（带 `windowId`）、`MASTERY_UPDATED`、`AI_STATUS_CHANGED`、`SIDE_PANEL_VISIBILITY`；SW → Content 请求：`GET_SELECTION_CONTEXT`（右键菜单「组内深挖」抓取当前非折叠选区语境与站点锚点，响应契约为 `SelectionContextResponse`）。
- **长连接流式通道（`chrome.runtime.Port`）**：
  - `term-stream`：悬浮卡术语解释流式分片（供 Content Script 接入，支持 `AbortController` 断线取消；当前仅读取 `port.sender?.tab?.id` 解析思维链上下文，未在接入侧校验 `sender.id`）。
  - `trail-chat-stream`：Side Panel `TRAIL_SUMMARY_REQUEST`（收敛报告）与 `TRAIL_ASK_REQUEST`（Ask the Trail 跨页带引用问答），接入时经 `rejectNonExtensionPort()`（基于 `isExtensionPageSender()`）拦截非扩展页面。
  - `nano-window-bridge`：SW 将 `NANO_BRIDGE_PROMPT` 与 `NANO_BRIDGE_SUMMARIZE` 桥接至 Side Panel 长生命周期 Window 上下文中的热 `LanguageModel` / `Summarizer` Session，接入时经 `rejectNonExtensionPort()` 校验扩展页身份。

```ts
export type StreamPortEvent =
  | { type: 'chunk'; requestId: string; delta: string }
  | {
      type: 'done';
      requestId: string;
      fullText: string;
      engine?: TermEngine;
      sources?: TermSource[];
      cached?: boolean;
      promptPreview?: string;
      fallbackReason?: string;
      usage?: { inputTokens: number; outputTokens: number };
    }
  | { type: 'error'; requestId: string; message: string };
```

---

## 4. 核心数据模型（TypeScript 接口）

核心设计原则：**思维链节点主键与易逝的 `tabId / groupId` 彻底解耦**，并使用 **DAG（有向无环图/有向图）** 允许不同分支最终汇聚到同一个规范化 URL。

```ts
export type TriggerKind = 'term_search' | 'term_ref' | 'hyperlink' | 'same_tab_nav';

export type AiAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable';

export type TabGroupColor = chrome.tabGroups.TabGroup['color'];

export interface ThoughtTrail {
  id: string;
  title: string;                     // 默认取根页面主题或首个搜索术语，支持用户重命名
  rootNodeId: string;
  activeGroupId?: number;            // 运行时动态绑定，仅在当前浏览器会话有效
  color: TabGroupColor;
  status: 'active' | 'archived';
  createdAt: number;
  updatedAt: number;
}

export interface TrailNode {
  id: string;
  trailId: string;
  url: string;
  normalizedUrl: string;             // 剥离 utm_*、ref、fbclid 与末尾斜杠，用于汇聚去重
  title: string;
  favicon?: string;
  tabId?: number;                    // Tab 存活时有值，关闭后置 undefined
  dwellMs: number;                   // 累计有效前台停留时长（用于折叠误点噪音）
  isSearchHub: boolean;              // 是否为 Google/Bing/Kagi/Perplexity/百度等搜索中转页
  lookups: TermLookup[];             // 本页原地查过但未开新页的术语微注脚（含 TextQuoteSelector）
  keyTakeaways: string[];            // 用户主动摘录的收获句
  pageSummary?: string;              // ≤1500 字页内/PDF 摘要，供 Ask the Trail 与历史检索
  anchorScopeId?: string;            // 同 URL 多帖场景（如 x.com/home）的独立锚点 ID
  createdAt: number;
  lastActiveAt: number;
}

export interface TextQuoteSelector {
  type: 'TextQuoteSelector';
  exact: string;
  prefix: string;
  suffix: string;
}

export interface TermSource {
  label: string;
  url: string;
}

export interface TrailEdge {
  id: string;
  trailId: string;
  fromNodeId: string;
  toNodeId: string;
  trigger: TriggerKind;
  term?: string;                     // 触发术语或超链接锚文本
  contextSnippet?: string;           // 原文上下文句子（<= 200 字）
  searchQuery?: string;              // 实际传给 chrome.search.query 的检索词
  createdAt: number;
}

export interface TermLookup {
  id: string;
  term: string;
  contextSnippet: string;
  explanation: string;
  engine: 'gemini_nano' | 'wiki_mdn' | 'byok';
  selector?: TextQuoteSelector;      // 借鉴 W3C Web Annotation，页面微调后仍可回标
  sources?: TermSource[];            // 借鉴 Wiseone 权威参考信源
  timestamp: number;
}

export interface PendingIntent {
  id: string;
  sourceTabId: number;
  sourceNodeId: string;
  trailId: string;
  trigger: TriggerKind;
  expectedUrl?: string;              // 超链接或直达参考 URL（可选）
  term?: string;
  searchQuery?: string;
  contextSnippet?: string;
  createdAt: number;
  expiresAt: number;                 // createdAt + 4000ms
}

export interface SessionHotState {
  tabToNode: Record<number, { trailId: string; nodeId: string }>;
  groupToTrail: Record<number, string>;
  scopeToTrail?: Record<string, { trailId: string; nodeId: string }>;
  pendingRedirects?: Record<number, { shortUrl: string; startedAt: number }>;
  activeFocus?: { tabId: number; nodeId: string; enteredAt: number };
  activeFocusByWindow?: Record<
    number,
    { tabId: number; nodeId: string; enteredAt: number }
  >;
  pendingIntents: PendingIntent[];
}

export type LlmProviderKind =
  | 'builtin_nano'
  | 'openai_compatible'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'wiki_mdn';

export interface ModelSlotConfig {
  provider: LlmProviderKind;
  baseUrl?: string;                  // 仅自定义兼容网关 / Ollama 需要
  model: string;
  apiKey?: string;                   // 仅存 chrome.storage.local，绝不下发 Content Script
  maxTokens?: number;
}

export interface AiSettings {
  fastSlot: ModelSlotConfig;         // 默认 builtin_nano，查词/消歧/组命名/语义归组
  deepSlot: ModelSlotConfig;         // 默认复用 fast 或用户 BYOK 强模型，综述/Ask the Trail
  explanationDepth: 'plain' | 'technical';
  showPromptPreview: boolean;        // 允许用户查看发给模型的最小上下文
}

export interface TermMasteryEntry {
  term: string;
  normalizedTerm: string;
  lookupCount: number;               // 跨会话累计查询次数（>=2 视为盲区重点标注）
  status: 'learning' | 'known';      // 标为 known 后自动降低或静默高亮
  lastLookedUpAt: number;
}

export interface LocalUsageStats {
  monthKey: string;                  // 例：'2026-12'
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheHits: number;
}

export interface SelectionContextResponse {
  ok: boolean;
  contextSnippet: string;            // 折叠选区时返回 ''，避免误带正文无关语境
  sourceUrl: string;
  sourceTitle: string;
  anchorScopeId?: string;
  isMultiTopicFeed?: boolean;
}
```

### 交互偏好持久化键（`src/shared/constants.ts`）

- `SETTINGS_KEY_HOVER = 'termTrailHoverPreview'`（默认 `false`）：450ms 悬停预览开关。
- `SETTINGS_KEY_SELECTION_POPUP = 'termTrailSelectionPopup'`（默认 `false`）：划词自动弹出悬浮卡开关（关闭时按住 `Option/Alt` 划选 2–24 字仍可临时呼出；Side Panel 与 Options 通过 `chrome.storage.onChanged` 与 `SETTINGS_UPDATED` 双向同步）。
- `SETTINGS_KEY_SEARCH_SUFFIX = 'termTrailSearchSuffix'`（默认 `DEFAULT_SEARCH_SUFFIX = '什么意思'`）：`mode: 'search'` 深挖统一后置词（`normalizeSearchSuffix` 区分未设置与用户主动清空 `''`）。

---

## 5. 六大核心机制的落地实现细节

### 机制 A：零 DOM 侵入术语标注、Wiseone 体验吸收与 PDF 支持
1. **正文抽取与密度门禁**：通用页采用 **Defuddle**（保留代码块/公式/脚注与元数据）辅以文本密度门禁——长文章/文档与 X 推文自动就绪，后台表单与工具页默认静默。
2. **视口懒加载与预标实体**：借助 `IntersectionObserver` 仅扫描进入视口的段落，用 `Intl.Segmenter` 本地预分词配合实体规则找出**专名、缩写、行业黑话**（借鉴 Wiseone Focus 预识别理念，不必干等用户划词）。
3. **术语高亮绘制（Light DOM 双轨 CSS 注入）**：
   - 遍历文本节点（`TreeWalker` `SHOW_TEXT`）计算每个术语首次出现的 `Range`，同时生成 W3C `TextQuoteSelector { exact, prefix, suffix }` 便于持久化回标。
   - 将所有 `Range` 按语义分层注入 Light DOM `CSS.highlights`（共 **4 个 Highlight 层**）：
     - `term-trail-hl`：常规预标术语（岩蓝 `rgba(36, 82, 122, 0.72)` 点状下划线）。
     - `term-trail-hl-blindspot`：跨会话查询 `>= 2` 次的未掌握盲区词（朱砂 `rgba(159, 57, 37, 0.82)` `2px` 实线 + `8%` 底晕，扫描优先级最高）。
     - `term-trail-hl-note`：经 W3C `TextQuoteSelector` 回标的历史微注脚（朱砂 `1.5px` 实线）。
     - `term-trail-hl-active`：当前已打开悬浮卡所锚定的术语（岩蓝实线 + `17%` 底晕）。
   - **重要**：`::highlight(...)` 伪元素规则绝不能只写在 Shadow Root 中（否则无法命中宿主正文 `TextNode`）。Content Script 须通过 `new CSSStyleSheet()` + `document.adoptedStyleSheets`（旧环境回退 `<style data-term-trail-hl>`）向 **Light DOM** 注入。
   - **完全不修改宿主 DOM 树**，避免破坏 React / Vue / Next.js 水合状态与虚拟滚动。
4. **命中检测、防误触与手动划词兜底**：
   - 默认采用**轻点触发**（避免 Wiseone 悬停即弹在滚动网页时频繁误触）；提供可选「悬停 450ms 延迟预览」开关。
   - 优先调用 Chrome 140+ 原生的 `CSS.highlights.highlightsFromPoint(e.clientX, e.clientY)`，支持常规 DOM 与 Shadow DOM；手动划选 `2–24` 字符默认**关闭自动弹出**（防误触），关闭时按住 `Option/Alt` 划词可临时呼出，并在侧栏底部与设置页提供同步的「划词」开关。
5. **WXT 悬浮卡样式隔离与权威信源**：
   - 悬浮卡片（固定宽 `312px`）使用 WXT 标准 `createShadowRootUi`（`cssInjectionMode: 'ui'`，WXT 默认 `mode: 'open'` 已实现样式双向隔离，避免与 WXT 生命周期对抗）；卡片内部样式**全部使用整像素 `px`、禁用 `rem`**（防止宿主站点改写 `html { font-size }` 导致卡片缩放崩坏）。
   - 卡片展示语境化 2 句解释 + **权威信源列表**（Wikipedia / MDN / arXiv 等）+ 默认搜索引擎深挖入口。
6. **PDF 文本层支持（本地 Worker + CSP 约束）**：
   - 识别 `application/pdf` 时，在 **Side Panel（Window 上下文）** 中实例化 `pdfjs-dist` 提取文本层提供术语解释与摘要（不在 Service Worker 内运行）。
   - `pdf.worker.min.mjs` 必须打包为扩展本地静态资产（严禁 CDN 加载，遵守 MV3 CSP）。
   - 需登录态的远端 PDF 经 `optional_host_permissions` 单域授权后，由 Service Worker `fetch(url, { credentials: 'include' })` 传回 `ArrayBuffer`；本地 `file:///*.pdf` 无权读取时，在 Side Panel 给出引导用户开启「允许访问文件网址」的提示。

### 机制 B：零竞态搜索成组流（含 Pinned Tab 与拖拽锁保护）
点悬浮卡里的「组内搜索深挖」时，严禁先调用 `chrome.search.query({ disposition: 'NEW_TAB' })` 再监听 `tabs.onCreated` 去猜哪个 Tab 是刚才开的。采用**三步确定性顺序**，并显式处理两类真实 Chrome 异常（Pinned Tab 不可分组、用户拖拽标签页时抛 `"Tabs cannot be edited right now"`）：

```ts
async function safeGroupTabs(
  options: chrome.tabs.GroupOptions,
  retries = 4
): Promise<number> {
  for (let i = 0; i <= retries; i++) {
    try {
      return await chrome.tabs.group(options);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Tabs cannot be edited right now') && i < retries) {
        await new Promise((r) => setTimeout(r, 150 * (i + 1)));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to group tabs after retries');
}

export async function openTermSearchInGroup(params: {
  sourceTab: chrome.tabs.Tab;
  trail: ThoughtTrail;
  term: string;
  contextSnippet: string;
  isMultiTopicFeed?: boolean;        // 如 x.com/home
}): Promise<chrome.tabs.Tab> {
  const { sourceTab, trail, term, contextSnippet, isMultiTopicFeed } = params;

  // 1. 显式打开 about:blank（避免渲染 chrome://newtab），拿到确定 newTab.id 与相邻 index
  const newTab = await chrome.tabs.create({
    url: 'about:blank',
    windowId: sourceTab.windowId,
    index: sourceTab.index + 1,
    openerTabId: sourceTab.id,
    active: true,
  });

  // 2. 立即绑定或新建 Tab Group（源页为 Pinned 或多主题信息流时，仅把 newTab 入组）
  let groupId = trail.activeGroupId;
  const excludeSource = Boolean(sourceTab.pinned || isMultiTopicFeed);

  if (groupId !== undefined && (excludeSource || sourceTab.groupId === groupId)) {
    await safeGroupTabs({ groupId, tabIds: [newTab.id!] });
  } else {
    const tabIds = excludeSource ? [newTab.id!] : [sourceTab.id!, newTab.id!];
    groupId = await safeGroupTabs({
      tabIds,
      createProperties: { windowId: sourceTab.windowId },
    });
    await chrome.tabGroups.update(groupId, {
      title: trail.title.slice(0, 18),
      color: trail.color,
    });
  }

  // 3. 写入 PendingIntent 后调用默认搜索引擎加载到指定 newTab.id（等待首次真实 http(s) 提交再建节点）
  await registerPendingIntent({
    sourceTabId: sourceTab.id!,
    sourceNodeId: await resolveNodeId(sourceTab.id!),
    trailId: trail.id,
    trigger: 'term_search',
    term,
    searchQuery: term,
    contextSnippet,
    preboundTabId: newTab.id!,
  });

  await chrome.search.query({ text: term, tabId: newTab.id! });
  return newTab;
}
```

- **组命名规则**：首次建组取「根文章主题关键词（≤ 18 字符）」或首个触发术语；支持用户在侧栏重命名后同步回写 `chrome.tabGroups.update`。
- **统一深挖执行器与检索后置词**：所有 `mode: 'search'` 深挖入口（高亮词悬浮卡、划词悬浮卡、右键顶级菜单「组内深挖「%s」」、侧栏 PDF）统一收口至 `runTermSearchDeepDive()`（`src/background/search-deep-dive.ts`），在消歧后经 `applySearchQuerySuffix()` 追加可配置后置词（默认 `什么意思`，在设置页可编辑或清空恢复原词搜索），自动去重（含空格/无空格/大小写/末尾标点）且不污染 `term`、组名与思维链标题；`direct_ref` 不追加后置词。
- **右键顶级菜单**：`src/background/context-menu.ts` 在 `onInstalled` / `onStartup` 幂等注册**单条**顶级 `contexts: ['selection']` 菜单项（无 `parentId` 与同级项），确保 Chrome 直接置于顶层而非折叠进子菜单；点击时经双重 `isExcludedTrailUrl()` 隐私校验并通过 250ms 超时的 `GET_SELECTION_CONTEXT` 回传非折叠选区（`!selection.isCollapsed`）富语境与 X/Twitter 锚点，受限页/PDF 平滑回退 `info.pageUrl` / `tab.title`。
- **组配色规则**：从 Chrome 9 色中轮换分配低刺眼色（优先 `blue / cyan / green / purple / orange`），避免默认全灰难以区分并行调研主题。

### 机制 C：跨网站浏览思维链归因状态机
1. **Intent Correlator（3–5 秒配对窗口）**：
   - Content Script 在 `click` 捕获阶段记录 `a[href]` 的 `{ href, anchorText, contextSnippet }` 并上报 `LINK_CLICK_INTENT`（有效期 4000ms）。
   - Service Worker 监听三类导航事件：
     - `webNavigation.onCreatedNavigationTarget`：捕获新标签页 / `target="_blank"` 打开，按 `sourceTabId` 匹配最近未消费 intent，将新 `tabId` 加入源 Tab 所在 `groupId` 并写 `TrailEdge`。
     - `webNavigation.onCommitted`：入口**先过滤 `about:blank`、`chrome://newtab*`、`chrome-extension://*`**（避免占位页产生幽灵节点），对 `preboundTabId` 等待首次真实 `http(s)://` 提交再创建 `TrailNode`。按 `transitionType` 严格过滤——**仅当 `transitionType === 'link'`、`form_submit` 或存在显式 `PendingIntent` 时归因入链**；`typed`、`auto_bookmark`、`start_page` 视为用户主动脱离探索，绝不强行拉进当前组。
     - `webNavigation.onHistoryStateUpdated`：兼容 GitHub / Notion / 文档站的 SPA 无刷新跳转，去重规范化 URL 后补边。
2. **搜索中转页识别与折叠算法**：
   - 内置常见搜索引擎结果页正则（Google `/search?q=`、Bing `/search?q=`、Kagi `/search?q=`、DuckDuckGo `/?q=`、Perplexity `/search/`、Baidu `/s?wd=`、MDN `/search?q=`）标记 `isSearchHub = true`。
   - 视图层开启「折叠搜索中转页」时，若中转节点 `S` 存在至少一条出边 `S → B` 且入边为 `A → S`，则隐藏 `S` 节点，将显示边合成为 `A ──[搜: S.query]──▶ B`；若 `S` 尚无出边（用户还没点结果），仍保留可见以便回跳。
3. **有效停留时长 `dwellMs` 与短停留折叠**：
   - 在 `tabs.onActivated` / `windows.onFocusChanged` 时记录 `activeFocus = { tabId, nodeId, enteredAt }`，切走或关闭时累加 `Date.now() - enteredAt` 写入 IndexedDB（不依赖定时器保活）。
   - 开启「隐藏短停留路过页」时，过滤 `dwellMs < 3000 && !isRoot && outDegree === 0` 的节点，一键切换完整轨迹。

### 机制 D：端侧优先 + BYOK 双模型路由与思维链 AI 引擎

不堆砌泛滥的“通用侧栏聊天框”，把 AI 能力长在 **「术语 + 思维链 DAG」** 独有数据结构上，并通过 **Fast / Deep 双槽位路由** 兼顾速度、隐私与成本。

#### 6 大思维链专属 AI 能力矩阵

| 能力 | 路由槽位 | 输入上下文（最小化） | 缓存 / 降级策略 |
| --- | --- | --- | --- |
| **1. 递进式术语解释**（含通俗 / 专业档） | Fast | 术语 + 200 字原文（X 含 Quote）+ **同链前序已读概念名** | 键 `term+contextHash+trailContextHash+depth`，IndexedDB 缓存 7 天 |
| **2. 搜索词消歧 + 组命名** | Fast | 缩写/术语 + 所在句 → 扩写精准查询词 & 6–10 字组名 | 失败或离线直接回退原词 + 标题截断 |
| **3. 认知盲区动态标注** | 本地规则 + Fast | `TermMasteryEntry`（已懂 `known` 静默；跨会话查 `>= 2` 次优先加权） | 纯本地零 Token |
| **4. 整条思维链收敛报告** | Deep | 节点标题、触发边、微注脚、收获摘录 → 因果综述 + 未解悬念/冲突检查 + Obsidian 双链/复习卡草稿 | 无 BYOK 时降级 Chrome `Summarizer` API（`key-points`） |
| **5. 「Ask the Trail」跨页问答** | Deep | 当前 Tab Group 内 3–5 篇已读页面 Defuddle 摘要 + 摘录 | 流式 Port `trail-chat-stream` |
| **6. 灰色跨界跳转语义归组** | Fast | 源节点标题 + 目标节点标题 + 锚文本（仅规则层无法判定时触发） | 置信度不足时保持保守，不强行拉组 |

#### 引擎优先级、执行域分层与 Chrome Built-in AI 规范
- **端侧 AI 执行域分层**（避开 MV3 Service Worker 30 秒休眠杀掉热模型 Session）：
  - **优先**：在 **Side Panel（长生命周期 Window 上下文）** 中持有 `LanguageModel` / `Summarizer` 热 Session，兼顾合法 user gesture 触发 `"downloadable"` 首次模型下载与 `downloadprogress` 进度展示；`Summarizer` 已独立拆分至 `src/ai/providers/builtin-summarizer.ts`，与 `builtin-nano.ts` 解耦。
  - **兜底**：当 Side Panel 关闭且用户在页内原地查词时，回退至单次按需创建 / Wiki-MDN / BYOK 槽位（为保持权限最小化，Manifest **刻意未声明 `"offscreen"` 权限**）。
  - **BYOK 云端 `fetch()`**：继续统一留在 **Service Worker** 中执行，确保 API Key 不进入 Content Script。
- **L1（免费默认）Chrome Built-in AI（`LanguageModel` / `Summarizer`）**：零 API 费用、原文不出本机。Chrome 159 实测 `LanguageModel` 允许的语言白名单为 `[de, en, es, fr, ja]`（传入 `'zh'` 抛 `NotSupportedError`，省略 `expectedOutputs` 产生警告），因此统一定义 `NANO_LANGUAGE_OPTIONS = { expectedOutputs: [{ type: 'text', languages: ['en'] }] }`（提示词仍要求简明中文输出），遇到 `NotSupportedError` 时回退至裸 `create()`。检测到 `availability() === 'downloadable'` 时，绝不在 Service Worker 静默调用 `create()`，而是在 Side Panel 顶部放轻提示条由用户点击触发下载，并通过 `formatNanoDownloadError()` 透出真实错误诊断。
- **L2（免 Key 兜底）Wikipedia / MDN 公开摘要 API**：仅对标准名词发起只读 REST 请求，本地缓存 7 天。
- **L3（可选强增强）BYOK 直连（无中转服务器）**：支持 OpenAI / Anthropic / Gemini / OpenRouter / DeepSeek / 本地 Ollama / 任意 OpenAI 兼容网关。

#### BYOK 安全与工程落地 5 细则
1. **Key 严格隔离**：`apiKey` 仅保存在 `chrome.storage.local`（可选 Web Crypto 本地加密，禁存 `localStorage`）；Content Script 绝不可读取。所有 `fetch()` 均在 **Background Service Worker** 执行（天然绕过 CORS）。
2. **自定义网关按单域动态授权**：
   ```ts
   async function ensureCustomOriginPermission(baseUrl: string): Promise<boolean> {
     const origin = `${new URL(baseUrl).origin}/*`;
     if (await chrome.permissions.contains({ origins: [origin] })) return true;
     // 必须在 Options / Side Panel 用户点击手势内调用
     return chrome.permissions.request({ origins: [origin] });
   }
   ```
3. **Provider 差异化请求头**：
   - 官方 Anthropic（`https://api.anthropic.com/v1/messages`）：**必须附加请求头 `anthropic-dangerous-direct-browser-access: true`** + `x-api-key` + `anthropic-version: 2023-06-01`；
   - OpenAI 兼容网关 / OpenRouter / DeepSeek：标准 `Authorization: Bearer <key>`；
   - 本地 Ollama（`http://localhost:11434`）：免 Key，仅需单域 `optional_host_permissions`。
4. **流式输出与透明控费**：SSE 分片经 `chrome.runtime.Port`（`term-stream` / `trail-chat-stream`）实时推送，首字延迟压到 300–600ms；本地维护 `LocalUsageStats` 月度 Token 与缓存命中统计。
5. **隐私可控与连通性测试**：设置页提供「测试连接」「清空单域授权」「发给模型的上下文预览（`showPromptPreview`）」开关。

### 机制 E：MV3 无状态保活与 Side Panel 同步
1. **手势链铁律**：Content Script 请求展开侧栏时，Service Worker 必须同步执行：
   ```ts
   chrome.runtime.onMessage.addListener((msg, sender) => {
     if (msg.type === 'OPEN_SIDE_PANEL' && sender.tab?.windowId !== undefined) {
       // 零 await：直接同步调用，否则 Chrome 立即丢弃 user gesture
       void chrome.sidePanel.open({ windowId: sender.tab.windowId });
     }
     return false;
   });
   ```
2. **存储分层与并发互斥锁**：
   - `chrome.storage.session`：保存 `tabToNode`、`groupToTrail`、`activeFocus`、`pendingIntents`（单会话内跨 Worker 休眠持久，容量 10 MB）。由于 `tabs.onActivated`、`webNavigation.onCommitted`、`tabs.onRemoved` 常并发触发，必须通过内存 Promise 链锁 **`SessionStateMutex`** 将 `get → mutate → set` 严格串行化，防止覆盖丢失热状态。
   - `IndexedDB`（Dexie.js）：**六张表** `trails`、`nodes`（索引 `trailId, normalizedUrl`）、`edges`（索引 `trailId, fromNodeId, toNodeId`）、`termCache`（索引 `term+contextHash+trailContextHash+depth`）、`termMastery`（索引 `normalizedTerm, status`）、`usageStats`（索引 `monthKey`），与 §4 数据模型一一对应。
3. **侧栏状态同步**：监听 `chrome.sidePanel.onOpened` / `onClosed`（Chrome 142+）更新工具栏状态；节点变动统一写库后 broadcast `TRAIL_UPDATED`，Side Panel 增量刷新。

### 机制 F：跨站点适配架构（`SiteAdapter`）与 X (Twitter) 深度支持

#### 4 梯队网页支持分层

| 梯队 | 典型网站 | 支持表现 | 原因与边界 |
| --- | --- | --- | --- |
| **T1 · 开箱极佳（~70%）** | 博客、Substack、Medium、Wikipedia、MDN、GitHub Docs、公众号网页版 | 零适配即完整可用 | 标准正文结构、1 URL = 1 篇文章，`Defuddle` + `CSS.highlights` 极稳 |
| **T2 · 强 SPA / 信息流** | **X (Twitter)**、Reddit、知乎、Hacker News、Notion、小红书网页版 | **必须上 Site Adapter** | 虚拟滚动回收 DOM、单页多帖同 URL、整卡劫持点击、无刷新路由 |
| **T3 · 非 DOM / 受限页** | Chrome 内置 PDF、Google Docs、`chrome://` | 思维链与成组正常，页内高亮受限 | PDF 走 `pdfjs-dist` 文本层到侧栏；`chrome://` 仅记录访问 |
| **T4 · 主动排除** | 网银、Gmail/Outlook、密码管理器 | 默认跳过 | 隐私与防误触红线 |

#### 6 方法 `SiteAdapter` 协议

```ts
export interface SiteAdapter {
  id: string;                                   // 'generic' | 'x-twitter' | 'pdf' | ...
  match(url: URL): boolean;
  getReadableRoots(): Element[];                // 通用站返回主正文；X 返回当前可视推文集
  observeDynamicContent(onChange: () => void): () => void;
  resolveAnchorIdentity(el: Element): {         // 解决 1 URL 多帖（如 x.com/home）锚定
    canonicalUrl: string;
    title: string;
    scopeId: string;
  };
  extractRichContext(range: Range): string;     // 拼接 Quote Tweet / Thread 首楼语境
  shouldInterceptClick(e: MouseEvent): boolean; // X 捕获阶段拦截整卡跳转
  dispose(): void;                              // SPA 路由切换时清理 Observer 与 Range
}
```

#### SPA 路由重同步策略（免侵入 Main World）
Content Script 优先监听 Chrome 102+ 原生 **`window.navigation` 的 `navigatesuccess` 事件**（无需向 Main World 注入脚本猴子补丁 `history.pushState`），同时接收 Service Worker 转发的 `webNavigation.onHistoryStateUpdated` 消息作为双保险。每次 URL 变化时执行 `adapter.dispose()` 清理旧 Observer 与失效高亮，再按新 URL 重新匹配适配器（例如在 `x.com/home` ↔ `/status/*` ↔ `/article/*` 间无缝切换）。

#### `XAdapter` 六大工程机制（专治 X / Twitter 痛点）
1. **稳定语义锚点（不绑混淆类名）**：只使用 `article[data-testid="tweet"]`、`[data-testid="tweetText"]`、`[data-testid="twitterArticleReadView"]`、`[data-testid="tweet-text-show-more-link"]` 及 `a[href*="/status/"] time`。
2. **捕获阶段精准拦截整卡跳转**：在 `capture: true` 监听 `pointerdown` / `click`，调用 `CSS.highlights.highlightsFromPoint(e.clientX, e.clientY)`——命中高亮术语时立即 `preventDefault() + stopImmediatePropagation()` 阻断 X 整卡跳转详情页；未命中时完全放行。
3. **虚拟滚动安全 Range 池**：`MutationObserver` 配合 `IntersectionObserver`（`±300px` 缓冲区），每次重刷 `CSS.highlights` 时主动剔除 `range.startContainer.isConnected === false` 的已卸载 Range，保持 60fps 零泄漏。
4. **`x.com/home` 推文级防串链锚定**：在信息流触发搜索/查词时，提取该卡片真实 `/status/<id>` 永久链接与 `scopeId` 作为思维链根节点。若用户在 `Home` 滑到另一条无关推文再次深挖，因 `scopeId` 不同，**自动分建独立 Tab Group 与新思维链**。
5. **跨卡片语境拼接与 `t.co` 重定向合并**：给端侧 AI 传入「主推文 + 引用推文（Quote Tweet）+（Thread 内）首楼摘要」，解决推文短促、缩写黑话密集的误释；Service Worker 通过 `webNavigation.onBeforeNavigate`（`t.co`）→ `onCommitted`（最终落地页）合并 302 重定向，思维链不留 `t.co` 垃圾节点。
6. **多形态自适应**：监听「显示更多」展开后增量补标长推；Thread 同作者连续楼层共享同一思维链根节点；X Articles 长文按 T1 文章页处理。

### 机制 G：边界场景与风险应对

| 场景 | 现象 / 风险 | 处理方案 |
| --- | --- | --- |
| PDF / `chrome://` / 商店页 | Content Script 无法直接绘制 DOM 高亮 | PDF 走 `pdfjs-dist` 文本层到侧栏；`chrome://` 仅记录访问 |
| 严格 CSP 网站 | 内联样式或外部请求被阻断 | 全部释义/网络请求统一走 Service Worker；悬浮卡置于 WXT Shadow Root；高亮样式注入 Light DOM `adoptedStyleSheets` |
| 本地 `file:///*.pdf` 或登录态 PDF | 默认无 `file://` 读取权限或需携带 Cookie | 登录态远端 PDF 走 `optional_host_permissions` 单域授权 + 后台 `fetch({ credentials: 'include' })`；本地 PDF 引导用户开启「允许访问文件网址」 |
| Pinned Tab 或拖拽锁定 | `tabs.group()` 抛不可分组或 `"Tabs cannot be edited right now"` | Pinned 源页不参与 `tabs.group()`（仅把新页入组）；拖拽锁定错误 `150ms` 指数退避重试 |
| 用户手动拖出 Tab Group | `tabs.onUpdated` 报告 `groupId` 变化 | 更新 `activeGroupId` 映射或解除该 Tab 的活跃绑定，**不删思维链历史节点** |
| 共享 / 同步 Tab Group（Chrome 137+） | `group.shared === true` 或跨设备重连导致 `groupId` 变更 | 监听 `tabGroups.onRemoved/onCreated` 仅重建运行时绑定；恢复整组时优先复用现有组 |
| 多窗口同时调研 | 窗口 A 与窗口 B 各有独立侧栏焦点 | `sidePanel.open({ windowId })` 按窗口隔离；`activeFocus` 按 `windowId` 分槽维护 |
| 节点关闭后恢复 | 原 `tabId` 已失效 | 点击侧栏已关闭节点 → `tabs.create({ url })` 并重新拉回该思维链的 `activeGroupId`（若组已解散则重建新组） |

---

### Chrome 159 实测踩坑与防御基线（M0–M5 固化）
| 实测现象 / 坑 | 根因 | 已落地防御 |
| --- | --- | --- |
| Headless Chrome 159 下 `LanguageModel.availability()` / `Summarizer.availability()` 挂起 `>2s` | 无端侧模型宿主时 Promise 未快速 resolve | `checkNanoAvailability(2500)` 与 `checkSummarizerAvailability(2500)` 统一包裹 `Promise.race` 超时，UI 同步先行渲染 |
| Options「已授权域名」列表出现 `http://*/*`、`https://*/*` | `chrome.permissions.getAll().origins` 会混入 `content_scripts.matches` | `origin-permissions.ts` 的 `STATIC_ORIGINS` 显式过滤 static 与 `http(s)://*/*` 通配符 |
| 中英混排段落重复标注英文缩写、挤占长推名额 | `Intl.Segmenter('zh-CN')` 会一并吐出英文词 | `term-scanner.ts` `findCjkSpans()` 加 `CJK_ONLY_PATTERN.test(seg.segment)` 过滤，X 推文 `maxPerBlock` 升至 `6` |
| `LINK_CLICK_INTENT` 与 `onCreatedNavigationTarget` 竞态 | 写 intent 前先 `await sessionStore.read()` 脱离串行锁 | `recordLinkClickIntent` 直接在 `sessionStore.update()` 互斥锁内读取并写入 |
| 多窗口同时浏览导致停留时长双算 | 切换 Window B 标签页时误 flush 了 legacy `activeFocus`（属于 Window A） | `SessionHotState.activeFocusByWindow` 按 `windowId` 分槽隔离，`flushActiveFocusDwell` 仅清理匹配窗口的聚焦记录 |
| Node 单测环境导入 `pdfjs-dist` 报 `DOMMatrix is not defined` | 主构建在模块求值期访问浏览器 `DOMMatrix` | `src/adapters/pdf.ts` 改为函数内动态 `import('pdfjs-dist')`（兼顾侧栏首屏懒加载），Node 单测注入 `pdfjs-dist/legacy/build/pdf.mjs` |
| Linux CI 无 `unzip` 导致 ZIP 审计失效风险 | 依赖宿主机外部命令 | `scripts/audit-release-zip.mjs` 改用纯 Node 中央目录解析 + `zlib.inflateRawSync` |
| Chrome 159 `LanguageModel` 传 `'zh'` 抛 `NotSupportedError`，省略 `expectedOutputs` 报警告 | 端侧模型语言白名单仅为 `[de, en, es, fr, ja]` | `builtin-nano.ts` 固定 `NANO_LANGUAGE_OPTIONS`（`expectedOutputs: [{ type: 'text', languages: ['en'] }]`）并带 `NotSupportedError` 裸 `create()` 回退；`nano-bridge.ts` 经 `formatNanoDownloadError()` 透出真实错误（Chrome 159 实测显示 `Gemini Nano 下载 1%`） |
| 浏览器标签页直接打开 `options.html` / `sidepanel.html` 时消息被误拒 | 标签页托管扩展页的 `sender.tab` 非空，旧 `if (sender.tab)` 判断会误拦 | `isExtensionPageSender()` 先校验 `sender.id === chrome.runtime.id`，再放行 `!sender.tab` 或 `sender.url` 匹配 `chrome.runtime.getURL('')` 前缀的扩展页 |
| 后台导航监听可能记录默认排除域或敏感站点节点 | 排除规则仅在 Content Script 注入层声明，SW 侧未对称拦截 | `src/shared/privacy.ts` 新增 `isExcludedTrailUrl()` 并接入 `background.ts` / `trail-engine.ts`，仅通过 `parsed.pathname.toLowerCase().endsWith('.pdf')` 放行本地 PDF |
| Chrome Web Store 审核对商标词与商店图标有硬约束 | 旧 `manifest.description` 含 `Wiseone 式` 且缺少 `16/32/48/128` 图标 | 改为去商标中文描述并补齐 `extension/public/icon/{16,32,48,128}.png`，纳入 `manifest-guard.test.ts` 与 `audit-release-zip.mjs` 自动化守卫 |

---

## 6. 工程结构、质量闸门与 M0–M5 落地总表

### 6.1 实际目录结构

```text
term-trail/
├── .agents/skills/verify/SKILL.md   # 统一验证入口说明
├── .github/workflows/ci.yml         # Public 仓 GitHub Actions ubuntu-latest CI + gitleaks
├── .gitattributes                   # 跨平台行尾锁定（LF / CRLF）与二进制保护
├── LICENSE                          # MIT License
├── README.md                        # 英文主 README
├── README.zh-CN.md                  # 简体中文完整 README
├── docs/
│   ├── technical-spec.md            # 本文档（v2.3 开源公开基线与全量功能对齐版）
│   ├── privacy-policy.md            # Chrome Web Store 隐私说明（线上同步 matsuri.site）
│   └── prototype/                   # 零依赖可交互设计原型
├── scripts/
│   ├── verify-loop.mjs              # 零依赖 diff 路由验证器（verify-loop-ops v3 契约）
│   ├── verify-loop.test.mjs         # verify-loop 与纯 Node ZIP 解析器单测
│   ├── audit-release-zip.mjs        # 纯 Node 生产 zip 审计（权限/CSP/worker/零 CDN/零 rem/零泄漏）
│   ├── e2e-chrome-smoke.mjs         # 真实 Chrome CDP 端到端冒烟（DAG/回标/PDF Worker/双窗口/盲区）
│   └── check-staged-files.mjs       # staged 大文件门禁（> 1024 KB）
└── extension/
    ├── wxt.config.ts                # MV3 清单、最小权限与 build:publicAssets 本地 pdf.worker.min.mjs
    ├── package.json                 # wxt 0.21.5, defuddle, dexie, pdfjs-dist 5.4.624, vitest, jsdom
    ├── public/
    │   └── icon/{16,32,48,128}.png  # 象限 A 暖纸岩蓝三节点图标（CWS & 工具栏）
    ├── src/
    │   ├── entrypoints/             # WXT 薄入口（仅挂载真实入口，防止误扫产生多余页面）
    │   │   ├── background.ts        # SW 引导与 Chrome 事件接线
    │   │   ├── content/{index.ts,style.css} # 适配器调度、4 层 CSS.highlights 与事件捕获
    │   │   ├── sidepanel/{index.html,main.ts,style.css} # 侧栏协调、检索、AI 追问抽屉
    │   │   └── options/{index.html,main.ts,style.css}   # 双槽位 BYOK、单域授权撤销、Nano 下载与用量统计
    │   ├── background/
    │   │   ├── context-menu.ts      # 单顶级右键菜单「组内深挖「%s」」注册与点击调度
    │   │   ├── message-router.ts    # runtime.onMessage 分发与 isExtensionPageSender 守卫
    │   │   ├── port-handlers.ts     # nano-window-bridge / term-stream / trail-chat-stream 端口管理
    │   │   ├── search-deep-dive.ts  # 统一消歧、检索后置词与组内深挖编排入口
    │   │   ├── tab-group-orchestrator.ts # Tab Groups 安全编排与占位页重试
    │   │   └── trail-engine.ts      # 思维链领域引擎（含 isExcludedTrailUrl 隐私拦截）
    │   ├── content/
    │   │   └── term-card-ui.ts      # 312px px-only Shadow DOM 术语浮卡与流式取消控制器
    │   ├── sidepanel/
    │   │   ├── nano-bridge.ts       # Side Panel 端侧 Nano/Summarizer 宿主桥与真实错误诊断横幅
    │   │   ├── pdf-panel.ts         # PDF 权限检测、本地 worker 提取与术语芯片
    │   │   ├── graph-view.ts        # 零重叠分层 SVG DAG 视图
    │   │   ├── outline-view.ts      # 缩进大纲视图与收获摘录表单
    │   │   └── mastery-view.ts      # 认知盲区与已懂管理视图
    │   ├── ai/
    │   │   ├── slot-runner.ts       # 共享 BYOK 槽位执行器与中断/月份工具（无环依赖）
    │   │   ├── router.ts            # Fast 术语双槽路由、7 天缓存、消歧与连通性测试
    │   │   ├── deep-router.ts       # Deep 收敛总结与 Ask the Trail 跨页推理
    │   │   ├── prompts.ts           # 递进解释、消歧、收敛报告、跨页问答提示词
    │   │   ├── settings-store.ts    # chrome.storage.local 密钥隔离
    │   │   ├── origin-permissions.ts # optional_host_permissions 单域授权与 STATIC_ORIGINS 过滤
    │   │   ├── sse-parser.ts        # UTF-8 跨分片安全 SSE 解析
    │   │   └── providers/           # builtin-nano（仅 LanguageModel，expectedOutputs=['en'] + 回退）, builtin-summarizer, openai-compatible, anthropic, gemini-api, wiki-mdn
    │   ├── adapters/
    │   │   ├── generic.ts           # Defuddle 克隆抽取 + 文本密度门禁 + 视口懒加载
    │   │   ├── x-twitter.ts         # XAdapter（data-testid、捕获拦截、Quote 拼接、t.co 合并）
    │   │   ├── registry.ts          # 适配器调度
    │   │   └── pdf.ts               # Side Panel Window 懒加载 pdfjs-dist 文本层提取
    │   └── shared/
    │       ├── constants.ts         # 共享持久化键（SETTINGS_KEY_HOVER / SELECTION_POPUP / SEARCH_SUFFIX）
    │       ├── interaction-prefs.ts # 划词触发门控与搜索后置词归一化/去重
    │       ├── models.ts            # 全量类型与消息契约（DIAG_*）
    │       ├── db.ts                # Dexie.js v2 六表 + SessionStateMutex + storage.session
    │       ├── highlight-style.ts   # Light DOM 4 层 ::highlight() 注入
    │       ├── term-scanner.ts      # Intl.Segmenter 中文过滤 + 盲区优先 + known 静默
    │       ├── text-quote-anchor.ts # W3C TextQuoteSelector 捕获与回标
    │       ├── trail-graph.ts       # 搜索折叠、短停留隐藏、零重叠分层 SVG DAG
    │       ├── trail-search.ts      # 历史思维链多关键词全文检索
    │       ├── mastery.ts           # 盲区计数（>=2）、已懂静默、复习卡草稿导出
    │       ├── export-markdown.ts   # Mermaid 思维链 Markdown 导出
    │       ├── url-utils.ts         # URL 规范化、搜索页识别、短链识别
    │       └── privacy.ts           # 默认隐私排除域与后台 isExcludedTrailUrl
    └── tests/                       # 19 个单测/fuzz/manifest 守卫套件

### 6.2 交付与验证总表（2026-12-29）

| 里程碑 | 分支 / PR | 状态 | 关键验证证据 |
| --- | --- | --- | --- |
| **M0** | `main` (`de765ba`) | 已合并 | WXT MV3 底座、Dexie 六表、`SessionStateMutex`、`verify-loop` + CI + 自动化评审基线 |
| **M1 + M2** | PR #1 (`feat/core-mvp-highlights-tab-groups-x-adapter`) | 已合并 | 通用站零 DOM 侵入高亮、零竞态成组、X 独立 Tab Group 与 `t.co` 302 合并 Chrome 159 实测通过 |
| **M3** | PR #5 (`feat/ai-nano-byok-streaming-options`) | 已合并 | 双槽路由、7 天缓存、SSE 流式取消协议、扩展页校验、Gemini 复审 `approved` |
| **M4** | PR #3 (`feat/dag-reanchor-deep-ai-pdf`) | 已合并 | 22 节点 DAG 零重叠、AI 收敛总结、Ask the Trail、`pdf.worker.min.mjs` 零 CSP 报错、25 MB 流式上限、动态回标重试 |
| **M5 + 验证加固** | PR #4 (`feat/mastery-multiwindow-release-audit`) | 已合并 | `verify:full` 8/8 PASS（纯 Node `audit-release-zip.mjs`）、`e2e-chrome-smoke.mjs` 0 异常、`isExtensionPageSender`、`gitleaks` 0 leaks |
| **Nano 修复与模块化拆分** | PR #6 (`fix/nano-download-privacy-and-structure`) | 已合并（`e429c8e`） | Gemini 复审 `approved`；修复 `expectedOutputs` 传入 `'zh'` 导致的 `NotSupportedError` 并透出真实诊断（真机 Chrome 159 实测 `Gemini Nano 下载 1%`）；拆分 `builtin-summarizer`、`slot-runner`/`deep-router`、`message-router`/`port-handlers`、`term-card-ui` 与 5 个 sidepanel 视图模块；接入 `isExcludedTrailUrl`、重命名 `DIAG_*`、迁移 `docs/prototype/` |
| **CWS 图标与商店元数据** | PR #7 (`chore/cws-icons-and-store-metadata`) | 已合并（`b5b42e2`） | Gemini 复审 `approved`；补齐 `16/32/48/128` PNG 图标、替换去商标 `manifest.description`、`manifest-guard.test.ts` 与 `audit-release-zip.mjs` 接入图标校验，`verify:full` 8/8 PASS |
| **规格基线同步（v2.2）** | PR #8 (`docs/sync-spec-v2-2-cws-release`) | 已合并（`ba81928`） | 同步技术规格 v2.2 与 CWS 0.1.0 提审记录，对齐 `term-stream` 端口校验描述 |
| **划词防误触与后置检索词** | PR #9 (`feat/selection-toggle-and-search-suffix`) | 已合并（`fa699c2`） | 默认关闭划词弹窗（含 `Option/Alt` 临时呼出与双端同步开关）、默认后置词「什么意思」（自动去重、不污染组名）、抽离 `search-deep-dive.ts`；`verify:full` 8/8 + Chrome E2E 全绿 |
| **右键顶级深挖菜单** | PR #11 (`feat/context-menu-deep-dive`) | 已合并（`3bbfd34`） | 新增 `contextMenus` 单条顶级项「组内深挖「%s」」、`GET_SELECTION_CONTEXT`（含 `!selection.isCollapsed` 防护）与 X/Twitter 锚点透传；`verify:full` 8/8 + Chrome E2E 全绿（`ctx-menu=ok, exceptions=0`） |
| **开源公开基线与文档全量更新** | PR #12 (`chore/open-source-ci-and-docs`) | 待合并 | 仓库已公开（MIT）并解绑自托管 Runner；CI 切换至 `ubuntu-latest` 且跑绿、中英双语 `README.md` / `README.zh-CN.md`、规格升级至 `v2.3` |

### 6.3 Chrome Web Store 发布与提审记录（2026-12-28）

| 字段 | 值 |
| --- | --- |
| **Item ID** | `lnpghfgeefnhdgkhoagdknjajifembbo` |
| **Publisher** | `MatsuriMW`（non-trader，联系邮箱已验证） |
| **发布包** | `0.1.0`（构建自 `main` `b5b42e2`，`term-trail-extension-0.1.0-chrome.zip`，`647 KB`） |
| **分类 / 语言** | `Workflow & Planning` · `Chinese (China)` |
| **分发范围与定价** | `Free of charge` · `Public` · `All regions` |
| **隐私政策 URL** | `https://matsuri.site/legal/term-trail-privacy/`（`HTTP 200`） |
| **商店视觉素材** | `128×128` PNG 图标、4 张 `1280×800` 24-bit RGB PNG 截图、`440×280` 24-bit RGB PNG 小推广图 |
| **权限与数据声明** | 逐项填写 8 项权限说明；零开发者收集数据；3 项开发者政策声明全部勾选（当前表单无独立 Remote code 项）；注：`v0.1.1+` 下次上传须补充 `contextMenus` 权限用途说明 |
| **提审状态** | **`Pending review`**（2026-12-28 已确认 Broad Host Permissions 提示并提交；因 `content_scripts.matches` 覆盖 `http(s)://*/*`，可能触发深度合规审校） |
