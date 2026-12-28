# Term Trail

Contextual term lookup, deterministic Chrome Tab Groups, and cross-site thought-trail Side Panel extension (Manifest V3).

## Layout

- `docs/technical-spec.md`: architecture specification (v2.2, synced with modular refactor, Nano fix & CWS 0.1.0 submission baseline)
- `docs/privacy-policy.md`: Chrome Web Store privacy policy (live at https://matsuri.site/legal/term-trail-privacy/)
- `docs/prototype/`: zero-dependency interactive design prototype
- `extension/`: WXT + TypeScript + Defuddle + Dexie.js + local `pdfjs-dist` Chrome extension
- `scripts/verify-loop.mjs`: zero-dependency diff-routed verification runner (`verify-loop-ops` v3 contract)
- `scripts/audit-release-zip.mjs`: pure-Node production zip auditor (zero external `unzip` dependency)
- `scripts/e2e-chrome-smoke.mjs`: real Chrome CDP end-to-end smoke test (DAG, W3C re-anchor, PDF worker CSP, dual-window, mastery)
- `scripts/check-staged-files.mjs`: staged blob size guard (`> 1024 KB`)

## Local Development

```sh
cd extension && npm install
cd .. && npm run build
```

Load `extension/.output/chrome-mv3` in `chrome://extensions` (Developer mode → Load unpacked).

## Verification

```sh
# Inner loop (diff-routed)
npm run verify:fast

# Full closure before PR ready (8 steps: unit, typecheck, build, vitest, fuzz, wxt zip, pure-Node release audit, diff-check)
npm run verify:full

# Real Chrome CDP smoke test
npm run test:e2e:chrome

# Deterministic core fuzz tests
FUZZ_SEED=20261228 FUZZ_ITERS=200 npm run test:fuzz
```
