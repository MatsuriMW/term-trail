# Term Trail 隐私政策 / Privacy Policy

生效日期：2026-12-28

## 1. 本地优先与零自有服务器
Term Trail 是一款无后端中转服务器的 Chrome Manifest V3 扩展。你的浏览思维链、术语注脚、认知盲区统计、模型配置与 API Key **全部保存在本机浏览器内**（`IndexedDB` 与 `chrome.storage.local` / `chrome.storage.session`）。开发者不收集、不存储、不出售任何用户数据。

## 2. 权限与网络请求边界
- **默认静态主机权限**：仅声明 `https://*.wikipedia.org/*` 与 `https://developer.mozilla.org/*`，用于免 Key 术语摘要查询（仅在用户点选术语且本地缓存未命中时发起只读 GET）。
- **按需单域授权（`optional_host_permissions`）**：仅当你在设置页主动配置 BYOK 模型网关（OpenAI / Anthropic / Gemini / Ollama / 兼容网关）或主动点击解析远端 PDF 时，才按**单个域名**弹窗请求授权。可随时在设置页「已授权域名」一键撤销。
- **敏感页面排除**：默认通过 `exclude_matches` 跳过 `mail.google.com`、`outlook.live.com`、`*.1password.com`、`*.bitwarden.com`、`localhost` 与 `127.0.0.1` 等隐私或本地管理页。
- **API Key 隔离**：所有 BYOK 密钥仅保存在 `chrome.storage.local`（绝不写入网页 `localStorage`），所有外部模型 `fetch()` 仅在扩展 Background Service Worker 中发起，Content Script 无法读取密钥。

## 3. 端侧 AI 与 PDF 解析
- 端侧 Gemini Nano（`LanguageModel` / `Summarizer`）优先在 Side Panel 窗口上下文运行，原文不出本机。
- PDF 文本层解析使用扩展内本地打包的 `pdf.worker.min.mjs`（零外部 CDN 脚本），严格遵循 `script-src 'self'; object-src 'self';`。
- 本地 `file:///*.pdf` 默认无读取权限，需用户自行在 `chrome://extensions` 开启「允许访问文件网址」。

## 4. 数据控制与导出
- 你可随时在侧栏将思维链与盲区复习卡导出为纯文本 Markdown 文件。
- 卸载扩展或清理浏览器扩展存储即可彻底删除所有本地记录。

---

## English Summary
Term Trail runs strictly locally with no developer-operated backend server. Trails, footnotes, mastery stats, and optional BYOK keys remain on your device (`IndexedDB` / `chrome.storage`). Static host permissions are limited to Wikipedia and MDN; BYOK endpoints and remote PDFs require explicit per-origin optional permissions that can be revoked anytime. PDF parsing runs via a locally bundled `pdf.worker.min.mjs` with zero remote scripts or CDNs.
