#!/usr/bin/env node
// Zero-dependency diff-routed verification runner for term-trail (verify-loop-ops v3).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR_PREFIX = 'term-trail-verify-';
const MAX_BUFFER = 64 * 1024 * 1024;
const STEP_TIMEOUT_MS = 180_000;
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function normalizeRelPath(filePath) {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
    .trim();
}

export function parseStatusPorcelain(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  const changed = [];
  let hasStaged = false;

  for (const rawLine of lines) {
    if (rawLine.length < 4) continue;
    const x = rawLine[0];
    let filePart = rawLine.slice(3);
    const arrowIdx = filePart.indexOf(' -> ');
    if (arrowIdx !== -1) filePart = filePart.slice(arrowIdx + 4);
    const rel = normalizeRelPath(filePart);
    if (!rel) continue;
    changed.push(rel);
    if (x !== ' ' && x !== '?') hasStaged = true;
  }

  return {
    hasChanges: changed.length > 0,
    hasStaged,
    changed: [...new Set(changed)].sort(),
  };
}

export function extractTopErrors(text, limit = 5) {
  const lines = String(text || '')
    .replace(ANSI_RE, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const hits = [];
  for (const line of lines) {
    if (/^(?:FAIL|Error|AssertionError|TypeError|SyntaxError|×|✖)/i.test(line) || /error TS\d+/i.test(line)) {
      hits.push(line.slice(0, 240));
      if (hits.length >= limit) break;
    }
  }
  if (hits.length === 0 && lines.length > 0) {
    hits.push(lines[lines.length - 1].slice(0, 240));
  }
  return hits;
}

export function pruneOldVerifyDirs(baseDir, keep = 10, prefix = LOG_DIR_PREFIX) {
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const full = path.join(baseDir, entry.name);
    try {
      const mtimeNs = fs.statSync(full, { bigint: true }).mtimeNs;
      dirs.push({ full, mtimeNs });
    } catch {
      continue;
    }
  }
  dirs.sort((a, b) => (b.mtimeNs > a.mtimeNs ? 1 : b.mtimeNs < a.mtimeNs ? -1 : 0));
  let removed = 0;
  for (const item of dirs.slice(Math.max(keep, 0))) {
    try {
      fs.rmSync(item.full, { recursive: true, force: true });
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
}

function isDocOnly(rel) {
  return (
    rel.startsWith('docs/') ||
    rel.startsWith('.agents/') ||
    /^README.*\.md$/i.test(rel) ||
    rel === 'LICENSE'
  );
}

export function planVerification({
  mode = 'fast',
  changedFiles = [],
  hasStaged = false,
  withChromeE2e = false,
} = {}) {
  const files = [...new Set(changedFiles.map(normalizeRelPath).filter(Boolean))];
  const steps = [];

  if (mode === 'full') {
    steps.push({ id: 'verify-loop-test', cmd: 'npm', args: ['run', 'test:verify-loop'] });
    steps.push({ id: 'extension-typecheck', cmd: 'npm', args: ['run', 'typecheck'] });
    steps.push({ id: 'extension-build', cmd: 'npm', args: ['run', 'build'] });
    steps.push({ id: 'extension-test', cmd: 'npm', args: ['run', 'test'] });
    steps.push({ id: 'extension-fuzz', cmd: 'npm', args: ['run', 'test:fuzz'] });
    steps.push({ id: 'extension-zip', cmd: 'npm', args: ['run', 'zip'] });
    steps.push({ id: 'release-audit', cmd: 'npm', args: ['run', 'audit:release'] });
    if (withChromeE2e) {
      steps.push({ id: 'extension-e2e-chrome', cmd: 'npm', args: ['run', 'test:e2e:chrome'] });
    }
    if (hasStaged) {
      steps.push({ id: 'staged-size', cmd: 'node', args: ['scripts/check-staged-files.mjs'] });
    }
    steps.push({ id: 'diff-whitespace', cmd: 'git', args: ['diff', '--no-ext-diff', '--check'] });
    return steps;
  }

  // mode === "fast": diff-routed inner loop
  const touchedScripts = files.some((f) => f.startsWith('scripts/') || f === 'package.json' || f === 'lefthook.yml');
  const touchedExtension = files.some((f) => f.startsWith('extension/') || f.startsWith('.github/'));
  const touchedReleaseAudit = files.some(
    (f) => f === 'scripts/audit-release-zip.mjs' || f === 'extension/wxt.config.ts'
  );
  const hasNonDoc = files.some((f) => !isDocOnly(f));

  if (hasStaged) {
    steps.push({ id: 'staged-size', cmd: 'node', args: ['scripts/check-staged-files.mjs'] });
  }
  if (touchedScripts || (!hasNonDoc && files.length === 0)) {
    steps.push({ id: 'verify-loop-test', cmd: 'npm', args: ['run', 'test:verify-loop'] });
  }
  if (touchedExtension || touchedReleaseAudit || (!hasNonDoc && files.length === 0)) {
    steps.push({ id: 'extension-typecheck', cmd: 'npm', args: ['run', 'typecheck'] });
    steps.push({ id: 'extension-build', cmd: 'npm', args: ['run', 'build'] });
    steps.push({ id: 'extension-test', cmd: 'npm', args: ['run', 'test'] });
  }
  if (touchedReleaseAudit) {
    steps.push({ id: 'extension-zip', cmd: 'npm', args: ['run', 'zip'] });
    steps.push({ id: 'release-audit', cmd: 'npm', args: ['run', 'audit:release'] });
  }
  if (withChromeE2e) {
    steps.push({ id: 'extension-e2e-chrome', cmd: 'npm', args: ['run', 'test:e2e:chrome'] });
  }
  if (hasNonDoc) {
    steps.push({ id: 'diff-whitespace', cmd: 'git', args: ['diff', '--no-ext-diff', '--check'] });
  }
  return steps;
}

function parseArgs(argv) {
  let mode = 'fast';
  let base = '';
  let worktreeOnly = false;
  let withChromeE2e = false;
  let dryRun = false;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      mode = argv[++i];
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length);
    } else if (arg === '--base' && argv[i + 1]) {
      base = argv[++i];
    } else if (arg.startsWith('--base=')) {
      base = arg.slice('--base='.length);
    } else if (arg === '--worktree-only') {
      worktreeOnly = true;
    } else if (arg === '--with-chrome-e2e') {
      withChromeE2e = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--json') {
      json = true;
    }
  }
  if (mode !== 'fast' && mode !== 'full') {
    throw new Error(`Invalid --mode '${mode}' (expected fast|full)`);
  }
  return { mode, base, worktreeOnly, withChromeE2e, dryRun, json };
}

function runGitText(cwd, args) {
  const res = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: MAX_BUFFER,
  });
  return res.status === 0 ? res.stdout : '';
}

function resolveDiffState(rootDir, { base, worktreeOnly }) {
  const branch = runGitText(rootDir, ['branch', '--show-current']).trim() || 'HEAD';
  const statusOut = runGitText(rootDir, ['status', '--porcelain']);
  const status = parseStatusPorcelain(statusOut);

  let diffBase = base || '';
  const baseChanged = [];
  if (!worktreeOnly) {
    if (!diffBase) {
      const hasOriginMain = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'origin/main'], { cwd: rootDir }).status === 0;
      if (hasOriginMain && branch !== 'main') diffBase = 'origin/main';
    }
    if (diffBase) {
      const diffOut = runGitText(rootDir, ['diff', '--name-only', `${diffBase}...HEAD`]);
      for (const line of diffOut.split(/\r?\n/)) {
        const rel = normalizeRelPath(line);
        if (rel) baseChanged.push(rel);
      }
    }
  }

  return {
    branch,
    diffBase: diffBase || 'worktree',
    hasStaged: status.hasStaged,
    changedFiles: [...new Set([...baseChanged, ...status.changed])].sort(),
  };
}

function writeSummary(summary) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(os.tmpdir(), `${LOG_DIR_PREFIX}${stamp}-${process.pid}`);
  fs.mkdirSync(dir, { recursive: true });
  const summaryPath = path.join(dir, 'summary.json');
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  pruneOldVerifyDirs(os.tmpdir(), 10, LOG_DIR_PREFIX);
  return summaryPath;
}

function runCli() {
  const args = parseArgs(process.argv.slice(2));
  const startedAll = Date.now();
  const state = resolveDiffState(DEFAULT_ROOT, args);
  const steps = planVerification({
    mode: args.mode,
    changedFiles: state.changedFiles,
    hasStaged: state.hasStaged,
    withChromeE2e: args.withChromeE2e,
  });

  if (args.dryRun) {
    const planSummary = {
      ok: true,
      mode: args.mode,
      branch: state.branch,
      diffBase: state.diffBase,
      changedFiles: state.changedFiles,
      steps: steps.map((s) => ({ id: s.id, command: `${s.cmd} ${s.args.join(' ')}` })),
      metrics: { totalDurationMs: Date.now() - startedAll, stepCount: steps.length, failedSteps: 0 },
    };
    if (args.json) {
      console.log(JSON.stringify(planSummary, null, 2));
    } else {
      console.log(`[dry-run] mode=${args.mode} branch=${state.branch} diffBase=${state.diffBase}`);
      for (const s of planSummary.steps) console.log(`  - ${s.id}: ${s.command}`);
      console.log(`Metrics: totalDurationMs=${planSummary.metrics.totalDurationMs} steps=${steps.length} mode=${args.mode}`);
    }
    return;
  }

  const results = [];
  let allOk = true;
  for (const step of steps) {
    const started = Date.now();
    const res = spawnSync(step.cmd, step.args, {
      cwd: DEFAULT_ROOT,
      encoding: 'utf8',
      windowsHide: true,
      timeout: STEP_TIMEOUT_MS,
      maxBuffer: MAX_BUFFER,
      env: { ...process.env },
    });
    const durationMs = Date.now() - started;
    const ok = res.status === 0;
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    results.push({
      id: step.id,
      ok,
      durationMs,
      exitCode: res.status,
      errors: ok ? [] : extractTopErrors(combined),
    });
    if (!ok) {
      allOk = false;
      if (!args.json) {
        console.error(`FAIL ${step.id} (${durationMs}ms):`);
        for (const err of extractTopErrors(combined)) console.error(`  ${err}`);
      }
      break;
    }
    if (!args.json) {
      console.log(`PASS ${step.id} (${durationMs}ms)`);
    }
  }

  const totalDurationMs = Date.now() - startedAll;
  const failedSteps = results.filter((r) => !r.ok).length;
  const summary = {
    ok: allOk,
    mode: args.mode,
    branch: state.branch,
    diffBase: state.diffBase,
    steps: results,
    metrics: {
      totalDurationMs,
      stepCount: results.length,
      failedSteps,
    },
  };
  const summaryPath = writeSummary(summary);

  if (args.json) {
    console.log(JSON.stringify({ ...summary, summaryPath }, null, 2));
  } else {
    console.log(`Summary: ${summaryPath}`);
    console.log(`Metrics: totalDurationMs=${totalDurationMs} steps=${results.length} failed=${failedSteps} mode=${args.mode}`);
  }
  if (!allOk) process.exit(1);
}

const entry = process.argv[1];
const isCli =
  entry &&
  fs.existsSync(entry) &&
  fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isCli) {
  runCli();
}
