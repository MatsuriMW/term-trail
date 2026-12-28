#!/usr/bin/env node
// Self-contained real Chrome CDP end-to-end smoke check for Term Trail (M0-M5).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'extension', '.output', 'chrome-mv3');
const REQUIRE_CHROME = process.argv.includes('--require-chrome');

function findChromeBinary() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  for (const cmd of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const resolved = execFileSync('which', [cmd], { encoding: 'utf8' }).trim();
      if (resolved && fs.existsSync(resolved)) return resolved;
    } catch {
      continue;
    }
  }
  return null;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else {
        this.events.push(msg);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }
  close() {
    this.ws.close();
  }
}

async function main() {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    if (REQUIRE_CHROME) {
      console.error('FAIL chrome-e2e: Google Chrome binary not found (--require-chrome)');
      process.exit(1);
    }
    console.log('SKIP chrome-e2e: No Google Chrome/Chromium binary available on host');
    return;
  }
  if (!fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) {
    throw new Error(`Extension build missing at ${EXT_DIR}; run npm run build first`);
  }

  const port = 9400 + Math.floor(Math.random() * 400);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'term-trail-e2e-'));
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: 'pipe' }
  );

  try {
    let version;
    for (let i = 0; i < 40; i++) {
      try {
        version = await fetchJson(`http://127.0.0.1:${port}/json/version`);
        break;
      } catch {
        await sleep(250);
      }
    }
    if (!version) throw new Error('Chrome DevTools endpoint failed to start');

    const browser = new CdpClient(version.webSocketDebuggerUrl);
    const loaded = await browser.send('Extensions.loadUnpacked', { path: EXT_DIR });
    const extId = loaded.id;
    await sleep(600);

    // 1. Open Side Panel & verify 6 Dexie tables + dual-window Chrome API isolation
    const spTarget = await browser.send('Target.createTarget', {
      url: `chrome-extension://${extId}/sidepanel.html`,
    });
    const list = await fetchJson(`http://127.0.0.1:${port}/json/list`);
    const spInfo = list.find((t) => t.id === spTarget.targetId);
    const sp = new CdpClient(spInfo.webSocketDebuggerUrl);
    await sp.send('Runtime.enable');
    await sp.send('Page.enable');
    await sleep(800);

    const dbCheck = await sp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('term-trail-db');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const stores = Array.from(db.objectStoreNames).sort();
        db.close();
        const workerUrl = chrome.runtime.getURL('pdf.worker.min.mjs');
        const workerOk = (await fetch(workerUrl)).ok;
        const w = new Worker(workerUrl, { type: 'module' });
        let workerErr = null;
        w.onerror = (e) => { workerErr = e.message || 'worker error'; };
        await new Promise((r) => setTimeout(r, 200));
        w.terminate();
        return { stores, workerLocal: workerUrl.startsWith('chrome-extension://'), workerOk, workerErr };
      })()`,
    });
    const dbVal = dbCheck.result.value;
    const expectedStores = ['edges', 'nodes', 'termCache', 'termMastery', 'trails', 'usageStats'];
    if (
      JSON.stringify(dbVal.stores) !== JSON.stringify(expectedStores) ||
      !dbVal.workerLocal ||
      !dbVal.workerOk ||
      dbVal.workerErr !== null
    ) {
      throw new Error(`DB/PDF worker check failed: ${JSON.stringify(dbVal)}`);
    }

    // 2. Dual-window independent Tab Groups
    const dualWin = await sp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const winA = await chrome.windows.create({ url: 'about:blank' });
        const winB = await chrome.windows.create({ url: 'about:blank' });
        const tabA2 = await chrome.tabs.create({ windowId: winA.id, url: 'about:blank', active: false });
        const tabB2 = await chrome.tabs.create({ windowId: winB.id, url: 'about:blank', active: false });
        const grpA = await chrome.tabs.group({ tabIds: [winA.tabs[0].id, tabA2.id], createProperties: { windowId: winA.id } });
        const grpB = await chrome.tabs.group({ tabIds: [winB.tabs[0].id, tabB2.id], createProperties: { windowId: winB.id } });
        const gA = await chrome.tabGroups.get(grpA);
        const gB = await chrome.tabGroups.get(grpB);
        await chrome.windows.remove(winA.id);
        await chrome.windows.remove(winB.id);
        return { ok: winA.id !== winB.id && grpA !== grpB && gA.windowId === winA.id && gB.windowId === winB.id };
      })()`,
    });
    if (!dualWin.result.value.ok) {
      throw new Error('Dual-window TabGroup isolation check failed');
    }

    // 3. Seed 22-node DAG + search + mastery + TextQuoteSelector node
    const articleUrl = 'https://term-trail-smoke.example/article';
    await sp.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `(async () => {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('term-trail-db');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction(['trails', 'nodes', 'edges', 'termMastery'], 'readwrite');
        tx.objectStore('trails').put({
          id: 'smoke-t1', title: 'vLLM 分页注意力调研', rootNodeId: 'n0', color: 'blue', status: 'active', createdAt: 1, updatedAt: 200
        });
        tx.objectStore('trails').put({
          id: 'smoke-t2', title: '美债收益率分析', rootNodeId: 'm0', color: 'cyan', status: 'active', createdAt: 2, updatedAt: 100
        });
        for (let i = 0; i < 22; i++) {
          const isHub = i === 2 || i === 5;
          const isBounce = i === 21;
          tx.objectStore('nodes').put({
            id: 'n' + i, trailId: 'smoke-t1',
            url: isHub ? 'https://www.google.com/search?q=PagedAttention+' + i : 'https://example.com/n' + i,
            normalizedUrl: isHub ? 'https://www.google.com/search?q=PagedAttention+' + i : 'https://example.com/n' + i,
            title: isHub ? 'Google ' + i : isBounce ? '路过页' : '概念节点 ' + i,
            dwellMs: isBounce ? 800 : 12000,
            isSearchHub: isHub,
            pageSummary: i === 0 ? 'PagedAttention manages KV Cache blocks.' : undefined,
            lookups: i === 0 ? [{ id: 'lk0', term: 'PagedAttention', contextSnippet: 'PagedAttention KV Cache.', explanation: '分页管理显存。', engine: 'wiki_mdn', timestamp: 10 }] : [],
            keyTakeaways: i === 0 ? ['是否影响小批量延迟？'] : [],
            createdAt: i, lastActiveAt: i
          });
        }
        for (let i = 1; i < 22; i++) {
          tx.objectStore('edges').put({
            id: 'e' + i, trailId: 'smoke-t1',
            fromNodeId: i === 3 ? 'n2' : i === 6 ? 'n5' : 'n' + Math.floor((i - 1) / 3),
            toNodeId: 'n' + i, trigger: isHubEdge(i) ? 'term_search' : 'hyperlink', createdAt: 100 + i
          });
          function isHubEdge(k) { return k === 2 || k === 5; }
        }
        tx.objectStore('edges').put({ id: 'conv-1', trailId: 'smoke-t1', fromNodeId: 'n4', toNodeId: 'n10', trigger: 'hyperlink', createdAt: 200 });
        tx.objectStore('nodes').put({
          id: 'smoke-reanchor', trailId: 'smoke-t1', url: '${articleUrl}', normalizedUrl: '${articleUrl}',
          title: 'Smoke Article', dwellMs: 10000, isSearchHub: false,
          lookups: [{
            id: 'lk-re', term: 'PagedAttention', contextSnippet: 'PagedAttention organizes KV Cache.',
            explanation: '分页管理 KV Cache。', engine: 'wiki_mdn',
            selector: { type: 'TextQuoteSelector', exact: 'PagedAttention', prefix: 'In modern serving stacks, ', suffix: ' organizes KV Cache blocks dynam' },
            timestamp: 200
          }],
          keyTakeaways: [], createdAt: 200, lastActiveAt: 200
        });
        tx.objectStore('nodes').put({
          id: 'm0', trailId: 'smoke-t2', url: 'https://example.com/bond', normalizedUrl: 'https://example.com/bond',
          title: 'Yield Curve', dwellMs: 10000, isSearchHub: false, lookups: [], keyTakeaways: ['基差交易风险'], createdAt: 2, lastActiveAt: 100
        });
        tx.objectStore('termMastery').put({ term: 'PagedAttention', normalizedTerm: 'pagedattention', lookupCount: 3, status: 'learning', lastLookedUpAt: 100 });
        tx.objectStore('termMastery').put({ term: 'JSON', normalizedTerm: 'json', lookupCount: 4, status: 'known', lastLookedUpAt: 90 });
        await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
        db.close();
      })()`,
    });

    await sp.send('Page.reload', { ignoreCache: true });
    await sleep(800);

    // 4. DAG non-overlap + search filter + mastery view + convergence summary + Ask the Trail + default toggles + contextMenus
    const ctxMenuCheck = await sp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const hasPerm = await chrome.permissions.contains({ permissions: ['contextMenus'] });
        const updateErr = await new Promise((resolve) => {
          chrome.contextMenus.update('term-trail-deep-dive', { title: '组内深挖「%s」' }, () => {
            resolve(chrome.runtime.lastError ? chrome.runtime.lastError.message : null);
          });
        });
        return { hasPerm, updateErr };
      })()`,
    });
    if (!ctxMenuCheck.result.value.hasPerm || ctxMenuCheck.result.value.updateErr !== null) {
      throw new Error(`Context menu registration check failed: ${JSON.stringify(ctxMenuCheck.result.value)}`);
    }

    const spDefaults = await sp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `({
        hasSelToggle: Boolean(document.getElementById('selection-popup-checkbox')),
        selChecked: Boolean(document.getElementById('selection-popup-checkbox')?.checked),
      })`,
    });
    if (!spDefaults.result.value.hasSelToggle || spDefaults.result.value.selChecked) {
      throw new Error(`Side panel selection toggle default check failed: ${JSON.stringify(spDefaults.result.value)}`);
    }

    const optTarget = await browser.send('Target.createTarget', {
      url: `chrome-extension://${extId}/options.html`,
    });
    const listOpt = await fetchJson(`http://127.0.0.1:${port}/json/list`);
    const optInfo = listOpt.find((t) => t.id === optTarget.targetId);
    const opt = new CdpClient(optInfo.webSocketDebuggerUrl);
    await opt.send('Runtime.enable');
    await sleep(500);
    const optDefaults = await opt.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `({
        selChecked: Boolean(document.getElementById('selection-popup-toggle')?.checked),
        suffixValue: document.getElementById('search-query-suffix')?.value ?? null,
      })`,
    });
    const optErrs = opt.events.filter((e) => e.method === 'Runtime.exceptionThrown').length;
    opt.close();
    await browser.send('Target.closeTarget', { targetId: optTarget.targetId });
    if (
      optDefaults.result.value.selChecked !== false ||
      optDefaults.result.value.suffixValue !== '什么意思' ||
      optErrs > 0
    ) {
      throw new Error(`Options defaults check failed: ${JSON.stringify({ optDefaults: optDefaults.result.value, optErrs })}`);
    }

    const uiCheck = await sp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        document.getElementById('view-graph-btn').click();
        const rects = Array.from(document.querySelectorAll('#graph-scroll svg rect')).map((r) => ({
          x: Number(r.getAttribute('x')), y: Number(r.getAttribute('y')),
          w: Number(r.getAttribute('width')), h: Number(r.getAttribute('height')),
        }));
        let overlaps = 0;
        for (let i = 0; i < rects.length; i++) {
          for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i], b = rects[j];
            if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) overlaps++;
          }
        }
        const hiddenSummary = document.getElementById('hidden-summary').textContent || '';
        const inp = document.getElementById('trail-search-input');
        inp.value = '基差交易';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('view-mastery-btn').click();
        document.getElementById('export-cards-btn').click();
        return { nodeRects: rects.length, overlaps, hiddenSummary };
      })()`,
    });
    await sleep(500);
    const afterSearch = await sp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `({
        options: Array.from(document.querySelectorAll('#trail-select option')).map((o) => o.textContent),
        flashcards: document.getElementById('export-pre').textContent || '',
      })`,
    });
    if (
      uiCheck.result.value.overlaps !== 0 ||
      uiCheck.result.value.nodeRects < 18 ||
      afterSearch.result.value.options.length !== 1 ||
      !afterSearch.result.value.flashcards.includes('[[PagedAttention]]') ||
      afterSearch.result.value.flashcards.includes('[[JSON]]')
    ) {
      throw new Error(`UI check failed: ${JSON.stringify({ uiCheck: uiCheck.result.value, afterSearch: afterSearch.result.value })}`);
    }

    // Close drawer, clear search, wait for trail list refresh & summary button enabled
    await sp.send('Runtime.evaluate', {
      expression: `(() => {
        document.getElementById('export-close-btn').click();
        const inp = document.getElementById('trail-search-input');
        inp.value = '';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`,
    });
    await sp.send('Runtime.evaluate', {
      awaitPromise: true,
      expression: `(async () => {
        for (let i = 0; i < 20; i++) {
          const btn = document.getElementById('summary-btn');
          const sel = document.getElementById('trail-select');
          if (btn && !btn.disabled && sel && sel.value === 'smoke-t1') break;
          await new Promise((r) => setTimeout(r, 150));
        }
        const sel = document.getElementById('trail-select');
        if (sel && sel.value !== 'smoke-t1') {
          sel.value = 'smoke-t1';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 250));
        }
        document.getElementById('summary-btn').click();
      })()`,
    });
    let sumOk = false;
    let lastSumDiag = {};
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      const r = await sp.send('Runtime.evaluate', {
        returnByValue: true,
        expression: `(() => {
          const t = document.getElementById('export-pre').textContent || '';
          const meta = document.getElementById('drawer-meta').textContent || '';
          const disabled = document.getElementById('summary-btn').disabled;
          return {
            ok: t.includes('## 因果与思路收敛') && t.includes('## Obsidian 双链与复习卡草稿') && t.includes('[[PagedAttention]]'),
            len: t.length,
            meta,
            disabled,
            preview: t.slice(0, 120),
          };
        })()`,
      });
      lastSumDiag = r.result.value;
      if (lastSumDiag.ok) { sumOk = true; break; }
    }
    if (!sumOk) throw new Error(`AI convergence summary check timed out: ${JSON.stringify(lastSumDiag)}`);

    // 5. Live page W3C TextQuoteSelector re-anchor + blind-spot highlight + known silencing
    const artTarget = await browser.send('Target.createTarget', { url: 'about:blank' });
    const list2 = await fetchJson(`http://127.0.0.1:${port}/json/list`);
    const artInfo = list2.find((t) => t.id === artTarget.targetId);
    const art = new CdpClient(artInfo.webSocketDebuggerUrl);
    await art.send('Runtime.enable');
    await art.send('Page.enable');
    await art.send('Fetch.enable', { patterns: [{ urlPattern: `${articleUrl}*` }] });
    art.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === 'Fetch.requestPaused') {
        const html = `<!doctype html><html lang="en"><head><title>Smoke Article</title></head>
          <body><article>
            <h1>Smoke Article</h1>
            <p>Inserted top banner paragraph shifting all offsets before the saved quote.</p>
            <p>Second inserted paragraph with extra words and timestamps.</p>
            <p>Modern LLM systems exchange JSON over HTTP. In modern serving stacks, PagedAttention organizes KV Cache blocks dynamically to avoid fragmentation.</p>
            <p>This improves batching throughput and tail latency while keeping exact attention semantics.</p>
          </article></body></html>`;
        void art.send('Fetch.fulfillRequest', {
          requestId: msg.params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
          body: Buffer.from(html, 'utf8').toString('base64'),
        });
      }
    });
    await art.send('Page.navigate', { url: articleUrl });
    await sleep(1500);

    const hlCheck = await art.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const reg = CSS.highlights?.get('term-trail-hl');
        const note = CSS.highlights?.get('term-trail-hl-note');
        const blind = CSS.highlights?.get('term-trail-hl-blindspot');
        return {
          reg: reg ? Array.from(reg).map((r) => r.toString()) : [],
          note: note ? Array.from(note).map((r) => r.toString()) : [],
          blind: blind ? Array.from(blind).map((r) => r.toString()) : [],
          mutatedDom: document.querySelectorAll('article mark, article span[data-term-trail]').length,
        };
      })()`,
    });
    const hlVal = hlCheck.result.value;
    if (
      !hlVal.note.includes('PagedAttention') ||
      !hlVal.blind.includes('PagedAttention') ||
      hlVal.reg.includes('JSON') ||
      hlVal.blind.includes('JSON') ||
      hlVal.mutatedDom !== 0
    ) {
      throw new Error(`Live highlight/re-anchor check failed: ${JSON.stringify(hlVal)}`);
    }

    // 6. Selection popup stays closed on plain drag-select, opens on Alt+drag-select, closes on Escape
    const selCheck = await art.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const host = document.querySelector('term-trail-card');
        const card = host?.shadowRoot?.querySelector('.tt-card');
        const title = host?.shadowRoot?.querySelector('.tt-title');
        const p = Array.from(document.querySelectorAll('article p')).find((el) =>
          (el.textContent || '').includes('PagedAttention')
        );
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let textNode = null;
        while (walker.nextNode()) {
          if ((walker.currentNode.nodeValue || '').includes('PagedAttention')) {
            textNode = walker.currentNode;
            break;
          }
        }
        const idx = textNode.nodeValue.indexOf('PagedAttention');
        const range = document.createRange();
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + 'PagedAttention'.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, altKey: false }));
        const hiddenWithoutAlt = card ? card.hidden : null;

        p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, altKey: true }));
        const hiddenWithAlt = card ? card.hidden : null;
        const altTitle = title ? title.textContent : null;

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        const hiddenAfterEsc = card ? card.hidden : null;

        return { hiddenWithoutAlt, hiddenWithAlt, altTitle, hiddenAfterEsc };
      })()`,
    });
    const selVal = selCheck.result.value;
    if (
      selVal.hiddenWithoutAlt !== true ||
      selVal.hiddenWithAlt !== false ||
      selVal.altTitle !== 'PagedAttention' ||
      selVal.hiddenAfterEsc !== true
    ) {
      throw new Error(`Selection popup Alt-hold check failed: ${JSON.stringify(selVal)}`);
    }

    // 7. GET_SELECTION_CONTEXT round-trip while "PagedAttention" is selected on live article tab
    const ctxResp = await sp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const [tab] = await chrome.tabs.query({ url: '${articleUrl}*' });
        if (!tab?.id) return { ok: false, error: 'article tab not found' };
        return await chrome.tabs.sendMessage(tab.id, {
          type: 'GET_SELECTION_CONTEXT',
          selectionText: 'PagedAttention',
        });
      })()`,
    });
    const ctxVal = ctxResp.result.value;
    if (
      !ctxVal?.ok ||
      !String(ctxVal.contextSnippet || '').includes('PagedAttention') ||
      ctxVal.sourceUrl !== articleUrl
    ) {
      throw new Error(`GET_SELECTION_CONTEXT check failed: ${JSON.stringify(ctxVal)}`);
    }

    // Collapsed caret must not leak unrelated paragraph context.
    await art.send('Runtime.evaluate', {
      expression: `(() => {
        const p = document.querySelector('article p');
        const textNode = p?.firstChild;
        if (textNode) {
          const r = document.createRange();
          r.setStart(textNode, 0);
          r.collapse(true);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
        }
      })()`,
    });
    const collapsedResp = await sp.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const [tab] = await chrome.tabs.query({ url: '${articleUrl}*' });
        return await chrome.tabs.sendMessage(tab.id, {
          type: 'GET_SELECTION_CONTEXT',
          selectionText: 'InputWord',
        });
      })()`,
    });
    if (!collapsedResp.result.value?.ok || collapsedResp.result.value.contextSnippet !== '') {
      throw new Error(`Collapsed GET_SELECTION_CONTEXT check failed: ${JSON.stringify(collapsedResp.result.value)}`);
    }

    const spErrs = sp.events.filter((e) => e.method === 'Runtime.exceptionThrown').length;
    const artErrs = art.events.filter((e) => e.method === 'Runtime.exceptionThrown').length;
    if (spErrs > 0 || artErrs > 0) {
      throw new Error(`Uncaught runtime exceptions: sidepanel=${spErrs}, article=${artErrs}`);
    }

    sp.close();
    art.close();
    browser.close();
    console.log(
      `PASS chrome-e2e (extId=${extId}, tables=6, dag=${uiCheck.result.value.nodeRects}/0-overlap, reanchor=ok, blindspot=ok, sel-alt=ok, suffix=ok, ctx-menu=ok, exceptions=0)`
    );
  } finally {
    chrome.kill('SIGTERM');
    await sleep(300);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

await main();
