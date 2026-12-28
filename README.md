# Term Trail

Wiseone-style term lookup, deterministic Chrome Tab Groups, and cross-site thought-trail Side Panel extension (Manifest V3).

## Layout

- `docs/technical-spec.md`: architecture specification (v1.3)
- `prototype/`: zero-dependency interactive prototype
- `extension/`: WXT + TypeScript + Dexie.js Chrome extension
- `scripts/verify-loop.mjs`: zero-dependency diff-routed verification runner (`verify-loop-ops` v3 contract)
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

# Full closure before PR ready
npm run verify:full

# Deterministic core fuzz tests
FUZZ_SEED=20261228 FUZZ_ITERS=200 npm run test:fuzz
```
