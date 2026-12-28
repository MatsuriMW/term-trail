import { resolve } from 'node:path';
import { defineConfig } from 'wxt';

export const STATIC_HOST_PERMISSIONS = [
  'https://*.wikipedia.org/*',
  'https://developer.mozilla.org/*',
] as const;

export const OPTIONAL_HOST_PERMISSIONS = [
  'https://*/*',
  'http://localhost/*',
  'http://127.0.0.1/*',
] as const;

export default defineConfig({
  srcDir: 'src',
  outDir: '.output',
  manifestVersion: 3,
  hooks: {
    'build:publicAssets': (_wxt, files) => {
      files.push({
        absoluteSrc: resolve(
          import.meta.dirname,
          'node_modules/pdfjs-dist/build/pdf.worker.min.mjs'
        ),
        relativeDest: 'pdf.worker.min.mjs',
      });
    },
  },
  manifest: {
    name: 'Term Trail — 术语查词与思维链',
    version: '0.1.0',
    minimum_chrome_version: '142',
    description:
      '在网页阅读中轻点术语即得语境释义，自动用 Tab Groups 组织深挖路径并在侧栏沉淀跨站思维链。',
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    permissions: [
      'tabs',
      'tabGroups',
      'webNavigation',
      'sidePanel',
      'search',
      'contextMenus',
      'storage',
      'activeTab',
    ],
    host_permissions: [...STATIC_HOST_PERMISSIONS],
    optional_host_permissions: [...OPTIONAL_HOST_PERMISSIONS],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self';",
    },
    action: {
      default_title: '打开思维链侧栏',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
    commands: {
      'toggle-term-highlights': {
        suggested_key: { default: 'Alt+T' },
        description: '切换当前页术语高亮标注',
      },
      'toggle-side-panel': {
        suggested_key: { default: 'Alt+Shift+T' },
        description: '展开/收起思维链侧栏',
      },
    },
  },
});
