import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { auditZipFile, readZipEntries } from './audit-release-zip.mjs';
import {
  extractTopErrors,
  parseStatusPorcelain,
  planVerification,
  pruneOldVerifyDirs,
} from './verify-loop.mjs';

function buildTestZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const [name, content, compress = true] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const payload = compress ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = compress ? 8 : 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + payload.length;
  }
  const cdSize = cdParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...cdParts, eocd]);
}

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

  const auditFast = planVerification({
    mode: 'fast',
    changedFiles: ['scripts/audit-release-zip.mjs'],
  });
  assert.deepEqual(auditFast.map((s) => s.id), [
    'verify-loop-test',
    'extension-typecheck',
    'extension-build',
    'extension-test',
    'extension-zip',
    'release-audit',
    'diff-whitespace',
  ]);

  const fullWithE2e = planVerification({
    mode: 'full',
    changedFiles: ['README.md'],
    withChromeE2e: true,
  });
  assert.ok(fullWithE2e.some((s) => s.id === 'extension-e2e-chrome'));
});

test('pure-Node auditZipFile reads deflated/stored ZIP entries and catches leaks', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-zip-audit-'));
  try {
    const validManifest = JSON.stringify({
      manifest_version: 3,
      minimum_chrome_version: '142',
      icons: { 128: 'icon/128.png' },
      host_permissions: ['https://*.wikipedia.org/*', 'https://developer.mozilla.org/*'],
      content_security_policy: { extension_pages: "script-src 'self'; object-src 'self';" },
    });
    const goodZip = path.join(tmp, 'good-chrome.zip');
    fs.writeFileSync(
      goodZip,
      buildTestZip([
        ['manifest.json', validManifest, true],
        ['icon/128.png', 'png', false],
        ['pdf.worker.min.mjs', 'export default 1;', false],
        ['content-scripts/content.css', '.tt-card{width:312px;font-size:13px;}', true],
        ['content-scripts/content.js', 'console.log("clean");', true],
      ])
    );
    assert.equal(readZipEntries(goodZip).size, 5);
    assert.equal(auditZipFile(goodZip).ok, true);

    const badZip = path.join(tmp, 'bad-chrome.zip');
    fs.writeFileSync(
      badZip,
      buildTestZip([
        ['manifest.json', validManifest, true],
        ['content-scripts/content.css', '.tt-card{font-size:1rem;}', true],
        ['content-scripts/content.js', 'const p="/Users/dev/secret"; const k="termTrailAiSettings";', true],
        ['sidepanel.js.map', '{}', false],
      ])
    );
    const badRes = auditZipFile(badZip);
    assert.equal(badRes.ok, false);
    assert.ok(badRes.failures.some((f) => f.includes('pdf.worker.min.mjs')));
    assert.ok(badRes.failures.some((f) => f.includes('128px extension icon')));
    assert.ok(badRes.failures.some((f) => f.includes('rem unit')));
    assert.ok(badRes.failures.some((f) => f.includes('Personal/runner host path')));
    assert.ok(badRes.failures.some((f) => f.includes('termTrailAiSettings')));
    assert.ok(badRes.failures.some((f) => f.includes('.map')));

    const zip64 = path.join(tmp, 'zip64.zip');
    const zip64Buf = Buffer.alloc(22);
    zip64Buf.writeUInt32LE(0x06054b50, 0);
    zip64Buf.writeUInt16LE(0xffff, 10);
    fs.writeFileSync(zip64, zip64Buf);
    assert.throws(() => readZipEntries(zip64), /ZIP64/i);

    const truncZip = path.join(tmp, 'truncated.zip');
    const truncBuf = Buffer.alloc(22);
    truncBuf.writeUInt32LE(0x06054b50, 0);
    truncBuf.writeUInt16LE(1, 10);
    truncBuf.writeUInt32LE(999, 16);
    fs.writeFileSync(truncZip, truncBuf);
    assert.throws(() => readZipEntries(truncZip), /out of bounds|truncated|Corrupt/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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
