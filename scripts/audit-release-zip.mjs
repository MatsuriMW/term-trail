#!/usr/bin/env node
// Pure-Node production Chrome Web Store zip auditor (zero external unzip dependency).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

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

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/**
 * Parses a ZIP buffer via its Central Directory and returns a Map of entry name -> raw bytes.
 * Supports STORED (0) and DEFLATE (8) compression methods without shelling out to `unzip`.
 */
export function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const minEocdOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`Invalid ZIP archive (EOCD not found): ${zipPath}`);
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0xffff || cdOffset === 0xffffffff) {
    throw new Error(`Unsupported ZIP64 archive: ${zipPath}`);
  }
  if (cdOffset > buf.length) {
    throw new Error(`Corrupt ZIP archive (central directory out of bounds): ${zipPath}`);
  }

  const entries = new Map();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > buf.length) {
      throw new Error(`Corrupt ZIP central directory header truncated at offset ${cursor}`);
    }
    if (buf.readUInt32LE(cursor) !== CD_SIG) {
      throw new Error(`Corrupt ZIP central directory at offset ${cursor}`);
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > buf.length) {
      throw new Error(`Corrupt ZIP central directory record truncated at offset ${cursor}`);
    }
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor = nextCursor;

    if (name.endsWith('/')) continue;
    if (localHeaderOffset + 30 > buf.length) {
      throw new Error(`Corrupt ZIP local file header truncated for entry ${name}`);
    }
    if (buf.readUInt32LE(localHeaderOffset) !== LFH_SIG) {
      throw new Error(`Corrupt ZIP local file header for entry ${name}`);
    }
    const lfhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Corrupt ZIP entry data truncated for ${name}`);
    }
    const rawSlice = buf.subarray(dataStart, dataEnd);

    let data;
    if (method === 0) {
      data = rawSlice;
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for entry ${name}`);
    }
    entries.set(name, data);
  }

  return entries;
}

export function findChromeZip(outputDir = OUTPUT_DIR) {
  if (!fs.existsSync(outputDir)) {
    throw new Error(`Output directory missing: ${outputDir}`);
  }
  const zips = fs
    .readdirSync(outputDir)
    .filter((f) => f.endsWith('-chrome.zip'))
    .map((f) => {
      const full = path.join(outputDir, f);
      return { full, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (zips.length === 0) {
    throw new Error(`No *-chrome.zip found in ${outputDir}`);
  }
  return zips[0].full;
}

export function auditZipFile(zipPath) {
  const entries = readZipEntries(zipPath);
  const names = [...entries.keys()];
  const failures = [];

  if (!entries.has('manifest.json')) {
    failures.push('Missing manifest.json in release zip');
  }
  if (!entries.has('pdf.worker.min.mjs')) {
    failures.push('Missing local pdf.worker.min.mjs in release zip');
  }

  for (const name of names) {
    if (name.endsWith('.map') || /(?:^|\/)\.env(?:\.|$)/.test(name)) {
      failures.push(`Forbidden file bundled in zip: ${name}`);
    }
  }

  if (entries.has('manifest.json')) {
    const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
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
    if (
      manifest.content_security_policy?.extension_pages !==
      "script-src 'self'; object-src 'self';"
    ) {
      failures.push(`Unexpected CSP: ${JSON.stringify(manifest.content_security_policy)}`);
    }
    const icon128 = manifest.icons?.['128'];
    if (!icon128 || !entries.has(icon128)) {
      failures.push(`Missing required 128px extension icon in zip: ${icon128 ?? '(unset)'}`);
    }
  }

  for (const [name, data] of entries) {
    if (!/\.(?:js|mjs|css|html)$/i.test(name)) continue;
    const content = data.toString('utf8');

    if (content.includes('/Users/') || content.includes('/home/runner/')) {
      failures.push(`Personal/runner host path leak in ${name}`);
    }
    if (name !== 'pdf.worker.min.mjs') {
      for (const cdn of FORBIDDEN_CDNS) {
        if (content.includes(cdn)) {
          failures.push(`Forbidden CDN reference (${cdn}) in ${name}`);
        }
      }
    }
    if (name.startsWith('content-scripts/') && name.endsWith('.css')) {
      if (/\d(?:\.\d+)?rem\b/.test(content)) {
        failures.push(`Forbidden rem unit inside content script CSS: ${name}`);
      }
    }
    if (name.startsWith('content-scripts/') && name.endsWith('.js')) {
      for (const token of FORBIDDEN_CS_STRINGS) {
        if (content.includes(token)) {
          failures.push(`Forbidden token (${token}) in content script: ${name}`);
        }
      }
    }
  }

  const stat = fs.statSync(zipPath);
  return {
    ok: failures.length === 0,
    zipName: path.basename(zipPath),
    entryCount: names.length,
    sizeBytes: stat.size,
    failures,
  };
}

function runCli() {
  const zipPath = findChromeZip();
  const result = auditZipFile(zipPath);
  if (!result.ok) {
    console.error(`FAIL release-audit (${result.zipName}, ${result.sizeBytes} bytes):`);
    for (const f of result.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(
    `PASS release-audit (${result.zipName}, ${result.entryCount} entries, ${(result.sizeBytes / 1024).toFixed(1)} KB)`
  );
}

const entry = process.argv[1];
const isCli =
  entry &&
  fs.existsSync(entry) &&
  fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isCli) {
  runCli();
}
