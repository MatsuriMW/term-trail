import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  extractTopErrors,
  parseStatusPorcelain,
  planVerification,
  pruneOldVerifyDirs,
} from './verify-loop.mjs';

test('parseStatusPorcelain parses modified, renamed, and staged paths', () => {
  const res = parseStatusPorcelain(
    'M  extension/src/shared/db.ts\nR  old.ts -> extension/src/new.ts\n?? docs/note.md\n'
  );
  assert.equal(res.hasChanges, true);
  assert.equal(res.hasStaged, true);
  assert.deepEqual(res.changed, [
    'docs/note.md',
    'extension/src/new.ts',
    'extension/src/shared/db.ts',
  ]);
});

test('planVerification routes fast mode by changed paths and runs all checks in full mode', () => {
  const docsOnly = planVerification({ mode: 'fast', changedFiles: ['docs/technical-spec.md'] });
  assert.deepEqual(docsOnly, []);

  const scriptsOnly = planVerification({ mode: 'fast', changedFiles: ['scripts/verify-loop.mjs'] });
  assert.deepEqual(scriptsOnly.map((s) => s.id), ['verify-loop-test', 'diff-whitespace']);

  const extOnly = planVerification({
    mode: 'fast',
    changedFiles: ['extension/src/shared/db.ts'],
    hasStaged: true,
  });
  assert.deepEqual(extOnly.map((s) => s.id), [
    'staged-size',
    'extension-typecheck',
    'extension-build',
    'extension-test',
    'diff-whitespace',
  ]);

  const full = planVerification({ mode: 'full', changedFiles: ['README.md'], hasStaged: false });
  assert.deepEqual(full.map((s) => s.id), [
    'verify-loop-test',
    'extension-typecheck',
    'extension-build',
    'extension-test',
    'extension-fuzz',
    'extension-zip',
    'release-audit',
    'diff-whitespace',
  ]);
});

test('extractTopErrors filters ANSI escapes and prioritizes high-signal failures', () => {
  const sample = '\u001b[31mFAIL tests/foo.test.ts\u001b[0m\nsrc/a.ts:1:1 - error TS2322: bad type\nok\n';
  const errors = extractTopErrors(sample, 3);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^FAIL tests\/foo\.test\.ts$/);
  assert.match(errors[1], /error TS2322/);
});

test('pruneOldVerifyDirs keeps only the newest N directories', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-prune-test-'));
  try {
    for (let i = 0; i < 4; i++) {
      const dir = path.join(tmp, `term-trail-verify-0${i}`);
      fs.mkdirSync(dir);
      const t = new Date(1_700_000_000_000 + i * 1000);
      fs.utimesSync(dir, t, t);
    }
    const removed = pruneOldVerifyDirs(tmp, 2, 'term-trail-verify-');
    assert.equal(removed, 2);
    const left = fs.readdirSync(tmp).sort();
    assert.deepEqual(left, ['term-trail-verify-02', 'term-trail-verify-03']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verify-loop CLI supports --dry-run --json and matches ci.yml', () => {
  const out = execFileSync(process.execPath, ['scripts/verify-loop.mjs', '--mode', 'full', '--dry-run', '--json'], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.mode, 'full');
  assert.equal(typeof parsed.metrics.totalDurationMs, 'number');

  const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /npm run verify:full/);
  assert.doesNotMatch(ci, /distribution:\s*["']?temurin/i);
});
