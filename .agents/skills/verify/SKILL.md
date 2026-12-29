---
name: verify
description: Project verification entry for term-trail using diff-routed npm run verify:fast (inner loop), npm run verify:full (8-step closure including wxt zip & pure-Node release audit), and optional real Chrome CDP smoke.
---

# Term Trail Verify Skill

Use `scripts/verify-loop.mjs` as the single verification entry point:

```sh
# 1. Inner loop: diff-routed fast verification (auto-adds zip + release audit when touching wxt.config.ts or audit-release-zip.mjs)
npm run verify:fast

# 2. Closure before PR ready: verify-loop tests + typecheck + build + vitest + deterministic fuzz + wxt zip + pure-Node release audit + whitespace check
npm run verify:full

# 3. Real Chrome 159 CDP end-to-end smoke (skips cleanly if Chrome is absent unless --require-chrome is passed)
npm run test:e2e:chrome
node scripts/verify-loop.mjs --mode full --with-chrome-e2e

# Inspect planned routing without running commands
node scripts/verify-loop.mjs --mode full --dry-run --json

# Deterministic or custom-seed core fuzzing
FUZZ_SEED=20261228 FUZZ_ITERS=200 npm run test:fuzz
```

Every run writes `summary.json` under the system temp directory (`term-trail-verify-<stamp>-<pid>/summary.json`, keeping the newest 10 runs) and prints a single `Metrics:` summary line.

Note: Linux CI runs on `ubuntu-latest` without a bundled Chrome binary, so `scripts/audit-release-zip.mjs` uses pure Node.js (`zlib.inflateRawSync`) with zero `unzip` dependency, and Chrome CDP E2E runs locally via `npm run test:e2e:chrome`.

## Close-Out Re-Anchor

Before marking a long-session change or PR ready, re-read `CONTRIBUTING.md` (`Non-Goals & Frozen Boundaries` and `Ranked Design Tradeoffs`) to verify the diff did not expand permissions, leak keys or host DOM mutations, or drift from intended scope.
