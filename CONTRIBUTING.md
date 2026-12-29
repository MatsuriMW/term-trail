# Contributing to Term Trail

Thank you for contributing to Term Trail. This file is the concise public contract for both human contributors and automated review agents. For the full technical design reference, see [docs/technical-spec.md](docs/technical-spec.md).

## Goals

- **Zero-intrusion contextual lookup**: Render four-layer term highlights via native `CSS.highlights` with zero host DOM mutation, and display contextual definitions and sources inside an isolated WXT Shadow DOM popover.
- **Deterministic tab-group workflows**: Organize exploratory tabs with Chrome Tab Groups and maintain the trail graph, outline, mastery view, local PDF text-layer parsing, and Markdown export in Side Panel.
- **Local-first & privacy-minimal**: Prefer Chrome built-in on-device Gemini Nano (`LanguageModel` / `Summarizer`), fall back to read-only Wikipedia/MDN summaries, and support optional user-supplied BYOK endpoints directly from the Service Worker with no project backend.

## Non-Goals & Frozen Boundaries

- **No host DOM wrapping or `rem` units**: Do not inject `<span>` wrappers into host article bodies. Content UI styles under `extension/src/entrypoints/content/style.css` must use integer `px` units (never `rem`).
- **No full-page uploads or key leakage**: Only send a term plus a short local context snippet to LLM providers. Store API keys only in `chrome.storage.local` and execute external model `fetch()` calls exclusively inside the Service Worker (never in content scripts).
- **No silent static permission expansion**: Keep static `host_permissions` limited to Wikipedia and MDN. Request BYOK and remote PDF origins on demand via `optional_host_permissions`. Do not add `"offscreen"` permission or remote CDN scripts/workers without an explicit design revision.
- **No personal paths in tracked files**: Never commit local user-home paths, credentials, or private environment details.

## Ranked Design Tradeoffs

When two good changes pull in different directions, prioritize in this order:

1. **Host page safety & privacy minimization** over convenience or broader permissions.
2. **MV3 lifecycle & concurrency correctness** (Service Worker restarts, `SessionStateMutex`, tab-group drag locks) over micro-optimizations.
3. **Strict style & CSP isolation** (Shadow DOM `px`, local PDF worker, zero external scripts) over dynamic visual shortcuts.
4. **Deterministic verification & release hygiene** over unverified manual edits.
5. **UI brevity & clarity** over extra configuration surfaces.

## North Star Metrics & Verification

Use the verification entry point documented in [.agents/skills/verify/SKILL.md](.agents/skills/verify/SKILL.md):

- `npm run verify:fast`: diff-routed inner loop during development.
- `npm run verify:full`: full closure before marking a PR ready (typecheck, build, unit tests, deterministic fuzz, `wxt zip`, pure-Node release archive audit, and whitespace check).
- `npm run test:e2e:chrome`: real Chrome CDP end-to-end smoke test.

## Review Focus

When reviewing pull requests, check especially for:

- Permission creep in `extension/wxt.config.ts` or static `host_permissions`.
- Any `rem` unit, host DOM mutation, or style leakage in content UI code.
- External `fetch()` or API key access outside the Service Worker boundary.
- Race conditions across Service Worker wakeups, Dexie writes, `SessionStateMutex`, or tab-group orchestration.
- Dual-source state drift between background state, UI rendering, and action handlers.
- New non-trivial behavior missing deterministic tests (or release-archive audit impact when packaging changes).
