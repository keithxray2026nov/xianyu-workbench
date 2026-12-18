import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { itemLink, resolveSource, sellerItems, collectItem, savedItems } from './collect.mjs';
import { fillDraft, publishUrl, prepareListing, confirmListing } from './publish.mjs';
import { collectedToDraft, preparePublication, readDraftForm, saveDraft, listDrafts, setPublication } from './drafts.mjs';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)));
const home = process.env.XIANYU_DATA_DIR || join(process.env.LOCALAPPDATA, 'XianyuWorkbench');
const collection = join(home, 'items');
const drafts = join(home, 'drafts');
const chromiumPath = join(root, 'runtime', 'browser', 'chrome-win', 'chrome.exe');
const electronPath = process.env.XIANYU_ELECTRON || join(root, 'runtime', 'electron', 'electron.exe');
const web = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const pages = {};
const state = { status: 'idle', current: 0, total: 0, logs: [] };
let browser;
let openingBrowser;
let desktop;
let desktopProcess;
let desktopOpening;
let desktopSite;
let publishing = false;
const queueStatus = { active: false, current: 0, total: 0, message: '', embedded: existsSync(electronPath) };
let stopQueue = false;
let port;

await mkdir(collection, { recursive: true });
await mkdir(drafts, { recursive: true });

function log(message) {
  state.logs.unshift(`${new Date().toLocaleTimeString('zh-CN')} ${message}`);
  state.logs.splice(60);
}

async function getPage(kind) {
  if (existsSync(electronPath)) {
    await showWorkbench();
    if (kind !== 'workbench') {
      if (!desktopSite || desktopSite.isClosed()) {
        desktopProcess.send('reset-site');
        desktopSite = await waitForDesktopSite(desktop);
      }
      return desktopSite;
    }
    return desktop.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith('http://127.0.0.1:'));
  }
  if (!browser) {
    openingBrowser ??= chromium.launchPersistentContext(join(home, 'chrome'), {
      ...(existsSync(chromiumPath) ? { executablePath: chromiumPath } : { channel: 'chrome' }),
      headless: false,
      viewport: null,
      args: ['--no-first-run', '--no-default-browser-check'],
    }).then(context => {
      browser = context;
      context.once('close', () => {
        browser = undefined;
        for (const key of Object.keys(pages)) delete pages[key];
      });
    }).finally(() => {
      openingBrowser = undefined;
    });
    await openingBrowser;
  }
  if (!pages[kind] || pages[kind].isClosed()) {
    const empty = browser.pages().find(page => page.url() === 'about:blank' && !Object.values(pages).includes(page));
    pages[kind] = empty || await browser.newPage();
  }
  await pages[kind].bringToFront();
  return pages[kind];
}

function say(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function payload(req, limit = 128 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('提交的内容太大，请减少图片数量或大小。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function checkpoint() {
  while (state.status === 'paused') {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return state.status === 'running';
}

async function runCollection(sources, maxItems) {
  const workers = [];
  try {
    const page = await getPage('collect');
    const queue = new Map();
    for (const input of sources) {
      if (!await checkpoint()) break;
      const source = await resolveSource(input);
      if (source.id) queue.set(source.id, source);
      else {
        const items = await sellerItems(page, source, maxItems, checkpoint);
        if (!items.length && state.status === 'running') log('卖家页没有读到商品，请检查登录状态或直接粘贴商品链接。');
        for (const item of items) queue.set(item.id, item);
      }
    }
    const items = [...queue.values()].slice(0, maxItems || undefined);
    state.total = items.length;
    if (items.length && await checkpoint()) {
      const concurrency = Math.min(3, items.length);
      if (desktop) {
        const keys = Array.from({ length: concurrency }, () => randomUUID());
        for (const key of keys) desktopProcess.send({ createCollector: key });
        workers.push(...await Promise.all(keys.map(key => waitForDesktopSite(desktop, 'about:blank#xianyu-collect-' + key))));
      } else {
        workers.push(...await Promise.all(Array.from({ length: concurrency }, () => browser.newPage())));
      }
      log(`${workers.length} 个网页并行读取商品详情。`);
      let next = 0;
      await Promise.all(workers.map(async worker => {
        while (next < items.length && await checkpoint()) {
          const item = items[next++];
          if (!item) break;
          try {
            const info = await collectItem(worker, item, collection);
            await collectedToDraft(drafts, collection, info);
            const imageCount = `${info.images.length}/${info.expectedImages}`;
            log(`已读取 ${info.title}，图片 ${imageCount} 张${info.images.length !== info.expectedImages ? '（有图片未下载）' : ''}`);
          } catch (error) {
            log(`采集 ${item.id} 失败。 ${error.message.split('\n')[0]}`);
          }
          state.current++;
        }
      }));
    }
    log(state.status === 'stopping' ? '采集已停止。' : '采集结束。');
  } catch (error) {
    log(error.message.split('\n')[0]);
  } finally {
    if (desktopProcess?.connected) desktopProcess.send({ closeCollectors: true });
    else await Promise.allSettled(workers.map(page => page.close()));
    state.status = 'idle';
  }
}

async function publishQueue(entries) {
  try {
    const page = await getPage('publish');
    for (const draft of entries) {
      if (stopQueue) break;
      queueStatus.message = `正在处理「${draft.title || draft.description.slice(0, 24)}」`;
      let button;
      try {
        button = await prepareListing(page, draft);
      } catch (error) {
        queueStatus.message = error.message.split('\n')[0];
        await setPublication(drafts, draft, 'blocked', queueStatus.message);
        break;
      }
      if (stopQueue) break;
      await setPublication(drafts, draft, 'uncertain', '已进入发布步骤，等待闲鱼确认。');
      const result = await confirmListing(page, button);
      await setPublication(drafts, draft, result.status, result.message, result.url);
      queueStatus.message = result.message;
      if (result.status !== 'published') break;
      queueStatus.current++;
    }
  } catch (error) {
    queueStatus.message = error.message.split('\n')[0];
  } finally {
    if (stopQueue && queueStatus.current < queueStatus.total && queueStatus.message !== '未收到闲鱼的成功提示，请核对结果。') {
      queueStatus.message = '发布队列已停止。';
    }
    publishing = false;
    queueStatus.active = false;
  }
}

async function draftForm(req) {
  const input = new Request('http://127.0.0.1/', {
    method: 'POST',
    headers: { 'Content-Type': req.headers['content-type'] || '' },
    body: await payload(req, 95 * 1024 * 1024),
  });
  return readDraftForm(await input.formData(), collection, drafts);
}

async function waitForDesktopSite(connection, url = 'about:blank#xianyu-site') {
  for (let attempt = 0; attempt < 100; attempt++) {
    const page = connection.contexts().flatMap(context => context.pages())
      .find(candidate => !candidate.isClosed() && candidate.url() === url);
    if (page) return page;
    if (!connection.isConnected()) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('闲鱼浏览器加载失败，请重试。');
}

async function showWorkbench() {
  const address = `http://127.0.0.1:${port}/`;
  if (existsSync(electronPath)) {
    if (!desktop) {
      desktopOpening ??= (async () => {
      desktopProcess = spawn(electronPath, ['--remote-debugging-port=0', join(root, 'desktop.cjs')], {
        cwd: dirname(electronPath), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: { ...process.env, XIANYU_DESKTOP_ADDRESS: address, XIANYU_DESKTOP_DATA: process.env.XIANYU_BROWSER_PROFILE || home },
      });
      const endpoint = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('客户端浏览器启动超时。')), 18000);
        let output = '';
        desktopProcess.stderr.on('data', bytes => {
          output += bytes.toString();
          const found = output.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/);
          if (found) { clearTimeout(timer); resolve(found[1]); }
          if (output.length > 6000) output = output.slice(-6000);
        });
        desktopProcess.once('error', error => { clearTimeout(timer); reject(error); });
        desktopProcess.once('exit', code => { clearTimeout(timer); reject(new Error(`客户端启动失败（${code}）。`)); });
      }).catch(error => { desktopProcess.kill(); throw error; });
      desktopProcess.once('exit', () => {
        desktop = undefined;
        desktopSite = undefined;
        server.close();
        server.closeAllConnections();
      });
      const connection = await chromium.connectOverCDP(endpoint, { timeout: 18000 });
      desktopSite = await waitForDesktopSite(connection);
      desktop = connection;
      })().catch(error => {
        if (desktopProcess?.connected) desktopProcess.send('close');
        throw error;
      }).finally(() => { desktopOpening = undefined; });
      await desktopOpening;
    } else {
      desktopProcess.send('focus');
    }
    return;
  }
  const page = await getPage('workbench');
  if (page.url() !== address) await page.goto(address, { waitUntil: 'domcontentloaded' });
}

const server = createServer(async (req, res) => {
  const host = `127.0.0.1:${port}`;
  if (req.headers.host !== host || (req.method === 'POST' && req.headers.origin !== `http://${host}`)) {
    say(res, 403, { error: '请从本工具的本地网页操作。' });
    return;
  }

  const path = new URL(req.url, `http://${host}`).pathname;
  try {
    if (req.method === 'GET') {
      if (Object.hasOwn(web, path)) {
        const [file, type] = web[path];
        say(res, 200, await readFile(join(root, 'web', file)), type);
        return;
      }
      if (path === '/api/identity') return say(res, 200, { app: 'xianyu-local-workbench' });
      if (path === '/api/state') return say(res, 200, state);
      if (path === '/api/queue') return say(res, 200, queueStatus);
      if (path === '/api/items') return say(res, 200, await savedItems(collection));
      if (path === '/api/drafts') return say(res, 200, await listDrafts(drafts));
      const photo = path.match(/^\/api\/draft-image\/([0-9a-f-]{36})\/([0-9a-f-]{36}-\d+\.(jpg|jpeg|png|webp|gif))$/);
      if (photo) {
        const type = { jpg: 'jpeg', jpeg: 'jpeg' }[photo[3]] || photo[3];
        return say(res, 200, await readFile(join(drafts, photo[1], photo[2])), `image/${type}`);
      }
    }
    if (req.method === 'POST') {
      if (path === '/api/drafts') {
        if (publishing || state.status !== 'idle') throw new Error('请等当前任务结束再保存修改。');
        return say(res, 200, await saveDraft(drafts, await draftForm(req)));
      }
      if (path === '/api/queue') {
        if (publishing || state.status !== 'idle') throw new Error('请先等当前任务结束。');
        const { ids } = JSON.parse(await payload(req));
        if (!Array.isArray(ids) || !ids.length || ids.length > 100) throw new Error('请选择 1 到 100 条商品。');
        const entries = [];
        publishing = true;
        try {
          for (const id of new Set(ids)) entries.push(await preparePublication(drafts, id));
        } catch (error) {
          publishing = false;
          throw error;
        }
        stopQueue = false;
        Object.assign(queueStatus, { active: true, current: 0, total: entries.length, message: '准备发布…' });
        void publishQueue(entries);
        return say(res, 202, queueStatus);
      }
      if (path === '/api/queue-stop') {
        stopQueue = true;
        queueStatus.message = '正在停止。';
        return say(res, 200, queueStatus);
      }
      if (path === '/api/publication-reset') {
        if (publishing) throw new Error('请等发布队列停止。');
        const { id } = JSON.parse(await payload(req));
        const item = (await listDrafts(drafts)).find(draft => draft.id === id);
        if (item?.publication?.status !== 'uncertain') throw new Error('这条商品无需重置。');
        await setPublication(drafts, item, 'ready', '已确认未发布，可再次提交。');
        return say(res, 200, { reset: true });
      }
      if (path === '/api/browser-hide') {
        if (desktop) desktopProcess.send('hide');
        return say(res, 200, { hidden: true });
      }
      if (path === '/api/browser-show') {
        const page = await getPage('publish');
        if (page.url().startsWith('about:blank') || page.url().startsWith('chrome-error:')) {
          await page.goto('https://www.goofish.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
        if (desktop) desktopProcess.send('show');
        return say(res, 200, { embedded: Boolean(desktop) });
      }
      if (path === '/api/show') {
        await showWorkbench();
        return say(res, 200, { opened: true });
      }
      if (path === '/api/close') {
        if (state.status !== 'idle') state.status = 'stopping';
        say(res, 200, { closed: true });
        setTimeout(async () => {
          await browser?.close().catch(() => {});
          if (desktopProcess?.connected) desktopProcess.send('close');
          server.close();
          server.closeAllConnections();
        }, 150);
        return;
      }
      if (path === '/api/collect') {
        if (state.status !== 'idle' || publishing) throw new Error('请先等当前操作结束。');
        const input = JSON.parse(await payload(req));
        if (!Array.isArray(input.urls) || !input.urls.length || input.urls.length > 100) throw new Error('请输入 1 到 100 条闲鱼链接。');
        const sources = input.urls.map(itemLink);
        const maxItems = Number(input.limit);
        if (!Number.isInteger(maxItems) || maxItems < 0 || maxItems > 1000) throw new Error('采集数量须为 0 到 1000，0 表示不限。');
        if (state.status !== 'idle' || publishing) throw new Error('请先等当前操作结束。');
        Object.assign(state, { status: 'running', total: 0, current: 0, logs: [] });
        void runCollection(sources, maxItems);
        return say(res, 202, { ...state, embedded: existsSync(electronPath) });
      }
      if (path === '/api/pause' && state.status === 'running') state.status = 'paused';
      else if (path === '/api/resume' && state.status === 'paused') state.status = 'running';
      else if (path === '/api/stop' && ['running', 'paused'].includes(state.status)) state.status = 'stopping';
      else if (path === '/api/folder') {
        spawn('explorer.exe', [collection], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } else if (path === '/api/open-publish' || path === '/api/fill') {
        if (publishing || state.status !== 'idle') throw new Error('请先等当前操作结束。');
        publishing = true;
        try {
          if (path === '/api/open-publish') {
            const page = await getPage('publish');
            if (page.url().split(/[?#]/)[0] !== publishUrl) {
              await page.goto(publishUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            }
            return say(res, 200, { opened: true, embedded: Boolean(desktop) });
          }
          const draft = await draftForm(req);
          if (!draft.price) throw new Error('打开闲鱼填表前，请补齐草稿售价。');
          const page = await getPage('publish');
          const results = await fillDraft(page, draft);
          return say(res, 200, { results });
        } finally {
          publishing = false;
        }
      } else return say(res, 404, { error: '找不到该操作。' });
      return say(res, 200, state);
    }
    return say(res, 404, { error: '找不到页面。' });
  } catch (error) {
    if (!res.headersSent && !res.destroyed) say(res, 400, { error: error.message.split('\n')[0] });
  }
});

const openOnStart = process.argv.includes('--open');
const closeOnStart = process.argv.includes('--close');
let available = false;
for (port of [3000, 3010, 3011, 3012]) {
  const existing = await fetch(`http://127.0.0.1:${port}/api/identity`, { signal: AbortSignal.timeout(700) })
    .then(reply => reply.json()).catch(() => null);
  const address = `http://127.0.0.1:${port}`;
  if (existing?.app === 'xianyu-local-workbench') {
    available = true;
    if (openOnStart || closeOnStart) {
      const reply = await fetch(`${address}/api/${closeOnStart ? 'close' : 'show'}`, {
        method: 'POST', headers: { Origin: address }, signal: AbortSignal.timeout(30000),
      });
      if (!reply.ok) throw new Error((await reply.json()).error);
    }
    break;
  }
  if (closeOnStart) continue;
  const listening = await new Promise((resolve, reject) => {
    const error = problem => {
      server.off('listening', ready);
      if (problem.code === 'EADDRINUSE') resolve(false);
      else reject(problem);
    };
    const ready = () => {
      server.off('error', error);
      resolve(true);
    };
    server.once('error', error);
    server.once('listening', ready);
    server.listen(port, '127.0.0.1');
  });
  if (listening) {
    available = true;
    console.log(address);
    if (openOnStart) await showWorkbench();
    break;
  }
}
if (!available && !closeOnStart) {
  await appendFile(join(home, 'start.log'), '本地端口 3000、3010–3012 无法启动。\n');
  process.exitCode = 1;
}
