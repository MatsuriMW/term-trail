# Term Trail

English | [简体中文](./README.zh-CN.md)

A local-first **Chrome Manifest V3** extension (Chrome 142+) for **contextual term lookup**, **deterministic Chrome Tab Groups**, and **cross-site thought trails** in the Side Panel.

- **Zero host-DOM mutation**: renders 4 semantic highlight layers via native `CSS.highlights` and hit-tests with `highlightsFromPoint()`.
- **Local-first AI & BYOK**: built-in Gemini Nano first, Wikipedia / MDN zero-key fallback, optional direct BYOK (`OpenAI-compatible`, `Anthropic`, `Gemini API`, local `Ollama`). No developer-operated backend server.
- **Race-free research organization**: deep-dive searches automatically open into Chrome Tab Groups and record a navigable outline + layered SVG DAG in the Side Panel.
- **License**: [MIT](./LICENSE) · **Chrome Web Store**: `v0.1.0` submitted · **Privacy Policy**: [docs/privacy-policy.md](./docs/privacy-policy.md) ([live](https://matsuri.site/legal/term-trail-privacy/))

---

## Core Features

### 1. Zero-DOM-Mutation 4-Layer Highlighting & Floating Card
- Extracts readable prose via **Defuddle** (with text-density gating and viewport lazy scanning via `IntersectionObserver`) and local `Intl.Segmenter` pre-tokenization.
- Paints 4 `CSS.highlights` layers directly into Light DOM (`document.adoptedStyleSheets`, with `<style>` fallback) — never wraps host text in `<span>`, keeping React/Vue/Next.js hydration and virtual scrolling intact:
  - `term-trail-hl`: standard slate-blue dotted underline.
  - `term-trail-hl-blindspot`: terms looked up `≥ 2` times across sessions (not marked known), highlighted with priority in cinnabar solid underline + subtle tint.
  - `term-trail-hl-note`: saved footnotes re-anchored via W3C `TextQuoteSelector` (`exact + prefix + suffix`).
  - `term-trail-hl-active`: term currently anchored to the open card.
- Floating lookup card (`312px` fixed width, integer `px` only, zero `rem`) lives inside WXT `createShadowRootUi` for bidirectional style isolation.

### 2. Anti-Accidental-Trigger Interactions
- **Click highlighted terms** to open contextual definitions (`plain` / `technical` toggle).
- **Hover preview (450 ms)** is **off by default** (toggle in Side Panel footer).
- **Auto text-selection popup** is **off by default** (synced toggle in Side Panel footer and Options page). When off:
  - Hold **`Option / Alt`** while selecting 2–24 characters to open the card temporarily.
  - Or **right-click selected text** → top-level **`组内深挖「%s」`** context menu item (registered as a single top-level `selection` item so Chrome keeps it out of a submenu; ignores collapsed carets and preserves page context + X/Twitter tweet scope).

### 3. Deterministic Tab Groups & Search Deep Dive
- Uses a 3-step race-free sequence: `tabs.create({ url: 'about:blank' })` → `safeGroupTabs()` (with drag-lock backoff retries and pinned/multi-topic feed protection) → `chrome.search.query({ text, tabId })` using the user's default search engine.
- **Configurable search suffix**: all `mode: 'search'` deep dives (highlighted term, selection card, right-click menu, Side Panel PDF) append a configurable suffix (default **`什么意思`**, editable or clearable in Options) after optional disambiguation, with automatic deduplication and **zero pollution** of `term`, Tab Group title, or trail title.

### 4. Cross-Site Thought Trail Side Panel
- **Outline view** (indented branch tree with inline takeaways and footnote chips) and **zero-overlap layered SVG DAG**.
- Search-hub folding (Google / Bing / Kagi / DuckDuckGo / Perplexity / Baidu / MDN) and `< 3s` bounce hiding toggles.
- Multi-window focus isolation (`activeFocusByWindow`), full-text history search across titles/footnotes/takeaways, cognitive blind-spot mastery view (`known` silencing & `≥ 2` lookup surfacing), and one-click click-to-focus / restore for closed tabs.
- Export trails to **Markdown with Mermaid diagrams** and blind spots to **flashcard drafts**.

### 5. Local-First 3-Tier AI & BYOK
- **Tier 1 (Default, Free, On-Device)**: Chrome Built-in Gemini Nano (`LanguageModel` / `Summarizer`), hosted in the Side Panel window context for warm sessions and user-gesture downloads.
- **Tier 2 (Zero-Key Fallback)**: Wikipedia / MDN public summary APIs with a 7-day IndexedDB (`Dexie.js`) cache.
- **Tier 3 (Optional BYOK)**: Direct browser-to-provider calls for `OpenAI-compatible`, `Anthropic`, `Gemini API`, or local `Ollama` via per-origin `optional_host_permissions`. API keys live exclusively in `chrome.storage.local` and all external `fetch()` calls execute inside the Background Service Worker — never in Content Scripts.
- Includes **AI Convergence Report** (causal summary, unresolved tensions, Obsidian wikilinks) and **Ask the Trail** (streaming cross-page Q&A with `[Page Title]` citations).

### 6. X (Twitter) & Local PDF Support
- **X (Twitter) Adapter (`XAdapter`)**: anchors on stable `data-testid` attributes, intercepts card clicks in capture phase when hitting a highlighted term, handles virtual-scroll Range cleanup, concatenates Quote Tweet / Thread context, isolates `x.com/home` per-tweet Tab Groups, and collapses `t.co` redirects.
- **Local PDF Text Layer**: extracts text in the Side Panel Window context using a locally bundled `pdf.worker.min.mjs` (zero CDN, strict CSP `script-src 'self'; object-src 'self';`). Authenticated remote PDFs request per-origin optional permissions (`credentials: 'include'`, 25 MB cap); local `file:///*.pdf` guides users to enable file URL access.

---

## Privacy & Permissions

| Scope | Permission / Rule | Purpose |
| --- | --- | --- |
| Static `host_permissions` | `https://*.wikipedia.org/*`, `https://developer.mozilla.org/*` | Zero-key read-only term summaries on cache miss |
| Optional `optional_host_permissions` | `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` | Requested per-origin on user click for BYOK gateways or remote PDFs (revocable in Options) |
| Extension APIs | `tabs`, `tabGroups`, `webNavigation`, `sidePanel`, `search`, `contextMenus`, `storage`, `activeTab` | Tab Group orchestration, navigation attribution, Side Panel, default search, single top-level selection menu, local storage |
| Default excluded hosts | `mail.google.com`, `outlook.live.com`, `*.1password.com`, `*.bitwarden.com`, `localhost`, `127.0.0.1` | Enforced symmetrically in `content_scripts.exclude_matches` and SW `isExcludedTrailUrl()` (local `file:///*.pdf` allowed) |
| Minimal context | Term + `≤ 200` chars surrounding context | Full page prose and form inputs are never uploaded for term lookup |
| Local storage | Dexie.js v2 (6 IndexedDB tables) + `chrome.storage.session` (serialized via `SessionStateMutex`) + `chrome.storage.local` | All trails, footnotes, mastery stats, and BYOK keys remain on device |

Read the full policy: [docs/privacy-policy.md](./docs/privacy-policy.md) · Live URL: https://matsuri.site/legal/term-trail-privacy/

---

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt+T` | Toggle term highlights on the active tab |
| `Alt+Shift+T` | Open / focus the Term Trail Side Panel |
| `Option / Alt` + drag select | Temporarily open the lookup card for 2–24 chars (when auto selection popup is off) |
| `Escape` | Close the floating lookup card |

---

## Architecture

```mermaid
flowchart LR
  subgraph Host["Host Webpage (Zero DOM Mutation)"]
    CS["Content Script\nDefuddle / XAdapter / Intl.Segmenter"]
    HL["CSS.highlights\n4 semantic layers"]
    SD["Shadow DOM Card\n312px / px-only"]
    CS --> HL
    CS --> SD
  end

  subgraph SW["Background Service Worker"]
    MR["message-router / port-handlers"]
    CM["context-menu\n(single top-level item)"]
    SDD["search-deep-dive\n(disambiguate + suffix)"]
    TG["tab-group-orchestrator"]
    TE["trail-engine\n(attribution + privacy guard)"]
    AI["ai/router & deep-router"]
    MR --> SDD
    CM --> SDD
    SDD --> TG
    TG --> TE
    MR --> AI
  end

  subgraph Store["Local Storage"]
    SS["chrome.storage.session\n(SessionStateMutex)"]
    IDB["IndexedDB (Dexie v2)\n6 tables"]
    LOC["chrome.storage.local\n(AI keys & prefs)"]
  end

  subgraph UI["Extension Pages"]
    SP["Side Panel\nOutline / SVG DAG / PDF / Nano Bridge"]
    OPT["Options\nDual-slot BYOK / Origins / Usage"]
  end

  CS <--> MR
  SW <--> SS
  SW <--> IDB
  SW <--> LOC
  SW <--> UI
```

### Repository Layout

```text
term-trail/
├── .github/workflows/ci.yml        # GitHub Actions ubuntu-latest CI + gitleaks
├── .agents/skills/verify/SKILL.md  # Unified verification entry guide
├── docs/
│   ├── technical-spec.md           # Full technical specification (v2.3)
│   ├── privacy-policy.md           # Chrome Web Store privacy policy
│   └── prototype/                  # Zero-dependency interactive design prototype
├── scripts/
│   ├── verify-loop.mjs             # Diff-routed verification runner (verify-loop-ops v3)
│   ├── verify-loop.test.mjs        # verify-loop & pure-Node ZIP parser tests
│   ├── audit-release-zip.mjs       # Pure-Node release zip auditor (zero unzip dependency)
│   ├── e2e-chrome-smoke.mjs        # Real Chrome CDP smoke test (DAG/re-anchor/PDF/alt-select/contextMenus)
│   └── check-staged-files.mjs      # Staged blob size guard (> 1024 KB)
└── extension/
    ├── wxt.config.ts               # MV3 manifest, minimal permissions & local pdf.worker.min.mjs
    ├── public/icon/{16,32,48,128}.png
    ├── src/
    │   ├── entrypoints/            # WXT entrypoints: background, content, sidepanel, options
    │   ├── background/             # context-menu, message-router, port-handlers, search-deep-dive, tab-group-orchestrator, trail-engine
    │   ├── content/                # term-card-ui (312px px-only Shadow DOM card)
    │   ├── sidepanel/              # nano-bridge, pdf-panel, graph-view, outline-view, mastery-view
    │   ├── ai/                     # slot-runner, router, deep-router, prompts, settings-store, origin-permissions, sse-parser, providers/*
    │   ├── adapters/               # registry, generic (Defuddle), x-twitter, pdf (dynamic pdfjs-dist)
    │   └── shared/                 # constants, interaction-prefs, models, db, highlight-style, term-scanner, text-quote-anchor, trail-graph, trail-search, mastery, export-markdown, url-utils, privacy
    └── tests/                      # 19 unit, fuzz & manifest-guard suites
```

---

## Local Development

Requirements: **Node.js 24+** and **Google Chrome 142+**.

```sh
npm --prefix extension ci
npm run build
```

Load `extension/.output/chrome-mv3` in `chrome://extensions` (**Developer mode** → **Load unpacked**).

## Verification

```sh
# Diff-routed inner loop
npm run verify:fast

# Full 8-step closure (verify-loop tests, typecheck, build, vitest, fuzz, wxt zip, pure-Node release audit, whitespace check)
npm run verify:full

# Real Chrome CDP end-to-end smoke test (DAG, W3C re-anchor, PDF worker CSP, dual-window, alt-select, search suffix, contextMenus)
npm run test:e2e:chrome

# Deterministic core fuzz tests
FUZZ_SEED=20261228 FUZZ_ITERS=200 npm run test:fuzz
```

Every `verify:full` run builds the Chrome package under `extension/.output/` and audits it in pure Node.js (`scripts/audit-release-zip.mjs`) for minimal `host_permissions`, strict CSP, bundled `pdf.worker.min.mjs`, `128px` icon, zero `rem` in content-script CSS, zero CDNs, zero `.map`/`.env`, zero personal host paths, and zero leaked provider/key tokens in content scripts.

---

## Documentation

- [Technical Specification (v2.3, Chinese)](./docs/technical-spec.md)
- [Privacy Policy](./docs/privacy-policy.md)

## License

[MIT](./LICENSE) © 2026 MatsuriMW
