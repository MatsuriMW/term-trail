---
name: verify
description: Project verification entry for term-trail using diff-routed npm run verify:fast (inner loop) and npm run verify:full (closure before PR ready).
---

# Term Trail Verify Skill

Use `scripts/verify-loop.mjs` as the single verification entry point:

```sh
# 1. Inner loop: diff-routed fast verification
npm run verify:fast

# 2. Closure before PR ready: verify-loop tests + typecheck + build + vitest + deterministic fuzz + whitespace check
npm run verify:full

# Inspect planned routing without running commands
node scripts/verify-loop.mjs --mode full --dry-run --json

# Deterministic or custom-seed core fuzzing
FUZZ_SEED=20261228 FUZZ_ITERS=200 npm run test:fuzz
```

Every run writes `summary.json` under the system temp directory (`term-trail-verify-<stamp>-<pid>/summary.json`, keeping the newest 10 runs) and prints a single `Metrics:` summary line.

For browser-level verification of `extension/.output/chrome-mv3`, load the unpacked extension in Google Chrome (`chrome://extensions` → Developer mode → Load unpacked) or run the CDP end-to-end checks against a live MDN/X/Options flow.
