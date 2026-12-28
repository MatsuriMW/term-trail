#!/usr/bin/env node
// Audits the production Chrome Web Store zip produced by `wxt zip`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DIR = path.join(ROOT, 'extension', '.output');

const EXPECTED_HOST_PERMISSIONS = [
  'https://*.wikipedia.org/*',
  'https://developer.mozilla.org/*',
];
const FORBIDDEN_CDNS = [
  'cdnjs.cloudflare.com',
  'unpkg.com',
  'cdn.jsdelivr.net',
  'esm.sh',
  'fonts.googleapis.com',
];
const FORBIDDEN_CS_STRINGS = [
  'wikipedia.org/api',
  'developer.mozilla.org/api',
  'api.anthropic.com',
  'api.openai.com',
  'generativelanguage.googleapis.com',
  'anthropic-dangerous-direct-browser-access',
  'termTrailAiSettings',
  'pdf.worker',
  'pdfjsLib',
];

function findChromeZip() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    throw new Error(`Output directory missing: ${OUTPUT_DIR}`);
  }
  const zips = fs
    .readdirSync(OUTPUT_DIR)
    .filter((f) => f.endsWith('-chrome.zip'))
    .map((f) => {
      const full = path.join(OUTPUT_DIR, f);
      return { full, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (zips.length === 0) {
    throw new Error(`No *-chrome.zip found in ${OUTPUT_DIR}`);
  }
  return zips[0].full;
}

function readZipEntry(zipPath, entry) {
  return execFileSync('unzip', ['-p', zipPath, entry], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function main() {
  const zipPath = findChromeZip();
  const listOut = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
  const entries = listOut
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const failures = [];
  if (!entries.includes('manifest.json')) {
    failures.push('Missing manifest.json in release zip');
  }
  if (!entries.includes('pdf.worker.min.mjs')) {
    failures.push('Missing local pdf.worker.min.mjs in release zip');
  }

  for (const entry of entries) {
    if (entry.endsWith('.map') || /(?:^|\/)\.env(?:\.|$)/.test(entry)) {
      failures.push(`Forbidden file bundled in zip: ${entry}`);
    }
  }

  const manifest = JSON.parse(readZipEntry(zipPath, 'manifest.json'));
  if (manifest.manifest_version !== 3) {
    failures.push(`Expected manifest_version 3, got ${manifest.manifest_version}`);
  }
  if (manifest.minimum_chrome_version !== '142') {
    failures.push(`Expected minimum_chrome_version 142, got ${manifest.minimum_chrome_version}`);
  }
  const actualHosts = [...(manifest.host_permissions || [])].sort();
  if (JSON.stringify(actualHosts) !== JSON.stringify([...EXPECTED_HOST_PERMISSIONS].sort())) {
    failures.push(`Unexpected host_permissions: ${JSON.stringify(actualHosts)}`);
  }
  if (manifest.content_security_policy?.extension_pages !== "script-src 'self'; object-src 'self';") {
    failures.push(`Unexpected CSP: ${JSON.stringify(manifest.content_security_policy)}`);
  }

  for (const entry of entries) {
    if (!/\.(?:js|mjs|css|html)$/i.test(entry)) continue;
    // Skip vendor pdf.worker.min.mjs from personal-path/CDN regex scanning noise? Keep host path check on all!
    const content = readZipEntry(zipPath, entry);

    if (content.includes('/Users/') || content.includes('/home/runner/')) {
      failures.push(`Personal/runner host path leak in ${entry}`);
    }
    if (entry !== 'pdf.worker.min.mjs') {
      for (const cdn of FORBIDDEN_CDNS) {
        if (content.includes(cdn)) {
          failures.push(`Forbidden CDN reference (${cdn}) in ${entry}`);
        }
      }
    }
    if (entry.startsWith('content-scripts/') && entry.endsWith('.css')) {
      if (/\d(?:\.\d+)?rem\b/.test(content)) {
        failures.push(`Forbidden rem unit inside content script CSS: ${entry}`);
      }
    }
    if (entry.startsWith('content-scripts/') && entry.endsWith('.js')) {
      for (const token of FORBIDDEN_CS_STRINGS) {
        if (content.includes(token)) {
          failures.push(`Forbidden token (${token}) in content script: ${entry}`);
        }
      }
    }
  }

  const stat = fs.statSync(zipPath);
  if (failures.length > 0) {
    console.error(`FAIL release-audit (${path.basename(zipPath)}, ${stat.size} bytes):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }

  console.log(
    `PASS release-audit (${path.basename(zipPath)}, ${entries.length} entries, ${(stat.size / 1024).toFixed(1)} KB)`
  );
}

main();
