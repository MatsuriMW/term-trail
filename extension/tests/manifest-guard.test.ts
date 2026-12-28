import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EXCLUDED_MATCHES } from '../src/shared/privacy';

const OUTPUT_DIR = resolve(process.cwd(), '.output/chrome-mv3');
const MANIFEST_PATH = resolve(OUTPUT_DIR, 'manifest.json');
const CONTENT_CSS_PATH = resolve(process.cwd(), 'src/entrypoints/content/style.css');

describe('MV3 manifest & v1.3 red-line guards', () => {
  it('enforces minimal host_permissions, optional_host_permissions, CSP, and exclude_matches', () => {
    expect(existsSync(MANIFEST_PATH)).toBe(true);
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as {
      manifest_version: number;
      minimum_chrome_version: string;
      permissions: string[];
      host_permissions: string[];
      optional_host_permissions: string[];
      content_security_policy: { extension_pages: string };
      side_panel?: { default_path?: string };
      options_ui?: { page?: string; open_in_tab?: boolean };
      options_page?: string;
      icons?: Record<string, string>;
      content_scripts?: Array<{ matches: string[]; exclude_matches?: string[] }>;
      commands?: Record<string, unknown>;
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.minimum_chrome_version).toBe('142');
    expect(manifest.permissions).toContain('contextMenus');
    expect(manifest.permissions).not.toContain('offscreen');
    for (const sz of ['16', '32', '48', '128']) {
      const iconRel = manifest.icons?.[sz];
      expect(iconRel).toBeTruthy();
      expect(existsSync(resolve(OUTPUT_DIR, iconRel!))).toBe(true);
    }
    expect(manifest.host_permissions.sort()).toEqual([
      'https://*.wikipedia.org/*',
      'https://developer.mozilla.org/*',
    ]);
    expect(manifest.optional_host_permissions).toEqual(
      expect.arrayContaining([
        'https://*/*',
        'http://localhost/*',
        'http://127.0.0.1/*',
      ])
    );
    expect(manifest.content_security_policy.extension_pages).toBe(
      "script-src 'self'; object-src 'self';"
    );
    expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(manifest.options_ui?.page ?? manifest.options_page).toBe('options.html');
    expect(manifest.commands).toHaveProperty('toggle-term-highlights');
    expect(manifest.commands).toHaveProperty('toggle-side-panel');

    const cs = manifest.content_scripts?.[0];
    expect(cs?.exclude_matches?.sort()).toEqual(
      [...DEFAULT_EXCLUDED_MATCHES].sort()
    );
  });

  it('forbids rem units inside Shadow Root content UI CSS (source and built output)', () => {
    const sourceCss = readFileSync(CONTENT_CSS_PATH, 'utf8');
    expect(sourceCss).not.toMatch(/\d(?:\.\d+)?rem\b/);
    expect(sourceCss).toMatch(/width:\s*312px/);

    const csDir = resolve(OUTPUT_DIR, 'content-scripts');
    if (existsSync(csDir)) {
      const cssFiles = readdirSync(csDir).filter((f) => f.endsWith('.css'));
      for (const file of cssFiles) {
        const builtCss = readFileSync(resolve(csDir, file), 'utf8');
        expect(builtCss).not.toMatch(/\d(?:\.\d+)?rem\b/);
      }

      const jsFiles = readdirSync(csDir).filter((f) => f.endsWith('.js'));
      for (const file of jsFiles) {
        const builtJs = readFileSync(resolve(csDir, file), 'utf8');
        expect(builtJs).not.toContain('wikipedia.org/api');
        expect(builtJs).not.toContain('developer.mozilla.org/api');
        expect(builtJs).not.toContain('api.anthropic.com');
        expect(builtJs).not.toContain('api.openai.com');
        expect(builtJs).not.toContain('generativelanguage.googleapis.com');
        expect(builtJs).not.toContain('anthropic-dangerous-direct-browser-access');
        expect(builtJs).not.toContain('termTrailAiSettings');
        expect(builtJs).not.toContain('pdf.worker');
        expect(builtJs).not.toContain('pdfjsLib');
      }
    }
  });

  it('bundles pdf.worker.min.mjs locally with zero CDN references and keeps pdfjs out of Service Worker', () => {
    const workerPath = resolve(OUTPUT_DIR, 'pdf.worker.min.mjs');
    expect(existsSync(workerPath)).toBe(true);

    const bgPath = resolve(OUTPUT_DIR, 'background.js');
    if (existsSync(bgPath)) {
      const bgJs = readFileSync(bgPath, 'utf8');
      expect(bgJs).not.toContain('pdf.worker');
      expect(bgJs).not.toContain('getDocument');
    }

    const forbiddenCdns = [
      'cdnjs.cloudflare.com',
      'unpkg.com',
      'cdn.jsdelivr.net',
      'esm.sh',
      'fonts.googleapis.com',
    ];
    for (const file of ['sidepanel.html', 'options.html']) {
      const full = resolve(OUTPUT_DIR, file);
      if (!existsSync(full)) continue;
      const html = readFileSync(full, 'utf8');
      for (const cdn of forbiddenCdns) {
        expect(html).not.toContain(cdn);
      }
    }

    const htmlPages = readdirSync(OUTPUT_DIR)
      .filter((f) => f.endsWith('.html'))
      .sort();
    expect(htmlPages).toEqual(['options.html', 'sidepanel.html']);
  });
});
